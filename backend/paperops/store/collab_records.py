"""Comments, change receipts, review requests, workspace fingerprint, and watcher session persistence."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import time
from typing import Any

from ..models import (
    ChangeReceipt,
    ChangeStatus,
    ReviewComment,
    ReviewRequest,
    ReviewRequestStatus,
    utc_now_iso,
)


class CollabRecordsStoreMixin:
    # --- Comments ---

    @staticmethod
    def _row_to_comment(row: sqlite3.Row) -> ReviewComment:
        keys = set(row.keys())
        raw_mentions = row["mentions_json"] if "mentions_json" in keys else "[]"
        try:
            parsed_mentions = json.loads(raw_mentions or "[]")
            if not isinstance(parsed_mentions, list):
                parsed_mentions = []
        except Exception:
            parsed_mentions = []
        return ReviewComment(
            id=row["id"],
            repo_id=row["repo_id"],
            target_type=row["target_type"],
            target_id=row["target_id"],
            author=row["author"],
            author_id=row["author_id"] if "author_id" in keys else None,
            author_name=row["author_name"] if "author_name" in keys else None,
            mentions=[str(m).strip().lower() for m in parsed_mentions if str(m).strip()],
            kind=row["kind"],
            body=row["body"],
            status=row["status"],
            linked_pr_id=row["linked_pr_id"],
            conversation_id=row["conversation_id"],
            created_at=row["created_at"],
        )

    @staticmethod
    def _comment_counts_with_conn(
        conn: sqlite3.Connection, repo_id: str
    ) -> dict[str, dict[str, int]]:
        rows = conn.execute(
            """
            SELECT target_id,
                   COUNT(*) AS total,
                   SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending
            FROM comments
            WHERE repo_id = ?
            GROUP BY target_id
            """,
            (repo_id,),
        ).fetchall()
        return {
            r["target_id"]: {
                "total": int(r["total"] or 0),
                "pending": int(r["pending"] or 0),
            }
            for r in rows
        }

    @staticmethod
    def _unified_issue_comment_counts_with_conn(
        conn: sqlite3.Connection, repo_id: str
    ) -> dict[str, dict[str, int]]:
        """Aggregate issue comment counts including comments on any PR linked to that issue."""
        counts = CollabRecordsStoreMixin._comment_counts_with_conn(conn, repo_id)
        rows = conn.execute(
            """
            SELECT p.issue_id AS issue_id,
                   COUNT(c.id) AS total,
                   SUM(CASE WHEN c.status = 'pending' THEN 1 ELSE 0 END) AS pending
            FROM comments c
            JOIN prs p ON p.id = c.target_id AND p.repo_id = c.repo_id
            WHERE c.repo_id = ?
              AND c.target_type = 'pr'
              AND p.issue_id IS NOT NULL
            GROUP BY p.issue_id
            """,
            (repo_id,),
        ).fetchall()
        merged: dict[str, dict[str, int]] = {
            k: dict(v) for k, v in counts.items()
        }
        for r in rows:
            iss_id = str(r["issue_id"])
            entry = merged.setdefault(iss_id, {"total": 0, "pending": 0})
            entry["total"] += int(r["total"] or 0)
            entry["pending"] += int(r["pending"] or 0)
        return merged

    def comment_counts_by_target(self, repo_id: str) -> dict[str, dict[str, int]]:
        with self._conn() as conn:
            return self._comment_counts_with_conn(conn, repo_id)

    def create_comment(
        self,
        comment: ReviewComment,
        resolve_comment_id: str | None = None,
    ) -> ReviewComment:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO comments (
                    id, repo_id, target_type, target_id, author, author_id, author_name,
                    mentions_json, kind, body, status, linked_pr_id, conversation_id, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    comment.id,
                    comment.repo_id,
                    comment.target_type,
                    comment.target_id,
                    comment.author,
                    comment.author_id,
                    comment.author_name,
                    json.dumps(comment.mentions, ensure_ascii=False),
                    comment.kind,
                    comment.body,
                    comment.status,
                    comment.linked_pr_id,
                    comment.conversation_id,
                    comment.created_at,
                ),
            )
            if resolve_comment_id:
                if comment.linked_pr_id:
                    conn.execute(
                        """
                        UPDATE comments
                        SET status = 'answered', linked_pr_id = COALESCE(?, linked_pr_id)
                        WHERE id = ? AND repo_id = ?
                        """,
                        (comment.linked_pr_id, resolve_comment_id, comment.repo_id),
                    )
                else:
                    conn.execute(
                        "UPDATE comments SET status = 'answered' WHERE id = ? AND repo_id = ?",
                        (resolve_comment_id, comment.repo_id),
                    )
        return comment

    def get_comment(self, comment_id: str) -> ReviewComment | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM comments WHERE id = ?", (comment_id,)
            ).fetchone()
            return self._row_to_comment(row) if row else None

    def list_comments(
        self,
        repo_id: str,
        target_type: str | None = None,
        target_id: str | None = None,
        status: str | None = None,
        unified: bool = True,
    ) -> list[ReviewComment]:
        with self._conn() as conn:
            if unified and target_type and target_id:
                resolved_issue_id: str | None = None
                if target_type == "issue":
                    resolved_issue_id = target_id
                elif target_type == "pr":
                    pr_row = conn.execute(
                        "SELECT issue_id FROM prs WHERE repo_id = ? AND id = ?",
                        (repo_id, target_id),
                    ).fetchone()
                    if pr_row and pr_row["issue_id"]:
                        resolved_issue_id = str(pr_row["issue_id"])

                if resolved_issue_id is not None:
                    linked_pr_rows = conn.execute(
                        "SELECT id FROM prs WHERE repo_id = ? AND issue_id = ?",
                        (repo_id, resolved_issue_id),
                    ).fetchall()
                    linked_pr_ids = [str(r["id"]) for r in linked_pr_rows]
                    if target_type == "pr" and target_id not in linked_pr_ids:
                        linked_pr_ids.append(target_id)

                    params: list[Any] = [repo_id, resolved_issue_id]
                    if linked_pr_ids:
                        placeholders = ", ".join("?" for _ in linked_pr_ids)
                        target_clause = (
                            f"((target_type = 'issue' AND target_id = ?) "
                            f"OR (target_type = 'pr' AND target_id IN ({placeholders})))"
                        )
                        params.extend(linked_pr_ids)
                    else:
                        target_clause = "(target_type = 'issue' AND target_id = ?)"

                    clauses = ["repo_id = ?", target_clause]
                    if status:
                        clauses.append("status = ?")
                        params.append(status)

                    sql = f"""
                        SELECT * FROM comments
                        WHERE {' AND '.join(clauses)}
                        ORDER BY created_at ASC, rowid ASC
                    """
                    rows = conn.execute(sql, params).fetchall()
                    seen_ids: set[str] = set()
                    result: list[ReviewComment] = []
                    for r in rows:
                        cid = str(r["id"])
                        if cid not in seen_ids:
                            seen_ids.add(cid)
                            result.append(self._row_to_comment(r))
                    return result

            clauses = ["repo_id = ?"]
            params = [repo_id]
            if target_type:
                clauses.append("target_type = ?")
                params.append(target_type)
            if target_id:
                clauses.append("target_id = ?")
                params.append(target_id)
            if status:
                clauses.append("status = ?")
                params.append(status)

            sql = f"""
                SELECT * FROM comments
                WHERE {' AND '.join(clauses)}
                ORDER BY created_at ASC, rowid ASC
            """
            rows = conn.execute(sql, params).fetchall()
            return [self._row_to_comment(r) for r in rows]

    def update_comment(
        self,
        comment_id: str,
        status: str | None = None,
        linked_pr_id: str | None = None,
        conversation_id: str | None = None,
        body: str | None = None,
    ) -> ReviewComment | None:
        fields: dict[str, Any] = {}
        if status is not None:
            fields["status"] = status
        if linked_pr_id is not None:
            fields["linked_pr_id"] = linked_pr_id
        if conversation_id is not None:
            fields["conversation_id"] = conversation_id
        if body is not None:
            fields["body"] = body
        if not fields:
            return self.get_comment(comment_id)

        set_clause = ", ".join(f"{k} = ?" for k in fields)
        params = list(fields.values()) + [comment_id]
        with self._conn() as conn:
            cur = conn.execute(
                f"UPDATE comments SET {set_clause} WHERE id = ?", params
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM comments WHERE id = ?", (comment_id,)
            ).fetchone()
            return self._row_to_comment(row) if row else None

    def delete_comment(self, comment_id: str) -> bool:
        with self._conn() as conn:
            cur = conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
            return cur.rowcount > 0

    # --- Change Receipts ---

    @staticmethod
    def _change_counts_with_conn(
        conn: sqlite3.Connection, repo_id: str
    ) -> dict[str, int]:
        rows = conn.execute(
            """
            SELECT issue_id, COUNT(*) AS cnt
            FROM change_receipts
            WHERE repo_id = ? AND issue_id IS NOT NULL AND status = 'applied'
            GROUP BY issue_id
            """,
            (repo_id,),
        ).fetchall()
        return {str(r["issue_id"]): int(r["cnt"] or 0) for r in rows}

    @staticmethod
    def _row_to_change_receipt(row: sqlite3.Row) -> ChangeReceipt:
        try:
            backup = json.loads(row["backup_json"] or "{}")
        except Exception:
            backup = {}
        can_revert = row["status"] == "applied" and (
            bool(row["pr_id"])
            or bool(backup.get("pr_id"))
            or bool(backup.get("git_tracked_files"))
        )
        return ChangeReceipt(
            id=row["id"],
            repo_id=row["repo_id"],
            issue_id=row["issue_id"],
            pr_id=row["pr_id"],
            author=row["author"],
            summary=row["summary"],
            files_changed=json.loads(row["files_changed"] or "[]"),
            before_images=json.loads(row["before_images"] or "[]"),
            after_images=json.loads(row["after_images"] or "[]"),
            diff_text=row["diff_text"],
            status=row["status"],
            can_revert=can_revert,
            created_at=row["created_at"],
        )

    def create_change_receipt(
        self,
        receipt: ChangeReceipt,
        backup_meta: dict[str, Any] | None = None,
    ) -> ChangeReceipt:
        meta = backup_meta or {}
        can_revert = receipt.status == "applied" and (
            bool(receipt.pr_id)
            or bool(meta.get("pr_id"))
            or bool(meta.get("git_tracked_files"))
        )
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO change_receipts (
                    id, repo_id, issue_id, pr_id, author, summary,
                    files_changed, before_images, after_images,
                    diff_text, backup_json, status, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    receipt.id,
                    receipt.repo_id,
                    receipt.issue_id,
                    receipt.pr_id,
                    receipt.author,
                    receipt.summary,
                    json.dumps(receipt.files_changed, ensure_ascii=False),
                    json.dumps(receipt.before_images, ensure_ascii=False),
                    json.dumps(receipt.after_images, ensure_ascii=False),
                    receipt.diff_text,
                    json.dumps(meta, ensure_ascii=False),
                    receipt.status,
                    receipt.created_at,
                ),
            )
        return receipt.model_copy(update={"can_revert": can_revert})

    def list_change_receipts(
        self,
        repo_id: str,
        issue_id: str | None = None,
        status: str | None = None,
    ) -> list[ChangeReceipt]:
        clauses = ["repo_id = ?"]
        params: list[Any] = [repo_id]
        if issue_id:
            clauses.append("issue_id = ?")
            params.append(issue_id)
        if status:
            clauses.append("status = ?")
            params.append(status)

        sql = f"""
            SELECT * FROM change_receipts
            WHERE {' AND '.join(clauses)}
            ORDER BY created_at DESC, rowid DESC
        """
        with self._conn() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [self._row_to_change_receipt(r) for r in rows]

    def get_change_receipt(self, change_id: str) -> ChangeReceipt | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM change_receipts WHERE id = ?", (change_id,)
            ).fetchone()
            return self._row_to_change_receipt(row) if row else None

    def get_change_backup_meta(self, change_id: str) -> dict[str, Any]:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT backup_json FROM change_receipts WHERE id = ?", (change_id,)
            ).fetchone()
            if not row:
                return {}
            try:
                data = json.loads(row["backup_json"] or "{}")
                return data if isinstance(data, dict) else {}
            except Exception:
                return {}

    def update_change_receipt_status(
        self, change_id: str, status: ChangeStatus
    ) -> ChangeReceipt | None:
        with self._conn() as conn:
            cur = conn.execute(
                "UPDATE change_receipts SET status = ? WHERE id = ?",
                (status, change_id),
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM change_receipts WHERE id = ?", (change_id,)
            ).fetchone()
            return self._row_to_change_receipt(row) if row else None

    def mark_changes_reverted_for_pr(self, pr_id: str) -> int:
        with self._conn() as conn:
            cur = conn.execute(
                "UPDATE change_receipts SET status = 'reverted' WHERE pr_id = ? AND status = 'applied'",
                (pr_id,),
            )
            return int(cur.rowcount)

    # --- AI Deep Review Requests ---

    @staticmethod
    def _row_to_review_request(row: sqlite3.Row) -> ReviewRequest:
        return ReviewRequest(
            id=row["id"],
            repo_id=row["repo_id"],
            scope=row["scope"],
            personas=json.loads(row["personas"] or '["advisor","pc"]'),
            focus_note=row["focus_note"] or "",
            status=row["status"],
            issues_created=int(row["issues_created"] or 0),
            created_at=row["created_at"],
            completed_at=row["completed_at"],
        )

    def create_review_request(self, req: ReviewRequest) -> ReviewRequest:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO review_requests (
                    id, repo_id, scope, personas, focus_note, status,
                    issues_created, created_at, completed_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    req.id,
                    req.repo_id,
                    req.scope,
                    json.dumps(req.personas, ensure_ascii=False),
                    req.focus_note,
                    req.status,
                    req.issues_created,
                    req.created_at,
                    req.completed_at,
                ),
            )
        return req

    def get_review_request(self, req_id: str) -> ReviewRequest | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM review_requests WHERE id = ?", (req_id,)
            ).fetchone()
            return self._row_to_review_request(row) if row else None

    def list_review_requests(
        self, repo_id: str, status: str | None = None
    ) -> list[ReviewRequest]:
        if status:
            sql = """
                SELECT * FROM review_requests
                WHERE repo_id = ? AND status = ?
                ORDER BY created_at DESC, rowid DESC
            """
            params: tuple[Any, ...] = (repo_id, status)
        else:
            sql = """
                SELECT * FROM review_requests
                WHERE repo_id = ?
                ORDER BY created_at DESC, rowid DESC
            """
            params = (repo_id,)
        with self._conn() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [self._row_to_review_request(r) for r in rows]

    def update_review_request(
        self,
        req_id: str,
        status: ReviewRequestStatus | None = None,
        issues_created: int | None = None,
    ) -> ReviewRequest | None:
        fields: dict[str, Any] = {}
        if status is not None:
            fields["status"] = status
            if status == "completed":
                fields["completed_at"] = utc_now_iso()
        if issues_created is not None:
            fields["issues_created"] = int(issues_created)
        if not fields:
            return self.get_review_request(req_id)

        set_clause = ", ".join(f"{k} = ?" for k in fields)
        params = list(fields.values()) + [req_id]
        with self._conn() as conn:
            cur = conn.execute(
                f"UPDATE review_requests SET {set_clause} WHERE id = ?", params
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM review_requests WHERE id = ?", (req_id,)
            ).fetchone()
            return self._row_to_review_request(row) if row else None

    def get_repo_workspace_fingerprint(self, repo_id: str) -> str:
        """Compute a fast (<1ms) deterministic fingerprint of workspace entities for live UI auto-sync."""
        with self._conn() as conn:
            iss = conn.execute(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'pr_ready' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'dismissed' THEN 1 ELSE 0 END), 0),
                       COALESCE(MAX(created_at), ''),
                       COALESCE(MAX(id), '')
                FROM issues WHERE repo_id = ?
                """,
                (repo_id,),
            ).fetchone()
            prs = conn.execute(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'reverted' THEN 1 ELSE 0 END), 0),
                       COALESCE(MAX(created_at), ''),
                       COALESCE(MAX(id), '')
                FROM prs WHERE repo_id = ?
                """,
                (repo_id,),
            ).fetchone()
            cmt = conn.execute(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'answered' THEN 1 ELSE 0 END), 0),
                       COALESCE(MAX(created_at), ''),
                       COALESCE(MAX(id), '')
                FROM comments WHERE repo_id = ?
                """,
                (repo_id,),
            ).fetchone()
            chg = conn.execute(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'reverted' THEN 1 ELSE 0 END), 0),
                       COALESCE(MAX(created_at), ''),
                       COALESCE(MAX(id), '')
                FROM change_receipts WHERE repo_id = ?
                """,
                (repo_id,),
            ).fetchone()
            rev = conn.execute(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0),
                       COALESCE(MAX(created_at), ''),
                       COALESCE(MAX(completed_at), '')
                FROM review_requests WHERE repo_id = ?
                """,
                (repo_id,),
            ).fetchone()
            sec = conn.execute(
                """
                SELECT COUNT(*),
                       COALESCE(SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END), 0),
                       COALESCE(MAX(updated_at), '')
                FROM sections WHERE repo_id = ?
                """,
                (repo_id,),
            ).fetchone()

        parts = [
            f"i:{tuple(iss)}",
            f"p:{tuple(prs)}",
            f"c:{tuple(cmt)}",
            f"h:{tuple(chg)}",
            f"r:{tuple(rev)}",
            f"s:{tuple(sec)}",
        ]
        raw = "|".join(parts)
        return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]

    # --- Persistent Watcher Sessions (survives daemon restarts & long Agent turns) ---

    def upsert_watcher_session(
        self,
        watch_key: str,
        agent_handle: str,
        *,
        state: str,
        display_name: str | None = None,
        role: str = "",
        last_seen: float | None = None,
    ) -> dict[str, Any] | None:
        key = (watch_key or "*").strip() or "*"
        handle = (agent_handle or "agent").strip().lstrip("@").lower() or "agent"
        now = time.time() if last_seen is None else float(last_seen)
        with self._conn(immediate=True) as conn:
            if state == "offline":
                conn.execute(
                    "DELETE FROM watcher_sessions WHERE watch_key = ? AND agent_handle = ?",
                    (key, handle),
                )
                return None
            prev = conn.execute(
                "SELECT display_name, role FROM watcher_sessions WHERE watch_key = ? AND agent_handle = ?",
                (key, handle),
            ).fetchone()
            resolved_name = (
                (display_name or "").strip()
                or (str(prev["display_name"]).strip() if prev else "")
                or ("PaperOps Agent" if handle == "agent" else handle)
            )
            resolved_role = (
                role.strip()
                if role.strip()
                else (str(prev["role"]).strip() if prev else "")
            )
            conn.execute(
                """
                INSERT INTO watcher_sessions (watch_key, agent_handle, display_name, role, state, last_seen)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(watch_key, agent_handle) DO UPDATE SET
                    display_name = excluded.display_name,
                    role = excluded.role,
                    state = excluded.state,
                    last_seen = excluded.last_seen
                """,
                (key, handle, resolved_name, resolved_role, state, now),
            )
        return {
            "handle": handle,
            "name": resolved_name,
            "role": resolved_role,
            "repo_id": key,
            "state": state,
            "last_seen": now,
        }

    def list_watcher_sessions(
        self,
        repo_id: str | None = None,
        *,
        listening_ttl: float = 180.0,
        working_ttl: float = 900.0,
    ) -> list[dict[str, Any]]:
        now = time.time()
        allowed_keys: set[str] | None = None
        if repo_id and repo_id != "*":
            allowed_keys = {repo_id, "*"}

        active: list[dict[str, Any]] = []
        expired: list[tuple[str, str]] = []
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT watch_key, agent_handle, display_name, role, state, last_seen FROM watcher_sessions"
            ).fetchall()
            for row in rows:
                wkey = str(row["watch_key"])
                handle = str(row["agent_handle"])
                state = str(row["state"])
                ts = float(row["last_seen"])
                ttl = working_ttl if state == "working" else listening_ttl
                if state == "offline" or (now - ts) > ttl:
                    expired.append((wkey, handle))
                    continue
                if allowed_keys is None or wkey in allowed_keys:
                    active.append(
                        {
                            "handle": handle,
                            "name": str(row["display_name"]),
                            "role": str(row["role"] or ""),
                            "repo_id": wkey,
                            "state": state,
                            "last_seen": ts,
                        }
                    )
        if expired:
            with self._conn(immediate=True) as conn:
                conn.executemany(
                    "DELETE FROM watcher_sessions WHERE watch_key = ? AND agent_handle = ?",
                    expired,
                )
        return active

    def touch_working_watcher(
        self, repo_id: str, agent_handle: str | None = None
    ) -> int:
        """Refresh active watcher heartbeat while the Agent is actively executing CLI actions."""
        now = time.time()
        handle = (
            agent_handle.strip().lstrip("@").lower()
            if agent_handle and agent_handle.strip()
            else None
        )
        with self._conn(immediate=True) as conn:
            if handle:
                cur = conn.execute(
                    """
                    UPDATE watcher_sessions
                    SET state = 'working', last_seen = ?
                    WHERE (watch_key = ? OR watch_key = '*')
                      AND agent_handle = ?
                      AND state != 'offline'
                    """,
                    (now, repo_id, handle),
                )
            else:
                # Without an explicit handle, only refresh if there is a single active watcher
                # or the default 'agent' handle (never clobber unrelated named agents!).
                rows = conn.execute(
                    """
                    SELECT watch_key, agent_handle FROM watcher_sessions
                    WHERE (watch_key = ? OR watch_key = '*') AND state != 'offline'
                    """,
                    (repo_id,),
                ).fetchall()
                if len(rows) == 1:
                    cur = conn.execute(
                        """
                        UPDATE watcher_sessions
                        SET state = 'working', last_seen = ?
                        WHERE watch_key = ? AND agent_handle = ?
                        """,
                        (now, rows[0]["watch_key"], rows[0]["agent_handle"]),
                    )
                else:
                    cur = conn.execute(
                        """
                        UPDATE watcher_sessions
                        SET state = 'working', last_seen = ?
                        WHERE (watch_key = ? OR watch_key = '*')
                          AND agent_handle = 'agent'
                          AND state != 'offline'
                        """,
                        (now, repo_id),
                    )
            return int(cur.rowcount or 0)

    # --- ExperimentOps Data Lineage Bindings ---

    @staticmethod
    def _row_to_data_binding(row: sqlite3.Row) -> dict[str, Any]:
        try:
            history = json.loads(row["history_json"] or "[]")
            if not isinstance(history, list):
                history = []
        except Exception:
            history = []
        return {
            "id": str(row["id"]),
            "repo_id": str(row["repo_id"]),
            "label": str(row["label"]),
            "data_file": str(row["data_file"]),
            "selector": str(row["selector"]),
            "format_spec": str(row["format_spec"] or "{value}"),
            "target_file": str(row["target_file"] or ""),
            "target_line": int(row["target_line"] or 0),
            "last_value": str(row["last_value"] or ""),
            "last_raw_value": str(row["last_raw_value"] or ""),
            "last_file_sha256": str(row["last_file_sha256"] or ""),
            "snapshot_path": str(row["snapshot_path"] or ""),
            "history": history,
            "created_at": str(row["created_at"]),
            "updated_at": str(row["updated_at"]),
        }

    def create_data_binding(self, binding: dict[str, Any]) -> dict[str, Any]:
        now = utc_now_iso()
        history_json = json.dumps(binding.get("history") or [], ensure_ascii=False)
        with self._conn(immediate=True) as conn:
            conn.execute(
                """
                INSERT INTO data_bindings (
                    id, repo_id, label, data_file, selector, format_spec,
                    target_file, target_line, last_value, last_raw_value,
                    last_file_sha256, snapshot_path, history_json, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    binding["id"],
                    binding["repo_id"],
                    binding["label"],
                    binding["data_file"],
                    binding["selector"],
                    binding.get("format_spec") or "{value}",
                    binding.get("target_file") or "",
                    int(binding.get("target_line") or 0),
                    binding.get("last_value") or "",
                    binding.get("last_raw_value") or "",
                    binding.get("last_file_sha256") or "",
                    binding.get("snapshot_path") or "",
                    history_json,
                    now,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM data_bindings WHERE id = ?", (binding["id"],)
            ).fetchone()
            return self._row_to_data_binding(row)

    def list_data_bindings(self, repo_id: str) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT * FROM data_bindings WHERE repo_id = ? ORDER BY created_at DESC",
                (repo_id,),
            ).fetchall()
            return [self._row_to_data_binding(r) for r in rows]

    def get_data_binding(self, binding_id: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM data_bindings WHERE id = ?", (binding_id,)
            ).fetchone()
            return self._row_to_data_binding(row) if row else None

    def update_data_binding(
        self, binding_id: str, **updates: Any
    ) -> dict[str, Any] | None:
        allowed = {
            "label",
            "data_file",
            "selector",
            "format_spec",
            "target_file",
            "target_line",
            "last_value",
            "last_raw_value",
            "last_file_sha256",
            "snapshot_path",
            "history_json",
        }
        fields = {k: v for k, v in updates.items() if k in allowed and v is not None}
        if not fields:
            return self.get_data_binding(binding_id)
        fields["updated_at"] = utc_now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in fields)
        params = list(fields.values()) + [binding_id]
        with self._conn(immediate=True) as conn:
            cur = conn.execute(
                f"UPDATE data_bindings SET {set_clause} WHERE id = ?", params
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM data_bindings WHERE id = ?", (binding_id,)
            ).fetchone()
            return self._row_to_data_binding(row) if row else None

    def delete_data_binding(self, binding_id: str, repo_id: str) -> bool:
        with self._conn(immediate=True) as conn:
            cur = conn.execute(
                "DELETE FROM data_bindings WHERE id = ? AND repo_id = ?",
                (binding_id, repo_id),
            )
            return cur.rowcount > 0

    # --- Zero-Login Read-Only Share Links ---

    @staticmethod
    def _row_to_share_link(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": str(row["id"]),
            "repo_id": str(row["repo_id"]),
            "token": str(row["token"]),
            "label": str(row["label"] or ""),
            "allow_comments": bool(row["allow_comments"]),
            "created_by": str(row["created_by"] or "local"),
            "expires_at": row["expires_at"],
            "revoked": bool(row["revoked"]),
            "view_count": int(row["view_count"] or 0),
            "created_at": str(row["created_at"]),
        }

    def create_share_link(
        self,
        *,
        link_id: str,
        repo_id: str,
        token: str,
        label: str = "",
        allow_comments: bool = True,
        created_by: str = "local",
        expires_at: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self._conn(immediate=True) as conn:
            conn.execute(
                """
                INSERT INTO share_links (
                    id, repo_id, token, label, allow_comments,
                    created_by, expires_at, revoked, view_count, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
                """,
                (
                    link_id,
                    repo_id,
                    token,
                    label.strip(),
                    1 if allow_comments else 0,
                    created_by,
                    expires_at,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM share_links WHERE id = ?", (link_id,)
            ).fetchone()
            return self._row_to_share_link(row)

    def list_share_links(
        self, repo_id: str, *, include_revoked: bool = False
    ) -> list[dict[str, Any]]:
        clause = "repo_id = ?" if include_revoked else "repo_id = ? AND revoked = 0"
        with self._conn() as conn:
            rows = conn.execute(
                f"SELECT * FROM share_links WHERE {clause} ORDER BY created_at DESC",
                (repo_id,),
            ).fetchall()
            return [self._row_to_share_link(r) for r in rows]

    def get_share_link_by_token(self, token: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM share_links WHERE token = ?", (token,)
            ).fetchone()
            return self._row_to_share_link(row) if row else None

    def increment_share_link_views(self, link_id: str) -> None:
        with self._conn(immediate=True) as conn:
            conn.execute(
                "UPDATE share_links SET view_count = view_count + 1 WHERE id = ?",
                (link_id,),
            )

    def revoke_share_link(self, link_id: str, repo_id: str) -> bool:
        with self._conn(immediate=True) as conn:
            cur = conn.execute(
                "UPDATE share_links SET revoked = 1 WHERE id = ? AND repo_id = ? AND revoked = 0",
                (link_id, repo_id),
            )
            return cur.rowcount > 0


