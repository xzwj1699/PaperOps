"""Repository lifecycle, templates, overview, sections, settings, and health routes."""

from __future__ import annotations

from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import Any
import zipfile

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from .. import __version__
from ..llm_runner import is_llm_configured
from ..models import (
    OverviewStats,
    PaperOpsSettings,
    PaperRepo,
    RepoCreateRequest,
    RepoOverviewResponse,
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


MAX_IMPORT_ZIP_BYTES = 100 * 1024 * 1024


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
        repo_path = Path(body.path).expanduser()
        repo_root = ctx.assert_path_in_workspace(repo_path)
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
        saved = store.create_repo(repo)
        user = ctx.get_request_user(request)
        if user:
            store.set_repo_member(saved.id, str(user["id"]), "owner")
        return saved

    @router.get("/api/templates")
    def get_templates() -> list[dict[str, Any]]:
        return list_templates()

    @router.post("/api/repos/create")
    def scaffold_repo_endpoint(
        body: RepoScaffoldRequest, request: Request
    ) -> dict[str, Any]:
        store = ctx.store()
        target_dir = ctx.allocate_workspace_dir(body.name, body.directory)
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

        user = ctx.get_request_user(request)
        if user:
            store.set_repo_member(res["repo"].id, str(user["id"]), "owner")

        compile_rep = res["compile_report"]
        return {
            "repo": res["repo"].model_dump(mode="json"),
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
        raw = await file.read()
        if not raw or len(raw) > MAX_IMPORT_ZIP_BYTES:
            raise HTTPException(
                status_code=400,
                detail="ZIP file must be non-empty and under 100 MB.",
            )

        target_dir = ctx.allocate_workspace_dir(clean_name)
        target_dir.mkdir(parents=True, exist_ok=True)
        extracted_count = 0
        try:
            with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp:
                tmp.write(raw)
                tmp_zip = Path(tmp.name)
            try:
                with zipfile.ZipFile(tmp_zip, "r") as zf:
                    members = [
                        m for m in zf.infolist() if not m.filename.startswith("__MACOSX/")
                    ]
                    # Strip single top-level wrapper folder if present
                    top_dirs = {
                        Path(m.filename).parts[0]
                        for m in members
                        if Path(m.filename).parts and not m.is_dir()
                    }
                    strip_prefix = (
                        f"{next(iter(top_dirs))}/"
                        if len(top_dirs) == 1
                        and all(
                            m.filename.startswith(f"{next(iter(top_dirs))}/")
                            for m in members
                            if not m.is_dir()
                        )
                        else ""
                    )
                    for info in members:
                        if info.is_dir():
                            continue
                        rel = info.filename
                        if strip_prefix and rel.startswith(strip_prefix):
                            rel = rel[len(strip_prefix) :]
                        rel = rel.lstrip("/\\")
                        if not rel or rel.startswith("."):
                            continue
                        dest = (target_dir / rel).resolve()
                        if not is_within_root(dest, target_dir):
                            raise HTTPException(
                                status_code=400,
                                detail=f"Unsafe path in ZIP archive: {info.filename}",
                            )
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        with zf.open(info, "r") as src_fh, open(dest, "wb") as dst_fh:
                            shutil.copyfileobj(src_fh, dst_fh)
                        extracted_count += 1
            finally:
                tmp_zip.unlink(missing_ok=True)
        except zipfile.BadZipFile as exc:
            shutil.rmtree(target_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail="Invalid ZIP archive.") from exc
        except HTTPException:
            shutil.rmtree(target_dir, ignore_errors=True)
            raise

        main_tex, bib_file = detect_repo_defaults(target_dir)
        store = ctx.store()
        saved = store.create_repo(
            PaperRepo(
                name=clean_name,
                path=str(target_dir),
                main_tex=main_tex,
                bib_file=bib_file,
                venue=venue.strip() or "generic",
            )
        )
        user = ctx.get_request_user(request)
        if user:
            store.set_repo_member(saved.id, str(user["id"]), "owner")
        return {"repo": saved.model_dump(mode="json"), "files_extracted": extracted_count}

    @router.post("/api/repos/clone")
    def clone_repo_endpoint(body: RepoCloneRequest, request: Request) -> dict[str, Any]:
        url = body.git_url.strip()
        if not (url.startswith("https://") or url.startswith("http://")):
            raise HTTPException(
                status_code=400,
                detail="Only https:// or http:// Git URLs are allowed for server clone.",
            )
        clone_url = url
        if body.git_token and body.git_token.strip():
            proto, rest = url.split("://", 1)
            tok = body.git_token.strip()
            clone_url = f"{proto}://x-access-token:{tok}@{rest}"

        target_dir = ctx.allocate_workspace_dir(body.name)
        cmd = ["git", "clone", "--depth", "20"]
        if body.branch and body.branch.strip():
            cmd.extend(["--branch", body.branch.strip()])
        cmd.extend([clone_url, str(target_dir)])

        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if res.returncode != 0:
            shutil.rmtree(target_dir, ignore_errors=True)
            err = (res.stderr or res.stdout or "git clone failed").strip()
            if body.git_token:
                err = err.replace(body.git_token.strip(), "***")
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
            )
        )
        user = ctx.get_request_user(request)
        if user:
            store.set_repo_member(saved.id, str(user["id"]), "owner")
        return {"repo": saved.model_dump(mode="json")}

    @router.delete("/api/repos/{repo_id}")
    def remove_repo(repo_id: str, request: Request) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "owner")
        deleted = ctx.store().delete_repo(repo_id)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return {"deleted": True, "repo_id": repo_id}

    @router.get("/api/repos/{repo_id}/overview", response_model=RepoOverviewResponse)
    def repo_overview(repo_id: str) -> RepoOverviewResponse:
        store, repo = ctx.require_repo(repo_id)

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
    def update_section(repo_id: str, body: SectionUpdateRequest) -> SectionState:
        store, _ = ctx.require_repo(repo_id)
        return store.update_section_status(
            repo_id=repo_id,
            file=body.file,
            status=body.status,
            title=body.title,
        )

    @router.get("/api/settings", response_model=PaperOpsSettings)
    def get_settings() -> PaperOpsSettings:
        return load_settings(ctx.current_data_dir())

    @router.patch("/api/settings", response_model=PaperOpsSettings)
    @router.put("/api/settings", response_model=PaperOpsSettings)
    def update_settings(body: SettingsPatchRequest) -> PaperOpsSettings:
        return save_settings(body.model_dump(exclude_none=True), ctx.current_data_dir())

    return router
