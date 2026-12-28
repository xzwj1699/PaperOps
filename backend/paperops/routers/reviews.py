"""Issues, PR proposals, change receipts, review requests, comment threads, and live watcher routes."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request

from ..llm_runner import (
    auto_archive_when_idle,
    build_agent_prompt,
    build_batch_inbox_prompt,
    dispatch_antigravity_conversation,
    get_agent_mode,
    is_antigravity_connected,
    is_llm_configured,
)
from ..models import (
    AgentPromptRequest,
    AgentStatusResponse,
    ChangeCreateRequest,
    ChangeReceipt,
    CommentCreateRequest,
    CommentCreateResponse,
    CommentPatchRequest,
    CommentSummaryEntry,
    DismissByRuleRequest,
    DismissByRuleResponse,
    DispatchPendingRequest,
    Issue,
    IssueCreateRequest,
    IssuePatchRequest,
    PREditHunk,
    PROption,
    PRApplyRequest,
    PRBatchApplyRequest,
    PRBatchDismissRequest,
    PRCreateRequest,
    PRProposal,
    PRRejectRequest,
    ParticipantInfo,
    ReviewComment,
    ReviewRequest,
    ReviewRequestCreate,
    ReviewRequestPatch,
    StyleRule,
    WatcherHeartbeatRequest,
)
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
    revert_change_receipt,
    revert_pr,
)
from ..personas import resolve_persona_prompts
from ..rules import load_all_rules, load_settings, patch_rule
from .deps import (
    AppContext,
    distill_rejection_safe,
    parse_mentions,
    resolve_safe_source_path,
)


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    # --- Issues ---

    @router.get("/api/repos/{repo_id}/issues", response_model=list[Issue])
    def list_issues(
        repo_id: str,
        request: Request,
        source: str | None = Query(default=None),
        severity: str | None = Query(default=None),
        status: str | None = Query(default=None),
        kind: str | None = Query(default=None),
    ) -> list[Issue]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        items = store.list_issues(
            repo_id,
            source=source or None,
            severity=severity or None,
            status=status or None,
        )
        if kind in ("thread", "check"):
            return [i for i in items if i.kind == kind]
        return items

    @router.post("/api/repos/{repo_id}/issues")
    def create_issue(
        repo_id: str, body: IssueCreateRequest, request: Request
    ) -> dict[str, Any]:
        user = ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        resolved_file = (body.file_path or body.file or "").strip()
        resolved_start = body.line_start if resolved_file else 0
        resolved_end = (
            max(
                resolved_start,
                body.line_end if body.line_end is not None else resolved_start,
            )
            if resolved_file
            else 0
        )
        resolved_title = body.title.strip()
        if not resolved_title:
            source_text = (body.initial_comment or "").strip() or body.rationale.strip()
            if source_text:
                first_line = next(
                    (ln.strip() for ln in source_text.splitlines() if ln.strip()),
                    "",
                )
                resolved_title = (
                    first_line[:59].rstrip() + "…"
                    if len(first_line) > 60
                    else first_line
                )
            if not resolved_title:
                if resolved_file:
                    loc = (
                        f"{resolved_file}:{resolved_start}-{resolved_end}"
                        if resolved_end != resolved_start
                        else f"{resolved_file}:{resolved_start}"
                    )
                    resolved_title = f"PDF 批注 ({loc})"
                else:
                    raise HTTPException(
                        status_code=400,
                        detail="Please provide a title or discussion body.",
                    )
        issue = Issue(
            repo_id=repo_id,
            file=resolved_file,
            line_start=resolved_start,
            line_end=resolved_end,
            source=body.source,
            severity=body.severity,
            rule_id=body.rule_id,
            title=resolved_title,
            rationale=body.rationale,
            snippet=body.snippet,
            status=body.status,
        )
        created = store.create_issue(issue)

        watcher_connected, _ = ctx.is_watcher_connected(repo_id)
        created_comment: ReviewComment | None = None

        comment_text = (body.initial_comment or "").strip()
        if not comment_text and body.trigger_agent:
            comment_text = body.rationale.strip() or body.title.strip()

        if comment_text or body.trigger_agent:
            kind = body.comment_kind or "comment"
            merged_mentions = parse_mentions(comment_text, body.mentions)
            human_handles = {"me"} | {
                str(m["handle"]).lower() for m in store.list_repo_members(repo_id)
            }
            has_agent_mention = any(m not in human_handles for m in merged_mentions)
            should_trigger = (
                body.trigger_agent
                or has_agent_mention
                or kind in ("request_pr", "request_changes")
            )
            author_id = (
                str(user["handle"]).lower() if user is not None else "me"
            )
            author_name = (
                str(user["display_name"]) if user is not None else "Me"
            )
            created_comment = store.create_comment(
                ReviewComment(
                    repo_id=repo_id,
                    target_type="issue",
                    target_id=created.id,
                    author="user",
                    author_id=author_id,
                    author_name=author_name,
                    mentions=merged_mentions,
                    kind=kind,
                    body=comment_text or created.title,
                    status="pending" if should_trigger else "open",
                )
            )
            if should_trigger:
                ctx.notify_watchers(repo_id, mentions=merged_mentions)
            created = created.model_copy(
                update={
                    "comment_count": 1,
                    "pending_comment_count": 1 if should_trigger else 0,
                }
            )

        issue_dict = created.model_dump(mode="json")
        ctx.broadcast_workspace_event(
            repo_id, "workspace_mutated", {"reason": "issue_created", "issue_id": created.id}
        )
        return {
            **issue_dict,
            "issue": issue_dict,
            "comment": (
                created_comment.model_dump(mode="json") if created_comment else None
            ),
            "watcher_connected": watcher_connected,
        }

    @router.post(
        "/api/repos/{repo_id}/issues/dismiss-by-rule",
        response_model=DismissByRuleResponse,
    )
    def dismiss_issues_by_rule_endpoint(
        repo_id: str, body: DismissByRuleRequest, request: Request
    ) -> DismissByRuleResponse:
        user = ctx.assert_repo_role(request, repo_id, "editor")
        store, _ = ctx.require_repo(repo_id)
        rule_id = body.rule_id.strip()
        if not rule_id:
            raise HTTPException(status_code=400, detail="rule_id must not be empty.")

        dismissed_count = store.dismiss_issues_by_rule(repo_id, rule_id)
        rule_disabled = False
        if body.disable_rule:
            if not ctx.server_mode or (user and user.get("role") == "admin"):
                patched = patch_rule(rule_id, {"enabled": False}, ctx.current_data_dir())
                rule_disabled = patched is not None

        return DismissByRuleResponse(
            dismissed_count=dismissed_count,
            rule_disabled=rule_disabled,
            rule_id=rule_id,
        )

    @router.patch("/api/issues/{issue_id}", response_model=Issue)
    def update_issue(
        issue_id: str, body: IssuePatchRequest, request: Request
    ) -> Issue:
        store = ctx.store()
        existing = store.get_issue(issue_id)
        if existing is None:
            raise HTTPException(status_code=404, detail=f"Issue not found: {issue_id}")
        ctx.assert_repo_role(request, existing.repo_id, "editor")
        updated = store.update_issue(
            issue_id,
            status=body.status,
            severity=body.severity,
            title=body.title,
            rationale=body.rationale,
        )
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Issue not found: {issue_id}")
        ctx.broadcast_workspace_event(
            updated.repo_id, "workspace_mutated", {"reason": "issue_updated", "issue_id": updated.id}
        )
        return updated

    # --- PR Proposals ---

    @router.get("/api/repos/{repo_id}/prs", response_model=list[PRProposal])
    def list_prs(
        repo_id: str,
        request: Request,
        status: str | None = Query(default=None),
    ) -> list[PRProposal]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        return store.list_prs(repo_id, status=status or None)

    @router.post("/api/repos/{repo_id}/prs", response_model=PRProposal)
    def create_pr(
        repo_id: str, body: PRCreateRequest, request: Request
    ) -> PRProposal:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        if not body.options:
            raise HTTPException(
                status_code=400, detail="PR proposal must include at least one option."
            )
        if body.issue_id:
            linked_issue = store.get_issue(body.issue_id)
            if linked_issue is None or linked_issue.repo_id != repo_id:
                raise HTTPException(
                    status_code=404,
                    detail=f"Linked issue not found in repo: {body.issue_id}",
                )

        # Determine primary file (fallback to first hunk's file for multi-hunk PRs)
        primary_raw_file = body.file.strip()
        primary_line_start = body.line_start
        primary_line_end = body.line_end
        if not primary_raw_file:
            first_edits = body.options[0].edits
            if not first_edits:
                raise HTTPException(
                    status_code=400,
                    detail="PR proposal must specify file or option edits.",
                )
            primary_raw_file = first_edits[0].file
            primary_line_start = first_edits[0].line_start
            primary_line_end = max(first_edits[0].line_start, first_edits[0].line_end)

        rel_file, _ = resolve_safe_source_path(repo, primary_raw_file)
        ctx.assert_writable_path(request, repo_id, rel_file)

        # Flush any dirty Yjs buffers before reading source lines for PR diffing
        ctx.flush_collab_repo(repo_id)
        file_lines_cache: dict[str, list[str]] = {}

        def _extract_orig(fpath: str, l_start: int, l_end: int) -> str:
            if fpath not in file_lines_cache:
                _, abs_p = resolve_safe_source_path(repo, fpath)
                file_lines_cache[fpath] = abs_p.read_text(encoding="utf-8").splitlines()
            lines = file_lines_cache[fpath]
            s = min(max(1, l_start), max(1, len(lines)))
            e = min(len(lines), max(s, l_end))
            return "\n".join(lines[s - 1 : e])

        options: list[PROption] = []
        for opt in body.options:
            if opt.edits:
                norm_edits: list[PREditHunk] = []
                for raw_h in opt.edits:
                    h_rel, _ = resolve_safe_source_path(repo, raw_h.file)
                    ctx.assert_writable_path(request, repo_id, h_rel)
                    h_ls = max(1, raw_h.line_start)
                    h_orig = raw_h.original_text or _extract_orig(
                        h_rel, h_ls, max(h_ls, raw_h.line_end)
                    )
                    inferred_end = h_ls + h_orig.count("\n")
                    h_le = max(h_ls, raw_h.line_end, inferred_end)
                    h_diff = raw_h.unified_diff or compute_unified_diff(
                        h_rel, h_orig, raw_h.proposed_text
                    )
                    norm_edits.append(
                        PREditHunk(
                            file=h_rel,
                            line_start=h_ls,
                            line_end=h_le,
                            original_text=h_orig,
                            proposed_text=raw_h.proposed_text,
                            unified_diff=h_diff,
                        )
                    )
                combined_diff = opt.unified_diff or "\n".join(
                    e.unified_diff for e in norm_edits if e.unified_diff
                )
                first_h = norm_edits[0]
                options.append(
                    PROption(
                        label=opt.label,
                        title=opt.title,
                        summary=opt.summary,
                        original_text=opt.original_text or first_h.original_text,
                        proposed_text=opt.proposed_text or first_h.proposed_text,
                        unified_diff=combined_diff,
                        edits=norm_edits,
                    )
                )
            else:
                diff = opt.unified_diff or compute_unified_diff(
                    rel_file, opt.original_text, opt.proposed_text
                )
                options.append(
                    PROption(
                        label=opt.label,
                        title=opt.title,
                        summary=opt.summary,
                        original_text=opt.original_text,
                        proposed_text=opt.proposed_text,
                        unified_diff=diff,
                    )
                )

        selected = next(
            (o for o in options if o.label == body.selected_option), options[0]
        )
        draft_pr = PRProposal(
            repo_id=repo_id,
            issue_id=body.issue_id,
            file=rel_file,
            line_start=primary_line_start,
            line_end=max(primary_line_start, primary_line_end),
            author_persona=body.author_persona,
            options=options,
            selected_option=selected.label,
        )
        selected_hunks = get_option_hunks(draft_pr, selected)
        hit, ratio, blocked = evaluate_multi_hunk_protection(
            repo=repo,
            hunks=selected_hunks,
        )
        pr = draft_pr.model_copy(
            update={
                "protected_lines_hit": hit,
                "protected_ratio": ratio,
                "guard_blocked": blocked,
            }
        )
        created = store.create_pr(pr)
        if body.supersedes:
            store.supersede_prs(repo_id, created.id, body.supersedes)
        ctx.broadcast_workspace_event(
            repo_id, "workspace_mutated", {"reason": "pr_created", "pr_id": created.id}
        )
        return store.get_pr(created.id) or created

    @router.post("/api/repos/{repo_id}/prs/batch-apply")
    def batch_apply_prs_endpoint(
        repo_id: str, body: PRBatchApplyRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        pr_ids: list[str] = []
        seen: set[str] = set()
        for raw_id in body.pr_ids:
            pid = raw_id.strip()
            if pid and pid not in seen:
                seen.add(pid)
                pr_ids.append(pid)
        if not pr_ids:
            raise HTTPException(status_code=400, detail="pr_ids must not be empty.")

        option_label: Literal["A", "B"] = (
            "B" if body.option in ("plan_b", "B") else "A"
        )

        with ctx.repo_write_lock(repo_id):
            ctx.flush_collab_repo(repo_id)

            selected_prs: list[PRProposal] = []
            pr_hunks_map: dict[str, list[PREditHunk]] = {}
            spans_by_file: dict[str, list[tuple[int, int, str]]] = {}

            for pid in pr_ids:
                pr = store.get_pr(pid)
                if pr is None or pr.repo_id != repo_id:
                    raise HTTPException(
                        status_code=404,
                        detail=f"PR not found in repo {repo_id}: {pid}",
                    )
                if pr.status != "open":
                    raise HTTPException(
                        status_code=400,
                        detail=f"PR {pid} is not open (status={pr.status}).",
                    )
                chosen_opt = next(
                    (o for o in pr.options if o.label == option_label),
                    pr.options[0] if pr.options else None,
                )
                hunks = get_option_hunks(pr, chosen_opt) if chosen_opt else []
                for h in hunks:
                    h_rel, _ = resolve_safe_source_path(repo, h.file)
                    ctx.assert_writable_path(request, repo_id, h_rel)
                    spans_by_file.setdefault(h_rel, []).append(
                        (h.line_start, max(h.line_start, h.line_end), pr.id)
                    )
                pr_hunks_map[pr.id] = hunks
                selected_prs.append(pr)

            conflicts: list[str] = []
            for fname, spans in spans_by_file.items():
                asc = sorted(spans, key=lambda x: (x[0], x[1], x[2]))
                for i in range(len(asc)):
                    a_start, a_end, a_id = asc[i]
                    for j in range(i + 1, len(asc)):
                        b_start, b_end, b_id = asc[j]
                        if a_id == b_id:
                            continue
                        if a_start <= b_end and b_start <= a_end:
                            conflicts.append(
                                f"{fname}: {a_id} (L{a_start}-L{a_end}) <-> {b_id} (L{b_start}-L{b_end})"
                            )
            if conflicts:
                raise HTTPException(
                    status_code=409,
                    detail="Selected PRs have overlapping line ranges: "
                    + "; ".join(conflicts),
                )

            applied: list[str] = []
            skipped: list[dict[str, str]] = []
            errors: list[dict[str, str]] = []

            # Apply bottom-up by maximum line number across each PR's hunks to keep earlier offsets stable
            ordered_prs = sorted(
                selected_prs,
                key=lambda p: (
                    max((h.line_start for h in pr_hunks_map.get(p.id, [])), default=p.line_start),
                    p.id,
                ),
                reverse=True,
            )
            for pr in ordered_prs:
                try:
                    updated = apply_pr(
                        store=store,
                        repo=repo,
                        pr_id=pr.id,
                        option_label=option_label,
                        force=body.force,
                    )
                except GuardBlockedError as exc:
                    skipped.append({"pr_id": pr.id, "reason": str(exc)})
                    continue
                except (PatchConflictError, PatchNotFoundError) as exc:
                    errors.append({"pr_id": pr.id, "detail": str(exc)})
                    continue

                chosen_opt = next(
                    (o for o in updated.options if o.label == updated.selected_option),
                    updated.options[0] if updated.options else None,
                )
                pr_title = chosen_opt.title if chosen_opt else f"PR {updated.id}"
                touched_files = list(
                    dict.fromkeys(
                        h.file
                        for h in (
                            get_option_hunks(updated, chosen_opt)
                            if chosen_opt
                            else []
                        )
                    )
                ) or [updated.file]
                record_change_receipt(
                    store=store,
                    repo=repo,
                    summary=f"已应用 Plan {updated.selected_option}: {pr_title}",
                    files_changed=touched_files,
                    issue_id=updated.issue_id,
                    pr_id=updated.id,
                    author="user",
                    diff_text=chosen_opt.unified_diff if chosen_opt else None,
                    resolve_issue=True,
                    restrict_to_repo=ctx.server_mode,
                )
                for fpath in touched_files:
                    try:
                        updated_text = (Path(repo.path) / fpath).read_text(encoding="utf-8")
                        ctx.sync_file_to_collab(repo.id, fpath, updated_text)
                    except OSError:
                        pass
                applied.append(updated.id)

        if applied:
            ctx.broadcast_workspace_event(
                repo.id,
                "workspace_mutated",
                {"reason": "prs_batch_applied", "pr_ids": applied},
            )
        return {"applied": applied, "skipped": skipped, "errors": errors}

    @router.post("/api/repos/{repo_id}/prs/batch-dismiss")
    def batch_dismiss_prs_endpoint(
        repo_id: str, body: PRBatchDismissRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, _ = ctx.require_repo(repo_id)
        dismissed = store.batch_dismiss_prs(
            repo_id=repo_id,
            pr_ids=body.pr_ids,
            reason=body.reason,
        )
        if dismissed:
            ctx.broadcast_workspace_event(
                repo_id,
                "workspace_mutated",
                {"reason": "prs_batch_dismissed", "pr_ids": dismissed},
            )
        return {"dismissed": dismissed}

    def _do_apply_pr(
        pr_id: str,
        body: PRApplyRequest,
        request: Request | None = None,
        expected_repo_id: str | None = None,
    ) -> dict[str, Any]:
        store = ctx.store()
        pr = store.get_pr(pr_id)
        if pr is None or (expected_repo_id and pr.repo_id != expected_repo_id):
            raise HTTPException(status_code=404, detail=f"PR not found: {pr_id}")
        repo = store.get_repo(pr.repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {pr.repo_id}")

        pre_opt = next(
            (o for o in pr.options if o.label == body.option),
            pr.options[0] if pr.options else None,
        )
        for h in (get_option_hunks(pr, pre_opt) if pre_opt else []):
            h_rel, _ = resolve_safe_source_path(repo, h.file)
            ctx.assert_writable_path(request, repo.id, h_rel)

        with ctx.repo_write_lock(repo.id):
            ctx.flush_collab_repo(repo.id)
            try:
                updated = apply_pr(
                    store=store,
                    repo=repo,
                    pr_id=pr_id,
                    option_label=body.option,
                    force=body.force,
                    override_text=body.override_text,
                    override_edits=body.override_edits,
                )
            except (GuardBlockedError, PatchConflictError) as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            except PatchNotFoundError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc

            chosen_opt = next(
                (o for o in updated.options if o.label == updated.selected_option),
                updated.options[0] if updated.options else None,
            )
            pr_title = chosen_opt.title if chosen_opt else f"PR {updated.id}"
            hunks = get_option_hunks(updated, chosen_opt) if chosen_opt else []
            touched_files = list(dict.fromkeys(h.file for h in hunks)) or [updated.file]

            if body.override_edits is not None and hunks:
                was_overridden = any(
                    body.override_edits[i] != h.proposed_text
                    for i, h in enumerate(hunks)
                    if i < len(body.override_edits)
                )
                effective_diff: str | None = "\n".join(
                    compute_unified_diff(h.file, h.original_text, body.override_edits[i])
                    for i, h in enumerate(hunks)
                    if i < len(body.override_edits)
                )
                summary = (
                    f"已微调并应用 Plan {updated.selected_option}: {pr_title}"
                    if was_overridden
                    else f"已应用 Plan {updated.selected_option}: {pr_title}"
                )
            elif (
                body.override_text is not None
                and chosen_opt is not None
                and body.override_text != chosen_opt.proposed_text
            ):
                effective_diff = compute_unified_diff(
                    updated.file, chosen_opt.original_text, body.override_text or ""
                )
                summary = f"已微调并应用 Plan {updated.selected_option}: {pr_title}"
            else:
                effective_diff = chosen_opt.unified_diff if chosen_opt else None
                summary = f"已应用 Plan {updated.selected_option}: {pr_title}"

            receipt = record_change_receipt(
                store=store,
                repo=repo,
                summary=summary,
                files_changed=touched_files,
                issue_id=updated.issue_id,
                pr_id=updated.id,
                author="user",
                diff_text=effective_diff,
                resolve_issue=True,
                restrict_to_repo=ctx.server_mode,
            )
            for fpath in touched_files:
                try:
                    updated_text = (Path(repo.path) / fpath).read_text(encoding="utf-8")
                    ctx.sync_file_to_collab(repo.id, fpath, updated_text)
                except OSError:
                    pass
        ctx.broadcast_workspace_event(
            repo.id, "workspace_mutated", {"reason": "pr_applied", "pr_id": updated.id}
        )
        return {"pr": updated, "change": receipt}

    @router.post("/api/prs/{pr_id}/apply")
    def apply_pr_endpoint(
        pr_id: str, body: PRApplyRequest, request: Request
    ) -> dict[str, Any]:
        store = ctx.store()
        existing = store.get_pr(pr_id)
        if existing is not None:
            ctx.assert_repo_role(request, existing.repo_id, "editor")
        return _do_apply_pr(pr_id, body, request=request)

    @router.post("/api/repos/{repo_id}/prs/{pr_id}/apply")
    def apply_repo_pr_endpoint(
        repo_id: str, pr_id: str, body: PRApplyRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        return _do_apply_pr(pr_id, body, request=request, expected_repo_id=repo_id)

    @router.post("/api/prs/{pr_id}/reject")
    def reject_pr_endpoint(
        pr_id: str, body: PRRejectRequest, request: Request
    ) -> dict[str, Any]:
        store = ctx.store()
        pr = store.get_pr(pr_id)
        if pr is None:
            raise HTTPException(status_code=404, detail=f"PR not found: {pr_id}")
        ctx.assert_repo_role(request, pr.repo_id, "editor")

        updated = store.update_pr(
            pr_id,
            status="rejected",
            reject_reason=body.reason,
        )
        if pr.issue_id:
            store.update_issue(pr.issue_id, status="open")

        proposed_rule: StyleRule | None = None
        if body.distill_rule and body.reason.strip():
            snippet = pr.options[0].proposed_text if pr.options else ""
            proposed_rule = distill_rejection_safe(
                reason=body.reason,
                snippet=snippet,
                scope=body.scope,
            )

        ctx.broadcast_workspace_event(
            pr.repo_id, "workspace_mutated", {"reason": "pr_rejected", "pr_id": pr.id}
        )
        return {"pr": updated, "proposed_rule": proposed_rule}

    def _do_revert_pr(
        pr_id: str, expected_repo_id: str | None = None
    ) -> dict[str, Any]:
        store = ctx.store()
        pr = store.get_pr(pr_id)
        if pr is None or (expected_repo_id and pr.repo_id != expected_repo_id):
            raise HTTPException(status_code=404, detail=f"PR not found: {pr_id}")
        repo = store.get_repo(pr.repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {pr.repo_id}")

        with ctx.repo_write_lock(repo.id):
            ctx.flush_collab_repo(repo.id)
            try:
                updated = revert_pr(store=store, repo=repo, pr_id=pr_id)
            except PatchConflictError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            except PatchNotFoundError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc

            chosen_opt = next(
                (o for o in updated.options if o.label == updated.selected_option),
                updated.options[0] if updated.options else None,
            )
            touched_files = list(
                dict.fromkeys(
                    h.file
                    for h in (
                        get_option_hunks(updated, chosen_opt) if chosen_opt else []
                    )
                )
            ) or [updated.file]
            for fpath in touched_files:
                try:
                    reverted_text = (Path(repo.path) / fpath).read_text(encoding="utf-8")
                    ctx.sync_file_to_collab(repo.id, fpath, reverted_text)
                except OSError:
                    pass
        ctx.broadcast_workspace_event(
            repo.id, "workspace_mutated", {"reason": "pr_reverted", "pr_id": updated.id}
        )
        return {"pr": updated}

    @router.post("/api/prs/{pr_id}/revert")
    def revert_pr_endpoint(pr_id: str, request: Request) -> dict[str, Any]:
        existing = ctx.store().get_pr(pr_id)
        if existing is not None:
            ctx.assert_repo_role(request, existing.repo_id, "editor")
        return _do_revert_pr(pr_id)

    @router.post("/api/repos/{repo_id}/prs/{pr_id}/revert")
    def revert_repo_pr_endpoint(
        repo_id: str, pr_id: str, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        return _do_revert_pr(pr_id, expected_repo_id=repo_id)

    # --- Change Receipts ---

    @router.get("/api/repos/{repo_id}/changes", response_model=list[ChangeReceipt])
    def list_changes(
        repo_id: str,
        request: Request,
        issue_id: str | None = Query(default=None),
        status: str | None = Query(default=None),
    ) -> list[ChangeReceipt]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        return store.list_change_receipts(
            repo_id=repo_id,
            issue_id=issue_id or None,
            status=status or None,
        )

    @router.post("/api/repos/{repo_id}/changes", response_model=ChangeReceipt)
    def create_change(
        repo_id: str, body: ChangeCreateRequest, request: Request
    ) -> ChangeReceipt:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        try:
            receipt = record_change_receipt(
                store=store,
                repo=repo,
                summary=body.summary,
                files_changed=body.files_changed,
                issue_id=body.issue_id,
                pr_id=body.pr_id,
                author=body.author,
                before_images=body.before_images,
                after_images=body.after_images,
                diff_text=body.diff_text,
                resolve_issue=body.resolve_issue,
                restrict_to_repo=ctx.server_mode,
            )
            ctx.broadcast_workspace_event(
                repo_id, "workspace_mutated", {"reason": "change_recorded", "change_id": receipt.id}
            )
            return receipt
        except (PatchConflictError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/repos/{repo_id}/changes/{change_id}/revert")
    def revert_change(
        repo_id: str, change_id: str, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        with ctx.repo_write_lock(repo_id):
            ctx.flush_collab_repo(repo_id)
            try:
                reverted = revert_change_receipt(
                    store=store, repo=repo, change_id=change_id
                )
            except PatchNotFoundError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            except PatchConflictError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            for fpath in reverted.files_changed or []:
                try:
                    target = Path(repo.path) / fpath
                    if target.is_file():
                        ctx.sync_file_to_collab(
                            repo.id, fpath, target.read_text(encoding="utf-8")
                        )
                    else:
                        ctx.evict_collab_path(repo.id, fpath)
                except (OSError, UnicodeDecodeError):
                    ctx.evict_collab_path(repo.id, fpath)
        ctx.broadcast_workspace_event(
            repo_id, "workspace_mutated", {"reason": "change_reverted", "change_id": change_id}
        )
        return {"reverted": True, "change": reverted}

    # --- AI Deep Review Requests Queue ---

    @router.post("/api/repos/{repo_id}/review-requests")
    def create_review_request_endpoint(
        repo_id: str, body: ReviewRequestCreate, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        personas = [p.strip() for p in body.personas if p.strip()]
        focus_note = body.focus_note.strip()
        if not personas and not focus_note:
            raise HTTPException(
                status_code=400,
                detail="Select at least one reviewer persona or provide a focus_note.",
            )

        req = store.create_review_request(
            ReviewRequest(
                repo_id=repo_id,
                scope=body.scope.strip() or "full",
                personas=personas,
                focus_note=focus_note,
                status="pending",
            )
        )
        watcher_connected, _ = ctx.is_watcher_connected(repo_id)
        ctx.notify_watchers(repo_id)

        persona_prompts = resolve_persona_prompts(
            req.personas,
            data_dir=ctx.current_data_dir(),
            repo_path=repo.path,
        )
        rules = load_all_rules(ctx.current_data_dir())
        prompt = build_agent_prompt(
            repo=repo,
            mode="review",
            personas=req.personas or ["custom"],
            rules=rules,
            section_file=None if req.scope == "full" else req.scope,
        )
        if persona_prompts:
            prompt += "\n## 启用的审稿角色指令 (Persona Instructions)\n"
            for spec in persona_prompts:
                prompt += (
                    f"\n### {spec['name']} (`{spec['id']}`, `--source {spec['source_tag']}`)\n"
                    f"{spec['prompt']}\n"
                )
        if req.focus_note:
            prompt += f"\n## 用户补充关注重点\n{req.focus_note}\n"
        prompt += (
            f"\n完成后请执行：`paperops review complete \"{req.id}\" --issues-created <N>`\n"
        )
        return {
            "request": req.model_dump(mode="json"),
            "persona_prompts": persona_prompts,
            "watcher_connected": watcher_connected,
            "fallback_prompt": prompt,
        }

    @router.get(
        "/api/repos/{repo_id}/review-requests",
        response_model=list[ReviewRequest],
    )
    def list_review_requests_endpoint(
        repo_id: str,
        request: Request,
        status: str | None = Query(default=None),
    ) -> list[ReviewRequest]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        return store.list_review_requests(repo_id, status=status or None)

    @router.patch(
        "/api/repos/{repo_id}/review-requests/{req_id}",
        response_model=ReviewRequest,
    )
    def update_review_request_endpoint(
        repo_id: str, req_id: str, body: ReviewRequestPatch, request: Request
    ) -> ReviewRequest:
        ctx.assert_repo_role(request, repo_id, "editor")
        store = ctx.store()
        existing = store.get_review_request(req_id)
        if existing is None or existing.repo_id != repo_id:
            raise HTTPException(
                status_code=404, detail=f"Review request not found: {req_id}"
            )
        updated = store.update_review_request(
            req_id,
            status=body.status,
            issues_created=body.issues_created,
        )
        if updated is None:
            raise HTTPException(
                status_code=404, detail=f"Review request not found: {req_id}"
            )
        return updated

    # --- Agent-Native Status, Live Watcher Long-Poll & Prompt ---

    def _build_agent_status(repo_id: str | None) -> AgentStatusResponse:
        connected, state = ctx.is_watcher_connected(repo_id)
        settings = load_settings(ctx.current_data_dir())
        fingerprint: str | None = None
        if repo_id and repo_id != "*":
            fingerprint = ctx.store().get_repo_workspace_fingerprint(repo_id)
        return AgentStatusResponse(
            watcher_connected=connected,
            watcher_state=state,
            active_agents=ctx.list_active_agents(repo_id),
            antigravity_connected=is_antigravity_connected() if not ctx.server_mode else False,
            llm_configured=is_llm_configured(),
            mode=get_agent_mode(watcher_connected=connected),
            review_language=settings.review_language,
            agent_edit_policy=settings.agent_edit_policy,
            workspace_fingerprint=fingerprint,
        )

    @router.get("/api/agent/status", response_model=AgentStatusResponse)
    def agent_status(
        request: Request,
        repo_id: str | None = Query(default=None),
    ) -> AgentStatusResponse:
        if repo_id and repo_id != "*":
            ctx.assert_repo_role(request, repo_id, "commenter")
        elif ctx.server_mode:
            ctx.assert_admin(request)
        return _build_agent_status(repo_id)

    @router.get(
        "/api/repos/{repo_id}/agent/status", response_model=AgentStatusResponse
    )
    def repo_agent_status(repo_id: str, request: Request) -> AgentStatusResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        ctx.require_repo(repo_id)
        return _build_agent_status(repo_id)

    @router.get(
        "/api/repos/{repo_id}/participants",
        response_model=list[ParticipantInfo],
    )
    def list_participants(repo_id: str, request: Request) -> list[ParticipantInfo]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        humans: list[ParticipantInfo] = []
        if ctx.server_mode:
            online_handles = {
                str(u["handle"]).lower()
                for u in (
                    ctx.collab_hub.get_online_humans(repo_id)
                    if ctx.collab_hub is not None
                    else []
                )
            }
            for m in store.list_repo_members(repo_id):
                handle = str(m["handle"]).lower()
                humans.append(
                    ParticipantInfo(
                        id=str(m["id"]),
                        handle=handle,
                        name=str(m["display_name"]),
                        kind="human",
                        role=str(m.get("repo_role") or "editor"),
                        state="listening" if handle in online_handles else "offline",
                        repo_id=repo_id,
                    )
                )
        else:
            humans.append(
                ParticipantInfo(
                    id="me",
                    handle="me",
                    name="Me",
                    kind="human",
                    role="Author",
                    state="listening",
                    repo_id=repo_id,
                )
            )
        return [*humans, *ctx.list_active_agents(repo_id)]

    @router.get("/api/repos/{repo_id}/watch/wait")
    async def watch_repo_wait(
        repo_id: str,
        request: Request,
        timeout: float = Query(default=25.0, ge=0.05, le=60.0),
        client_id: str | None = Query(default=None),
        agent_name: str = Query(default="agent"),
        display_name: str | None = Query(default=None),
        role: str = Query(default=""),
    ) -> dict[str, Any]:
        del client_id
        ctx.assert_repo_role(request, repo_id, "commenter")
        ctx.require_repo(repo_id)
        return await ctx.wait_for_pending(
            repo_id,
            timeout=timeout,
            agent_name=agent_name,
            display_name=display_name,
            role=role,
        )

    @router.get("/api/watch/wait")
    async def watch_global_wait(
        request: Request,
        repo_id: str = Query(default="*"),
        timeout: float = Query(default=25.0, ge=0.05, le=60.0),
        client_id: str | None = Query(default=None),
        agent_name: str = Query(default="agent"),
        display_name: str | None = Query(default=None),
        role: str = Query(default=""),
    ) -> dict[str, Any]:
        del client_id
        allowed_repo_ids: set[str] | None = None
        if repo_id != "*":
            ctx.assert_repo_role(request, repo_id, "commenter")
            ctx.require_repo(repo_id)
        elif ctx.server_mode:
            user = ctx.get_request_user(request)
            if not user:
                raise HTTPException(status_code=401, detail="Authentication required.")
            if user.get("role") != "admin":
                allowed_repo_ids = {
                    r.id
                    for r in ctx.store().list_repos_for_user(
                        str(user["id"]), is_admin=False
                    )
                }
        return await ctx.wait_for_pending(
            repo_id or "*",
            timeout=timeout,
            agent_name=agent_name,
            display_name=display_name,
            role=role,
            allowed_repo_ids=allowed_repo_ids,
        )

    @router.post("/api/watch/heartbeat")
    def watch_heartbeat(
        body: WatcherHeartbeatRequest, request: Request
    ) -> dict[str, Any]:
        key = (body.repo_id or "*").strip() or "*"
        if key == "*":
            ctx.assert_admin(request)
        else:
            ctx.assert_repo_role(request, key, "commenter")
        return ctx.record_heartbeat(
            key,
            body.state,
            agent_name=body.agent_name,
            display_name=body.display_name,
            role=body.role,
        )

    @router.post("/api/agent/prompt")
    def generate_agent_prompt(
        body: AgentPromptRequest, request: Request
    ) -> dict[str, str]:
        ctx.assert_repo_role(request, body.repo_id, "commenter")
        store, repo = ctx.require_repo(body.repo_id)
        rules = load_all_rules(ctx.current_data_dir())
        selected_issues: list[Issue] = []
        if body.issue_ids:
            for iid in body.issue_ids:
                found = store.get_issue(iid)
                if found and found.repo_id == repo.id:
                    selected_issues.append(found)
        elif body.mode == "pr":
            all_open = store.list_issues(repo.id, status="open")
            if body.section_file:
                all_open = [i for i in all_open if i.file == body.section_file]
            selected_issues = all_open[:5]

        prompt = build_agent_prompt(
            repo=repo,
            mode=body.mode,
            personas=body.personas,
            rules=rules,
            section_file=body.section_file,
            issues=selected_issues,
        )
        return {"prompt": prompt}

    # --- GitHub-Style Comment Threads & Live Auto-Reply ---

    @router.get(
        "/api/repos/{repo_id}/comments",
        response_model=list[ReviewComment],
    )
    def list_comments(
        repo_id: str,
        request: Request,
        target_type: str | None = Query(default=None),
        target_id: str | None = Query(default=None),
        status: str | None = Query(default=None),
    ) -> list[ReviewComment]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        return store.list_comments(
            repo_id=repo_id,
            target_type=target_type or None,
            target_id=target_id or None,
            status=status or None,
            unified=True,
        )

    @router.get(
        "/api/repos/{repo_id}/comments/summary",
        response_model=dict[str, CommentSummaryEntry],
    )
    def comments_summary(
        repo_id: str, request: Request
    ) -> dict[str, CommentSummaryEntry]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        raw = store.comment_counts_by_target(repo_id)
        return {k: CommentSummaryEntry(**v) for k, v in raw.items()}

    @router.post(
        "/api/repos/{repo_id}/comments",
        response_model=CommentCreateResponse,
    )
    def create_comment_endpoint(
        repo_id: str, body: CommentCreateRequest, request: Request
    ) -> CommentCreateResponse:
        user = ctx.assert_repo_role(request, repo_id, "commenter")
        store, _ = ctx.require_repo(repo_id)
        if not body.body.strip():
            raise HTTPException(
                status_code=400, detail="Comment body must not be empty."
            )

        target_obj: Issue | PRProposal | None
        if body.target_type == "issue":
            target_obj = store.get_issue(body.target_id)
        else:
            target_obj = store.get_pr(body.target_id)
        if target_obj is None or target_obj.repo_id != repo_id:
            raise HTTPException(
                status_code=404,
                detail=f"Target {body.target_type} not found: {body.target_id}",
            )

        merged_mentions = parse_mentions(body.body, body.mentions)
        human_handles = {"me"} | {
            str(m["handle"]).lower() for m in store.list_repo_members(repo_id)
        }
        has_agent_mention = any(m not in human_handles for m in merged_mentions)
        should_trigger = body.author == "user" and (
            body.trigger_agent
            or has_agent_mention
            or body.kind in ("request_pr", "request_changes")
        )
        initial_status = (
            "pending"
            if should_trigger
            else ("answered" if body.kind == "reply" else "open")
        )

        resolved_author = body.author
        resolved_author_id = body.author_id
        resolved_author_name = body.author_name
        if ctx.server_mode and user is not None:
            # Allow PAT-authenticated agents to post as 'agent' while binding human session
            # cookies strictly to the signed-in user (prevents human-to-human/advisor spoofing).
            is_pat_auth = bool(
                (request.headers.get("authorization") or "").lower().startswith("bearer ")
            )
            if not is_pat_auth or resolved_author != "agent":
                resolved_author = "user"
                resolved_author_id = str(user["handle"])
                resolved_author_name = str(user["display_name"])
        elif user and resolved_author == "user":
            if not resolved_author_id:
                resolved_author_id = str(user["handle"])
            if not resolved_author_name:
                resolved_author_name = str(user["display_name"])

        comment = ReviewComment(
            repo_id=repo_id,
            target_type=body.target_type,
            target_id=body.target_id,
            author=resolved_author,
            author_id=resolved_author_id,
            author_name=resolved_author_name,
            mentions=merged_mentions,
            kind=body.kind,
            body=body.body.strip(),
            status=initial_status,
            linked_pr_id=body.linked_pr_id,
        )
        saved = store.create_comment(
            comment, resolve_comment_id=body.resolve_comment_id
        )
        ctx.broadcast_workspace_event(
            repo_id,
            "workspace_mutated",
            {"reason": "comment_created", "target_id": body.target_id},
        )

        watcher_connected, _ = ctx.is_watcher_connected(repo_id)
        if not should_trigger:
            return CommentCreateResponse(
                comment=saved,
                dispatched=False,
                mode=get_agent_mode(watcher_connected=watcher_connected),
                watcher_connected=watcher_connected,
                conversation_id=None,
                fallback_prompt=None,
            )

        ctx.notify_watchers(repo_id, mentions=merged_mentions)

        return CommentCreateResponse(
            comment=saved,
            dispatched=watcher_connected,
            mode="watcher" if watcher_connected else "manual",
            watcher_connected=watcher_connected,
            conversation_id=None,
            fallback_prompt=None if watcher_connected else "开启 PaperOps 实时监听",
        )

    @router.patch(
        "/api/repos/{repo_id}/comments/{comment_id}",
        response_model=ReviewComment,
    )
    def update_comment_endpoint(
        repo_id: str,
        comment_id: str,
        body: CommentPatchRequest,
        request: Request,
    ) -> ReviewComment:
        user = ctx.assert_repo_role(request, repo_id, "commenter")
        store = ctx.store()
        existing = store.get_comment(comment_id)
        if existing is None or existing.repo_id != repo_id:
            raise HTTPException(
                status_code=404, detail=f"Comment not found: {comment_id}"
            )
        if ctx.server_mode and user is not None:
            role = ctx.get_effective_repo_role(request, repo_id)
            is_author = (
                existing.author == "user"
                and (existing.author_id or "").lower() == str(user["handle"]).lower()
            )
            if not is_author and role != "owner":
                raise HTTPException(
                    status_code=403,
                    detail="Only the comment author or paper owner can edit this comment.",
                )
        updated = store.update_comment(
            comment_id,
            status=body.status,
            linked_pr_id=body.linked_pr_id,
            conversation_id=body.conversation_id,
            body=body.body,
        )
        if updated is None:
            raise HTTPException(
                status_code=404, detail=f"Comment not found: {comment_id}"
            )
        ctx.broadcast_workspace_event(
            repo_id,
            "workspace_mutated",
            {"reason": "comment_updated", "comment_id": comment_id},
        )
        return updated

    @router.delete("/api/repos/{repo_id}/comments/{comment_id}")
    def delete_comment_endpoint(
        repo_id: str, comment_id: str, request: Request
    ) -> dict[str, Any]:
        user = ctx.assert_repo_role(request, repo_id, "commenter")
        store = ctx.store()
        existing = store.get_comment(comment_id)
        if existing is None or existing.repo_id != repo_id:
            raise HTTPException(
                status_code=404, detail=f"Comment not found: {comment_id}"
            )
        if ctx.server_mode and user is not None:
            role = ctx.get_effective_repo_role(request, repo_id)
            is_author = (
                existing.author == "user"
                and (existing.author_id or "").lower() == str(user["handle"]).lower()
            )
            if not is_author and role != "owner":
                raise HTTPException(
                    status_code=403,
                    detail="Only the comment author or paper owner can delete this comment.",
                )
        store.delete_comment(comment_id)
        ctx.broadcast_workspace_event(
            repo_id,
            "workspace_mutated",
            {"reason": "comment_deleted", "comment_id": comment_id},
        )
        return {"deleted": True, "comment_id": comment_id}

    @router.post("/api/repos/{repo_id}/comments/dispatch-pending")
    async def dispatch_pending_comments(
        repo_id: str,
        request: Request,
        body: DispatchPendingRequest | None = None,
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        watcher_connected, _ = ctx.is_watcher_connected(repo_id)
        pending = store.list_comments(repo_id=repo_id, status="pending")
        if not pending:
            return {
                "dispatched": False,
                "count": 0,
                "mode": get_agent_mode(watcher_connected=watcher_connected),
                "watcher_connected": watcher_connected,
                "conversation_id": None,
                "fallback_prompt": None,
            }

        if watcher_connected:
            ctx.notify_watchers(repo_id)
            return {
                "dispatched": True,
                "count": len(pending),
                "mode": "watcher",
                "watcher_connected": True,
                "conversation_id": None,
                "fallback_prompt": None,
            }

        rules = load_all_rules(ctx.current_data_dir())
        prompt = build_batch_inbox_prompt(repo, pending, rules)
        model = body.model if body else "pro"

        if not ctx.server_mode and is_antigravity_connected():
            conv_id = dispatch_antigravity_conversation(
                title=f"PaperOps: 批量回复 {len(pending)} 条评论 ({repo.name})",
                prompt_text=prompt,
                model=model or "pro",
                tags=["paperops"],
            )
            if conv_id:
                for c in pending:
                    store.update_comment(c.id, conversation_id=conv_id)
                task = asyncio.create_task(auto_archive_when_idle(conv_id))
                ctx.background_tasks.add(task)
                task.add_done_callback(ctx.background_tasks.discard)
                return {
                    "dispatched": True,
                    "count": len(pending),
                    "mode": "antigravity",
                    "watcher_connected": False,
                    "auto_archive": True,
                    "conversation_id": conv_id,
                    "fallback_prompt": prompt,
                }

        return {
            "dispatched": False,
            "count": len(pending),
            "mode": "manual",
            "watcher_connected": False,
            "conversation_id": None,
            "fallback_prompt": prompt,
        }

    return router
