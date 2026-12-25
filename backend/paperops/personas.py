"""Pluggable Markdown / SKILL.md-compatible Reviewer Personas engine."""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any, Literal
import uuid

import yaml

from .models import PersonaScope, PersonaSourceTag, ReviewerPersona
from .rules import get_data_dir


_VALID_SOURCE_TAGS: frozenset[str] = frozenset({"advisor", "pc", "de_ai", "external"})
_VALID_COLORS: frozenset[str] = frozenset(
    {"indigo", "amber", "purple", "rose", "emerald", "sky", "slate"}
)
_PERSONA_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_FRONTMATTER_RE = re.compile(r"^\ufeff?\s*---\r?\n(.*?)\r?\n---\s*(?:\r?\n(.*))?$", re.DOTALL)
_HEADING_RE = re.compile(r"^\s*#{1,3}\s+(.+?)\s*$", re.MULTILINE)


BUILTIN_PERSONAS: list[ReviewerPersona] = [
    ReviewerPersona(
        id="venue-reviewer",
        name="Venue Reviewer",
        name_zh="目标会议审稿人",
        description="Adapts rigor and review criteria to the repository's configured target venue.",
        description_zh="根据论文配置的目标会议/期刊标准，审查创新性、方法严谨性与对比公平性。",
        source_tag="pc",
        color="indigo",
        scope="builtin",
        enabled=True,
        origin="builtin",
        prompt=(
            "Act as an experienced Program Committee reviewer for the manuscript's configured target venue.\n"
            "Evaluate:\n"
            "1. Novelty & positioning relative to the closest prior work.\n"
            "2. Methodological rigor, experimental/empirical validity, and baseline fairness.\n"
            "3. Clarity of scope, threat-to-validity disclosures, and reproducibility details.\n"
            "Prioritize concrete, actionable issues with verbatim LaTeX excerpts and exact line numbers."
        ),
    ),
    ReviewerPersona(
        id="claims-logic",
        name="Claims & Logic Auditor",
        name_zh="逻辑与声明核查",
        description="Audits claim-to-evidence alignment, hidden assumptions, and notation consistency across any field.",
        description_zh="核查论断与证据是否一一对应、隐含前提是否交代、前后术语与符号是否一致。",
        source_tag="advisor",
        color="amber",
        scope="builtin",
        enabled=True,
        origin="builtin",
        prompt=(
            "Act as a meticulous senior advisor auditing claims and logical soundness.\n"
            "Check:\n"
            "1. Every quantitative or qualitative claim in the Abstract and Introduction matches the actual evidence in later sections.\n"
            "2. Unstated assumptions, subtle scope leaps, and undefined or inconsistent symbols/terms.\n"
            "3. Whether figures, tables, and takeaways genuinely support the narrative claims.\n"
            "Respect human-polished prose and recommend minimal, targeted fixes."
        ),
    ),
    ReviewerPersona(
        id="writing-deai",
        name="Writing & De-AI Editor",
        name_zh="写作与去 AI 味",
        description="Tightens clarity, narrative rhythm, and removes LLM clichés while preserving author voice.",
        description_zh="打磨行文节奏与学术表达，消除典型 AI 套话、重复转折与冗余修饰。",
        source_tag="de_ai",
        color="purple",
        scope="builtin",
        enabled=True,
        origin="builtin",
        prompt=(
            "Act as a senior academic editor focused on clarity, conciseness, and authentic human scholarly prose.\n"
            "Flag:\n"
            "1. LLM clichés, filler transitions (e.g., consecutive 'However,', 'Crucially,', 'By contrast,'), and trailing participle clauses.\n"
            "2. Overly dense parenthetical dumps, vague marketing adjectives, and formulaic triplet lists.\n"
            "3. Awkward sentence transitions or bloated paragraphs that obscure the technical takeaway.\n"
            "Propose crisp minimal edits that preserve technical accuracy and the author's voice."
        ),
    ),
    ReviewerPersona(
        id="devils-advocate",
        name="Devil's Advocate",
        name_zh="魔鬼代言人",
        description="Surfaces the 2–3 sharpest rejection arguments before real reviewers see the paper.",
        description_zh="站在最挑剔审稿人的立场，提前找出最容易导致拒稿的 2–3 个致命弱点。",
        source_tag="pc",
        color="rose",
        scope="builtin",
        enabled=True,
        origin="builtin",
        prompt=(
            "Act as a tough, constructive Devil's Advocate reviewer looking for the strongest reasons to reject this paper.\n"
            "Focus strictly on the 2–3 highest-impact weaknesses (ignore minor typos):\n"
            "1. Unconvincing motivation or questionable problem significance.\n"
            "2. Missing key ablations, sensitivity analyses, counterexamples, or failure-mode discussions.\n"
            "3. Overstated generality or weak differentiation from prior art.\n"
            "For each weakness, explain why a reviewer would push back and suggest the concrete fix or clarification."
        ),
    ),
]

_BUILTIN_BY_ID: dict[str, ReviewerPersona] = {p.id: p for p in BUILTIN_PERSONAS}

# Backwards-compatible aliases for legacy hardcoded persona keys
_LEGACY_PERSONA_ALIASES: dict[str, str] = {
    "pc": "venue-reviewer",
    "advisor": "claims-logic",
    "de_ai": "writing-deai",
}


class PersonaError(Exception):
    """Base error for persona CRUD and import operations."""


class BuiltinPersonaProtectedError(PersonaError):
    """Raised when attempting to delete a built-in persona."""


def _slugify_id(raw: str) -> str:
    slug = re.sub(r"[^a-z0-9_-]+", "-", raw.strip().lower()).strip("-_")
    slug = re.sub(r"-{2,}", "-", slug)
    if not slug or not slug[0].isalnum():
        slug = f"persona-{uuid.uuid4().hex[:8]}"
    return slug[:64]


def _validate_persona_id(persona_id: str) -> str:
    cleaned = persona_id.strip().lower()
    if not _PERSONA_ID_RE.match(cleaned):
        raise PersonaError(
            f"Invalid persona id '{persona_id}'. Use lowercase letters, digits, '-' or '_'."
        )
    return cleaned


def _personal_personas_dir(data_dir: Path | str | None = None) -> Path:
    d = get_data_dir(data_dir) / "personas"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _repo_personas_dir(repo_path: Path | str) -> Path:
    return Path(repo_path).expanduser().resolve() / ".paperops" / "personas"


def _overrides_path(data_dir: Path | str | None = None) -> Path:
    return _personal_personas_dir(data_dir) / "_overrides.json"


def _load_builtin_overrides(
    data_dir: Path | str | None = None,
) -> dict[str, dict[str, Any]]:
    path = _overrides_path(data_dir)
    if not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        if isinstance(raw, dict):
            return {str(k): v for k, v in raw.items() if isinstance(v, dict)}
    except Exception:
        pass
    return {}


def _save_builtin_overrides(
    overrides: dict[str, dict[str, Any]],
    data_dir: Path | str | None = None,
) -> None:
    path = _overrides_path(data_dir)
    path.write_text(
        json.dumps(overrides, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def _coerce_source_tag(value: Any, default: PersonaSourceTag = "pc") -> PersonaSourceTag:
    s = str(value or "").strip().lower()
    if s in _VALID_SOURCE_TAGS:
        return s  # type: ignore[return-value]
    return default


def _coerce_color(value: Any, default: str = "indigo") -> str:
    s = str(value or "").strip().lower()
    return s if s in _VALID_COLORS else default


def _humanize_stem(filename: str) -> str:
    stem = Path(filename).stem if filename else ""
    if stem.lower() == "skill":
        stem = Path(filename).parent.name or "Imported Skill"
    cleaned = re.sub(r"[-_]+", " ", stem).strip()
    return cleaned.title() if cleaned else "Custom Reviewer"


def parse_persona_content(
    content: str,
    filename: str = "",
    scope: PersonaScope = "personal",
) -> ReviewerPersona:
    """Parse SKILL.md / .mdc / .md / .yaml content into a normalized ReviewerPersona."""
    raw_text = content.strip()
    if not raw_text:
        raise PersonaError("Persona content must not be empty.")

    meta: dict[str, Any] = {}
    body = raw_text
    origin_default = (
        f"imported:{Path(filename).name}" if filename else "imported:markdown"
    )

    fm_match = _FRONTMATTER_RE.match(content)
    if fm_match:
        fm_raw = fm_match.group(1) or ""
        body_raw = (fm_match.group(2) or "").strip()
        try:
            loaded = yaml.safe_load(fm_raw)
            if isinstance(loaded, dict):
                meta = loaded
        except yaml.YAMLError as exc:
            raise PersonaError(f"Invalid YAML frontmatter: {exc}") from exc
        body = body_raw
    elif filename.lower().endswith((".yaml", ".yml")):
        try:
            loaded = yaml.safe_load(raw_text)
            if isinstance(loaded, dict):
                meta = loaded
                body = str(
                    meta.get("prompt")
                    or meta.get("system_prompt")
                    or meta.get("instructions")
                    or meta.get("body")
                    or ""
                ).strip()
        except yaml.YAMLError as exc:
            raise PersonaError(f"Invalid YAML persona file: {exc}") from exc

    # Extract fallback name from first Markdown heading or filename stem
    heading_match = _HEADING_RE.search(body) if body else None
    name = str(meta.get("name") or "").strip()
    if not name and heading_match:
        name = heading_match.group(1).strip()
    if not name:
        name = _humanize_stem(filename)

    name_zh = str(meta.get("name_zh") or "").strip()

    description = str(meta.get("description") or "").strip()
    if not description and body:
        for para in re.split(r"\r?\n\s*\r?\n", body):
            line = para.strip()
            if not line or line.startswith("#") or line.startswith("```"):
                continue
            description = re.sub(r"\s+", " ", line)[:180]
            break
    description_zh = str(meta.get("description_zh") or "").strip()

    prompt = body or str(meta.get("prompt") or description or name).strip()
    if not prompt:
        raise PersonaError("Persona prompt body must not be empty.")

    raw_id = str(meta.get("id") or (Path(filename).stem if filename and Path(filename).stem.lower() != "skill" else name))
    persona_id = _slugify_id(raw_id)

    source_tag = _coerce_source_tag(meta.get("source_tag"), default="pc")
    color = _coerce_color(meta.get("color"), default="indigo")
    enabled = bool(meta.get("enabled", True))
    origin = str(meta.get("origin") or origin_default).strip() or origin_default

    return ReviewerPersona(
        id=persona_id,
        name=name,
        name_zh=name_zh,
        description=description,
        description_zh=description_zh,
        source_tag=source_tag,
        color=color,
        scope=scope,
        enabled=enabled,
        prompt=prompt,
        origin=origin,
    )


def render_persona_markdown(persona: ReviewerPersona) -> str:
    """Serialize a ReviewerPersona to GitHub-sharable Markdown + YAML frontmatter."""
    frontmatter: dict[str, Any] = {
        "id": persona.id,
        "name": persona.name,
    }
    if persona.name_zh:
        frontmatter["name_zh"] = persona.name_zh
    if persona.description:
        frontmatter["description"] = persona.description
    if persona.description_zh:
        frontmatter["description_zh"] = persona.description_zh
    frontmatter["source_tag"] = persona.source_tag
    frontmatter["color"] = persona.color
    frontmatter["enabled"] = persona.enabled
    if persona.origin:
        frontmatter["origin"] = persona.origin

    fm_yaml = yaml.safe_dump(
        frontmatter, sort_keys=False, allow_unicode=True
    ).strip()
    return f"---\n{fm_yaml}\n---\n\n{persona.prompt.strip()}\n"


def _load_dir_personas(
    directory: Path, scope: PersonaScope
) -> list[ReviewerPersona]:
    if not directory.is_dir():
        return []
    results: list[ReviewerPersona] = []
    for path in sorted(directory.iterdir()):
        if not path.is_file() or path.name.startswith("_") or path.name.startswith("."):
            continue
        if path.suffix.lower() not in (".md", ".mdc", ".yaml", ".yml"):
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
            parsed = parse_persona_content(text, filename=path.name, scope=scope)
            # File stem anchors stable ID if frontmatter omitted id
            if scope == "repo" and not parsed.origin.startswith("repo:"):
                parsed = parsed.model_copy(
                    update={"origin": f"repo:.paperops/personas/{path.name}"}
                )
            results.append(parsed)
        except Exception:
            continue
    return results


def list_personas(
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> list[ReviewerPersona]:
    """Load merged 3-layer personas: builtins (+ overrides) -> personal -> repo-shared."""
    overrides = _load_builtin_overrides(data_dir)
    builtins: list[ReviewerPersona] = []
    for base in BUILTIN_PERSONAS:
        ov = overrides.get(base.id)
        if ov:
            clean_ov = {
                k: v
                for k, v in ov.items()
                if k in ("name", "name_zh", "description", "description_zh", "source_tag", "color", "prompt", "enabled")
                and v is not None
            }
            builtins.append(base.model_copy(update=clean_ov))
        else:
            builtins.append(base.model_copy())

    personal = _load_dir_personas(_personal_personas_dir(data_dir), scope="personal")
    repo_shared = (
        _load_dir_personas(_repo_personas_dir(repo_path), scope="repo")
        if repo_path
        else []
    )

    # Deduplicate by id (later layer does not overwrite builtin id)
    seen: set[str] = set()
    merged: list[ReviewerPersona] = []
    for item in builtins + personal + repo_shared:
        if item.id in seen:
            continue
        seen.add(item.id)
        merged.append(item)
    return merged


def get_persona(
    persona_id: str,
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> ReviewerPersona | None:
    target = persona_id.strip().lower()
    for p in list_personas(data_dir=data_dir, repo_path=repo_path):
        if p.id == target:
            return p
    return None


def _save_persona_file(
    persona: ReviewerPersona,
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> Path:
    pid = _validate_persona_id(persona.id)
    if persona.scope == "repo":
        if not repo_path:
            raise PersonaError("repo_id is required when saving a repo-scoped persona.")
        target_dir = _repo_personas_dir(repo_path)
    else:
        target_dir = _personal_personas_dir(data_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    dest = (target_dir / f"{pid}.md").resolve()
    dest.relative_to(target_dir.resolve())
    dest.write_text(render_persona_markdown(persona), encoding="utf-8")
    return dest


def create_persona(
    name: str,
    prompt: str,
    persona_id: str | None = None,
    name_zh: str = "",
    description: str = "",
    description_zh: str = "",
    source_tag: PersonaSourceTag = "pc",
    color: str = "indigo",
    scope: Literal["personal", "repo"] = "personal",
    enabled: bool = True,
    origin: str = "custom",
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> ReviewerPersona:
    """Create and persist a new personal or repo-shared persona .md file."""
    clean_name = name.strip()
    clean_prompt = prompt.strip()
    if not clean_name:
        raise PersonaError("Persona name must not be empty.")
    if not clean_prompt:
        raise PersonaError("Persona prompt must not be empty.")

    pid = _validate_persona_id(persona_id) if persona_id else _slugify_id(clean_name)
    if pid in _BUILTIN_BY_ID:
        pid = f"{pid}-custom-{uuid.uuid4().hex[:4]}"

    persona = ReviewerPersona(
        id=pid,
        name=clean_name,
        name_zh=name_zh.strip(),
        description=description.strip(),
        description_zh=description_zh.strip(),
        source_tag=_coerce_source_tag(source_tag),
        color=_coerce_color(color),
        scope=scope,
        enabled=enabled,
        prompt=clean_prompt,
        origin=origin.strip() or "custom",
    )
    _save_persona_file(persona, data_dir=data_dir, repo_path=repo_path)
    return persona


def import_persona(
    content: str,
    filename: str = "",
    scope: Literal["personal", "repo"] = "personal",
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> ReviewerPersona:
    """Parse SKILL.md / .mdc / .md / .yaml and persist as a personal or repo persona."""
    parsed = parse_persona_content(content, filename=filename, scope=scope)
    pid = parsed.id
    if pid in _BUILTIN_BY_ID:
        pid = f"{pid}-imported-{uuid.uuid4().hex[:4]}"
    persona = parsed.model_copy(update={"id": pid, "scope": scope})
    _save_persona_file(persona, data_dir=data_dir, repo_path=repo_path)
    return persona


def update_persona(
    persona_id: str,
    patch: dict[str, Any],
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> ReviewerPersona | None:
    """Update a personal/repo persona file or persist a built-in override."""
    pid = _validate_persona_id(persona_id)
    clean_patch = {
        k: v
        for k, v in patch.items()
        if k in ("name", "name_zh", "description", "description_zh", "source_tag", "color", "prompt", "enabled")
        and v is not None
    }
    if "source_tag" in clean_patch:
        clean_patch["source_tag"] = _coerce_source_tag(clean_patch["source_tag"])
    if "color" in clean_patch:
        clean_patch["color"] = _coerce_color(clean_patch["color"])

    if pid in _BUILTIN_BY_ID:
        overrides = _load_builtin_overrides(data_dir)
        cur = dict(overrides.get(pid, {}))
        cur.update(clean_patch)
        overrides[pid] = cur
        _save_builtin_overrides(overrides, data_dir)
        return _BUILTIN_BY_ID[pid].model_copy(update=cur)

    # Search personal first, then repo-shared
    personal_dir = _personal_personas_dir(data_dir)
    for item in _load_dir_personas(personal_dir, scope="personal"):
        if item.id == pid:
            updated = item.model_copy(update=clean_patch)
            _save_persona_file(updated, data_dir=data_dir)
            return updated

    if repo_path:
        rdir = _repo_personas_dir(repo_path)
        for item in _load_dir_personas(rdir, scope="repo"):
            if item.id == pid:
                updated = item.model_copy(update=clean_patch)
                _save_persona_file(updated, data_dir=data_dir, repo_path=repo_path)
                return updated

    return None


def delete_persona(
    persona_id: str,
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> bool:
    """Delete a personal/repo persona file. Refuses built-in personas."""
    pid = _validate_persona_id(persona_id)
    if pid in _BUILTIN_BY_ID:
        raise BuiltinPersonaProtectedError(
            f"Built-in persona '{pid}' cannot be deleted; disable it instead."
        )

    search_dirs = [_personal_personas_dir(data_dir)]
    if repo_path:
        search_dirs.append(_repo_personas_dir(repo_path))

    for directory in search_dirs:
        if not directory.is_dir():
            continue
        for ext in (".md", ".mdc", ".yaml", ".yml"):
            candidate = (directory / f"{pid}{ext}").resolve()
            try:
                candidate.relative_to(directory.resolve())
            except ValueError:
                continue
            if candidate.is_file():
                candidate.unlink()
                return True
        # Also match by parsed id if filename differed from frontmatter id
        for path in sorted(directory.iterdir()):
            if not path.is_file() or path.name.startswith("_"):
                continue
            if path.suffix.lower() not in (".md", ".mdc", ".yaml", ".yml"):
                continue
            try:
                parsed = parse_persona_content(
                    path.read_text(encoding="utf-8", errors="replace"),
                    filename=path.name,
                )
                if parsed.id == pid:
                    path.unlink()
                    return True
            except Exception:
                continue
    return False


def export_persona(
    persona_id: str,
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> tuple[str, str] | None:
    """Return (filename, markdown_content) for sharing/exporting a persona."""
    found = get_persona(persona_id, data_dir=data_dir, repo_path=repo_path)
    if found is None:
        return None
    return (f"{found.id}.md", render_persona_markdown(found))


def resolve_persona_prompts(
    persona_ids: list[str],
    data_dir: Path | str | None = None,
    repo_path: Path | str | None = None,
) -> list[dict[str, str]]:
    """Resolve requested persona IDs (including legacy aliases) into structured prompt specs."""
    available = {
        p.id: p for p in list_personas(data_dir=data_dir, repo_path=repo_path)
    }
    resolved: list[dict[str, str]] = []
    seen: set[str] = set()
    for raw in persona_ids:
        key = raw.strip().lower()
        if not key:
            continue
        mapped = _LEGACY_PERSONA_ALIASES.get(key, key)
        p = available.get(key) or available.get(mapped)
        if p is None or p.id in seen:
            continue
        seen.add(p.id)
        resolved.append(
            {
                "id": p.id,
                "name": p.name,
                "source_tag": p.source_tag,
                "prompt": p.prompt,
            }
        )
    return resolved
