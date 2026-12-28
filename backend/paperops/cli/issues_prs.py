"""Issue and PR proposal CLI commands."""

from __future__ import annotations

from contextlib import ExitStack
import json
from pathlib import Path
import signal
import sys
import time
from typing import Any
import uuid

import click
import httpx
from rich.table import Table
import uvicorn

from .. import __version__
from ..latex_compiler import (
    compile_repo,
    discover_tex_environment,
    get_tex_install_command,
)
from ..models import Issue, PREditHunk, PROption, PRProposal, PaperRepo, ReviewComment
from ..patcher import (
    GuardBlockedError,
    PatchConflictError,
    PatchNotFoundError,
    apply_pr,
    compute_unified_diff,
    evaluate_multi_hunk_protection,
    evaluate_pr_protection,
    get_option_hunks,
    record_change_receipt,
    revert_pr,
)
from ..rules import (
    ensure_default_profiles,
    get_comment_intent_guidance,
    get_data_dir,
    get_edit_policy_guidance,
    load_all_rules,
    load_settings,
    merge_profile_rules,
    save_attachment,
    upsert_rule,
)
from ..store import PaperOpsStore
from .common import (
    _cli_http_client,
    _emit_json,
    _format_http_error,
    _is_loopback_url,
    _read_text_arg,
    _resolve_repo,
    _should_bypass_proxy,
    console,
    main,
)


# --- Issue subcommands ---


@main.group()
def issue() -> None:
    """Manage paper review issues."""


@issue.command("list")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--source", default=None, help="Filter by source (audit|advisor|pc|de_ai|bib|anon).")
@click.option("--severity", default=None, help="Filter by severity (critical|major|minor|style).")
@click.option("--status", default=None, help="Filter by status (open|pr_ready|resolved|rejected|dismissed).")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def issue_list(
    repo_ref: str | None,
    source: str | None,
    severity: str | None,
    status: str | None,
    as_json: bool,
) -> None:
    """List issues for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    issues = store.list_issues(
        repo.id, source=source, severity=severity, status=status
    )
    if as_json:
        _emit_json(issues)
        return
    table = Table(title=f"Issues — {repo.name} ({len(issues)})")
    table.add_column("ID", style="cyan")
    table.add_column("Sev")
    table.add_column("Src")
    table.add_column("Status")
    table.add_column("Location")
    table.add_column("Title")
    for iss in issues:
        table.add_row(
            iss.id,
            iss.severity,
            iss.source,
            iss.status,
            f"{iss.file}:{iss.line_start}",
            iss.title,
        )
    console.print(table)


@issue.command("add")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--file", "rel_file", required=True, help="Relative path to file in repo.")
@click.option("--line-start", type=int, default=1, show_default=True)
@click.option("--line-end", type=int, default=None)
@click.option(
    "--source",
    type=click.Choice(["audit", "advisor", "pc", "de_ai", "bib", "anon", "user", "external"]),
    default="advisor",
    show_default=True,
)
@click.option(
    "--severity",
    type=click.Choice(["critical", "major", "minor", "style"]),
    default="major",
    show_default=True,
)
@click.option("--rule-id", default="", help="Optional originating rule ID.")
@click.option("--title", required=True, help="Short actionable issue title.")
@click.option("--rationale", default="", help="Detailed rationale.")
@click.option("--snippet", default="", help="Relevant verbatim LaTeX snippet.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def issue_add(
    repo_ref: str | None,
    rel_file: str,
    line_start: int,
    line_end: int | None,
    source: str,
    severity: str,
    rule_id: str,
    title: str,
    rationale: str,
    snippet: str,
    as_json: bool,
) -> None:
    """Create a structured review issue."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    if source != "user":
        store.touch_working_watcher(repo.id)
    created = store.create_issue(
        Issue(
            repo_id=repo.id,
            file=rel_file,
            line_start=line_start,
            line_end=line_end or line_start,
            source=source,  # type: ignore[arg-type]
            severity=severity,  # type: ignore[arg-type]
            rule_id=rule_id,
            title=title,
            rationale=rationale,
            snippet=snippet,
        )
    )
    if as_json:
        _emit_json(created)
        return
    console.print(f"[green]Created issue[/green] {created.id}: {created.title}")


@issue.command("dismiss")
@click.argument("issue_id")
@click.option(
    "--status",
    type=click.Choice(["dismissed", "resolved", "rejected", "open"]),
    default="dismissed",
    show_default=True,
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def issue_dismiss(issue_id: str, status: str, as_json: bool) -> None:
    """Dismiss (or update status of) an issue."""
    store = PaperOpsStore()
    updated = store.update_issue(issue_id, status=status)
    if updated is None:
        raise click.ClickException(f"Issue not found: {issue_id}")
    if as_json:
        _emit_json(updated)
        return
    console.print(f"[yellow]Updated issue[/yellow] {updated.id} -> {updated.status}")


# --- PR subcommands ---


@main.group()
def pr() -> None:
    """Manage minimal-diff PR proposals."""


@pr.command("list")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--status", default=None, help="Filter by status (open|applied|rejected|reverted).")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_list(repo_ref: str | None, status: str | None, as_json: bool) -> None:
    """List PR proposals for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    prs = store.list_prs(repo.id, status=status)
    if as_json:
        _emit_json(prs)
        return
    table = Table(title=f"PR Proposals — {repo.name} ({len(prs)})")
    table.add_column("ID", style="cyan")
    table.add_column("Status")
    table.add_column("Persona")
    table.add_column("Location")
    table.add_column("Options")
    table.add_column("Guard")
    for item in prs:
        guard = (
            f"BLOCKED ({item.protected_lines_hit}L, {item.protected_ratio:.0%})"
            if item.guard_blocked
            else "ok"
        )
        table.add_row(
            item.id,
            item.status,
            item.author_persona,
            f"{item.file}:{item.line_start}-{item.line_end}",
            ",".join(o.label for o in item.options),
            guard,
        )
    console.print(table)


def _build_hunks_from_dicts(
    repo: PaperRepo, raw_hunks: list[dict[str, Any]]
) -> list[PREditHunk]:
    """Validate and convert JSON hunk dicts into PREditHunk objects, auto-extracting original_text if omitted."""
    if not raw_hunks:
        raise click.ClickException("edits list must contain at least one hunk.")
    repo_root = Path(repo.path).expanduser().resolve()
    file_lines_cache: dict[str, list[str]] = {}
    hunks: list[PREditHunk] = []
    for idx, item in enumerate(raw_hunks):
        if not isinstance(item, dict) or not item.get("file"):
            raise click.ClickException(f"Hunk #{idx + 1} is missing required 'file' field.")
        raw_rel = str(item["file"]).strip()
        target = (repo_root / raw_rel).resolve()
        try:
            rel_clean = target.relative_to(repo_root).as_posix()
        except ValueError as exc:
            raise click.ClickException(
                f"Hunk #{idx + 1} path escapes repo root: {raw_rel}"
            ) from exc
        if not target.is_file():
            raise click.ClickException(f"Hunk #{idx + 1} target file not found: {rel_clean}")
        l_start = max(1, int(item.get("line_start") or 1))
        orig = item.get("original_text")
        if orig is None or orig == "":
            if rel_clean not in file_lines_cache:
                file_lines_cache[rel_clean] = target.read_text(encoding="utf-8").splitlines()
            lines = file_lines_cache[rel_clean]
            l_end = max(l_start, int(item.get("line_end") or l_start))
            s = min(l_start, max(1, len(lines)))
            e = min(len(lines), max(s, l_end))
            orig = "\n".join(lines[s - 1 : e])
        else:
            orig = str(orig)
            l_end = max(
                l_start,
                int(item.get("line_end") or (l_start + max(0, orig.count("\n")))),
            )
        prop = str(item.get("proposed_text", ""))
        hunks.append(
            PREditHunk(
                file=rel_clean,
                line_start=l_start,
                line_end=l_end,
                original_text=orig,
                proposed_text=prop,
                unified_diff=compute_unified_diff(rel_clean, orig, prop),
            )
        )
    return hunks


@pr.command("create")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--issue-id", default=None, help="Optional linked issue ID.")
@click.option("--file", "rel_file", default=None, help="Relative file path in repo (optional when --edits-file/--edits-json is used).")
@click.option("--line-start", type=int, default=1, show_default=True)
@click.option("--line-end", type=int, default=None)
@click.option("--persona", default="agent", show_default=True, help="Author persona (advisor|pc|de_ai|agent).")
@click.option("--original", default=None, help="Verbatim original text in target file.")
@click.option("--original-file", type=click.Path(exists=True), default=None, help="Read original text from file.")
@click.option("--plan-a", default=None, help="Proposed text for Plan A.")
@click.option("--plan-a-file", type=click.Path(exists=True), default=None, help="Read Plan A text from file.")
@click.option("--plan-a-title", default="Plan A (Minimal Diff)", show_default=True)
@click.option("--plan-a-summary", default="", help="Summary for Plan A.")
@click.option("--plan-b", default=None, help="Optional proposed text for Plan B.")
@click.option("--plan-b-file", type=click.Path(exists=True), default=None, help="Read Plan B text from file.")
@click.option("--plan-b-title", default="Plan B (Alternative)", show_default=True)
@click.option("--plan-b-summary", default="", help="Summary for Plan B.")
@click.option(
    "--edits-file",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    default=None,
    help='JSON file with multi-hunk edits: either [{"file":...,"line_start":...,"original_text":...,"proposed_text":...}] or {"plan_a":[...],"plan_b":[...]}.',
)
@click.option(
    "--edits-json",
    default=None,
    help="Inline JSON string for multi-hunk edits (same schema as --edits-file).",
)
@click.option("--selected", type=click.Choice(["A", "B"]), default="A", show_default=True)
@click.option(
    "--supersedes",
    "supersedes_raw",
    multiple=True,
    help="Old open PR ID(s) to auto-close as superseded (repeatable or comma-separated).",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_create(
    repo_ref: str | None,
    issue_id: str | None,
    rel_file: str | None,
    line_start: int,
    line_end: int | None,
    persona: str,
    original: str | None,
    original_file: str | None,
    plan_a: str | None,
    plan_a_file: str | None,
    plan_a_title: str,
    plan_a_summary: str,
    plan_b: str | None,
    plan_b_file: str | None,
    plan_b_title: str,
    plan_b_summary: str,
    edits_file: Path | None,
    edits_json: str | None,
    selected: str,
    supersedes_raw: tuple[str, ...],
    as_json: bool,
) -> None:
    """Create a minimal-diff PR proposal (single-hunk or multi-file multi-hunk, Plan A and optional Plan B)."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)

    options: list[PROption] = []
    if edits_file is not None or edits_json is not None:
        raw_str = (
            edits_file.read_text(encoding="utf-8")
            if edits_file is not None
            else (edits_json or "")
        )
        try:
            parsed = json.loads(raw_str)
        except ValueError as exc:
            raise click.ClickException(f"Invalid edits JSON: {exc}") from exc

        if isinstance(parsed, list):
            plan_a_raw = parsed
            plan_b_raw = None
        elif isinstance(parsed, dict):
            plan_a_raw = parsed.get("plan_a") or parsed.get("A") or parsed.get("edits")
            plan_b_raw = parsed.get("plan_b") or parsed.get("B")
        else:
            raise click.ClickException("edits JSON must be a list of hunks or an object with plan_a/plan_b.")

        if not isinstance(plan_a_raw, list) or not plan_a_raw:
            raise click.ClickException("edits JSON must provide a non-empty list of hunks for Plan A.")

        hunks_a = _build_hunks_from_dicts(repo, plan_a_raw)
        options.append(
            PROption(
                label="A",
                title=plan_a_title,
                summary=plan_a_summary,
                original_text=hunks_a[0].original_text,
                proposed_text=hunks_a[0].proposed_text,
                unified_diff="\n".join(h.unified_diff for h in hunks_a if h.unified_diff),
                edits=hunks_a,
            )
        )
        if isinstance(plan_b_raw, list) and plan_b_raw:
            hunks_b = _build_hunks_from_dicts(repo, plan_b_raw)
            options.append(
                PROption(
                    label="B",
                    title=plan_b_title,
                    summary=plan_b_summary,
                    original_text=hunks_b[0].original_text,
                    proposed_text=hunks_b[0].proposed_text,
                    unified_diff="\n".join(h.unified_diff for h in hunks_b if h.unified_diff),
                    edits=hunks_b,
                )
            )
        primary_file = rel_file or hunks_a[0].file
        primary_start = hunks_a[0].line_start
        primary_end = hunks_a[0].line_end
    else:
        if not rel_file:
            raise click.ClickException("Provide --file (or --edits-file / --edits-json for multi-hunk PRs).")
        orig_text = _read_text_arg(original, original_file, "original")
        prop_a = _read_text_arg(plan_a, plan_a_file, "plan-a")

        options.append(
            PROption(
                label="A",
                title=plan_a_title,
                summary=plan_a_summary,
                original_text=orig_text,
                proposed_text=prop_a,
                unified_diff=compute_unified_diff(rel_file, orig_text, prop_a),
            )
        )

        if plan_b is not None or plan_b_file is not None:
            prop_b = _read_text_arg(plan_b, plan_b_file, "plan-b")
            options.append(
                PROption(
                    label="B",
                    title=plan_b_title,
                    summary=plan_b_summary,
                    original_text=orig_text,
                    proposed_text=prop_b,
                    unified_diff=compute_unified_diff(rel_file, orig_text, prop_b),
                )
            )
        primary_file = rel_file
        primary_start = line_start
        primary_end = line_end or (line_start + max(0, orig_text.count("\n")))

    chosen = next((o for o in options if o.label == selected), options[0])
    draft_pr = PRProposal(
        repo_id=repo.id,
        issue_id=issue_id,
        file=primary_file,
        line_start=primary_start,
        line_end=max(primary_start, primary_end),
        author_persona=persona,
        options=options,
        selected_option=chosen.label,
    )
    hit, ratio, blocked = evaluate_multi_hunk_protection(
        repo=repo,
        hunks=get_option_hunks(draft_pr, chosen),
    )

    store.touch_working_watcher(repo.id)
    created = store.create_pr(
        draft_pr.model_copy(
            update={
                "protected_lines_hit": hit,
                "protected_ratio": ratio,
                "guard_blocked": blocked,
            }
        )
    )
    superseded = (
        store.supersede_prs(repo.id, created.id, list(supersedes_raw))
        if supersedes_raw
        else []
    )
    refreshed = store.get_pr(created.id) or created
    if as_json:
        _emit_json(refreshed)
        return
    sup_note = f", superseded={len(superseded)}" if superseded else ""
    hunk_count = len(get_option_hunks(refreshed, chosen))
    hunk_note = f", hunks={hunk_count}" if hunk_count > 1 else ""
    console.print(
        f"[green]Created PR[/green] {refreshed.id} ({len(refreshed.options)} option(s){hunk_note}, guard_blocked={refreshed.guard_blocked}{sup_note})"
    )


@pr.command("apply")
@click.argument("pr_id")
@click.option("--option", "option_label", type=click.Choice(["A", "B"]), default=None)
@click.option("--override-text", default=None, help="Optional tweaked replacement text instead of the option's proposed_text.")
@click.option(
    "--override-edits",
    default=None,
    help="Optional JSON array (or @path/to/file.json) of per-hunk replacement texts for multi-hunk PRs.",
)
@click.option("--force", is_flag=True, help="Override Advisor Protected-Lines guard.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_apply(
    pr_id: str,
    option_label: str | None,
    override_text: str | None,
    override_edits: str | None,
    force: bool,
    as_json: bool,
) -> None:
    """Apply a PR proposal atomically with exact reverse-hunk Undo support."""
    store = PaperOpsStore()
    proposal = store.get_pr(pr_id)
    if proposal is None:
        raise click.ClickException(f"PR not found: {pr_id}")
    repo = store.get_repo(proposal.repo_id)
    if repo is None:
        raise click.ClickException(f"Repo not found: {proposal.repo_id}")

    parsed_override_edits: list[str] | None = None
    if override_edits is not None:
        raw_oe = override_edits.strip()
        if raw_oe.startswith("@"):
            raw_oe = Path(raw_oe[1:]).read_text(encoding="utf-8")
        try:
            loaded = json.loads(raw_oe)
        except ValueError as exc:
            raise click.ClickException(f"Invalid --override-edits JSON: {exc}") from exc
        if not isinstance(loaded, list) or not all(isinstance(x, str) for x in loaded):
            raise click.ClickException("--override-edits must be a JSON array of strings.")
        parsed_override_edits = loaded

    try:
        updated = apply_pr(
            store=store,
            repo=repo,
            pr_id=pr_id,
            option_label=option_label,  # type: ignore[arg-type]
            force=force,
            override_text=override_text,
            override_edits=parsed_override_edits,
        )
    except (GuardBlockedError, PatchConflictError, PatchNotFoundError) as exc:
        raise click.ClickException(str(exc)) from exc

    chosen_opt = next(
        (o for o in updated.options if o.label == updated.selected_option),
        updated.options[0] if updated.options else None,
    )
    pr_title = chosen_opt.title if chosen_opt else f"PR {updated.id}"
    hunks = get_option_hunks(updated, chosen_opt) if chosen_opt else []
    touched_files = list(dict.fromkeys(h.file for h in hunks)) or [updated.file]
    if parsed_override_edits is not None and hunks:
        was_overridden = any(
            parsed_override_edits[i] != h.proposed_text
            for i, h in enumerate(hunks)
            if i < len(parsed_override_edits)
        )
        effective_diff: str | None = "\n".join(
            compute_unified_diff(h.file, h.original_text, parsed_override_edits[i])
            for i, h in enumerate(hunks)
            if i < len(parsed_override_edits)
        )
    else:
        was_overridden = (
            override_text is not None
            and chosen_opt is not None
            and override_text != chosen_opt.proposed_text
        )
        effective_diff = (
            compute_unified_diff(updated.file, chosen_opt.original_text, override_text or "")
            if was_overridden and chosen_opt is not None
            else (chosen_opt.unified_diff if chosen_opt else None)
        )
    record_change_receipt(
        store=store,
        repo=repo,
        summary=(
            f"已微调并应用 Plan {updated.selected_option}: {pr_title}"
            if was_overridden
            else f"已应用 Plan {updated.selected_option}: {pr_title}"
        ),
        files_changed=touched_files,
        issue_id=updated.issue_id,
        pr_id=updated.id,
        author="user",
        diff_text=effective_diff,
        resolve_issue=True,
    )

    if as_json:
        _emit_json(updated)
        return
    console.print(
        f"[green]Applied PR[/green] {updated.id} (option {updated.selected_option}) to {', '.join(touched_files)}"
    )


@pr.command("reject")
@click.argument("pr_id")
@click.option("--reason", default="", help="Reason for rejecting this PR.")
@click.option("--distill/--no-distill", default=False, help="Distill rejection reason into a proposed StyleRule.")
@click.option("--save-rule", is_flag=True, help="Persist distilled rule directly into private profile.")
@click.option("--scope", type=click.Choice(["personal", "advisor"]), default="personal", show_default=True)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_reject(
    pr_id: str,
    reason: str,
    distill: bool,
    save_rule: bool,
    scope: str,
    as_json: bool,
) -> None:
    """Reject a PR proposal and optionally distill the feedback into a StyleRule."""
    store = PaperOpsStore()
    proposal = store.get_pr(pr_id)
    if proposal is None:
        raise click.ClickException(f"PR not found: {pr_id}")

    updated = store.update_pr(pr_id, status="rejected", reject_reason=reason)
    if proposal.issue_id:
        store.update_issue(proposal.issue_id, status="open")

    proposed_rule = None
    if distill and reason.strip():
        from ..distiller import distill_from_rejection

        snippet = proposal.options[0].proposed_text if proposal.options else ""
        proposed_rule = distill_from_rejection(reason=reason, snippet=snippet, scope=scope)
        if save_rule:
            upsert_rule(proposed_rule)

    if as_json:
        _emit_json({"pr": updated, "proposed_rule": proposed_rule})
        return
    console.print(f"[yellow]Rejected PR[/yellow] {pr_id}")
    if proposed_rule:
        console.print(
            f"  Distilled rule [{proposed_rule.scope}/{proposed_rule.category}]: {proposed_rule.pattern}"
        )


@pr.command("revert")
@click.argument("pr_id")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_revert(pr_id: str, as_json: bool) -> None:
    """Revert an applied PR via exact reverse-hunk replacement without touching other manual edits."""
    store = PaperOpsStore()
    proposal = store.get_pr(pr_id)
    if proposal is None:
        raise click.ClickException(f"PR not found: {pr_id}")
    repo = store.get_repo(proposal.repo_id)
    if repo is None:
        raise click.ClickException(f"Repo not found: {proposal.repo_id}")

    try:
        updated = revert_pr(store=store, repo=repo, pr_id=pr_id)
    except (PatchConflictError, PatchNotFoundError) as exc:
        raise click.ClickException(str(exc)) from exc

    if as_json:
        _emit_json(updated)
        return
    console.print(f"[cyan]Reverted PR[/cyan] {updated.id} ({updated.file} restored)")


