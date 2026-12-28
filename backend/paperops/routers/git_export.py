"""Visual Git History Timeline, milestones, init, and Clean Submission / arXiv Zip Export routes."""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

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
from ..git_sync import (
    GitSyncError,
    configure_remote,
    get_sync_status,
    pull_from_remote,
    push_to_remote,
)
from ..latexdiff_runner import (
    LatexdiffError,
    generate_latexdiff_pdf,
    get_latexdiff_status,
)
from ..models import (
    ExportZipRequest,
    GitInitRequest,
    GitMilestoneRequest,
    GitRestoreRequest,
)
from .deps import AppContext, resolve_safe_source_path


class GitSyncRemoteRequest(BaseModel):
    remote_url: str = Field(..., min_length=1)
    branch: str = ""
    git_token: str | None = None
    username: str | None = None


class GitSyncPushRequest(BaseModel):
    commit_message: str = ""


class LatexdiffRequest(BaseModel):
    base_commit: str = Field(..., min_length=4, max_length=120)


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
        with ctx.repo_write_lock(repo_id):
            ctx.flush_collab_repo(repo_id)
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
        ctx.flush_collab_repo(repo_id)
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

    # --- Overleaf / GitHub Bidirectional Git Sync ---

    @router.get("/api/repos/{repo_id}/git/sync/status")
    def repo_git_sync_status(
        repo_id: str,
        request: Request,
        fetch: bool = Query(default=False),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)
        remote_cfg = store.get_repo_remote(repo_id)
        return get_sync_status(
            repo_root=Path(repo.path).expanduser().resolve(),
            remote_cfg=remote_cfg,
            server_mode=ctx.server_mode,
            data_dir=ctx.current_data_dir(),
            fetch=fetch,
        )

    @router.put("/api/repos/{repo_id}/git/sync/remote")
    def repo_git_sync_configure_remote(
        repo_id: str, body: GitSyncRemoteRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        repo_root = Path(repo.path).expanduser().resolve()
        try:
            cfg = configure_remote(
                repo_root=repo_root,
                raw_url=body.remote_url,
                branch=body.branch,
                token=body.git_token,
                username=body.username,
                server_mode=ctx.server_mode,
                data_dir=ctx.current_data_dir(),
            )
        except GitSyncError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        saved = store.upsert_repo_remote(
            repo_id=repo_id,
            provider=cfg["provider"],
            remote_url=cfg["remote_url"],
            branch=cfg["branch"],
            username=cfg["username"],
            token_enc=cfg["token_enc"],
        )
        return get_sync_status(
            repo_root=repo_root,
            remote_cfg=saved,
            server_mode=ctx.server_mode,
            data_dir=ctx.current_data_dir(),
            fetch=False,
        )

    @router.delete("/api/repos/{repo_id}/git/sync/remote")
    def repo_git_sync_clear_remote(
        repo_id: str, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "owner")
        store, _ = ctx.require_repo(repo_id)
        deleted = store.delete_repo_remote(repo_id)
        return {"deleted": deleted, "repo_id": repo_id}

    @router.post("/api/repos/{repo_id}/git/sync/pull")
    def repo_git_sync_pull(
        repo_id: str, request: Request
    ) -> dict[str, Any]:
        user = ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        repo_root = Path(repo.path).expanduser().resolve()
        remote_cfg = store.get_repo_remote(repo_id)
        author_name = str(user.get("display_name") or user.get("handle")) if user else None
        author_email = f"{user['handle']}@paperops.local" if user and user.get("handle") else None
        with ctx.repo_write_lock(repo_id):
            try:
                res = pull_from_remote(
                    repo_root=repo_root,
                    remote_cfg=remote_cfg,
                    server_mode=ctx.server_mode,
                    data_dir=ctx.current_data_dir(),
                    author_name=author_name,
                    author_email=author_email,
                    flush_cb=lambda: ctx.flush_collab_repo(repo_id),
                )
            except GitSyncError as exc:
                if remote_cfg:
                    store.update_repo_remote_sync_result(
                        repo_id, status="error", message=str(exc)
                    )
                raise HTTPException(status_code=400, detail=str(exc)) from exc

            if remote_cfg:
                store.update_repo_remote_sync_result(
                    repo_id,
                    status=res["status"],
                    message=res["message"],
                    branch=res.get("branch"),
                )

            changed_files = res.get("changed_files") or []
            if res.get("ok") and changed_files:
                tex_changed = False
                for rel in changed_files:
                    rel_posix = Path(rel).as_posix()
                    target = (repo_root / rel_posix).resolve()
                    if rel_posix.lower().endswith(".tex"):
                        tex_changed = True
                    if target.is_file():
                        try:
                            text = target.read_text(encoding="utf-8")
                            ctx.sync_file_to_collab(repo_id, rel_posix, text)
                        except (OSError, UnicodeDecodeError):
                            ctx.evict_collab_path(repo_id, rel_posix)
                    else:
                        ctx.evict_collab_path(repo_id, rel_posix)
                if tex_changed:
                    store.sync_sections(repo)

        if res.get("ok") and changed_files:
            ctx.broadcast_workspace_event(
                repo_id,
                "workspace_mutated",
                {"reason": "git_pulled", "files": changed_files[:30]},
            )

        return res

    @router.post("/api/repos/{repo_id}/git/sync/push")
    def repo_git_sync_push(
        repo_id: str,
        request: Request,
        body: GitSyncPushRequest | None = None,
    ) -> dict[str, Any]:
        user = ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        repo_root = Path(repo.path).expanduser().resolve()
        remote_cfg = store.get_repo_remote(repo_id)
        req = body or GitSyncPushRequest()
        author_name = str(user.get("display_name") or user.get("handle")) if user else None
        author_email = f"{user['handle']}@paperops.local" if user and user.get("handle") else None
        try:
            res = push_to_remote(
                repo_root=repo_root,
                remote_cfg=remote_cfg,
                server_mode=ctx.server_mode,
                data_dir=ctx.current_data_dir(),
                commit_message=req.commit_message,
                author_name=author_name,
                author_email=author_email,
                flush_cb=lambda: ctx.flush_collab_repo(repo_id),
            )
        except GitSyncError as exc:
            if remote_cfg:
                store.update_repo_remote_sync_result(
                    repo_id, status="error", message=str(exc)
                )
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if remote_cfg:
            store.update_repo_remote_sync_result(
                repo_id,
                status=res["status"],
                message=res["message"],
                branch=res.get("pushed_branch"),
            )
        return res

    # --- One-Click latexdiff Red/Blue Revision PDF ---

    @router.get("/api/repos/{repo_id}/git/latexdiff/status")
    def repo_latexdiff_status(repo_id: str, request: Request) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        ctx.require_repo(repo_id)
        return get_latexdiff_status()

    @router.post("/api/repos/{repo_id}/git/latexdiff")
    def repo_generate_latexdiff(
        repo_id: str, body: LatexdiffRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        ctx.flush_collab_repo(repo_id)
        try:
            return generate_latexdiff_pdf(
                repo=repo,
                base_commit=body.base_commit,
                data_dir=ctx.current_data_dir(),
                sandboxed=ctx.server_mode,
            )
        except LatexdiffError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/repos/{repo_id}/git/latexdiff/{short_hash}.pdf")
    def repo_serve_latexdiff_pdf(
        repo_id: str,
        short_hash: str,
        request: Request,
        download: bool = Query(default=False),
    ) -> FileResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        cleaned = short_hash.strip()
        if not cleaned.isalnum() or len(cleaned) > 16:
            raise HTTPException(status_code=400, detail="Invalid diff hash.")
        pdf_path = (
            ctx.current_data_dir() / "builds" / repo_id / f"latexdiff_{cleaned}.pdf"
        ).resolve()
        expected_dir = (ctx.current_data_dir() / "builds" / repo_id).resolve()
        try:
            pdf_path.relative_to(expected_dir)
        except ValueError as exc:
            raise HTTPException(status_code=403, detail="Invalid path.") from exc
        if not pdf_path.is_file():
            raise HTTPException(
                status_code=404, detail="Diff PDF not found. Generate it first."
            )
        disp = "attachment" if download else "inline"
        dl_name = f"{Path(repo.name).stem or 'paper'}_diff_{cleaned}.pdf"
        return FileResponse(
            str(pdf_path),
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'{disp}; filename="{dl_name}"',
                "Cache-Control": "no-cache",
                "X-Content-Type-Options": "nosniff",
            },
        )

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
