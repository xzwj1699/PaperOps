"""Safe Minimal-Diff patcher with conflict checks, advisor protection guard, and 1-click Undo."""

from __future__ import annotations

import difflib
from pathlib import Path

from .models import PROption, PROptionLabel, PRProposal, PaperRepo
from .store import PaperOpsStore


class PatcherError(Exception):
    """Base error raised by the PR patcher."""


class PatchNotFoundError(PatcherError):
    """Raised when a PR, option, or target file cannot be found."""


class PatchConflictError(PatcherError):
    """Raised when original_text no longer matches the target file or PR state is invalid."""


class GuardBlockedError(PatcherError):
    """Raised when a PR exceeds the advisor protected-lines rewrite threshold without force=True."""

    def __init__(self, message: str, protected_lines_hit: int, protected_ratio: float):
        super().__init__(message)
        self.protected_lines_hit = protected_lines_hit
        self.protected_ratio = protected_ratio


def compute_unified_diff(file_path: str, original_text: str, proposed_text: str) -> str:
    """Generate a clean unified diff for a minimal-diff edit."""
    orig_lines = original_text.splitlines(keepends=True)
    prop_lines = proposed_text.splitlines(keepends=True)
    if orig_lines and not orig_lines[-1].endswith("\n"):
        orig_lines[-1] += "\n"
    if prop_lines and not prop_lines[-1].endswith("\n"):
        prop_lines[-1] += "\n"
    diff_iter = difflib.unified_diff(
        orig_lines,
        prop_lines,
        fromfile=f"a/{file_path}",
        tofile=f"b/{file_path}",
        lineterm="\n",
    )
    return "".join(diff_iter)


def evaluate_pr_protection(
    repo: PaperRepo,
    file: str,
    line_start: int,
    line_end: int,
    original_text: str,
    proposed_text: str,
) -> tuple[int, float, bool]:
    """Call auditors.check_pr_protection when available, else return safe defaults."""
    try:
        from .auditors import check_pr_protection

        return check_pr_protection(
            repo=repo,
            file=file,
            line_start=line_start,
            line_end=line_end,
            original_text=original_text,
            proposed_text=proposed_text,
        )
    except Exception:
        return (0, 0.0, False)


def _resolve_repo_file(repo: PaperRepo, rel_file: str) -> Path:
    repo_root = Path(repo.path).expanduser().resolve()
    target = (repo_root / rel_file).resolve()
    try:
        target.relative_to(repo_root)
    except ValueError as exc:
        raise PatchConflictError(
            f"Refusing to modify path outside repository root: {rel_file}"
        ) from exc
    return target


def _replace_nearest_occurrence(
    content: str, original_text: str, proposed_text: str, hint_line: int
) -> str:
    """Replace the occurrence of original_text closest to hint_line (1-indexed)."""
    if not original_text:
        raise PatchConflictError("PR option has empty original_text; cannot patch safely.")

    positions: list[int] = []
    start = 0
    while True:
        idx = content.find(original_text, start)
        if idx == -1:
            break
        positions.append(idx)
        start = idx + 1

    if not positions:
        raise PatchConflictError(
            "Conflict: original_text no longer matches the target file. "
            "The file may have been edited externally since the PR was generated."
        )

    if len(positions) == 1:
        chosen = positions[0]
    else:
        target_line = max(1, hint_line)
        chosen = min(
            positions,
            key=lambda pos: abs((content.count("\n", 0, pos) + 1) - target_line),
        )

    return content[:chosen] + proposed_text + content[chosen + len(original_text) :]


def _select_option(pr: PRProposal, option_label: PROptionLabel | None) -> PROption:
    wanted = option_label or pr.selected_option
    for opt in pr.options:
        if opt.label == wanted:
            return opt
    if pr.options:
        return pr.options[0]
    raise PatchNotFoundError(f"PR {pr.id} has no patch options.")


def apply_pr(
    store: PaperOpsStore,
    repo: PaperRepo,
    pr_id: str,
    option_label: PROptionLabel | None = None,
    force: bool = False,
) -> PRProposal:
    """Apply a PR proposal to disk with conflict check, protection guard, and snapshot backup."""
    pr = store.get_pr(pr_id)
    if pr is None:
        raise PatchNotFoundError(f"PR not found: {pr_id}")
    if pr.status == "applied":
        raise PatchConflictError(f"PR {pr_id} is already applied.")

    chosen = _select_option(pr, option_label)

    # Re-evaluate protection for the selected option (if auditors module is installed)
    hit, ratio, blocked = evaluate_pr_protection(
        repo=repo,
        file=pr.file,
        line_start=pr.line_start,
        line_end=pr.line_end,
        original_text=chosen.original_text,
        proposed_text=chosen.proposed_text,
    )
    # Preserve persisted guard_blocked if the PR was already flagged on creation
    effective_hit = max(pr.protected_lines_hit, hit)
    effective_ratio = max(pr.protected_ratio, ratio)
    effective_blocked = pr.guard_blocked or blocked

    if effective_blocked and not force:
        raise GuardBlockedError(
            f"Advisor Protected-Lines guard blocked PR {pr.id}: "
            f"{effective_hit} protected line(s) touched with {effective_ratio:.0%} rewrite ratio. "
            "Pass force=true to override.",
            protected_lines_hit=effective_hit,
            protected_ratio=effective_ratio,
        )

    target = _resolve_repo_file(repo, pr.file)
    if not target.exists():
        raise PatchNotFoundError(f"Target file does not exist: {pr.file}")

    before_content = target.read_text(encoding="utf-8")
    after_content = _replace_nearest_occurrence(
        content=before_content,
        original_text=chosen.original_text,
        proposed_text=chosen.proposed_text,
        hint_line=pr.line_start,
    )

    # Save backup snapshot in SQLite before mutating file
    updated = store.update_pr(
        pr.id,
        selected_option=chosen.label,
        protected_lines_hit=effective_hit,
        protected_ratio=effective_ratio,
        guard_blocked=effective_blocked,
        backup_snapshot=before_content,
        status="applied",
    )
    target.write_text(after_content, encoding="utf-8")

    if pr.issue_id:
        store.update_issue(pr.issue_id, status="resolved")

    assert updated is not None
    return updated


def revert_pr(store: PaperOpsStore, repo: PaperRepo, pr_id: str) -> PRProposal:
    """Restore the pre-apply snapshot for an applied PR (1-click Undo)."""
    pr = store.get_pr(pr_id)
    if pr is None:
        raise PatchNotFoundError(f"PR not found: {pr_id}")
    if pr.status != "applied":
        raise PatchConflictError(
            f"PR {pr_id} cannot be reverted because its status is '{pr.status}'."
        )
    if pr.backup_snapshot is None:
        raise PatchConflictError(f"PR {pr_id} has no backup snapshot available.")

    target = _resolve_repo_file(repo, pr.file)
    target.write_text(pr.backup_snapshot, encoding="utf-8")

    updated = store.update_pr(pr.id, status="reverted")
    if pr.issue_id:
        store.update_issue(pr.issue_id, status="open")

    assert updated is not None
    return updated
