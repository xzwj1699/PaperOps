"""Repository lifecycle, templates, overview, sections, settings, and health routes."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException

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
from ..templates import (
    ScaffoldConflictError,
    ScaffoldError,
    UnknownTemplateError,
    list_templates,
    scaffold_paper_repo,
)
from ..tex import find_existing_artifacts, parse_compile_diagnostics
from .deps import AppContext


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    @router.get("/api/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "version": __version__,
            "llm_configured": is_llm_configured(),
        }

    @router.get("/api/repos", response_model=list[PaperRepo])
    def list_repos() -> list[PaperRepo]:
        return ctx.store().list_repos()

    @router.post("/api/repos", response_model=PaperRepo)
    def create_repo(body: RepoCreateRequest) -> PaperRepo:
        repo_path = Path(body.path).expanduser()
        if not repo_path.is_dir():
            raise HTTPException(
                status_code=400,
                detail=f"Repository directory does not exist: {body.path}",
            )
        repo_root = repo_path.resolve()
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
        return ctx.store().create_repo(repo)

    @router.get("/api/templates")
    def get_templates() -> list[dict[str, Any]]:
        return list_templates()

    @router.post("/api/repos/create")
    def scaffold_repo_endpoint(body: RepoScaffoldRequest) -> dict[str, Any]:
        store = ctx.store()
        try:
            res = scaffold_paper_repo(
                store=store,
                name=body.name,
                directory=body.directory,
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

        compile_rep = res["compile_report"]
        return {
            "repo": res["repo"].model_dump(mode="json"),
            "files_created": res["files_created"],
            "git_initialized": res["git_initialized"],
            "compile_report": (
                compile_rep.model_dump(mode="json") if compile_rep is not None else None
            ),
        }

    @router.delete("/api/repos/{repo_id}")
    def remove_repo(repo_id: str) -> dict[str, Any]:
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
