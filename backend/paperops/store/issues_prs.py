"""Issue and PR proposal persistence methods."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from ..models import Issue, PREditHunk, PROption, PRProposal, utc_now_iso


class IssuesPRsStoreMixin:
    # --- Issues ---

    @staticmethod
    def _row_to_issue(row: sqlite3.Row) -> Issue:
        return Issue(
            id=row["id"],
            repo_id=row["repo_id"],
            file=row["file"],
            line_start=row["line_start"],
            line_end=row["line_end"],
            source=row["source"],
            severity=row["severity"],
            rule_id=row["rule_id"],
            title=row["title"],
            rationale=row["rationale"],
            snippet=row["snippet"],
            status=row["status"],
            created_at=row["created_at"],
        )

    def create_issue(self, issue: Issue) -> Issue:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO issues (
                    id, repo_id, file, line_start, line_end, source, severity,
                    rule_id, title, rationale, snippet, status, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    issue.id,
                    issue.repo_id,
                    issue.file,
                    issue.line_start,
                    issue.line_end,
                    issue.source,
                    issue.severity,
                    issue.rule_id,
                    issue.title,
                    issue.rationale,
                    issue.snippet,
                    issue.status,
                    issue.created_at,
                ),
            )
        return issue

    def get_issue(self, issue_id: str) -> Issue | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM issues WHERE id = ?", (issue_id,)
            ).fetchone()
            return self._row_to_issue(row) if row else None

    def list_issues(
        self,
        repo_id: str,
        source: str | None = None,
        severity: str | None = None,
        status: str | None = None,
    ) -> list[Issue]:
        clauses = ["repo_id = ?"]
        params: list[Any] = [repo_id]
        if source:
            clauses.append("source = ?")
            params.append(source)
        if severity:
            clauses.append("severity = ?")
            params.append(severity)
        if status:
            clauses.append("status = ?")
            params.append(status)

        query = f"""
            SELECT * FROM issues
            WHERE {' AND '.join(clauses)}
            ORDER BY
                CASE severity
                    WHEN 'critical' THEN 0
                    WHEN 'major' THEN 1
                    WHEN 'minor' THEN 2
                    ELSE 3
                END,
                file ASC,
                line_start ASC,
                created_at DESC
        """
        with self._conn() as conn:
            rows = conn.execute(query, params).fetchall()
            counts = self._unified_issue_comment_counts_with_conn(conn, repo_id)
            chg_counts = self._change_counts_with_conn(conn, repo_id)
            return [
                self._row_to_issue(r).model_copy(
                    update={
                        "comment_count": counts.get(r["id"], {}).get("total", 0),
                        "pending_comment_count": counts.get(r["id"], {}).get("pending", 0),
                        "change_count": chg_counts.get(r["id"], 0),
                    }
                )
                for r in rows
            ]

    def update_issue(self, issue_id: str, **updates: Any) -> Issue | None:
        allowed = {"status", "severity", "title", "rationale"}
        fields = {k: v for k, v in updates.items() if k in allowed and v is not None}
        if not fields:
            return self.get_issue(issue_id)
        set_clause = ", ".join(f"{k} = ?" for k in fields)
        params = list(fields.values()) + [issue_id]
        with self._conn() as conn:
            cur = conn.execute(
                f"UPDATE issues SET {set_clause} WHERE id = ?", params
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT * FROM issues WHERE id = ?", (issue_id,)
            ).fetchone()
            return self._row_to_issue(row) if row else None

    def dismiss_issues_by_rule(self, repo_id: str, rule_id: str) -> int:
        """Mark all open/pr_ready issues matching rule_id in repo_id as dismissed."""
        with self._conn() as conn:
            cur = conn.execute(
                """
                UPDATE issues
                SET status = 'dismissed'
                WHERE repo_id = ?
                  AND rule_id = ?
                  AND status IN ('open', 'pr_ready')
                """,
                (repo_id, rule_id),
            )
            return int(cur.rowcount)

    def upsert_audit_issues(
        self, repo_id: str, raw_issues: list[dict[str, Any]]
    ) -> tuple[int, int]:
        """Insert newly discovered audit findings without duplicating existing issues."""
        created = 0
        with self._conn(immediate=True) as conn:
            existing_rows = conn.execute(
                "SELECT file, line_start, rule_id, title FROM issues WHERE repo_id = ?",
                (repo_id,),
            ).fetchall()
            existing_keys = {
                (r["file"], int(r["line_start"]), r["rule_id"], r["title"])
                for r in existing_rows
            }

            for item in raw_issues:
                file_rel = str(item.get("file", ""))
                line_start = int(item.get("line_start") or 1)
                line_end = int(item.get("line_end") or line_start)
                rule_id = str(item.get("rule_id") or "")
                title = str(item.get("title") or "Audit finding")
                key = (file_rel, line_start, rule_id, title)
                if key in existing_keys:
                    continue
                existing_keys.add(key)
                source = item.get("source", "audit")
                if source not in ("audit", "advisor", "pc", "de_ai", "bib", "anon", "user", "external"):
                    source = "audit"
                severity = item.get("severity", "minor")
                if severity not in ("critical", "major", "minor", "style"):
                    severity = "minor"
                issue = Issue(
                    repo_id=repo_id,
                    file=file_rel,
                    line_start=line_start,
                    line_end=line_end,
                    source=source,
                    severity=severity,
                    rule_id=rule_id,
                    title=title,
                    rationale=str(item.get("rationale") or ""),
                    snippet=str(item.get("snippet") or ""),
                )
                conn.execute(
                    """
                    INSERT INTO issues (
                        id, repo_id, file, line_start, line_end, source, severity,
                        rule_id, title, rationale, snippet, status, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        issue.id,
                        issue.repo_id,
                        issue.file,
                        issue.line_start,
                        issue.line_end,
                        issue.source,
                        issue.severity,
                        issue.rule_id,
                        issue.title,
                        issue.rationale,
                        issue.snippet,
                        issue.status,
                        issue.created_at,
                    ),
                )
                created += 1

            total_open = conn.execute(
                "SELECT COUNT(*) FROM issues WHERE repo_id = ? AND status IN ('open', 'pr_ready')",
                (repo_id,),
            ).fetchone()[0]
        return created, int(total_open)

    # --- PR Proposals ---

    @staticmethod
    def _row_to_pr(row: sqlite3.Row) -> PRProposal:
        options_raw = json.loads(row["options_json"] or "[]")
        options = [PROption(**o) for o in options_raw]
        applied_text: str | None = None
        raw_snap = row["backup_snapshot"]
        if raw_snap and row["status"] == "applied":
            try:
                meta = json.loads(raw_snap)
                if isinstance(meta, dict) and meta.get("mode") == "reverse_hunk" and "new_text" in meta:
                    applied_text = str(meta["new_text"])
            except (ValueError, TypeError):
                pass
        return PRProposal(
            id=row["id"],
            repo_id=row["repo_id"],
            issue_id=row["issue_id"],
            file=row["file"],
            line_start=row["line_start"],
            line_end=row["line_end"],
            author_persona=row["author_persona"],
            options=options,
            selected_option=row["selected_option"],
            protected_lines_hit=row["protected_lines_hit"],
            protected_ratio=row["protected_ratio"],
            guard_blocked=bool(row["guard_blocked"]),
            status=row["status"],
            reject_reason=row["reject_reason"],
            backup_snapshot=raw_snap,
            applied_text=applied_text,
            created_at=row["created_at"],
        )

    def create_pr(self, pr: PRProposal) -> PRProposal:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO prs (
                    id, repo_id, issue_id, file, line_start, line_end, author_persona,
                    options_json, selected_option, protected_lines_hit, protected_ratio,
                    guard_blocked, status, reject_reason, backup_snapshot, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pr.id,
                    pr.repo_id,
                    pr.issue_id,
                    pr.file,
                    pr.line_start,
                    pr.line_end,
                    pr.author_persona,
                    json.dumps([o.model_dump(mode="json") for o in pr.options]),
                    pr.selected_option,
                    pr.protected_lines_hit,
                    pr.protected_ratio,
                    1 if pr.guard_blocked else 0,
                    pr.status,
                    pr.reject_reason,
                    pr.backup_snapshot,
                    pr.created_at,
                ),
            )
            if pr.issue_id:
                conn.execute(
                    "UPDATE issues SET status = 'pr_ready' WHERE id = ? AND repo_id = ? AND status = 'open'",
                    (pr.issue_id, pr.repo_id),
                )
        return pr

    @staticmethod
    def _pr_ranges(pr: PRProposal) -> list[tuple[str, int, int]]:
        """Extract all (file, line_start, line_end) spans touched by a PR's selected option."""
        chosen = next(
            (o for o in pr.options if o.label == pr.selected_option),
            pr.options[0] if pr.options else None,
        )
        if chosen and chosen.edits:
            return [
                (e.file, e.line_start, max(e.line_start, e.line_end))
                for e in chosen.edits
            ]
        return [(pr.file, pr.line_start, max(pr.line_start, pr.line_end))]

    @classmethod
    def _compute_overlapping_pr_ids(
        cls,
        open_prs: list[PRProposal],
    ) -> dict[str, list[str]]:
        """For every open PR, compute other open PR IDs with any overlapping file + line range."""
        by_file: dict[str, list[tuple[str, int, int]]] = {}
        for pr in open_prs:
            if pr.status != "open":
                continue
            for fpath, ls, le in cls._pr_ranges(pr):
                by_file.setdefault(fpath, []).append((pr.id, ls, le))

        overlaps_set: dict[str, set[str]] = {
            pr.id: set() for pr in open_prs if pr.status == "open"
        }
        for spans in by_file.values():
            ordered = sorted(spans, key=lambda s: (s[1], s[2], s[0]))
            n = len(ordered)
            for i in range(n):
                a_id, a_start, a_end = ordered[i]
                for j in range(i + 1, n):
                    b_id, b_start, b_end = ordered[j]
                    if a_id == b_id:
                        continue
                    if b_start > a_end:
                        break
                    if a_start <= b_end and b_start <= a_end:
                        overlaps_set.setdefault(a_id, set()).add(b_id)
                        overlaps_set.setdefault(b_id, set()).add(a_id)
        return {pid: sorted(hits) for pid, hits in overlaps_set.items()}

    def get_pr(self, pr_id: str) -> PRProposal | None:
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM prs WHERE id = ?", (pr_id,)).fetchone()
            if not row:
                return None
            pr = self._row_to_pr(row)
            if pr.status != "open":
                return pr
            sibling_rows = conn.execute(
                "SELECT * FROM prs WHERE repo_id = ? AND status = 'open'",
                (pr.repo_id,),
            ).fetchall()
            open_siblings = [self._row_to_pr(r) for r in sibling_rows]
            overlaps = self._compute_overlapping_pr_ids(open_siblings)
            return pr.model_copy(
                update={"overlapping_pr_ids": overlaps.get(pr.id, [])}
            )

    def list_prs(self, repo_id: str, status: str | None = None) -> list[PRProposal]:
        if status:
            sql = "SELECT * FROM prs WHERE repo_id = ? AND status = ? ORDER BY created_at DESC"
            params: tuple[Any, ...] = (repo_id, status)
        else:
            sql = "SELECT * FROM prs WHERE repo_id = ? ORDER BY created_at DESC"
            params = (repo_id,)
        with self._conn() as conn:
            rows = conn.execute(sql, params).fetchall()
            counts = self._comment_counts_with_conn(conn, repo_id)
            prs = [self._row_to_pr(r) for r in rows]
            if status in (None, "open"):
                open_prs = [p for p in prs if p.status == "open"]
                overlaps = self._compute_overlapping_pr_ids(open_prs)
            else:
                overlaps = {}
            return [
                pr.model_copy(
                    update={
                        "comment_count": counts.get(pr.id, {}).get("total", 0),
                        "pending_comment_count": counts.get(pr.id, {}).get("pending", 0),
                        "overlapping_pr_ids": overlaps.get(pr.id, []) if pr.status == "open" else [],
                    }
                )
                for pr in prs
            ]

    def supersede_prs(
        self, repo_id: str, new_pr_id: str, supersede_ids: list[str]
    ) -> list[str]:
        """Auto-close older open PRs in the same repo as superseded by new_pr_id."""
        cleaned: list[str] = []
        seen: set[str] = set()
        for raw in supersede_ids:
            for part in str(raw).split(","):
                pid = part.strip()
                if pid and pid != new_pr_id and pid not in seen:
                    seen.add(pid)
                    cleaned.append(pid)
        if not cleaned:
            return []

        reason = f"已被新提案 #{new_pr_id} 取代"
        superseded: list[str] = []
        with self._conn() as conn:
            for pid in cleaned:
                cur = conn.execute(
                    """
                    UPDATE prs
                    SET status = 'rejected', reject_reason = ?
                    WHERE id = ? AND repo_id = ? AND status = 'open'
                    """,
                    (reason, pid, repo_id),
                )
                if cur.rowcount > 0:
                    superseded.append(pid)
        return superseded

    def batch_dismiss_prs(
        self, repo_id: str, pr_ids: list[str], reason: str = "批量关闭"
    ) -> list[str]:
        """Mark all valid open PRs in pr_ids (scoped to repo_id) as rejected without distilling rules."""
        cleaned: list[str] = []
        seen: set[str] = set()
        for pid in pr_ids:
            p = str(pid).strip()
            if p and p not in seen:
                seen.add(p)
                cleaned.append(p)
        if not cleaned:
            return []

        clean_reason = reason.strip() or "批量关闭"
        dismissed: list[str] = []
        affected_issue_ids: set[str] = set()
        with self._conn() as conn:
            for pid in cleaned:
                row = conn.execute(
                    "SELECT id, issue_id FROM prs WHERE id = ? AND repo_id = ? AND status = 'open'",
                    (pid, repo_id),
                ).fetchone()
                if not row:
                    continue
                cur = conn.execute(
                    """
                    UPDATE prs
                    SET status = 'rejected', reject_reason = ?
                    WHERE id = ? AND repo_id = ? AND status = 'open'
                    """,
                    (clean_reason, pid, repo_id),
                )
                if cur.rowcount > 0:
                    dismissed.append(pid)
                    if row["issue_id"]:
                        affected_issue_ids.add(row["issue_id"])

            for iss_id in affected_issue_ids:
                remaining = conn.execute(
                    "SELECT COUNT(*) FROM prs WHERE repo_id = ? AND issue_id = ? AND status = 'open'",
                    (repo_id, iss_id),
                ).fetchone()[0]
                if int(remaining) == 0:
                    conn.execute(
                        "UPDATE issues SET status = 'open' WHERE id = ? AND repo_id = ? AND status = 'pr_ready'",
                        (iss_id, repo_id),
                    )
        return dismissed

    def update_pr(self, pr_id: str, **updates: Any) -> PRProposal | None:
        column_map = {
            "selected_option": "selected_option",
            "protected_lines_hit": "protected_lines_hit",
            "protected_ratio": "protected_ratio",
            "guard_blocked": "guard_blocked",
            "status": "status",
            "reject_reason": "reject_reason",
            "backup_snapshot": "backup_snapshot",
        }
        fields: dict[str, Any] = {}
        for k, v in updates.items():
            if k in column_map:
                col = column_map[k]
                if k == "guard_blocked":
                    fields[col] = 1 if v else 0
                else:
                    fields[col] = v
        if not fields:
            return self.get_pr(pr_id)
        set_clause = ", ".join(f"{col} = ?" for col in fields)
        params = list(fields.values()) + [pr_id]
        with self._conn() as conn:
            cur = conn.execute(f"UPDATE prs SET {set_clause} WHERE id = ?", params)
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM prs WHERE id = ?", (pr_id,)).fetchone()
            return self._row_to_pr(row) if row else None

