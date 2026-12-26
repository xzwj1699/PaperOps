"""LaTeX symbol indexing (citations, labels, figures, macros) and document outline traversal."""

from __future__ import annotations

from pathlib import Path
import re
import time
from typing import Any


_HEADING_LINE_RE = re.compile(
    r"\\(?:chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]{1,200})\}"
)
_BIB_ENTRY_START_RE = re.compile(
    r"@([A-Za-z]+)\s*[{(]\s*([^,\s{}()]+)\s*,", re.MULTILINE
)
_BIB_FIELD_RE = re.compile(r"\b(title|author|year)\s*=\s*", re.IGNORECASE)
_LABEL_RE = re.compile(r"\\label\{([^{}]+)\}")
_CONTEXT_CMD_RE = re.compile(
    r"\\(?:caption|section|subsection|subsubsection|paragraph|chapter)\*?(?:\[[^\]]*\])?\{"
)
_MACRO_NEWCMD_RE = re.compile(
    r"\\(?:re|provide)?newcommand\*?\s*(?:\{\s*(\\[A-Za-z]+)\s*\}|(\\[A-Za-z]+))(?:\s*\[\s*0\s*\])?(?!\s*\[\s*[1-9])"
)
_MACRO_DEF_RE = re.compile(r"\\def\s*(\\[A-Za-z]+)\s*\{")
_LABEL_KIND_PREFIXES = {
    "fig": "fig",
    "figure": "fig",
    "tab": "tab",
    "table": "tab",
    "tbl": "tab",
    "sec": "sec",
    "subsec": "sec",
    "section": "sec",
    "ch": "sec",
    "chap": "sec",
    "app": "sec",
    "eq": "eq",
    "eqn": "eq",
    "equation": "eq",
    "alg": "alg",
    "algo": "alg",
    "lst": "lst",
    "listing": "lst",
    "thm": "thm",
    "lem": "thm",
    "def": "thm",
    "prop": "thm",
}

_OUTLINE_SECTION_LEVELS: dict[str, int] = {
    "part": 0,
    "chapter": 0,
    "section": 1,
    "subsection": 2,
    "subsubsection": 3,
    "paragraph": 4,
}
_OUTLINE_TOKEN_RE = re.compile(
    r"\\(?:"
    r"(?P<inc>input|include|subfile)\s*\{(?P<inc_arg>[^{}]+)\}"
    r"|(?P<app>appendix)\b"
    r"|(?P<sec>part|chapter|section|subsection|subsubsection|paragraph)(?P<star>\*?)\s*(?:\[[^\]]*\]\s*)?\{"
    r"|begin\{(?P<float>figure|table)\*?\}"
    r")",
    re.DOTALL,
)
_OUTLINE_CAPTION_RE = re.compile(r"\\caption\*?\s*(?:\[[^\]]*\]\s*)?\{")
_SIMPLE_FMT_MACRO_RE = re.compile(
    r"\\(?:textbf|emph|textit|texttt|textsc|textrm|textsf|underline|mbox|text)\{([^{}]*)\}"
)


def strip_tex_comment(line: str) -> str:
    """Strip unescaped % comments from a single LaTeX source line."""
    idx = 0
    while True:
        pos = line.find("%", idx)
        if pos == -1:
            return line
        bs = 0
        j = pos - 1
        while j >= 0 and line[j] == "\\":
            bs += 1
            j -= 1
        if bs % 2 == 0:
            return line[:pos]
        idx = pos + 1


def normalize_heading(text: str) -> str:
    """Normalize a LaTeX heading string for resilient comparison against .aux/.toc entries."""
    cleaned = re.sub(r"\\[a-zA-Z]+\*?\{([^}]*)\}", r"\1", text)
    cleaned = re.sub(r"\\[a-zA-Z]+\*?", " ", cleaned)
    cleaned = re.sub(r"[^a-zA-Z0-9]+", " ", cleaned).strip().lower()
    return cleaned


def extract_section_title_for_line(
    file_lines: list[str], line_start: int
) -> str | None:
    """Return the nearest preceding section/subsection heading (or first heading in file)."""
    clamped = max(1, min(line_start, len(file_lines))) if file_lines else 1
    nearest: str | None = None
    first_any: str | None = None

    for idx, raw in enumerate(file_lines, start=1):
        code = strip_tex_comment(raw)
        match = _HEADING_LINE_RE.search(code)
        if not match:
            continue
        title = re.sub(r"\s+", " ", match.group(1)).strip()
        if not title:
            continue
        if first_any is None:
            first_any = title
        if idx <= clamped:
            nearest = title
    return nearest or first_any


def extract_balanced_brace_value(text: str, open_brace_idx: int) -> tuple[str, int]:
    """Extract text inside balanced `{...}` starting at open_brace_idx."""
    depth = 0
    end = open_brace_idx
    n = len(text)
    while end < n:
        ch = text[end]
        if ch == "\\" and end + 1 < n:
            end += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[open_brace_idx + 1 : end], end + 1
        end += 1
    return text[open_brace_idx + 1 :], n


def _clean_bib_value(raw: str) -> str:
    val = raw.strip()
    while (val.startswith("{") and val.endswith("}")) or (
        val.startswith('"') and val.endswith('"')
    ):
        if val.startswith("{"):
            inner, end_pos = extract_balanced_brace_value(val, 0)
            if end_pos == len(val):
                val = inner.strip()
                continue
            break
        val = val[1:-1].strip()
    val = val.replace("{", "").replace("}", "")
    return re.sub(r"\s+", " ", val).strip()


def _parse_bib_citations(bib_path: Path, rel_posix: str) -> list[dict[str, Any]]:
    try:
        text = bib_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []

    citations: list[dict[str, Any]] = []
    n = len(text)
    for m in _BIB_ENTRY_START_RE.finditer(text):
        entry_type = m.group(1).lower()
        if entry_type in ("comment", "preamble", "string"):
            continue
        key = m.group(2).strip()
        if not key:
            continue
        line_num = text.count("\n", 0, m.start()) + 1

        opener_idx = text.find("{", m.start())
        open_ch, close_ch = "{", "}"
        paren_idx = text.find("(", m.start())
        if paren_idx != -1 and (opener_idx == -1 or paren_idx < opener_idx):
            opener_idx = paren_idx
            open_ch, close_ch = "(", ")"
        if opener_idx == -1:
            continue
        depth = 0
        end_idx = opener_idx
        while end_idx < n:
            c = text[end_idx]
            if c == open_ch:
                depth += 1
            elif c == close_ch:
                depth -= 1
                if depth == 0:
                    end_idx += 1
                    break
            end_idx += 1
        body = text[m.end() : end_idx]

        fields: dict[str, str] = {"title": "", "author": "", "year": ""}
        for fm in _BIB_FIELD_RE.finditer(body):
            fname = fm.group(1).lower()
            if fields[fname]:
                continue
            pos = fm.end()
            while pos < len(body) and body[pos] in " \t\r\n":
                pos += 1
            if pos >= len(body):
                continue
            if body[pos] == "{":
                raw_val, _ = extract_balanced_brace_value(body, pos)
            elif body[pos] == '"':
                q_end = pos + 1
                while q_end < len(body):
                    if body[q_end] == "\\" and q_end + 1 < len(body):
                        q_end += 2
                        continue
                    if body[q_end] == '"':
                        break
                    q_end += 1
                raw_val = body[pos + 1 : q_end]
            else:
                b_end = pos
                while b_end < len(body) and body[b_end] not in ",}\r\n":
                    b_end += 1
                raw_val = body[pos:b_end]
            fields[fname] = _clean_bib_value(raw_val)

        citations.append(
            {
                "key": key,
                "title": fields["title"],
                "author": fields["author"],
                "year": fields["year"],
                "file": rel_posix,
                "line": line_num,
            }
        )
    return citations


def _infer_label_kind(key: str) -> str:
    if ":" in key:
        prefix = key.split(":", 1)[0].strip().lower()
        return _LABEL_KIND_PREFIXES.get(prefix, prefix[:8] or "label")
    if "-" in key:
        prefix = key.split("-", 1)[0].strip().lower()
        if prefix in _LABEL_KIND_PREFIXES:
            return _LABEL_KIND_PREFIXES[prefix]
    return "label"


def _extract_label_context(lines: list[str], zero_idx: int) -> str:
    start = max(0, zero_idx - 12)
    window_lines = [strip_tex_comment(lines[k]) for k in range(start, zero_idx + 1)]
    window = "\n".join(window_lines)
    matches = list(_CONTEXT_CMD_RE.finditer(window))
    if not matches:
        return ""
    last = matches[-1]
    inner, _ = extract_balanced_brace_value(window, last.end() - 1)
    cleaned = _LABEL_RE.sub("", inner)
    cleaned = re.sub(
        r"\\(?:emph|textbf|textit|texttt|textsc)\{([^{}]*)\}", r"\1", cleaned
    )
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:120]


def extract_repo_symbols(
    repo_path: Path | str, main_tex: str = "main.tex"
) -> dict[str, Any]:
    """Build a fast LaTeX symbol index: citations (.bib), labels (.tex), figures, and custom macros."""
    from ..store import list_repo_source_files

    repo_root = Path(repo_path).expanduser().resolve()
    files_map = list_repo_source_files(repo_root, main_tex=main_tex)

    citations: list[dict[str, Any]] = []
    seen_cites: set[str] = set()
    for rel_bib in files_map["bib_files"]:
        for item in _parse_bib_citations(repo_root / rel_bib, rel_bib):
            if item["key"] not in seen_cites:
                seen_cites.add(item["key"])
                citations.append(item)

    labels: list[dict[str, Any]] = []
    seen_labels: set[str] = set()
    macros: list[dict[str, Any]] = []
    seen_macros: set[str] = set()

    for rel_tex in files_map["tex_files"]:
        path = repo_root / rel_tex
        try:
            raw_lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for idx, raw_line in enumerate(raw_lines):
            code = strip_tex_comment(raw_line)
            if not code:
                continue
            if "\\label{" in code:
                for lm in _LABEL_RE.finditer(code):
                    lkey = lm.group(1).strip()
                    if not lkey or lkey in seen_labels:
                        continue
                    seen_labels.add(lkey)
                    labels.append(
                        {
                            "key": lkey,
                            "kind": _infer_label_kind(lkey),
                            "file": rel_tex,
                            "line": idx + 1,
                            "context": _extract_label_context(raw_lines, idx),
                        }
                    )
            if "command" in code or "\\def" in code:
                for mm in _MACRO_NEWCMD_RE.finditer(code):
                    mname = mm.group(1) or mm.group(2)
                    if mname and mname not in seen_macros:
                        seen_macros.add(mname)
                        macros.append({"name": mname, "file": rel_tex, "line": idx + 1})
                for mm in _MACRO_DEF_RE.finditer(code):
                    mname = mm.group(1)
                    if mname not in seen_macros:
                        seen_macros.add(mname)
                        macros.append({"name": mname, "file": rel_tex, "line": idx + 1})

    for rel_other in files_map["other_files"]:
        if not rel_other.lower().endswith(".sty"):
            continue
        path = repo_root / rel_other
        try:
            raw_lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for idx, raw_line in enumerate(raw_lines):
            code = strip_tex_comment(raw_line)
            if not code or ("command" not in code and "\\def" not in code):
                continue
            for mm in _MACRO_NEWCMD_RE.finditer(code):
                mname = mm.group(1) or mm.group(2)
                if mname and mname not in seen_macros:
                    seen_macros.add(mname)
                    macros.append({"name": mname, "file": rel_other, "line": idx + 1})
            for mm in _MACRO_DEF_RE.finditer(code):
                mname = mm.group(1)
                if mname not in seen_macros:
                    seen_macros.add(mname)
                    macros.append({"name": mname, "file": rel_other, "line": idx + 1})

    return {
        "citations": citations,
        "labels": labels,
        "figures": files_map["figure_files"],
        "macros": macros,
    }


def _clean_outline_title(raw_title: str) -> str:
    """Clean simple LaTeX formatting macros from an outline heading/caption while keeping custom macros."""
    cleaned = _LABEL_RE.sub("", raw_title)
    for _ in range(5):
        updated = _SIMPLE_FMT_MACRO_RE.sub(r"\1", cleaned)
        if updated == cleaned:
            break
        cleaned = updated
    cleaned = cleaned.replace("~", " ")
    cleaned = cleaned.replace("\\\\", " ")
    cleaned = cleaned.replace("\\&", "&").replace("\\%", "%").replace("\\_", "_")
    cleaned = cleaned.replace("---", "—").replace("--", "–")
    return re.sub(r"\s+", " ", cleaned).strip()


def _strip_comments_preserve_newlines(text: str) -> str:
    return "\n".join(strip_tex_comment(line) for line in text.splitlines())


def _resolve_outline_include(
    repo_root: Path, current_dir: Path, raw_ref: str
) -> Path | None:
    ref = raw_ref.strip().strip('"').strip("'")
    if not ref or ref.startswith("/") or "\\" in ref:
        return None
    candidates = [ref]
    if not ref.lower().endswith(".tex"):
        candidates.append(f"{ref}.tex")
    for cand in candidates:
        for base in (repo_root, current_dir):
            try:
                p = (base / cand).resolve()
                p.relative_to(repo_root)
                if p.is_file():
                    return p
            except ValueError:
                continue
    return None


def extract_document_outline(
    repo_path: Path | str, main_tex: str = "main.tex"
) -> dict[str, Any]:
    """Traverse main_tex recursively following \\input/\\include/\\subfile to build an ordered outline."""
    t0 = time.perf_counter()
    repo_root = Path(repo_path).expanduser().resolve()
    main_path = (repo_root / main_tex).resolve()
    try:
        main_rel = main_path.relative_to(repo_root).as_posix()
    except ValueError:
        main_rel = main_tex

    items: list[dict[str, Any]] = []
    stats = {"sections": 0, "figures": 0, "tables": 0}
    counters = [0, 0, 0, 0, 0]
    in_appendix = False
    fig_counter = 0
    tab_counter = 0
    current_sec_level = 1

    def _next_section_number(level: int) -> str:
        nonlocal counters
        if level == 0:
            counters[0] += 1
            counters[1:] = [0, 0, 0, 0]
            return str(counters[0])
        if level == 1:
            counters[1] += 1
            counters[2:] = [0, 0, 0]
            if in_appendix and 1 <= counters[1] <= 26:
                return chr(ord("A") + counters[1] - 1)
            return str(counters[1])
        if level == 2:
            counters[2] += 1
            counters[3:] = [0, 0]
            top = (
                chr(ord("A") + counters[1] - 1)
                if (in_appendix and 1 <= counters[1] <= 26)
                else str(counters[1])
            )
            return f"{top}.{counters[2]}"
        if level == 3:
            counters[3] += 1
            counters[4] = 0
            top = (
                chr(ord("A") + counters[1] - 1)
                if (in_appendix and 1 <= counters[1] <= 26)
                else str(counters[1])
            )
            return f"{top}.{counters[2]}.{counters[3]}"
        counters[4] += 1
        return ""

    def _find_nearby_label(code: str, after_pos: int) -> str | None:
        tail = code[after_pos : after_pos + 400]
        snippet = "\n".join(tail.splitlines()[:4])
        stop = re.search(
            r"\\(?:part|chapter|section|subsection|subsubsection|paragraph|begin\{)",
            snippet,
        )
        if stop:
            snippet = snippet[: stop.start()]
        lm = _LABEL_RE.search(snippet)
        return lm.group(1).strip() if lm else None

    def _walk(file_path: Path, active_stack: set[Path]) -> None:
        nonlocal in_appendix, fig_counter, tab_counter, current_sec_level
        resolved = file_path.resolve()
        if resolved in active_stack or not resolved.is_file():
            return
        try:
            rel_posix = resolved.relative_to(repo_root).as_posix()
        except ValueError:
            return
        try:
            raw_text = resolved.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return

        code = _strip_comments_preserve_newlines(raw_text)
        active_stack.add(resolved)
        pos = 0
        n = len(code)
        try:
            while pos < n:
                m = _OUTLINE_TOKEN_RE.search(code, pos)
                if not m:
                    break
                line_num = code.count("\n", 0, m.start()) + 1

                if m.group("inc"):
                    inc_target = _resolve_outline_include(
                        repo_root, resolved.parent, m.group("inc_arg")
                    )
                    if inc_target is not None:
                        _walk(inc_target, active_stack)
                    pos = m.end()
                    continue

                if m.group("app"):
                    in_appendix = True
                    counters[1:] = [0, 0, 0, 0]
                    pos = m.end()
                    continue

                sec_cmd = m.group("sec")
                if sec_cmd:
                    starred = bool(m.group("star"))
                    open_brace = m.end() - 1
                    raw_title, end_pos = extract_balanced_brace_value(code, open_brace)
                    level = _OUTLINE_SECTION_LEVELS[sec_cmd]
                    number = "" if starred else _next_section_number(level)
                    current_sec_level = max(1, min(level, 3))
                    label = _find_nearby_label(code, end_pos)
                    raw_clean = re.sub(r"\s+", " ", raw_title).strip()
                    clean_title = _clean_outline_title(raw_title) or raw_clean
                    items.append(
                        {
                            "id": f"sec-{len(items)}",
                            "kind": "section",
                            "level": level,
                            "number": number,
                            "title": clean_title,
                            "raw_title": raw_clean,
                            "file": rel_posix,
                            "line": line_num,
                            "label": label,
                        }
                    )
                    stats["sections"] += 1
                    pos = end_pos
                    continue

                float_kind = m.group("float")
                if float_kind:
                    end_re = re.compile(rf"\\end\{{{re.escape(float_kind)}\*?\}}")
                    end_m = end_re.search(code, m.end())
                    body_end = end_m.start() if end_m else min(n, m.end() + 4000)
                    body = code[m.end() : body_end]

                    cap_m = _OUTLINE_CAPTION_RE.search(body)
                    raw_cap = ""
                    if cap_m:
                        raw_cap, _ = extract_balanced_brace_value(
                            body, cap_m.end() - 1
                        )
                    lbl_m = _LABEL_RE.search(body)
                    label = lbl_m.group(1).strip() if lbl_m else None

                    if float_kind == "figure":
                        fig_counter += 1
                        fnum = str(fig_counter)
                        stats["figures"] += 1
                        fallback_title = f"Figure {fnum}"
                    else:
                        tab_counter += 1
                        fnum = str(tab_counter)
                        stats["tables"] += 1
                        fallback_title = f"Table {fnum}"

                    raw_clean = re.sub(r"\s+", " ", raw_cap).strip()
                    clean_title = _clean_outline_title(raw_cap) or fallback_title
                    items.append(
                        {
                            "id": f"{float_kind[:3]}-{len(items)}",
                            "kind": float_kind,
                            "level": min(4, current_sec_level + 1),
                            "number": fnum,
                            "title": clean_title,
                            "raw_title": raw_clean or fallback_title,
                            "file": rel_posix,
                            "line": line_num,
                            "label": label,
                        }
                    )
                    pos = end_m.end() if end_m else body_end
                    continue

                pos = m.end()
        finally:
            active_stack.discard(resolved)

    if main_path.is_file():
        _walk(main_path, set())

    duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "main_tex": main_rel,
        "items": items,
        "stats": stats,
        "duration_ms": duration_ms,
    }
