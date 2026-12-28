"""Real-time Yjs CRDT document rooms (via pycrdt) and workspace presence/event WebSocket hub."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import hashlib
import os
from pathlib import Path
import shutil
import tempfile
import threading
import time
from typing import Any

from fastapi import WebSocket
import pycrdt

MSG_SYNC = 0
MSG_AWARENESS = 1

SYNC_STEP1 = 0
SYNC_STEP2 = 1
SYNC_UPDATE = 2

MAX_YJS_FRAME_BYTES = 2 * 1024 * 1024
MAX_YJS_DOC_BYTES = 2 * 1024 * 1024
MAX_AWARENESS_BYTES = 64 * 1024
_MAX_VARUINT_BYTES = 10


# --- Minimal lib0 varuint / varUint8Array codec (wire-compatible with y-protocols) ---

def write_varuint(buf: bytearray, num: int) -> None:
    while num > 0x7F:
        buf.append((num & 0x7F) | 0x80)
        num >>= 7
    buf.append(num & 0x7F)


def read_varuint(data: bytes, offset: int) -> tuple[int, int]:
    num = 0
    mult = 1
    read_count = 0
    while offset < len(data):
        if read_count >= _MAX_VARUINT_BYTES:
            raise ValueError("Varuint exceeds 64-bit limit in Yjs frame")
        byte = data[offset]
        offset += 1
        read_count += 1
        num += (byte & 0x7F) * mult
        if byte < 0x80:
            return num, offset
        mult *= 128
    raise ValueError("Truncated varuint in Yjs frame")


def write_varbytes(buf: bytearray, payload: bytes) -> None:
    write_varuint(buf, len(payload))
    buf.extend(payload)


def read_varbytes(data: bytes, offset: int) -> tuple[bytes, int]:
    length, offset = read_varuint(data, offset)
    end = offset + length
    if length < 0 or end > len(data):
        raise ValueError("Truncated varbytes in Yjs frame")
    return data[offset:end], end


def encode_sync_step1(state_vector: bytes) -> bytes:
    buf = bytearray()
    write_varuint(buf, MSG_SYNC)
    write_varuint(buf, SYNC_STEP1)
    write_varbytes(buf, state_vector)
    return bytes(buf)


def encode_sync_step2(update: bytes) -> bytes:
    buf = bytearray()
    write_varuint(buf, MSG_SYNC)
    write_varuint(buf, SYNC_STEP2)
    write_varbytes(buf, update)
    return bytes(buf)


def encode_sync_update(update: bytes) -> bytes:
    buf = bytearray()
    write_varuint(buf, MSG_SYNC)
    write_varuint(buf, SYNC_UPDATE)
    write_varbytes(buf, update)
    return bytes(buf)


def encode_awareness(payload: bytes) -> bytes:
    buf = bytearray()
    write_varuint(buf, MSG_AWARENESS)
    write_varbytes(buf, payload)
    return bytes(buf)


def _minimal_splice_bounds(old: str, new: str) -> tuple[int, int, str]:
    """Compute (start, delete_count, insert_text) via common prefix/suffix for surgical CRDT sync."""
    if old == new:
        return 0, 0, ""
    old_len = len(old)
    new_len = len(new)
    prefix = 0
    limit = min(old_len, new_len)
    while prefix < limit and old[prefix] == new[prefix]:
        prefix += 1
    suffix = 0
    while (
        suffix < (old_len - prefix)
        and suffix < (new_len - prefix)
        and old[old_len - 1 - suffix] == new[new_len - 1 - suffix]
    ):
        suffix += 1
    delete_count = old_len - prefix - suffix
    insert_text = new[prefix : new_len - suffix]
    return prefix, delete_count, insert_text


@dataclass
class YjsDocRoom:
    repo_id: str
    rel_path: str
    file_path: Path
    state_path: Path | None = None
    doc: pycrdt.Doc = field(default_factory=pycrdt.Doc)
    clients: dict[WebSocket, dict[str, Any]] = field(default_factory=dict)
    awareness_by_client: dict[WebSocket, bytes] = field(default_factory=dict)
    dirty: bool = False
    evicted: bool = False
    edit_seq: int = 0
    first_dirty_at: float = 0.0
    flush_task: asyncio.Task[Any] | None = None
    last_disk_text: str = ""
    last_updated: float = field(default_factory=time.time)
    lock: threading.RLock = field(default_factory=threading.RLock)

    def ytext(self) -> pycrdt.Text:
        return self.doc.get("codemirror", type=pycrdt.Text)

    def _save_yjs_state_sync(self) -> None:
        if self.state_path is None or self.evicted:
            return
        tmp_path: str | None = None
        try:
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            data = self.doc.get_update()
            with tempfile.NamedTemporaryFile(
                mode="wb",
                dir=str(self.state_path.parent),
                prefix=".paperops_yjs_",
                suffix=".tmp",
                delete=False,
            ) as fh:
                tmp_path = fh.name
                fh.write(data)
                fh.flush()
            os.replace(tmp_path, self.state_path)
            tmp_path = None
        except OSError:
            pass
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def delete_yjs_state_sync(self) -> None:
        if self.state_path is None:
            return
        try:
            self.state_path.unlink(missing_ok=True)
        except OSError:
            pass

    def load_from_disk(self, *, persist_state: bool = True) -> None:
        with self.lock:
            text = ""
            if self.file_path.is_file():
                try:
                    text = self.file_path.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    text = ""

            # Restore persisted Yjs CRDT lineage if available so reconnecting tabs merge
            # against the exact same clientIDs/item IDs instead of duplicating the file!
            loaded_state = False
            if self.state_path is not None and self.state_path.is_file():
                try:
                    raw = self.state_path.read_bytes()
                    if raw:
                        self.doc.apply_update(raw)
                        loaded_state = True
                except Exception:
                    self.doc = pycrdt.Doc()
                    loaded_state = False

            ytext = self.ytext()
            if loaded_state:
                current = str(ytext)
                if current != text:
                    start, del_count, insert_text = _minimal_splice_bounds(current, text)
                    with self.doc.transaction():
                        if del_count > 0:
                            del ytext[start : start + del_count]
                        if insert_text:
                            ytext.insert(start, insert_text)
                    if persist_state:
                        self._save_yjs_state_sync()
            else:
                with self.doc.transaction():
                    if len(ytext):
                        del ytext[0 : len(ytext)]
                    if text:
                        ytext += text
                if persist_state:
                    self._save_yjs_state_sync()

            self.last_disk_text = text
            self.dirty = False
            self.first_dirty_at = 0.0

    def flush_to_disk_sync(self) -> bool:
        with self.lock:
            if not self.dirty or self.evicted:
                return False
            seq_snapshot = self.edit_seq
            current = str(self.ytext())
            if len(current.encode("utf-8")) > MAX_YJS_DOC_BYTES:
                return False
            self._save_yjs_state_sync()
            if current == self.last_disk_text:
                if self.edit_seq == seq_snapshot:
                    self.dirty = False
                    self.first_dirty_at = 0.0
                return False
            from .routers.deps import atomic_write_utf8

            atomic_write_utf8(self.file_path, current)
            self.last_disk_text = current
            if self.edit_seq == seq_snapshot:
                self.dirty = False
                self.first_dirty_at = 0.0
            return True


class CollabHub:
    """Manages active Yjs CRDT file rooms and per-repo workspace WebSocket broadcasts."""

    FLUSH_DEBOUNCE_SECONDS = 1.2
    FLUSH_MAX_WAIT_SECONDS = 5.0

    def __init__(self, state_dir: Path | None = None) -> None:
        self._loop: asyncio.AbstractEventLoop | None = None
        self._state_dir = state_dir
        self._lock = threading.RLock()
        self._rooms: dict[tuple[str, str], YjsDocRoom] = {}
        self._workspace_clients: dict[str, dict[WebSocket, dict[str, Any]]] = {}

    def _capture_loop(self) -> None:
        try:
            self._loop = asyncio.get_running_loop()
        except RuntimeError:
            pass

    # --- Workspace Presence & Real-Time Event Broadcast ---

    async def register_workspace_client(
        self, repo_id: str, ws: WebSocket, meta: dict[str, Any]
    ) -> None:
        self._capture_loop()
        with self._lock:
            self._workspace_clients.setdefault(repo_id, {})[ws] = dict(meta)
        await self.broadcast_presence(repo_id)

    async def update_workspace_client(
        self, repo_id: str, ws: WebSocket, patch: dict[str, Any]
    ) -> None:
        changed = False
        with self._lock:
            peers = self._workspace_clients.get(repo_id)
            if peers and ws in peers:
                cur = peers[ws]
                for k, v in patch.items():
                    if cur.get(k) != v:
                        cur[k] = v
                        changed = True
        if changed:
            await self.broadcast_presence(repo_id)

    async def unregister_workspace_client(self, repo_id: str, ws: WebSocket) -> None:
        with self._lock:
            peers = self._workspace_clients.get(repo_id)
            if peers:
                peers.pop(ws, None)
                if not peers:
                    self._workspace_clients.pop(repo_id, None)
        await self.broadcast_presence(repo_id)

    def get_online_humans(self, repo_id: str) -> list[dict[str, Any]]:
        with self._lock:
            peers = dict(self._workspace_clients.get(repo_id, {}))
        by_handle: dict[str, dict[str, Any]] = {}
        for meta in peers.values():
            handle = str(meta.get("handle") or "me")
            by_handle[handle] = {
                "id": str(meta.get("user_id") or handle),
                "handle": handle,
                "name": str(meta.get("display_name") or handle),
                "color": str(meta.get("color") or "#3b82f6"),
                "active_file": meta.get("active_file"),
                "active_tab": meta.get("active_tab"),
                "active_line": meta.get("active_line"),
            }
        return list(by_handle.values())

    async def broadcast_presence(self, repo_id: str) -> None:
        await self.broadcast_workspace_event(
            repo_id,
            "presence",
            {"users": self.get_online_humans(repo_id)},
        )

    async def broadcast_workspace_event(
        self, repo_id: str, event_type: str, payload: dict[str, Any]
    ) -> None:
        with self._lock:
            peers = list(self._workspace_clients.get(repo_id, {}).keys())
        if not peers:
            return
        message = {"type": event_type, "repo_id": repo_id, **payload}
        stale: list[WebSocket] = []
        for ws in peers:
            try:
                await ws.send_json(message)
            except Exception:
                stale.append(ws)
        if stale:
            with self._lock:
                rec = self._workspace_clients.get(repo_id)
                if rec:
                    for ws in stale:
                        rec.pop(ws, None)
                    if not rec:
                        self._workspace_clients.pop(repo_id, None)

    def broadcast_workspace_event_threadsafe(
        self, repo_id: str, event_type: str, payload: dict[str, Any]
    ) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            asyncio.run_coroutine_threadsafe(
                self.broadcast_workspace_event(repo_id, event_type, payload), loop
            )
        except RuntimeError:
            pass

    # --- Live Session Revocation ---

    async def disconnect_sessions(
        self,
        *,
        user_id: str | None = None,
        repo_id: str | None = None,
        token_id: str | None = None,
        code: int = 4403,
        reason: str = "Session revoked",
    ) -> int:
        targets: list[WebSocket] = []
        with self._lock:
            # Workspace sockets
            for rid, peers in list(self._workspace_clients.items()):
                if repo_id and rid != repo_id:
                    continue
                for ws, meta in list(peers.items()):
                    if user_id and str(meta.get("user_id")) != str(user_id):
                        continue
                    if token_id and str(meta.get("token_id")) != str(token_id):
                        continue
                    targets.append(ws)
            # Yjs file room sockets
            for (rid, _), room in list(self._rooms.items()):
                if repo_id and rid != repo_id:
                    continue
                for ws, meta in list(room.clients.items()):
                    if user_id and str(meta.get("user_id")) != str(user_id):
                        continue
                    if token_id and str(meta.get("token_id")) != str(token_id):
                        continue
                    targets.append(ws)

        closed = 0
        for ws in targets:
            try:
                await ws.close(code=code, reason=reason)
                closed += 1
            except Exception:
                pass
        return closed

    def disconnect_sessions_threadsafe(
        self,
        *,
        user_id: str | None = None,
        repo_id: str | None = None,
        token_id: str | None = None,
        code: int = 4403,
        reason: str = "Session revoked",
    ) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            asyncio.run_coroutine_threadsafe(
                self.disconnect_sessions(
                    user_id=user_id,
                    repo_id=repo_id,
                    token_id=token_id,
                    code=code,
                    reason=reason,
                ),
                loop,
            )
        except RuntimeError:
            pass

    # --- Yjs CRDT File Room Management ---

    def _state_path_for(self, repo_id: str, rel_posix: str) -> Path | None:
        if self._state_dir is None:
            return None
        digest = hashlib.sha256(rel_posix.encode("utf-8")).hexdigest()[:24]
        return self._state_dir / repo_id / f"{digest}.yjs"

    def get_or_open_room(
        self, repo: Any, rel_path: str, *, persist_state: bool = True
    ) -> YjsDocRoom:
        from .routers.deps import resolve_safe_source_path

        rel_posix, abs_path = resolve_safe_source_path(repo, rel_path)
        key = (repo.id, rel_posix)
        with self._lock:
            room = self._rooms.get(key)
            if room is None or room.evicted:
                room = YjsDocRoom(
                    repo_id=repo.id,
                    rel_path=rel_posix,
                    file_path=abs_path,
                    state_path=self._state_path_for(repo.id, rel_posix),
                )
                room.load_from_disk(persist_state=persist_state)
                self._rooms[key] = room
            return room

    def flush_repo_rooms_sync(self, repo_id: str) -> int:
        """Synchronously flush any dirty CRDT buffers to disk (e.g. right before LaTeX compile)."""
        with self._lock:
            rooms = [
                room for (rid, _), room in self._rooms.items() if rid == repo_id
            ]
        flushed = 0
        for room in rooms:
            try:
                if room.flush_to_disk_sync():
                    flushed += 1
            except Exception:
                pass
        return flushed

    def _schedule_flush(self, room: YjsDocRoom) -> None:
        now = time.monotonic()
        if room.first_dirty_at <= 0.0:
            room.first_dirty_at = now
        elapsed = now - room.first_dirty_at
        remaining_max = max(0.05, self.FLUSH_MAX_WAIT_SECONDS - elapsed)
        delay = min(self.FLUSH_DEBOUNCE_SECONDS, remaining_max)

        if room.flush_task and not room.flush_task.done():
            room.flush_task.cancel()

        async def _delayed() -> None:
            try:
                await asyncio.sleep(delay)
                try:
                    room.flush_to_disk_sync()
                except Exception:
                    pass
            except asyncio.CancelledError:
                pass

        room.flush_task = asyncio.create_task(_delayed())

    async def evict_path(
        self, repo_id: str, rel_path: str, *, recursive: bool = False
    ) -> None:
        """Evict open Yjs room(s) for a deleted/renamed file or folder so debounce flush never resurrects it."""
        norm = rel_path.strip().strip("/")
        prefix = f"{norm}/"
        matched: list[tuple[tuple[str, str], YjsDocRoom]] = []
        with self._lock:
            for key, room in list(self._rooms.items()):
                rid, rpath = key
                if rid != repo_id:
                    continue
                if rpath == norm or (recursive and rpath.startswith(prefix)):
                    room.evicted = True
                    room.dirty = False
                    if room.flush_task and not room.flush_task.done():
                        room.flush_task.cancel()
                    self._rooms.pop(key, None)
                    matched.append((key, room))

        # Remove persisted Yjs state for exact path even if room wasn't currently loaded
        exact_state = self._state_path_for(repo_id, norm)
        if exact_state is not None:
            try:
                exact_state.unlink(missing_ok=True)
            except OSError:
                pass

        for _, room in matched:
            room.delete_yjs_state_sync()
            for peer in list(room.clients.keys()):
                try:
                    await peer.close(code=4404, reason="File removed or moved")
                except Exception:
                    pass
            room.clients.clear()
            room.awareness_by_client.clear()

    def evict_path_threadsafe(
        self, repo_id: str, rel_path: str, *, recursive: bool = False
    ) -> None:
        # Mark evicted synchronously right away so no pending flush can race before the coroutine runs
        norm = rel_path.strip().strip("/")
        prefix = f"{norm}/"
        with self._lock:
            for key, room in list(self._rooms.items()):
                rid, rpath = key
                if rid != repo_id:
                    continue
                if rpath == norm or (recursive and rpath.startswith(prefix)):
                    room.evicted = True
                    room.dirty = False
                    room.delete_yjs_state_sync()
        exact_state = self._state_path_for(repo_id, norm)
        if exact_state is not None:
            try:
                exact_state.unlink(missing_ok=True)
            except OSError:
                pass

        loop = self._loop
        if loop is None or loop.is_closed():
            with self._lock:
                for key in list(self._rooms.keys()):
                    rid, rpath = key
                    if rid == repo_id and (
                        rpath == norm or (recursive and rpath.startswith(prefix))
                    ):
                        self._rooms.pop(key, None)
            return
        try:
            asyncio.run_coroutine_threadsafe(
                self.evict_path(repo_id, rel_path, recursive=recursive), loop
            )
        except RuntimeError:
            pass

    async def evict_repo(self, repo_id: str) -> None:
        """Disconnect all clients, evict all rooms, and remove persisted Yjs state for a deleted repo."""
        await self.disconnect_sessions(
            repo_id=repo_id, code=4404, reason="Repository deleted"
        )
        with self._lock:
            for key, room in list(self._rooms.items()):
                if key[0] == repo_id:
                    room.evicted = True
                    room.dirty = False
                    if room.flush_task and not room.flush_task.done():
                        room.flush_task.cancel()
                    self._rooms.pop(key, None)
            self._workspace_clients.pop(repo_id, None)
        if self._state_dir is not None:
            shutil.rmtree(self._state_dir / repo_id, ignore_errors=True)

    def evict_repo_threadsafe(self, repo_id: str) -> None:
        with self._lock:
            for key, room in list(self._rooms.items()):
                if key[0] == repo_id:
                    room.evicted = True
                    room.dirty = False
        if self._state_dir is not None:
            shutil.rmtree(self._state_dir / repo_id, ignore_errors=True)
        loop = self._loop
        if loop is None or loop.is_closed():
            with self._lock:
                for key in list(self._rooms.keys()):
                    if key[0] == repo_id:
                        self._rooms.pop(key, None)
                self._workspace_clients.pop(repo_id, None)
            return
        try:
            asyncio.run_coroutine_threadsafe(self.evict_repo(repo_id), loop)
        except RuntimeError:
            pass

    async def handle_yjs_connection(
        self,
        ws: WebSocket,
        repo: Any,
        rel_path: str,
        *,
        user_meta: dict[str, Any],
        can_edit: bool = True,
    ) -> None:
        self._capture_loop()
        room = self.get_or_open_room(repo, rel_path, persist_state=can_edit)
        with self._lock:
            room.clients[ws] = {**user_meta, "can_edit": can_edit}

        try:
            # Initial Yjs sync handshake: send server SyncStep1 + existing peer awareness
            with room.lock:
                state_vec = room.doc.get_state()
            await ws.send_bytes(encode_sync_step1(state_vec))
            for peer_ws, aw_bytes in list(room.awareness_by_client.items()):
                if peer_ws is not ws:
                    try:
                        await ws.send_bytes(encode_awareness(aw_bytes))
                    except Exception:
                        pass

            while True:
                data = await ws.receive_bytes()
                if not data or len(data) > MAX_YJS_FRAME_BYTES:
                    continue
                if room.evicted:
                    break
                try:
                    msg_type, offset = read_varuint(data, 0)
                except ValueError:
                    continue

                if msg_type == MSG_SYNC:
                    try:
                        sync_type, offset = read_varuint(data, offset)
                        payload, _ = read_varbytes(data, offset)
                    except ValueError:
                        continue

                    if sync_type == SYNC_STEP1:
                        try:
                            with room.lock:
                                diff = room.doc.get_update(payload)
                        except Exception:
                            continue
                        await ws.send_bytes(encode_sync_step2(diff))
                    elif sync_type == SYNC_STEP2:
                        # Server is the single source of truth on initial handshake.
                        # Ignoring non-empty client SYNC_STEP2 prevents stale pre-restart
                        # browser tabs from merging an old duplicate copy of the file!
                        continue
                    elif sync_type == SYNC_UPDATE:
                        if not can_edit or room.evicted:
                            # Read-only commenters cannot mutate CRDT content
                            continue
                        with room.lock:
                            try:
                                # Enforce 2 MB document ceiling before persisting/broadcasting
                                current_len = len(str(room.ytext()).encode("utf-8"))
                                if current_len + len(payload) > MAX_YJS_DOC_BYTES + 65536:
                                    continue
                                room.doc.apply_update(payload)
                            except Exception:
                                continue
                            room.dirty = True
                            room.edit_seq += 1
                            room.last_updated = time.time()
                        self._schedule_flush(room)
                        await self._broadcast_bytes(
                            room, encode_sync_update(payload), exclude=ws
                        )

                elif msg_type == MSG_AWARENESS:
                    try:
                        aw_payload, _ = read_varbytes(data, offset)
                    except ValueError:
                        continue
                    if len(aw_payload) > MAX_AWARENESS_BYTES:
                        continue
                    room.awareness_by_client[ws] = aw_payload
                    await self._broadcast_bytes(
                        room, encode_awareness(aw_payload), exclude=ws
                    )
        finally:
            should_cleanup = False
            with self._lock:
                room.clients.pop(ws, None)
                room.awareness_by_client.pop(ws, None)
                if not room.clients:
                    should_cleanup = True
                    if room.flush_task and not room.flush_task.done():
                        room.flush_task.cancel()
            if should_cleanup:
                try:
                    room.flush_to_disk_sync()
                except Exception:
                    pass
                with self._lock:
                    if not room.clients:
                        self._rooms.pop((room.repo_id, room.rel_path), None)

    async def _broadcast_bytes(
        self, room: YjsDocRoom, frame: bytes, exclude: WebSocket | None = None
    ) -> None:
        with self._lock:
            peers = list(room.clients.keys())
        stale: list[WebSocket] = []
        for peer in peers:
            if peer is exclude:
                continue
            try:
                await peer.send_bytes(frame)
            except Exception:
                stale.append(peer)
        if stale:
            with self._lock:
                for peer in stale:
                    room.clients.pop(peer, None)
                    room.awareness_by_client.pop(peer, None)

    async def sync_external_text(
        self, repo_id: str, rel_path: str, new_text: str
    ) -> None:
        """Apply an out-of-band file change (e.g. PR Apply / Undo / PUT /file) cleanly into an open Yjs room."""
        with self._lock:
            room = self._rooms.get((repo_id, rel_path))
        if room is None or room.evicted:
            return
        with room.lock:
            if room.flush_task and not room.flush_task.done():
                room.flush_task.cancel()
            ytext = room.ytext()
            current = str(ytext)
            if current == new_text:
                room.last_disk_text = new_text
                room.dirty = False
                room.first_dirty_at = 0.0
                return

            sv_before = room.doc.get_state()
            start, del_count, insert_text = _minimal_splice_bounds(current, new_text)
            with room.doc.transaction():
                if del_count > 0:
                    del ytext[start : start + del_count]
                if insert_text:
                    ytext.insert(start, insert_text)
            update = room.doc.get_update(sv_before)
            room._save_yjs_state_sync()
            room.last_disk_text = new_text
            room.dirty = False
            room.first_dirty_at = 0.0
            room.edit_seq += 1
            room.last_updated = time.time()
        await self._broadcast_bytes(room, encode_sync_update(update))

    def sync_external_text_threadsafe(
        self, repo_id: str, rel_path: str, new_text: str
    ) -> None:
        with self._lock:
            room = self._rooms.get((repo_id, rel_path))
        if room is None or room.evicted:
            return
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            fut = asyncio.run_coroutine_threadsafe(
                self.sync_external_text(repo_id, rel_path, new_text), loop
            )
            fut.result(timeout=3.0)
        except Exception:
            pass

    def flush_repo_sync(self, repo_id: str) -> int:
        """Synchronously flush all dirty Yjs rooms belonging to ``repo_id`` to disk."""
        with self._lock:
            rooms = [
                room
                for (rid, _), room in self._rooms.items()
                if rid == repo_id and not room.evicted
            ]
        flushed = 0
        for room in rooms:
            try:
                if room.flush_to_disk_sync():
                    flushed += 1
            except Exception:
                pass
        return flushed

    def get_runtime_stats(self) -> dict[str, Any]:
        with self._lock:
            active_rooms = len(self._rooms)
            yjs_connections = sum(len(r.clients) for r in self._rooms.values())
            ws_connections = sum(len(conns) for conns in self._workspace_clients.values())
            online_handles: set[str] = set()
            for conns in self._workspace_clients.values():
                for info in conns.values():
                    h = str(info.get("handle") or "").strip()
                    if h:
                        online_handles.add(h)
        return {
            "active_yjs_rooms": active_rooms,
            "yjs_connections": yjs_connections,
            "workspace_ws_connections": ws_connections,
            "online_users_count": len(online_handles),
            "online_handles": sorted(online_handles),
        }

