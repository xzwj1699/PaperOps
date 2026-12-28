"""WebSocket endpoints for Yjs CRDT live co-editing and real-time workspace synchronization."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from ..auth import SESSION_COOKIE_NAME, hash_token, role_satisfies
from ..collab import CollabHub
from .deps import AppContext


def _resolve_ws_user(ctx: AppContext, ws: WebSocket) -> dict[str, Any] | None:
    if not ctx.server_mode:
        return {
            "id": "local",
            "handle": "me",
            "display_name": "Me",
            "role": "admin",
            "color": "#10b981",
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
                    raw_line = msg.get("active_line")
                    active_line = (
                        int(raw_line)
                        if isinstance(raw_line, int) and raw_line > 0
                        else None
                    )
                    await hub.update_workspace_client(
                        repo_id,
                        ws,
                        {
                            "active_file": msg.get("active_file"),
                            "active_tab": msg.get("active_tab"),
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
        if ctx.server_mode and user.get("role") != "admin":
            member_role = store.get_repo_member_role(repo_id, str(user["id"]))
            if not role_satisfies(member_role, "commenter"):
                await ws.close(code=4403, reason="Forbidden")
                return
            can_edit = role_satisfies(member_role, "editor")

        await ws.accept()
        try:
            await hub.handle_yjs_connection(
                ws,
                repo,
                path,
                user_meta={
                    "user_id": user["id"],
                    "handle": user["handle"],
                    "display_name": user["display_name"],
                    "color": user.get("color") or "#3b82f6",
                },
                can_edit=can_edit,
            )
        except WebSocketDisconnect:
            pass

    return router
