"""Repository, section tracking, and compile report persistence methods."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
from typing import Any

from ..models import (
    CompileDiagnostic,
    CompileReport,
    PaperRepo,
    SectionState,
    SectionStatus,
    utc_now_iso,
)
from .base import detect_repo_defaults, discover_tex_sections


class ReposStoreMixin:
    # --- Repos ---

    @staticmethod
    def _row_to_repo(row: sqlite3.Row) -> PaperRepo:
        keys = row.keys()
        return PaperRepo(
            id=row["id"],
            name=row["name"],
            path=row["path"],
            main_tex=row["main_tex"],
            bib_file=row["bib_file"],
            venue=row["venue"],
            compile_engine=str(row["compile_engine"] or "auto")
            if "compile_engine" in keys
            else "auto",
            advisor_authors=json.loads(row["advisor_authors_json"] or "[]"),
            base_ref=row["base_ref"],
            created_at=row["created_at"],
        )

    def list_repos(self) -> list[PaperRepo]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT * FROM repos ORDER BY created_at DESC, name ASC"
            ).fetchall()
            return [self._row_to_repo(r) for r in rows]

    def get_repo(self, repo_id: str) -> PaperRepo | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM repos WHERE id = ?", (repo_id,)
            ).fetchone()
            return self._row_to_repo(row) if row else None

    def get_repo_by_name_or_id(self, identifier: str) -> PaperRepo | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM repos WHERE id = ? OR LOWER(name) = LOWER(?) OR path = ?",
                (identifier, identifier, str(Path(identifier).expanduser().resolve()) if "/" in identifier else identifier),
            ).fetchone()
            return self._row_to_repo(row) if row else None

    def create_repo(self, repo: PaperRepo, *, allow_upsert: bool = True) -> PaperRepo:
        resolved_path = str(Path(repo.path).expanduser().resolve())
        main_tex = repo.main_tex
        bib_file = repo.bib_file
        det_tex, det_bib = detect_repo_defaults(Path(resolved_path))
        if not main_tex or (main_tex == "main.tex" and not (Path(resolved_path) / main_tex).exists()):
            main_tex = det_tex
        if not bib_file or (bib_file == "references.bib" and not (Path(resolved_path) / bib_file).exists()):
            bib_file = det_bib

        repo = repo.model_copy(
            update={"path": resolved_path, "main_tex": main_tex, "bib_file": bib_file}
        )
        with self._conn() as conn:
            existing = conn.execute(
                "SELECT * FROM repos WHERE path = ?", (resolved_path,)
            ).fetchone()
            if existing:
                if not allow_upsert:
                    raise ValueError(f"Repository already registered at path: {resolved_path}")
                conn.execute(
                    """
                    UPDATE repos
                    SET name = ?, main_tex = ?, bib_file = ?, venue = ?,
                        advisor_authors_json = ?, base_ref = ?
                    WHERE id = ?
                    """,
                    (
                        repo.name,
                        repo.main_tex,
                        repo.bib_file,
                        repo.venue,
                        json.dumps(repo.advisor_authors),
                        repo.base_ref,
                        existing["id"],
                    ),
                )
                repo = self._row_to_repo(
                    conn.execute(
                        "SELECT * FROM repos WHERE id = ?", (existing["id"],)
                    ).fetchone()
                )
            else:
                conn.execute(
                    """
                    INSERT INTO repos (id, name, path, main_tex, bib_file, venue, advisor_authors_json, base_ref, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        repo.id,
                        repo.name,
                        repo.path,
                        repo.main_tex,
                        repo.bib_file,
                        repo.venue,
                        json.dumps(repo.advisor_authors),
                        repo.base_ref,
                        repo.created_at,
                    ),
                )
        self.sync_sections(repo)
        return repo

    def update_repo_settings(
        self,
        repo_id: str,
        *,
        name: str | None = None,
        main_tex: str | None = None,
        bib_file: str | None = None,
        venue: str | None = None,
        compile_engine: str | None = None,
        advisor_authors: list[str] | None = None,
    ) -> PaperRepo | None:
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM repos WHERE id = ?", (repo_id,)).fetchone()
            if not row:
                return None
            current = self._row_to_repo(row)
            next_name = name.strip() if name is not None and name.strip() else current.name
            next_main = main_tex.strip() if main_tex is not None and main_tex.strip() else current.main_tex
            next_bib = bib_file.strip() if bib_file is not None and bib_file.strip() else current.bib_file
            next_venue = venue.strip() if venue is not None and venue.strip() else current.venue
            next_engine = compile_engine if compile_engine is not None else current.compile_engine
            next_advisors = (
                [a.strip() for a in advisor_authors if a.strip()]
                if advisor_authors is not None
                else current.advisor_authors
            )
            conn.execute(
                """
                UPDATE repos
                SET name = ?, main_tex = ?, bib_file = ?, venue = ?,
                    compile_engine = ?, advisor_authors_json = ?
                WHERE id = ?
                """,
                (
                    next_name,
                    next_main,
                    next_bib,
                    next_venue,
                    next_engine,
                    json.dumps(next_advisors),
                    repo_id,
                ),
            )
            updated_row = conn.execute(
                "SELECT * FROM repos WHERE id = ?", (repo_id,)
            ).fetchone()
        return self._row_to_repo(updated_row) if updated_row else None

    def delete_repo(self, repo_id: str) -> bool:
        with self._conn() as conn:
            conn.execute("DELETE FROM watcher_sessions WHERE watch_key = ?", (repo_id,))
            cur = conn.execute("DELETE FROM repos WHERE id = ?", (repo_id,))
            return cur.rowcount > 0


    # --- Sections ---

    def sync_sections(self, repo: PaperRepo) -> list[SectionState]:
        discovered = discover_tex_sections(Path(repo.path))
        now = utc_now_iso()
        with self._conn() as conn:
            for rel, title in discovered:
                existing = conn.execute(
                    "SELECT status FROM sections WHERE repo_id = ? AND file = ?",
                    (repo.id, rel),
                ).fetchone()
                if existing is None:
                    conn.execute(
                        """
                        INSERT INTO sections (repo_id, file, title, status, updated_at)
                        VALUES (?, ?, ?, 'unreviewed', ?)
                        """,
                        (repo.id, rel, title, now),
                    )
                else:
                    conn.execute(
                        "UPDATE sections SET title = ? WHERE repo_id = ? AND file = ?",
                        (title, repo.id, rel),
                    )
        return self.list_sections(repo.id)

    def list_sections(self, repo_id: str) -> list[SectionState]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT s.repo_id, s.file, s.title, s.status, s.updated_at,
                       (
                           SELECT COUNT(*)
                           FROM issues i
                           WHERE i.repo_id = s.repo_id
                             AND i.file = s.file
                             AND i.status IN ('open', 'pr_ready')
                       ) AS open_issues
                FROM sections s
                WHERE s.repo_id = ?
                ORDER BY s.file ASC
                """,
                (repo_id,),
            ).fetchall()
            return [
                SectionState(
                    repo_id=r["repo_id"],
                    file=r["file"],
                    title=r["title"],
                    status=r["status"],
                    open_issues=int(r["open_issues"]),
                    updated_at=r["updated_at"],
                )
                for r in rows
            ]

    def update_section_status(
        self,
        repo_id: str,
        file: str,
        status: SectionStatus,
        title: str | None = None,
    ) -> SectionState:
        now = utc_now_iso()
        with self._conn() as conn:
            existing = conn.execute(
                "SELECT title FROM sections WHERE repo_id = ? AND file = ?",
                (repo_id, file),
            ).fetchone()
            resolved_title = (
                title
                or (existing["title"] if existing else Path(file).stem.replace("_", " ").title())
            )
            conn.execute(
                """
                INSERT INTO sections (repo_id, file, title, status, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(repo_id, file) DO UPDATE SET
                    status = excluded.status,
                    title = excluded.title,
                    updated_at = excluded.updated_at
                """,
                (repo_id, file, resolved_title, status, now),
            )
            open_cnt = conn.execute(
                """
                SELECT COUNT(*) FROM issues
                WHERE repo_id = ? AND file = ? AND status IN ('open', 'pr_ready')
                """,
                (repo_id, file),
            ).fetchone()[0]
        return SectionState(
            repo_id=repo_id,
            file=file,
            title=resolved_title,
            status=status,
            open_issues=int(open_cnt),
            updated_at=now,
        )

    # --- Compile Reports ---

    def save_compile_report(self, report: CompileReport) -> CompileReport:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO compile_reports (
                    repo_id, ok, engine, engine_used, pdf_path, pages, overfull_count,
                    overfull_lines_json, warnings_count, log_tail,
                    missing_compiler, error_code, diagnostics_json, compiled_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    report.repo_id,
                    1 if report.ok else 0,
                    report.engine,
                    report.engine_used,
                    report.pdf_path,
                    report.pages,
                    report.overfull_count,
                    json.dumps(report.overfull_lines),
                    report.warnings_count,
                    report.log_tail,
                    1 if report.missing_compiler else 0,
                    report.error_code,
                    json.dumps([d.model_dump(mode="json") for d in report.diagnostics]),
                    report.compiled_at,
                ),
            )
        return report

    def get_latest_compile_report(self, repo_id: str) -> CompileReport | None:
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT * FROM compile_reports
                WHERE repo_id = ?
                ORDER BY id DESC
                LIMIT 1
                """,
                (repo_id,),
            ).fetchone()
            if not row:
                return None
            raw_diags = (
                json.loads(row["diagnostics_json"] or "[]")
                if "diagnostics_json" in row.keys()
                else []
            )
            diagnostics = [
                CompileDiagnostic(**d) for d in raw_diags if isinstance(d, dict)
            ]
            return CompileReport(
                repo_id=row["repo_id"],
                ok=bool(row["ok"]),
                engine=row["engine"],
                engine_used=row["engine_used"],
                pdf_path=row["pdf_path"],
                pages=row["pages"],
                overfull_count=row["overfull_count"],
                overfull_lines=json.loads(row["overfull_lines_json"] or "[]"),
                warnings_count=row["warnings_count"],
                diagnostics=diagnostics,
                log_tail=row["log_tail"],
                missing_compiler=bool(row["missing_compiler"]),
                error_code=row["error_code"],
                compiled_at=row["compiled_at"],
            )

    # --- Git / Overleaf Remote Sync Config ---

    def get_repo_remote(self, repo_id: str) -> dict[str, Any] | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM repo_remotes WHERE repo_id = ?", (repo_id,)
            ).fetchone()
        return dict(row) if row else None

    def upsert_repo_remote(
        self,
        *,
        repo_id: str,
        provider: str,
        remote_url: str,
        branch: str = "",
        username: str = "",
        token_enc: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self._conn() as conn:
            existing = conn.execute(
                "SELECT * FROM repo_remotes WHERE repo_id = ?", (repo_id,)
            ).fetchone()
            resolved_token_enc = (
                token_enc
                if token_enc is not None
                else (str(existing["token_enc"]) if existing else "")
            )
            conn.execute(
                """
                INSERT INTO repo_remotes (
                    repo_id, provider, remote_url, branch, username, token_enc,
                    last_sync_at, last_sync_status, last_sync_message, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(repo_id) DO UPDATE SET
                    provider = excluded.provider,
                    remote_url = excluded.remote_url,
                    branch = excluded.branch,
                    username = excluded.username,
                    token_enc = excluded.token_enc,
                    updated_at = excluded.updated_at
                """,
                (
                    repo_id,
                    provider,
                    remote_url,
                    branch,
                    username,
                    resolved_token_enc,
                    existing["last_sync_at"] if existing else None,
                    existing["last_sync_status"] if existing else None,
                    existing["last_sync_message"] if existing else None,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM repo_remotes WHERE repo_id = ?", (repo_id,)
            ).fetchone()
        return dict(row)

    def update_repo_remote_sync_result(
        self,
        repo_id: str,
        *,
        status: str,
        message: str,
        branch: str | None = None,
    ) -> None:
        now = utc_now_iso()
        with self._conn() as conn:
            if branch is not None:
                conn.execute(
                    """
                    UPDATE repo_remotes
                    SET last_sync_at = ?, last_sync_status = ?, last_sync_message = ?,
                        branch = ?, updated_at = ?
                    WHERE repo_id = ?
                    """,
                    (now, status, message[:500], branch, now, repo_id),
                )
            else:
                conn.execute(
                    """
                    UPDATE repo_remotes
                    SET last_sync_at = ?, last_sync_status = ?, last_sync_message = ?,
                        updated_at = ?
                    WHERE repo_id = ?
                    """,
                    (now, status, message[:500], now, repo_id),
                )

    def delete_repo_remote(self, repo_id: str) -> bool:
        with self._conn() as conn:
            cur = conn.execute(
                "DELETE FROM repo_remotes WHERE repo_id = ?", (repo_id,)
            )
            return bool(cur.rowcount)


