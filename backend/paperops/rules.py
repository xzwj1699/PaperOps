"""Two-layer style rule loader merging builtin generic rules with private user/advisor profiles."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import tempfile
from typing import Any, Literal
import uuid

import yaml

from .models import PaperOpsSettings, StyleRule, new_id


class RulePackError(ValueError):
    """Raised when a YAML rule pack or regex pattern is invalid."""


class RulePackNotFoundError(LookupError):
    """Raised when a requested preset rule pack ID does not exist."""


BUILTIN_RULES: list[StyleRule] = [
    StyleRule(
        id="builtin_todo_marker",
        scope="builtin",
        category="structure",
        pattern=r"\b(TODO|FIXME|XXX|TBD)\b",
        description="Unresolved draft marker left in LaTeX source.",
        severity="major",
        enabled=True,
        source_note="builtin:hygiene",
    ),
    StyleRule(
        id="builtin_empty_cite",
        scope="builtin",
        category="structure",
        pattern=r"\\cite\{\s*\}",
        description="Empty \\cite{} command with no bibliography key.",
        severity="critical",
        enabled=True,
        source_note="builtin:hygiene",
    ),
    StyleRule(
        id="builtin_empty_ref",
        scope="builtin",
        category="structure",
        pattern=r"\\(?:ref|eqref|autoref|cref)\{\s*\}",
        description="Empty cross-reference command (\\ref / \\eqref / \\cref / \\autoref).",
        severity="critical",
        enabled=True,
        source_note="builtin:hygiene",
    ),
]


def normalize_profile_scope(scope: str) -> Literal["personal", "advisor"]:
    """Map 'team' and 'advisor' to the shared team/lab profile ('advisor.yaml'); others to 'personal'."""
    if scope in ("advisor", "team"):
        return "advisor"
    return "personal"


def get_data_dir(data_dir: Path | str | None = None) -> Path:
    """Resolve the PaperOps private data directory (defaults to ~/.paperops)."""
    if data_dir is not None:
        base = Path(data_dir).expanduser()
    else:
        env_dir = os.environ.get("PAPEROPS_DATA_DIR") or os.environ.get("PAPEROPS_HOME")
        base = Path(env_dir).expanduser() if env_dir else Path.home() / ".paperops"
    base.mkdir(parents=True, exist_ok=True)
    return base


def get_profiles_dir(data_dir: Path | str | None = None) -> Path:
    """Return the private profiles directory inside the PaperOps data dir."""
    profiles = get_data_dir(data_dir) / "profiles"
    profiles.mkdir(parents=True, exist_ok=True)
    return profiles


def ensure_default_profiles(data_dir: Path | str | None = None) -> tuple[Path, Path]:
    """Create private personal.yaml and advisor.yaml profile files if absent."""
    profiles = get_profiles_dir(data_dir)
    personal_path = profiles / "personal.yaml"
    advisor_path = profiles / "advisor.yaml"

    if not personal_path.exists():
        personal_path.write_text(
            "# PaperOps private personal writing taste rules (never committed to paper repos)\n"
            "rules: []\n",
            encoding="utf-8",
        )
    if not advisor_path.exists():
        advisor_path.write_text(
            "# PaperOps private advisor review preferences (never committed to paper repos)\n"
            "rules: []\n",
            encoding="utf-8",
        )
    return personal_path, advisor_path


def _overrides_path(data_dir: Path | str | None = None) -> Path:
    return get_profiles_dir(data_dir) / "builtin_overrides.yaml"


def _load_builtin_overrides(data_dir: Path | str | None = None) -> dict[str, dict[str, Any]]:
    path = _overrides_path(data_dir)
    if not path.exists():
        return {}
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    if isinstance(raw, dict):
        return {str(k): v for k, v in raw.items() if isinstance(v, dict)}
    return {}


def _save_builtin_overrides(
    overrides: dict[str, dict[str, Any]], data_dir: Path | str | None = None
) -> None:
    path = _overrides_path(data_dir)
    path.write_text(
        yaml.safe_dump(overrides, sort_keys=True, allow_unicode=True),
        encoding="utf-8",
    )


def load_profile_rules(
    scope: Literal["personal", "advisor"],
    data_dir: Path | str | None = None,
) -> list[StyleRule]:
    """Load rules from ~/.paperops/profiles/{scope}.yaml."""
    ensure_default_profiles(data_dir)
    path = get_profiles_dir(data_dir) / f"{scope}.yaml"
    if not path.exists():
        return []
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    items: list[Any] = []
    if isinstance(raw, dict):
        items = raw.get("rules") or []
    elif isinstance(raw, list):
        items = raw

    rules: list[StyleRule] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        data = dict(item)
        data["scope"] = scope
        if not data.get("id"):
            data["id"] = new_id(scope[:3])
        try:
            rules.append(StyleRule(**data))
        except Exception:
            continue
    return rules


def save_profile_rules(
    scope: Literal["personal", "advisor"],
    rules: list[StyleRule],
    data_dir: Path | str | None = None,
) -> Path:
    """Persist personal or advisor rules into ~/.paperops/profiles/{scope}.yaml."""
    ensure_default_profiles(data_dir)
    path = get_profiles_dir(data_dir) / f"{scope}.yaml"
    payload = {
        "rules": [
            r.model_copy(update={"scope": scope}).model_dump(mode="json")
            for r in rules
        ]
    }
    header = (
        f"# PaperOps private {scope} writing rules (stored locally outside paper repos)\n"
    )
    path.write_text(
        header + yaml.safe_dump(payload, sort_keys=False, allow_unicode=True),
        encoding="utf-8",
    )
    return path


def merge_profile_rules(
    scope: Literal["personal", "advisor"],
    incoming: list[StyleRule],
    data_dir: Path | str | None = None,
) -> list[StyleRule]:
    """Merge new rules into a private profile, deduplicating by pattern+category or id."""
    existing = load_profile_rules(scope, data_dir)
    by_id = {r.id: idx for idx, r in enumerate(existing)}
    by_key = {(r.category, r.pattern.strip().lower()): idx for idx, r in enumerate(existing)}

    merged = list(existing)
    for raw_rule in incoming:
        rule = raw_rule.model_copy(update={"scope": scope})
        key = (rule.category, rule.pattern.strip().lower())
        if rule.id in by_id:
            merged[by_id[rule.id]] = rule
        elif key in by_key:
            idx = by_key[key]
            merged[idx] = merged[idx].model_copy(
                update={
                    "description": rule.description or merged[idx].description,
                    "source_note": rule.source_note or merged[idx].source_note,
                }
            )
        else:
            by_id[rule.id] = len(merged)
            by_key[key] = len(merged)
            merged.append(rule)

    save_profile_rules(scope, merged, data_dir)
    return merged


def load_all_rules(data_dir: Path | str | None = None) -> list[StyleRule]:
    """Return merged builtin + personal + advisor rules."""
    ensure_default_profiles(data_dir)
    overrides = _load_builtin_overrides(data_dir)
    builtins: list[StyleRule] = []
    for base in BUILTIN_RULES:
        ov = overrides.get(base.id)
        if ov and ov.get("_deleted"):
            continue
        if ov:
            valid_ov = {k: v for k, v in ov.items() if k != "_deleted" and v is not None}
            builtins.append(base.model_copy(update=valid_ov))
        else:
            builtins.append(base.model_copy())

    personal = load_profile_rules("personal", data_dir)
    advisor = load_profile_rules("advisor", data_dir)
    return builtins + personal + advisor


def upsert_rule(rule: StyleRule, data_dir: Path | str | None = None) -> StyleRule:
    """Create or update a rule in its corresponding layer."""
    if rule.scope == "builtin":
        # Store custom builtin-scoped additions in personal unless matching an existing builtin ID.
        builtin_ids = {r.id for r in BUILTIN_RULES}
        if rule.id in builtin_ids:
            overrides = _load_builtin_overrides(data_dir)
            overrides[rule.id] = rule.model_dump(mode="json")
            _save_builtin_overrides(overrides, data_dir)
            return rule
        rule = rule.model_copy(update={"scope": "personal"})

    scope: Literal["personal", "advisor"] = normalize_profile_scope(rule.scope)
    rule = rule.model_copy(update={"scope": scope})
    existing = load_profile_rules(scope, data_dir)
    updated = False
    for idx, item in enumerate(existing):
        if item.id == rule.id:
            existing[idx] = rule
            updated = True
            break
    if not updated:
        existing.append(rule)
    save_profile_rules(scope, existing, data_dir)
    return rule


def patch_rule(
    rule_id: str,
    patch: dict[str, Any],
    data_dir: Path | str | None = None,
) -> StyleRule | None:
    """Partially update an existing rule across builtin, personal, or advisor layers."""
    clean_patch = {k: v for k, v in patch.items() if v is not None}

    for base in BUILTIN_RULES:
        if base.id == rule_id:
            overrides = _load_builtin_overrides(data_dir)
            cur_ov = dict(overrides.get(rule_id, {}))
            cur_ov.pop("_deleted", None)
            cur_ov.update(clean_patch)
            cur_ov["scope"] = "builtin"
            overrides[rule_id] = cur_ov
            _save_builtin_overrides(overrides, data_dir)
            return base.model_copy(update=cur_ov)

    for scope in ("personal", "advisor"):
        scope_lit: Literal["personal", "advisor"] = scope
        rules = load_profile_rules(scope_lit, data_dir)
        for idx, item in enumerate(rules):
            if item.id == rule_id:
                raw_new_scope = clean_patch.get("scope", scope_lit)
                new_scope = (
                    normalize_profile_scope(str(raw_new_scope))
                    if raw_new_scope in ("personal", "advisor", "team")
                    else scope_lit
                )
                updated_rule = item.model_copy(
                    update={**clean_patch, "scope": new_scope}
                )
                if new_scope != scope_lit:
                    rules.pop(idx)
                    save_profile_rules(scope_lit, rules, data_dir)
                    return upsert_rule(updated_rule, data_dir)
                rules[idx] = updated_rule
                save_profile_rules(scope_lit, rules, data_dir)
                return rules[idx]
    return None


def delete_rule(rule_id: str, data_dir: Path | str | None = None) -> bool:
    """Delete a personal/advisor rule, or soft-delete a builtin rule override."""
    for base in BUILTIN_RULES:
        if base.id == rule_id:
            overrides = _load_builtin_overrides(data_dir)
            overrides[rule_id] = {"_deleted": True}
            _save_builtin_overrides(overrides, data_dir)
            return True

    for scope in ("personal", "advisor"):
        scope_lit: Literal["personal", "advisor"] = scope
        rules = load_profile_rules(scope_lit, data_dir)
        kept = [r for r in rules if r.id != rule_id]
        if len(kept) != len(rules):
            save_profile_rules(scope_lit, kept, data_dir)
            return True
    return False


# --- Opt-In YAML Rule Packs (Presets, Import, Export) ---


_VALID_RULE_CATEGORIES: frozenset[str] = frozenset(
    {"banned_term", "punctuation", "structure", "claim", "figure", "custom"}
)
_VALID_RULE_SEVERITIES: frozenset[str] = frozenset(
    {"critical", "major", "minor", "style"}
)
_PRESET_ORDER: dict[str, int] = {
    "de-ai-writing": 0,
    "quantitative-claims": 1,
    "concise-academic": 2,
}


def _preset_rules_dirs() -> list[Path]:
    pkg_root = Path(__file__).resolve().parent
    repo_root = pkg_root.parents[1]
    return [
        repo_root / "presets" / "rules",
        pkg_root / "_presets_rules",
    ]


def _validate_and_build_rule(
    raw: dict[str, Any],
    *,
    scope: Literal["personal", "advisor"],
    default_source_note: str,
) -> StyleRule:
    pattern = str(raw.get("pattern") or "").strip()
    if not pattern:
        raise RulePackError("Every rule in a YAML pack must have a non-empty 'pattern'.")
    try:
        re.compile(pattern)
    except re.error as exc:
        raise RulePackError(f"Invalid regex pattern {pattern!r}: {exc}") from exc

    category = str(raw.get("category") or "custom").strip()
    if category not in _VALID_RULE_CATEGORIES:
        category = "custom"
    severity = str(raw.get("severity") or "style").strip()
    if severity not in _VALID_RULE_SEVERITIES:
        severity = "style"
    rule_id = str(raw.get("id") or "").strip() or new_id("pack")
    description = str(raw.get("description") or "").strip()
    enabled = bool(raw.get("enabled", True))
    source_note = str(raw.get("source_note") or default_source_note).strip()

    return StyleRule(
        id=rule_id,
        scope=scope,
        category=category,  # type: ignore[arg-type]
        pattern=pattern,
        description=description,
        severity=severity,  # type: ignore[arg-type]
        enabled=enabled,
        source_note=source_note,
    )


def list_rule_presets() -> list[dict[str, Any]]:
    """Discover all opt-in YAML rule packs under presets/rules/."""
    presets: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    for directory in _preset_rules_dirs():
        if not directory.is_dir():
            continue
        for path in sorted(directory.iterdir()):
            if not path.is_file() or path.suffix.lower() not in (".yaml", ".yml"):
                continue
            try:
                loaded = yaml.safe_load(path.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(loaded, dict):
                continue
            pack_id = str(loaded.get("id") or path.stem).strip()
            if not pack_id or pack_id in seen_ids:
                continue
            raw_rules = loaded.get("rules") or []
            if not isinstance(raw_rules, list):
                continue

            parsed_rules: list[dict[str, Any]] = []
            for item in raw_rules:
                if not isinstance(item, dict):
                    continue
                try:
                    built = _validate_and_build_rule(
                        item,
                        scope="personal",
                        default_source_note=f"preset:{pack_id}",
                    )
                    parsed_rules.append(built.model_dump(mode="json"))
                except RulePackError:
                    continue

            seen_ids.add(pack_id)
            presets.append(
                {
                    "id": pack_id,
                    "name": str(loaded.get("name") or pack_id).strip(),
                    "name_zh": str(loaded.get("name_zh") or loaded.get("name") or pack_id).strip(),
                    "description": str(loaded.get("description") or "").strip(),
                    "description_zh": str(
                        loaded.get("description_zh") or loaded.get("description") or ""
                    ).strip(),
                    "rule_count": len(parsed_rules),
                    "rules": parsed_rules,
                }
            )

    presets.sort(key=lambda p: (_PRESET_ORDER.get(p["id"], 99), p["id"]))
    return presets


def import_rule_pack(
    *,
    preset_id: str | None = None,
    yaml_text: str | None = None,
    scope: str = "personal",
    data_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Import rules from a bundled preset pack or custom YAML text into ~/.paperops/profiles/."""
    target_scope = normalize_profile_scope(scope)
    raw_items: list[dict[str, Any]] = []
    source_label = "import:yaml"

    if preset_id and preset_id.strip():
        wanted = preset_id.strip()
        preset = next((p for p in list_rule_presets() if p["id"] == wanted), None)
        if preset is None:
            raise RulePackNotFoundError(f"Rule preset not found: {wanted}")
        raw_items = list(preset["rules"])
        source_label = f"preset:{wanted}"
    elif yaml_text is not None and yaml_text.strip():
        try:
            loaded = yaml.safe_load(yaml_text)
        except yaml.YAMLError as exc:
            raise RulePackError(f"Invalid YAML syntax: {exc}") from exc
        if isinstance(loaded, dict):
            pack_name = str(loaded.get("id") or loaded.get("name") or "").strip()
            if pack_name:
                source_label = f"import:{pack_name}"
            items = loaded.get("rules")
            if not isinstance(items, list):
                raise RulePackError("YAML rule pack must contain a 'rules' list.")
            raw_items = [x for x in items if isinstance(x, dict)]
        elif isinstance(loaded, list):
            raw_items = [x for x in loaded if isinstance(x, dict)]
        else:
            raise RulePackError("YAML rule pack must be a mapping with 'rules' or a list of rules.")
    else:
        raise RulePackError("Provide either 'preset_id' or non-empty 'yaml_text'.")

    if not raw_items:
        raise RulePackError("Rule pack contains no valid rules.")

    validated: list[StyleRule] = [
        _validate_and_build_rule(
            item, scope=target_scope, default_source_note=source_label
        )
        for item in raw_items
    ]

    existing = load_profile_rules(target_scope, data_dir)
    existing_ids = {r.id for r in existing}
    existing_patterns = {r.pattern.strip().lower() for r in existing}

    merged = list(existing)
    imported_rules: list[StyleRule] = []
    skipped = 0

    for rule in validated:
        pat_key = rule.pattern.strip().lower()
        if rule.id in existing_ids or pat_key in existing_patterns:
            skipped += 1
            continue
        existing_ids.add(rule.id)
        existing_patterns.add(pat_key)
        merged.append(rule)
        imported_rules.append(rule)

    if imported_rules:
        save_profile_rules(target_scope, merged, data_dir)

    return {
        "imported": len(imported_rules),
        "skipped": skipped,
        "scope": target_scope,
        "rules": [r.model_dump(mode="json") for r in imported_rules],
    }


def export_rules_yaml(
    scope: str = "all",
    data_dir: Path | str | None = None,
) -> tuple[str, str]:
    """Export rules for the given scope as clean YAML text plus a safe filename."""
    clean_scope = (scope or "all").strip().lower()
    if clean_scope == "all":
        selected = load_all_rules(data_dir)
        file_scope = "all"
    elif clean_scope == "builtin":
        selected = [r for r in load_all_rules(data_dir) if r.scope == "builtin"]
        file_scope = "builtin"
    elif clean_scope == "personal":
        selected = load_profile_rules("personal", data_dir)
        file_scope = "personal"
    elif clean_scope in ("advisor", "team"):
        selected = load_profile_rules("advisor", data_dir)
        file_scope = "team" if clean_scope == "team" else "advisor"
    else:
        raise RulePackError(
            f"Unsupported export scope '{scope}'. Expected all, personal, advisor, team, or builtin."
        )

    payload = {
        "id": f"paperops-rules-{file_scope}",
        "name": f"PaperOps Rules ({file_scope})",
        "rules": [
            {
                "id": r.id,
                "scope": r.scope,
                "category": r.category,
                "pattern": r.pattern,
                "description": r.description,
                "severity": r.severity,
                "enabled": r.enabled,
                "source_note": r.source_note,
            }
            for r in selected
        ],
    }
    yaml_text = (
        f"# PaperOps exported deterministic rules (scope: {file_scope})\n"
        + yaml.safe_dump(payload, sort_keys=False, allow_unicode=True)
    )
    return yaml_text, f"paperops-rules-{file_scope}.yaml"


# --- User Settings (ui_language, review_language, agent_edit_policy) ---


def get_edit_policy_guidance(policy: str) -> str:
    """Return explicit Agent behavioral guidance for the active agent_edit_policy."""
    if policy == "assisted_auto":
        return (
            "assisted_auto: Prose and argument changes remain proposal-only (Plan A / Plan B PR). "
            "Mechanical fixes (compile errors, missing macros, table/figure layout) may be edited "
            "directly only when clearly needed and MUST immediately record a reversible Change "
            "Receipt via `paperops change record` (or MCP `paperops_record_change`)."
        )
    return (
        "review_first: Proposal-only mode. NEVER directly edit `.tex` files on disk; "
        "propose all manuscript edits as Plan A / Plan B diffs via `paperops pr create` "
        "and wait for human review and apply."
    )


def get_comment_intent_guidance(
    kind: str, policy: str = "review_first"
) -> dict[str, str]:
    """Return strict dual-intent metadata (`discuss_only` vs `propose_pr`) for a user comment."""
    if kind == "request_changes":
        return {
            "intent": "propose_pr",
            "intent_guidance": (
                "Revision requested (`request_changes`). Draft an updated Plan A / Plan B proposal "
                "via `paperops pr create --supersedes <old_pr_id>` (do NOT directly overwrite prose "
                "on disk), then reply with `--linked-pr-id <new_pr_id>` and `--resolve-comment-id <id>`."
            ),
        }
    if kind == "request_pr":
        return {
            "intent": "propose_pr",
            "intent_guidance": (
                "PR proposal explicitly requested (`request_pr`). Draft a Plan A / Plan B minimal-diff "
                "proposal via `paperops pr create` (pass `--supersedes <old_pr_id>` if replacing an "
                "existing open PR on overlapping lines), then reply with `--linked-pr-id <new_pr_id>` "
                "and `--resolve-comment-id <id>`."
            ),
        }
    policy_note = (
        " Do NOT edit `.tex` files directly."
        if policy != "assisted_auto"
        else " Do NOT edit prose or create an unsolicited PR."
    )
    return {
        "intent": "discuss_only",
        "intent_guidance": (
            "Discussion / question ONLY (`comment`). Answer concisely in the thread via "
            "`paperops comment add --author agent --kind reply --resolve-comment-id <id>`. "
            "Do NOT create an unsolicited PR proposal." + policy_note
        ),
    }


def _settings_path(data_dir: Path | str | None = None) -> Path:
    return get_data_dir(data_dir) / "settings.json"


def load_settings(data_dir: Path | str | None = None) -> PaperOpsSettings:
    """Load persisted UI & review language settings from ~/.paperops/settings.json."""
    path = _settings_path(data_dir)
    if not path.is_file():
        return PaperOpsSettings()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            return PaperOpsSettings(**raw)
    except Exception:
        pass
    return PaperOpsSettings()


def save_settings(
    patch: dict[str, Any], data_dir: Path | str | None = None
) -> PaperOpsSettings:
    """Merge and persist updated settings into ~/.paperops/settings.json."""
    current = load_settings(data_dir)
    clean = {k: v for k, v in patch.items() if v is not None}
    updated = current.model_copy(update=clean)
    path = _settings_path(data_dir)
    path.write_text(
        json.dumps(updated.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return updated


# --- Safe Comment Image Attachments ---


ALLOWED_IMAGE_EXTENSIONS: frozenset[str] = frozenset(
    {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"}
)
IMAGE_MEDIA_TYPES: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
}


def get_allowed_image_roots(
    data_dir: Path | str | None = None,
    repo_paths: list[str | Path] | None = None,
) -> list[Path]:
    """Return the strict allowlist of directories from which PaperOps may read/copy preview images."""
    roots: list[Path] = [
        get_data_dir(data_dir).resolve(),
        (Path.home() / ".gemini" / "antigravity" / "brain").resolve(),
        Path(tempfile.gettempdir()).resolve(),
        Path("/tmp").resolve(),
    ]
    for rp in repo_paths or []:
        try:
            roots.append(Path(rp).expanduser().resolve())
        except OSError:
            continue
    return roots


def is_within_allowed_roots(target: Path, allowed_roots: list[Path]) -> bool:
    for root in allowed_roots:
        try:
            target.relative_to(root)
            return True
        except ValueError:
            continue
    return False


def save_attachment(
    data_dir: Path | str,
    src_path: str,
    allowed_roots: list[Path] | None = None,
    *,
    repo_id: str | None = None,
) -> str:
    """Validate and copy an image file into {data_dir}/attachments/[repo_id/]{uuid12}{ext}, returning its API URL."""
    raw = Path(src_path).expanduser()
    raw_ext = raw.suffix.lower()
    if raw_ext not in ALLOWED_IMAGE_EXTENSIONS:
        raise ValueError(
            f"Unsupported image extension '{raw_ext}'. Allowed: {sorted(ALLOWED_IMAGE_EXTENSIONS)}"
        )
    src = raw.resolve()
    ext = src.suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTENSIONS:
        raise ValueError(
            f"Unsupported image extension '{ext}'. Allowed: {sorted(ALLOWED_IMAGE_EXTENSIONS)}"
        )
    if allowed_roots is not None and not is_within_allowed_roots(src, allowed_roots):
        raise ValueError(
            f"Refusing to attach image outside allowed directories: {src_path}"
        )
    if not src.is_file():
        raise ValueError(f"Attachment file does not exist: {src_path}")
    attachments_dir = get_data_dir(data_dir) / "attachments"
    if repo_id:
        attachments_dir = attachments_dir / repo_id
    attachments_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex[:12]}{ext}"
    dest = attachments_dir / filename
    shutil.copy2(src, dest)
    if repo_id:
        return f"/api/repos/{repo_id}/attachments/{filename}"
    return f"/api/attachments/{filename}"
