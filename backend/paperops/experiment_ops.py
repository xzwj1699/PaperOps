"""Lightweight ExperimentOps (Phase 1): cross-section number consistency & raw-data lineage bindings."""

from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path
import re
import shutil
from typing import Any

from .models import PaperRepo, PREditHunk, utc_now_iso
from .patcher import compute_unified_diff
from .store import list_repo_source_files

_DATA_FILE_EXTS = frozenset({".json", ".csv", ".tsv", ".txt"})
_IGNORED_DIRS = frozenset(
    {".git", ".venv", "node_modules", "build", "output", "out", "dist", "__pycache__"}
)
_MAX_DATA_FILE_BYTES = 5 * 1024 * 1024

_SAFE_FORMAT_SPEC_RE = re.compile(
    r"^[^{}]*\{value(?::[<>^=+\- #0-9.,%efgEFGds]*)?\}[^{}]*$"
)

# Skip lines that are purely layout/styling/dimensions/dates
_LAYOUT_CMD_RE = re.compile(
    r"\\(?:vspace|hspace|setlength|addtolength|renewcommand|newcommand|def|definecolor|"
    r"includegraphics|geometry|fontsize|linespread|arraystretch|tabcolsep|rule|vskip|hskip|"
    r"pagestyle|setcounter|addtocounter|bibitem|documentclass|usepackage)\b"
)
_STRIP_INLINE_NONCLAIM_RE = re.compile(
    r"\\(?:cite[a-zA-Z]*|ref|cref|Cref|eqref|autoref|pageref|label|url|href|path|texttt|verb\*?)"
    r"(?:\[[^\]]*\])?\{[^{}]*\}"
)
_SECTION_HEADING_RE = re.compile(
    r"\\(?:section|subsection|chapter|paragraph)\*?(?:\[[^\]]*\])?\{([^{}]{1,120})\}"
)

# Quantitative claim patterns: percentages, percentage points, multipliers/speedups, dollar costs, latency/throughput/memory
_CLAIM_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "pct",
        re.compile(
            r"(?<![A-Za-z0-9_.])([+-]?\d+(?:\.\d+)?)\s*(?:\\?%|percent\b)",
            re.IGNORECASE,
        ),
    ),
    (
        "pp",
        re.compile(
            r"(?<![A-Za-z0-9_.])([+-]?\d+(?:\.\d+)?)\s*(?:\\,|~|\s)?pp\b",
            re.IGNORECASE,
        ),
    ),
    (
        "x",
        re.compile(
            r"(?<![A-Za-z0-9_.])(\d+(?:\.\d+)?)\s*(?:\$\\times\$|\\times\b|×|x\b)(?!\s*(?:\\linewidth|\\textwidth|\\columnwidth|\d))",
            re.IGNORECASE,
        ),
    ),
    (
        "usd",
        re.compile(
            r"(?:\\\$|\$)(\d+(?:\.\d+)?)(?![A-Za-z0-9_])",
        ),
    ),
    (
        "ms",
        re.compile(
            r"(?<![A-Za-z0-9_.])(\d+(?:\.\d+)?)\s*(?:\\,|~|\s)?(ms|us|µs|ns|sec|secs|seconds?)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "rate",
        re.compile(
            r"(?<![A-Za-z0-9_.])(\d+(?:\.\d+)?)\s*([KMG]?)\s*(?:\\,|~|\s)?(qps|ops/s|req/s|tok/s|tokens/s|fps|gb/s|mb/s)\b",
            re.IGNORECASE,
        ),
    ),
]

_STOPWORDS = frozenset(
    {
        "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
        "our", "their", "its", "into", "over", "under", "than", "when", "where",
        "while", "which", "both", "each", "more", "most", "less", "only", "also",
        "such", "across", "using", "based", "shows", "show", "achieves", "achieve",
        "reaches", "reach", "improves", "improve", "reduces", "reduce", "cuts",
        "table", "figure", "section", "appendix", "paper", "results", "result",
        "compared", "against", "relative", "baseline", "baselines", "method",
        "approach", "system", "model", "models", "total", "average", "mean",
        "textbf", "emph", "textsc", "texttt", "cref", "cite", "label", "begin",
        "end", "item", "hline", "toprule", "midrule", "bottomrule", "multicolumn",
        "multirow", "caption", "centering", "small", "tiny", "large",
    }
)


def list_repo_data_files(repo_path: Path | str) -> list[str]:
    """List candidate raw experiment data files (.json, .csv, .tsv, .txt) inside a repo."""
    root = Path(repo_path).expanduser().resolve()
    if not root.is_dir():
        return []
    found: list[str] = []
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(root)
        if any(part.startswith(".") or part in _IGNORED_DIRS for part in rel.parts):
            continue
        if p.suffix.lower() not in _DATA_FILE_EXTS:
            continue
        if p.name.lower() in ("package.json", "package-lock.json", "tsconfig.json", "cmakelists.txt"):
            continue
        try:
            if p.stat().st_size > _MAX_DATA_FILE_BYTES:
                continue
        except OSError:
            continue
        found.append(rel.as_posix())
    return found


def _extract_json_selector(data: Any, selector: str) -> Any:
    """Resolve dotted/bracketed JSON path like 'mixed50k.lookonce.acc' or 'runs[0].latency'."""
    sel = selector.strip()
    if not sel:
        raise ValueError("Selector must not be empty.")
    if isinstance(data, dict) and sel in data:
        return data[sel]

    tokens: list[str | int] = []
    pos = 0
    while pos < len(sel):
        if sel[pos] == ".":
            pos += 1
            continue
        if sel[pos] == "[":
            end = sel.find("]", pos)
            if end == -1:
                raise ValueError(f"Unclosed bracket in selector: {selector}")
            inner = sel[pos + 1 : end].strip().strip("'\"")
            if inner.lstrip("-").isdigit():
                tokens.append(int(inner))
            else:
                tokens.append(inner)
            pos = end + 1
            continue
        m = re.match(r"[^.\[]+", sel[pos:])
        if not m:
            break
        tokens.append(m.group(0))
        pos += m.end()

    cur = data
    for tok in tokens:
        if isinstance(cur, dict):
            if str(tok) in cur:
                cur = cur[str(tok)]
            else:
                raise KeyError(f"Key '{tok}' not found in JSON path '{selector}'.")
        elif isinstance(cur, list) and isinstance(tok, int):
            try:
                cur = cur[tok]
            except IndexError as exc:
                raise KeyError(f"Index [{tok}] out of range in '{selector}'.") from exc
        else:
            raise KeyError(f"Cannot descend into '{tok}' in '{selector}'.")
    return cur


def _extract_csv_selector(abs_path: Path, selector: str) -> Any:
    """Resolve CSV/TSV selectors: '0:col', 'row_key:col', or 'key_col=key_val:target_col'."""
    sel = selector.strip()
    if ":" not in sel:
        raise ValueError(
            "CSV/TSV selector must use 'row_key:column', 'row_index:column', or 'key_col=key_val:column'."
        )
    row_spec, col_name = sel.rsplit(":", 1)
    row_spec = row_spec.strip()
    col_name = col_name.strip()
    delimiter = "\t" if abs_path.suffix.lower() == ".tsv" else ","

    with abs_path.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh, delimiter=delimiter)
        fieldnames = reader.fieldnames or []
        if col_name not in fieldnames:
            raise KeyError(f"Column '{col_name}' not found in {abs_path.name} (columns: {', '.join(fieldnames[:8])}).")
        rows = list(reader)

    if "=" in row_spec:
        kcol, kval = row_spec.split("=", 1)
        kcol = kcol.strip()
        kval = kval.strip()
        for row in rows:
            if (row.get(kcol) or "").strip() == kval:
                return (row.get(col_name) or "").strip()
        raise KeyError(f"No row matching '{kcol}={kval}' in {abs_path.name}.")

    if row_spec.isdigit():
        idx = int(row_spec)
        if 0 <= idx < len(rows):
            return (rows[idx].get(col_name) or "").strip()
        raise KeyError(f"Row index {idx} out of range in {abs_path.name}.")

    # Fallback: match first column value
    first_col = fieldnames[0] if fieldnames else None
    if first_col:
        for row in rows:
            if (row.get(first_col) or "").strip() == row_spec:
                return (row.get(col_name) or "").strip()
    raise KeyError(f"No row matching '{row_spec}' in {abs_path.name}.")


def _extract_txt_selector(abs_path: Path, selector: str) -> Any:
    """Resolve simple key=value or key: value lines in a .txt metrics file."""
    wanted = selector.strip()
    for line in abs_path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        for sep in ("=", ":"):
            if sep in stripped:
                k, v = stripped.split(sep, 1)
                if k.strip() == wanted:
                    return v.strip()
    raise KeyError(f"Key '{wanted}' not found in {abs_path.name}.")


def extract_value_from_data_file(abs_path: Path, selector: str) -> Any:
    """Extract a scalar value from a .json, .csv, .tsv, or key=value .txt file."""
    if not abs_path.is_file():
        raise FileNotFoundError(f"Data file not found: {abs_path.name}")
    if abs_path.stat().st_size > _MAX_DATA_FILE_BYTES:
        raise ValueError("Data file exceeds 5 MB limit.")

    suffix = abs_path.suffix.lower()
    if suffix == ".json":
        parsed = json.loads(abs_path.read_text(encoding="utf-8"))
        val = _extract_json_selector(parsed, selector)
    elif suffix in (".csv", ".tsv"):
        val = _extract_csv_selector(abs_path, selector)
    elif suffix == ".txt":
        val = _extract_txt_selector(abs_path, selector)
    else:
        raise ValueError(f"Unsupported data file type: {suffix or abs_path.name}")

    if isinstance(val, (dict, list)):
        raise ValueError(f"Selector '{selector}' resolved to a non-scalar container; select a leaf value.")
    return val


def format_bound_value(raw_value: Any, format_spec: str = "{value}") -> str:
    """Safely format a bound raw value using a restricted '{value:...}' template."""
    spec = (format_spec or "{value}").strip() or "{value}"
    if not _SAFE_FORMAT_SPEC_RE.match(spec):
        raise ValueError(
            "Invalid format_spec. Use '{value}' or numeric spec like '{value:.2f}\\%' or '{value:.1f}x'."
        )
    coerced: Any = raw_value
    if isinstance(raw_value, str):
        try:
            coerced = float(raw_value)
        except ValueError:
            coerced = raw_value
    try:
        return spec.format(value=coerced)
    except (ValueError, TypeError):
        return str(raw_value)


def backup_data_snapshot(
    data_dir: Path, repo_id: str, abs_path: Path
) -> tuple[str, str]:
    """Store a content-addressed immutable backup copy of a raw experiment data file."""
    raw_bytes = abs_path.read_bytes()
    sha256 = hashlib.sha256(raw_bytes).hexdigest()
    snap_dir = (data_dir / "experiment_snapshots" / repo_id).resolve()
    snap_dir.mkdir(parents=True, exist_ok=True)
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", abs_path.name).strip("._") or "data"
    snap_file = snap_dir / f"{sha256[:12]}_{safe_name}"
    if not snap_file.exists():
        shutil.copyfile(abs_path, snap_file)
    return sha256, snap_file.relative_to(data_dir.resolve()).as_posix()


def _extract_context_keywords(text: str) -> set[str]:
    cleaned = _STRIP_INLINE_NONCLAIM_RE.sub(" ", text)
    cleaned = re.sub(r"\\[A-Za-z]+\*?", " ", cleaned)
    tokens = re.findall(r"[A-Za-z][A-Za-z0-9_-]{2,}", cleaned.lower())
    return {tok for tok in tokens if tok not in _STOPWORDS and not tok.isdigit()}


def _normalize_unit(unit_kind: str, extra: str = "") -> str:
    if unit_kind == "pct":
        return "%"
    if unit_kind == "pp":
        return "pp"
    if unit_kind == "x":
        return "x"
    if unit_kind == "usd":
        return "$"
    if unit_kind == "ms":
        low = extra.lower()
        if low.startswith("sec"):
            return "s"
        return low
    if unit_kind == "rate":
        return extra.lower()
    return unit_kind


def _canonical_section_bucket(rel_file: str, section_title: str) -> str:
    raw = f"{rel_file} {section_title}".lower()
    if "abstract" in raw:
        return "Abstract"
    if "intro" in raw:
        return "Introduction"
    if "eval" in raw or "experiment" in raw or "result" in raw:
        return "Evaluation"
    if "conclu" in raw:
        return "Conclusion"
    if "method" in raw or "design" in raw or "arch" in raw:
        return "Method"
    if "related" in raw:
        return "Related Work"
    if "appendix" in raw or "supp" in raw:
        return "Appendix"
    return section_title or rel_file


def scan_paper_numbers(
    repo_path: Path | str, main_tex: str = "main.tex"
) -> dict[str, Any]:
    """Scan all .tex files for quantitative claims and flag cross-section inconsistency candidates."""
    root = Path(repo_path).expanduser().resolve()
    files_map = list_repo_source_files(root, main_tex=main_tex)
    tex_files = files_map.get("tex_files", [])

    mentions: list[dict[str, Any]] = []
    for rel_file in tex_files:
        abs_path = root / rel_file
        try:
            content = abs_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue

        current_section = Path(rel_file).stem.replace("_", " ").title()
        in_document = r"\documentclass" not in content
        in_abstract = False

        for lineno, raw_line in enumerate(content.splitlines(), start=1):
            stripped = re.sub(r"(?<!\\)%.*$", "", raw_line)
            if not stripped.strip():
                continue
            if r"\begin{document}" in stripped:
                in_document = True
                continue
            if not in_document:
                continue
            if r"\begin{abstract}" in stripped:
                in_abstract = True
                current_section = "Abstract"
            elif r"\end{abstract}" in stripped:
                in_abstract = False

            sec_m = _SECTION_HEADING_RE.search(stripped)
            if sec_m and not in_abstract:
                current_section = re.sub(r"\s+", " ", sec_m.group(1)).strip()

            if _LAYOUT_CMD_RE.search(stripped):
                continue

            scan_line = _STRIP_INLINE_NONCLAIM_RE.sub(" ", stripped)
            bucket = "Abstract" if in_abstract else _canonical_section_bucket(rel_file, current_section)

            for unit_kind, pattern in _CLAIM_PATTERNS:
                for m in pattern.finditer(scan_line):
                    num_str = m.group(1)
                    try:
                        num_val = float(num_str)
                    except ValueError:
                        continue
                    # Skip trivial 0 or 100% / 1x unless accompanied by decimal
                    if unit_kind == "x" and num_val in (0.0, 1.0):
                        continue
                    if unit_kind == "rate":
                        prefix = (m.group(2) or "").upper()
                        unit_label = _normalize_unit(unit_kind, f"{prefix}{m.group(3)}")
                    elif unit_kind == "ms":
                        unit_label = _normalize_unit(unit_kind, m.group(2))
                    else:
                        unit_label = _normalize_unit(unit_kind)

                    # Local 70-char window for semantic context keywords
                    win_start = max(0, m.start() - 70)
                    win_end = min(len(scan_line), m.end() + 70)
                    window = scan_line[win_start:win_end]
                    keywords = sorted(_extract_context_keywords(window))
                    mentions.append(
                        {
                            "file": rel_file,
                            "line": lineno,
                            "section": bucket,
                            "raw_match": m.group(0).strip(),
                            "value": num_val,
                            "unit": unit_label,
                            "snippet": raw_line.strip()[:180],
                            "keywords": keywords[:10],
                        }
                    )

    # Detect cross-section near-duplicate drift alerts:
    # Same unit + shared domain keyword(s) + different sections + values differ by 0.2%..20%
    alerts: list[dict[str, Any]] = []
    seen_alert_keys: set[tuple[str, str, str, float, float]] = set()
    by_unit: dict[str, list[dict[str, Any]]] = {}
    for item in mentions:
        by_unit.setdefault(item["unit"], []).append(item)

    for unit, items in by_unit.items():
        if len(items) > 160:
            items = items[:160]
        for i in range(len(items)):
            a = items[i]
            kw_a = set(a["keywords"])
            if not kw_a:
                continue
            for j in range(i + 1, len(items)):
                b = items[j]
                if a["section"] == b["section"] and a["file"] == b["file"]:
                    continue
                if a["value"] == b["value"]:
                    continue
                denom = max(abs(a["value"]), abs(b["value"]), 1e-9)
                rel_diff = abs(a["value"] - b["value"]) / denom
                if not (0.002 <= rel_diff <= 0.20):
                    continue
                shared = sorted(kw_a & set(b["keywords"]))
                # Require at least 2 shared keywords, or 1 specific non-generic keyword >= 5 chars
                if len(shared) < 2 and not any(len(k) >= 6 for k in shared):
                    continue
                v_pair = (min(a["value"], b["value"]), max(a["value"], b["value"]))
                akey = (unit, ",".join(shared[:3]), f"{a['section']}<->{b['section']}", v_pair[0], v_pair[1])
                if akey in seen_alert_keys:
                    continue
                seen_alert_keys.add(akey)
                alerts.append(
                    {
                        "id": f"num_{hashlib.sha1(repr(akey).encode()).hexdigest()[:10]}",
                        "unit": unit,
                        "shared_keywords": shared[:5],
                        "relative_diff_pct": round(rel_diff * 100.0, 2),
                        "a": {
                            "file": a["file"],
                            "line": a["line"],
                            "section": a["section"],
                            "raw_match": a["raw_match"],
                            "value": a["value"],
                            "snippet": a["snippet"],
                        },
                        "b": {
                            "file": b["file"],
                            "line": b["line"],
                            "section": b["section"],
                            "raw_match": b["raw_match"],
                            "value": b["value"],
                            "snippet": b["snippet"],
                        },
                    }
                )
                if len(alerts) >= 40:
                    break
            if len(alerts) >= 40:
                break

    by_section: dict[str, int] = {}
    for m in mentions:
        by_section[m["section"]] = by_section.get(m["section"], 0) + 1

    return {
        "total_mentions": len(mentions),
        "sections_summary": by_section,
        "inconsistency_alerts": alerts,
        "mentions": mentions[:200],
    }


def _find_tex_occurrences(
    repo_root: Path,
    main_tex: str,
    needle: str,
    target_file: str = "",
    target_line: int = 0,
) -> list[dict[str, Any]]:
    """Locate exact occurrences of a bound value string in target_file or across repo .tex files."""
    if not needle:
        return []
    candidates: list[str]
    if target_file:
        candidates = [target_file]
    else:
        candidates = list_repo_source_files(repo_root, main_tex=main_tex).get("tex_files", [])

    hits: list[dict[str, Any]] = []
    for rel in candidates:
        p = (repo_root / rel).resolve()
        if not p.is_file():
            continue
        try:
            lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for idx, line_text in enumerate(lines, start=1):
            if needle in line_text:
                if target_file and target_line > 0 and abs(idx - target_line) > 5:
                    continue
                hits.append(
                    {
                        "file": rel,
                        "line": idx,
                        "line_text": line_text,
                    }
                )
    return hits


def evaluate_data_bindings(
    store: Any, repo: PaperRepo, data_dir: Path
) -> list[dict[str, Any]]:
    """Evaluate all registered raw-data bindings for live drift, backing up new snapshots automatically."""
    repo_root = Path(repo.path).expanduser().resolve()
    bindings = store.list_data_bindings(repo.id)
    results: list[dict[str, Any]] = []

    for b in bindings:
        rel_data = str(b["data_file"])
        abs_data = (repo_root / rel_data).resolve()
        try:
            abs_data.relative_to(repo_root)
        except ValueError:
            results.append(
                {
                    **b,
                    "status": "missing_source",
                    "current_value": None,
                    "error": "Data path escapes repository root.",
                    "stale_occurrences": [],
                    "matched_occurrences": [],
                }
            )
            continue

        try:
            raw_val = extract_value_from_data_file(abs_data, str(b["selector"]))
            cur_formatted = format_bound_value(raw_val, str(b["format_spec"]))
            sha256, snap_rel = backup_data_snapshot(data_dir, repo.id, abs_data)
        except Exception as exc:
            results.append(
                {
                    **b,
                    "status": "missing_source",
                    "current_value": None,
                    "error": str(exc),
                    "stale_occurrences": [],
                    "matched_occurrences": [],
                }
            )
            continue

        last_val = str(b["last_value"] or "")
        last_sha = str(b["last_file_sha256"] or "")
        history: list[dict[str, Any]] = list(b.get("history") or [])

        # If the raw data file hash changed, append a provenance backup record (without overwriting last_value yet!)
        if sha256 != last_sha and (not history or history[-1].get("sha256") != sha256):
            history.append(
                {
                    "value": cur_formatted,
                    "raw_value": str(raw_val),
                    "sha256": sha256,
                    "snapshot_path": snap_rel,
                    "recorded_at": utc_now_iso(),
                }
            )
            history = history[-20:]
            store.update_data_binding(
                b["id"],
                history_json=json.dumps(history, ensure_ascii=False),
            )

        data_changed = bool(last_val and cur_formatted != last_val)
        t_file = str(b.get("target_file") or "")
        t_line = int(b.get("target_line") or 0)

        current_hits = _find_tex_occurrences(
            repo_root, repo.main_tex, cur_formatted, target_file=t_file, target_line=t_line
        )
        stale_hits = (
            _find_tex_occurrences(
                repo_root, repo.main_tex, last_val, target_file=t_file, target_line=t_line
            )
            if data_changed
            else []
        )

        if data_changed and stale_hits:
            status = "paper_stale"
        elif data_changed:
            status = "data_changed"
        elif not current_hits and last_val:
            status = "unmatched"
        else:
            status = "synced"

        results.append(
            {
                **b,
                "history": history,
                "status": status,
                "current_value": cur_formatted,
                "current_raw_value": str(raw_val),
                "current_file_sha256": sha256,
                "data_changed": data_changed,
                "stale_occurrences": stale_hits,
                "matched_occurrences": current_hits,
                "error": None,
            }
        )

    return results


def build_binding_sync_hunks(
    repo: PaperRepo,
    binding: dict[str, Any],
    old_value: str,
    new_value: str,
) -> list[PREditHunk]:
    """Build minimal-diff PREditHunk list updating every stale .tex line from old_value -> new_value."""
    if not old_value or old_value == new_value:
        return []
    repo_root = Path(repo.path).expanduser().resolve()
    hits = _find_tex_occurrences(
        repo_root,
        repo.main_tex,
        old_value,
        target_file=str(binding.get("target_file") or ""),
        target_line=int(binding.get("target_line") or 0),
    )
    hunks: list[PREditHunk] = []
    for hit in hits:
        orig_line = hit["line_text"]
        prop_line = orig_line.replace(old_value, new_value)
        if prop_line == orig_line:
            continue
        hunks.append(
            PREditHunk(
                file=hit["file"],
                line_start=hit["line"],
                line_end=hit["line"],
                original_text=orig_line,
                proposed_text=prop_line,
                unified_diff=compute_unified_diff(hit["file"], orig_line, prop_line),
            )
        )
    return hunks
