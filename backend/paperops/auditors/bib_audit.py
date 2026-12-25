"""Deterministic BibTeX auditor with optional DBLP arXiv-upgrade detection."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from difflib import SequenceMatcher
import json
from pathlib import Path
import re
from typing import Callable
from urllib.parse import quote_plus
from urllib.request import Request, urlopen

from ..models import PaperRepo

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

_SKIP_DIRS = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "build",
    "output",
    "dist",
    "__pycache__",
    ".pytest_cache",
}

_ENTRY_START_RE = re.compile(r"@([A-Za-z]+)\s*([\{\(])")
_ARXIV_MARKER_RE = re.compile(r"\b(?:arxiv|corr)\b", re.IGNORECASE)
_NON_ALNUM_RE = re.compile(r"[^a-z0-9\s]+")
_WS_RE = re.compile(r"\s+")

DBLP_API_URL = "https://dblp.org/search/publ/api"


@dataclass
class BibEntry:
    entry_type: str
    key: str
    fields: dict[str, str]
    line_start: int
    line_end: int
    raw_text: str


def _clean_bib_value(raw: str) -> str:
    val = raw.strip()
    if (val.startswith("{") and val.endswith("}")) or (
        val.startswith('"') and val.endswith('"')
    ):
        val = val[1:-1]
    # Collapse outer/inner BibTeX capitalization braces and excess whitespace.
    val = val.replace("{", "").replace("}", "")
    val = _WS_RE.sub(" ", val).strip()
    return val


def _parse_fields(body: str) -> dict[str, str]:
    """Parse `key = value` pairs from a BibTeX entry body with brace/quote awareness."""
    fields: dict[str, str] = {}
    i = 0
    n = len(body)

    while i < n:
        # Skip whitespace and commas.
        while i < n and body[i] in " \t\r\n,":
            i += 1
        if i >= n:
            break

        # Read field name.
        name_start = i
        while i < n and (body[i].isalnum() or body[i] in "_-"):
            i += 1
        field_name = body[name_start:i].strip().lower()
        if not field_name:
            i += 1
            continue

        # Skip whitespace until '='.
        while i < n and body[i] in " \t\r\n":
            i += 1
        if i >= n or body[i] != "=":
            # Skip to next comma if malformed.
            while i < n and body[i] != ",":
                i += 1
            continue
        i += 1  # consume '='

        # Skip whitespace before value.
        while i < n and body[i] in " \t\r\n":
            i += 1
        if i >= n:
            break

        val_start = i
        depth = 0
        in_quotes = False
        while i < n:
            ch = body[i]
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == '"' and depth == 0:
                in_quotes = not in_quotes
            elif not in_quotes:
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    if depth > 0:
                        depth -= 1
                elif ch == "," and depth == 0:
                    break
            i += 1

        raw_val = body[val_start:i].strip()
        fields[field_name] = _clean_bib_value(raw_val)

    return fields


def parse_bib_text(text: str) -> list[BibEntry]:
    """Parse a BibTeX string into structured BibEntry objects without external deps."""
    entries: list[BibEntry] = []
    n = len(text)
    pos = 0

    while pos < n:
        m = _ENTRY_START_RE.search(text, pos)
        if not m:
            break

        entry_type = m.group(1).lower()
        open_delim = m.group(2)
        close_delim = "}" if open_delim == "{" else ")"
        start_idx = m.start()
        body_start = m.end()

        # Walk balanced delimiters to find entry end.
        depth = 1
        i = body_start
        in_quotes = False
        while i < n and depth > 0:
            ch = text[i]
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == '"' and depth == 1:
                in_quotes = not in_quotes
            elif not in_quotes:
                if ch == open_delim:
                    depth += 1
                elif ch == close_delim:
                    depth -= 1
            i += 1

        end_idx = i
        pos = end_idx

        if entry_type in ("comment", "preamble", "string"):
            continue

        line_start = text.count("\n", 0, start_idx) + 1
        line_end = text.count("\n", 0, end_idx) + 1
        inner = text[body_start : max(body_start, end_idx - 1)]

        comma_idx = inner.find(",")
        if comma_idx == -1:
            key = inner.strip()
            fields: dict[str, str] = {}
        else:
            key = inner[:comma_idx].strip()
            fields = _parse_fields(inner[comma_idx + 1 :])

        if not key:
            continue

        entries.append(
            BibEntry(
                entry_type=entry_type,
                key=key,
                fields=fields,
                line_start=line_start,
                line_end=line_end,
                raw_text=text[start_idx:end_idx],
            )
        )

    return entries


def _is_arxiv_entry(entry: BibEntry) -> bool:
    check_fields = (
        "journal",
        "journaltitle",
        "booktitle",
        "publisher",
        "howpublished",
        "note",
        "url",
        "eprint",
        "archiveprefix",
        "eprinttype",
    )
    for fname in check_fields:
        val = entry.fields.get(fname, "")
        if val and _ARXIV_MARKER_RE.search(val):
            return True
    if entry.fields.get("eprint") and not entry.fields.get("booktitle"):
        j = entry.fields.get("journal", "")
        if not j or _ARXIV_MARKER_RE.search(j):
            return True
    return False


def _normalize_title(title: str) -> str:
    lowered = title.lower()
    stripped = _NON_ALNUM_RE.sub(" ", lowered)
    return _WS_RE.sub(" ", stripped).strip()


def _format_suggested_bibtex(entry: BibEntry, hit: dict) -> str:
    venue = str(hit.get("venue", "")).strip()
    year = str(hit.get("year", entry.fields.get("year", ""))).strip()
    title = str(hit.get("title", entry.fields.get("title", ""))).rstrip(".").strip()
    authors_info = hit.get("authors", {}).get("author", [])
    if isinstance(authors_info, dict):
        authors_info = [authors_info]
    author_names = [
        a.get("text", str(a)) if isinstance(a, dict) else str(a)
        for a in authors_info
    ]
    author_str = " and ".join(author_names) if author_names else entry.fields.get("author", "")
    hit_type = str(hit.get("type", "")).lower()
    bib_type = "article" if "journal" in hit_type else "inproceedings"
    venue_field = "journal" if bib_type == "article" else "booktitle"
    doi = str(hit.get("doi", "")).strip()

    lines = [
        f"@{bib_type}{{{entry.key},",
        f"  author = {{{author_str}}},",
        f"  title = {{{{{title}}}}},",
        f"  {venue_field} = {{{venue}}},",
        f"  year = {{{year}}},",
    ]
    if doi:
        lines.append(f"  doi = {{{doi}}},")
    lines.append("}")
    return "\n".join(lines)


def _fetch_dblp_json(title: str, timeout: float = 5.0) -> dict | None:
    """Fetch DBLP publication search JSON for a title. Returns None on any error."""
    query_url = f"{DBLP_API_URL}?q={quote_plus(title)}&format=json&h=5"
    try:
        if httpx is not None:
            with httpx.Client(timeout=timeout, follow_redirects=True) as client:
                resp = client.get(query_url)
                if resp.status_code != 200:
                    return None
                return resp.json()
        req = Request(query_url, headers={"User-Agent": "PaperOps/0.1"})
        with urlopen(req, timeout=timeout) as resp:  # noqa: S310
            if getattr(resp, "status", 200) != 200:
                return None
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None


def query_dblp_published(
    title: str,
    timeout: float = 5.0,
    fetcher: Callable[[str, float], dict | None] | None = None,
) -> dict | None:
    """Query DBLP to see if an arXiv title has a formal non-CoRR publication."""
    norm_target = _normalize_title(title)
    if not norm_target:
        return None

    fetch_fn = fetcher or _fetch_dblp_json
    payload = fetch_fn(title, timeout)
    if not isinstance(payload, dict):
        return None

    hits = (
        payload.get("result", {})
        .get("hits", {})
        .get("hit", [])
    )
    if isinstance(hits, dict):
        hits = [hits]

    best_hit: dict | None = None
    best_score = 0.0

    for item in hits:
        info = item.get("info", {}) if isinstance(item, dict) else {}
        if not isinstance(info, dict):
            continue
        venue = str(info.get("venue", "")).strip()
        if not venue or _ARXIV_MARKER_RE.search(venue):
            continue
        hit_title = str(info.get("title", "")).strip()
        norm_hit = _normalize_title(hit_title)
        if not norm_hit:
            continue
        score = SequenceMatcher(None, norm_target, norm_hit).ratio()
        if score >= 0.88 and score > best_score:
            best_score = score
            best_hit = info

    return best_hit


def _find_bib_files(repo: PaperRepo, repo_root: Path) -> list[Path]:
    found: list[Path] = []
    seen: set[Path] = set()

    if repo.bib_file:
        primary = (repo_root / repo.bib_file).resolve()
        if primary.exists() and primary.is_file():
            found.append(primary)
            seen.add(primary)

    if repo_root.exists():
        for p in sorted(repo_root.rglob("*.bib")):
            try:
                rel_parts = p.relative_to(repo_root).parts
            except ValueError:
                continue
            if any(part in _SKIP_DIRS or part.startswith(".") for part in rel_parts[:-1]):
                continue
            resolved = p.resolve()
            if resolved not in seen and p.is_file():
                seen.add(resolved)
                found.append(resolved)

    return found


def _rel_path(path: Path, repo_root: Path) -> str:
    try:
        return path.resolve().relative_to(repo_root.resolve()).as_posix()
    except ValueError:
        return path.name


def run_bib_audit(
    repo: PaperRepo,
    check_dblp: bool = False,
    dblp_timeout: float = 5.0,
    dblp_fetcher: Callable[[str, float], dict | None] | None = None,
) -> list[dict]:
    """Audit all `.bib` files in a paper repo for integrity and arXiv upgrades."""
    repo_root = Path(repo.path)
    issues: list[dict] = []
    bib_files = _find_bib_files(repo, repo_root)
    if not bib_files:
        return issues

    seen_keys: dict[str, tuple[str, int]] = {}
    arxiv_candidates: list[tuple[str, BibEntry]] = []

    for bib_path in bib_files:
        rel_file = _rel_path(bib_path, repo_root)
        try:
            content = bib_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue

        entries = parse_bib_text(content)
        for entry in entries:
            snippet = entry.raw_text.splitlines()[0].strip()[:240]
            key_lower = entry.key.lower()

            # 1. Duplicate keys.
            if key_lower in seen_keys:
                orig_file, orig_line = seen_keys[key_lower]
                issues.append(
                    {
                        "file": rel_file,
                        "line_start": entry.line_start,
                        "line_end": entry.line_end,
                        "source": "bib",
                        "severity": "major",
                        "rule_id": "bib_duplicate_key",
                        "title": f"重复参考文献条目：BibTeX 键 `{entry.key}` 重复",
                        "rationale": (
                            f"引用键 `{entry.key}` 与 `{orig_file}:{orig_line}` 处的已有条目重复，"
                            f"可能导致 BibTeX 编译冲突或引用错乱，请删除重复项或重命名。"
                        ),
                        "snippet": snippet,
                    }
                )
            else:
                seen_keys[key_lower] = (rel_file, entry.line_start)

            # 2. Missing required fields.
            missing_core: list[str] = []
            missing_venue: list[str] = []
            fields = entry.fields

            if not fields.get("title"):
                missing_core.append("title")
            if not fields.get("year"):
                missing_core.append("year")
            if entry.entry_type in ("proceedings", "book", "incollection"):
                if not fields.get("author") and not fields.get("editor"):
                    missing_core.append("author/editor")
            else:
                if not fields.get("author"):
                    missing_core.append("author")

            if entry.entry_type in ("inproceedings", "conference", "incollection"):
                if not fields.get("booktitle"):
                    missing_venue.append("booktitle")
            elif entry.entry_type == "article":
                if not fields.get("journal") and not fields.get("journaltitle"):
                    missing_venue.append("journal")

            all_missing = missing_core + missing_venue
            if all_missing:
                issues.append(
                    {
                        "file": rel_file,
                        "line_start": entry.line_start,
                        "line_end": entry.line_end,
                        "source": "bib",
                        "severity": "major" if missing_core else "minor",
                        "rule_id": "bib_missing_field",
                        "title": (
                            f"BibTeX 缺少必填字段：`{entry.key}` 缺少 {', '.join(all_missing)}"
                        ),
                        "rationale": (
                            f"条目 `@{entry.entry_type}{{{entry.key}}}` 缺少必填字段 "
                            f"`{', '.join(all_missing)}`。投稿前请补全完整的参考文献元数据。"
                        ),
                        "snippet": snippet,
                    }
                )

            # 3. arXiv / CoRR preprints.
            if _is_arxiv_entry(entry):
                arxiv_candidates.append((rel_file, entry))

    # Resolve arXiv entries (with optional bounded-concurrency DBLP check).
    dblp_results: dict[tuple[str, str], dict | None] = {}
    if check_dblp and arxiv_candidates:
        with ThreadPoolExecutor(max_workers=4) as pool:
            future_map = {}
            for rel_file, entry in arxiv_candidates:
                title = entry.fields.get("title", "")
                if not title:
                    dblp_results[(rel_file, entry.key)] = None
                    continue
                fut = pool.submit(
                    query_dblp_published, title, dblp_timeout, dblp_fetcher
                )
                future_map[fut] = (rel_file, entry.key)

            for fut in as_completed(future_map):
                k = future_map[fut]
                try:
                    dblp_results[k] = fut.result()
                except Exception:
                    dblp_results[k] = None

    for rel_file, entry in arxiv_candidates:
        snippet = entry.raw_text.splitlines()[0].strip()[:240]
        published = dblp_results.get((rel_file, entry.key)) if check_dblp else None
        if published:
            venue = str(published.get("venue", "")).strip()
            year = str(published.get("year", "")).strip()
            suggested = _format_suggested_bibtex(entry, published)
            issues.append(
                {
                    "file": rel_file,
                    "line_start": entry.line_start,
                    "line_end": entry.line_end,
                    "source": "bib",
                    "severity": "major",
                    "rule_id": "bib_arxiv_published",
                    "title": (
                        f"arXiv 预印本已有正式发表版本：`{entry.key}`（{venue} {year}）"
                    ),
                    "rationale": (
                        f"DBLP 查询显示论文 \"{entry.fields.get('title', entry.key)}\" 已正式发表于 "
                        f"{venue} ({year})。建议将 arXiv/CoRR 预印本引用替换为以下正式会议/期刊条目：\n\n{suggested}"
                    ),
                    "snippet": snippet,
                }
            )
        else:
            issues.append(
                {
                    "file": rel_file,
                    "line_start": entry.line_start,
                    "line_end": entry.line_end,
                    "source": "bib",
                    "severity": "minor",
                    "rule_id": "bib_arxiv_preprint",
                    "title": f"引用了 arXiv/CoRR 预印本：`{entry.key}`",
                    "rationale": (
                        f"条目 `{entry.key}` 当前指向 arXiv/CoRR 预印本。建议核实该论文是否已有"
                        f"同行评审的正式发表版本，并优先更新为正式会议/期刊引用。"
                    ),
                    "snippet": snippet,
                }
            )

    return issues
