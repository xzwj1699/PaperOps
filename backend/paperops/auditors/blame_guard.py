"""Git blame & diff protection guard for advisor/human-authored LaTeX spans."""

from __future__ import annotations

from difflib import SequenceMatcher
from pathlib import Path
import re
import subprocess

from ..models import PaperRepo

REWRITE_BLOCK_THRESHOLD = 0.35

_BLAME_HEADER_RE = re.compile(r"^([0-9a-f]{40})\s+\d+\s+(\d+)")
_HUNK_HEADER_RE = re.compile(r"^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@")
_ZERO_SHA = "0" * 40


def _run_git(repo_root: Path, args: list[str]) -> subprocess.CompletedProcess[str] | None:
    try:
        return subprocess.run(
            ["git", *args],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None


def _is_git_repo(repo_root: Path) -> bool:
    if not repo_root.exists():
        return False
    proc = _run_git(repo_root, ["rev-parse", "--is-inside-work-tree"])
    return proc is not None and proc.returncode == 0 and proc.stdout.strip() == "true"


def _resolve_rel_file(repo_root: Path, file: str) -> str | None:
    p = Path(file)
    if p.is_absolute():
        try:
            rel = p.resolve().relative_to(repo_root.resolve())
        except ValueError:
            return None
    else:
        rel = p
    full = repo_root / rel
    if not full.exists():
        return None
    return rel.as_posix()


def _protected_lines_via_blame(
    repo_root: Path,
    rel_file: str,
    line_start: int,
    line_end: int,
    advisor_authors: list[str],
) -> set[int]:
    """Identify lines in [line_start, line_end] authored by any advisor author."""
    targets = [a.strip().lower() for a in advisor_authors if a and a.strip()]
    if not targets:
        return set()

    proc = _run_git(
        repo_root,
        [
            "blame",
            "--line-porcelain",
            "-L",
            f"{line_start},{line_end}",
            "--",
            rel_file,
        ],
    )
    if proc is None or proc.returncode != 0:
        return set()

    protected: set[int] = set()
    cur_sha = ""
    cur_line = 0
    cur_author = ""
    cur_mail = ""

    for raw in proc.stdout.splitlines():
        m_hdr = _BLAME_HEADER_RE.match(raw)
        if m_hdr:
            cur_sha = m_hdr.group(1)
            cur_line = int(m_hdr.group(2))
            cur_author = ""
            cur_mail = ""
            continue
        if raw.startswith("author "):
            cur_author = raw[len("author ") :].strip().lower()
        elif raw.startswith("author-mail "):
            cur_mail = raw[len("author-mail ") :].strip().strip("<>").lower()
        elif raw.startswith("\t"):
            # End of one porcelain record; evaluate match.
            if cur_sha != _ZERO_SHA and cur_line > 0:
                if any(t in cur_author or t in cur_mail for t in targets):
                    protected.add(cur_line)

    return protected


def _protected_lines_via_diff(
    repo_root: Path,
    rel_file: str,
    line_start: int,
    line_end: int,
    base_ref: str,
) -> set[int]:
    """Identify lines in [line_start, line_end] modified since `base_ref`."""
    proc = _run_git(
        repo_root,
        ["diff", "-U0", base_ref, "--", rel_file],
    )
    if proc is None or proc.returncode != 0:
        return set()

    protected: set[int] = set()
    for raw in proc.stdout.splitlines():
        m = _HUNK_HEADER_RE.match(raw)
        if not m:
            continue
        hunk_start = int(m.group(1))
        hunk_count = int(m.group(2)) if m.group(2) is not None else 1
        if hunk_count == 0:
            continue
        for ln in range(hunk_start, hunk_start + hunk_count):
            if line_start <= ln <= line_end:
                protected.add(ln)

    return protected


def compute_word_rewrite_ratio(original_text: str, proposed_text: str) -> float:
    """Compute word-level rewrite ratio in [0.0, 1.0] using SequenceMatcher."""
    orig_words = re.findall(r"\S+", original_text or "")
    prop_words = re.findall(r"\S+", proposed_text or "")
    if not orig_words and not prop_words:
        return 0.0
    if not orig_words or not prop_words:
        return 1.0
    similarity = SequenceMatcher(None, orig_words, prop_words).ratio()
    return round(max(0.0, min(1.0, 1.0 - similarity)), 4)


def check_pr_protection(
    repo: PaperRepo,
    file: str,
    line_start: int,
    line_end: int,
    original_text: str,
    proposed_text: str,
) -> tuple[int, float, bool]:
    """Check whether a PR rewrite touches advisor/human-protected lines.

    Returns:
        (protected_lines_hit, protected_ratio, guard_blocked)
    """
    repo_root = Path(repo.path)
    if not _is_git_repo(repo_root):
        return (0, 0.0, False)

    rel_file = _resolve_rel_file(repo_root, file)
    if rel_file is None:
        return (0, 0.0, False)

    full_path = repo_root / rel_file
    try:
        total_lines = len(full_path.read_text(encoding="utf-8", errors="replace").splitlines())
    except OSError:
        return (0, 0.0, False)
    if total_lines == 0:
        return (0, 0.0, False)

    start = max(1, min(int(line_start), total_lines))
    end = max(start, min(int(line_end), total_lines))

    protected_lines: set[int] = set()
    if repo.advisor_authors:
        protected_lines = _protected_lines_via_blame(
            repo_root, rel_file, start, end, repo.advisor_authors
        )
    elif repo.base_ref:
        protected_lines = _protected_lines_via_diff(
            repo_root, rel_file, start, end, repo.base_ref
        )

    protected_lines_hit = len(protected_lines)
    if protected_lines_hit == 0:
        return (0, 0.0, False)

    rewrite_ratio = compute_word_rewrite_ratio(original_text, proposed_text)
    guard_blocked = rewrite_ratio > REWRITE_BLOCK_THRESHOLD
    return (protected_lines_hit, rewrite_ratio, guard_blocked)


def format_protection_warning(
    protected_lines_hit: int,
    protected_ratio: float,
    guard_blocked: bool,
    file: str = "",
) -> str:
    """Format a concise Chinese human-facing warning for Advisor/human line protection."""
    if protected_lines_hit <= 0:
        return ""
    loc = f"（`{file}`）" if file else ""
    pct = protected_ratio * 100.0
    threshold_pct = REWRITE_BLOCK_THRESHOLD * 100.0
    if guard_blocked:
        return (
            f"导师/人工精修保护锁已拦截{loc}：本次改动命中 {protected_lines_hit} 行受保护文本，"
            f"词级改写比例达 {pct:.1f}%（超过阈值 {threshold_pct:.0f}%）。"
            f"为避免覆盖人工润色表达，默认禁止直接应用；请改用最小化 Diff 或在确认后强制应用。"
        )
    return (
        f"提示{loc}：本次改动触及 {protected_lines_hit} 行导师/人工精修文本"
        f"（词级改写比例 {pct:.1f}% ≤ {threshold_pct:.0f}% 阈值），符合最小化修改要求，已放行。"
    )
