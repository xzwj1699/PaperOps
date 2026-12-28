"""LaTeX compilation, TeX status, PDF serving, SyncTeX, symbols, outline, and audit routes."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ..auditors.format_audit import check_pdf_format, list_venue_format_presets
from ..citations import append_bibtex_entry, lookup_citations
from ..models import (
    CompileReport,
    CompileRequest,
    ContextLine,
    FileContextResponse,
    HighlightBox,
    InverseSyncTexBoxResponse,
    InverseSyncTexResponse,
)
from ..rules import load_all_rules
from ..tex import (
    compile_repo,
    discover_tex_environment,
    estimate_pdf_page,
    extract_document_outline,
    extract_repo_symbols,
    extract_section_title_for_line,
    find_existing_pdf,
    find_synctex_file,
    match_pdf_text_to_tex,
    open_local_pdf,
    pdf_box_to_tex_range,
    pdf_to_tex_location,
    tex_to_pdf_boxes,
)
from .deps import AppContext, atomic_write_utf8, resolve_safe_source_path, run_audits_safe


class CitationInsertRequest(BaseModel):
    bibtex: str = Field(..., min_length=5)
    key: str | None = None
    bib_file: str | None = None


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    @router.get("/api/tex/status")
    def get_tex_status() -> dict[str, Any]:
        return discover_tex_environment()

    @router.get("/api/format-presets")
    def get_format_presets() -> list[dict[str, Any]]:
        return list_venue_format_presets()

    @router.get("/api/repos/{repo_id}/format-check")
    def run_pdf_format_check(
        repo_id: str,
        request: Request,
        preset: str | None = Query(default=None),
        body_page_limit: int | None = Query(default=None, ge=1, le=200),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)
        last_compile = store.get_latest_compile_report(repo_id)
        try:
            resolved_pdf = ctx.resolve_safe_repo_pdf(
                repo, last_compile.pdf_path if last_compile else None
            )
        except HTTPException:
            return {
                "available": False,
                "error": "未找到已编译的 PDF，请先点击「编译 PDF」。",
                "presets": list_venue_format_presets(),
                "checks": [],
            }
        return check_pdf_format(
            repo.path,
            resolved_pdf,
            venue_hint=repo.venue,
            preset_id=preset,
            body_page_limit_override=body_page_limit,
        )

    @router.post("/api/repos/{repo_id}/audit")
    def run_audit(
        repo_id: str,
        request: Request,
        check_dblp: bool = Query(default=False),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)

        rules = load_all_rules(ctx.current_data_dir())
        raw_issues = run_audits_safe(repo, rules, check_dblp=check_dblp)
        created, total_open = store.upsert_audit_issues(repo_id, raw_issues)
        store.sync_sections(repo)
        return {
            "created": created,
            "total_open": total_open,
            "scanned_findings": len(raw_issues),
        }

    @router.post("/api/repos/{repo_id}/compile", response_model=CompileReport)
    def run_compile(
        repo_id: str,
        request: Request,
        check_only: bool = Query(default=False),
        clean: bool = Query(default=False),
        body: CompileRequest | None = None,
    ) -> CompileReport:
        ctx.assert_repo_role(request, repo_id, "editor")
        store, repo = ctx.require_repo(repo_id)
        if ctx.collab_hub is not None:
            ctx.collab_hub.flush_repo_rooms_sync(repo_id)

        effective_check_only = check_only or bool(body.check_only if body else False)
        effective_clean = clean or bool(body.clean if body else False)
        engine = body.engine if (body and body.engine) else None
        report = compile_repo(
            repo,
            check_only=effective_check_only,
            engine=engine,
            clean=effective_clean,
            data_dir=ctx.current_data_dir(),
            allow_makefile=(not ctx.server_mode) or ctx.allow_makefile,
            sandboxed=ctx.server_mode,
        )
        store.save_compile_report(report)
        tex_status = discover_tex_environment()
        ctx.broadcast_workspace_event(
            repo_id,
            "compile_finished",
            {"ok": report.ok, "pages": report.pages},
        )
        return report.model_copy(update={"tex_status": tex_status})

    @router.post("/api/repos/{repo_id}/open-pdf")
    def open_repo_pdf(repo_id: str, request: Request) -> dict[str, Any]:
        if ctx.server_mode:
            raise HTTPException(
                status_code=403,
                detail="Opening host desktop PDF viewer is disabled in server mode.",
            )
        store, repo = ctx.require_repo(repo_id)
        last_compile = store.get_latest_compile_report(repo_id)
        resolved_pdf = ctx.resolve_safe_repo_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        pdf_path = str(resolved_pdf)
        opened = open_local_pdf(pdf_path)
        return {"opened": opened, "pdf_path": pdf_path}

    @router.get("/api/repos/{repo_id}/pdf")
    def get_repo_pdf(repo_id: str, request: Request) -> FileResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)
        last_compile = store.get_latest_compile_report(repo_id)
        resolved_pdf = ctx.resolve_safe_repo_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        return FileResponse(
            str(resolved_pdf),
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'inline; filename="{resolved_pdf.name}"',
                "Cache-Control": "no-cache",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.get("/api/repos/{repo_id}/context", response_model=FileContextResponse)
    def get_file_context(
        repo_id: str,
        request: Request,
        file: str = Query(..., min_length=1),
        line_start: int = Query(default=1, ge=1),
        line_end: int | None = Query(default=None, ge=1),
        radius: int = Query(default=10, ge=0, le=100),
    ) -> FileContextResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)

        rel_clean, candidate = resolve_safe_source_path(repo, file)

        if not candidate.is_file():
            raise HTTPException(
                status_code=404, detail=f"File not found in repository: {file}"
            )

        all_lines = candidate.read_text(encoding="utf-8", errors="replace").splitlines()
        total_lines = len(all_lines)
        resolved_start = min(max(1, line_start), max(1, total_lines))
        resolved_end = min(
            max(resolved_start, line_end if line_end is not None else resolved_start),
            max(1, total_lines),
        )

        ctx_start = max(1, resolved_start - radius)
        ctx_end = min(total_lines, resolved_end + radius)
        context_lines = [
            ContextLine(
                num=idx,
                text=all_lines[idx - 1],
                highlight=(resolved_start <= idx <= resolved_end),
            )
            for idx in range(ctx_start, ctx_end + 1)
        ]

        section_title = extract_section_title_for_line(all_lines, resolved_start)
        last_compile = store.get_latest_compile_report(repo_id)
        pdf_path_obj = find_existing_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        total_pages = last_compile.pages if last_compile else None

        estimated_page = estimate_pdf_page(
            repo=repo,
            rel_file=rel_clean,
            line_start=resolved_start,
            file_lines=all_lines,
            section_title=section_title,
            pdf_path=pdf_path_obj,
            total_pages=total_pages,
        )

        raw_boxes = (
            tex_to_pdf_boxes(
                repo_path=repo.path,
                rel_file=rel_clean,
                line_start=resolved_start,
                line_end=resolved_end,
                pdf_path=pdf_path_obj,
                main_tex=repo.main_tex,
            )
            if pdf_path_obj is not None
            else []
        )
        highlight_boxes = [HighlightBox(**b) for b in raw_boxes]
        if highlight_boxes and estimated_page is None:
            estimated_page = highlight_boxes[0].page

        return FileContextResponse(
            file=rel_clean,
            line_start=resolved_start,
            line_end=resolved_end,
            lines=context_lines,
            estimated_page=estimated_page,
            section_title=section_title,
            pdf_available=(pdf_path_obj is not None),
            highlight_boxes=highlight_boxes,
        )

    @router.get(
        "/api/repos/{repo_id}/synctex/inverse",
        response_model=InverseSyncTexResponse,
    )
    def synctex_inverse(
        repo_id: str,
        request: Request,
        page: int = Query(..., ge=1),
        x: float = Query(...),
        y: float = Query(...),
        radius: int = Query(default=6, ge=0, le=50),
        selected_text: str = Query(default=""),
    ) -> InverseSyncTexResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)
        last_compile = store.get_latest_compile_report(repo_id)
        pdf_path_obj = find_existing_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        synctex_available = (
            find_synctex_file(
                Path(repo.path).expanduser().resolve(),
                main_tex=repo.main_tex,
                pdf_path=pdf_path_obj,
            )
            is not None
        )
        result = pdf_to_tex_location(
            repo_path=repo.path,
            page=page,
            x_pt=x,
            y_pt=y,
            pdf_path=pdf_path_obj,
            main_tex=repo.main_tex,
            context_radius=radius,
        )
        if result["found"]:
            return InverseSyncTexResponse(
                found=True,
                file=result["file"],
                line=result["line"],
                snippet=result["snippet"],
                section_title=result["section_title"],
                context_lines=[ContextLine(**cl) for cl in result["context_lines"]],
                box=HighlightBox(**result["box"]) if result["box"] else None,
                synctex_available=True,
                matched_by="synctex",
                reason=None,
            )

        if selected_text.strip():
            fallback = match_pdf_text_to_tex(
                repo.path,
                selected_text,
                main_tex=repo.main_tex,
                radius=radius,
            )
            if fallback is not None:
                return InverseSyncTexResponse(
                    found=True,
                    file=fallback["file"],
                    line=fallback["line"],
                    snippet=fallback["snippet"],
                    section_title=fallback["section_title"],
                    context_lines=[
                        ContextLine(**cl) for cl in fallback["context_lines"]
                    ],
                    box=None,
                    synctex_available=synctex_available,
                    matched_by="text_fallback",
                    reason=None,
                )

        return InverseSyncTexResponse(
            found=False,
            file=None,
            line=None,
            snippet=None,
            section_title=None,
            context_lines=[],
            box=None,
            synctex_available=synctex_available,
            matched_by=None,
            reason="no_synctex" if not synctex_available else "outside_repo",
        )

    @router.get(
        "/api/repos/{repo_id}/synctex/inverse-box",
        response_model=InverseSyncTexBoxResponse,
    )
    def synctex_inverse_box(
        repo_id: str,
        request: Request,
        page: int = Query(..., ge=1),
        x1: float = Query(...),
        y1: float = Query(...),
        x2: float = Query(...),
        y2: float = Query(...),
        radius: int = Query(default=6, ge=0, le=50),
        selected_text: str = Query(default=""),
    ) -> InverseSyncTexBoxResponse:
        ctx.assert_repo_role(request, repo_id, "commenter")
        store, repo = ctx.require_repo(repo_id)
        last_compile = store.get_latest_compile_report(repo_id)
        pdf_path_obj = find_existing_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        synctex_available = (
            find_synctex_file(
                Path(repo.path).expanduser().resolve(),
                main_tex=repo.main_tex,
                pdf_path=pdf_path_obj,
            )
            is not None
        )
        result = pdf_box_to_tex_range(
            repo_path=repo.path,
            page=page,
            x1=x1,
            y1=y1,
            x2=x2,
            y2=y2,
            pdf_path=pdf_path_obj,
            main_tex=repo.main_tex,
            radius=radius,
        )
        drawn_box = HighlightBox(**result["box"]) if result["box"] else None
        if result["found"]:
            return InverseSyncTexBoxResponse(
                found=True,
                file=result["file"],
                line_start=result["line_start"],
                line_end=result["line_end"],
                snippet=result["snippet"],
                section_title=result["section_title"],
                context_lines=[ContextLine(**cl) for cl in result["context_lines"]],
                box=drawn_box,
                synctex_available=True,
                matched_by="synctex",
                reason=None,
            )

        if selected_text.strip():
            fallback = match_pdf_text_to_tex(
                repo.path,
                selected_text,
                main_tex=repo.main_tex,
                radius=radius,
            )
            if fallback is not None:
                return InverseSyncTexBoxResponse(
                    found=True,
                    file=fallback["file"],
                    line_start=fallback["line_start"],
                    line_end=fallback["line_end"],
                    snippet=fallback["snippet"],
                    section_title=fallback["section_title"],
                    context_lines=[
                        ContextLine(**cl) for cl in fallback["context_lines"]
                    ],
                    box=drawn_box,
                    synctex_available=synctex_available,
                    matched_by="text_fallback",
                    reason=None,
                )

        return InverseSyncTexBoxResponse(
            found=False,
            file=None,
            line_start=None,
            line_end=None,
            snippet=None,
            section_title=None,
            context_lines=[],
            box=drawn_box,
            synctex_available=synctex_available,
            matched_by=None,
            reason="no_synctex" if not synctex_available else "outside_repo",
        )

    @router.get("/api/repos/{repo_id}/symbols")
    def get_repo_symbols(repo_id: str, request: Request) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        return extract_repo_symbols(repo.path, main_tex=repo.main_tex)

    @router.get("/api/repos/{repo_id}/outline")
    def get_repo_outline(repo_id: str, request: Request) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        _, repo = ctx.require_repo(repo_id)
        return extract_document_outline(repo.path, main_tex=repo.main_tex)

    # --- One-Click arXiv / DOI / DBLP Citation Lookup & BibTeX Insert ---

    @router.get("/api/repos/{repo_id}/citations/search")
    def search_citations_endpoint(
        repo_id: str,
        request: Request,
        q: str = Query(..., min_length=1),
        limit: int = Query(default=8, ge=1, le=20),
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "commenter")
        ctx.require_repo(repo_id)
        return lookup_citations(q, limit=limit)

    @router.post("/api/repos/{repo_id}/citations/insert")
    def insert_citation_endpoint(
        repo_id: str,
        body: CitationInsertRequest,
        request: Request,
    ) -> dict[str, Any]:
        ctx.assert_repo_role(request, repo_id, "editor")
        _, repo = ctx.require_repo(repo_id)
        target_bib = (body.bib_file or repo.bib_file or "references.bib").strip()
        rel_posix, target_path = resolve_safe_source_path(repo, target_bib)
        if not rel_posix.lower().endswith(".bib"):
            raise HTTPException(
                status_code=400, detail="Citation target must be a .bib file."
            )
        with ctx.repo_write_lock(repo_id):
            ctx.flush_collab_repo(repo_id)
            try:
                res = append_bibtex_entry(target_path, body.bibtex, cite_key=body.key)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

            if res["added"]:
                atomic_write_utf8(target_path, res["content"])
                ctx.sync_file_to_collab(repo_id, rel_posix, res["content"])
        if res["added"]:
            ctx.broadcast_workspace_event(
                repo_id,
                "workspace_mutated",
                {"reason": "citation_inserted", "file": rel_posix, "key": res["key"]},
            )
        return {
            "added": res["added"],
            "duplicate": res["duplicate"],
            "key": res["key"],
            "bib_file": rel_posix,
            "cite_snippet": res["cite_snippet"],
        }

    return router
