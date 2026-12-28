"""Zero-dependency standard JSON-RPC 2.0 stdio MCP server for PaperOps.

Compatible with Claude Code, Cursor, Codex CLI, OpenCode, Windsurf, and Antigravity.
"""

from __future__ import annotations

import json
from pathlib import Path
import sys
from typing import Any

from . import __version__
from .latex_compiler import (
    estimate_pdf_page,
    extract_section_title_for_line,
    find_existing_pdf,
    tex_to_pdf_boxes,
)
from .models import PREditHunk, PROption, PRProposal, PaperRepo, ReviewComment
from .patcher import (
    compute_unified_diff,
    evaluate_multi_hunk_protection,
    evaluate_pr_protection,
    get_option_hunks,
    record_change_receipt,
)
from .personas import resolve_persona_prompts
from .rules import (
    get_allowed_image_roots,
    get_comment_intent_guidance,
    get_edit_policy_guidance,
    load_all_rules,
    load_settings,
    save_attachment,
)
from .store import PaperOpsStore


PROTOCOL_VERSION = "2024-11-05"


MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "paperops_list_repos",
        "description": "List all LaTeX paper repositories registered in PaperOps along with current review_language.",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "paperops_audit_repo",
        "description": "Run deterministic 0-token LaTeX, BibTeX, double-blind anonymity, and style-rule audits on a repository.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {
                    "type": "string",
                    "description": "Repository ID or name.",
                },
                "run_dblp": {
                    "type": "boolean",
                    "description": "Query DBLP online to check arXiv preprints for formal venue publications.",
                    "default": False,
                },
            },
            "required": ["repo"],
        },
    },
    {
        "name": "paperops_get_inbox",
        "description": "Fetch all pending user review comments awaiting agent replies, enriched with target Issue/PR info, review_language, and surrounding LaTeX context.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {
                    "type": "string",
                    "description": "Optional repository ID or name (omit to fetch across all repos).",
                }
            },
        },
    },
    {
        "name": "paperops_get_context",
        "description": "Read surrounding LaTeX lines for a file/line range along with estimated PDF page and SyncTeX highlight boxes.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Repository ID or name."},
                "file": {"type": "string", "description": "Relative path to .tex or .bib file inside the repository."},
                "line_start": {"type": "integer", "minimum": 1, "default": 1},
                "line_end": {"type": "integer", "minimum": 1},
                "radius": {"type": "integer", "minimum": 0, "maximum": 100, "default": 12},
            },
            "required": ["repo", "file", "line_start"],
        },
    },
    {
        "name": "paperops_list_issues",
        "description": "List review issues for a repository filtered by status, source, or severity.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Repository ID or name."},
                "status": {"type": "string", "default": "open"},
                "source": {"type": "string"},
                "severity": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 200, "default": 30},
            },
            "required": ["repo"],
        },
    },
    {
        "name": "paperops_reply_comment",
        "description": "Post an agent reply into a GitHub-style Issue or PR comment thread, optionally resolving a pending user comment and linking a newly created PR.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Repository ID or name."},
                "target_type": {"type": "string", "enum": ["issue", "pr"]},
                "target_id": {"type": "string"},
                "body": {"type": "string", "description": "Markdown reply body (respect review_language)."},
                "resolve_comment_id": {"type": "string"},
                "linked_pr_id": {"type": "string"},
                "attachments": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional local image paths (.png/.jpg/.webp/.gif/.svg) to copy into attachments and embed inline.",
                },
            },
            "required": ["repo", "target_type", "target_id", "body"],
        },
    },
    {
        "name": "paperops_create_pr",
        "description": "Create a minimal-diff PR proposal (single-hunk or multi-file multi-hunk, Plan A and optional Plan B) in SQLite without editing any .tex file on disk. Automatically checks Advisor git-blame protection locks across all hunks.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Repository ID or name."},
                "issue_id": {"type": "string"},
                "file": {"type": "string", "description": "Relative path to target file (optional when edits[] is provided)."},
                "line_start": {"type": "integer", "minimum": 1},
                "line_end": {"type": "integer", "minimum": 1},
                "original_text": {
                    "type": "string",
                    "description": "Optional exact verbatim substring from target file (auto-extracted from line_start..line_end if omitted).",
                },
                "plan_a_title": {"type": "string"},
                "plan_a_summary": {"type": "string", "default": ""},
                "plan_a_text": {"type": "string"},
                "edits": {
                    "type": "array",
                    "description": "Multi-file / multi-hunk edits for Plan A (atomic single PR across multiple files/locations).",
                    "items": {
                        "type": "object",
                        "properties": {
                            "file": {"type": "string"},
                            "line_start": {"type": "integer", "minimum": 1},
                            "line_end": {"type": "integer", "minimum": 1},
                            "original_text": {"type": "string"},
                            "proposed_text": {"type": "string"},
                        },
                        "required": ["file", "line_start", "proposed_text"],
                    },
                },
                "plan_b_title": {"type": "string"},
                "plan_b_summary": {"type": "string", "default": ""},
                "plan_b_text": {"type": "string"},
                "plan_b_edits": {
                    "type": "array",
                    "description": "Optional multi-file / multi-hunk edits for Plan B.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "file": {"type": "string"},
                            "line_start": {"type": "integer", "minimum": 1},
                            "line_end": {"type": "integer", "minimum": 1},
                            "original_text": {"type": "string"},
                            "proposed_text": {"type": "string"},
                        },
                        "required": ["file", "line_start", "proposed_text"],
                    },
                },
                "persona": {"type": "string", "default": "agent"},
                "supersedes": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional old open PR ID(s) in the same repo to auto-close as superseded by this replacement PR.",
                },
            },
            "required": ["repo", "plan_a_title"],
        },
    },
    {
        "name": "paperops_check_blame_lock",
        "description": "Check whether a line range in a LaTeX file is protected by Advisor git-blame rules before drafting a PR.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Repository ID or name."},
                "file": {"type": "string", "description": "Relative path to target file."},
                "line_start": {"type": "integer", "minimum": 1},
                "line_end": {"type": "integer", "minimum": 1},
                "proposed_text": {"type": "string"},
            },
            "required": ["repo", "file", "line_start"],
        },
    },
    {
        "name": "paperops_record_change",
        "description": "Record a verifiable Change Receipt after executing a user-approved edit (e.g. figure/plot script or manuscript change), attaching optional Before/After images and git diff for 1-click Undo.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Repository ID or name."},
                "summary": {"type": "string", "description": "Concise summary of the applied change."},
                "files_changed": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Repo-relative paths of files modified.",
                },
                "issue_id": {"type": "string"},
                "before_images": {"type": "array", "items": {"type": "string"}},
                "after_images": {"type": "array", "items": {"type": "string"}},
                "diff_text": {"type": "string"},
                "resolve_issue": {"type": "boolean", "default": True},
            },
            "required": ["repo", "summary", "files_changed"],
        },
    },
    {
        "name": "paperops_complete_review_request",
        "description": "Mark a pending AI Deep Review request (rev_...) as completed after filing issues.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Repository ID or name."},
                "request_id": {"type": "string", "description": "Review request ID (rev_...)."},
                "issues_created": {"type": "integer", "minimum": 0, "default": 0},
            },
            "required": ["repo", "request_id"],
        },
    },
]


def _resolve_repo_or_raise(store: PaperOpsStore, repo_ref: str) -> PaperRepo:
    repo = store.get_repo_by_name_or_id(repo_ref)
    if repo is None:
        raise ValueError(f"Repository not found: {repo_ref}")
    return repo


def _read_safe_file_lines(repo: PaperRepo, rel_file: str) -> tuple[str, list[str]]:
    repo_root = Path(repo.path).expanduser().resolve()
    candidate = (repo_root / rel_file).resolve()
    try:
        rel_clean = candidate.relative_to(repo_root).as_posix()
    except ValueError as exc:
        raise ValueError(f"Path escapes repository root: {rel_file}") from exc
    if not candidate.is_file():
        raise ValueError(f"File not found in repository: {rel_file}")
    lines = candidate.read_text(encoding="utf-8", errors="replace").splitlines()
    return rel_clean, lines


def _build_context_payload(
    store: PaperOpsStore,
    repo: PaperRepo,
    rel_file: str,
    line_start: int,
    line_end: int | None = None,
    radius: int = 12,
) -> dict[str, Any]:
    rel_clean, all_lines = _read_safe_file_lines(repo, rel_file)
    total = len(all_lines)
    r_start = min(max(1, int(line_start)), max(1, total))
    r_end = min(
        max(r_start, int(line_end) if line_end is not None else r_start),
        max(1, total),
    )
    ctx_start = max(1, r_start - max(0, min(100, int(radius))))
    ctx_end = min(total, r_end + max(0, min(100, int(radius))))
    context_lines = [
        {
            "num": idx,
            "text": all_lines[idx - 1],
            "highlight": (r_start <= idx <= r_end),
        }
        for idx in range(ctx_start, ctx_end + 1)
    ]
    section_title = extract_section_title_for_line(all_lines, r_start)
    last_compile = store.get_latest_compile_report(repo.id)
    pdf_path = find_existing_pdf(
        repo, last_compile.pdf_path if last_compile else None
    )
    est_page = estimate_pdf_page(
        repo=repo,
        rel_file=rel_clean,
        line_start=r_start,
        file_lines=all_lines,
        section_title=section_title,
        pdf_path=pdf_path,
        total_pages=last_compile.pages if last_compile else None,
    )
    boxes = (
        tex_to_pdf_boxes(
            repo_path=repo.path,
            rel_file=rel_clean,
            line_start=r_start,
            line_end=r_end,
            pdf_path=pdf_path,
            main_tex=repo.main_tex,
        )
        if pdf_path is not None
        else []
    )
    return {
        "file": rel_clean,
        "line_start": r_start,
        "line_end": r_end,
        "lines": context_lines,
        "estimated_page": est_page,
        "section_title": section_title,
        "pdf_available": pdf_path is not None,
        "highlight_boxes": boxes,
    }


def dispatch_tool_call(
    name: str,
    arguments: dict[str, Any] | None,
    data_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Execute one MCP tool call and return a JSON-serializable dict."""
    args = arguments or {}
    store = PaperOpsStore(data_dir=data_dir)
    settings = load_settings(data_dir)

    if name == "paperops_list_repos":
        repos = store.list_repos()
        return {
            "review_language": settings.review_language,
            "agent_edit_policy": settings.agent_edit_policy,
            "policy_guidance": get_edit_policy_guidance(settings.agent_edit_policy),
            "repos": [r.model_dump(mode="json") for r in repos],
        }

    if name == "paperops_audit_repo":
        from .auditors import run_all_audits

        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        run_dblp = bool(args.get("run_dblp", False))
        rules = load_all_rules(data_dir)
        raw_issues = run_all_audits(repo, rules, check_dblp=run_dblp)
        created, total_open = store.upsert_audit_issues(repo.id, raw_issues)
        store.sync_sections(repo)
        return {
            "repo_id": repo.id,
            "repo_name": repo.name,
            "scanned_findings": len(raw_issues),
            "created": created,
            "total_open": total_open,
            "run_dblp": run_dblp,
        }

    if name == "paperops_get_inbox":
        repo_arg = args.get("repo")
        repos = (
            [_resolve_repo_or_raise(store, str(repo_arg))]
            if repo_arg
            else store.list_repos()
        )
        policy_guidance = get_edit_policy_guidance(settings.agent_edit_policy)
        items: list[dict[str, Any]] = []
        pending_review_requests: list[dict[str, Any]] = []
        for repo in repos:
            pending = store.list_comments(repo_id=repo.id, status="pending")
            for c in pending:
                intent_meta = get_comment_intent_guidance(
                    c.kind, settings.agent_edit_policy
                )
                entry: dict[str, Any] = {
                    "repo_id": repo.id,
                    "repo_name": repo.name,
                    "repo_path": repo.path,
                    "review_language": settings.review_language,
                    "agent_edit_policy": settings.agent_edit_policy,
                    "intent": intent_meta["intent"],
                    "intent_guidance": intent_meta["intent_guidance"],
                    "comment": c.model_dump(mode="json"),
                    "target": None,
                    "context": None,
                }
                t_file: str | None = None
                t_start = 1
                t_end = 1
                if c.target_type == "issue":
                    iss = store.get_issue(c.target_id)
                    if iss:
                        entry["target"] = iss.model_dump(mode="json")
                        t_file, t_start, t_end = iss.file, iss.line_start, iss.line_end
                else:
                    pr = store.get_pr(c.target_id)
                    if pr:
                        entry["target"] = pr.model_dump(mode="json")
                        t_file, t_start, t_end = pr.file, pr.line_start, pr.line_end
                if t_file:
                    try:
                        entry["context"] = _build_context_payload(
                            store, repo, t_file, t_start, t_end, radius=8
                        )
                    except ValueError:
                        entry["context"] = None
                items.append(entry)
            for req in store.list_review_requests(repo_id=repo.id, status="pending"):
                r_item = req.model_dump(mode="json")
                r_item["repo_name"] = repo.name
                r_item["repo_path"] = repo.path
                r_item["persona_prompts"] = resolve_persona_prompts(
                    req.personas, data_dir=data_dir, repo_path=repo.path
                )
                pending_review_requests.append(r_item)
        return {
            "review_language": settings.review_language,
            "agent_edit_policy": settings.agent_edit_policy,
            "policy_guidance": policy_guidance,
            "pending_count": len(items),
            "pending_review_count": len(pending_review_requests),
            "items": items,
            "pending_comments": items,
            "pending_review_requests": pending_review_requests,
        }

    if name == "paperops_get_context":
        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        return _build_context_payload(
            store=store,
            repo=repo,
            rel_file=str(args["file"]),
            line_start=int(args.get("line_start", 1)),
            line_end=int(args["line_end"]) if args.get("line_end") is not None else None,
            radius=int(args.get("radius", 12)),
        )

    if name == "paperops_list_issues":
        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        status_arg = args.get("status", "open")
        issues = store.list_issues(
            repo.id,
            source=args.get("source") or None,
            severity=args.get("severity") or None,
            status=None if status_arg == "all" else (status_arg or None),
        )
        limit = max(1, min(200, int(args.get("limit", 30))))
        return {
            "repo_id": repo.id,
            "total": len(issues),
            "issues": [i.model_dump(mode="json") for i in issues[:limit]],
        }

    if name == "paperops_reply_comment":
        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        target_type = str(args["target_type"])
        target_id = str(args["target_id"])
        body = str(args["body"]).strip()
        if target_type not in ("issue", "pr"):
            raise ValueError("target_type must be 'issue' or 'pr'")
        if not body:
            raise ValueError("Reply body must not be empty")
        target = (
            store.get_issue(target_id)
            if target_type == "issue"
            else store.get_pr(target_id)
        )
        if target is None or target.repo_id != repo.id:
            raise ValueError(f"Target {target_type} not found: {target_id}")

        attachment_urls: list[str] = []
        allowed_roots = get_allowed_image_roots(
            data_dir=store.data_dir, repo_paths=[repo.path]
        )
        for src in args.get("attachments") or []:
            src_str = str(src).strip()
            if not src_str:
                continue
            url = save_attachment(
                store.data_dir, src_str, allowed_roots=allowed_roots
            )
            attachment_urls.append(url)
            body += f"\n\n![{Path(src_str).stem}]({url})"

        created = store.create_comment(
            ReviewComment(
                repo_id=repo.id,
                target_type=target_type,  # type: ignore[arg-type]
                target_id=target_id,
                author="agent",
                kind="reply",
                body=body,
                status="answered",
                linked_pr_id=args.get("linked_pr_id"),
            ),
            resolve_comment_id=args.get("resolve_comment_id"),
        )
        return {
            "comment": created.model_dump(mode="json"),
            "resolved_comment_id": args.get("resolve_comment_id"),
            "attachment_urls": attachment_urls,
        }

    if name == "paperops_create_pr":
        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        linked_issue_id = args.get("issue_id")
        if linked_issue_id:
            linked_issue = store.get_issue(str(linked_issue_id))
            if linked_issue is None or linked_issue.repo_id != repo.id:
                raise ValueError(f"Linked issue not found in repo {repo.id}: {linked_issue_id}")

        def _normalize_mcp_hunks(raw_list: list[dict[str, Any]]) -> list[PREditHunk]:
            hunks_out: list[PREditHunk] = []
            for h in raw_list:
                h_rel, h_lines = _read_safe_file_lines(repo, str(h["file"]))
                h_ls = max(1, int(h["line_start"]))
                h_orig = h.get("original_text")
                if not h_orig:
                    raw_le = max(
                        h_ls,
                        int(h["line_end"]) if h.get("line_end") is not None else h_ls,
                    )
                    se = min(len(h_lines), raw_le)
                    ss = min(max(1, h_ls), max(1, len(h_lines)))
                    h_orig = "\n".join(h_lines[ss - 1 : se])
                else:
                    h_orig = str(h_orig)
                inferred_le = h_ls + h_orig.count("\n")
                h_le = max(
                    h_ls,
                    int(h["line_end"]) if h.get("line_end") is not None else h_ls,
                    inferred_le,
                )
                h_prop = str(h["proposed_text"])
                hunks_out.append(
                    PREditHunk(
                        file=h_rel,
                        line_start=h_ls,
                        line_end=h_le,
                        original_text=h_orig,
                        proposed_text=h_prop,
                        unified_diff=compute_unified_diff(h_rel, h_orig, h_prop),
                    )
                )
            return hunks_out

        raw_edits = args.get("edits")
        if isinstance(raw_edits, list) and raw_edits:
            hunks_a = _normalize_mcp_hunks(raw_edits)
            rel_clean = hunks_a[0].file
            l_start = hunks_a[0].line_start
            l_end = hunks_a[0].line_end
            options = [
                PROption(
                    label="A",
                    title=str(args["plan_a_title"]),
                    summary=str(args.get("plan_a_summary", "")),
                    original_text=hunks_a[0].original_text,
                    proposed_text=hunks_a[0].proposed_text,
                    unified_diff="\n".join(h.unified_diff for h in hunks_a if h.unified_diff),
                    edits=hunks_a,
                )
            ]
            raw_edits_b = args.get("plan_b_edits")
            if isinstance(raw_edits_b, list) and raw_edits_b:
                hunks_b = _normalize_mcp_hunks(raw_edits_b)
                options.append(
                    PROption(
                        label="B",
                        title=str(args.get("plan_b_title") or "Plan B"),
                        summary=str(args.get("plan_b_summary", "")),
                        original_text=hunks_b[0].original_text,
                        proposed_text=hunks_b[0].proposed_text,
                        unified_diff="\n".join(h.unified_diff for h in hunks_b if h.unified_diff),
                        edits=hunks_b,
                    )
                )
        else:
            rel_clean, all_lines = _read_safe_file_lines(repo, str(args["file"]))
            l_start = max(1, int(args["line_start"]))
            l_end = max(
                l_start,
                int(args["line_end"]) if args.get("line_end") is not None else l_start,
            )
            original_text = args.get("original_text")
            if not original_text:
                slice_end = min(len(all_lines), l_end)
                slice_start = min(max(1, l_start), max(1, len(all_lines)))
                original_text = "\n".join(all_lines[slice_start - 1 : slice_end])

            plan_a_text = str(args["plan_a_text"])
            options = [
                PROption(
                    label="A",
                    title=str(args["plan_a_title"]),
                    summary=str(args.get("plan_a_summary", "")),
                    original_text=original_text,
                    proposed_text=plan_a_text,
                    unified_diff=compute_unified_diff(rel_clean, original_text, plan_a_text),
                )
            ]
            if args.get("plan_b_text") is not None:
                plan_b_text = str(args["plan_b_text"])
                options.append(
                    PROption(
                        label="B",
                        title=str(args.get("plan_b_title") or "Plan B"),
                        summary=str(args.get("plan_b_summary", "")),
                        original_text=original_text,
                        proposed_text=plan_b_text,
                        unified_diff=compute_unified_diff(rel_clean, original_text, plan_b_text),
                    )
                )

        draft_pr = PRProposal(
            repo_id=repo.id,
            issue_id=args.get("issue_id"),
            file=rel_clean,
            line_start=l_start,
            line_end=l_end,
            author_persona=str(args.get("persona", "agent")),
            options=options,
            selected_option="A",
        )
        hit, ratio, blocked = evaluate_multi_hunk_protection(
            repo=repo,
            hunks=get_option_hunks(draft_pr, options[0]),
        )
        created = store.create_pr(
            draft_pr.model_copy(
                update={
                    "protected_lines_hit": hit,
                    "protected_ratio": ratio,
                    "guard_blocked": blocked,
                }
            )
        )
        raw_supersedes = args.get("supersedes")
        supersede_list: list[str] = []
        if isinstance(raw_supersedes, list):
            supersede_list = [str(x) for x in raw_supersedes]
        elif isinstance(raw_supersedes, str) and raw_supersedes.strip():
            supersede_list = [raw_supersedes]
        superseded = (
            store.supersede_prs(repo.id, created.id, supersede_list)
            if supersede_list
            else []
        )
        refreshed = store.get_pr(created.id) or created
        return {
            "pr": refreshed.model_dump(mode="json"),
            "superseded_pr_ids": superseded,
        }

    if name == "paperops_check_blame_lock":
        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        rel_clean, all_lines = _read_safe_file_lines(repo, str(args["file"]))
        l_start = max(1, int(args["line_start"]))
        l_end = max(
            l_start,
            int(args["line_end"]) if args.get("line_end") is not None else l_start,
        )
        slice_end = min(len(all_lines), l_end)
        slice_start = min(max(1, l_start), max(1, len(all_lines)))
        original_text = "\n".join(all_lines[slice_start - 1 : slice_end])
        proposed_text = args.get("proposed_text")
        # If no proposed_text is supplied, use an empty probe so protected_lines_hit is surfaced clearly
        probe_text = str(proposed_text) if proposed_text is not None else ""
        hit, ratio, blocked = evaluate_pr_protection(
            repo=repo,
            file=rel_clean,
            line_start=l_start,
            line_end=l_end,
            original_text=original_text,
            proposed_text=probe_text,
        )
        return {
            "repo_id": repo.id,
            "file": rel_clean,
            "line_start": l_start,
            "line_end": l_end,
            "advisor_authors": repo.advisor_authors,
            "protected_lines_hit": hit,
            "protected_ratio": ratio,
            "guard_blocked": blocked,
            "is_protected": hit > 0,
        }

    if name == "paperops_record_change":
        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        receipt = record_change_receipt(
            store=store,
            repo=repo,
            summary=str(args["summary"]),
            files_changed=[str(f) for f in (args.get("files_changed") or [])],
            issue_id=args.get("issue_id"),
            author="agent",
            before_images=[str(p) for p in (args.get("before_images") or [])],
            after_images=[str(p) for p in (args.get("after_images") or [])],
            diff_text=args.get("diff_text"),
            resolve_issue=bool(args.get("resolve_issue", True)),
        )
        return {"change": receipt.model_dump(mode="json")}

    if name == "paperops_complete_review_request":
        repo = _resolve_repo_or_raise(store, str(args["repo"]))
        req_id = str(args["request_id"])
        existing = store.get_review_request(req_id)
        if existing is None or existing.repo_id != repo.id:
            raise ValueError(f"Review request not found: {req_id}")
        updated = store.update_review_request(
            req_id,
            status="completed",
            issues_created=int(args.get("issues_created", 0)),
        )
        assert updated is not None
        return {"request": updated.model_dump(mode="json")}

    raise ValueError(f"Unknown MCP tool: {name}")


def handle_jsonrpc_message(
    message: dict[str, Any],
    data_dir: Path | str | None = None,
) -> dict[str, Any] | None:
    """Process a single MCP JSON-RPC 2.0 request/notification and return a response dict (or None for notifications)."""
    method = message.get("method")
    msg_id = message.get("id")
    raw_params = message.get("params")
    params = raw_params if isinstance(raw_params, dict) else {}

    # Notifications (no id) require no response
    if msg_id is None and method in ("notifications/initialized", "notifications/cancelled"):
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "paperops", "version": __version__},
            },
        }

    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}

    if method == "tools/list":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {"tools": MCP_TOOLS},
        }

    if method == "tools/call":
        tool_name = str(params.get("name") or "")
        raw_args = params.get("arguments")
        tool_args = raw_args if isinstance(raw_args, dict) else {}
        try:
            result = dispatch_tool_call(tool_name, tool_args, data_dir=data_dir)
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(result, ensure_ascii=False, indent=2),
                        }
                    ],
                    "isError": False,
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(
                                {"error": str(exc)}, ensure_ascii=False
                            ),
                        }
                    ],
                    "isError": True,
                },
            }

    if msg_id is None:
        return None

    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def run_stdio_server(data_dir: Path | str | None = None) -> None:
    """Run the PaperOps MCP server over newline-delimited JSON-RPC 2.0 stdio."""
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            err = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": f"Parse error: {exc}"},
            }
            sys.stdout.write(json.dumps(err, ensure_ascii=False) + "\n")
            sys.stdout.flush()
            continue

        if not isinstance(msg, dict):
            continue

        resp = handle_jsonrpc_message(msg, data_dir=data_dir)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
