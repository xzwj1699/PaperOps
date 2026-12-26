"""FastAPI backend entrypoint and SPA host for PaperOps."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .routers import (
    AppContext,
    distill_rejection_safe as _distill_rejection_safe,
    files as files_router,
    git_export as git_export_router,
    latex as latex_router,
    personas_rules as personas_rules_router,
    repos as repos_router,
    reviews as reviews_router,
    run_audits_safe as _run_audits_safe,
)

__all__ = [
    "AppContext",
    "_distill_rejection_safe",
    "_run_audits_safe",
    "app",
    "create_app",
]


def create_app(data_dir: Path | str | None = None) -> FastAPI:
    """Create and configure the PaperOps FastAPI application."""
    app = FastAPI(
        title="PaperOps API",
        version=__version__,
        description="PR-driven academic paper review, LaTeX/BibTeX/anonymity audit, and taste distillation API.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:8789",
            "http://127.0.0.1:8789",
        ],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    ctx = AppContext(data_dir=data_dir)
    app.include_router(repos_router.build_router(ctx))
    app.include_router(files_router.build_router(ctx))
    app.include_router(latex_router.build_router(ctx))
    app.include_router(reviews_router.build_router(ctx))
    app.include_router(git_export_router.build_router(ctx))
    app.include_router(personas_rules_router.build_router(ctx))

    # --- Static Frontend SPA (dev frontend/dist -> packaged _web_dist) ---

    dev_frontend_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    pkg_frontend_dist = Path(__file__).resolve().parent / "_web_dist"
    frontend_dist = (
        dev_frontend_dist
        if (dev_frontend_dist / "index.html").is_file()
        else pkg_frontend_dist
    )
    assets_dir = frontend_dist / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str) -> Any:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        if frontend_dist.is_dir():
            candidate = (frontend_dist / full_path).resolve()
            try:
                candidate.relative_to(frontend_dist.resolve())
                if candidate.is_file():
                    return FileResponse(str(candidate))
            except ValueError:
                pass
            index_html = frontend_dist / "index.html"
            if index_html.is_file():
                return FileResponse(str(index_html))
        return {
            "service": "PaperOps",
            "version": __version__,
            "message": "Frontend build not found. Run 'cd frontend && npm run build' or access /api/health.",
        }

    return app


app = create_app()
