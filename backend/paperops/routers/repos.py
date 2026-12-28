"""Repository lifecycle, templates, overview, sections, settings, and health routes."""

from __future__ import annotations

from pathlib import Path
import shutil
import tempfile
from typing import Any
import zipfile

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from .. import __version__
from ..git_sync import (
    assert_safe_git_url,
    encrypt_secret,
    normalize_remote_url,
    run_git_with_auth,
)
from ..llm_runner import is_llm_configured
from ..models import (
    OverviewStats,
    PaperOpsSettings,
    PaperRepo,
    RepoCreateRequest,
    RepoOverviewResponse,
    RepoPatchRequest,
    RepoScaffoldRequest,
    SectionState,
    SectionUpdateRequest,
    SettingsPatchRequest,
)
from ..rules import load_settings, save_settings
from ..store import detect_repo_defaults
from ..templates import (
    ScaffoldConflictError,
    ScaffoldError,
    UnknownTemplateError,
    list_templates,
    scaffold_paper_repo,
)
from ..tex import find_existing_artifacts, parse_compile_diagnostics
from .deps import AppContext, is_within_root


class RepoCloneRequest(BaseModel):
    name: str = Field(..., min_length=1)
    git_url: str = Field(..., min_length=1)
    venue: str = "generic"
    branch: str | None = None
    git_token: str | None = None
    directory: str | None = None


MAX_IMPORT_ZIP_BYTES = 100 * 1024 * 1024
MAX_IMPORT_ZIP_FILES = 2000
MAX_IMPORT_ZIP_SINGLE_BYTES = 50 * 1024 * 1024
MAX_IMPORT_ZIP_TOTAL_BYTES = 250 * 1024 * 1024
_STREAM_CHUNK_BYTES = 256 * 1024


def _assert_safe_clone_url(url: str, *, server_mode: bool) -> None:
    assert_safe_git_url(url, server_mode=server_mode)


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    @router.get("/api/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "version": __version__,
            "llm_configured": is_llm_configured(),
            "server_mode": ctx.server_mode,
            "workspace_root_locked": ctx.workspace_root is not None,
        }

    @router.get("/api/repos", response_model=list[PaperRepo])
    def list_repos(request: Request) -> list[PaperRepo]:
        store = ctx.store()
        if ctx.server_mode:
            user = ctx.get_request_user(request)
            if not user:
                raise HTTPException(status_code=401, detail="Authentication required.")
            return store.list_repos_for_user(
                str(user["id"]), is_admin=(user.get("role") == "admin")
            )
        return store.list_repos()

    @router.post("/api/repos", response_model=PaperRepo)
    def create_repo(body: RepoCreateRequest, request: Request) -> PaperRepo:
        ctx.assert_admin(request)
        repo_path = Path(body.path).expanduser()
        repo_root = ctx.assert_path_in_workspace(repo_path)
        if ctx.server_mode:
            ctx.assert_no_repo_path_overlap(repo_root)
        if not repo_root.is_dir():
            raise HTTPException(
                status_code=400,
                detail=f"Repository directory does not exist: {body.path}",
            )
        main_tex = body.main_tex.strip() or "main.tex"
        bib_file = body.bib_file.strip() or "references.bib"
        for field_name, rel_val in (("main_tex", main_tex), ("bib_file", bib_file)):
            if rel_val.startswith("/") or rel_val.startswith("\\"):
                raise HTTPException(
                    status_code=400, detail=f"Invalid {field_name} path: {rel_val}"
                )
            try:
                (repo_root / rel_val).resolve().relative_to(repo_root)
            except ValueError as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"{field_name} path escapes repository root: {rel_val}",
                ) from exc

        repo = PaperRepo(
            name=body.name.strip(),
            path=str(repo_root),
            main_tex=main_tex,
            bib_file=bib_file,
            venue=body.venue.strip() or "generic",
            advisor_authors=[a.strip() for a in body.advisor_authors if a.strip()],
            base_ref=body.base_ref.strip() if body.base_ref else None,
        )
        store = ctx.store()
        try:
            saved = store.create_repo(repo, allow_upsert=not ctx.server_mode)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        user = ctx.get_request_user(request)
        if user:
            store.set_repo_member(saved.id, str(user["id"]), "owner")
            saved = saved.model_copy(update={"repo_role": "owner"})
        return saved

    @router.get("/api/templates")
    def get_templates() -> list[dict[str, Any]]:
        return list_templates()

    @router.post("/api/repos/create")
    def scaffold_repo_endpoint(
        body: RepoScaffoldRequest, request: Request
    ) -> dict[str, Any]:
        store = ctx.store()
        user = ctx.get_request_user(request)
        target_dir = ctx.allocate_workspace_dir(
            body.name,
            body.directory,
            owner_handle=str(user["handle"]) if user else None,
            is_admin=bool(user and user.get("role") == "admin"),
        )
        try:
            res = scaffold_paper_repo(
                store=store,
                name=body.name,
                directory=str(target_dir),
                template=body.template,
                venue=body.venue,
                title=body.title,
                init_git=body.init_git,
                compile_initial=body.compile_initial,
                data_dir=ctx.current_data_dir(),
            )
        except ScaffoldConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except (UnknownTemplateError, ScaffoldError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        repo_obj = res["repo"]
        if user:
            store.set_repo_member(repo_obj.id, str(user["id"]), "owner")
            repo_obj = repo_obj.model_copy(update={"repo_role": "owner"})

        compile_rep = res["compile_report"]
        return {
            "repo": repo_obj.model_dump(mode="json"),
            "files_created": res["files_created"],
            "git_initialized": res["git_initialized"],
            "compile_report": (
                compile_rep.model_dump(mode="json") if compile_rep is not None else None
            ),
        }

    @router.post("/api/repos/import-zip")
    async def import_repo_zip(
        request: Request,
        file: UploadFile = File(...),
        name: str = Form(...),
        venue: str = Form("generic"),
    ) -> dict[str, Any]:
        clean_name = name.strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="Paper name is required.")

        user = ctx.get_request_user(request)
        tmp_zip_path: Path | None = None
        total_upload = 0
        try:
            with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp:
                tmp_zip_path = Path(tmp.name)
                while True:
                    chunk = await file.read(_STREAM_CHUNK_BYTES)
                    if not chunk:
                        break
                    total_upload += len(chunk)
                    if total_upload > MAX_IMPORT_ZIP_BYTES:
                        raise HTTPException(
                            status_code=413,
                            detail="ZIP file exceeds 100 MB limit.",
                        )
                    tmp.write(chunk)
            if total_upload == 0:
                raise HTTPException(status_code=400, detail="ZIP file is empty.")

            fallback_dir = (
                str(Path.home() / "PaperOps-Papers" / (clean_name.replace("/", "-")[:48] or "paper"))
                if ctx.workspace_root is None
                else None
            )
            target_dir = ctx.allocate_workspace_dir(
                clean_name,
                fallback_dir,
                owner_handle=str(user["handle"]) if user else None,
                is_admin=bool(user and user.get("role") == "admin"),
            )
            target_dir.mkdir(parents=True, exist_ok=True)
            extracted_count = 0
            total_extracted_bytes = 0
            try:
                with zipfile.ZipFile(tmp_zip_path, "r") as zf:
                    members = [
                        m for m in zf.infolist() if not m.filename.startswith("__MACOSX/")
                    ]
                    file_members = [m for m in members if not m.is_dir()]
                    if len(file_members) > MAX_IMPORT_ZIP_FILES:
                        raise HTTPException(
                            status_code=400,
                            detail=f"ZIP archive contains too many files (max {MAX_IMPORT_ZIP_FILES}).",
                        )
                    # Strip single top-level wrapper folder if present
                    top_dirs = {
                        Path(m.filename).parts[0]
                        for m in file_members
                        if Path(m.filename).parts
                    }
                    strip_prefix = (
                        f"{next(iter(top_dirs))}/"
                        if len(top_dirs) == 1
                        and all(
                            m.filename.startswith(f"{next(iter(top_dirs))}/")
                            for m in file_members
                        )
                        else ""
                    )
                    for info in file_members:
                        rel = info.filename
                        if strip_prefix and rel.startswith(strip_prefix):
                            rel = rel[len(strip_prefix) :]
                        rel = rel.lstrip("/\\")
                        if not rel:
                            continue
                        parts = Path(rel).parts
                        if any(
                            p in ("..", ".git") or p.startswith(".")
                            for p in parts
                        ):
                            continue
                        fname_lower = Path(rel).name.lower()
                        if fname_lower in (".latexmkrc", "latexmkrc", ".env") or fname_lower.startswith(".env."):
                            continue
                        if Path(rel).name in ("Makefile", "makefile") and (
                            ctx.server_mode and not ctx.allow_makefile
                        ):
                            continue
                        dest = (target_dir / rel).resolve()
                        if not is_within_root(dest, target_dir):
                            raise HTTPException(
                                status_code=400,
                                detail=f"Unsafe path in ZIP archive: {info.filename}",
                            )
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        file_bytes = 0
                        with zf.open(info, "r") as src_fh, open(dest, "wb") as dst_fh:
                            while True:
                                buf = src_fh.read(_STREAM_CHUNK_BYTES)
                                if not buf:
                                    break
                                file_bytes += len(buf)
                                total_extracted_bytes += len(buf)
                                if file_bytes > MAX_IMPORT_ZIP_SINGLE_BYTES:
                                    raise HTTPException(
                                        status_code=413,
                                        detail=f"Extracted file '{rel}' exceeds 50 MB limit.",
                                    )
                                if total_extracted_bytes > MAX_IMPORT_ZIP_TOTAL_BYTES:
                                    raise HTTPException(
                                        status_code=413,
                                        detail="Total extracted ZIP size exceeds 250 MB limit.",
                                    )
                                dst_fh.write(buf)
                        extracted_count += 1
            except zipfile.BadZipFile as exc:
                shutil.rmtree(target_dir, ignore_errors=True)
                raise HTTPException(status_code=400, detail="Invalid ZIP archive.") from exc
            except HTTPException:
                shutil.rmtree(target_dir, ignore_errors=True)
                raise
        finally:
            if tmp_zip_path is not None:
                tmp_zip_path.unlink(missing_ok=True)

        main_tex, bib_file = detect_repo_defaults(target_dir)
        store = ctx.store()
        saved = store.create_repo(
            PaperRepo(
                name=clean_name,
                path=str(target_dir),
                main_tex=main_tex,
                bib_file=bib_file,
                venue=venue.strip() or "generic",
            ),
            allow_upsert=not ctx.server_mode,
        )
        if user:
            store.set_repo_member(saved.id, str(user["id"]), "owner")
            saved = saved.model_copy(update={"repo_role": "owner"})
        return {"repo": saved.model_dump(mode="json"), "files_extracted": extracted_count}

    @router.post("/api/repos/clone")
    def clone_repo_endpoint(body: RepoCloneRequest, request: Request) -> dict[str, Any]:
        raw_url = body.git_url.strip()
        url, provider, default_user = normalize_remote_url(raw_url)
        _assert_safe_clone_url(url, server_mode=ctx.server_mode)

        user = ctx.get_request_user(request)
        requested_dir = (body.directory or "").strip() or None
        if ctx.workspace_root is None and not requested_dir:
            slug = body.name.strip().replace("/", "-")[:48] or "paper"
            requested_dir = str(Path.home() / "PaperOps-Papers" / slug)
        target_dir = ctx.allocate_workspace_dir(
            body.name,
            requested_dir,
            owner_handle=str(user["handle"]) if user else None,
            is_admin=bool(user and user.get("role") == "admin"),
        )
        clone_args = ["clone", "--depth", "50"]
        if body.branch and body.branch.strip():
            clone_args.extend(["--branch", body.branch.strip()])
        clone_args.extend(["--", url, str(target_dir)])

        tok = (body.git_token or "").strip()
        allow_file = not ctx.server_mode and Path(url).exists()
        res = run_git_with_auth(
            clone_args,
            token=tok,
            username=default_user,
            timeout=120,
            allow_file_protocol=allow_file,
        )

        if res.returncode != 0:
            shutil.rmtree(target_dir, ignore_errors=True)
            err = (res.stderr or res.stdout or "git clone failed").strip()
            if tok:
                err = err.replace(tok, "***")
            raise HTTPException(status_code=400, detail=err[:400])

        main_tex, bib_file = detect_repo_defaults(target_dir)
        store = ctx.store()
        saved = store.create_repo(
            PaperRepo(
                name=body.name.strip(),
                path=str(target_dir),
                main_tex=main_tex,
                bib_file=bib_file,
                venue=body.venue.strip() or "generic",
            ),
            allow_upsert=not ctx.server_mode,
        )
        if user:
            store.set_repo_member(saved.id, str(user["id"]), "owner")
            saved = saved.model_copy(update={"repo_role": "owner"})

        # Persist remote sync config (encrypted token, never in .git/config) so 1-click Pull/Push works right away
        resolved_branch = (body.branch or "").strip() or ("master" if provider == "overleaf" else "")
        store.upsert_repo_remote(
            repo_id=saved.id,
            provider=provider,
            remote_url=url,
            branch=resolved_branch,
            username=default_user,
            token_enc=encrypt_secret(tok, ctx.current_data_dir()) if tok else "",
        )
        store.update_repo_remote_sync_result(
            saved.id, status="cloned", message=f"Imported from {provider}"
        )
        return {"repo": saved.model_dump(mode="json"), "provider": provider}

    @router.patch("/api/repos/{repo_id}", response_model=PaperRepo)
    def update_repo_settings_endpoint(
        repo_id: str, body: RepoPatchRequest, request: Request
    ) -> PaperRepo:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        repo_root = Path(repo.path).expanduser().resolve()
        for field_name, rel_val in (("main_tex", body.main_tex), ("bib_file", body.bib_file)):
            if rel_val is None:
                continue
            cleaned = rel_val.strip()
            if not cleaned or cleaned.startswith("/") or cleaned.startswith("\\"):
                raise HTTPException(
                    status_code=400, detail=f"Invalid {field_name} path: {rel_val}"
                )
            try:
                (repo_root / cleaned).resolve().relative_to(repo_root)
            except ValueError as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"{field_name} path escapes repository root: {rel_val}",
                ) from exc
        updated = store.update_repo_settings(
            repo_id,
            name=body.name,
            main_tex=body.main_tex,
            bib_file=body.bib_file,
            venue=body.venue,
            compile_engine=body.compile_engine,
            advisor_authors=body.advisor_authors,
        )
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        role = ctx.get_effective_repo_role(request, repo_id)
        if role:
            updated = updated.model_copy(update={"repo_role": role})
        ctx.broadcast_workspace_event(
            repo_id, "workspace_mutated", {"reason": "repo_settings_updated"}
        )
        return updated

    @router.delete("/api/repos/{repo_id}")
    def remove_repo(repo_id: str, request: Request) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "owner")
        deleted = ctx.store().delete_repo(repo_id)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        ctx.evict_collab_repo(repo_id)
        return {"deleted": True, "repo_id": repo_id}

    @router.get("/api/repos/{repo_id}/overview", response_model=RepoOverviewResponse)
    def repo_overview(repo_id: str, request: Request) -> RepoOverviewResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)
        role = ctx.get_effective_repo_role(request, repo_id)
        if role:
            repo = repo.model_copy(update={"repo_role": role})

        sections = store.sync_sections(repo)
        issues = store.list_issues(repo_id)
        prs = store.list_prs(repo_id)
        last_compile = store.get_latest_compile_report(repo_id)
        if (
            last_compile is not None
            and not last_compile.diagnostics
            and (
                not last_compile.ok
                or last_compile.overfull_count > 0
                or last_compile.warnings_count > 0
            )
        ):
            _, existing_log = find_existing_artifacts(Path(repo.path), repo.main_tex)
            if existing_log is not None:
                try:
                    log_text = existing_log.read_text(
                        encoding="utf-8", errors="replace"
                    )
                    hydrated = parse_compile_diagnostics(
                        log_text, repo_path=repo.path, main_tex=repo.main_tex
                    )
                    if hydrated:
                        last_compile = last_compile.model_copy(
                            update={"diagnostics": hydrated}
                        )
                except OSError:
                    pass

        active_issues = [i for i in issues if i.status in ("open", "pr_ready")]
        active_threads = [i for i in active_issues if i.kind == "thread"]
        active_checks = [i for i in active_issues if i.kind == "check"]
        critical_issues = [i for i in active_issues if i.severity == "critical"]
        bib_issues = [i for i in active_issues if i.source == "bib"]
        anon_issues = [i for i in active_issues if i.source == "anon"]
        open_prs = [p for p in prs if p.status == "open"]
        applied_prs = [p for p in prs if p.status == "applied"]
        verified_sections = [s for s in sections if s.status == "verified"]

        threads_by_file: dict[str, int] = {}
        checks_by_file: dict[str, int] = {}
        for iss in active_threads:
            threads_by_file[iss.file] = threads_by_file.get(iss.file, 0) + 1
        for iss in active_checks:
            checks_by_file[iss.file] = checks_by_file.get(iss.file, 0) + 1
        enriched_sections = [
            s.model_copy(
                update={
                    "open_threads": threads_by_file.get(s.file, 0),
                    "open_checks": checks_by_file.get(s.file, 0),
                }
            )
            for s in sections
        ]

        stats = OverviewStats(
            open_issues=len(active_issues),
            open_threads=len(active_threads),
            open_checks=len(active_checks),
            critical_issues=len(critical_issues),
            open_prs=len(open_prs),
            applied_prs=len(applied_prs),
            verified_sections=len(verified_sections),
            total_sections=len(sections),
            bib_issues=len(bib_issues),
            anon_issues=len(anon_issues),
        )
        return RepoOverviewResponse(
            repo=repo,
            stats=stats,
            sections=enriched_sections,
            last_compile=last_compile,
            bib_issues_count=len(bib_issues),
            anon_issues_count=len(anon_issues),
        )

    @router.patch("/api/repos/{repo_id}/sections", response_model=SectionState)
    def update_section(
        repo_id: str, body: SectionUpdateRequest, request: Request
    ) -> SectionState:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, _ = ctx.require_repo(repo_id)
        return store.update_section_status(
            repo_id=repo_id,
            file=body.file,
            status=body.status,
            title=body.title,
        )

    @router.get("/api/settings", response_model=PaperOpsSettings)
    def get_settings(request: Request) -> PaperOpsSettings:
        return load_settings(ctx.current_data_dir())

    @router.patch("/api/settings", response_model=PaperOpsSettings)
    @router.put("/api/settings", response_model=PaperOpsSettings)
    def update_settings(
        body: SettingsPatchRequest, request: Request
    ) -> PaperOpsSettings:
        ctx.assert_admin(request)
        return save_settings(body.model_dump(exclude_none=True), ctx.current_data_dir())

    return router
