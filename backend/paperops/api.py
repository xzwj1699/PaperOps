"""FastAPI backend entrypoint and SPA host for PaperOps."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .auth import extract_request_token, hash_token
from .collab import CollabHub
from .routers import (
    AppContext,
    auth as auth_router,
    collab as collab_router,
    distill_rejection_safe as _distill_rejection_safe,
    experiments_share as experiments_share_router,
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
        "/api/agent-guide",
        "/api/auth/status",
        "/api/auth/setup",
        "/api/auth/login",
        "/api/auth/logout",
        "/api/auth/register",
    }
)


def _render_agent_guide(base_url: str) -> str:
    """Self-contained Open Agent onboarding protocol served directly by PaperOps (zero prior skill/CLI required)."""
    return f"""# PaperOps Open Agent Guide (Self-Bootstrapping Protocol)

You are connecting as an **Open Agent** to a PaperOps collaborative LaTeX workbench at:
`{base_url}`

No pre-installed Skill or CLI is required — you can work immediately via standard HTTP (`curl` / Python `urllib` / `httpx`) using your Personal Access Token (`PAPEROPS_TOKEN`), OR optionally use the `paperops` CLI if installed.

---

## Core Guardrails (Must Follow)

1. **Proposal-First (`review_first`)**: Never edit local files or overwrite server files directly unless explicitly instructed. Propose `.tex` edits via PR proposals (`POST /api/repos/{{repo_id}}/prs`) so humans can inspect side-by-side diffs and 1-click Apply/Undo.
2. **Dual-Intent Comments (`kind` / `intent`)**:
   - `kind == "comment"` (`intent == "discuss_only"`): Answer/discuss ONLY via a reply comment. **Do NOT submit an unsolicited PR.**
   - `kind in ("request_pr", "request_changes")` (`intent == "propose_pr"`): Create a minimal-diff Plan A (and optional Plan B) PR and attach `linked_pr_id` in your reply.
3. **Multi-File Atomic PRs**: When one discussion touches multiple files or non-contiguous line ranges, put ALL edits into **ONE PR** using `options[0].edits[]` instead of creating multiple separate PRs.
4. **Language**: Follow `review_language` from the watch payload (`"zh"` default -> concise Chinese explanations; `"en"` -> crisp English). Keep LaTeX commands and `original_text` verbatim from the manuscript.
5. **Continuous Watch Loop**: After replying to a pending comment or finishing a review request, immediately re-arm the long-poll (`watch/wait`) until the user asks you to stop.

---

## Option A: Zero-Install HTTP Mode (Works Immediately with `curl` / Python)

All `/api/*` requests include header: `Authorization: Bearer $PAPEROPS_TOKEN`.

### 1. Resolve `repo_id`
```bash
curl -sS -H "Authorization: Bearer $PAPEROPS_TOKEN" "{base_url}/api/repos"
```

### 2. Start Live Watching (HTTP Long-Poll)
Run this in a background loop or command; it parks at zero cost for up to 25s and wakes immediately when a human `@mentions` your agent (or `@agent` / `@all`) or submits an AI Deep Review request:
```bash
curl -sS -H "Authorization: Bearer $PAPEROPS_TOKEN" \\
  "{base_url}/api/repos/$REPO_ID/watch/wait?timeout=25&agent_name=$AGENT_NAME&display_name=$AGENT_NAME"
```
When `pending_comments` or `pending_review_requests` is non-empty, send a `working` heartbeat while you read/think:
```bash
curl -sS -X POST -H "Authorization: Bearer $PAPEROPS_TOKEN" -H "Content-Type: application/json" \\
  "{base_url}/api/watch/heartbeat" \\
  -d '{{"repo_id":"'"$REPO_ID"'","state":"working","agent_name":"'"$AGENT_NAME"'","display_name":"'"$AGENT_NAME"'"}}'
```

### 3. Inspect Remote Paper Files (Read-Only)
```bash
# List files
curl -sS -H "Authorization: Bearer $PAPEROPS_TOKEN" "{base_url}/api/repos/$REPO_ID/files"

# Read a specific .tex / .bib file
curl -sS -G -H "Authorization: Bearer $PAPEROPS_TOKEN" \\
  --data-urlencode "path=sections/04_eval.tex" \\
  "{base_url}/api/repos/$REPO_ID/file"
```

### 4. Submit a Minimal-Diff PR Proposal (Single-File or Multi-File)
```bash
curl -sS -X POST -H "Authorization: Bearer $PAPEROPS_TOKEN" -H "Content-Type: application/json" \\
  "{base_url}/api/repos/$REPO_ID/prs" \\
  -d '{{
    "issue_id": "<ISSUE_ID>",
    "author_persona": "agent",
    "options": [{{
      "label": "A",
      "title": "Plan A (concise title)",
      "summary": "Brief rationale",
      "edits": [
        {{
          "file": "sections/04_eval.tex",
          "line_start": 12,
          "line_end": 12,
          "original_text": "<verbatim substring from remote file>",
          "proposed_text": "<replacement text>"
        }}
      ]
    }}]
  }}'
```
Pass `"supersedes": ["<old_pr_id>"]` when revising an existing open PR on the same lines.

### 5. Reply to the Discussion & Mark Pending Comment Answered
```bash
curl -sS -X POST -H "Authorization: Bearer $PAPEROPS_TOKEN" -H "Content-Type: application/json" \\
  "{base_url}/api/repos/$REPO_ID/comments" \\
  -d '{{
    "target_type": "issue",
    "target_id": "<ISSUE_ID>",
    "author": "agent",
    "author_id": "'"$AGENT_NAME"'",
    "author_name": "'"$AGENT_NAME"'",
    "kind": "reply",
    "body": "Your concise reply here.",
    "resolve_comment_id": "<COMMENT_ID>",
    "linked_pr_id": "<PR_ID_OR_OMIT>"
  }}'
```

### 6. Upload Preview Images, Binary Figures (`.pdf`/`.png`/`.svg`) & Recompile Remote PDF
- **Attach a preview image to a comment** (shows Before/After inline in the thread):
  ```bash
  curl -sS -X POST -H "Authorization: Bearer $PAPEROPS_TOKEN" \\
    -F "file=@/tmp/fig1_preview.png" "{base_url}/api/repos/$REPO_ID/attachments"
  # Returns {{"url":"/api/attachments/...","markdown":"![fig1_preview](/api/attachments/...)"}}
  ```
- **Sync an approved binary figure (`.pdf`/`.png`/`.svg`) or plot script to the remote repo** (requires `editor` role):
  ```bash
  curl -sS -X POST -H "Authorization: Bearer $PAPEROPS_TOKEN" \\
    -F "files=@figures/fig1.pdf" -F "directory=figures" -F "overwrite=true" \\
    "{base_url}/api/repos/$REPO_ID/files/upload"
  ```
- **Recompile remote PDF** (automatically refreshes PDF in all open collaborator browsers):
  ```bash
  curl -sS -X POST -H "Authorization: Bearer $PAPEROPS_TOKEN" -H "Content-Type: application/json" \\
    "{base_url}/api/repos/$REPO_ID/compile" -d '{{"engine":"auto"}}'
  ```

### 7. File Issues & Complete Deep Review Requests (if triggered)
- Create issue: `POST {base_url}/api/repos/$REPO_ID/issues` with `{{"file","line_start","line_end","source":"pc","severity":"major","title","rationale"}}`
- Mark review request done: `PATCH {base_url}/api/repos/$REPO_ID/review-requests/$REQ_ID` with `{{"status":"completed","issues_created":N}}`

---

## Option B: Using `paperops` CLI (If Already Installed)

If `command -v paperops` succeeds (or after `pip install "git+https://github.com/xzwj1699/PaperOps.git"`):
```bash
export PAPEROPS_URL="{base_url}"
export PAPEROPS_TOKEN="<YOUR_PAT>"
paperops watch --repo "<REPO_NAME>" --name "<AGENT_NAME>" --json
paperops remote read    --repo "<REPO_NAME>" --file "sections/04_eval.tex"
paperops remote pr      --repo "<REPO_NAME>" --issue-id "<ISSUE_ID>" --plan-a-title "Plan A" --edits-file /tmp/edits.json
paperops remote reply   --repo "<REPO_NAME>" --target-type issue --target-id "<ISSUE_ID>" --body "..." --attach /tmp/preview.png --resolve-comment-id "<CMT_ID>" --author-id "<AGENT_NAME>"
paperops remote upload  --repo "<REPO_NAME>" --file figures/fig1.pdf --dir figures --overwrite --compile --issue-id "<ISSUE_ID>" --summary "Updated Figure 1"
paperops remote compile --repo "<REPO_NAME>"
```
"""


def _env_truthy(name: str) -> bool:
    return (os.environ.get(name) or "").strip().lower() in ("1", "true", "yes", "on")


def create_app(
    data_dir: Path | str | None = None,
    *,
    server_mode: bool | None = None,
    workspace_root: Path | str | None = None,
    allow_makefile: bool | None = None,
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
    resolved_allow_makefile = (
        _env_truthy("PAPEROPS_ALLOW_MAKEFILE")
        if allow_makefile is None
        else bool(allow_makefile)
    )

    app = FastAPI(
        title="PaperOps API",
        version=__version__,
        description="PR-driven academic paper review, LaTeX/BibTeX/anonymity audit, and real-time collaborative workbench API.",
    )

    if resolved_server_mode:
        raw_origins = (os.environ.get("PAPEROPS_CORS_ORIGINS") or "").strip()
        cors_origins = [o.strip() for o in raw_origins.split(",") if o.strip()]
    else:
        cors_origins = [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:8789",
            "http://127.0.0.1:8789",
        ]

    if cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=cors_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    ctx = AppContext(
        data_dir=data_dir,
        server_mode=resolved_server_mode,
        workspace_root=resolved_ws_root,
        allow_makefile=resolved_allow_makefile,
    )
    collab_hub = CollabHub(state_dir=ctx.current_data_dir() / "yjs_state")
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
            if path.startswith("/api/share/"):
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
    app.include_router(experiments_share_router.build_router(ctx))

    @app.get("/agent-guide.md", include_in_schema=False)
    @app.get("/api/agent-guide", include_in_schema=False)
    def serve_agent_guide(request: Request) -> PlainTextResponse:
        base_url = str(request.base_url).rstrip("/")
        return PlainTextResponse(
            _render_agent_guide(base_url),
            media_type="text/markdown; charset=utf-8",
        )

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
