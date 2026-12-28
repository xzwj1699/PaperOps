"""Visual Git History Timeline, milestones, init, and Clean Submission / arXiv Zip Export routes."""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from ..exporter import build_submission_zip, preview_submission_export
from ..git_history import (
    GitConflictError,
    GitHistoryError,
    GitNotFoundError,
    create_git_milestone,
    get_git_commit,
    get_git_diff,
    get_git_history,
    init_git_repo,
    restore_git_file,
)
from ..models import (
    ExportZipRequest,
    GitInitRequest,
    GitMilestoneRequest,
    GitRestoreRequest,
)
from .deps import AppContext, resolve_safe_source_path


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    # --- Visual Git History Timeline & Milestones ---

    @router.get("/api/repos/{repo_id}/git/history")
    def repo_git_history(
        repo_id: str,
        request: Request,
        limit: int = Query(default=40, ge=1, le=200),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        return get_git_history(repo.path, limit=limit)

    @router.get("/api/repos/{repo_id}/git/commit/{commit_hash}")
    def repo_git_commit(
        repo_id: str, commit_hash: str, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        try:
            return get_git_commit(repo.path, commit_hash)
        except GitNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except GitHistoryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/repos/{repo_id}/git/diff")
    def repo_git_diff(
        repo_id: str,
        request: Request,
        commit: str = Query(..., min_length=4),
        path: str = Query(..., min_length=1),
        compare_to: str = Query(default="parent"),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        try:
            return get_git_diff(
                repo_path=repo.path,
                commit_hash=commit,
                rel_path=path,
                compare_to=compare_to,
            )
        except GitNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except GitHistoryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/repos/{repo_id}/git/restore")
    def repo_git_restore(
        repo_id: str, body: GitRestoreRequest, request: Request
    ) -> dict[str, str]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        rel_posix, target = resolve_safe_source_path(repo, body.path)
        ctx.assert_writable_path(request, repo_id, rel_posix)
        try:
            res = restore_git_file(
                repo_path=repo.path,
                commit_hash=body.commit,
                rel_path=rel_posix,
            )
        except GitNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except GitHistoryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        try:
            restored_text = target.read_text(encoding="utf-8")
            ctx.sync_file_to_collab(repo.id, rel_posix, restored_text)
        except (OSError, UnicodeDecodeError):
            ctx.evict_collab_path(repo.id, rel_posix)

        if res["restored"].lower().endswith(".tex"):
            store.sync_sections(repo)
        ctx.broadcast_workspace_event(
            repo.id,
            "workspace_mutated",
            {"reason": "git_restored", "path": res["restored"]},
        )
        return res

    @router.post("/api/repos/{repo_id}/git/milestone")
    def repo_git_milestone(
        repo_id: str, body: GitMilestoneRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        _, repo = ctx.require_repo(repo_id)
        try:
            return create_git_milestone(
                repo_path=repo.path,
                message=body.message,
                tag=body.tag,
            )
        except GitConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except GitHistoryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/repos/{repo_id}/git/init")
    def repo_git_init(
        repo_id: str, request: Request, body: GitInitRequest | None = None
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        _, repo = ctx.require_repo(repo_id)
        req = body or GitInitRequest()
        try:
            return init_git_repo(
                repo.path,
                initial_message=req.initial_message,
                write_gitignore=req.write_gitignore,
            )
        except GitConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except GitHistoryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    # --- Clean Submission / arXiv Export ---

    @router.get("/api/repos/{repo_id}/export/preview")
    def repo_export_preview(
        repo_id: str,
        request: Request,
        strip_comments: bool = Query(default=False),
        include_bbl: bool = Query(default=True),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        return preview_submission_export(
            repo_path=repo.path,
            main_tex=repo.main_tex,
            strip_comments=strip_comments,
            include_bbl=include_bbl,
        )

    @router.post("/api/repos/{repo_id}/export/zip")
    def repo_export_zip(
        repo_id: str, request: Request, body: ExportZipRequest | None = None
    ) -> StreamingResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        req = body or ExportZipRequest()
        try:
            zip_bytes, filename = build_submission_zip(
                repo_path=repo.path,
                repo_name=repo.name,
                main_tex=repo.main_tex,
                strip_comments=req.strip_comments,
                include_bbl=req.include_bbl,
                exclude_paths=req.exclude_paths,
                extra_include_paths=req.extra_include_paths,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        return StreamingResponse(
            io.BytesIO(zip_bytes),
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Content-Length": str(len(zip_bytes)),
            },
        )

    return router
