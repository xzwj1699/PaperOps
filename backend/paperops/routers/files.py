"""File browsing, read/save/create, asset serving, upload/rename/delete/mkdir, search, and image attachments."""

from __future__ import annotations

import hashlib
from pathlib import Path
import re
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse

from ..asset_manager import (
    AssetConflictError,
    AssetError,
    AssetNotFoundError,
    AssetTooLargeError,
    create_repo_folder,
    delete_repo_file,
    rename_repo_file,
    save_uploaded_files,
)
from ..models import (
    CompileReport,
    FileCreateRequest,
    FileMkdirRequest,
    FileRenameRequest,
    FileSaveRequest,
)
from ..rules import (
    ALLOWED_IMAGE_EXTENSIONS,
    IMAGE_MEDIA_TYPES,
    get_allowed_image_roots,
    is_within_allowed_roots,
)
from ..store import list_repo_source_files
from ..tex import compile_repo, discover_tex_environment
from .deps import (
    ASSET_MEDIA_TYPES,
    MAX_SOURCE_FILE_BYTES,
    AppContext,
    assert_writable_source_ext,
    atomic_write_utf8,
    is_within_root,
    resolve_safe_source_path,
)


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    @router.get("/api/repos/{repo_id}/files")
    def list_repo_files(repo_id: str) -> dict[str, list[str]]:
        _, repo = ctx.require_repo(repo_id)
        return list_repo_source_files(Path(repo.path), main_tex=repo.main_tex)

    @router.post("/api/repos/{repo_id}/files/upload")
    async def upload_repo_files(
        repo_id: str,
        request: Request,
        files: list[UploadFile] = File(...),
        directory: str = Form(default=""),
        overwrite: bool = Form(default=False),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        payload: list[tuple[str, bytes]] = []
        for uf in files:
            data = await uf.read()
            payload.append((uf.filename or "", data))

        try:
            uploaded = save_uploaded_files(
                repo_path=repo.path,
                files_payload=payload,
                directory=directory,
                overwrite=overwrite,
            )
        except AssetConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except AssetTooLargeError as exc:
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        except AssetError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if any(item["path"].lower().endswith(".tex") for item in uploaded):
            store.sync_sections(repo)
        ctx.broadcast_workspace_event(
            repo.id,
            "workspace_mutated",
            {"reason": "files_uploaded", "paths": [item["path"] for item in uploaded]},
        )
        return {"uploaded": uploaded}

    @router.post("/api/repos/{repo_id}/attachments")
    async def upload_comment_attachment(
        repo_id: str,
        request: Request,
        file: UploadFile = File(...),
    ) -> dict[str, str]:
        """Upload a preview image (.png/.jpg/.webp/.gif/.svg) for inline rendering in comment threads."""
        ctx.assert_repo_role(request, repo_id, "commenter")
        ctx.require_repo(repo_id)
        orig_name = Path(file.filename or "preview.png").name
        ext = Path(orig_name).suffix.lower()
        if ext not in ALLOWED_IMAGE_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported image type: {ext or 'none'}",
            )
        data = await file.read()
        if not data:
            raise HTTPException(status_code=400, detail="Empty attachment file.")
        if len(data) > 15 * 1024 * 1024:
            raise HTTPException(
                status_code=413, detail="Attachment exceeds 15 MB limit."
            )
        digest = hashlib.sha256(data).hexdigest()[:12]
        safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(orig_name).stem).strip("._") or "preview"
        dest_name = f"{digest}_{safe_stem[:48]}{ext}"
        attachments_dir = (ctx.current_data_dir() / "attachments").resolve()
        attachments_dir.mkdir(parents=True, exist_ok=True)
        dest_path = (attachments_dir / dest_name).resolve()
        if not is_within_root(dest_path, attachments_dir):
            raise HTTPException(status_code=400, detail="Invalid attachment filename.")
        if not dest_path.exists():
            dest_path.write_bytes(data)
        url = f"/api/attachments/{dest_name}"
        return {
            "url": url,
            "filename": dest_name,
            "markdown": f"![{safe_stem}]({url})",
        }

    @router.post("/api/repos/{repo_id}/files/rename")
    def rename_repo_file_endpoint(
        repo_id: str, body: FileRenameRequest
    ) -> dict[str, Any]:
        store, repo = ctx.require_repo(repo_id)

        try:
            result = rename_repo_file(
                repo_path=repo.path,
                old_path=body.old_path,
                new_path=body.new_path,
                main_tex=repo.main_tex,
                update_references=body.update_references,
            )
        except AssetNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except AssetConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except AssetError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if result["old_path"].lower().endswith(".tex") or result[
            "new_path"
        ].lower().endswith(".tex"):
            store.sync_sections(repo)
        return result

    @router.delete("/api/repos/{repo_id}/files")
    def delete_repo_file_endpoint(
        repo_id: str,
        request: Request,
        path: str = Query(..., min_length=1),
        recursive: bool = Query(default=False),
    ) -> dict[str, str]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        try:
            deleted = delete_repo_file(
                repo_path=repo.path,
                rel_path=path,
                main_tex=repo.main_tex,
                recursive=recursive,
            )
        except AssetNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except AssetError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if deleted.lower().endswith(".tex") or recursive:
            store.sync_sections(repo)
        ctx.broadcast_workspace_event(
            repo.id,
            "workspace_mutated",
            {"reason": "file_deleted", "path": deleted},
        )
        return {"deleted": deleted}

    @router.post("/api/repos/{repo_id}/files/mkdir")
    def mkdir_repo_folder_endpoint(
        repo_id: str, body: FileMkdirRequest
    ) -> dict[str, str]:
        _, repo = ctx.require_repo(repo_id)
        try:
            created = create_repo_folder(repo_path=repo.path, rel_path=body.path)
        except AssetConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except AssetError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"created": created}

    @router.get("/api/repos/{repo_id}/search")
    def search_repo_files(
        repo_id: str,
        q: str = Query(default=""),
        case_sensitive: bool = Query(default=False),
        regex: bool = Query(default=False),
        limit: int = Query(default=200, ge=1, le=2000),
    ) -> dict[str, Any]:
        _, repo = ctx.require_repo(repo_id)

        if not q:
            return {
                "query": "",
                "total_matches": 0,
                "truncated": False,
                "files": [],
            }

        flags = 0 if case_sensitive else re.IGNORECASE
        if regex:
            try:
                pattern = re.compile(q, flags)
            except re.error as exc:
                raise HTTPException(
                    status_code=400, detail=f"Invalid regular expression: {exc}"
                ) from exc
        else:
            pattern = re.compile(re.escape(q), flags)

        repo_root = Path(repo.path).expanduser().resolve()
        source_map = list_repo_source_files(repo_root, main_tex=repo.main_tex)
        candidates = (
            source_map["tex_files"]
            + source_map["bib_files"]
            + source_map["other_files"]
        )

        files_out: list[dict[str, Any]] = []
        total_matches = 0
        truncated = False

        for rel_file in candidates:
            target = repo_root / rel_file
            try:
                st = target.stat()
                if st.st_size > MAX_SOURCE_FILE_BYTES:
                    continue
                raw = target.read_bytes()
            except OSError:
                continue
            if b"\x00" in raw:
                continue
            text = raw.decode("utf-8", errors="replace")
            file_matches: list[dict[str, Any]] = []
            for lineno, line_text in enumerate(text.splitlines(), start=1):
                matched_zero_len = False
                for m in pattern.finditer(line_text):
                    if m.start() == m.end():
                        if matched_zero_len:
                            continue
                        matched_zero_len = True
                    if total_matches >= limit:
                        truncated = True
                        break
                    file_matches.append(
                        {
                            "line": lineno,
                            "column": m.start(),
                            "length": m.end() - m.start(),
                            "text": line_text[:240],
                        }
                    )
                    total_matches += 1
                if truncated:
                    break
            if file_matches:
                files_out.append({"file": rel_file, "matches": file_matches})
            if truncated:
                break

        return {
            "query": q,
            "total_matches": total_matches,
            "truncated": truncated,
            "files": files_out,
        }

    @router.get("/api/repos/{repo_id}/file")
    def read_repo_file(
        repo_id: str,
        path: str = Query(..., min_length=1),
    ) -> dict[str, Any]:
        _, repo = ctx.require_repo(repo_id)

        rel_posix, target = resolve_safe_source_path(repo, path)
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"File not found: {rel_posix}")

        st = target.stat()
        if st.st_size > MAX_SOURCE_FILE_BYTES:
            raise HTTPException(
                status_code=415, detail="File exceeds 2 MB editable text limit."
            )

        raw = target.read_bytes()
        if b"\x00" in raw:
            raise HTTPException(
                status_code=415,
                detail="Binary files cannot be opened in the text editor.",
            )
        try:
            content = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise HTTPException(
                status_code=415, detail="File is not valid UTF-8 text."
            ) from exc

        return {
            "path": rel_posix,
            "content": content,
            "size": len(raw),
            "mtime": st.st_mtime,
            "line_count": len(content.splitlines()),
            "sha256": hashlib.sha256(raw).hexdigest(),
        }

    @router.put("/api/repos/{repo_id}/file")
    def save_repo_file(
        repo_id: str, body: FileSaveRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        rel_posix, target = resolve_safe_source_path(repo, body.path)
        assert_writable_source_ext(rel_posix)
        line_count, sha256 = atomic_write_utf8(target, body.content)
        ctx.sync_file_to_collab(repo_id, rel_posix, body.content)

        if rel_posix.endswith(".tex"):
            store.sync_sections(repo)

        compile_rep: CompileReport | None = None
        if body.compile_after:
            if ctx.collab_hub is not None:
                ctx.collab_hub.flush_repo_rooms_sync(repo_id)
            compile_rep = compile_repo(
                repo,
                check_only=False,
                engine="auto",
                data_dir=ctx.current_data_dir(),
            )
            store.save_compile_report(compile_rep)
            compile_rep = compile_rep.model_copy(
                update={"tex_status": discover_tex_environment()}
            )
            ctx.broadcast_workspace_event(
                repo_id,
                "compile_finished",
                {"ok": compile_rep.ok, "pages": compile_rep.pages},
            )

        return {
            "saved": True,
            "path": rel_posix,
            "line_count": line_count,
            "sha256": sha256,
            "compile_report": (
                compile_rep.model_dump(mode="json") if compile_rep is not None else None
            ),
        }

    @router.post("/api/repos/{repo_id}/file/create")
    def create_repo_file(
        repo_id: str, body: FileCreateRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        rel_posix, target = resolve_safe_source_path(repo, body.path)
        assert_writable_source_ext(rel_posix)
        if target.exists():
            raise HTTPException(
                status_code=409, detail=f"File already exists: {rel_posix}"
            )

        line_count, sha256 = atomic_write_utf8(target, body.content)
        if rel_posix.endswith(".tex"):
            store.sync_sections(repo)

        return {
            "created": True,
            "path": rel_posix,
            "line_count": line_count,
            "sha256": sha256,
        }

    @router.get("/api/repos/{repo_id}/asset")
    def get_repo_asset(
        repo_id: str,
        path: str = Query(..., min_length=1),
    ) -> FileResponse:
        _, repo = ctx.require_repo(repo_id)

        rel_posix, target = resolve_safe_source_path(repo, path)
        raw_ext = Path(rel_posix).suffix.lower()
        resolved_ext = target.suffix.lower()
        if raw_ext not in ASSET_MEDIA_TYPES or resolved_ext not in ASSET_MEDIA_TYPES:
            raise HTTPException(
                status_code=403,
                detail=f"Disallowed asset extension: {raw_ext or 'none'}",
            )
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"Asset not found: {rel_posix}")

        return FileResponse(
            str(target),
            media_type=ASSET_MEDIA_TYPES[resolved_ext],
            headers={
                "Content-Disposition": "inline",
                "Cache-Control": "no-cache",
            },
        )

    @router.get("/api/attachments/{filename}")
    def get_attachment(filename: str) -> FileResponse:
        if (
            "/" in filename
            or "\\" in filename
            or ".." in filename
            or Path(filename).name != filename
        ):
            raise HTTPException(status_code=400, detail="Invalid attachment filename.")
        ext = Path(filename).suffix.lower()
        if ext not in ALLOWED_IMAGE_EXTENSIONS:
            raise HTTPException(
                status_code=403, detail=f"Disallowed file type: {ext or 'none'}"
            )

        attachments_dir = (ctx.current_data_dir() / "attachments").resolve()
        target = (attachments_dir / filename).resolve()
        if not is_within_root(target, attachments_dir):
            raise HTTPException(status_code=400, detail="Invalid attachment path.")
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Attachment not found.")

        return FileResponse(
            str(target),
            media_type=IMAGE_MEDIA_TYPES[ext],
            headers={"Cache-Control": "public, max-age=3600"},
        )

    @router.get("/api/local-image")
    def get_local_image(
        path: str = Query(..., min_length=1),
        repo_id: str | None = Query(default=None),
    ) -> FileResponse:
        raw = path.strip()
        if raw.startswith("file://"):
            raw = raw[7:]

        store = ctx.store()
        raw_path = Path(raw).expanduser()
        if not raw_path.is_absolute() and repo_id:
            repo = store.get_repo(repo_id)
            if repo is not None:
                raw_path = Path(repo.path).expanduser() / raw_path

        raw_ext = raw_path.suffix.lower()
        if raw_ext not in ALLOWED_IMAGE_EXTENSIONS:
            raise HTTPException(
                status_code=403,
                detail=f"Disallowed file extension for image preview: {raw_ext or 'none'}",
            )

        try:
            target = raw_path.resolve()
        except OSError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid path: {exc}") from exc

        resolved_ext = target.suffix.lower()
        if resolved_ext not in ALLOWED_IMAGE_EXTENSIONS:
            raise HTTPException(
                status_code=403,
                detail=f"Disallowed resolved file extension: {resolved_ext or 'none'}",
            )

        allowed_roots = get_allowed_image_roots(
            data_dir=store.data_dir,
            repo_paths=[r.path for r in store.list_repos()],
        )

        if not is_within_allowed_roots(target, allowed_roots):
            raise HTTPException(
                status_code=403,
                detail="Image path is outside allowed PaperOps directories.",
            )

        if not target.is_file():
            raise HTTPException(status_code=404, detail="Image file not found.")

        return FileResponse(
            str(target),
            media_type=IMAGE_MEDIA_TYPES[resolved_ext],
            headers={"Cache-Control": "no-cache"},
        )

    return router
