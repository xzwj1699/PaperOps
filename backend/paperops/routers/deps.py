"""Shared application context, watcher hub, and path/file safety helpers for FastAPI routers."""

from __future__ import annotations

import asyncio
import hashlib
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any

from fastapi import HTTPException, Request

from ..auth import RepoMemberRole, role_satisfies
from ..models import PaperRepo, ParticipantInfo, StyleRule, WatcherState, new_id
from ..personas import resolve_persona_prompts
from ..rules import (
    IMAGE_MEDIA_TYPES,
    get_comment_intent_guidance,
    get_data_dir,
    get_edit_policy_guidance,
    load_settings,
)
from ..store import PaperOpsStore
from ..tex import find_existing_pdf


MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024
WRITABLE_SOURCE_EXTS = frozenset({".tex", ".bib", ".sty", ".cls", ".bst", ".txt", ".md"})
DISALLOWED_SPECIAL_FILENAMES = frozenset({".latexmkrc", "latexmkrc", ".env"})
ASSET_MEDIA_TYPES: dict[str, str] = {
    **IMAGE_MEDIA_TYPES,
    ".pdf": "application/pdf",
}
SAFE_MEDIA_HEADERS: dict[str, str] = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
}

_MENTION_RE = re.compile(r"(?<![A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9._-]{0,31})")


def normalize_agent_handle(raw: str | None) -> str:
    cleaned = (raw or "").strip().lstrip("@").lower()
    return cleaned or "agent"


def parse_mentions(body: str, explicit: list[str] | None = None) -> list[str]:
    """Extract normalized, deduplicated @mention handles from explicit list + body text."""
    seen: set[str] = set()
    result: list[str] = []
    for item in explicit or []:
        handle = (item or "").strip().lstrip("@").lower()
        if handle and handle not in seen:
            seen.add(handle)
            result.append(handle)
    for match in _MENTION_RE.finditer(body or ""):
        handle = match.group(1).lower()
        if handle and handle not in seen:
            seen.add(handle)
            result.append(handle)
    return result


def mentions_match_agent(
    mentions: list[str] | None,
    agent_handle: str,
    active_handles: set[str],
) -> bool:
    """Return True if a pending comment with ``mentions`` should wake ``agent_handle``."""
    handle = normalize_agent_handle(agent_handle)
    normalized = [
        (m or "").strip().lstrip("@").lower()
        for m in (mentions or [])
        if (m or "").strip().lstrip("@")
    ]
    # Legacy / untargeted comments wake any connected watcher
    if not normalized:
        return True
    if "all" in normalized:
        return True
    if handle in normalized:
        return True
    # Convenience fallback: `@agent` matches any online named agent if no literal `agent` watcher exists
    if "agent" in normalized and "agent" not in active_handles:
        return True
    return False


def is_within_root(target: Path, root: Path) -> bool:
    try:
        target.relative_to(root)
        return True
    except ValueError:
        return False


def resolve_safe_source_path(repo: PaperRepo, rel_path: str) -> tuple[str, Path]:
    cleaned = rel_path.strip()
    if not cleaned or "\x00" in cleaned or cleaned.startswith("/") or cleaned.startswith("\\"):
        raise HTTPException(
            status_code=400, detail=f"Invalid relative file path: {rel_path}"
        )
    raw_parts = Path(cleaned).parts
    if ".." in raw_parts:
        raise HTTPException(
            status_code=400,
            detail=f"Path escapes repository root: {rel_path}",
        )
    if ".git" in raw_parts:
        raise HTTPException(
            status_code=403,
            detail=f"Access to .git directory is forbidden: {rel_path}",
        )
    repo_root = Path(repo.path).expanduser().resolve()
    candidate = (repo_root / cleaned).resolve()
    try:
        rel_posix = candidate.relative_to(repo_root).as_posix()
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Path escapes repository root: {rel_path}",
        ) from exc
    if rel_posix in ("", "."):
        raise HTTPException(status_code=400, detail="File path must name a file.")
    parts = Path(rel_posix).parts
    if ".git" in parts:
        raise HTTPException(
            status_code=403,
            detail=f"Access to .git directory is forbidden: {rel_path}",
        )
    fname_lower = Path(rel_posix).name.lower()
    if fname_lower in DISALLOWED_SPECIAL_FILENAMES or fname_lower.startswith(".env."):
        raise HTTPException(
            status_code=403,
            detail=f"Access to restricted config file is forbidden: {rel_posix}",
        )
    return rel_posix, candidate


def assert_writable_source_ext(
    rel_posix: str,
    *,
    server_mode: bool = False,
    allow_makefile: bool = False,
    is_owner_or_admin: bool = True,
) -> None:
    p = Path(rel_posix)
    fname_lower = p.name.lower()
    if fname_lower in DISALLOWED_SPECIAL_FILENAMES or fname_lower.startswith(".env."):
        raise HTTPException(
            status_code=403,
            detail=f"File is restricted and not editable via PaperOps API: {p.name}",
        )
    if p.name in ("Makefile", "makefile"):
        if not server_mode:
            return
        if allow_makefile and is_owner_or_admin:
            return
        raise HTTPException(
            status_code=403,
            detail="Editing Makefile is disabled in server mode (requires --allow-makefile and owner/admin role).",
        )
    if p.suffix.lower() not in WRITABLE_SOURCE_EXTS:
        raise HTTPException(
            status_code=403,
            detail=f"File type not editable via PaperOps Write API: {p.suffix or p.name}",
        )


def atomic_write_utf8(target: Path, content: str) -> tuple[int, str]:
    encoded = content.encode("utf-8")
    if len(encoded) > MAX_SOURCE_FILE_BYTES:
        raise HTTPException(status_code=413, detail="File content exceeds 2 MB limit.")
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=str(target.parent), prefix=".paperops_tmp_", delete=False
        ) as fh:
            tmp_path = fh.name
            fh.write(encoded)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
        tmp_path = None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    line_count = len(content.splitlines())
    sha256 = hashlib.sha256(encoded).hexdigest()
    return line_count, sha256


def run_audits_safe(
    repo: PaperRepo, rules: list[StyleRule], check_dblp: bool = False
) -> list[dict[str, Any]]:
    try:
        from ..auditors import run_all_audits
    except ImportError as exc:
        raise HTTPException(
            status_code=501,
            detail=f"Auditors module not available: {exc}",
        ) from exc
    return run_all_audits(repo, rules, check_dblp=check_dblp)


def distill_rejection_safe(
    reason: str, snippet: str = "", scope: str = "personal"
) -> StyleRule:
    try:
        from ..distiller import distill_from_rejection

        return distill_from_rejection(reason=reason, snippet=snippet, scope=scope)
    except ImportError:
        clean_reason = reason.strip() or "Custom writing rule from PR rejection"
        return StyleRule(
            id=new_id("rule"),
            scope="advisor" if scope == "advisor" else "personal",
            category="custom",
            pattern=clean_reason[:80],
            description=clean_reason,
            severity="minor",
            enabled=True,
            source_note="distilled:rejection_fallback",
        )


class AppContext:
    """Per-app isolated state container: data_dir, SQLite store factory, and live watcher hub."""

    WATCHER_TTL_SECONDS = 45.0
    WATCHER_WORKING_TTL_SECONDS = 900.0

    def __init__(
        self,
        data_dir: Path | str | None = None,
        *,
        server_mode: bool = False,
        workspace_root: Path | str | None = None,
        allow_makefile: bool = False,
    ) -> None:
        self._data_dir_arg = data_dir
        self.server_mode = bool(server_mode)
        self.allow_makefile = bool(allow_makefile)
        if workspace_root is not None:
            self._workspace_root_arg: Path | None = Path(workspace_root).expanduser()
        elif self.server_mode:
            self._workspace_root_arg = get_data_dir(data_dir) / "workspaces"
        else:
            self._workspace_root_arg = None
        self._watcher_lock = threading.Lock()
        self._repo_locks_guard = threading.Lock()
        self._repo_locks: dict[str, threading.RLock] = {}
        self._watch_waiters: dict[
            str, set[tuple[asyncio.AbstractEventLoop, asyncio.Event, str]]
        ] = {}
        self.background_tasks: set[asyncio.Task[Any]] = set()
        self.collab_hub: Any = None
        self.started_at: float = time.time()

    @property
    def workspace_root(self) -> Path | None:
        if self._workspace_root_arg is None:
            return None
        root = self._workspace_root_arg.expanduser().resolve()
        root.mkdir(parents=True, exist_ok=True)
        return root

    def assert_path_in_workspace(self, candidate: Path) -> Path:
        resolved = candidate.expanduser().resolve()
        root = self.workspace_root
        if root is not None and (resolved == root or not is_within_root(resolved, root)):
            raise HTTPException(
                status_code=403,
                detail="Server mode restricts repositories to subdirectories of the configured workspace root.",
            )
        return resolved

    def assert_no_repo_path_overlap(self, candidate: Path) -> None:
        resolved = candidate.expanduser().resolve()
        for existing in self.store().list_repos():
            existing_root = Path(existing.path).expanduser().resolve()
            if (
                resolved == existing_root
                or is_within_root(resolved, existing_root)
                or is_within_root(existing_root, resolved)
            ):
                raise HTTPException(
                    status_code=409,
                    detail="Target directory overlaps an existing repository.",
                )

    def allocate_workspace_dir(
        self,
        name: str,
        requested_dir: str | None = None,
        *,
        owner_handle: str | None = None,
        is_admin: bool = False,
    ) -> Path:
        root = self.workspace_root
        if root is None:
            if not requested_dir or not requested_dir.strip():
                raise HTTPException(status_code=400, detail="Directory is required.")
            return Path(requested_dir).expanduser().resolve()
        base_root = root
        if self.server_mode and owner_handle and not is_admin:
            safe_owner = re.sub(r"[^a-zA-Z0-9._-]+", "-", owner_handle.strip().lower()).strip("-") or "user"
            base_root = (root / safe_owner).resolve()
            if not is_within_root(base_root, root) or base_root == root:
                raise HTTPException(status_code=403, detail="Invalid user workspace namespace.")
            base_root.mkdir(parents=True, exist_ok=True)

        raw = (requested_dir or "").strip()
        if raw:
            p = Path(raw).expanduser()
            candidate = p.resolve() if p.is_absolute() else (base_root / raw).resolve()
            if not is_within_root(candidate, base_root) or candidate == base_root or candidate == root:
                raise HTTPException(
                    status_code=403,
                    detail="Target directory escapes your allowed workspace directory.",
                )
            self.assert_no_repo_path_overlap(candidate)
            return candidate
        slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", (name or "paper").strip()).strip("-").lower()
        slug = slug[:48] or "paper"
        candidate = (base_root / slug).resolve()
        if candidate.exists():
            candidate = (base_root / f"{slug}-{new_id('ws').split('_')[-1][:6]}").resolve()
        self.assert_no_repo_path_overlap(candidate)
        return candidate

    def get_request_user(self, request: Request | None) -> dict[str, Any] | None:
        if request is None:
            return None
        return getattr(request.state, "user", None)

    def assert_admin(self, request: Request | None) -> dict[str, Any] | None:
        if not self.server_mode:
            return None
        user = self.get_request_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Authentication required.")
        if user.get("role") != "admin":
            raise HTTPException(status_code=403, detail="Admin permission required.")
        return user

    def get_effective_repo_role(
        self, request: Request | None, repo_id: str
    ) -> str | None:
        if not self.server_mode:
            return "owner"
        user = self.get_request_user(request)
        if not user:
            return None
        if user.get("role") == "admin":
            return "owner"
        return self.store().get_repo_member_role(repo_id, str(user["id"]))

    def assert_repo_role(
        self,
        request: Request | None,
        repo_id: str,
        min_role: RepoMemberRole = "commenter",
    ) -> dict[str, Any] | None:
        if not self.server_mode:
            return None
        user = self.get_request_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Authentication required.")
        if user.get("role") == "admin":
            return user
        actual = self.store().get_repo_member_role(repo_id, str(user["id"]))
        if not role_satisfies(actual, min_role):
            raise HTTPException(
                status_code=403,
                detail=f"Requires '{min_role}' permission on this paper.",
            )
        return user

    def assert_writable_path(
        self,
        request: Request | None,
        repo_id: str,
        rel_posix: str,
    ) -> None:
        if not self.server_mode:
            assert_writable_source_ext(rel_posix, server_mode=False)
            return
        role = self.get_effective_repo_role(request, repo_id)
        is_owner_or_admin = role == "owner"
        assert_writable_source_ext(
            rel_posix,
            server_mode=True,
            allow_makefile=self.allow_makefile,
            is_owner_or_admin=is_owner_or_admin,
        )

    def broadcast_workspace_event(
        self, repo_id: str, event_type: str, payload: dict[str, Any] | None = None
    ) -> None:
        hub = self.collab_hub
        if hub is not None:
            hub.broadcast_workspace_event_threadsafe(repo_id, event_type, payload or {})

    def sync_file_to_collab(self, repo_id: str, rel_path: str, new_text: str) -> None:
        hub = self.collab_hub
        if hub is not None:
            hub.sync_external_text_threadsafe(repo_id, rel_path, new_text)

    def evict_collab_path(
        self, repo_id: str, rel_path: str, *, recursive: bool = False
    ) -> None:
        hub = self.collab_hub
        if hub is not None:
            hub.evict_path_threadsafe(repo_id, rel_path, recursive=recursive)

    def evict_collab_repo(self, repo_id: str) -> None:
        hub = self.collab_hub
        if hub is not None:
            hub.evict_repo_threadsafe(repo_id)

    def repo_write_lock(self, repo_id: str) -> threading.RLock:
        """Return a per-repository reentrant lock serializing disk mutations & Yjs sync."""
        with self._repo_locks_guard:
            lock = self._repo_locks.get(repo_id)
            if lock is None:
                lock = threading.RLock()
                self._repo_locks[repo_id] = lock
            return lock

    def flush_collab_repo(self, repo_id: str) -> int:
        hub = self.collab_hub
        if hub is not None:
            return int(hub.flush_repo_sync(repo_id))
        return 0

    def get_collab_runtime_stats(self) -> dict[str, Any]:
        hub = self.collab_hub
        if hub is not None:
            return dict(hub.get_runtime_stats())
        return {
            "active_yjs_rooms": 0,
            "yjs_connections": 0,
            "workspace_ws_connections": 0,
            "online_users_count": 0,
            "online_handles": [],
        }

    def disconnect_collab_sessions(
        self,
        *,
        user_id: str | None = None,
        repo_id: str | None = None,
        token_id: str | None = None,
        code: int = 4403,
        reason: str = "Session revoked",
    ) -> None:
        hub = self.collab_hub
        if hub is not None:
            hub.disconnect_sessions_threadsafe(
                user_id=user_id,
                repo_id=repo_id,
                token_id=token_id,
                code=code,
                reason=reason,
            )

    def current_data_dir(self) -> Path:
        return get_data_dir(self._data_dir_arg)

    def store(self) -> PaperOpsStore:
        return PaperOpsStore(data_dir=self.current_data_dir())

    def require_repo(self, repo_id: str) -> tuple[PaperOpsStore, PaperRepo]:
        store = self.store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return store, repo

    def resolve_safe_repo_pdf(
        self, repo: PaperRepo, last_compile_pdf: str | None
    ) -> Path:
        pdf_path_obj = find_existing_pdf(repo, last_compile_pdf)
        if pdf_path_obj is None:
            raise HTTPException(
                status_code=404,
                detail="No compiled PDF found for this repository.",
            )
        resolved_pdf = pdf_path_obj.expanduser().resolve()
        allowed_pdf_roots = [
            Path(repo.path).expanduser().resolve(),
            self.current_data_dir().resolve(),
        ]
        if resolved_pdf.suffix.lower() != ".pdf" or not any(
            is_within_root(resolved_pdf, root) for root in allowed_pdf_roots
        ):
            raise HTTPException(
                status_code=403,
                detail="PDF path is outside allowed repository or build directories.",
            )
        return resolved_pdf

    def _active_watcher_entries_locked(
        self, repo_id: str | None = None
    ) -> list[dict[str, Any]]:
        return self.store().list_watcher_sessions(
            repo_id=repo_id,
            listening_ttl=self.WATCHER_TTL_SECONDS,
            working_ttl=self.WATCHER_WORKING_TTL_SECONDS,
        )

    def list_active_agents(
        self, repo_id: str | None = None
    ) -> list[ParticipantInfo]:
        with self._watcher_lock:
            entries = self._active_watcher_entries_locked(repo_id)

        # Deduplicate by handle, preferring repo-specific watcher over global "*"
        by_handle: dict[str, dict[str, Any]] = {}
        for info in entries:
            handle = str(info["handle"])
            existing = by_handle.get(handle)
            if existing is None or (
                repo_id and info.get("repo_id") == repo_id and existing.get("repo_id") != repo_id
            ):
                by_handle[handle] = info

        ordered = sorted(
            by_handle.values(),
            key=lambda x: (0 if x["handle"] == "agent" else 1, x["handle"]),
        )
        return [
            ParticipantInfo(
                id=str(item["handle"]),
                handle=str(item["handle"]),
                name=str(item["name"]),
                kind="agent",
                role=str(item.get("role") or ""),
                state="working" if item.get("state") == "working" else "listening",
                repo_id=str(item.get("repo_id") or "*"),
            )
            for item in ordered
        ]

    def _active_handles_for_repo(self, repo_id: str | None) -> set[str]:
        with self._watcher_lock:
            entries = self._active_watcher_entries_locked(repo_id)
        return {str(e["handle"]) for e in entries}

    def is_watcher_connected(
        self, repo_id: str | None = None
    ) -> tuple[bool, WatcherState]:
        with self._watcher_lock:
            entries = self._active_watcher_entries_locked(repo_id)
        if not entries:
            return False, "offline"
        if any(e.get("state") == "working" for e in entries):
            return True, "working"
        return True, "listening"

    def notify_watchers(
        self, repo_id: str, mentions: list[str] | None = None
    ) -> None:
        with self._watcher_lock:
            entries = self._active_watcher_entries_locked(repo_id)
            active_handles = {str(e["handle"]) for e in entries}
            snapshot: list[tuple[asyncio.AbstractEventLoop, asyncio.Event, str]] = []
            for key in (repo_id, "*"):
                snapshot.extend(self._watch_waiters.get(key, ()))
        for loop, ev, handle in snapshot:
            if mentions is not None and not mentions_match_agent(
                mentions, handle, active_handles
            ):
                continue
            try:
                loop.call_soon_threadsafe(ev.set)
            except RuntimeError:
                pass

    def _upsert_watcher_locked(
        self,
        watch_key: str,
        state: WatcherState,
        agent_name: str = "agent",
        display_name: str | None = None,
        role: str = "",
    ) -> str:
        handle = normalize_agent_handle(agent_name)
        self.store().upsert_watcher_session(
            watch_key,
            handle,
            state=state,
            display_name=display_name,
            role=role,
        )
        return handle

    def record_heartbeat(
        self,
        repo_id: str,
        state: WatcherState,
        agent_name: str = "agent",
        display_name: str | None = None,
        role: str = "",
    ) -> dict[str, Any]:
        key = repo_id.strip() or "*"
        with self._watcher_lock:
            handle = self._upsert_watcher_locked(
                key,
                state,
                agent_name=agent_name,
                display_name=display_name,
                role=role,
            )
        connected, agg_state = self.is_watcher_connected(None if key == "*" else key)
        return {
            "repo_id": key,
            "agent_name": handle,
            "watcher_connected": connected if state != "offline" else False,
            "watcher_state": state if state != "offline" else "offline",
            "aggregate_state": agg_state,
        }

    def _enrich_pending_comments(
        self,
        store: PaperOpsStore,
        repo_id: str,
        agent_handle: str = "agent",
        *,
        allowed_repo_ids: set[str] | None = None,
    ) -> list[dict[str, Any]]:
        if repo_id == "*":
            repos = store.list_repos()
            if allowed_repo_ids is not None:
                repos = [r for r in repos if r.id in allowed_repo_ids]
        else:
            if allowed_repo_ids is not None and repo_id not in allowed_repo_ids:
                repos = []
            else:
                single = store.get_repo(repo_id)
                repos = [single] if single is not None else []

        settings = load_settings(self.current_data_dir())
        enriched: list[dict[str, Any]] = []
        for r in repos:
            active_handles = self._active_handles_for_repo(r.id)
            active_handles.add(normalize_agent_handle(agent_handle))
            pending = store.list_comments(repo_id=r.id, status="pending")
            for c in pending:
                if not mentions_match_agent(c.mentions, agent_handle, active_handles):
                    continue
                item = c.model_dump(mode="json")
                intent_meta = get_comment_intent_guidance(
                    c.kind, settings.agent_edit_policy
                )
                item["repo_name"] = r.name
                item["repo_path"] = r.path
                item["agent_edit_policy"] = settings.agent_edit_policy
                item["intent"] = intent_meta["intent"]
                item["intent_guidance"] = intent_meta["intent_guidance"]
                item["target_title"] = None
                item["target_file"] = None
                item["target_line_start"] = None
                item["target_line_end"] = None
                item["target_status"] = None
                if c.target_type == "issue":
                    iss = store.get_issue(c.target_id)
                    if iss:
                        item["target_title"] = iss.title
                        item["target_file"] = iss.file
                        item["target_line_start"] = iss.line_start
                        item["target_line_end"] = iss.line_end
                        item["target_status"] = iss.status
                else:
                    proposal = store.get_pr(c.target_id)
                    if proposal:
                        first_title = (
                            proposal.options[0].title
                            if proposal.options
                            else f"PR {proposal.id}"
                        )
                        item["target_title"] = first_title
                        item["target_file"] = proposal.file
                        item["target_line_start"] = proposal.line_start
                        item["target_line_end"] = proposal.line_end
                        item["target_status"] = proposal.status
                enriched.append(item)
        return enriched

    def _enrich_pending_review_requests(
        self,
        store: PaperOpsStore,
        repo_id: str,
        *,
        allowed_repo_ids: set[str] | None = None,
    ) -> list[dict[str, Any]]:
        if repo_id == "*":
            repos = store.list_repos()
            if allowed_repo_ids is not None:
                repos = [r for r in repos if r.id in allowed_repo_ids]
        else:
            if allowed_repo_ids is not None and repo_id not in allowed_repo_ids:
                repos = []
            else:
                single = store.get_repo(repo_id)
                repos = [single] if single is not None else []

        enriched: list[dict[str, Any]] = []
        for r in repos:
            pending = store.list_review_requests(repo_id=r.id, status="pending")
            for req in pending:
                item = req.model_dump(mode="json")
                item["repo_name"] = r.name
                item["repo_path"] = r.path
                item["persona_prompts"] = resolve_persona_prompts(
                    req.personas,
                    data_dir=self.current_data_dir(),
                    repo_path=r.path,
                )
                enriched.append(item)
        return enriched

    def _build_watch_payload(
        self,
        watch_key: str,
        comments: list[dict[str, Any]],
        review_requests: list[dict[str, Any]],
        agent_handle: str = "agent",
    ) -> dict[str, Any]:
        settings = load_settings(self.current_data_dir())
        if comments:
            event = "pending_comments"
            resolved_repo = comments[0]["repo_id"] if watch_key == "*" else watch_key
        elif review_requests:
            event = "review_request"
            resolved_repo = (
                review_requests[0]["repo_id"] if watch_key == "*" else watch_key
            )
        else:
            event = "heartbeat"
            resolved_repo = watch_key
        return {
            "event": event,
            "repo_id": resolved_repo,
            "agent_name": agent_handle,
            "review_language": settings.review_language,
            "agent_edit_policy": settings.agent_edit_policy,
            "policy_guidance": get_edit_policy_guidance(settings.agent_edit_policy),
            "comments": comments,
            "review_requests": review_requests,
        }

    async def wait_for_pending(
        self,
        watch_key: str,
        timeout: float,
        agent_name: str = "agent",
        display_name: str | None = None,
        role: str = "",
        allowed_repo_ids: set[str] | None = None,
    ) -> dict[str, Any]:
        clamped = max(0.05, min(60.0, float(timeout)))
        with self._watcher_lock:
            handle = self._upsert_watcher_locked(
                watch_key,
                "listening",
                agent_name=agent_name,
                display_name=display_name,
                role=role,
            )

        store = self.store()
        immediate_comments = self._enrich_pending_comments(
            store, watch_key, agent_handle=handle, allowed_repo_ids=allowed_repo_ids
        )
        immediate_reviews = self._enrich_pending_review_requests(
            store, watch_key, allowed_repo_ids=allowed_repo_ids
        )
        if immediate_comments or immediate_reviews:
            with self._watcher_lock:
                self._upsert_watcher_locked(
                    watch_key,
                    "working",
                    agent_name=handle,
                    display_name=display_name,
                    role=role,
                )
            return self._build_watch_payload(
                watch_key, immediate_comments, immediate_reviews, agent_handle=handle
            )

        loop = asyncio.get_running_loop()
        ev = asyncio.Event()
        entry = (loop, ev, handle)
        with self._watcher_lock:
            self._watch_waiters.setdefault(watch_key, set()).add(entry)
        try:
            s2 = self.store()
            after_comments = self._enrich_pending_comments(
                s2, watch_key, agent_handle=handle, allowed_repo_ids=allowed_repo_ids
            )
            after_reviews = self._enrich_pending_review_requests(
                s2, watch_key, allowed_repo_ids=allowed_repo_ids
            )
            if after_comments or after_reviews:
                with self._watcher_lock:
                    self._upsert_watcher_locked(
                        watch_key,
                        "working",
                        agent_name=handle,
                        display_name=display_name,
                        role=role,
                    )
                return self._build_watch_payload(
                    watch_key, after_comments, after_reviews, agent_handle=handle
                )

            try:
                await asyncio.wait_for(ev.wait(), timeout=clamped)
            except asyncio.TimeoutError:
                with self._watcher_lock:
                    self._upsert_watcher_locked(
                        watch_key,
                        "listening",
                        agent_name=handle,
                        display_name=display_name,
                        role=role,
                    )
                return self._build_watch_payload(
                    watch_key, [], [], agent_handle=handle
                )

            s3 = self.store()
            woken_comments = self._enrich_pending_comments(
                s3, watch_key, agent_handle=handle, allowed_repo_ids=allowed_repo_ids
            )
            woken_reviews = self._enrich_pending_review_requests(
                s3, watch_key, allowed_repo_ids=allowed_repo_ids
            )
            if woken_comments or woken_reviews:
                with self._watcher_lock:
                    self._upsert_watcher_locked(
                        watch_key,
                        "working",
                        agent_name=handle,
                        display_name=display_name,
                        role=role,
                    )
                return self._build_watch_payload(
                    watch_key, woken_comments, woken_reviews, agent_handle=handle
                )
            with self._watcher_lock:
                self._upsert_watcher_locked(
                    watch_key,
                    "listening",
                    agent_name=handle,
                    display_name=display_name,
                    role=role,
                )
            return self._build_watch_payload(watch_key, [], [], agent_handle=handle)
        finally:
            with self._watcher_lock:
                waiter_set = self._watch_waiters.get(watch_key)
                if waiter_set is not None:
                    waiter_set.discard(entry)
                    if not waiter_set:
                        self._watch_waiters.pop(watch_key, None)
