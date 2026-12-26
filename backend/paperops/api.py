"""FastAPI backend server and SPA host for PaperOps."""

from __future__ import annotations

import asyncio
import hashlib
import io
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any, Literal

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .asset_manager import (
    AssetConflictError,
    AssetError,
    AssetNotFoundError,
    AssetTooLargeError,
    create_repo_folder,
    delete_repo_file,
    rename_repo_file,
    save_uploaded_files,
)
from .exporter import build_submission_zip, preview_submission_export
from .git_history import (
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
from .latex_compiler import (
    compile_repo,
    discover_tex_environment,
    estimate_pdf_page,
    extract_document_outline,
    extract_repo_symbols,
    extract_section_title_for_line,
    find_existing_artifacts,
    find_existing_pdf,
    open_local_pdf,
    parse_compile_diagnostics,
    pdf_box_to_tex_range,
    pdf_to_tex_location,
    tex_to_pdf_boxes,
)
from .llm_runner import (
    auto_archive_when_idle,
    build_agent_prompt,
    build_batch_inbox_prompt,
    dispatch_antigravity_conversation,
    get_agent_mode,
    is_antigravity_connected,
    is_llm_configured,
)
from .models import (
    AgentPromptRequest,
    AgentStatusResponse,
    ChangeCreateRequest,
    ChangeReceipt,
    CommentCreateRequest,
    CommentCreateResponse,
    CommentPatchRequest,
    CommentSummaryEntry,
    CompileReport,
    CompileRequest,
    ContextLine,
    DismissByRuleRequest,
    DismissByRuleResponse,
    DispatchPendingRequest,
    DistillRejectionRequest,
    ExportZipRequest,
    FileContextResponse,
    FileCreateRequest,
    FileMkdirRequest,
    FileRenameRequest,
    FileSaveRequest,
    GitInitRequest,
    GitMilestoneRequest,
    GitRestoreRequest,
    HighlightBox,
    InverseSyncTexBoxResponse,
    InverseSyncTexResponse,
    Issue,
    IssueCreateRequest,
    IssuePatchRequest,
    OverviewStats,
    PROption,
    PRApplyRequest,
    PRBatchApplyRequest,
    PRBatchDismissRequest,
    PRCreateRequest,
    PRProposal,
    PRRejectRequest,
    PaperOpsSettings,
    PaperRepo,
    PersonaCreateRequest,
    PersonaImportRequest,
    PersonaPatchRequest,
    RepoCreateRequest,
    RepoOverviewResponse,
    RepoScaffoldRequest,
    ReviewComment,
    ReviewRequest,
    ReviewRequestCreate,
    ReviewRequestPatch,
    ReviewerPersona,
    RuleCreateRequest,
    RulePatchRequest,
    SectionState,
    SectionUpdateRequest,
    SettingsPatchRequest,
    StyleRule,
    WatcherHeartbeatRequest,
    WatcherState,
    new_id,
)
from .patcher import (
    GuardBlockedError,
    PatchConflictError,
    PatchNotFoundError,
    apply_pr,
    compute_unified_diff,
    evaluate_pr_protection,
    record_change_receipt,
    revert_change_receipt,
    revert_pr,
)
from .personas import (
    BuiltinPersonaProtectedError,
    PersonaError,
    create_persona,
    delete_persona,
    export_persona,
    import_persona,
    list_personas,
    resolve_persona_prompts,
    update_persona,
)
from .rules import (
    ALLOWED_IMAGE_EXTENSIONS,
    IMAGE_MEDIA_TYPES,
    delete_rule,
    get_allowed_image_roots,
    get_data_dir,
    is_within_allowed_roots,
    load_all_rules,
    load_settings,
    patch_rule,
    save_settings,
    upsert_rule,
)
from .store import PaperOpsStore, list_repo_source_files
from .templates import (
    ScaffoldConflictError,
    ScaffoldError,
    UnknownTemplateError,
    list_templates,
    scaffold_paper_repo,
)


def _run_audits_safe(
    repo: PaperRepo, rules: list[StyleRule], check_dblp: bool = False
) -> list[dict[str, Any]]:
    try:
        from .auditors import run_all_audits
    except ImportError as exc:
        raise HTTPException(
            status_code=501,
            detail=f"Auditors module not available: {exc}",
        ) from exc
    return run_all_audits(repo, rules, check_dblp=check_dblp)


def _distill_rejection_safe(
    reason: str, snippet: str = "", scope: str = "personal"
) -> StyleRule:
    try:
        from .distiller import distill_from_rejection

        return distill_from_rejection(reason=reason, snippet=snippet, scope=scope)
    except ImportError:
        clean_reason = reason.strip() or "Custom writing rule from PR rejection"
        return StyleRule(
            id=new_id("rule"),
            scope="advisor" if scope == "advisor" else "personal",
            category="custom",
            pattern=clean_reason[:80],
            description=clean_reason,
            severity="minor",
            enabled=True,
            source_note="distilled:rejection_fallback",
        )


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

    def _current_data_dir() -> Path:
        return get_data_dir(data_dir)

    def _store() -> PaperOpsStore:
        return PaperOpsStore(data_dir=_current_data_dir())

    # --- Live Single-Conversation Watcher State (per-repo & global "*") ---
    _WATCHER_TTL_SECONDS = 180.0
    _watcher_lock = threading.Lock()
    _watcher_last_seen: dict[str, float] = {}
    _watcher_state: dict[str, WatcherState] = {}
    _watch_waiters: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Event]]] = {}
    _background_tasks: set[asyncio.Task[Any]] = set()

    def _is_watcher_connected(repo_id: str | None = None) -> tuple[bool, WatcherState]:
        now = time.time()
        keys_to_check: list[str] = []
        if repo_id and repo_id != "*":
            keys_to_check.append(repo_id)
        keys_to_check.append("*")

        with _watcher_lock:
            for key in keys_to_check:
                ts = _watcher_last_seen.get(key)
                state = _watcher_state.get(key, "offline")
                if ts is not None and state != "offline" and (now - ts) <= _WATCHER_TTL_SECONDS:
                    return True, state

            if not repo_id:
                for key, ts in list(_watcher_last_seen.items()):
                    state = _watcher_state.get(key, "offline")
                    if state != "offline" and (now - ts) <= _WATCHER_TTL_SECONDS:
                        return True, state

        return False, "offline"

    def _notify_watchers(repo_id: str) -> None:
        with _watcher_lock:
            snapshot: list[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = []
            for key in (repo_id, "*"):
                snapshot.extend(_watch_waiters.get(key, ()))
        for loop, ev in snapshot:
            try:
                loop.call_soon_threadsafe(ev.set)
            except RuntimeError:
                pass

    def _enrich_pending_comments(
        store: PaperOpsStore, repo_id: str
    ) -> list[dict[str, Any]]:
        if repo_id == "*":
            repos = store.list_repos()
        else:
            single = store.get_repo(repo_id)
            repos = [single] if single is not None else []

        enriched: list[dict[str, Any]] = []
        for r in repos:
            pending = store.list_comments(repo_id=r.id, status="pending")
            for c in pending:
                item = c.model_dump(mode="json")
                item["repo_name"] = r.name
                item["repo_path"] = r.path
                item["target_title"] = None
                item["target_file"] = None
                item["target_line_start"] = None
                item["target_line_end"] = None
                item["target_status"] = None
                if c.target_type == "issue":
                    iss = store.get_issue(c.target_id)
                    if iss:
                        item["target_title"] = iss.title
                        item["target_file"] = iss.file
                        item["target_line_start"] = iss.line_start
                        item["target_line_end"] = iss.line_end
                        item["target_status"] = iss.status
                else:
                    proposal = store.get_pr(c.target_id)
                    if proposal:
                        first_title = (
                            proposal.options[0].title
                            if proposal.options
                            else f"PR {proposal.id}"
                        )
                        item["target_title"] = first_title
                        item["target_file"] = proposal.file
                        item["target_line_start"] = proposal.line_start
                        item["target_line_end"] = proposal.line_end
                        item["target_status"] = proposal.status
                enriched.append(item)
        return enriched

    def _enrich_pending_review_requests(
        store: PaperOpsStore, repo_id: str
    ) -> list[dict[str, Any]]:
        if repo_id == "*":
            repos = store.list_repos()
        else:
            single = store.get_repo(repo_id)
            repos = [single] if single is not None else []

        enriched: list[dict[str, Any]] = []
        for r in repos:
            pending = store.list_review_requests(repo_id=r.id, status="pending")
            for req in pending:
                item = req.model_dump(mode="json")
                item["repo_name"] = r.name
                item["repo_path"] = r.path
                item["persona_prompts"] = resolve_persona_prompts(
                    req.personas,
                    data_dir=_current_data_dir(),
                    repo_path=r.path,
                )
                enriched.append(item)
        return enriched

    def _build_watch_payload(
        watch_key: str,
        comments: list[dict[str, Any]],
        review_requests: list[dict[str, Any]],
    ) -> dict[str, Any]:
        settings = load_settings(_current_data_dir())
        if comments:
            event = "pending_comments"
            resolved_repo = comments[0]["repo_id"] if watch_key == "*" else watch_key
        elif review_requests:
            event = "review_request"
            resolved_repo = (
                review_requests[0]["repo_id"] if watch_key == "*" else watch_key
            )
        else:
            event = "heartbeat"
            resolved_repo = watch_key
        return {
            "event": event,
            "repo_id": resolved_repo,
            "review_language": settings.review_language,
            "comments": comments,
            "review_requests": review_requests,
        }

    async def _wait_for_pending(
        watch_key: str, timeout: float
    ) -> dict[str, Any]:
        clamped = max(0.05, min(60.0, float(timeout)))
        with _watcher_lock:
            _watcher_last_seen[watch_key] = time.time()
            _watcher_state[watch_key] = "listening"

        store = _store()
        immediate_comments = _enrich_pending_comments(store, watch_key)
        immediate_reviews = _enrich_pending_review_requests(store, watch_key)
        if immediate_comments or immediate_reviews:
            with _watcher_lock:
                _watcher_last_seen[watch_key] = time.time()
                _watcher_state[watch_key] = "working"
            return _build_watch_payload(watch_key, immediate_comments, immediate_reviews)

        loop = asyncio.get_running_loop()
        ev = asyncio.Event()
        entry = (loop, ev)
        with _watcher_lock:
            _watch_waiters.setdefault(watch_key, set()).add(entry)
        try:
            # Double-check after registering to eliminate lost-wakeup race
            s2 = _store()
            after_comments = _enrich_pending_comments(s2, watch_key)
            after_reviews = _enrich_pending_review_requests(s2, watch_key)
            if after_comments or after_reviews:
                with _watcher_lock:
                    _watcher_last_seen[watch_key] = time.time()
                    _watcher_state[watch_key] = "working"
                return _build_watch_payload(watch_key, after_comments, after_reviews)

            try:
                await asyncio.wait_for(ev.wait(), timeout=clamped)
            except asyncio.TimeoutError:
                with _watcher_lock:
                    _watcher_last_seen[watch_key] = time.time()
                    _watcher_state[watch_key] = "listening"
                return _build_watch_payload(watch_key, [], [])

            s3 = _store()
            woken_comments = _enrich_pending_comments(s3, watch_key)
            woken_reviews = _enrich_pending_review_requests(s3, watch_key)
            if woken_comments or woken_reviews:
                with _watcher_lock:
                    _watcher_last_seen[watch_key] = time.time()
                    _watcher_state[watch_key] = "working"
                return _build_watch_payload(watch_key, woken_comments, woken_reviews)
            with _watcher_lock:
                _watcher_last_seen[watch_key] = time.time()
                _watcher_state[watch_key] = "listening"
            return _build_watch_payload(watch_key, [], [])
        finally:
            with _watcher_lock:
                waiter_set = _watch_waiters.get(watch_key)
                if waiter_set is not None:
                    waiter_set.discard(entry)
                    if not waiter_set:
                        _watch_waiters.pop(watch_key, None)

    # --- Health ---

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "version": __version__,
            "llm_configured": is_llm_configured(),
        }

    # --- Repos ---

    @app.get("/api/repos", response_model=list[PaperRepo])
    def list_repos() -> list[PaperRepo]:
        return _store().list_repos()

    @app.post("/api/repos", response_model=PaperRepo)
    def create_repo(body: RepoCreateRequest) -> PaperRepo:
        repo_path = Path(body.path).expanduser()
        if not repo_path.is_dir():
            raise HTTPException(
                status_code=400, detail=f"Repository directory does not exist: {body.path}"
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
        return _store().create_repo(repo)

    @app.get("/api/templates")
    def get_templates() -> list[dict[str, Any]]:
        return list_templates()

    @app.post("/api/repos/create")
    def scaffold_repo_endpoint(body: RepoScaffoldRequest) -> dict[str, Any]:
        store = _store()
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
                data_dir=_current_data_dir(),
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

    @app.delete("/api/repos/{repo_id}")
    def remove_repo(repo_id: str) -> dict[str, Any]:
        deleted = _store().delete_repo(repo_id)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return {"deleted": True, "repo_id": repo_id}

    @app.get("/api/repos/{repo_id}/files")
    def list_repo_files(repo_id: str) -> dict[str, list[str]]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return list_repo_source_files(Path(repo.path), main_tex=repo.main_tex)

    @app.get("/api/repos/{repo_id}/symbols")
    def get_repo_symbols(repo_id: str) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return extract_repo_symbols(repo.path, main_tex=repo.main_tex)

    @app.get("/api/repos/{repo_id}/outline")
    def get_repo_outline(repo_id: str) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return extract_document_outline(repo.path, main_tex=repo.main_tex)

    @app.post("/api/repos/{repo_id}/files/upload")
    async def upload_repo_files(
        repo_id: str,
        files: list[UploadFile] = File(...),
        directory: str = Form(default=""),
        overwrite: bool = Form(default=False),
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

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
        return {"uploaded": uploaded}

    @app.post("/api/repos/{repo_id}/files/rename")
    def rename_repo_file_endpoint(
        repo_id: str, body: FileRenameRequest
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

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

        if (
            result["old_path"].lower().endswith(".tex")
            or result["new_path"].lower().endswith(".tex")
        ):
            store.sync_sections(repo)
        return result

    @app.delete("/api/repos/{repo_id}/files")
    def delete_repo_file_endpoint(
        repo_id: str,
        path: str = Query(..., min_length=1),
    ) -> dict[str, str]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        try:
            deleted = delete_repo_file(
                repo_path=repo.path, rel_path=path, main_tex=repo.main_tex
            )
        except AssetNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except AssetError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if deleted.lower().endswith(".tex"):
            store.sync_sections(repo)
        return {"deleted": deleted}

    @app.post("/api/repos/{repo_id}/files/mkdir")
    def mkdir_repo_folder_endpoint(
        repo_id: str, body: FileMkdirRequest
    ) -> dict[str, str]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        try:
            created = create_repo_folder(repo_path=repo.path, rel_path=body.path)
        except AssetConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except AssetError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"created": created}

    # --- Visual Git History Timeline & Milestones ---

    @app.get("/api/repos/{repo_id}/git/history")
    def repo_git_history(
        repo_id: str,
        limit: int = Query(default=40, ge=1, le=200),
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return get_git_history(repo.path, limit=limit)

    @app.get("/api/repos/{repo_id}/git/commit/{commit_hash}")
    def repo_git_commit(repo_id: str, commit_hash: str) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        try:
            return get_git_commit(repo.path, commit_hash)
        except GitNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except GitHistoryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/repos/{repo_id}/git/diff")
    def repo_git_diff(
        repo_id: str,
        commit: str = Query(..., min_length=4),
        path: str = Query(..., min_length=1),
        compare_to: str = Query(default="parent"),
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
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

    @app.post("/api/repos/{repo_id}/git/restore")
    def repo_git_restore(
        repo_id: str, body: GitRestoreRequest
    ) -> dict[str, str]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        try:
            res = restore_git_file(
                repo_path=repo.path,
                commit_hash=body.commit,
                rel_path=body.path,
            )
        except GitNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except GitHistoryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if res["restored"].lower().endswith(".tex"):
            store.sync_sections(repo)
        return res

    @app.post("/api/repos/{repo_id}/git/milestone")
    def repo_git_milestone(
        repo_id: str, body: GitMilestoneRequest
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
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

    @app.post("/api/repos/{repo_id}/git/init")
    def repo_git_init(
        repo_id: str, body: GitInitRequest | None = None
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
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

    @app.get("/api/repos/{repo_id}/export/preview")
    def repo_export_preview(
        repo_id: str,
        strip_comments: bool = Query(default=False),
        include_bbl: bool = Query(default=True),
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return preview_submission_export(
            repo_path=repo.path,
            main_tex=repo.main_tex,
            strip_comments=strip_comments,
            include_bbl=include_bbl,
        )

    @app.post("/api/repos/{repo_id}/export/zip")
    def repo_export_zip(
        repo_id: str, body: ExportZipRequest | None = None
    ) -> StreamingResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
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

    @app.get("/api/repos/{repo_id}/search")
    def search_repo_files(
        repo_id: str,
        q: str = Query(default=""),
        case_sensitive: bool = Query(default=False),
        regex: bool = Query(default=False),
        limit: int = Query(default=200, ge=1, le=2000),
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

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
                if st.st_size > _MAX_SOURCE_FILE_BYTES:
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

    _MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024
    _WRITABLE_SOURCE_EXTS = frozenset({".tex", ".bib", ".sty", ".cls", ".bst", ".txt", ".md"})

    def _resolve_safe_source_path(repo: PaperRepo, rel_path: str) -> tuple[str, Path]:
        cleaned = rel_path.strip()
        if not cleaned or cleaned.startswith("/") or cleaned.startswith("\\"):
            raise HTTPException(
                status_code=400, detail=f"Invalid relative file path: {rel_path}"
            )
        repo_root = Path(repo.path).expanduser().resolve()
        candidate = (repo_root / cleaned).resolve()
        try:
            rel_posix = candidate.relative_to(repo_root).as_posix()
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail=f"Path escapes repository root: {rel_path}",
            ) from exc
        if rel_posix in ("", "."):
            raise HTTPException(status_code=400, detail="File path must name a file.")
        return rel_posix, candidate

    def _assert_writable_source_ext(rel_posix: str) -> None:
        p = Path(rel_posix)
        if p.name in ("Makefile", "makefile"):
            return
        if p.suffix.lower() not in _WRITABLE_SOURCE_EXTS:
            raise HTTPException(
                status_code=403,
                detail=f"File type not editable via PaperOps Write API: {p.suffix or p.name}",
            )

    def _atomic_write_utf8(target: Path, content: str) -> tuple[int, str]:
        encoded = content.encode("utf-8")
        if len(encoded) > _MAX_SOURCE_FILE_BYTES:
            raise HTTPException(
                status_code=413, detail="File content exceeds 2 MB limit."
            )
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb", dir=str(target.parent), prefix=".paperops_tmp_", delete=False
            ) as fh:
                tmp_path = fh.name
                fh.write(encoded)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_path, target)
            tmp_path = None
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
        line_count = len(content.splitlines())
        sha256 = hashlib.sha256(encoded).hexdigest()
        return line_count, sha256

    @app.get("/api/repos/{repo_id}/file")
    def read_repo_file(
        repo_id: str,
        path: str = Query(..., min_length=1),
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        rel_posix, target = _resolve_safe_source_path(repo, path)
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"File not found: {rel_posix}")

        st = target.stat()
        if st.st_size > _MAX_SOURCE_FILE_BYTES:
            raise HTTPException(
                status_code=415, detail="File exceeds 2 MB editable text limit."
            )

        raw = target.read_bytes()
        if b"\x00" in raw:
            raise HTTPException(
                status_code=415, detail="Binary files cannot be opened in the text editor."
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

    @app.put("/api/repos/{repo_id}/file")
    def save_repo_file(repo_id: str, body: FileSaveRequest) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        rel_posix, target = _resolve_safe_source_path(repo, body.path)
        _assert_writable_source_ext(rel_posix)
        line_count, sha256 = _atomic_write_utf8(target, body.content)

        if rel_posix.endswith(".tex"):
            store.sync_sections(repo)

        compile_rep: CompileReport | None = None
        if body.compile_after:
            compile_rep = compile_repo(
                repo,
                check_only=False,
                engine="auto",
                data_dir=_current_data_dir(),
            )
            store.save_compile_report(compile_rep)
            compile_rep = compile_rep.model_copy(
                update={"tex_status": discover_tex_environment()}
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

    @app.post("/api/repos/{repo_id}/file/create")
    def create_repo_file(repo_id: str, body: FileCreateRequest) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        rel_posix, target = _resolve_safe_source_path(repo, body.path)
        _assert_writable_source_ext(rel_posix)
        if target.exists():
            raise HTTPException(
                status_code=409, detail=f"File already exists: {rel_posix}"
            )

        line_count, sha256 = _atomic_write_utf8(target, body.content)
        if rel_posix.endswith(".tex"):
            store.sync_sections(repo)

        return {
            "created": True,
            "path": rel_posix,
            "line_count": line_count,
            "sha256": sha256,
        }

    _ASSET_MEDIA_TYPES: dict[str, str] = {
        **IMAGE_MEDIA_TYPES,
        ".pdf": "application/pdf",
    }

    @app.get("/api/repos/{repo_id}/asset")
    def get_repo_asset(
        repo_id: str,
        path: str = Query(..., min_length=1),
    ) -> FileResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        rel_posix, target = _resolve_safe_source_path(repo, path)
        raw_ext = Path(rel_posix).suffix.lower()
        resolved_ext = target.suffix.lower()
        if raw_ext not in _ASSET_MEDIA_TYPES or resolved_ext not in _ASSET_MEDIA_TYPES:
            raise HTTPException(
                status_code=403,
                detail=f"Disallowed asset extension: {raw_ext or 'none'}",
            )
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"Asset not found: {rel_posix}")

        return FileResponse(
            str(target),
            media_type=_ASSET_MEDIA_TYPES[resolved_ext],
            headers={
                "Content-Disposition": "inline",
                "Cache-Control": "no-cache",
            },
        )

    @app.get("/api/repos/{repo_id}/overview", response_model=RepoOverviewResponse)
    def repo_overview(repo_id: str) -> RepoOverviewResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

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
                    log_text = existing_log.read_text(encoding="utf-8", errors="replace")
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

        # Enrich sections with separated thread vs check counts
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

    # --- Audit & Compile ---

    @app.post("/api/repos/{repo_id}/audit")
    def run_audit(
        repo_id: str,
        check_dblp: bool = Query(default=False),
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        rules = load_all_rules(_current_data_dir())
        raw_issues = _run_audits_safe(repo, rules, check_dblp=check_dblp)
        created, total_open = store.upsert_audit_issues(repo_id, raw_issues)
        store.sync_sections(repo)
        return {
            "created": created,
            "total_open": total_open,
            "scanned_findings": len(raw_issues),
        }

    @app.get("/api/tex/status")
    def get_tex_status() -> dict[str, Any]:
        return discover_tex_environment()

    @app.post("/api/repos/{repo_id}/compile", response_model=CompileReport)
    def run_compile(
        repo_id: str,
        check_only: bool = Query(default=False),
        body: CompileRequest | None = None,
    ) -> CompileReport:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        effective_check_only = check_only or bool(body.check_only if body else False)
        engine = body.engine if body else "auto"
        report = compile_repo(
            repo,
            check_only=effective_check_only,
            engine=engine,
            data_dir=_current_data_dir(),
        )
        store.save_compile_report(report)
        tex_status = discover_tex_environment()
        return report.model_copy(update={"tex_status": tex_status})

    def _resolve_safe_repo_pdf(
        repo: PaperRepo, last_compile_pdf: str | None
    ) -> Path:
        pdf_path_obj = find_existing_pdf(repo, last_compile_pdf)
        if pdf_path_obj is None:
            raise HTTPException(
                status_code=404,
                detail="No compiled PDF found for this repository.",
            )
        resolved_pdf = pdf_path_obj.expanduser().resolve()
        allowed_pdf_roots = [
            Path(repo.path).expanduser().resolve(),
            _current_data_dir().resolve(),
        ]
        if resolved_pdf.suffix.lower() != ".pdf" or not any(
            _is_within_root(resolved_pdf, root) for root in allowed_pdf_roots
        ):
            raise HTTPException(
                status_code=403,
                detail="PDF path is outside allowed repository or build directories.",
            )
        return resolved_pdf

    @app.post("/api/repos/{repo_id}/open-pdf")
    def open_repo_pdf(repo_id: str) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        last_compile = store.get_latest_compile_report(repo_id)
        resolved_pdf = _resolve_safe_repo_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        pdf_path = str(resolved_pdf)
        opened = open_local_pdf(pdf_path)
        return {"opened": opened, "pdf_path": pdf_path}

    @app.get("/api/repos/{repo_id}/pdf")
    def get_repo_pdf(repo_id: str) -> FileResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        last_compile = store.get_latest_compile_report(repo_id)
        resolved_pdf = _resolve_safe_repo_pdf(
            repo, last_compile.pdf_path if last_compile else None
        )
        return FileResponse(
            str(resolved_pdf),
            media_type="application/pdf",
            headers={
                "Content-Disposition": "inline",
                "Cache-Control": "no-cache",
            },
        )

    @app.get("/api/repos/{repo_id}/context", response_model=FileContextResponse)
    def get_file_context(
        repo_id: str,
        file: str = Query(..., min_length=1),
        line_start: int = Query(default=1, ge=1),
        line_end: int | None = Query(default=None, ge=1),
        radius: int = Query(default=12, ge=0, le=100),
    ) -> FileContextResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        repo_root = Path(repo.path).expanduser().resolve()
        candidate = (repo_root / file).resolve()
        try:
            rel_clean = candidate.relative_to(repo_root).as_posix()
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid file path outside repository root: {file}",
            ) from exc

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

    @app.get(
        "/api/repos/{repo_id}/synctex/inverse",
        response_model=InverseSyncTexResponse,
    )
    def synctex_inverse(
        repo_id: str,
        page: int = Query(..., ge=1),
        x: float = Query(...),
        y: float = Query(...),
        radius: int = Query(default=6, ge=0, le=50),
    ) -> InverseSyncTexResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        last_compile = store.get_latest_compile_report(repo_id)
        pdf_path_obj = find_existing_pdf(
            repo, last_compile.pdf_path if last_compile else None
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
        return InverseSyncTexResponse(
            found=bool(result["found"]),
            file=result["file"],
            line=result["line"],
            snippet=result["snippet"],
            section_title=result["section_title"],
            context_lines=[ContextLine(**cl) for cl in result["context_lines"]],
            box=HighlightBox(**result["box"]) if result["box"] else None,
        )

    @app.get(
        "/api/repos/{repo_id}/synctex/inverse-box",
        response_model=InverseSyncTexBoxResponse,
    )
    def synctex_inverse_box(
        repo_id: str,
        page: int = Query(..., ge=1),
        x1: float = Query(...),
        y1: float = Query(...),
        x2: float = Query(...),
        y2: float = Query(...),
        radius: int = Query(default=6, ge=0, le=50),
    ) -> InverseSyncTexBoxResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        last_compile = store.get_latest_compile_report(repo_id)
        pdf_path_obj = find_existing_pdf(
            repo, last_compile.pdf_path if last_compile else None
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
        return InverseSyncTexBoxResponse(
            found=bool(result["found"]),
            file=result["file"],
            line_start=result["line_start"],
            line_end=result["line_end"],
            snippet=result["snippet"],
            section_title=result["section_title"],
            context_lines=[ContextLine(**cl) for cl in result["context_lines"]],
            box=HighlightBox(**result["box"]) if result["box"] else None,
        )

    # --- Issues ---

    @app.get("/api/repos/{repo_id}/issues", response_model=list[Issue])
    def list_issues(
        repo_id: str,
        source: str | None = Query(default=None),
        severity: str | None = Query(default=None),
        status: str | None = Query(default=None),
        kind: str | None = Query(default=None),
    ) -> list[Issue]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        items = store.list_issues(
            repo_id,
            source=source or None,
            severity=severity or None,
            status=status or None,
        )
        if kind in ("thread", "check"):
            return [i for i in items if i.kind == kind]
        return items

    @app.post("/api/repos/{repo_id}/issues")
    def create_issue(repo_id: str, body: IssueCreateRequest) -> dict[str, Any]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        resolved_file = (body.file_path or body.file or "").strip()
        if not resolved_file:
            raise HTTPException(
                status_code=400, detail="Either 'file' or 'file_path' is required."
            )
        resolved_end = max(
            body.line_start,
            body.line_end if body.line_end is not None else body.line_start,
        )
        resolved_title = body.title.strip()
        if not resolved_title:
            source_text = (body.initial_comment or "").strip() or body.rationale.strip()
            if source_text:
                first_line = next(
                    (ln.strip() for ln in source_text.splitlines() if ln.strip()),
                    "",
                )
                resolved_title = (
                    first_line[:59].rstrip() + "…"
                    if len(first_line) > 60
                    else first_line
                )
            if not resolved_title:
                loc = (
                    f"{resolved_file}:{body.line_start}-{resolved_end}"
                    if resolved_end != body.line_start
                    else f"{resolved_file}:{body.line_start}"
                )
                resolved_title = f"PDF 批注 ({loc})"
        issue = Issue(
            repo_id=repo_id,
            file=resolved_file,
            line_start=body.line_start,
            line_end=resolved_end,
            source=body.source,
            severity=body.severity,
            rule_id=body.rule_id,
            title=resolved_title,
            rationale=body.rationale,
            snippet=body.snippet,
            status=body.status,
        )
        created = store.create_issue(issue)

        watcher_connected, _ = _is_watcher_connected(repo_id)
        created_comment: ReviewComment | None = None

        comment_text = (body.initial_comment or "").strip()
        if not comment_text and body.trigger_agent:
            comment_text = body.rationale.strip() or body.title.strip()

        if comment_text or body.trigger_agent:
            kind = body.comment_kind or "comment"
            should_trigger = body.trigger_agent or kind in ("request_pr", "request_changes")
            created_comment = store.create_comment(
                ReviewComment(
                    repo_id=repo_id,
                    target_type="issue",
                    target_id=created.id,
                    author="user",
                    kind=kind,
                    body=comment_text or created.title,
                    status="pending" if should_trigger else "open",
                )
            )
            if should_trigger:
                _notify_watchers(repo_id)
            created = created.model_copy(
                update={
                    "comment_count": 1,
                    "pending_comment_count": 1 if should_trigger else 0,
                }
            )

        issue_dict = created.model_dump(mode="json")
        return {
            **issue_dict,
            "issue": issue_dict,
            "comment": created_comment.model_dump(mode="json") if created_comment else None,
            "watcher_connected": watcher_connected,
        }

    @app.post(
        "/api/repos/{repo_id}/issues/dismiss-by-rule",
        response_model=DismissByRuleResponse,
    )
    def dismiss_issues_by_rule_endpoint(
        repo_id: str, body: DismissByRuleRequest
    ) -> DismissByRuleResponse:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        rule_id = body.rule_id.strip()
        if not rule_id:
            raise HTTPException(status_code=400, detail="rule_id must not be empty.")

        dismissed_count = store.dismiss_issues_by_rule(repo_id, rule_id)
        rule_disabled = False
        if body.disable_rule:
            patched = patch_rule(rule_id, {"enabled": False}, _current_data_dir())
            rule_disabled = patched is not None

        return DismissByRuleResponse(
            dismissed_count=dismissed_count,
            rule_disabled=rule_disabled,
            rule_id=rule_id,
        )

    @app.patch("/api/issues/{issue_id}", response_model=Issue)
    def update_issue(issue_id: str, body: IssuePatchRequest) -> Issue:
        updated = _store().update_issue(
            issue_id,
            status=body.status,
            severity=body.severity,
            title=body.title,
            rationale=body.rationale,
        )
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Issue not found: {issue_id}")
        return updated

    # --- PR Proposals ---

    @app.get("/api/repos/{repo_id}/prs", response_model=list[PRProposal])
    def list_prs(
        repo_id: str,
        status: str | None = Query(default=None),
    ) -> list[PRProposal]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return store.list_prs(repo_id, status=status or None)

    @app.post("/api/repos/{repo_id}/prs", response_model=PRProposal)
    def create_pr(repo_id: str, body: PRCreateRequest) -> PRProposal:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        if not body.options:
            raise HTTPException(
                status_code=400, detail="PR proposal must include at least one option."
            )
        rel_file, _ = _resolve_safe_source_path(repo, body.file)
        if body.issue_id:
            linked_issue = store.get_issue(body.issue_id)
            if linked_issue is None or linked_issue.repo_id != repo_id:
                raise HTTPException(
                    status_code=404,
                    detail=f"Linked issue not found in repo: {body.issue_id}",
                )

        options: list[PROption] = []
        for opt in body.options:
            diff = opt.unified_diff or compute_unified_diff(
                rel_file, opt.original_text, opt.proposed_text
            )
            options.append(
                PROption(
                    label=opt.label,
                    title=opt.title,
                    summary=opt.summary,
                    original_text=opt.original_text,
                    proposed_text=opt.proposed_text,
                    unified_diff=diff,
                )
            )

        selected = next(
            (o for o in options if o.label == body.selected_option), options[0]
        )
        hit, ratio, blocked = evaluate_pr_protection(
            repo=repo,
            file=rel_file,
            line_start=body.line_start,
            line_end=max(body.line_start, body.line_end),
            original_text=selected.original_text,
            proposed_text=selected.proposed_text,
        )

        pr = PRProposal(
            repo_id=repo_id,
            issue_id=body.issue_id,
            file=rel_file,
            line_start=body.line_start,
            line_end=max(body.line_start, body.line_end),
            author_persona=body.author_persona,
            options=options,
            selected_option=selected.label,
            protected_lines_hit=hit,
            protected_ratio=ratio,
            guard_blocked=blocked,
        )
        created = store.create_pr(pr)
        if body.supersedes:
            store.supersede_prs(repo_id, created.id, body.supersedes)
        return store.get_pr(created.id) or created

    @app.post("/api/repos/{repo_id}/prs/batch-apply")
    def batch_apply_prs_endpoint(
        repo_id: str, body: PRBatchApplyRequest
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        pr_ids: list[str] = []
        seen: set[str] = set()
        for raw_id in body.pr_ids:
            pid = raw_id.strip()
            if pid and pid not in seen:
                seen.add(pid)
                pr_ids.append(pid)
        if not pr_ids:
            raise HTTPException(status_code=400, detail="pr_ids must not be empty.")

        selected_prs: list[PRProposal] = []
        for pid in pr_ids:
            pr = store.get_pr(pid)
            if pr is None or pr.repo_id != repo_id:
                raise HTTPException(
                    status_code=404,
                    detail=f"PR not found in repo {repo_id}: {pid}",
                )
            if pr.status != "open":
                raise HTTPException(
                    status_code=400,
                    detail=f"PR {pid} is not open (status={pr.status}).",
                )
            selected_prs.append(pr)

        # Reject if any two selected PRs in the same file have overlapping [line_start, line_end]
        by_file: dict[str, list[PRProposal]] = {}
        for pr in selected_prs:
            by_file.setdefault(pr.file, []).append(pr)

        conflicts: list[str] = []
        for fname, file_prs in by_file.items():
            asc = sorted(
                file_prs,
                key=lambda p: (p.line_start, max(p.line_start, p.line_end), p.id),
            )
            for i in range(len(asc)):
                a = asc[i]
                a_start = a.line_start
                a_end = max(a.line_start, a.line_end)
                for j in range(i + 1, len(asc)):
                    b = asc[j]
                    b_start = b.line_start
                    b_end = max(b.line_start, b.line_end)
                    if a_start <= b_end and b_start <= a_end:
                        conflicts.append(
                            f"{fname}: {a.id} (L{a_start}-L{a_end}) <-> {b.id} (L{b_start}-L{b_end})"
                        )
        if conflicts:
            raise HTTPException(
                status_code=409,
                detail="Selected PRs have overlapping line ranges: "
                + "; ".join(conflicts),
            )

        option_label: Literal["A", "B"] = (
            "B" if body.option in ("plan_b", "B") else "A"
        )
        applied: list[str] = []
        skipped: list[dict[str, str]] = []
        errors: list[dict[str, str]] = []

        # Group by file and apply strictly bottom-to-top (DESCENDING line_start) so lower hunks never shift earlier line numbers
        for fname in sorted(by_file.keys()):
            desc_prs = sorted(
                by_file[fname],
                key=lambda p: (p.line_start, max(p.line_start, p.line_end), p.id),
                reverse=True,
            )
            for pr in desc_prs:
                try:
                    updated = apply_pr(
                        store=store,
                        repo=repo,
                        pr_id=pr.id,
                        option_label=option_label,
                        force=body.force,
                    )
                except GuardBlockedError as exc:
                    skipped.append({"pr_id": pr.id, "reason": str(exc)})
                    continue
                except (PatchConflictError, PatchNotFoundError) as exc:
                    errors.append({"pr_id": pr.id, "detail": str(exc)})
                    continue

                chosen_opt = next(
                    (o for o in updated.options if o.label == updated.selected_option),
                    updated.options[0] if updated.options else None,
                )
                pr_title = chosen_opt.title if chosen_opt else f"PR {updated.id}"
                record_change_receipt(
                    store=store,
                    repo=repo,
                    summary=f"已应用 Plan {updated.selected_option}: {pr_title}",
                    files_changed=[updated.file],
                    issue_id=updated.issue_id,
                    pr_id=updated.id,
                    author="user",
                    diff_text=chosen_opt.unified_diff if chosen_opt else None,
                    resolve_issue=True,
                )
                applied.append(updated.id)

        return {"applied": applied, "skipped": skipped, "errors": errors}

    @app.post("/api/repos/{repo_id}/prs/batch-dismiss")
    def batch_dismiss_prs_endpoint(
        repo_id: str, body: PRBatchDismissRequest
    ) -> dict[str, Any]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        dismissed = store.batch_dismiss_prs(
            repo_id=repo_id,
            pr_ids=body.pr_ids,
            reason=body.reason,
        )
        return {"dismissed": dismissed}

    def _do_apply_pr(pr_id: str, body: PRApplyRequest, expected_repo_id: str | None = None) -> dict[str, Any]:
        store = _store()
        pr = store.get_pr(pr_id)
        if pr is None or (expected_repo_id and pr.repo_id != expected_repo_id):
            raise HTTPException(status_code=404, detail=f"PR not found: {pr_id}")
        repo = store.get_repo(pr.repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {pr.repo_id}")

        try:
            updated = apply_pr(
                store=store,
                repo=repo,
                pr_id=pr_id,
                option_label=body.option,
                force=body.force,
            )
        except GuardBlockedError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except PatchConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except PatchNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        chosen_opt = next(
            (o for o in updated.options if o.label == updated.selected_option),
            updated.options[0] if updated.options else None,
        )
        pr_title = chosen_opt.title if chosen_opt else f"PR {updated.id}"
        receipt = record_change_receipt(
            store=store,
            repo=repo,
            summary=f"已应用 Plan {updated.selected_option}: {pr_title}",
            files_changed=[updated.file],
            issue_id=updated.issue_id,
            pr_id=updated.id,
            author="user",
            diff_text=chosen_opt.unified_diff if chosen_opt else None,
            resolve_issue=True,
        )
        return {"pr": updated, "change": receipt}

    @app.post("/api/prs/{pr_id}/apply")
    def apply_pr_endpoint(pr_id: str, body: PRApplyRequest) -> dict[str, Any]:
        return _do_apply_pr(pr_id, body)

    @app.post("/api/repos/{repo_id}/prs/{pr_id}/apply")
    def apply_repo_pr_endpoint(
        repo_id: str, pr_id: str, body: PRApplyRequest
    ) -> dict[str, Any]:
        return _do_apply_pr(pr_id, body, expected_repo_id=repo_id)

    @app.post("/api/prs/{pr_id}/reject")
    def reject_pr_endpoint(pr_id: str, body: PRRejectRequest) -> dict[str, Any]:
        store = _store()
        pr = store.get_pr(pr_id)
        if pr is None:
            raise HTTPException(status_code=404, detail=f"PR not found: {pr_id}")

        updated = store.update_pr(
            pr_id,
            status="rejected",
            reject_reason=body.reason,
        )
        if pr.issue_id:
            store.update_issue(pr.issue_id, status="open")

        proposed_rule: StyleRule | None = None
        if body.distill_rule and body.reason.strip():
            snippet = pr.options[0].proposed_text if pr.options else ""
            proposed_rule = _distill_rejection_safe(
                reason=body.reason,
                snippet=snippet,
                scope=body.scope,
            )

        return {"pr": updated, "proposed_rule": proposed_rule}

    def _do_revert_pr(pr_id: str, expected_repo_id: str | None = None) -> dict[str, Any]:
        store = _store()
        pr = store.get_pr(pr_id)
        if pr is None or (expected_repo_id and pr.repo_id != expected_repo_id):
            raise HTTPException(status_code=404, detail=f"PR not found: {pr_id}")
        repo = store.get_repo(pr.repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {pr.repo_id}")

        try:
            updated = revert_pr(store=store, repo=repo, pr_id=pr_id)
        except PatchConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except PatchNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        return {"pr": updated}

    @app.post("/api/prs/{pr_id}/revert")
    def revert_pr_endpoint(pr_id: str) -> dict[str, Any]:
        return _do_revert_pr(pr_id)

    @app.post("/api/repos/{repo_id}/prs/{pr_id}/revert")
    def revert_repo_pr_endpoint(repo_id: str, pr_id: str) -> dict[str, Any]:
        return _do_revert_pr(pr_id, expected_repo_id=repo_id)

    # --- Change Receipts ---

    @app.get("/api/repos/{repo_id}/changes", response_model=list[ChangeReceipt])
    def list_changes(
        repo_id: str,
        issue_id: str | None = Query(default=None),
        status: str | None = Query(default=None),
    ) -> list[ChangeReceipt]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return store.list_change_receipts(
            repo_id=repo_id,
            issue_id=issue_id or None,
            status=status or None,
        )

    @app.post("/api/repos/{repo_id}/changes", response_model=ChangeReceipt)
    def create_change(repo_id: str, body: ChangeCreateRequest) -> ChangeReceipt:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        try:
            return record_change_receipt(
                store=store,
                repo=repo,
                summary=body.summary,
                files_changed=body.files_changed,
                issue_id=body.issue_id,
                pr_id=body.pr_id,
                author=body.author,
                before_images=body.before_images,
                after_images=body.after_images,
                diff_text=body.diff_text,
                resolve_issue=body.resolve_issue,
            )
        except (PatchConflictError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/repos/{repo_id}/changes/{change_id}/revert")
    def revert_change(repo_id: str, change_id: str) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        try:
            reverted = revert_change_receipt(store=store, repo=repo, change_id=change_id)
        except PatchNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except PatchConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"reverted": True, "change": reverted}

    # --- AI Deep Review Requests Queue ---

    @app.post("/api/repos/{repo_id}/review-requests")
    def create_review_request_endpoint(
        repo_id: str, body: ReviewRequestCreate
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        personas = [p.strip() for p in body.personas if p.strip()]
        focus_note = body.focus_note.strip()
        if not personas and not focus_note:
            raise HTTPException(
                status_code=400,
                detail="Select at least one reviewer persona or provide a focus_note.",
            )

        req = store.create_review_request(
            ReviewRequest(
                repo_id=repo_id,
                scope=body.scope.strip() or "full",
                personas=personas,
                focus_note=focus_note,
                status="pending",
            )
        )
        watcher_connected, _ = _is_watcher_connected(repo_id)
        _notify_watchers(repo_id)

        persona_prompts = resolve_persona_prompts(
            req.personas,
            data_dir=_current_data_dir(),
            repo_path=repo.path,
        )
        rules = load_all_rules(_current_data_dir())
        prompt = build_agent_prompt(
            repo=repo,
            mode="review",
            personas=req.personas or ["custom"],
            rules=rules,
            section_file=None if req.scope == "full" else req.scope,
        )
        if persona_prompts:
            prompt += "\n## 启用的审稿角色指令 (Persona Instructions)\n"
            for spec in persona_prompts:
                prompt += (
                    f"\n### {spec['name']} (`{spec['id']}`, `--source {spec['source_tag']}`)\n"
                    f"{spec['prompt']}\n"
                )
        if req.focus_note:
            prompt += f"\n## 用户补充关注重点\n{req.focus_note}\n"
        prompt += (
            f"\n完成后请执行：`paperops review complete \"{req.id}\" --issues-created <N>`\n"
        )
        return {
            "request": req.model_dump(mode="json"),
            "persona_prompts": persona_prompts,
            "watcher_connected": watcher_connected,
            "fallback_prompt": prompt,
        }

    @app.get(
        "/api/repos/{repo_id}/review-requests",
        response_model=list[ReviewRequest],
    )
    def list_review_requests_endpoint(
        repo_id: str,
        status: str | None = Query(default=None),
    ) -> list[ReviewRequest]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return store.list_review_requests(repo_id, status=status or None)

    @app.patch(
        "/api/repos/{repo_id}/review-requests/{req_id}",
        response_model=ReviewRequest,
    )
    def update_review_request_endpoint(
        repo_id: str, req_id: str, body: ReviewRequestPatch
    ) -> ReviewRequest:
        store = _store()
        existing = store.get_review_request(req_id)
        if existing is None or existing.repo_id != repo_id:
            raise HTTPException(
                status_code=404, detail=f"Review request not found: {req_id}"
            )
        updated = store.update_review_request(
            req_id,
            status=body.status,
            issues_created=body.issues_created,
        )
        if updated is None:
            raise HTTPException(
                status_code=404, detail=f"Review request not found: {req_id}"
            )
        return updated

    # --- Sections ---

    @app.patch("/api/repos/{repo_id}/sections", response_model=SectionState)
    def update_section(repo_id: str, body: SectionUpdateRequest) -> SectionState:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return store.update_section_status(
            repo_id=repo_id,
            file=body.file,
            status=body.status,
            title=body.title,
        )

    # --- Rules ---

    @app.get("/api/rules", response_model=list[StyleRule])
    def list_rules(scope: str | None = Query(default=None)) -> list[StyleRule]:
        rules = load_all_rules(_current_data_dir())
        if scope:
            return [r for r in rules if r.scope == scope]
        return rules

    @app.post("/api/rules", response_model=StyleRule)
    def create_rule(body: RuleCreateRequest) -> StyleRule:
        rule = StyleRule(
            id=body.id or new_id("rule"),
            scope=body.scope,
            category=body.category,
            pattern=body.pattern,
            description=body.description,
            severity=body.severity,
            enabled=body.enabled,
            source_note=body.source_note,
        )
        return upsert_rule(rule, _current_data_dir())

    @app.patch("/api/rules/{rule_id}", response_model=StyleRule)
    def update_rule(rule_id: str, body: RulePatchRequest) -> StyleRule:
        updated = patch_rule(
            rule_id,
            body.model_dump(exclude_none=True),
            _current_data_dir(),
        )
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Rule not found: {rule_id}")
        return updated

    @app.delete("/api/rules/{rule_id}")
    def remove_rule(rule_id: str) -> dict[str, Any]:
        deleted = delete_rule(rule_id, _current_data_dir())
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Rule not found: {rule_id}")
        return {"deleted": True, "rule_id": rule_id}

    # --- Pluggable Reviewer Personas ---

    def _optional_repo_path(repo_id: str | None) -> str | None:
        if not repo_id:
            return None
        repo = _store().get_repo(repo_id)
        return repo.path if repo is not None else None

    def _candidate_repo_paths(repo_id: str | None) -> list[str | None]:
        explicit = _optional_repo_path(repo_id)
        if explicit is not None:
            return [explicit]
        return [None, *[r.path for r in _store().list_repos()]]

    @app.get("/api/personas", response_model=list[ReviewerPersona])
    def get_personas(repo_id: str | None = Query(default=None)) -> list[ReviewerPersona]:
        return list_personas(
            data_dir=_current_data_dir(),
            repo_path=_optional_repo_path(repo_id),
        )

    @app.post("/api/personas", response_model=ReviewerPersona)
    def create_persona_endpoint(body: PersonaCreateRequest) -> ReviewerPersona:
        repo_path = _optional_repo_path(body.repo_id)
        if body.scope == "repo" and not repo_path:
            raise HTTPException(
                status_code=400,
                detail="Valid repo_id is required when creating a repo-scoped persona.",
            )
        try:
            return create_persona(
                name=body.name,
                prompt=body.prompt,
                persona_id=body.id,
                name_zh=body.name_zh,
                description=body.description,
                description_zh=body.description_zh,
                source_tag=body.source_tag,
                color=body.color,
                scope=body.scope,
                enabled=body.enabled,
                origin=body.origin,
                data_dir=_current_data_dir(),
                repo_path=repo_path,
            )
        except PersonaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/personas/import", response_model=ReviewerPersona)
    def import_persona_endpoint(body: PersonaImportRequest) -> ReviewerPersona:
        repo_path = _optional_repo_path(body.repo_id)
        if body.scope == "repo" and not repo_path:
            raise HTTPException(
                status_code=400,
                detail="Valid repo_id is required when importing a repo-scoped persona.",
            )
        try:
            return import_persona(
                content=body.content,
                filename=body.filename,
                scope=body.scope,
                data_dir=_current_data_dir(),
                repo_path=repo_path,
            )
        except PersonaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.patch("/api/personas/{persona_id}", response_model=ReviewerPersona)
    def update_persona_endpoint(
        persona_id: str,
        body: PersonaPatchRequest,
        repo_id: str | None = Query(default=None),
    ) -> ReviewerPersona:
        effective_repo_id = body.repo_id or repo_id
        patch_data = body.model_dump(exclude_none=True)
        try:
            updated: ReviewerPersona | None = None
            for rp in _candidate_repo_paths(effective_repo_id):
                updated = update_persona(
                    persona_id=persona_id,
                    patch=patch_data,
                    data_dir=_current_data_dir(),
                    repo_path=rp,
                )
                if updated is not None:
                    break
        except PersonaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if updated is None:
            raise HTTPException(
                status_code=404, detail=f"Persona not found: {persona_id}"
            )
        return updated

    @app.delete("/api/personas/{persona_id}")
    def delete_persona_endpoint(
        persona_id: str, repo_id: str | None = Query(default=None)
    ) -> dict[str, Any]:
        try:
            deleted = False
            for rp in _candidate_repo_paths(repo_id):
                deleted = delete_persona(
                    persona_id=persona_id,
                    data_dir=_current_data_dir(),
                    repo_path=rp,
                )
                if deleted:
                    break
        except BuiltinPersonaProtectedError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except PersonaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(
                status_code=404, detail=f"Persona not found: {persona_id}"
            )
        return {"deleted": True, "id": persona_id}

    @app.get("/api/personas/{persona_id}/export")
    def export_persona_endpoint(
        persona_id: str, repo_id: str | None = Query(default=None)
    ) -> dict[str, str]:
        exported: tuple[str, str] | None = None
        for rp in _candidate_repo_paths(repo_id):
            exported = export_persona(
                persona_id=persona_id,
                data_dir=_current_data_dir(),
                repo_path=rp,
            )
            if exported is not None:
                break
        if exported is None:
            raise HTTPException(
                status_code=404, detail=f"Persona not found: {persona_id}"
            )
        filename, content = exported
        return {"filename": filename, "content": content}

    # --- Taste Distillation ---

    @app.post("/api/distill/rejection", response_model=StyleRule)
    def distill_rejection(body: DistillRejectionRequest) -> StyleRule:
        if not body.reason.strip():
            raise HTTPException(
                status_code=400, detail="Rejection reason must not be empty."
            )
        return _distill_rejection_safe(
            reason=body.reason,
            snippet=body.snippet,
            scope=body.scope,
        )

    # --- Safe Image Attachments & Allowlisted Local Image Preview ---

    def _is_within_root(target: Path, root: Path) -> bool:
        try:
            target.relative_to(root)
            return True
        except ValueError:
            return False

    @app.get("/api/attachments/{filename}")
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

        attachments_dir = (_current_data_dir() / "attachments").resolve()
        target = (attachments_dir / filename).resolve()
        if not _is_within_root(target, attachments_dir):
            raise HTTPException(status_code=400, detail="Invalid attachment path.")
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Attachment not found.")

        return FileResponse(
            str(target),
            media_type=IMAGE_MEDIA_TYPES[ext],
            headers={"Cache-Control": "public, max-age=3600"},
        )

    @app.get("/api/local-image")
    def get_local_image(
        path: str = Query(..., min_length=1),
        repo_id: str | None = Query(default=None),
    ) -> FileResponse:
        raw = path.strip()
        if raw.startswith("file://"):
            raw = raw[7:]

        store = _store()
        raw_path = Path(raw).expanduser()
        if not raw_path.is_absolute() and repo_id:
            repo = store.get_repo(repo_id)
            if repo is not None:
                raw_path = Path(repo.path).expanduser() / raw_path

        # Reject non-image extensions immediately (before existence check)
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

    # --- Settings (Bilingual UI & Review Language) ---

    @app.get("/api/settings", response_model=PaperOpsSettings)
    def get_settings() -> PaperOpsSettings:
        return load_settings(_current_data_dir())

    @app.patch("/api/settings", response_model=PaperOpsSettings)
    def update_settings(body: SettingsPatchRequest) -> PaperOpsSettings:
        return save_settings(body.model_dump(exclude_none=True), _current_data_dir())

    # --- Agent-Native Status, Live Watcher Long-Poll & Prompt ---

    @app.get("/api/agent/status", response_model=AgentStatusResponse)
    def agent_status(
        repo_id: str | None = Query(default=None),
    ) -> AgentStatusResponse:
        connected, state = _is_watcher_connected(repo_id)
        settings = load_settings(_current_data_dir())
        return AgentStatusResponse(
            watcher_connected=connected,
            watcher_state=state,
            antigravity_connected=is_antigravity_connected(),
            llm_configured=is_llm_configured(),
            mode=get_agent_mode(watcher_connected=connected),
            review_language=settings.review_language,
        )

    @app.get("/api/repos/{repo_id}/watch/wait")
    async def watch_repo_wait(
        repo_id: str,
        timeout: float = Query(default=25.0, ge=0.05, le=60.0),
        client_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        del client_id
        if _store().get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return await _wait_for_pending(repo_id, timeout=timeout)

    @app.get("/api/watch/wait")
    async def watch_global_wait(
        repo_id: str = Query(default="*"),
        timeout: float = Query(default=25.0, ge=0.05, le=60.0),
        client_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        del client_id
        if repo_id != "*" and _store().get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return await _wait_for_pending(repo_id or "*", timeout=timeout)

    @app.post("/api/watch/heartbeat")
    def watch_heartbeat(body: WatcherHeartbeatRequest) -> dict[str, Any]:
        key = body.repo_id.strip() or "*"
        with _watcher_lock:
            if body.state == "offline":
                _watcher_last_seen.pop(key, None)
                _watcher_state.pop(key, None)
                return {"repo_id": key, "watcher_connected": False, "watcher_state": "offline"}
            _watcher_last_seen[key] = time.time()
            _watcher_state[key] = body.state
            return {"repo_id": key, "watcher_connected": True, "watcher_state": body.state}

    @app.post("/api/agent/prompt")
    def generate_agent_prompt(body: AgentPromptRequest) -> dict[str, str]:
        store = _store()
        repo = store.get_repo(body.repo_id)
        if repo is None:
            raise HTTPException(
                status_code=404, detail=f"Repo not found: {body.repo_id}"
            )
        rules = load_all_rules(_current_data_dir())
        selected_issues: list[Issue] = []
        if body.issue_ids:
            for iid in body.issue_ids:
                found = store.get_issue(iid)
                if found and found.repo_id == repo.id:
                    selected_issues.append(found)
        elif body.mode == "pr":
            all_open = store.list_issues(repo.id, status="open")
            if body.section_file:
                all_open = [i for i in all_open if i.file == body.section_file]
            selected_issues = all_open[:5]

        prompt = build_agent_prompt(
            repo=repo,
            mode=body.mode,
            personas=body.personas,
            rules=rules,
            section_file=body.section_file,
            issues=selected_issues,
        )
        return {"prompt": prompt}

    # --- GitHub-Style Comment Threads & Live Antigravity Auto-Reply ---

    @app.get(
        "/api/repos/{repo_id}/comments",
        response_model=list[ReviewComment],
    )
    def list_comments(
        repo_id: str,
        target_type: str | None = Query(default=None),
        target_id: str | None = Query(default=None),
        status: str | None = Query(default=None),
    ) -> list[ReviewComment]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        return store.list_comments(
            repo_id=repo_id,
            target_type=target_type or None,
            target_id=target_id or None,
            status=status or None,
        )

    @app.get(
        "/api/repos/{repo_id}/comments/summary",
        response_model=dict[str, CommentSummaryEntry],
    )
    def comments_summary(repo_id: str) -> dict[str, CommentSummaryEntry]:
        store = _store()
        if store.get_repo(repo_id) is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        raw = store.comment_counts_by_target(repo_id)
        return {k: CommentSummaryEntry(**v) for k, v in raw.items()}

    @app.post(
        "/api/repos/{repo_id}/comments",
        response_model=CommentCreateResponse,
    )
    def create_comment_endpoint(
        repo_id: str, body: CommentCreateRequest
    ) -> CommentCreateResponse:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")
        if not body.body.strip():
            raise HTTPException(status_code=400, detail="Comment body must not be empty.")

        target_obj: Issue | PRProposal | None
        if body.target_type == "issue":
            target_obj = store.get_issue(body.target_id)
        else:
            target_obj = store.get_pr(body.target_id)
        if target_obj is None or target_obj.repo_id != repo_id:
            raise HTTPException(
                status_code=404,
                detail=f"Target {body.target_type} not found: {body.target_id}",
            )

        should_trigger = (
            body.author == "user"
            and (body.trigger_agent or body.kind in ("request_pr", "request_changes"))
        )
        initial_status = (
            "pending"
            if should_trigger
            else ("answered" if body.kind == "reply" else "open")
        )

        comment = ReviewComment(
            repo_id=repo_id,
            target_type=body.target_type,
            target_id=body.target_id,
            author=body.author,
            kind=body.kind,
            body=body.body.strip(),
            status=initial_status,
            linked_pr_id=body.linked_pr_id,
        )
        saved = store.create_comment(
            comment, resolve_comment_id=body.resolve_comment_id
        )

        watcher_connected, _ = _is_watcher_connected(repo_id)
        if not should_trigger:
            return CommentCreateResponse(
                comment=saved,
                dispatched=False,
                mode=get_agent_mode(watcher_connected=watcher_connected),
                watcher_connected=watcher_connected,
                conversation_id=None,
                fallback_prompt=None,
            )

        # Wake any live `paperops watch` listener in <50ms; NEVER spawn a new conversation per comment.
        _notify_watchers(repo_id)

        return CommentCreateResponse(
            comment=saved,
            dispatched=watcher_connected,
            mode="watcher" if watcher_connected else "manual",
            watcher_connected=watcher_connected,
            conversation_id=None,
            fallback_prompt=None if watcher_connected else "开启 PaperOps 实时监听",
        )

    @app.patch(
        "/api/repos/{repo_id}/comments/{comment_id}",
        response_model=ReviewComment,
    )
    def update_comment_endpoint(
        repo_id: str, comment_id: str, body: CommentPatchRequest
    ) -> ReviewComment:
        store = _store()
        existing = store.get_comment(comment_id)
        if existing is None or existing.repo_id != repo_id:
            raise HTTPException(
                status_code=404, detail=f"Comment not found: {comment_id}"
            )
        updated = store.update_comment(
            comment_id,
            status=body.status,
            linked_pr_id=body.linked_pr_id,
            conversation_id=body.conversation_id,
            body=body.body,
        )
        if updated is None:
            raise HTTPException(
                status_code=404, detail=f"Comment not found: {comment_id}"
            )
        return updated

    @app.delete("/api/repos/{repo_id}/comments/{comment_id}")
    def delete_comment_endpoint(repo_id: str, comment_id: str) -> dict[str, Any]:
        store = _store()
        existing = store.get_comment(comment_id)
        if existing is None or existing.repo_id != repo_id:
            raise HTTPException(
                status_code=404, detail=f"Comment not found: {comment_id}"
            )
        store.delete_comment(comment_id)
        return {"deleted": True, "comment_id": comment_id}

    @app.post("/api/repos/{repo_id}/comments/dispatch-pending")
    async def dispatch_pending_comments(
        repo_id: str,
        body: DispatchPendingRequest | None = None,
    ) -> dict[str, Any]:
        store = _store()
        repo = store.get_repo(repo_id)
        if repo is None:
            raise HTTPException(status_code=404, detail=f"Repo not found: {repo_id}")

        watcher_connected, _ = _is_watcher_connected(repo_id)
        pending = store.list_comments(repo_id=repo_id, status="pending")
        if not pending:
            return {
                "dispatched": False,
                "count": 0,
                "mode": get_agent_mode(watcher_connected=watcher_connected),
                "watcher_connected": watcher_connected,
                "conversation_id": None,
                "fallback_prompt": None,
            }

        # Prefer waking the active single-conversation watcher if connected
        if watcher_connected:
            _notify_watchers(repo_id)
            return {
                "dispatched": True,
                "count": len(pending),
                "mode": "watcher",
                "watcher_connected": True,
                "conversation_id": None,
                "fallback_prompt": None,
            }

        rules = load_all_rules(_current_data_dir())
        prompt = build_batch_inbox_prompt(repo, pending, rules)
        model = body.model if body else "pro"

        # Explicit opt-in fallback when no watcher is running: spawn 1 conversation and auto-archive when idle
        if is_antigravity_connected():
            conv_id = dispatch_antigravity_conversation(
                title=f"PaperOps: 批量回复 {len(pending)} 条评论 ({repo.name})",
                prompt_text=prompt,
                model=model or "pro",
                tags=["paperops"],
            )
            if conv_id:
                for c in pending:
                    store.update_comment(c.id, conversation_id=conv_id)
                task = asyncio.create_task(auto_archive_when_idle(conv_id))
                _background_tasks.add(task)
                task.add_done_callback(_background_tasks.discard)
                return {
                    "dispatched": True,
                    "count": len(pending),
                    "mode": "antigravity",
                    "watcher_connected": False,
                    "auto_archive": True,
                    "conversation_id": conv_id,
                    "fallback_prompt": prompt,
                }

        return {
            "dispatched": False,
            "count": len(pending),
            "mode": "manual",
            "watcher_connected": False,
            "conversation_id": None,
            "fallback_prompt": prompt,
        }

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
