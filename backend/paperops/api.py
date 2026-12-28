"""FastAPI backend entrypoint and SPA host for PaperOps."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .auth import extract_request_token, hash_token
from .collab import CollabHub
from .routers import (
    AppContext,
    auth as auth_router,
    collab as collab_router,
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

_PUBLIC_API_PATHS = frozenset(
    {
        "/api/health",
        "/api/auth/status",
        "/api/auth/setup",
        "/api/auth/login",
        "/api/auth/logout",
        "/api/auth/register",
    }
)


def _env_truthy(name: str) -> bool:
    return (os.environ.get(name) or "").strip().lower() in ("1", "true", "yes", "on")


def create_app(
    data_dir: Path | str | None = None,
    *,
    server_mode: bool | None = None,
    workspace_root: Path | str | None = None,
) -> FastAPI:
    """Create and configure the PaperOps FastAPI application."""
    resolved_server_mode = (
        _env_truthy("PAPEROPS_SERVER_MODE") if server_mode is None else bool(server_mode)
    )
    resolved_ws_root = (
        workspace_root
        if workspace_root is not None
        else (os.environ.get("PAPEROPS_WORKSPACE_ROOT") or None)
    )

    app = FastAPI(
        title="PaperOps API",
        version=__version__,
        description="PR-driven academic paper review, LaTeX/BibTeX/anonymity audit, and real-time collaborative workbench API.",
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

    ctx = AppContext(
        data_dir=data_dir,
        server_mode=resolved_server_mode,
        workspace_root=resolved_ws_root,
    )
    collab_hub = CollabHub()
    ctx.collab_hub = collab_hub
    app.state.ctx = ctx
    app.state.collab_hub = collab_hub

    if ctx.server_mode:

        @app.middleware("http")
        async def server_mode_auth_middleware(request: Request, call_next: Any) -> Any:
            path = request.url.path
            if not path.startswith("/api/"):
                return await call_next(request)
            if request.method == "OPTIONS":
                return await call_next(request)
            if path in _PUBLIC_API_PATHS:
                return await call_next(request)
            if request.method == "GET" and path.startswith("/api/auth/invites/"):
                return await call_next(request)

            raw_tok = extract_request_token(request)
            if not raw_tok:
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Authentication required."},
                )
            user = ctx.store().resolve_user_by_token_hash(hash_token(raw_tok))
            if user is None:
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Invalid or expired session token."},
                )
            request.state.user = user
            return await call_next(request)

    app.include_router(auth_router.build_router(ctx))
    app.include_router(collab_router.build_router(ctx, collab_hub))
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
