"""WebSocket endpoints for Yjs CRDT live co-editing and real-time workspace synchronization."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect

from ..auth import SESSION_COOKIE_NAME, hash_token, role_satisfies
from ..collab import CollabHub
from .deps import (
    WRITABLE_SOURCE_EXTS,
    AppContext,
    assert_writable_source_ext,
    resolve_safe_source_path,
)


def _resolve_ws_user(ctx: AppContext, ws: WebSocket) -> dict[str, Any] | None:
    if not ctx.server_mode:
        return {
            "id": "local",
            "handle": "me",
            "display_name": "Me",
            "role": "admin",
            "color": "#10b981",
            "token_id": "local",
        }
    token = ws.query_params.get("token") or ws.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        auth_h = ws.headers.get("authorization") or ""
        if auth_h.lower().startswith("bearer "):
            token = auth_h[7:].strip()
    if not token:
        return None
    return ctx.store().resolve_user_by_token_hash(hash_token(token))


def build_router(ctx: AppContext, hub: CollabHub) -> APIRouter:
    router = APIRouter()

    @router.websocket("/ws/workspace/{repo_id}")
    async def workspace_ws(ws: WebSocket, repo_id: str) -> None:
        user = _resolve_ws_user(ctx, ws)
        if user is None:
            await ws.close(code=4401, reason="Unauthorized")
            return
        store = ctx.store()
        repo = store.get_repo(repo_id)
        if repo is None:
            await ws.close(code=4404, reason="Repository not found")
            return
        if ctx.server_mode and user.get("role") != "admin":
            member_role = store.get_repo_member_role(repo_id, str(user["id"]))
            if not role_satisfies(member_role, "commenter"):
                await ws.close(code=4403, reason="Forbidden")
                return

        await ws.accept()
        meta = {
            "user_id": user["id"],
            "token_id": user.get("token_id"),
            "handle": user["handle"],
            "display_name": user["display_name"],
            "color": user.get("color") or "#3b82f6",
            "active_file": None,
            "active_tab": None,
            "active_line": None,
        }
        await hub.register_workspace_client(repo_id, ws, meta)
        try:
            while True:
                msg = await ws.receive_json()
                if not isinstance(msg, dict):
                    continue
                if msg.get("type") == "presence_update":
                    raw_file = msg.get("active_file")
                    active_file = (
                        raw_file[:260]
                        if isinstance(raw_file, str) and raw_file.strip()
                        else None
                    )
                    raw_tab = msg.get("active_tab")
                    active_tab = (
                        raw_tab[:40]
                        if isinstance(raw_tab, str) and raw_tab.strip()
                        else None
                    )
                    raw_line = msg.get("active_line")
                    active_line = (
                        int(raw_line)
                        if isinstance(raw_line, int) and not isinstance(raw_line, bool) and raw_line > 0
                        else None
                    )
                    await hub.update_workspace_client(
                        repo_id,
                        ws,
                        {
                            "active_file": active_file,
                            "active_tab": active_tab,
                            "active_line": active_line,
                        },
                    )
                elif msg.get("type") == "ping":
                    await ws.send_json({"type": "pong"})
        except WebSocketDisconnect:
            pass
        finally:
            await hub.unregister_workspace_client(repo_id, ws)

    @router.websocket("/ws/yjs/{repo_id}")
    async def yjs_file_ws(
        ws: WebSocket,
        repo_id: str,
        path: str = Query(...),
    ) -> None:
        user = _resolve_ws_user(ctx, ws)
        if user is None:
            await ws.close(code=4401, reason="Unauthorized")
            return
        store = ctx.store()
        repo = store.get_repo(repo_id)
        if repo is None:
            await ws.close(code=4404, reason="Repository not found")
            return

        can_edit = True
        is_owner_or_admin = True
        if ctx.server_mode and user.get("role") != "admin":
            member_role = store.get_repo_member_role(repo_id, str(user["id"]))
            if not role_satisfies(member_role, "commenter"):
                await ws.close(code=4403, reason="Forbidden")
                return
            can_edit = role_satisfies(member_role, "editor")
            is_owner_or_admin = member_role == "owner"

        # Validate path & allowed file type BEFORE ws.accept() so .git/config, .latexmkrc,
        # binaries, or disallowed Makefiles can never be opened or written via Yjs WS.
        try:
            rel_posix, _ = resolve_safe_source_path(repo, path)
            p = Path(rel_posix)
            if p.name in ("Makefile", "makefile"):
                if can_edit and ctx.server_mode and not (ctx.allow_makefile and is_owner_or_admin):
                    can_edit = False
            elif p.suffix.lower() not in WRITABLE_SOURCE_EXTS:
                await ws.close(code=4403, reason="File type not allowed in collaborative editor")
                return
            if can_edit:
                assert_writable_source_ext(
                    rel_posix,
                    server_mode=ctx.server_mode,
                    allow_makefile=ctx.allow_makefile,
                    is_owner_or_admin=is_owner_or_admin,
                )
        except HTTPException:
            await ws.close(code=4403, reason="Disallowed file path")
            return

        await ws.accept()
        try:
            await hub.handle_yjs_connection(
                ws,
                repo,
                rel_posix,
                user_meta={
                    "user_id": user["id"],
                    "token_id": user.get("token_id"),
                    "handle": user["handle"],
                    "display_name": user["display_name"],
                    "color": user.get("color") or "#3b82f6",
                },
                can_edit=can_edit,
            )
        except WebSocketDisconnect:
            pass

    return router
