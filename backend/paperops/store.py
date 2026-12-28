"""SQLite WAL persistence store for PaperOps."""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import threading
import time
from typing import Any, Iterator

from .models import (
    ChangeReceipt,
    ChangeStatus,
    CompileDiagnostic,
    CompileReport,
    Issue,
    PROption,
    PRProposal,
    PaperRepo,
    ReviewComment,
    ReviewRequest,
    ReviewRequestStatus,
    SectionState,
    SectionStatus,
    utc_now_iso,
)
from .rules import get_data_dir


_SECTION_CMD_RE = re.compile(
    r"\\(?:section|chapter|subsection|title)\*?(?:\[[^\]]*\])?\{"
)
_LATEX_FORMAT_MACRO_RE = re.compile(
    r"\\(?:emph|textsc|texttt|textbf|textit|textrm|textsf)\{([^{}]*)\}"
)


def _extract_section_title(uncommented: str) -> str | None:
    """Extract balanced-brace heading title from LaTeX section/chapter/title commands."""
    match = _SECTION_CMD_RE.search(uncommented)
    if not match:
        return None
    start = match.end()
    depth = 1
    end = start
    limit = min(len(uncommented), start + 240)
    while end < limit and depth > 0:
        ch = uncommented[end]
        if ch == "\\" and end + 1 < limit:
            end += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                break
        end += 1
    if depth != 0:
        return None
    extracted = uncommented[start:end]
    for _ in range(4):
        next_ext = _LATEX_FORMAT_MACRO_RE.sub(r"\1", extracted)
        if next_ext == extracted:
            break
        extracted = next_ext
    extracted = re.sub(r"\s+", " ", extracted).strip()
    return extracted or None
_INIT_LOCK = threading.Lock()
_INITIALIZED_DBS: set[str] = set()
_IGNORED_DIRS = {
    ".git",
    ".venv",
    "node_modules",
    "build",
    "output",
    "out",
    "dist",
    "__pycache__",
}


def detect_repo_defaults(repo_path: Path) -> tuple[str, str]:
    """Auto-detect main .tex and .bib files inside a paper repository."""
    main_tex = "main.tex"
    bib_file = "references.bib"
    if not repo_path.exists():
        return main_tex, bib_file

    tex_candidates = sorted(
        p.relative_to(repo_path).as_posix()
        for p in repo_path.glob("*.tex")
        if p.is_file()
    )
    if tex_candidates:
        found_doc = None
        for rel in tex_candidates:
            try:
                content = (repo_path / rel).read_text(encoding="utf-8", errors="replace")
                if r"\documentclass" in content:
                    found_doc = rel
                    break
            except OSError:
                continue
        main_tex = found_doc or ("main.tex" if "main.tex" in tex_candidates else tex_candidates[0])

    bib_candidates = sorted(
        p.relative_to(repo_path).as_posix()
        for p in repo_path.rglob("*.bib")
        if p.is_file() and not any(part in _IGNORED_DIRS for part in p.relative_to(repo_path).parts)
    )
    if bib_candidates:
        bib_file = bib_candidates[0]
    return main_tex, bib_file


_OTHER_SOURCE_EXTS = {".sty", ".cls", ".bst", ".md"}
_FIGURE_ASSET_EXTS = {".png", ".jpg", ".jpeg", ".pdf", ".svg", ".eps"}


def list_repo_source_files(
    repo_path: Path, main_tex: str = "main.tex"
) -> dict[str, list[str]]:
    """Return sorted repo-relative .tex, .bib, other source, figure files, and dirs, skipping hidden/build dirs."""
    if not repo_path.exists():
        return {
            "tex_files": [],
            "bib_files": [],
            "other_files": [],
            "figure_files": [],
            "dirs": [],
        }
    repo_root = repo_path.resolve()
    tex_files: list[str] = []
    bib_files: list[str] = []
    other_files: list[str] = []
    figure_files: list[str] = []
    dirs: list[str] = []
    main_pdf_name = f"{Path(main_tex).stem}.pdf"

    for path in sorted(repo_path.rglob("*")):
        rel = path.relative_to(repo_path)
        rel_parts = rel.parts
        if any(part.startswith(".") or part in _IGNORED_DIRS for part in rel_parts):
            continue
        if path.is_dir():
            if path.is_symlink():
                try:
                    path.resolve().relative_to(repo_root)
                except ValueError:
                    continue
            dirs.append(rel.as_posix())
            continue
        if not path.is_file():
            continue
        rel_posix = rel.as_posix()
        suffix = path.suffix.lower()
        if suffix == ".tex":
            tex_files.append(rel_posix)
        elif suffix == ".bib":
            bib_files.append(rel_posix)
        elif suffix in _OTHER_SOURCE_EXTS or path.name in ("Makefile", "makefile"):
            other_files.append(rel_posix)
        elif suffix in _FIGURE_ASSET_EXTS:
            # Exclude compiled root main.pdf from figure assets
            if len(rel_parts) == 1 and path.name == main_pdf_name:
                continue
            figure_files.append(rel_posix)
    return {
        "tex_files": tex_files,
        "bib_files": bib_files,
        "other_files": other_files,
        "figure_files": figure_files,
        "dirs": dirs,
    }


def discover_tex_sections(repo_path: Path) -> list[tuple[str, str]]:
    """Return sorted (relative_path, human_title) pairs for all .tex files in repo."""
    if not repo_path.exists():
        return []
    results: list[tuple[str, str]] = []
    for path in sorted(repo_path.rglob("*.tex")):
        if not path.is_file():
            continue
        rel_parts = path.relative_to(repo_path).parts
        if any(part.startswith(".") or part in _IGNORED_DIRS for part in rel_parts):
            continue
        rel = path.relative_to(repo_path).as_posix()
        title = path.stem.replace("_", " ").replace("-", " ").title()
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
            # Strip unescaped % comments (preserving \%) before searching for section heading
            uncommented = "\n".join(
                re.sub(r"(?<!\\)%.*$", "", line) for line in text.splitlines()[:120]
            )
            extracted = _extract_section_title(uncommented)
            if extracted:
                title = extracted
        except OSError:
            pass
        results.append((rel, title))
    return results


class PaperOpsStore:
    """Thread-safe SQLite WAL store for repositories, issues, PRs, sections, and compile reports."""

    def __init__(self, db_path: Path | str | None = None, data_dir: Path | str | None = None):
        if db_path is not None:
            self.db_path = Path(db_path).expanduser()
            self.data_dir = self.db_path.parent
        else:
            self.data_dir = get_data_dir(data_dir)
            self.db_path = self.data_dir / "paperops.db"
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        resolved_key = str(self.db_path.resolve())
        with _INIT_LOCK:
            if resolved_key not in _INITIALIZED_DBS or not self.db_path.exists():
                self._init_schema()
                _INITIALIZED_DBS.add(resolved_key)

    @contextmanager
    def _conn(self, *, immediate: bool = False) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(
            str(self.db_path),
            timeout=10.0,
            isolation_level=None if immediate else "",
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=5000;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            if immediate:
                conn.execute("BEGIN IMMEDIATE;")
            yield conn
            if immediate:
                conn.execute("COMMIT;")
            else:
                conn.commit()
        except Exception:
            try:
                if immediate:
                    conn.execute("ROLLBACK;")
                else:
                    conn.rollback()
            except sqlite3.Error:
                pass
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._conn() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS repos (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    path TEXT NOT NULL UNIQUE,
                    main_tex TEXT NOT NULL DEFAULT 'main.tex',
                    bib_file TEXT NOT NULL DEFAULT 'references.bib',
                    venue TEXT NOT NULL DEFAULT 'generic',
                    advisor_authors_json TEXT NOT NULL DEFAULT '[]',
                    base_ref TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS issues (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    file TEXT NOT NULL,
                    line_start INTEGER NOT NULL DEFAULT 1,
                    line_end INTEGER NOT NULL DEFAULT 1,
                    source TEXT NOT NULL DEFAULT 'audit',
                    severity TEXT NOT NULL DEFAULT 'minor',
                    rule_id TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL,
                    rationale TEXT NOT NULL DEFAULT '',
                    snippet TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'open',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_issues_repo ON issues(repo_id);
                CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(repo_id, status);

                CREATE TABLE IF NOT EXISTS prs (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    issue_id TEXT,
                    file TEXT NOT NULL,
                    line_start INTEGER NOT NULL DEFAULT 1,
                    line_end INTEGER NOT NULL DEFAULT 1,
                    author_persona TEXT NOT NULL DEFAULT 'agent',
                    options_json TEXT NOT NULL DEFAULT '[]',
                    selected_option TEXT NOT NULL DEFAULT 'A',
                    protected_lines_hit INTEGER NOT NULL DEFAULT 0,
                    protected_ratio REAL NOT NULL DEFAULT 0.0,
                    guard_blocked INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'open',
                    reject_reason TEXT,
                    backup_snapshot TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_prs_repo ON prs(repo_id);

                CREATE TABLE IF NOT EXISTS sections (
                    repo_id TEXT NOT NULL,
                    file TEXT NOT NULL,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'unreviewed',
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (repo_id, file),
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS compile_reports (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    repo_id TEXT NOT NULL,
                    ok INTEGER NOT NULL,
                    engine TEXT NOT NULL,
                    pdf_path TEXT,
                    pages INTEGER,
                    overfull_count INTEGER NOT NULL DEFAULT 0,
                    overfull_lines_json TEXT NOT NULL DEFAULT '[]',
                    warnings_count INTEGER NOT NULL DEFAULT 0,
                    log_tail TEXT NOT NULL DEFAULT '',
                    compiled_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_compile_repo ON compile_reports(repo_id, id DESC);

                CREATE TABLE IF NOT EXISTS comments (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    target_type TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    author TEXT NOT NULL DEFAULT 'user',
                    kind TEXT NOT NULL DEFAULT 'comment',
                    body TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'open',
                    linked_pr_id TEXT,
                    conversation_id TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_comments_target
                    ON comments(repo_id, target_type, target_id);
                CREATE INDEX IF NOT EXISTS idx_comments_status
                    ON comments(repo_id, status);

                CREATE TABLE IF NOT EXISTS change_receipts (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    issue_id TEXT,
                    pr_id TEXT,
                    author TEXT NOT NULL DEFAULT 'agent',
                    summary TEXT NOT NULL,
                    files_changed TEXT NOT NULL DEFAULT '[]',
                    before_images TEXT NOT NULL DEFAULT '[]',
                    after_images TEXT NOT NULL DEFAULT '[]',
                    diff_text TEXT,
                    backup_json TEXT NOT NULL DEFAULT '{}',
                    status TEXT NOT NULL DEFAULT 'applied',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_changes_repo
                    ON change_receipts(repo_id, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_changes_issue
                    ON change_receipts(repo_id, issue_id);
                CREATE INDEX IF NOT EXISTS idx_changes_pr
                    ON change_receipts(repo_id, pr_id);

                CREATE TABLE IF NOT EXISTS review_requests (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    scope TEXT NOT NULL DEFAULT 'full',
                    personas TEXT NOT NULL DEFAULT '["advisor","pc"]',
                    focus_note TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending',
                    issues_created INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    completed_at TEXT,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_revreq_repo
                    ON review_requests(repo_id, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_revreq_status
                    ON review_requests(repo_id, status);

                CREATE TABLE IF NOT EXISTS watcher_sessions (
                    watch_key TEXT NOT NULL,
                    agent_handle TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT '',
                    state TEXT NOT NULL,
                    last_seen REAL NOT NULL,
                    PRIMARY KEY (watch_key, agent_handle)
                );

                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    handle TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'member',
                    color TEXT NOT NULL DEFAULT '#3b82f6',
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS auth_tokens (
                    id TEXT PRIMARY KEY,
                    token_hash TEXT NOT NULL UNIQUE,
                    user_id TEXT NOT NULL,
                    kind TEXT NOT NULL DEFAULT 'session',
                    label TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    expires_at TEXT,
                    last_used_at TEXT,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_auth_tokens_user
                    ON auth_tokens(user_id, kind);

                CREATE TABLE IF NOT EXISTS invite_links (
                    code TEXT PRIMARY KEY,
                    repo_id TEXT,
                    project_role TEXT NOT NULL DEFAULT 'editor',
                    created_by TEXT NOT NULL,
                    max_uses INTEGER NOT NULL DEFAULT 0,
                    uses_count INTEGER NOT NULL DEFAULT 0,
                    expires_at TEXT,
                    revoked INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_invite_links_repo
                    ON invite_links(repo_id);
                CREATE INDEX IF NOT EXISTS idx_prs_repo_status
                    ON prs(repo_id, status);
                CREATE INDEX IF NOT EXISTS idx_prs_repo_issue
                    ON prs(repo_id, issue_id);

                CREATE TABLE IF NOT EXISTS repo_members (
                    repo_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'editor',
                    added_at TEXT NOT NULL,
                    PRIMARY KEY (repo_id, user_id),
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            # Idempotent migration for compile_reports extra columns
            cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(compile_reports)").fetchall()
            }
            if "engine_used" not in cols:
                conn.execute("ALTER TABLE compile_reports ADD COLUMN engine_used TEXT")
            if "missing_compiler" not in cols:
                conn.execute(
                    "ALTER TABLE compile_reports ADD COLUMN missing_compiler INTEGER NOT NULL DEFAULT 0"
                )
            if "error_code" not in cols:
                conn.execute("ALTER TABLE compile_reports ADD COLUMN error_code TEXT")
            if "diagnostics_json" not in cols:
                conn.execute(
                    "ALTER TABLE compile_reports ADD COLUMN diagnostics_json TEXT NOT NULL DEFAULT '[]'"
                )
            comment_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(comments)").fetchall()
            }
            if "author_id" not in comment_cols:
                conn.execute("ALTER TABLE comments ADD COLUMN author_id TEXT")
            if "author_name" not in comment_cols:
                conn.execute("ALTER TABLE comments ADD COLUMN author_name TEXT")
            if "mentions_json" not in comment_cols:
                conn.execute(
                    "ALTER TABLE comments ADD COLUMN mentions_json TEXT NOT NULL DEFAULT '[]'"
                )

    # --- Repos ---

    @staticmethod
    def _row_to_repo(row: sqlite3.Row) -> PaperRepo:
        return PaperRepo(
            id=row["id"],
            name=row["name"],
            path=row["path"],
            main_tex=row["main_tex"],
            bib_file=row["bib_file"],
            venue=row["venue"],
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

    def delete_repo(self, repo_id: str) -> bool:
        with self._conn() as conn:
            conn.execute("DELETE FROM watcher_sessions WHERE watch_key = ?", (repo_id,))
            cur = conn.execute("DELETE FROM repos WHERE id = ?", (repo_id,))
            return cur.rowcount > 0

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
        with self._conn() as conn:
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
        counts = PaperOpsStore._comment_counts_with_conn(conn, repo_id)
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
        with self._conn() as conn:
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
        from .models import new_id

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
        from .models import new_id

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
        from .models import new_id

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
        from .models import new_id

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
