"""Pluggable reviewer personas, deterministic style rules, and taste distillation routes."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from ..models import (
    DistillRejectionRequest,
    PersonaCreateRequest,
    PersonaImportRequest,
    PersonaPatchRequest,
    ReviewerPersona,
    RuleCreateRequest,
    RulePackImportRequest,
    RulePatchRequest,
    StyleRule,
    new_id,
)
from ..personas import (
    BuiltinPersonaProtectedError,
    PersonaError,
    create_persona,
    delete_persona,
    export_persona,
    import_persona,
    list_personas,
    update_persona,
)
from ..rules import (
    RulePackError,
    RulePackNotFoundError,
    delete_rule,
    export_rules_yaml,
    import_rule_pack,
    list_rule_presets,
    load_all_rules,
    normalize_profile_scope,
    patch_rule,
    upsert_rule,
)
from .deps import AppContext, distill_rejection_safe


def build_router(ctx: AppContext) -> APIRouter:
    router = APIRouter()

    # --- Rules ---

    @router.get("/api/rules", response_model=list[StyleRule])
    def list_rules(scope: str | None = Query(default=None)) -> list[StyleRule]:
        rules = load_all_rules(ctx.current_data_dir())
        if scope:
            if scope in ("advisor", "team"):
                return [r for r in rules if r.scope in ("advisor", "team")]
            return [r for r in rules if r.scope == scope]
        return rules

    @router.get("/api/rules/presets")
    def get_rule_presets() -> list[dict[str, Any]]:
        return list_rule_presets()

    @router.post("/api/rules/import")
    def import_rules_endpoint(
        body: RulePackImportRequest, request: Request
    ) -> dict[str, Any]:
        ctx.assert_admin(request)
        try:
            return import_rule_pack(
                preset_id=body.preset_id,
                yaml_text=body.yaml_text,
                scope=body.scope,
                data_dir=ctx.current_data_dir(),
            )
        except RulePackNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except RulePackError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/rules/export")
    def export_rules_endpoint(scope: str = Query(default="all")) -> Response:
        try:
            yaml_text, filename = export_rules_yaml(
                scope=scope, data_dir=ctx.current_data_dir()
            )
        except RulePackError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return Response(
            content=yaml_text,
            media_type="text/yaml; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
            },
        )

    @router.post("/api/rules", response_model=StyleRule)
    def create_rule(body: RuleCreateRequest, request: Request) -> StyleRule:
        ctx.assert_admin(request)
        resolved_scope = (
            "builtin"
            if body.scope == "builtin"
            else normalize_profile_scope(body.scope)
        )
        rule = StyleRule(
            id=body.id or new_id("rule"),
            scope=resolved_scope,
            category=body.category,
            pattern=body.pattern,
            description=body.description,
            severity=body.severity,
            enabled=body.enabled,
            source_note=body.source_note,
        )
        return upsert_rule(rule, ctx.current_data_dir())

    @router.patch("/api/rules/{rule_id}", response_model=StyleRule)
    def update_rule(
        rule_id: str, body: RulePatchRequest, request: Request
    ) -> StyleRule:
        ctx.assert_admin(request)
        updated = patch_rule(
            rule_id,
            body.model_dump(exclude_none=True),
            ctx.current_data_dir(),
        )
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Rule not found: {rule_id}")
        return updated

    @router.delete("/api/rules/{rule_id}")
    def remove_rule(rule_id: str, request: Request) -> dict[str, Any]:
        ctx.assert_admin(request)
        deleted = delete_rule(rule_id, ctx.current_data_dir())
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Rule not found: {rule_id}")
        return {"deleted": True, "rule_id": rule_id}

    # --- Pluggable Reviewer Personas ---

    def _optional_repo_path(repo_id: str | None) -> str | None:
        if not repo_id:
            return None
        repo = ctx.store().get_repo(repo_id)
        return repo.path if repo is not None else None

    def _candidate_repo_paths(
        repo_id: str | None, request: Request, *, for_mutation: bool = False
    ) -> list[str | None]:
        if repo_id:
            ctx.assert_repo_role(request, repo_id, "editor" if for_mutation else "commenter")
            explicit = _optional_repo_path(repo_id)
            return [explicit] if explicit is not None else [None]
        if ctx.server_mode:
            if for_mutation:
                ctx.assert_admin(request)
            return [None]
        return [None, *[r.path for r in ctx.store().list_repos()]]

    @router.get("/api/personas", response_model=list[ReviewerPersona])
    def get_personas(
        request: Request,
        repo_id: str | None = Query(default=None),
    ) -> list[ReviewerPersona]:
        if repo_id:
            ctx.assert_repo_role(request, repo_id, "commenter")
        return list_personas(
            data_dir=ctx.current_data_dir(),
            repo_path=_optional_repo_path(repo_id),
        )

    @router.post("/api/personas", response_model=ReviewerPersona)
    def create_persona_endpoint(
        body: PersonaCreateRequest, request: Request
    ) -> ReviewerPersona:
        if body.scope == "repo":
            if not body.repo_id:
                raise HTTPException(
                    status_code=400,
                    detail="Valid repo_id is required when creating a repo-scoped persona.",
                )
            ctx.assert_repo_role(request, body.repo_id, "editor")
        else:
            ctx.assert_admin(request)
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
                data_dir=ctx.current_data_dir(),
                repo_path=repo_path,
            )
        except PersonaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/personas/import", response_model=ReviewerPersona)
    def import_persona_endpoint(
        body: PersonaImportRequest, request: Request
    ) -> ReviewerPersona:
        if body.scope == "repo":
            if not body.repo_id:
                raise HTTPException(
                    status_code=400,
                    detail="Valid repo_id is required when importing a repo-scoped persona.",
                )
            ctx.assert_repo_role(request, body.repo_id, "editor")
        else:
            ctx.assert_admin(request)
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
                data_dir=ctx.current_data_dir(),
                repo_path=repo_path,
            )
        except PersonaError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.patch("/api/personas/{persona_id}", response_model=ReviewerPersona)
    def update_persona_endpoint(
        persona_id: str,
        body: PersonaPatchRequest,
        request: Request,
        repo_id: str | None = Query(default=None),
    ) -> ReviewerPersona:
        effective_repo_id = body.repo_id or repo_id
        patch_data = body.model_dump(exclude_none=True)
        try:
            updated: ReviewerPersona | None = None
            for rp in _candidate_repo_paths(
                effective_repo_id, request, for_mutation=True
            ):
                updated = update_persona(
                    persona_id=persona_id,
                    patch=patch_data,
                    data_dir=ctx.current_data_dir(),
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

    @router.delete("/api/personas/{persona_id}")
    def delete_persona_endpoint(
        persona_id: str,
        request: Request,
        repo_id: str | None = Query(default=None),
    ) -> dict[str, Any]:
        try:
            deleted = False
            for rp in _candidate_repo_paths(repo_id, request, for_mutation=True):
                deleted = delete_persona(
                    persona_id=persona_id,
                    data_dir=ctx.current_data_dir(),
                    repo_path=rp,
                )
                if deleted:
                    break
        except (BuiltinPersonaProtectedError, PersonaError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(
                status_code=404, detail=f"Persona not found: {persona_id}"
            )
        return {"deleted": True, "id": persona_id}

    @router.get("/api/personas/{persona_id}/export")
    def export_persona_endpoint(
        persona_id: str,
        request: Request,
        repo_id: str | None = Query(default=None),
    ) -> dict[str, str]:
        exported: tuple[str, str] | None = None
        for rp in _candidate_repo_paths(repo_id, request, for_mutation=False):
            exported = export_persona(
                persona_id=persona_id,
                data_dir=ctx.current_data_dir(),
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

    @router.post("/api/distill/rejection", response_model=StyleRule)
    def distill_rejection(body: DistillRejectionRequest) -> StyleRule:
        if not body.reason.strip():
            raise HTTPException(
                status_code=400, detail="Rejection reason must not be empty."
            )
        return distill_rejection_safe(
            reason=body.reason,
            snippet=body.snippet,
            scope=body.scope,
        )

    return router
