"""Authentication, invite links, personal access tokens, and repository membership routes."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import shutil
import threading
import time
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from .. import __version__
from ..auth import (
    ROLE_RANK,
    RepoMemberRole,
    SESSION_COOKIE_NAME,
    extract_request_token,
    generate_invite_code,
    generate_token,
    hash_password,
    hash_token,
    normalize_handle,
    pick_cursor_color,
    validate_handle,
    verify_password,
)
from .deps import AppContext


class SetupAdminRequest(BaseModel):
    handle: str
    display_name: str
    password: str


class LoginRequest(BaseModel):
    handle: str
    password: str


class RegisterWithInviteRequest(BaseModel):
    invite_code: str
    handle: str
    display_name: str
    password: str


class CreatePatRequest(BaseModel):
    label: str = Field(default="Local Agent")


class CreateInviteRequest(BaseModel):
    project_role: RepoMemberRole = "editor"
    max_uses: int = Field(default=0, ge=0, le=500)
    expires_hours: int = Field(default=168, ge=1, le=24 * 365)


class UpdateMemberRoleRequest(BaseModel):
    role: RepoMemberRole


class AdminUpdateUserRequest(BaseModel):
    role: Literal["admin", "member"] | None = None
    reset_password: str | None = None


class AdminCreateInviteRequest(BaseModel):
    max_uses: int = Field(default=10, ge=0, le=500)
    expires_hours: int = Field(default=168, ge=1, le=24 * 365)


def _dir_size_mb(root: Path, max_files: int = 4000) -> float:
    if not root.is_dir():
        return 0.0
    total = 0
    seen = 0
    try:
        for dirpath, _, filenames in os.walk(root):
            for fname in filenames:
                seen += 1
                if seen > max_files:
                    return round(total / (1024 * 1024), 2)
                try:
                    total += (Path(dirpath) / fname).stat().st_size
                except OSError:
                    continue
    except OSError:
        return 0.0
    return round(total / (1024 * 1024), 2)


def _iso_after_hours(hours: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=hours)).replace(
        microsecond=0
    ).isoformat()


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=30 * 24 * 3600,
        path="/",
    )


_LOGIN_WINDOW_SECONDS = 300.0
_LOGIN_MAX_FAILURES = 15


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()
    _login_failures: dict[str, list[float]] = {}
    _login_lock = threading.Lock()

    def _check_login_rate_limit(key: str) -> None:
        now = time.monotonic()
        with _login_lock:
            recent = [t for t in _login_failures.get(key, []) if now - t < _LOGIN_WINDOW_SECONDS]
            if recent:
                _login_failures[key] = recent
            else:
                _login_failures.pop(key, None)
            if len(recent) >= _LOGIN_MAX_FAILURES:
                raise HTTPException(
                    status_code=429,
                    detail="Too many failed sign-in attempts. Please wait a few minutes and try again.",
                )

    def _record_login_failure(key: str) -> None:
        now = time.monotonic()
        with _login_lock:
            recent = [t for t in _login_failures.get(key, []) if now - t < _LOGIN_WINDOW_SECONDS]
            recent.append(now)
            _login_failures[key] = recent

    def _clear_login_failures(key: str) -> None:
        with _login_lock:
            _login_failures.pop(key, None)

    @router.get("/api/auth/status")
    def auth_status(request: Request) -> dict[str, Any]:
        store = ctx.store()
        if not ctx.server_mode:
            return {
                "server_mode": False,
                "needs_setup": False,
                "authenticated": True,
                "user": None,
                "workspace_root_locked": ctx.workspace_root is not None,
            }
        user_count = store.count_users()
        user = ctx.get_request_user(request)
        if user is None:
            raw = extract_request_token(request)
            if raw:
                user = store.resolve_user_by_token_hash(hash_token(raw))
        return {
            "server_mode": True,
            "needs_setup": user_count == 0,
            "authenticated": user is not None,
            "user": user,
            "workspace_root_locked": ctx.workspace_root is not None,
        }

    @router.post("/api/auth/setup")
    def setup_initial_admin(body: SetupAdminRequest, response: Response) -> dict[str, Any]:
        store = ctx.store()
        try:
            handle = validate_handle(body.handle)
            pw_hash = hash_password(body.password)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        display_name = body.display_name.strip() or handle
        user = store.create_initial_admin_atomic(
            handle=handle,
            display_name=display_name,
            password_hash=pw_hash,
            color=pick_cursor_color(handle),
        )
        if user is None:
            raise HTTPException(
                status_code=409,
                detail="Admin account is already initialized. Please sign in or use an invite link.",
            )

        raw_tok, tok_hash = generate_token("po_sess")
        store.create_auth_token(
            user_id=str(user["id"]),
            token_hash=tok_hash,
            kind="session",
            label="Web Session",
            expires_at=_iso_after_hours(24 * 30),
        )
        _set_session_cookie(response, raw_tok)
        return {"user": user, "token": raw_tok}

    @router.post("/api/auth/login")
    def login(body: LoginRequest, request: Request, response: Response) -> dict[str, Any]:
        store = ctx.store()
        handle = normalize_handle(body.handle)
        client_ip = request.client.host if request.client else "unknown"
        rate_key = f"{client_ip}:{handle}"
        _check_login_rate_limit(rate_key)
        rec = store.get_user_by_handle(handle, include_hash=True)
        if (
            not rec
            or len(body.password) > 256
            or not verify_password(body.password, str(rec.get("password_hash") or ""))
        ):
            _record_login_failure(rate_key)
            raise HTTPException(status_code=401, detail="Invalid handle or password.")
        _clear_login_failures(rate_key)
        rec.pop("password_hash", None)

        raw_tok, tok_hash = generate_token("po_sess")
        store.create_auth_token(
            user_id=str(rec["id"]),
            token_hash=tok_hash,
            kind="session",
            label="Web Session",
            expires_at=_iso_after_hours(24 * 30),
        )
        _set_session_cookie(response, raw_tok)
        return {"user": rec, "token": raw_tok}

    @router.post("/api/auth/logout")
    def logout(request: Request, response: Response) -> dict[str, Any]:
        raw = extract_request_token(request)
        if raw:
            tok_id = ctx.store().delete_auth_token_by_hash(hash_token(raw))
            if tok_id:
                ctx.disconnect_collab_sessions(
                    token_id=tok_id, code=4401, reason="Logged out"
                )
        response.delete_cookie(SESSION_COOKIE_NAME, path="/")
        return {"ok": True}

    @router.get("/api/auth/invites/{code}")
    def inspect_invite(code: str) -> dict[str, Any]:
        store = ctx.store()
        inv = store.get_invite_link(code.strip())
        if not inv or inv["revoked"]:
            raise HTTPException(status_code=404, detail="Invite link is invalid or revoked.")
        now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
        if inv.get("expires_at") and str(inv["expires_at"]) < now_iso:
            raise HTTPException(status_code=410, detail="Invite link has expired.")
        if inv["max_uses"] > 0 and inv["uses_count"] >= inv["max_uses"]:
            raise HTTPException(status_code=410, detail="Invite link has reached its use limit.")

        repo_name: str | None = None
        if inv.get("repo_id"):
            repo = store.get_repo(str(inv["repo_id"]))
            repo_name = repo.name if repo else None
        return {
            "valid": True,
            "code": inv["code"],
            "repo_id": inv.get("repo_id"),
            "repo_name": repo_name,
            "project_role": inv["project_role"],
            "expires_at": inv.get("expires_at"),
        }

    @router.post("/api/auth/register")
    def register_with_invite(
        body: RegisterWithInviteRequest, response: Response
    ) -> dict[str, Any]:
        store = ctx.store()
        try:
            handle = validate_handle(body.handle)
            pw_hash = hash_password(body.password)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        display_name = body.display_name.strip() or handle
        status, user, joined_repo_id = store.register_user_with_invite_atomic(
            invite_code=body.invite_code.strip(),
            handle=handle,
            display_name=display_name,
            password_hash=pw_hash,
            color=pick_cursor_color(handle),
        )
        if status == "invalid":
            raise HTTPException(status_code=404, detail="Invite link is invalid or revoked.")
        if status == "expired":
            raise HTTPException(status_code=410, detail="Invite link has expired.")
        if status == "exhausted":
            raise HTTPException(status_code=410, detail="Invite link has reached its use limit.")
        if status == "handle_taken" or user is None:
            raise HTTPException(status_code=409, detail=f"Handle @{handle} is already taken.")

        raw_tok, tok_hash = generate_token("po_sess")
        store.create_auth_token(
            user_id=str(user["id"]),
            token_hash=tok_hash,
            kind="session",
            label="Web Session",
            expires_at=_iso_after_hours(24 * 30),
        )
        _set_session_cookie(response, raw_tok)
        return {"user": user, "token": raw_tok, "joined_repo_id": joined_repo_id}

    @router.post("/api/auth/invites/{code}/accept")
    def accept_invite_logged_in(code: str, request: Request) -> dict[str, Any]:
        user = ctx.get_request_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Sign in first to accept this invite.")
        store = ctx.store()
        inv = store.get_invite_link(code.strip())
        if not inv or inv["revoked"]:
            raise HTTPException(status_code=404, detail="Invite link is invalid or revoked.")
        now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
        if inv.get("expires_at") and str(inv["expires_at"]) < now_iso:
            raise HTTPException(status_code=410, detail="Invite link has expired.")
        if not store.consume_invite_link(str(inv["code"])):
            raise HTTPException(status_code=410, detail="Invite link has reached its use limit.")
        effective_role = str(inv["project_role"])
        if inv.get("repo_id"):
            existing_role = store.get_repo_member_role(
                str(inv["repo_id"]), str(user["id"])
            )
            if existing_role and ROLE_RANK.get(existing_role, 0) > ROLE_RANK.get(
                effective_role, 0
            ):
                effective_role = existing_role
            else:
                store.set_repo_member(
                    str(inv["repo_id"]), str(user["id"]), effective_role
                )
        return {"ok": True, "repo_id": inv.get("repo_id"), "role": effective_role}

    # --- Personal Access Tokens (for local Open Agent `paperops watch --url ... --token ...`) ---

    @router.get("/api/auth/tokens")
    def list_personal_tokens(request: Request) -> list[dict[str, Any]]:
        user = ctx.get_request_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Authentication required.")
        return ctx.store().list_user_tokens(str(user["id"]), kind="pat")

    @router.post("/api/auth/tokens")
    def create_personal_token(body: CreatePatRequest, request: Request) -> dict[str, Any]:
        user = ctx.get_request_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Authentication required.")
        raw_tok, tok_hash = generate_token("po_pat")
        record = ctx.store().create_auth_token(
            user_id=str(user["id"]),
            token_hash=tok_hash,
            kind="pat",
            label=(body.label or "Local Agent").strip()[:60],
            expires_at=None,
        )
        return {**record, "token": raw_tok}

    @router.delete("/api/auth/tokens/{token_id}")
    def revoke_personal_token(token_id: str, request: Request) -> dict[str, Any]:
        user = ctx.get_request_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Authentication required.")
        deleted = ctx.store().delete_user_token(str(user["id"]), token_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Token not found.")
        ctx.disconnect_collab_sessions(
            token_id=token_id, code=4401, reason="Token revoked"
        )
        return {"deleted": True, "id": token_id}

    # --- Repo Members & Invite Links ---

    @router.get("/api/repos/{repo_id}/members")
    def list_repo_members(repo_id: str, request: Request) -> list[dict[str, Any]]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        return store.list_repo_members(repo_id)

    @router.patch("/api/repos/{repo_id}/members/{user_id}")
    def update_repo_member(
        repo_id: str, user_id: str, body: UpdateMemberRoleRequest, request: Request
    ) -> dict[str, Any]:
        caller = ctx.assert_repo_role(request, repo_id, "owner")
        store, _ = ctx.require_repo(repo_id)
        if store.get_user_by_id(user_id) is None:
            raise HTTPException(status_code=404, detail="User not found.")
        current_role = store.get_repo_member_role(repo_id, user_id)
        if current_role == "owner" and body.role != "owner":
            owners = [
                m for m in store.list_repo_members(repo_id) if m.get("repo_role") == "owner"
            ]
            if len(owners) <= 1 and not (caller and caller.get("role") == "admin"):
                raise HTTPException(
                    status_code=400, detail="Cannot demote the last owner of this paper."
                )
        store.set_repo_member(repo_id, user_id, body.role)
        # Immediately drop active Yjs/workspace sockets so demoted users reconnect with updated permissions
        ctx.disconnect_collab_sessions(
            user_id=user_id,
            repo_id=repo_id,
            code=4403,
            reason="Permissions updated",
        )
        return {"ok": True, "repo_id": repo_id, "user_id": user_id, "role": body.role}

    @router.delete("/api/repos/{repo_id}/members/{user_id}")
    def remove_repo_member(repo_id: str, user_id: str, request: Request) -> dict[str, Any]:
        caller = ctx.assert_repo_role(request, repo_id, "owner")
        store, _ = ctx.require_repo(repo_id)
        current_role = store.get_repo_member_role(repo_id, user_id)
        if current_role == "owner":
            owners = [
                m for m in store.list_repo_members(repo_id) if m.get("repo_role") == "owner"
            ]
            if len(owners) <= 1 and not (caller and caller.get("role") == "admin"):
                raise HTTPException(
                    status_code=400, detail="Cannot remove the last owner of this paper."
                )
        store.remove_repo_member(repo_id, user_id)
        ctx.disconnect_collab_sessions(
            user_id=user_id,
            repo_id=repo_id,
            code=4403,
            reason="Membership removed",
        )
        return {"deleted": True, "repo_id": repo_id, "user_id": user_id}

    @router.get("/api/repos/{repo_id}/invites")
    def list_repo_invites(repo_id: str, request: Request) -> list[dict[str, Any]]:
        ctx.assert_repo_role(request, repo_id, "owner")
        store, _ = ctx.require_repo(repo_id)
        return store.list_invite_links(repo_id=repo_id)

    @router.post("/api/repos/{repo_id}/invites")
    def create_repo_invite(
        repo_id: str, body: CreateInviteRequest, request: Request
    ) -> dict[str, Any]:
        user = ctx.assert_repo_role(request, repo_id, "owner")
        store, _ = ctx.require_repo(repo_id)
        code = generate_invite_code()
        return store.create_invite_link(
            code=code,
            created_by=str(user["id"]) if user else "local",
            repo_id=repo_id,
            project_role=body.project_role,
            max_uses=body.max_uses,
            expires_at=_iso_after_hours(body.expires_hours),
        )

    @router.delete("/api/auth/invites/{code}")
    def revoke_invite(code: str, request: Request) -> dict[str, Any]:
        store = ctx.store()
        inv = store.get_invite_link(code)
        if not inv:
            raise HTTPException(status_code=404, detail="Invite link not found.")
        if inv.get("repo_id"):
            ctx.assert_repo_role(request, str(inv["repo_id"]), "owner")
        elif ctx.server_mode:
            user = ctx.get_request_user(request)
            if not user or user.get("role") != "admin":
                raise HTTPException(status_code=403, detail="Admin role required.")
        store.revoke_invite_link(code)
        return {"revoked": True, "code": code}

    # --- Server Admin Operations Panel (Server Mode + Admin Only) ---

    def _require_server_admin(request: Request) -> dict[str, Any]:
        if not ctx.server_mode:
            raise HTTPException(
                status_code=404,
                detail="Admin operations panel is only available in multiplayer server mode.",
            )
        admin = ctx.assert_admin(request)
        if not admin:
            raise HTTPException(status_code=403, detail="Admin permission required.")
        return admin

    @router.get("/api/admin/overview")
    def admin_overview(request: Request) -> dict[str, Any]:
        _require_server_admin(request)
        store = ctx.store()
        disk_root = ctx.workspace_root or ctx.current_data_dir()
        disk_total_gb = 0.0
        disk_used_gb = 0.0
        disk_free_gb = 0.0
        try:
            du = shutil.disk_usage(disk_root)
            gb = 1024 ** 3
            disk_total_gb = round(du.total / gb, 1)
            disk_used_gb = round(du.used / gb, 1)
            disk_free_gb = round(du.free / gb, 1)
        except OSError:
            pass

        users = store.list_admin_users_summary()
        repos_raw = store.list_admin_repos_summary()
        repos = []
        for r in repos_raw:
            repos.append({**r, "disk_mb": _dir_size_mb(Path(r["path"]))})

        all_invites = store.list_invite_links(repo_id=None)
        server_invites = [inv for inv in all_invites if not inv.get("repo_id")]

        with ctx._watcher_lock:
            watcher_rows = ctx._active_watcher_entries_locked(repo_id=None)
        active_watchers = [
            {
                "repo_id": str(w.get("repo_id") or "*"),
                "handle": str(w.get("handle") or "agent"),
                "display_name": str(w.get("display_name") or w.get("handle") or "Agent"),
                "state": str(w.get("state") or "listening"),
            }
            for w in watcher_rows
        ]

        return {
            "server": {
                "version": __version__,
                "server_mode": ctx.server_mode,
                "allow_makefile": ctx.allow_makefile,
                "workspace_root": str(ctx.workspace_root) if ctx.workspace_root else None,
                "uptime_seconds": max(0, int(time.time() - ctx.started_at)),
                "disk_total_gb": disk_total_gb,
                "disk_used_gb": disk_used_gb,
                "disk_free_gb": disk_free_gb,
            },
            "runtime": {
                **ctx.get_collab_runtime_stats(),
                "active_watchers": active_watchers,
            },
            "users": users,
            "repos": repos,
            "server_invites": server_invites,
        }

    @router.patch("/api/admin/users/{user_id}")
    def admin_update_user(
        user_id: str, body: AdminUpdateUserRequest, request: Request
    ) -> dict[str, Any]:
        caller = _require_server_admin(request)
        store = ctx.store()
        target = store.get_user_by_id(user_id)
        if not target:
            raise HTTPException(status_code=404, detail="User not found.")

        updated = target
        if body.role is not None and body.role != target["role"]:
            if target["id"] == caller["id"] and body.role != "admin":
                raise HTTPException(
                    status_code=400,
                    detail="Cannot demote your own admin account.",
                )
            if target["role"] == "admin" and body.role != "admin" and store.count_admins() <= 1:
                raise HTTPException(
                    status_code=400,
                    detail="Cannot demote the last remaining server admin.",
                )
            res = store.update_user_role(user_id, body.role)
            if res is None:
                raise HTTPException(status_code=404, detail="User not found.")
            updated = res

        password_reset = False
        if body.reset_password is not None and body.reset_password.strip():
            try:
                pw_hash = hash_password(body.reset_password)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            store.update_user_password_hash(user_id, pw_hash, revoke_sessions=True)
            ctx.disconnect_collab_sessions(
                user_id=user_id, code=4401, reason="Password reset by admin"
            )
            password_reset = True

        return {"user": updated, "password_reset": password_reset}

    @router.delete("/api/admin/users/{user_id}")
    def admin_delete_user(user_id: str, request: Request) -> dict[str, Any]:
        caller = _require_server_admin(request)
        store = ctx.store()
        target = store.get_user_by_id(user_id)
        if not target:
            raise HTTPException(status_code=404, detail="User not found.")
        if target["id"] == caller["id"]:
            raise HTTPException(
                status_code=400, detail="Cannot delete your own admin account."
            )
        if target["role"] == "admin" and store.count_admins() <= 1:
            raise HTTPException(
                status_code=400, detail="Cannot delete the last remaining server admin."
            )
        store.delete_user(user_id)
        ctx.disconnect_collab_sessions(
            user_id=user_id, code=4401, reason="Account removed by admin"
        )
        return {"deleted": True, "user_id": user_id}

    @router.post("/api/admin/invites")
    def admin_create_server_invite(
        body: AdminCreateInviteRequest, request: Request
    ) -> dict[str, Any]:
        caller = _require_server_admin(request)
        store = ctx.store()
        code = generate_invite_code()
        return store.create_invite_link(
            code=code,
            created_by=str(caller["id"]),
            repo_id=None,
            project_role="editor",
            max_uses=body.max_uses,
            expires_at=_iso_after_hours(body.expires_hours),
        )

    return router
