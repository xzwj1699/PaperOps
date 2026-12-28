"""ExperimentOps (numbers & data lineage), live LaTeX prose check, and zero-login read-only share links."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import secrets
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ..auditors.prose_audit import audit_tex_content_prose, run_prose_audit
from ..experiment_ops import (
    backup_data_snapshot,
    build_binding_sync_hunks,
    evaluate_data_bindings,
    extract_value_from_data_file,
    format_bound_value,
    list_repo_data_files,
    scan_paper_numbers,
)
from ..models import Issue, PROption, PRProposal, ReviewComment, new_id, utc_now_iso
from ..patcher import evaluate_multi_hunk_protection
from ..tex import find_existing_pdf
from .deps import AppContext, resolve_safe_source_path


class DataBindingCreateRequest(BaseModel):
    label: str = Field(..., min_length=1, max_length=120)
    data_file: str = Field(..., min_length=1, max_length=260)
    selector: str = Field(..., min_length=1, max_length=200)
    format_spec: str = Field(default="{value}", max_length=80)
    target_file: str = Field(default="", max_length=260)
    target_line: int = Field(default=0, ge=0)


class ShareLinkCreateRequest(BaseModel):
    label: str = Field(default="", max_length=80)
    allow_comments: bool = True
    expires_days: int = Field(default=30, ge=0, le=365)


class GuestCommentCreateRequest(BaseModel):
    guest_name: str = Field(..., min_length=1, max_length=60)
    body: str = Field(..., min_length=1, max_length=2000)
    page: int | None = Field(default=None, ge=1, le=500)
    section: str = Field(default="", max_length=120)


def _is_share_expired(expires_at: str | None) -> bool:
    if not expires_at:
        return False
    try:
        dt = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) >= dt
    except ValueError:
        return False


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    # =========================================================================
    # 1. ExperimentOps (Phase 1): Cross-Section Numbers & Raw-Data Lineage
    # =========================================================================

    @router.get("/api/repos/{repo_id}/experiments/overview")
    def experiments_overview(repo_id: str, request: Request) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)
        ctx.flush_collab_repo(repo_id)
        data_files = list_repo_data_files(repo.path)
        scan = scan_paper_numbers(repo.path, main_tex=repo.main_tex)
        bindings = evaluate_data_bindings(store, repo, ctx.current_data_dir())
        stale_count = sum(
            1 for b in bindings if b.get("status") in ("paper_stale", "data_changed")
        )
        return {
            "repo_id": repo_id,
            "data_files": data_files,
            "bindings": bindings,
            "stale_bindings_count": stale_count,
            "number_scan": scan,
        }

    @router.post("/api/repos/{repo_id}/experiments/bindings")
    def create_experiment_binding(
        repo_id: str, body: DataBindingCreateRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        rel_data, abs_data = resolve_safe_source_path(repo, body.data_file)
        if not abs_data.is_file():
            raise HTTPException(
                status_code=404, detail=f"Data file not found: {rel_data}"
            )
        target_file_clean = ""
        if body.target_file.strip():
            target_file_clean, _ = resolve_safe_source_path(repo, body.target_file)

        try:
            raw_val = extract_value_from_data_file(abs_data, body.selector)
            formatted = format_bound_value(raw_val, body.format_spec)
            sha256, snap_rel = backup_data_snapshot(
                ctx.current_data_dir(), repo_id, abs_data
            )
        except (ValueError, KeyError, FileNotFoundError, json.JSONDecodeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        initial_history = [
            {
                "value": formatted,
                "raw_value": str(raw_val),
                "sha256": sha256,
                "snapshot_path": snap_rel,
                "recorded_at": utc_now_iso(),
            }
        ]
        created = store.create_data_binding(
            {
                "id": new_id("bind"),
                "repo_id": repo_id,
                "label": body.label.strip(),
                "data_file": rel_data,
                "selector": body.selector.strip(),
                "format_spec": (body.format_spec or "{value}").strip() or "{value}",
                "target_file": target_file_clean,
                "target_line": int(body.target_line or 0),
                "last_value": formatted,
                "last_raw_value": str(raw_val),
                "last_file_sha256": sha256,
                "snapshot_path": snap_rel,
                "history": initial_history,
            }
        )
        ctx.broadcast_workspace_event(
            repo_id,
            "workspace_mutated",
            {"reason": "experiment_binding_created", "binding_id": created["id"]},
        )
        return created

    @router.delete("/api/repos/{repo_id}/experiments/bindings/{binding_id}")
    def delete_experiment_binding(
        repo_id: str, binding_id: str, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, _ = ctx.require_repo(repo_id)
        deleted = store.delete_data_binding(binding_id, repo_id)
        if not deleted:
            raise HTTPException(
                status_code=404, detail=f"Data binding not found: {binding_id}"
            )
        return {"deleted": True, "binding_id": binding_id}

    @router.post("/api/repos/{repo_id}/experiments/bindings/{binding_id}/sync-pr")
    def create_binding_sync_pr(
        repo_id: str, binding_id: str, request: Request
    ) -> dict[str, Any]:
        """Generate a 1-click minimal-diff PR updating stale paper occurrences from the updated raw data file."""
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        ctx.flush_collab_repo(repo_id)
        evaluated = evaluate_data_bindings(store, repo, ctx.current_data_dir())
        binding = next((b for b in evaluated if b["id"] == binding_id), None)
        if binding is None:
            raise HTTPException(
                status_code=404, detail=f"Data binding not found: {binding_id}"
            )
        if binding.get("error") or binding.get("current_value") is None:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot sync binding: {binding.get('error') or 'source unreadable'}",
            )
        old_val = str(binding.get("last_value") or "")
        new_val = str(binding.get("current_value") or "")
        if not old_val or old_val == new_val:
            raise HTTPException(
                status_code=409,
                detail="Bound value has not changed since the last verified snapshot.",
            )

        hunks = build_binding_sync_hunks(repo, binding, old_val, new_val)
        if not hunks:
            raise HTTPException(
                status_code=409,
                detail=f"No stale occurrences of '{old_val}' found in the manuscript to update.",
            )

        first = hunks[0]
        issue = store.create_issue(
            Issue(
                repo_id=repo_id,
                file=first.file,
                line_start=first.line_start,
                line_end=first.line_end,
                source="audit",
                severity="major",
                rule_id="experiment_data_drift",
                title=f"Experiment data updated: {binding['label']} ({old_val} -> {new_val})",
                rationale=(
                    f"Raw data `{binding['data_file']}` (`{binding['selector']}`) changed from "
                    f"`{old_val}` to `{new_val}` (snapshot `{str(binding.get('current_file_sha256') or '')[:12]}`). "
                    f"Found {len(hunks)} stale manuscript occurrence(s)."
                ),
                snippet=first.original_text[:200],
            )
        )
        combined_diff = "\n".join(h.unified_diff for h in hunks if h.unified_diff)
        opt = PROption(
            label="A",
            title=f"Sync {binding['label']}: {old_val} -> {new_val}",
            summary=(
                f"Auto-generated from `{binding['data_file']}` (`{binding['selector']}`). "
                f"Updates {len(hunks)} line(s) across the paper."
            ),
            original_text=first.original_text,
            proposed_text=first.proposed_text,
            unified_diff=combined_diff,
            edits=hunks,
        )
        hit, ratio, blocked = evaluate_multi_hunk_protection(repo=repo, hunks=hunks)
        pr = store.create_pr(
            PRProposal(
                repo_id=repo_id,
                issue_id=issue.id,
                file=first.file,
                line_start=first.line_start,
                line_end=first.line_end,
                author_persona="agent",
                options=[opt],
                selected_option="A",
                protected_lines_hit=hit,
                protected_ratio=ratio,
                guard_blocked=blocked,
            )
        )
        # Advance baseline snapshot so we don't keep flagging once user reviews the PR
        store.update_data_binding(
            binding_id,
            last_value=new_val,
            last_raw_value=str(binding.get("current_raw_value") or new_val),
            last_file_sha256=str(binding.get("current_file_sha256") or ""),
        )
        ctx.broadcast_workspace_event(
            repo_id,
            "workspace_mutated",
            {"reason": "experiment_sync_pr_created", "pr_id": pr.id, "issue_id": issue.id},
        )
        return {"issue": issue, "pr": pr, "updated_lines": len(hunks)}

    @router.post("/api/repos/{repo_id}/experiments/bindings/{binding_id}/ack")
    def acknowledge_binding_update(
        repo_id: str, binding_id: str, request: Request
    ) -> dict[str, Any]:
        """Update a binding's baseline snapshot to the current raw data value without creating a PR."""
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        evaluated = evaluate_data_bindings(store, repo, ctx.current_data_dir())
        binding = next((b for b in evaluated if b["id"] == binding_id), None)
        if binding is None:
            raise HTTPException(
                status_code=404, detail=f"Data binding not found: {binding_id}"
            )
        if binding.get("error") or binding.get("current_value") is None:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot acknowledge binding: {binding.get('error') or 'source unreadable'}",
            )
        updated = store.update_data_binding(
            binding_id,
            last_value=str(binding["current_value"]),
            last_raw_value=str(binding.get("current_raw_value") or binding["current_value"]),
            last_file_sha256=str(binding.get("current_file_sha256") or ""),
        )
        return updated or binding

    # =========================================================================
    # 2. Live LaTeX-Aware English Prose & Typo Check
    # =========================================================================

    @router.get("/api/repos/{repo_id}/prose-check")
    def repo_prose_check(
        repo_id: str,
        request: Request,
        path: str | None = Query(default=None),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        ctx.flush_collab_repo(repo_id)

        if path and path.strip():
            rel_posix, target = resolve_safe_source_path(repo, path)
            if not target.is_file():
                raise HTTPException(status_code=404, detail=f"File not found: {rel_posix}")
            content = target.read_text(encoding="utf-8", errors="replace")
            findings = audit_tex_content_prose(rel_posix, content)
            return {
                "repo_id": repo_id,
                "path": rel_posix,
                "count": len(findings),
                "findings": findings,
            }

        findings = run_prose_audit(repo)
        return {
            "repo_id": repo_id,
            "path": None,
            "count": len(findings),
            "findings": findings,
        }

    # =========================================================================
    # 3. Zero-Login Read-Only Share Links (PDF Preview + Optional Guest Notes)
    # =========================================================================

    def _require_valid_share(token: str) -> tuple[Any, dict[str, Any], Any]:
        store = ctx.store()
        link = store.get_share_link_by_token(token.strip())
        if link is None or link.get("revoked"):
            raise HTTPException(status_code=404, detail="Share link not found or revoked.")
        if _is_share_expired(link.get("expires_at")):
            raise HTTPException(status_code=410, detail="Share link has expired.")
        repo = store.get_repo(str(link["repo_id"]))
        if repo is None:
            raise HTTPException(status_code=404, detail="Shared paper no longer exists.")
        return store, link, repo

    @router.get("/api/repos/{repo_id}/share-links")
    def list_repo_share_links(repo_id: str, request: Request) -> list[dict[str, Any]]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, _ = ctx.require_repo(repo_id)
        return store.list_share_links(repo_id)

    @router.post("/api/repos/{repo_id}/share-links")
    def create_repo_share_link(
        repo_id: str, body: ShareLinkCreateRequest, request: Request
    ) -> dict[str, Any]:
        user = ctx.assert_repo_role(request, repo_id, "editor")
        store, _ = ctx.require_repo(repo_id)
        expires_at: str | None = None
        if body.expires_days > 0:
            expires_at = (
                datetime.now(timezone.utc) + timedelta(days=body.expires_days)
            ).strftime("%Y-%m-%dT%H:%M:%SZ")
        created_by = str(user["handle"]) if user else "local"
        token = f"shr_{secrets.token_urlsafe(24)}"
        return store.create_share_link(
            link_id=new_id("shl"),
            repo_id=repo_id,
            token=token,
            label=body.label.strip(),
            allow_comments=body.allow_comments,
            created_by=created_by,
            expires_at=expires_at,
        )

    @router.delete("/api/repos/{repo_id}/share-links/{link_id}")
    def revoke_repo_share_link(
        repo_id: str, link_id: str, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, _ = ctx.require_repo(repo_id)
        ok = store.revoke_share_link(link_id, repo_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Share link not found.")
        return {"revoked": True, "link_id": link_id}

    @router.get("/api/share/{token}")
    def get_public_share_info(token: str) -> dict[str, Any]:
        store, link, repo = _require_valid_share(token)
        store.increment_share_link_views(link["id"])
        last_compile = store.get_latest_compile_report(repo.id)
        pdf_path = find_existing_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        sections = [
            {"file": s.file, "title": s.title, "status": s.status}
            for s in store.list_sections(repo.id)
        ]
        guest_notes: list[dict[str, Any]] = []
        if link["allow_comments"]:
            for iss in store.list_issues(repo.id):
                if iss.source == "external":
                    cmts = store.list_comments(
                        repo_id=repo.id, target_type="issue", target_id=iss.id
                    )
                    first_cmt = cmts[0] if cmts else None
                    guest_notes.append(
                        {
                            "id": iss.id,
                            "title": iss.title,
                            "body": first_cmt.body if first_cmt else iss.rationale,
                            "author_name": (
                                first_cmt.author_name if first_cmt and first_cmt.author_name else "Guest"
                            ),
                            "status": iss.status,
                            "created_at": iss.created_at,
                            "replies": [
                                {
                                    "id": c.id,
                                    "author": c.author,
                                    "author_name": c.author_name or c.author_id or c.author,
                                    "body": c.body,
                                    "created_at": c.created_at,
                                }
                                for c in cmts[1:]
                            ],
                        }
                    )
        return {
            "paper_name": repo.name,
            "venue": repo.venue,
            "label": link["label"],
            "allow_comments": bool(link["allow_comments"]),
            "expires_at": link["expires_at"],
            "view_count": int(link["view_count"]) + 1,
            "pdf_available": pdf_path is not None,
            "pages": last_compile.pages if last_compile else None,
            "compiled_at": last_compile.compiled_at if last_compile else None,
            "sections": sections,
            "guest_notes": guest_notes,
        }

    @router.get("/api/share/{token}/pdf")
    def get_public_share_pdf(token: str) -> FileResponse:
        store, _, repo = _require_valid_share(token)
        last_compile = store.get_latest_compile_report(repo.id)
        resolved_pdf = ctx.resolve_safe_repo_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        return FileResponse(
            str(resolved_pdf),
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'inline; filename="{resolved_pdf.name}"',
                "Cache-Control": "no-cache",
            },
        )

    @router.post("/api/share/{token}/comments")
    def post_public_share_comment(
        token: str, body: GuestCommentCreateRequest
    ) -> dict[str, Any]:
        store, link, repo = _require_valid_share(token)
        if not link["allow_comments"]:
            raise HTTPException(
                status_code=403,
                detail="Guest comments are disabled for this read-only share link.",
            )
        guest_name = body.guest_name.strip()
        text = body.body.strip()
        if not guest_name or not text:
            raise HTTPException(
                status_code=400, detail="Both guest_name and body are required."
            )
        loc_bits: list[str] = []
        if body.page:
            loc_bits.append(f"p.{body.page}")
        if body.section.strip():
            loc_bits.append(body.section.strip())
        loc_prefix = f"[{' · '.join(loc_bits)}] " if loc_bits else ""
        title_preview = text.splitlines()[0][:80]
        issue = store.create_issue(
            Issue(
                repo_id=repo.id,
                file=repo.main_tex,
                line_start=1,
                line_end=1,
                source="external",
                severity="minor",
                rule_id="guest_share_note",
                title=f"{loc_prefix}{guest_name}: {title_preview}",
                rationale=text,
                snippet=loc_prefix.strip(),
            )
        )
        comment = store.create_comment(
            ReviewComment(
                repo_id=repo.id,
                target_type="issue",
                target_id=issue.id,
                author="user",
                author_id="guest",
                author_name=f"{guest_name} (Guest)",
                mentions=[],
                kind="comment",
                body=f"{loc_prefix}{text}",
                status="open",
            )
        )
        ctx.broadcast_workspace_event(
            repo.id,
            "workspace_mutated",
            {"reason": "guest_comment_created", "issue_id": issue.id},
        )
        return {
            "id": issue.id,
            "comment_id": comment.id,
            "title": issue.title,
            "body": comment.body,
            "author_name": comment.author_name,
            "created_at": issue.created_at,
        }

    return router
