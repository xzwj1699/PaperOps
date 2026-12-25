"""Two-layer style rule loader merging builtin generic rules with private user/advisor profiles."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import tempfile
from typing import Any, Literal
import uuid

import yaml

from .models import PaperOpsSettings, StyleRule, new_id


BUILTIN_RULES: list[StyleRule] = [
    StyleRule(
        id="builtin_crucially",
        scope="builtin",
        category="banned_term",
        pattern=r"\bCrucially\b",
        description="Avoid LLM filler adverb 'Crucially'; state the technical fact directly.",
        severity="minor",
        enabled=True,
        source_note="builtin:de_ai",
    ),
    StyleRule(
        id="builtin_by_contrast",
        scope="builtin",
        category="banned_term",
        pattern=r"\bBy contrast,",
        description="Overused AI transition 'By contrast,'; use a concrete subject-led comparison.",
        severity="style",
        enabled=True,
        source_note="builtin:de_ai",
    ),
    StyleRule(
        id="builtin_gracefully_degrades",
        scope="builtin",
        category="banned_term",
        pattern=r"\bgracefully degrades\b",
        description="Vague claim 'gracefully degrades'; quantify throughput or tail-latency impact.",
        severity="minor",
        enabled=True,
        source_note="builtin:claim",
    ),
    StyleRule(
        id="builtin_delve",
        scope="builtin",
        category="banned_term",
        pattern=r"\bdelve(s|d|ing)?\b",
        description="Classic AI wording 'delve'; prefer 'analyze', 'examine', or 'evaluate'.",
        severity="style",
        enabled=True,
        source_note="builtin:de_ai",
    ),
    StyleRule(
        id="builtin_seamless",
        scope="builtin",
        category="banned_term",
        pattern=r"\bseamless(ly)?\b",
        description="Marketing language 'seamless(ly)'; explain the concrete integration mechanism.",
        severity="minor",
        enabled=True,
        source_note="builtin:de_ai",
    ),
    StyleRule(
        id="builtin_novel_framework",
        scope="builtin",
        category="banned_term",
        pattern=r"\bnovel framework\b",
        description="Avoid self-praising boilerplate 'novel framework'; let concrete contributions speak.",
        severity="style",
        enabled=True,
        source_note="builtin:de_ai",
    ),
    StyleRule(
        id="builtin_first_second_third",
        scope="builtin",
        category="structure",
        pattern=r"\bFirst,\b.{0,220}\bSecond,\b.{0,220}\bThird,\b",
        description="Formulaic 'First, ... Second, ... Third, ...' prose rhythm; vary paragraph structure.",
        severity="style",
        enabled=True,
        source_note="builtin:de_ai",
    ),
    StyleRule(
        id="builtin_em_dash",
        scope="builtin",
        category="punctuation",
        pattern=r"(---|—)",
        description="Em-dash usage; excessive em-dashes are a common LLM writing tell in systems papers.",
        severity="style",
        enabled=True,
        source_note="builtin:punctuation",
    ),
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
        id="builtin_unquantified_significant",
        scope="builtin",
        category="claim",
        pattern=r"\bsignificant(ly)?\s+(faster|better|higher|lower|improvement|speedup)\b",
        description="Unquantified performance adjective; report the exact measured speedup or delta.",
        severity="minor",
        enabled=True,
        source_note="builtin:claim",
    ),
]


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

    scope: Literal["personal", "advisor"] = (
        "advisor" if rule.scope == "advisor" else "personal"
    )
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
                new_scope = clean_patch.get("scope", scope_lit)
                updated_rule = item.model_copy(update=clean_patch)
                if new_scope != scope_lit and new_scope in ("personal", "advisor"):
                    rules.pop(idx)
                    save_profile_rules(scope_lit, rules, data_dir)
                    target_scope: Literal["personal", "advisor"] = new_scope
                    return upsert_rule(
                        updated_rule.model_copy(update={"scope": target_scope}),
                        data_dir,
                    )
                rules[idx] = updated_rule.model_copy(update={"scope": scope_lit})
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


# --- User Settings (ui_language, review_language) ---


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
) -> str:
    """Validate and copy an image file into {data_dir}/attachments/{uuid12}{ext}, returning its API URL."""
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
    attachments_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex[:12]}{ext}"
    dest = attachments_dir / filename
    shutil.copy2(src, dest)
    return f"/api/attachments/{filename}"
