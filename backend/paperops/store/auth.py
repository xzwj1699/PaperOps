"""Multiplayer users, auth tokens, invite links, and repository membership persistence."""

from __future__ import annotations

import sqlite3
from typing import Any

from ..models import PaperRepo, utc_now_iso


class AuthStoreMixin:
    # --- Multiplayer Users, Tokens, Invites & Repo Members ---

    def count_users(self) -> int:
        with self._conn() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
            return int(row["cnt"] or 0)

    def _row_to_user(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": str(row["id"]),
            "handle": str(row["handle"]),
            "display_name": str(row["display_name"]),
            "role": str(row["role"]),
            "color": str(row["color"]),
            "created_at": str(row["created_at"]),
        }

    def create_user(
        self,
        *,
        handle: str,
        display_name: str,
        password_hash: str,
        role: str = "member",
        color: str = "#3b82f6",
    ) -> dict[str, Any]:
        from ..models import new_id

        uid = new_id("usr")
        now = utc_now_iso()
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO users (id, handle, display_name, role, color, password_hash, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (uid, handle, display_name, role, color, password_hash, now),
            )
            row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        return self._row_to_user(row)

    def create_initial_admin_atomic(
        self,
        *,
        handle: str,
        display_name: str,
        password_hash: str,
        color: str,
    ) -> dict[str, Any] | None:
        """Atomically create the initial admin user iff zero users exist (prevents TOCTOU double-admin)."""
        from ..models import new_id

        uid = new_id("usr")
        now = utc_now_iso()
        with self._conn(immediate=True) as conn:
            cnt_row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
            if cnt_row and int(cnt_row["cnt"]) > 0:
                return None
            conn.execute(
                """
                INSERT INTO users (id, handle, display_name, role, color, password_hash, created_at)
                VALUES (?, ?, ?, 'admin', ?, ?, ?)
                """,
                (uid, handle, display_name, color, password_hash, now),
            )
            repo_rows = conn.execute("SELECT id FROM repos").fetchall()
            for r in repo_rows:
                conn.execute(
                    """
                    INSERT INTO repo_members (repo_id, user_id, role, added_at)
                    VALUES (?, ?, 'owner', ?)
                    ON CONFLICT(repo_id, user_id) DO UPDATE SET role = 'owner'
                    """,
                    (str(r["id"]), uid, now),
                )
            row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        return self._row_to_user(row)

    def register_user_with_invite_atomic(
        self,
        *,
        invite_code: str,
        handle: str,
        display_name: str,
        password_hash: str,
        color: str,
    ) -> tuple[str, dict[str, Any] | None, str | None]:
        """Atomically validate+consume invite and create user in ONE IMMEDIATE transaction.

        Returns (status, user_or_None, joined_repo_id) where status is one of:
        'ok', 'invalid', 'expired', 'exhausted', 'handle_taken'.
        """
        from ..models import new_id

        now = utc_now_iso()
        uid = new_id("usr")
        with self._conn(immediate=True) as conn:
            inv = conn.execute(
                "SELECT * FROM invite_links WHERE code = ?", (invite_code,)
            ).fetchone()
            if not inv or inv["revoked"]:
                return "invalid", None, None
            if inv["expires_at"] and str(inv["expires_at"]) < now:
                return "expired", None, None
            if int(inv["max_uses"]) > 0 and int(inv["uses_count"]) >= int(inv["max_uses"]):
                return "exhausted", None, None
            existing = conn.execute(
                "SELECT id FROM users WHERE handle = ?", (handle,)
            ).fetchone()
            if existing is not None:
                return "handle_taken", None, None

            cur = conn.execute(
                """
                UPDATE invite_links
                SET uses_count = uses_count + 1
                WHERE code = ?
                  AND revoked = 0
                  AND (expires_at IS NULL OR expires_at >= ?)
                  AND (max_uses = 0 OR uses_count < max_uses)
                """,
                (invite_code, now),
            )
            if not cur.rowcount:
                return "exhausted", None, None

            conn.execute(
                """
                INSERT INTO users (id, handle, display_name, role, color, password_hash, created_at)
                VALUES (?, ?, ?, 'member', ?, ?, ?)
                """,
                (uid, handle, display_name, color, password_hash, now),
            )
            joined_repo_id = str(inv["repo_id"]) if inv["repo_id"] else None
            if joined_repo_id:
                conn.execute(
                    """
                    INSERT INTO repo_members (repo_id, user_id, role, added_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(repo_id, user_id) DO UPDATE SET role = excluded.role
                    """,
                    (joined_repo_id, uid, str(inv["project_role"]), now),
                )
            row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        return "ok", self._row_to_user(row), joined_repo_id

    def get_user_by_handle(self, handle: str, *, include_hash: bool = False) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE handle = ?", (handle.strip().lower(),)
            ).fetchone()
        if not row:
            return None
        out = self._row_to_user(row)
        if include_hash:
            out["password_hash"] = str(row["password_hash"])
        return out

    def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return self._row_to_user(row) if row else None

    def list_users(self) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute("SELECT * FROM users ORDER BY created_at ASC").fetchall()
        return [self._row_to_user(r) for r in rows]

    def create_auth_token(
        self,
        *,
        user_id: str,
        token_hash: str,
        kind: str = "session",
        label: str = "",
        expires_at: str | None = None,
    ) -> dict[str, Any]:
        from ..models import new_id

        tid = new_id("tok")
        now = utc_now_iso()
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO auth_tokens (id, token_hash, user_id, kind, label, created_at, expires_at, last_used_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (tid, token_hash, user_id, kind, label, now, expires_at, now),
            )
        return {
            "id": tid,
            "user_id": user_id,
            "kind": kind,
            "label": label,
            "created_at": now,
            "expires_at": expires_at,
            "last_used_at": now,
        }

    def resolve_user_by_token_hash(self, token_hash: str) -> dict[str, Any] | None:
        now_iso = utc_now_iso()
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT u.*, t.id AS tok_id, t.expires_at AS tok_expires_at
                FROM auth_tokens t
                JOIN users u ON u.id = t.user_id
                WHERE t.token_hash = ?
                """,
                (token_hash,),
            ).fetchone()
            if not row:
                return None
            exp = row["tok_expires_at"]
            if exp and str(exp) < now_iso:
                conn.execute("DELETE FROM auth_tokens WHERE id = ?", (row["tok_id"],))
                return None
            conn.execute(
                "UPDATE auth_tokens SET last_used_at = ? WHERE id = ?",
                (now_iso, row["tok_id"]),
            )
        user_dict = self._row_to_user(row)
        user_dict["token_id"] = str(row["tok_id"])
        return user_dict

    def delete_auth_token_by_hash(self, token_hash: str) -> str | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT id FROM auth_tokens WHERE token_hash = ?", (token_hash,)
            ).fetchone()
            if not row:
                return None
            tok_id = str(row["id"])
            conn.execute("DELETE FROM auth_tokens WHERE id = ?", (tok_id,))
            return tok_id

    def list_user_tokens(self, user_id: str, kind: str = "pat") -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT id, user_id, kind, label, created_at, expires_at, last_used_at
                FROM auth_tokens
                WHERE user_id = ? AND kind = ?
                ORDER BY created_at DESC
                """,
                (user_id, kind),
            ).fetchall()
        return [dict(r) for r in rows]

    def delete_user_token(self, user_id: str, token_id: str) -> bool:
        with self._conn() as conn:
            cur = conn.execute(
                "DELETE FROM auth_tokens WHERE id = ? AND user_id = ?",
                (token_id, user_id),
            )
            return bool(cur.rowcount)

    def create_invite_link(
        self,
        *,
        code: str,
        created_by: str,
        repo_id: str | None = None,
        project_role: str = "editor",
        max_uses: int = 0,
        expires_at: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO invite_links (code, repo_id, project_role, created_by, max_uses, uses_count, expires_at, revoked, created_at)
                VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?)
                """,
                (code, repo_id, project_role, created_by, max_uses, expires_at, now),
            )
            row = conn.execute("SELECT * FROM invite_links WHERE code = ?", (code,)).fetchone()
        return dict(row)

    def get_invite_link(self, code: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM invite_links WHERE code = ?", (code,)).fetchone()
        return dict(row) if row else None

    def list_invite_links(self, repo_id: str | None = None) -> list[dict[str, Any]]:
        with self._conn() as conn:
            if repo_id is not None:
                rows = conn.execute(
                    "SELECT * FROM invite_links WHERE repo_id = ? AND revoked = 0 ORDER BY created_at DESC",
                    (repo_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM invite_links WHERE revoked = 0 ORDER BY created_at DESC"
                ).fetchall()
        return [dict(r) for r in rows]

    def consume_invite_link(self, code: str) -> bool:
        now_iso = utc_now_iso()
        with self._conn() as conn:
            cur = conn.execute(
                """
                UPDATE invite_links
                SET uses_count = uses_count + 1
                WHERE code = ?
                  AND revoked = 0
                  AND (expires_at IS NULL OR expires_at >= ?)
                  AND (max_uses = 0 OR uses_count < max_uses)
                """,
                (code, now_iso),
            )
            return bool(cur.rowcount)

    def revoke_invite_link(self, code: str) -> bool:
        with self._conn() as conn:
            cur = conn.execute("UPDATE invite_links SET revoked = 1 WHERE code = ?", (code,))
            return bool(cur.rowcount)

    def set_repo_member(self, repo_id: str, user_id: str, role: str = "editor") -> None:
        now = utc_now_iso()
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO repo_members (repo_id, user_id, role, added_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(repo_id, user_id) DO UPDATE SET role = excluded.role
                """,
                (repo_id, user_id, role, now),
            )

    def remove_repo_member(self, repo_id: str, user_id: str) -> bool:
        with self._conn() as conn:
            cur = conn.execute(
                "DELETE FROM repo_members WHERE repo_id = ? AND user_id = ?",
                (repo_id, user_id),
            )
            return bool(cur.rowcount)

    def get_repo_member_role(self, repo_id: str, user_id: str) -> str | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT role FROM repo_members WHERE repo_id = ? AND user_id = ?",
                (repo_id, user_id),
            ).fetchone()
        return str(row["role"]) if row else None

    def list_repo_members(self, repo_id: str) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT u.id, u.handle, u.display_name, u.role AS system_role, u.color,
                       m.role AS repo_role, m.added_at
                FROM repo_members m
                JOIN users u ON u.id = m.user_id
                WHERE m.repo_id = ?
                ORDER BY
                    CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END,
                    m.added_at ASC
                """,
                (repo_id,),
            ).fetchall()
        return [dict(r) for r in rows]

    def list_repos_for_user(self, user_id: str, *, is_admin: bool = False) -> list[PaperRepo]:
        if is_admin:
            return [r.model_copy(update={"repo_role": "owner"}) for r in self.list_repos()]
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT r.*, m.role AS member_role
                FROM repos r
                JOIN repo_members m ON m.repo_id = r.id
                WHERE m.user_id = ?
                ORDER BY r.created_at DESC
                """,
                (user_id,),
            ).fetchall()
        return [
            self._row_to_repo(r).model_copy(update={"repo_role": str(r["member_role"])})
            for r in rows
        ]
