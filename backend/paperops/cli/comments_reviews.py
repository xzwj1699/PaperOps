"""Change receipt, comment thread, inbox, review queue, persona, and distill CLI commands."""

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


# --- Change Receipt subcommands ---


@main.group("change")
def change_group() -> None:
    """Record and inspect verifiable Change Receipts for applied edits."""


@change_group.command("record")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--summary", required=True, help="Concise summary of the applied change.")
@click.option("--issue-id", default=None, help="Optional linked Issue ID.")
@click.option("--pr-id", default=None, help="Optional linked PR ID.")
@click.option(
    "--author",
    type=click.Choice(["agent", "user"]),
    default="agent",
    show_default=True,
)
@click.option(
    "--files",
    "files_raw",
    multiple=True,
    help="Modified repo-relative file(s), comma-separated or repeatable.",
)
@click.option(
    "--before-img",
    "before_imgs",
    multiple=True,
    help="Before preview image path (repeatable).",
)
@click.option(
    "--after-img",
    "after_imgs",
    multiple=True,
    help="After preview image path (repeatable).",
)
@click.option("--diff-text", default=None, help="Optional unified diff text.")
@click.option(
    "--no-resolve",
    is_flag=True,
    help="Do not automatically mark the linked Issue as resolved.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def change_record(
    repo_arg: str | None,
    repo_opt: str | None,
    summary: str,
    issue_id: str | None,
    pr_id: str | None,
    author: str,
    files_raw: tuple[str, ...],
    before_imgs: tuple[str, ...],
    after_imgs: tuple[str, ...],
    diff_text: str | None,
    no_resolve: bool,
    as_json: bool,
) -> None:
    """Record a Change Receipt (files, optional Before/After images, diff, and Undo backup)."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    files_list: list[str] = []
    for entry in files_raw:
        for part in entry.split(","):
            cleaned = part.strip()
            if cleaned:
                files_list.append(cleaned)

    try:
        store.touch_working_watcher(repo.id)
        receipt = record_change_receipt(
            store=store,
            repo=repo,
            summary=summary,
            files_changed=files_list,
            issue_id=issue_id,
            pr_id=pr_id,
            author=author,  # type: ignore[arg-type]
            before_images=list(before_imgs),
            after_images=list(after_imgs),
            diff_text=diff_text,
            resolve_issue=not no_resolve,
        )
    except (PatchConflictError, ValueError) as exc:
        raise click.ClickException(str(exc)) from exc

    if as_json:
        _emit_json(receipt)
        return
    console.print(
        f"[green]Recorded change receipt[/green] {receipt.id}: {receipt.summary} "
        f"(files={len(receipt.files_changed)}, can_revert={receipt.can_revert})"
    )


@change_group.command("list")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--issue-id", default=None, help="Filter by linked Issue ID.")
@click.option(
    "--status",
    type=click.Choice(["applied", "reverted"]),
    default=None,
    help="Filter by receipt status.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def change_list(
    repo_arg: str | None,
    repo_opt: str | None,
    issue_id: str | None,
    status: str | None,
    as_json: bool,
) -> None:
    """List recorded Change Receipts for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    receipts = store.list_change_receipts(
        repo_id=repo.id, issue_id=issue_id, status=status
    )
    if as_json:
        _emit_json(receipts)
        return
    table = Table(title=f"Change Receipts — {repo.name} ({len(receipts)})")
    table.add_column("ID", style="cyan")
    table.add_column("Status")
    table.add_column("Author")
    table.add_column("Issue")
    table.add_column("Files")
    table.add_column("Summary")
    for c in receipts:
        table.add_row(
            c.id,
            c.status,
            c.author,
            c.issue_id or "-",
            ", ".join(c.files_changed) or "-",
            c.summary[:80],
        )
    console.print(table)


# --- Comment & Inbox subcommands ---


@main.group()
def comment() -> None:
    """Manage GitHub-style comments on Issues and PR proposals."""


@comment.command("list")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option(
    "--target-type",
    type=click.Choice(["issue", "pr"]),
    default=None,
    help="Filter by target type (issue|pr).",
)
@click.option("--target-id", default=None, help="Filter by target Issue/PR ID.")
@click.option("--pending", "pending_only", is_flag=True, help="Only show pending comments awaiting reply.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def comment_list(
    repo_arg: str | None,
    repo_opt: str | None,
    target_type: str | None,
    target_id: str | None,
    pending_only: bool,
    as_json: bool,
) -> None:
    """List comments for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    items = store.list_comments(
        repo_id=repo.id,
        target_type=target_type,
        target_id=target_id,
        status="pending" if pending_only else None,
    )
    if as_json:
        _emit_json(items)
        return
    table = Table(title=f"Comments — {repo.name} ({len(items)})")
    table.add_column("ID", style="cyan")
    table.add_column("Target")
    table.add_column("Author")
    table.add_column("Kind")
    table.add_column("Status")
    table.add_column("Body")
    for c in items:
        table.add_row(
            c.id,
            f"{c.target_type}:{c.target_id}",
            c.author,
            c.kind,
            c.status,
            c.body[:80],
        )
    console.print(table)


@comment.command("add")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option(
    "--target-type",
    required=True,
    type=click.Choice(["issue", "pr"]),
    help="Target type (issue|pr).",
)
@click.option("--target-id", required=True, help="Target Issue or PR ID.")
@click.option("--body", required=True, help="Comment body (Chinese recommended for reviews/replies).")
@click.option(
    "--author",
    type=click.Choice(["user", "agent", "advisor"]),
    default="user",
    show_default=True,
)
@click.option(
    "--kind",
    type=click.Choice(["comment", "reply", "request_pr", "request_changes", "decision"]),
    default="comment",
    show_default=True,
)
@click.option("--author-id", default=None, help="Optional participant handle (e.g. claude, gemini, advisor-zhang).")
@click.option("--author-name", default=None, help="Optional display name shown in the comment header.")
@click.option("--mention", "mentions", multiple=True, help="Explicit @mention handle(s) to notify (repeatable).")
@click.option("--linked-pr-id", default=None, help="Optional PR ID created in response to this comment.")
@click.option("--resolve-comment-id", default=None, help="Mark an existing pending comment ID as answered.")
@click.option(
    "--attach",
    "attachments",
    multiple=True,
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    help="Attach local preview image(s) (.png/.jpg/.webp/.gif/.svg) inline in the comment body.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def comment_add(
    repo_arg: str | None,
    repo_opt: str | None,
    target_type: str,
    target_id: str,
    body: str,
    author: str,
    kind: str,
    author_id: str | None,
    author_name: str | None,
    mentions: tuple[str, ...],
    linked_pr_id: str | None,
    resolve_comment_id: str | None,
    attachments: tuple[Path, ...],
    as_json: bool,
) -> None:
    """Add a comment or Agent reply to an Issue or PR."""
    from ..routers.deps import parse_mentions

    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)

    if target_type == "issue":
        target = store.get_issue(target_id)
    else:
        target = store.get_pr(target_id)
    if target is None or target.repo_id != repo.id:
        raise click.ClickException(f"Target {target_type} not found in {repo.name}: {target_id}")

    final_body = body.strip()
    for attach_path in attachments:
        try:
            url = save_attachment(store.data_dir, str(attach_path))
        except ValueError as exc:
            raise click.ClickException(str(exc)) from exc
        final_body += f"\n\n![{attach_path.stem}]({url})"

    merged_mentions = parse_mentions(final_body, list(mentions))
    resolved_author_id = author_id.strip().lstrip("@").lower() if author_id else None
    resolved_author_name = (
        author_name.strip()
        if author_name and author_name.strip()
        else (resolved_author_id if resolved_author_id else None)
    )

    has_agent_mention = any(m != "me" for m in merged_mentions)
    status = (
        "pending"
        if author == "user" and (kind in ("request_pr", "request_changes") or has_agent_mention)
        else ("answered" if kind == "reply" else "open")
    )
    if author == "agent":
        store.touch_working_watcher(repo.id, agent_handle=resolved_author_id)
    created = store.create_comment(
        ReviewComment(
            repo_id=repo.id,
            target_type=target_type,  # type: ignore[arg-type]
            target_id=target_id,
            author=author,  # type: ignore[arg-type]
            author_id=resolved_author_id,
            author_name=resolved_author_name,
            mentions=merged_mentions,
            kind=kind,  # type: ignore[arg-type]
            body=final_body,
            status=status,  # type: ignore[arg-type]
            linked_pr_id=linked_pr_id,
        ),
        resolve_comment_id=resolve_comment_id,
    )
    if as_json:
        _emit_json(created)
        return
    resolved_note = f" (resolved {resolve_comment_id})" if resolve_comment_id else ""
    console.print(
        f"[green]Added comment[/green] {created.id} on {target_type}:{target_id}{resolved_note}"
    )


@main.command("inbox")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def inbox_cmd(repo_arg: str | None, repo_opt: str | None, as_json: bool) -> None:
    """Show all pending user comments enriched with target Issue/PR metadata."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    store.touch_working_watcher(repo.id)
    pending = store.list_comments(repo_id=repo.id, status="pending")
    pending_reviews = store.list_review_requests(repo_id=repo.id, status="pending")
    settings = load_settings()

    policy_guidance = get_edit_policy_guidance(settings.agent_edit_policy)
    enriched: list[dict[str, Any]] = []
    for c in pending:
        intent_meta = get_comment_intent_guidance(c.kind, settings.agent_edit_policy)
        item: dict[str, Any] = {
            "comment": c.model_dump(mode="json"),
            "target": None,
            "review_language": settings.review_language,
            "agent_edit_policy": settings.agent_edit_policy,
            "policy_guidance": policy_guidance,
            "intent": intent_meta["intent"],
            "intent_guidance": intent_meta["intent_guidance"],
        }
        if c.target_type == "issue":
            iss = store.get_issue(c.target_id)
            if iss:
                item["target"] = iss.model_dump(mode="json")
        else:
            proposal = store.get_pr(c.target_id)
            if proposal:
                item["target"] = proposal.model_dump(mode="json")
        enriched.append(item)

    for req in pending_reviews:
        from ..personas import resolve_persona_prompts

        req_dict = req.model_dump(mode="json")
        req_dict["persona_prompts"] = resolve_persona_prompts(
            req.personas, repo_path=repo.path
        )
        enriched.append(
            {
                "kind": "review_request",
                "review_request": req_dict,
                "persona_prompts": req_dict["persona_prompts"],
                "review_language": settings.review_language,
                "agent_edit_policy": settings.agent_edit_policy,
                "policy_guidance": policy_guidance,
            }
        )

    if as_json:
        _emit_json(enriched)
        return

    if not pending and not pending_reviews:
        console.print(
            f"[green]Inbox clean for {repo.name}[/green] — no pending comments or review requests "
            f"(policy={settings.agent_edit_policy})."
        )
        return

    console.print(
        f"[bold]Agent Edit Policy:[/bold] {settings.agent_edit_policy} — {policy_guidance}"
    )

    if pending:
        table = Table(title=f"Pending Comments — {repo.name} ({len(pending)})")
        table.add_column("Comment ID", style="cyan")
        table.add_column("Target")
        table.add_column("Kind")
        table.add_column("Intent")
        table.add_column("File:Line")
        table.add_column("Comment")
        for entry in enriched:
            if "comment" not in entry:
                continue
            c = entry["comment"]
            t = entry["target"] or {}
            loc = f"{t.get('file', '?')}:{t.get('line_start', '?')}" if t else "-"
            table.add_row(
                c["id"],
                f"{c['target_type']}:{c['target_id']}",
                c["kind"],
                entry.get("intent", "discuss_only"),
                loc,
                c["body"][:80],
            )
        console.print(table)

    if pending_reviews:
        rtable = Table(title=f"Pending Review Requests — {repo.name} ({len(pending_reviews)})")
        rtable.add_column("Request ID", style="magenta")
        rtable.add_column("Scope")
        rtable.add_column("Personas")
        rtable.add_column("Focus Note")
        for req in pending_reviews:
            rtable.add_row(
                req.id,
                req.scope,
                ", ".join(req.personas),
                req.focus_note[:80] or "-",
            )
        console.print(rtable)


@main.group("review")
def review_group() -> None:
    """Manage AI Deep Review requests queued from the Web Workbench."""


@review_group.command("list")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--pending", "pending_only", is_flag=True, help="Show only pending review requests.")
@click.option(
    "--status",
    type=click.Choice(["pending", "completed", "cancelled"]),
    default=None,
    help="Filter by status.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def review_list(
    repo_arg: str | None,
    repo_opt: str | None,
    pending_only: bool,
    status: str | None,
    as_json: bool,
) -> None:
    """List AI Deep Review requests for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    eff_status = "pending" if pending_only else status
    items = store.list_review_requests(repo.id, status=eff_status)
    if as_json:
        _emit_json(items)
        return
    table = Table(title=f"Review Requests — {repo.name} ({len(items)})")
    table.add_column("ID", style="magenta")
    table.add_column("Status")
    table.add_column("Scope")
    table.add_column("Personas")
    table.add_column("Issues")
    table.add_column("Focus")
    for req in items:
        table.add_row(
            req.id,
            req.status,
            req.scope,
            ",".join(req.personas),
            str(req.issues_created),
            req.focus_note[:60] or "-",
        )
    console.print(table)


@review_group.command("complete")
@click.argument("req_id")
@click.option(
    "--issues-created",
    type=int,
    default=0,
    show_default=True,
    help="Number of high-signal issues filed during this review.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def review_complete(req_id: str, issues_created: int, as_json: bool) -> None:
    """Mark a pending AI Deep Review request as completed."""
    store = PaperOpsStore()
    updated = store.update_review_request(
        req_id, status="completed", issues_created=issues_created
    )
    if updated is not None:
        store.touch_working_watcher(updated.repo_id)
    if updated is None:
        raise click.ClickException(f"Review request not found: {req_id}")
    if as_json:
        _emit_json(updated)
        return
    console.print(
        f"[green]Completed review request[/green] {updated.id} (issues_created={updated.issues_created})"
    )


# --- Persona subcommands ---


@main.group("persona")
def persona_group() -> None:
    """Manage pluggable Markdown / SKILL.md-compatible reviewer personas."""


@persona_group.command("list")
@click.option("--repo", "repo_ref", default=None, help="Optional repo ID or name to include repo-shared personas.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def persona_list_cmd(repo_ref: str | None, as_json: bool) -> None:
    """List built-in, personal, and repo-shared reviewer personas."""
    from ..personas import list_personas

    repo_path: str | None = None
    if repo_ref:
        store = PaperOpsStore()
        repo = _resolve_repo(store, repo_ref)
        repo_path = repo.path

    items = list_personas(repo_path=repo_path)
    if as_json:
        _emit_json(items)
        return
    table = Table(title=f"Reviewer Personas ({len(items)})")
    table.add_column("ID", style="cyan")
    table.add_column("Scope")
    table.add_column("Enabled")
    table.add_column("Tag")
    table.add_column("Name")
    table.add_column("Origin")
    for p in items:
        table.add_row(
            p.id,
            p.scope,
            "yes" if p.enabled else "no",
            p.source_tag,
            f"{p.name} ({p.name_zh})" if p.name_zh else p.name,
            p.origin,
        )
    console.print(table)


@persona_group.command("import")
@click.argument("file_path", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option(
    "--scope",
    type=click.Choice(["personal", "repo"]),
    default="personal",
    show_default=True,
    help="Target scope (personal ~/.paperops/personas or repo .paperops/personas).",
)
@click.option("--repo", "repo_ref", default=None, help="Repo ID or name (required when --scope repo).")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def persona_import_cmd(
    file_path: Path, scope: str, repo_ref: str | None, as_json: bool
) -> None:
    """Import a SKILL.md, Cursor .mdc, Markdown, or YAML file as a reviewer persona."""
    from ..personas import PersonaError, import_persona

    repo_path: str | None = None
    if scope == "repo":
        store = PaperOpsStore()
        repo = _resolve_repo(store, repo_ref)
        repo_path = repo.path

    content = file_path.read_text(encoding="utf-8", errors="replace")
    try:
        saved = import_persona(
            content=content,
            filename=file_path.name,
            scope=scope,  # type: ignore[arg-type]
            repo_path=repo_path,
        )
    except PersonaError as exc:
        raise click.ClickException(str(exc)) from exc

    if as_json:
        _emit_json(saved)
        return
    console.print(
        f"[green]Imported persona[/green] [bold]{saved.id}[/bold] ({saved.name}) into {saved.scope}"
    )




# --- Distill command ---


@main.command("distill")
@click.option(
    "--conv-id",
    "conv_ids",
    multiple=True,
    help="Conversation UUID(s) under brain dir (repeatable or comma-separated).",
)
@click.option(
    "--brain-dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Path to local AI agent brain directory (defaults to ~/.gemini/antigravity/brain).",
)
@click.option(
    "--skills-dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Optional local skills directory to scan alongside transcripts.",
)
@click.option("--reason", default=None, help="Distill a single PR rejection reason into a rule.")
@click.option("--snippet", default="", help="Optional LaTeX snippet associated with --reason.")
@click.option(
    "--scope",
    type=click.Choice(["personal", "advisor"]),
    default="personal",
    show_default=True,
)
@click.option("--save/--no-save", default=True, show_default=True, help="Save distilled rules into ~/.paperops/profiles/.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def distill_cmd(
    conv_ids: tuple[str, ...],
    brain_dir: Path | None,
    skills_dir: Path | None,
    reason: str | None,
    snippet: str,
    scope: str,
    save: bool,
    as_json: bool,
) -> None:
    """Distill personal/advisor taste rules from local transcripts or a rejection comment."""
    try:
        from ..distiller import distill_from_rejection, distill_from_transcripts
    except ImportError as exc:
        raise click.ClickException(f"Distiller module not installed: {exc}") from exc

    if reason:
        rule = distill_from_rejection(reason=reason, snippet=snippet, scope=scope)
        if save:
            upsert_rule(rule)
        if as_json:
            _emit_json(rule)
            return
        console.print(
            f"[green]Distilled rule[/green] ({rule.scope}/{rule.category}): `{rule.pattern}` — {rule.description}"
        )
        return

    resolved_brain = brain_dir or (Path.home() / ".gemini" / "antigravity" / "brain")
    resolved_skills = skills_dir
    if resolved_skills is None:
        default_skills = Path.home() / ".gemini" / "config" / "skills"
        if default_skills.is_dir():
            resolved_skills = default_skills

    flat_conv_ids: list[str] = []
    for raw in conv_ids:
        for part in raw.split(","):
            cleaned = part.strip()
            if cleaned:
                flat_conv_ids.append(cleaned)

    personal_rules, advisor_rules = distill_from_transcripts(
        brain_dir=resolved_brain,
        conv_ids=flat_conv_ids,
        skills_dir=resolved_skills,
    )
    if save:
        personal_rules = merge_profile_rules("personal", personal_rules)
        advisor_rules = merge_profile_rules("advisor", advisor_rules)

    payload = {
        "personal_count": len(personal_rules),
        "advisor_count": len(advisor_rules),
        "personal_rules": [r.model_dump(mode="json") for r in personal_rules],
        "advisor_rules": [r.model_dump(mode="json") for r in advisor_rules],
    }
    if as_json:
        _emit_json(payload)
        return
    console.print(
        f"[green]Distilled taste profiles:[/green] "
        f"{len(personal_rules)} personal rule(s), {len(advisor_rules)} advisor rule(s)."
    )


