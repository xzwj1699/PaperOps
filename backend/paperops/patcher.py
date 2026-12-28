"""Safe Minimal-Diff patcher with conflict checks, advisor protection guard, and 1-click Undo."""

from __future__ import annotations

import difflib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import Any

from .models import (
    ChangeAuthor,
    ChangeReceipt,
    PREditHunk,
    PROption,
    PROptionLabel,
    PRProposal,
    PaperRepo,
)
from .rules import get_allowed_image_roots, save_attachment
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
    cleaned = rel_file.strip()
    if not cleaned or "\x00" in cleaned:
        raise PatchConflictError(f"Invalid file path: {rel_file}")
    repo_root = Path(repo.path).expanduser().resolve()
    target = (repo_root / cleaned).resolve()
    try:
        rel_posix = target.relative_to(repo_root).as_posix()
    except ValueError as exc:
        raise PatchConflictError(
            f"Refusing to modify path outside repository root: {rel_file}"
        ) from exc
    parts = Path(rel_posix).parts
    if ".git" in parts:
        raise PatchConflictError(
            f"Refusing to modify file inside .git: {rel_file}"
        )
    fname_lower = Path(rel_posix).name.lower()
    if fname_lower in (".latexmkrc", "latexmkrc", ".env") or fname_lower.startswith(".env."):
        raise PatchConflictError(
            f"Refusing to modify restricted config file: {rel_file}"
        )
    return target


def _atomic_write_text(target: Path, content: str) -> None:
    """Atomically write UTF-8 text via temp file in same directory + os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    encoded = content.encode("utf-8")
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=str(target.parent), prefix=".paperops_patch_", delete=False
        ) as fh:
            tmp_path = fh.name
            fh.write(encoded)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
        tmp_path = None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _replace_nearest_occurrence(
    content: str, original_text: str, proposed_text: str, hint_line: int
) -> tuple[str, int, int]:
    """Replace the occurrence of original_text closest to hint_line (1-indexed), returning (new_content, actual_line_start, chosen_offset)."""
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

    actual_line_start = content.count("\n", 0, chosen) + 1
    new_content = content[:chosen] + proposed_text + content[chosen + len(original_text) :]
    return new_content, actual_line_start, chosen


_REVERSE_HUNK_CONFLICT_MSG = (
    "目标改动行在应用后已被手动修改，为防覆盖你的手改，请通过 git diff 手动回滚"
)


def _reverse_replace_hunk(
    content: str,
    new_text: str,
    original_text: str,
    expected_line_start: int,
    context_before: str = "",
    context_after: str = "",
) -> str:
    """Safely reverse-replace an applied hunk (new_text -> original_text) while preserving all other manual edits."""
    if not new_text:
        anchor = context_before + context_after
        if not anchor:
            raise PatchConflictError(_REVERSE_HUNK_CONFLICT_MSG)
        positions_anchor: list[int] = []
        start = 0
        while True:
            idx = content.find(anchor, start)
            if idx == -1:
                break
            positions_anchor.append(idx)
            start = idx + 1
        if len(positions_anchor) == 1:
            insert_at = positions_anchor[0] + len(context_before)
            return content[:insert_at] + original_text + content[insert_at:]
        if len(positions_anchor) > 1:
            at_expected_anchor = [
                pos
                for pos in positions_anchor
                if (content.count("\n", 0, pos + len(context_before)) + 1)
                == max(1, expected_line_start)
            ]
            if len(at_expected_anchor) == 1:
                insert_at = at_expected_anchor[0] + len(context_before)
                return content[:insert_at] + original_text + content[insert_at:]
        raise PatchConflictError(_REVERSE_HUNK_CONFLICT_MSG)

    positions: list[int] = []
    start = 0
    while True:
        idx = content.find(new_text, start)
        if idx == -1:
            break
        positions.append(idx)
        start = idx + 1

    if not positions:
        raise PatchConflictError(_REVERSE_HUNK_CONFLICT_MSG)

    if len(positions) == 1:
        chosen = positions[0]
    else:
        # Check whether exactly one occurrence sits at the expected line window
        at_expected = [
            pos
            for pos in positions
            if (content.count("\n", 0, pos) + 1) == max(1, expected_line_start)
        ]
        if len(at_expected) == 1:
            chosen = at_expected[0]
        else:
            raise PatchConflictError(_REVERSE_HUNK_CONFLICT_MSG)

    return content[:chosen] + original_text + content[chosen + len(new_text) :]


def get_option_hunks(pr: PRProposal, option: PROption) -> list[PREditHunk]:
    """Return the normalized list of edit hunks for a PR option (1 hunk for legacy PRs, N for multi-hunk PRs)."""
    if option.edits:
        return list(option.edits)
    return [
        PREditHunk(
            file=pr.file,
            line_start=pr.line_start,
            line_end=max(pr.line_start, pr.line_end),
            original_text=option.original_text,
            proposed_text=option.proposed_text,
            unified_diff=option.unified_diff,
        )
    ]


def evaluate_multi_hunk_protection(
    repo: PaperRepo,
    hunks: list[PREditHunk],
    override_proposed: list[str] | None = None,
) -> tuple[int, float, bool]:
    """Aggregate advisor git-blame protection across all hunks of a PR option."""
    total_hit = 0
    max_ratio = 0.0
    any_blocked = False
    for idx, h in enumerate(hunks):
        prop = (
            override_proposed[idx]
            if override_proposed is not None and idx < len(override_proposed)
            else h.proposed_text
        )
        hit, ratio, blocked = evaluate_pr_protection(
            repo=repo,
            file=h.file,
            line_start=h.line_start,
            line_end=max(h.line_start, h.line_end),
            original_text=h.original_text,
            proposed_text=prop,
        )
        total_hit += hit
        max_ratio = max(max_ratio, ratio)
        any_blocked = any_blocked or blocked
    return total_hit, max_ratio, any_blocked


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
    override_text: str | None = None,
    override_edits: list[str] | None = None,
) -> PRProposal:
    """Apply a single-hunk or multi-hunk PR atomically with conflict checks, advisor guard, and exact reverse-hunk Undo."""
    pr = store.get_pr(pr_id)
    if pr is None:
        raise PatchNotFoundError(f"PR not found: {pr_id}")
    if pr.status == "applied":
        raise PatchConflictError(f"PR {pr_id} is already applied.")

    chosen = _select_option(pr, option_label)
    hunks = get_option_hunks(pr, chosen)
    if not hunks:
        raise PatchNotFoundError(f"PR {pr.id} option {chosen.label} has no edit hunks.")

    if override_edits is not None and len(override_edits) != len(hunks):
        raise PatchConflictError(
            f"override_edits length ({len(override_edits)}) does not match hunk count ({len(hunks)})."
        )

    effective_proposed_list: list[str] = []
    any_overridden = False
    for idx, h in enumerate(hunks):
        if override_edits is not None:
            prop = override_edits[idx]
        elif override_text is not None and len(hunks) == 1:
            prop = override_text
        else:
            prop = h.proposed_text
        if prop != h.proposed_text:
            any_overridden = True
        effective_proposed_list.append(prop)

    # Stage all target files in memory first (all-or-nothing atomicity across multi-file hunks)
    staged_targets: dict[str, Path] = {}
    staged_contents: dict[str, str] = {}
    for h in hunks:
        if h.file not in staged_targets:
            target = _resolve_repo_file(repo, h.file)
            if not target.exists():
                raise PatchNotFoundError(f"Target file does not exist: {h.file}")
            staged_targets[h.file] = target
            staged_contents[h.file] = target.read_text(encoding="utf-8")

    # Resolve exact occurrences against the original disk snapshot first so:
    # 1. Overlapping intra-PR hunks are caught cleanly before mutating anything.
    # 2. Advisor git-blame protection runs on the ACTUAL resolved line numbers (not stale hints).
    indexed_by_file: dict[str, list[tuple[int, PREditHunk, str]]] = {}
    for idx, h in enumerate(hunks):
        indexed_by_file.setdefault(h.file, []).append(
            (idx, h, effective_proposed_list[idx])
        )

    resolved_hunks_for_guard: list[PREditHunk] = []
    resolved_props_for_guard: list[str] = []
    applied_hunk_metas: list[dict[str, Any]] = []

    for rel_file, items in indexed_by_file.items():
        # Check intra-PR resolved byte-span overlaps against the pre-edit file
        initial_text = staged_contents[rel_file]
        pre_spans: list[tuple[int, int, int, int]] = []
        for orig_idx, h, _eff_prop in items:
            _, actual_ln, offset = _replace_nearest_occurrence(
                content=initial_text,
                original_text=h.original_text,
                proposed_text="",
                hint_line=h.line_start,
            )
            span_end = offset + len(h.original_text)
            for prev_start, prev_end, prev_ln, prev_idx in pre_spans:
                if offset < prev_end and prev_start < span_end:
                    raise PatchConflictError(
                        f"Overlapping hunks inside PR {pr.id} on {rel_file} "
                        f"(hunk #{prev_idx + 1} at L{prev_ln} overlaps hunk #{orig_idx + 1} at L{actual_ln})."
                    )
            pre_spans.append((offset, span_end, actual_ln, orig_idx))
            resolved_hunks_for_guard.append(
                h.model_copy(
                    update={
                        "line_start": actual_ln,
                        "line_end": actual_ln + h.original_text.count("\n"),
                    }
                )
            )
            resolved_props_for_guard.append(effective_proposed_list[orig_idx])

        # Descending by line_start keeps earlier line hints stable within the same file
        ordered = sorted(
            items,
            key=lambda it: (it[1].line_start, max(it[1].line_start, it[1].line_end), it[0]),
            reverse=True,
        )
        content = initial_text
        for _orig_idx, h, eff_prop in ordered:
            before_step = content
            content, actual_line_start, chosen_offset = _replace_nearest_occurrence(
                content=before_step,
                original_text=h.original_text,
                proposed_text=eff_prop,
                hint_line=h.line_start,
            )
            context_before = before_step[max(0, chosen_offset - 48) : chosen_offset]
            orig_end_offset = chosen_offset + len(h.original_text)
            context_after = before_step[orig_end_offset : orig_end_offset + 48]

            entry: dict[str, Any] = {
                "file": rel_file,
                "line_start": actual_line_start,
                "new_line_end": actual_line_start + eff_prop.count("\n"),
                "original_text": h.original_text,
                "new_text": eff_prop,
                "overridden": eff_prop != h.proposed_text,
            }
            if not eff_prop:
                entry["context_before"] = context_before
                entry["context_after"] = context_after
            applied_hunk_metas.append(entry)
        staged_contents[rel_file] = content

    # Evaluate advisor protection on the chosen option's ACTUAL resolved lines & proposed text
    # (so a blocked Plan A never falsely blocks a safe Plan B or safe user override!)
    hit, ratio, blocked = evaluate_multi_hunk_protection(
        repo=repo,
        hunks=resolved_hunks_for_guard,
        override_proposed=resolved_props_for_guard,
    )
    same_unmodified_option = (chosen.label == pr.selected_option) and not any_overridden
    effective_hit = max(pr.protected_lines_hit, hit) if same_unmodified_option else hit
    effective_ratio = max(pr.protected_ratio, ratio) if same_unmodified_option else ratio
    effective_blocked = (pr.guard_blocked or blocked) if same_unmodified_option else blocked

    if effective_blocked and not force:
        raise GuardBlockedError(
            f"Advisor Protected-Lines guard blocked PR {pr.id}: "
            f"{effective_hit} protected line(s) touched with {effective_ratio:.0%} rewrite ratio. "
            "Pass force=true to override.",
            protected_lines_hit=effective_hit,
            protected_ratio=effective_ratio,
        )

    # Persist minimal reverse-hunk metadata (single-hunk keeps legacy JSON schema for compatibility)
    if len(applied_hunk_metas) == 1 and applied_hunk_metas[0]["file"] == pr.file:
        single = dict(applied_hunk_metas[0])
        single.pop("file", None)
        hunk_meta_dict: dict[str, Any] = {
            "mode": "reverse_hunk",
            "option": chosen.label,
            **single,
        }
    else:
        hunk_meta_dict = {
            "mode": "reverse_hunks_multi",
            "option": chosen.label,
            "overridden": any_overridden,
            "hunks": applied_hunk_metas,
        }
    hunk_meta = json.dumps(hunk_meta_dict, ensure_ascii=False)

    # All hunks validated cleanly in memory — now atomically write every touched file
    for rel_file, target in staged_targets.items():
        _atomic_write_text(target, staged_contents[rel_file])

    updated = store.update_pr(
        pr.id,
        selected_option=chosen.label,
        protected_lines_hit=effective_hit,
        protected_ratio=effective_ratio,
        guard_blocked=effective_blocked,
        backup_snapshot=hunk_meta,
        status="applied",
    )

    if pr.issue_id:
        store.update_issue(pr.issue_id, status="resolved")

    assert updated is not None
    return updated


def revert_pr(store: PaperOpsStore, repo: PaperRepo, pr_id: str) -> PRProposal:
    """Revert an applied single-hunk or multi-hunk PR atomically, preserving all other manual edits."""
    pr = store.get_pr(pr_id)
    if pr is None:
        raise PatchNotFoundError(f"PR not found: {pr_id}")
    if pr.status != "applied":
        raise PatchConflictError(
            f"PR {pr_id} cannot be reverted because its status is '{pr.status}'."
        )

    meta: dict[str, Any] | None = None
    if pr.backup_snapshot:
        try:
            parsed = json.loads(pr.backup_snapshot)
            if isinstance(parsed, dict):
                meta = parsed
        except (ValueError, KeyError, TypeError):
            meta = None

    if meta is not None and meta.get("mode") == "reverse_hunks_multi":
        raw_hunks = meta.get("hunks") or []
        if not isinstance(raw_hunks, list) or not raw_hunks:
            raise PatchConflictError(_REVERSE_HUNK_CONFLICT_MSG)
        staged_targets: dict[str, Path] = {}
        staged_contents: dict[str, str] = {}
        try:
            for item in raw_hunks:
                if not isinstance(item, dict) or "file" not in item:
                    raise PatchConflictError(_REVERSE_HUNK_CONFLICT_MSG)
                rel_file = str(item["file"])
                if rel_file not in staged_targets:
                    target = _resolve_repo_file(repo, rel_file)
                    if not target.exists():
                        raise PatchNotFoundError(f"Target file does not exist: {rel_file}")
                    staged_targets[rel_file] = target
                    staged_contents[rel_file] = target.read_text(encoding="utf-8")

            # Undo in strict LIFO reverse order in memory (all-or-nothing)
            for item in reversed(raw_hunks):
                rel_file = str(item["file"])
                staged_contents[rel_file] = _reverse_replace_hunk(
                    content=staged_contents[rel_file],
                    new_text=str(item["new_text"]),
                    original_text=str(item["original_text"]),
                    expected_line_start=int(item.get("line_start") or 1),
                    context_before=str(item.get("context_before") or ""),
                    context_after=str(item.get("context_after") or ""),
                )
        except (KeyError, TypeError, ValueError) as exc:
            raise PatchConflictError(_REVERSE_HUNK_CONFLICT_MSG) from exc

        for rel_file, target in staged_targets.items():
            _atomic_write_text(target, staged_contents[rel_file])
    else:
        target = _resolve_repo_file(repo, pr.file)
        if not target.exists():
            raise PatchNotFoundError(f"Target file does not exist: {pr.file}")

        original_text: str | None = None
        new_text: str | None = None
        expected_line_start = pr.line_start
        context_before = ""
        context_after = ""

        if meta is not None and meta.get("mode") == "reverse_hunk":
            original_text = str(meta["original_text"])
            new_text = str(meta["new_text"])
            expected_line_start = int(meta.get("line_start") or pr.line_start)
            context_before = str(meta.get("context_before") or "")
            context_after = str(meta.get("context_after") or "")

        if original_text is None or new_text is None:
            chosen = _select_option(pr, pr.selected_option)
            original_text = chosen.original_text
            new_text = chosen.proposed_text

        current_content = target.read_text(encoding="utf-8")
        reverted_content = _reverse_replace_hunk(
            content=current_content,
            new_text=new_text,
            original_text=original_text,
            expected_line_start=expected_line_start,
            context_before=context_before,
            context_after=context_after,
        )
        _atomic_write_text(target, reverted_content)

    updated = store.update_pr(pr.id, status="reverted")
    if pr.issue_id:
        store.update_issue(pr.issue_id, status="open")
    store.mark_changes_reverted_for_pr(pr.id)

    assert updated is not None
    return updated


# --- Change Receipts: Recording, Auto-Diff, Attachment Copy & Safe Revert ---


_MAX_DIFF_BYTES = 12 * 1024


def _normalize_repo_rel_paths(repo: PaperRepo, raw_paths: list[str]) -> list[str]:
    """Validate and normalize file paths to stay strictly within repo.path."""
    repo_root = Path(repo.path).expanduser().resolve()
    normalized: list[str] = []
    seen: set[str] = set()
    for raw in raw_paths:
        cleaned = raw.strip()
        if not cleaned:
            continue
        p = Path(cleaned)
        candidate = (p if p.is_absolute() else (repo_root / p)).resolve()
        try:
            rel = candidate.relative_to(repo_root).as_posix()
        except ValueError as exc:
            raise PatchConflictError(
                f"Refusing to reference file outside repository root: {cleaned}"
            ) from exc
        if rel not in seen:
            seen.add(rel)
            normalized.append(rel)
    return normalized


def _normalize_receipt_images(
    store: PaperOpsStore,
    repo: PaperRepo,
    images: list[str] | None,
    *,
    restrict_to_repo: bool = False,
) -> list[str]:
    """Copy allowlisted local image paths into PaperOps attachments storage; keep existing API URLs untouched."""
    if not images:
        return []
    repo_root = Path(repo.path).expanduser().resolve()
    allowed_roots = (
        [repo_root]
        if restrict_to_repo
        else get_allowed_image_roots(data_dir=store.data_dir, repo_paths=[repo_root])
    )
    urls: list[str] = []
    for raw in images:
        item = raw.strip()
        if not item:
            continue
        if (
            item.startswith("/api/attachments/")
            or item.startswith(f"/api/repos/{repo.id}/attachments/")
            or (not restrict_to_repo and item.startswith("/api/local-image"))
        ):
            urls.append(item)
            continue
        if item.startswith("file://"):
            if restrict_to_repo:
                raise ValueError("Host file:// image paths are disabled in server mode.")
            item = item[7:]
        p = Path(item).expanduser()
        if not p.is_absolute():
            p = repo_root / p
        elif restrict_to_repo:
            raise ValueError("Absolute host image paths are disabled in server mode.")
        url = save_attachment(
            store.data_dir,
            str(p),
            allowed_roots=allowed_roots,
            repo_id=repo.id if restrict_to_repo else None,
        )
        urls.append(url)
    return urls


def _git_available_in_repo(repo_dir: Path) -> bool:
    if not shutil.which("git"):
        return False
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--is-inside-work-tree"],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False
    return proc.returncode == 0 and proc.stdout.strip() == "true"


def _git_tracked_in_head(repo_dir: Path, rel_paths: list[str]) -> list[str]:
    if not rel_paths or not _git_available_in_repo(repo_dir):
        return []
    tracked: list[str] = []
    for rel in rel_paths:
        try:
            proc = subprocess.run(
                ["git", "cat-file", "-e", f"HEAD:{rel}"],
                cwd=str(repo_dir),
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
        except subprocess.TimeoutExpired:
            continue
        if proc.returncode == 0:
            tracked.append(rel)
    return tracked


def _capture_git_diff_head(repo_dir: Path, rel_paths: list[str]) -> str | None:
    if not rel_paths or not _git_available_in_repo(repo_dir):
        return None
    try:
        proc = subprocess.run(
            ["git", "diff", "HEAD", "--", *rel_paths],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return None
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    raw = proc.stdout
    encoded = raw.encode("utf-8", errors="ignore")
    if len(encoded) > _MAX_DIFF_BYTES:
        clipped = encoded[:_MAX_DIFF_BYTES].decode("utf-8", errors="ignore")
        return clipped.rstrip() + "\n... [diff truncated at 12 KB]\n"
    return raw


def record_change_receipt(
    store: PaperOpsStore,
    repo: PaperRepo,
    summary: str,
    files_changed: list[str],
    issue_id: str | None = None,
    pr_id: str | None = None,
    author: ChangeAuthor = "agent",
    before_images: list[str] | None = None,
    after_images: list[str] | None = None,
    diff_text: str | None = None,
    resolve_issue: bool = True,
    restrict_to_repo: bool = False,
) -> ChangeReceipt:
    """Record a verifiable ChangeReceipt with copied preview images, optional git diff, and revert metadata."""
    clean_summary = summary.strip()
    if not clean_summary:
        raise PatchConflictError("Change receipt summary must not be empty.")

    safe_files = _normalize_repo_rel_paths(repo, files_changed)
    before_urls = _normalize_receipt_images(
        store, repo, before_images, restrict_to_repo=restrict_to_repo
    )
    after_urls = _normalize_receipt_images(
        store, repo, after_images, restrict_to_repo=restrict_to_repo
    )

    repo_dir = Path(repo.path).expanduser().resolve()
    effective_diff = diff_text
    if effective_diff is None and safe_files:
        effective_diff = _capture_git_diff_head(repo_dir, safe_files)

    backup_meta: dict[str, Any] = {}
    if pr_id:
        backup_meta = {"kind": "pr", "pr_id": pr_id}
    else:
        tracked = _git_tracked_in_head(repo_dir, safe_files)
        if tracked:
            backup_meta = {
                "kind": "git",
                "git_ref": "HEAD",
                "git_tracked_files": tracked,
            }

    receipt = store.create_change_receipt(
        ChangeReceipt(
            repo_id=repo.id,
            issue_id=issue_id,
            pr_id=pr_id,
            author=author,
            summary=clean_summary,
            files_changed=safe_files,
            before_images=before_urls,
            after_images=after_urls,
            diff_text=effective_diff,
            status="applied",
        ),
        backup_meta=backup_meta,
    )

    if resolve_issue and issue_id:
        store.update_issue(issue_id, status="resolved")

    return receipt


def revert_change_receipt(
    store: PaperOpsStore, repo: PaperRepo, change_id: str
) -> ChangeReceipt:
    """Safely revert a recorded ChangeReceipt via PR snapshot or git checkout HEAD."""
    receipt = store.get_change_receipt(change_id)
    if receipt is None or receipt.repo_id != repo.id:
        raise PatchNotFoundError(f"Change receipt not found: {change_id}")
    if receipt.status != "applied":
        raise PatchConflictError(
            f"Change receipt {change_id} is already '{receipt.status}'."
        )

    backup_meta = store.get_change_backup_meta(change_id)
    linked_pr_id = receipt.pr_id or backup_meta.get("pr_id")

    if linked_pr_id:
        pr = store.get_pr(str(linked_pr_id))
        if pr is not None and pr.status == "applied":
            revert_pr(store, repo, pr.id)
            store.update_pr(pr.id, status="open")
        updated = store.update_change_receipt_status(change_id, "reverted")
        if receipt.issue_id:
            store.update_issue(receipt.issue_id, status="open")
        assert updated is not None
        return updated

    tracked_raw = backup_meta.get("git_tracked_files") or []
    if tracked_raw:
        safe_paths = _normalize_repo_rel_paths(repo, [str(p) for p in tracked_raw])
        repo_dir = Path(repo.path).expanduser().resolve()
        if not _git_available_in_repo(repo_dir):
            raise PatchConflictError("Git is unavailable to revert tracked files.")
        try:
            proc = subprocess.run(
                ["git", "checkout", "HEAD", "--", *safe_paths],
                cwd=str(repo_dir),
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise PatchConflictError("git checkout HEAD timed out.") from exc
        if proc.returncode != 0:
            raise PatchConflictError(
                f"git checkout HEAD failed: {proc.stderr.strip() or proc.stdout.strip()}"
            )
        updated = store.update_change_receipt_status(change_id, "reverted")
        if receipt.issue_id:
            store.update_issue(receipt.issue_id, status="open")
        assert updated is not None
        return updated

    raise PatchConflictError(
        f"Change receipt {change_id} has no PR snapshot or git HEAD backup to revert."
    )
