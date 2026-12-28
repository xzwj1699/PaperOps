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

from ..models import (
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
from ..rules import get_data_dir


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


class BaseStore:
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

                CREATE TABLE IF NOT EXISTS repo_remotes (
                    repo_id TEXT PRIMARY KEY,
                    provider TEXT NOT NULL DEFAULT 'git',
                    remote_url TEXT NOT NULL,
                    branch TEXT NOT NULL DEFAULT '',
                    username TEXT NOT NULL DEFAULT '',
                    token_enc TEXT NOT NULL DEFAULT '',
                    last_sync_at TEXT,
                    last_sync_status TEXT,
                    last_sync_message TEXT,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS data_bindings (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    label TEXT NOT NULL,
                    data_file TEXT NOT NULL,
                    selector TEXT NOT NULL,
                    format_spec TEXT NOT NULL DEFAULT '{value}',
                    target_file TEXT NOT NULL DEFAULT '',
                    target_line INTEGER NOT NULL DEFAULT 0,
                    last_value TEXT NOT NULL DEFAULT '',
                    last_raw_value TEXT NOT NULL DEFAULT '',
                    last_file_sha256 TEXT NOT NULL DEFAULT '',
                    snapshot_path TEXT NOT NULL DEFAULT '',
                    history_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_data_bindings_repo
                    ON data_bindings(repo_id);

                CREATE TABLE IF NOT EXISTS share_links (
                    id TEXT PRIMARY KEY,
                    repo_id TEXT NOT NULL,
                    token TEXT NOT NULL UNIQUE,
                    label TEXT NOT NULL DEFAULT '',
                    allow_comments INTEGER NOT NULL DEFAULT 1,
                    created_by TEXT NOT NULL DEFAULT 'local',
                    expires_at TEXT,
                    revoked INTEGER NOT NULL DEFAULT 0,
                    view_count INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_share_links_repo
                    ON share_links(repo_id);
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
            repo_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(repos)").fetchall()
            }
            if "compile_engine" not in repo_cols:
                conn.execute(
                    "ALTER TABLE repos ADD COLUMN compile_engine TEXT NOT NULL DEFAULT 'auto'"
                )

