"""LaTeX compiler, existing PDF/log artifact inspector, and local PDF opener."""

from __future__ import annotations

import gzip
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from typing import Any
import zlib

from .models import CompileDiagnostic, CompileReport, PaperRepo, utc_now_iso
from .rules import get_data_dir


_SYSTEM_TEX_DIRS = [
    "/Library/TeX/texbin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/texbin",
]
_EXTRA_BIN_DIRS = _SYSTEM_TEX_DIRS
_TEX_ENGINE_NAMES = ("latexmk", "tectonic", "pdflatex", "xelatex", "bibtex", "docker")
_OVERFULL_RE = re.compile(r"Overfull \\hbox .*")
_WARNING_RE = re.compile(r"(?:LaTeX|Package [^\s]+|Class [^\s]+) Warning:")
_PDFINFO_PAGES_RE = re.compile(r"^Pages:\s*(\d+)", re.MULTILINE)
_PDF_COUNT_RE = re.compile(rb"/Type\s*/Pages\b[^>]*?/Count\s+(\d+)")
_PDF_COUNT_REV_RE = re.compile(rb"/Count\s+(\d+)\b[^>]*?/Type\s*/Pages\b")
_PDF_PAGE_RE = re.compile(rb"/Type\s*/Page(?!s)\b")
_PDF_STREAM_RE = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.DOTALL)
_LOG_PAGES_RE = re.compile(r"Output written on\s+.+?\((\d+)\s+pages?", re.IGNORECASE | re.DOTALL)
_HEADING_LINE_RE = re.compile(
    r"\\(?:chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]{1,200})\}"
)
_HEADING_START_RE = re.compile(
    r"^\s*\\(?:chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{"
)
_LABEL_RE = re.compile(r"\\label\{([^}]+)\}")
_AUX_NEWLABEL_RE = re.compile(r"\\newlabel\{([^}]+)\}\{\{[^}]*\}\{(\d+)\}")
_TOC_CONTENTSLINE_RE = re.compile(
    r"\\contentsline\s*\{(?:chapter|section|subsection|subsubsection)\}\{(?:\\numberline\s*\{[^}]*\})?(.*?)\}\{(\d+)\}"
)
_INPUT_CMD_RE = re.compile(r"\\(?:input|include)\{([^}]+)\}")
_SYNCTEX_PAGE_RE = re.compile(r"^Page:(\d+)", re.MULTILINE)
_SYNCTEX_REC_RE = re.compile(r"^[hvxkg(\[](\d+),(\d+)(?:,|:)")
_SYNCTEX_BOX_RE = re.compile(
    r"^([(\[hv])(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+):(-?\d+),(-?\d+),(-?\d+)"
)
_SYNCTEX_NODE_RE = re.compile(
    r"^([xkg$])(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+))?"
)

# Cache parsed SyncTeX geometry keyed by (resolved_path, mtime_ns, size)
_SYNCTEX_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}


def _home_tinytex_dirs() -> list[Path]:
    home = Path.home()
    return [
        home / ".tinytex" / "TinyTeX" / "bin" / "universal-darwin",
        home / ".tinytex" / "TinyTeX" / "bin" / "x86_64-linux",
        home / ".tinytex" / "TinyTeX" / "bin" / "aarch64-linux",
        home / "Library" / "TinyTeX" / "bin" / "universal-darwin",
    ]


def _contract_home_path(path_value: str | Path | None) -> str | None:
    """Replace the local user home prefix with '~' so API responses never expose usernames."""
    if path_value is None:
        return None
    raw = str(path_value)
    home_str = str(Path.home())
    if raw == home_str:
        return "~"
    if raw.startswith(home_str + os.sep) or raw.startswith(home_str + "/"):
        return "~" + raw[len(home_str) :]
    return raw


def _search_dirs(extra_search_dirs: list[str | Path] | None = None) -> list[Path]:
    dirs: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path) -> None:
        s = str(p)
        if s and s not in seen:
            seen.add(s)
            dirs.append(p)

    for raw in os.environ.get("PATH", "").split(os.pathsep):
        if raw.strip():
            _add(Path(raw).expanduser())

    if extra_search_dirs is not None:
        for raw in extra_search_dirs:
            _add(Path(raw).expanduser())
    else:
        for p in _home_tinytex_dirs():
            _add(p)
        for raw in _SYSTEM_TEX_DIRS:
            _add(Path(raw))

    return dirs


def find_binary(
    name: str, extra_search_dirs: list[str | Path] | None = None
) -> str | None:
    """Locate a TeX/PDF binary across PATH, ~/.tinytex, and standard macOS/Homebrew TeX paths."""
    for directory in _search_dirs(extra_search_dirs):
        candidate = directory / name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def _discover_tex_raw(
    extra_search_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    engines_raw: dict[str, str | None] = {}
    found_dirs: list[str] = []
    seen_dirs: set[str] = set()

    for eng in _TEX_ENGINE_NAMES:
        found = find_binary(eng, extra_search_dirs=extra_search_dirs)
        engines_raw[eng] = found
        if found and eng != "docker":
            parent = str(Path(found).parent)
            if parent not in seen_dirs:
                seen_dirs.add(parent)
                found_dirs.append(parent)

    tinytex_detected = any(
        (p is not None and "tinytex" in p.lower()) for p in engines_raw.values()
    )
    if not tinytex_detected and extra_search_dirs is None:
        for tdir in _home_tinytex_dirs():
            if tdir.is_dir() and any(
                (tdir / b).is_file() for b in ("pdflatex", "xelatex", "tlmgr")
            ):
                tinytex_detected = True
                if str(tdir) not in seen_dirs:
                    seen_dirs.add(str(tdir))
                    found_dirs.append(str(tdir))
                break

    if engines_raw["latexmk"]:
        preferred = "latexmk"
    elif engines_raw["tectonic"]:
        preferred = "tectonic"
    elif engines_raw["pdflatex"]:
        preferred = "pdflatex"
    elif engines_raw["xelatex"]:
        preferred = "xelatex"
    else:
        preferred = "none"

    return {
        "available": preferred != "none",
        "preferred_engine": preferred,
        "tinytex_detected": tinytex_detected,
        "docker_available": bool(engines_raw["docker"]),
        "engines_raw": engines_raw,
        "extra_bin_dirs_raw": found_dirs,
    }


def get_tex_install_command(engine: str) -> str:
    """Return the official installation command for lightweight TeX engines (tectonic | tinytex)."""
    if engine == "tectonic":
        if sys.platform == "darwin" and find_binary("brew"):
            return "brew install tectonic"
        return "curl --proto '=https' --tlsv1.2 -fsSL https://drop-sh.fullyjustified.net | sh"
    if engine == "tinytex":
        return 'curl -sL "https://yihui.org/tinytex/install-bin-unix.sh" | sh'
    raise ValueError(f"Unsupported engine for install: {engine}")


def discover_tex_environment(
    extra_search_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Discover local TeX compilers with ~-contracted paths and actionable install hints."""
    raw = _discover_tex_raw(extra_search_dirs=extra_search_dirs)
    engines_safe = {
        k: _contract_home_path(v) for k, v in raw["engines_raw"].items()
    }
    extra_dirs_safe = [
        _contract_home_path(d) or d for d in raw["extra_bin_dirs_raw"]
    ]
    install_hints = [
        {
            "engine": "tectonic",
            "size": "~30 MB",
            "command": "paperops tex install --engine tectonic",
            "direct_command": get_tex_install_command("tectonic"),
            "note": "Fastest single-binary Rust TeX engine; auto-downloads missing .sty packages on demand.",
        },
        {
            "engine": "tinytex",
            "size": "~150 MB",
            "command": "paperops tex install --engine tinytex",
            "direct_command": get_tex_install_command("tinytex"),
            "note": "Minimal TeX Live distribution; 100% compatible with OSDI/ACM/IEEE/NeurIPS .cls templates.",
        },
        {
            "engine": "zero-install",
            "size": "0 MB",
            "command": "Drop externally compiled .pdf (+ optional .synctex.gz) into your paper repo",
            "direct_command": "",
            "note": "Full PDF.js Split-Pane Preview, SyncTeX highlights, Plan A/B PR diffs, and 0-token audits work without local LaTeX.",
        },
    ]
    return {
        "available": raw["available"],
        "preferred_engine": raw["preferred_engine"],
        "tinytex_detected": raw["tinytex_detected"],
        "docker_available": raw["docker_available"],
        "engines": engines_safe,
        "extra_bin_dirs": extra_dirs_safe,
        "install_hints": install_hints,
    }


_LOG_ERROR_LINE_RE = re.compile(r"^l\.(\d+)\b(.*)$")
_FILE_LINE_ERROR_RE = re.compile(
    r"^(\.?/?[^\s:]+\.(?:tex|sty|cls|bib|ltx)):(\d+):\s*(.+)$"
)
_OVERFULL_LINES_RE = re.compile(
    r"at lines?\s*(\d+)(?:--(\d+))?",
    re.IGNORECASE,
)
_UNDEF_REF_RE = re.compile(
    r"Reference\s+[`'\"]([^`'\"]+)[`'\"]\s+.*?undefined(?:\s+on input line\s+(\d+))?",
    re.IGNORECASE,
)
_UNDEF_CITE_RE = re.compile(
    r"Citation\s+[`'\"]([^`'\"]+)[`'\"]\s+.*?undefined(?:\s+on input line\s+(\d+))?",
    re.IGNORECASE,
)
_INPUT_LINE_RE = re.compile(r"on input line\s+(\d+)", re.IGNORECASE)
_LOG_TOKEN_FILE_EXTS = (
    ".tex",
    ".bib",
    ".sty",
    ".cls",
    ".bbl",
    ".ltx",
    ".def",
    ".cfg",
    ".clo",
    ".fd",
    ".aux",
    ".toc",
    ".out",
)
_REPO_DIAG_EXTS = (".tex", ".bib", ".sty", ".cls", ".ltx")
_NOISY_SUMMARY_WARNINGS = (
    "there were undefined references",
    "there were multiply-defined labels",
    "label(s) may have changed",
)


def _resolve_log_file_token(
    raw_token: str,
    repo_root: Path | None,
) -> str | None:
    token = raw_token.strip().strip('"').strip("'")
    if not token:
        return None
    low = token.lower()
    if not any(low.endswith(ext) for ext in _REPO_DIAG_EXTS):
        return None
    if repo_root is not None:
        try:
            cand = (
                Path(token).expanduser().resolve()
                if Path(token).is_absolute()
                else (repo_root / token).resolve()
            )
            rel = cand.relative_to(repo_root).as_posix()
            if cand.is_file():
                return rel
            # Also allow synthetic relative paths in unit tests when inside repo_root
            if not Path(token).is_absolute() and not rel.startswith(".."):
                return rel
        except ValueError:
            return None
        return None
    # No repo_root provided: accept clean relative paths (skip system absolute paths)
    cleaned = token[2:] if token.startswith("./") else token
    if cleaned.startswith("/") or ".." in Path(cleaned).parts:
        return None
    return cleaned


def _update_log_file_stack(
    line: str,
    stack: list[str | None],
    repo_root: Path | None,
) -> None:
    """Update the TeX .log parenthesis file-inclusion stack for a single log line."""
    n = len(line)
    i = 0
    while i < n:
        ch = line[i]
        if ch == "(":
            j = i + 1
            if j < n and line[j] == '"':
                end_q = line.find('"', j + 1)
                token = line[j + 1 : end_q] if end_q != -1 else line[j + 1 :]
                resolved = _resolve_log_file_token(token, repo_root)
                stack.append(resolved)
                i = (end_q + 1) if end_q != -1 else n
                continue
            # Scan token up to whitespace or closing/opening paren
            k = j
            while k < n and line[k] not in " \t\r\n()[]":
                k += 1
            token = line[j:k]
            resolved = _resolve_log_file_token(token, repo_root)
            stack.append(resolved)
            i = k
            continue
        if ch == ")":
            if stack:
                stack.pop()
        i += 1


def _top_repo_file(stack: list[str | None], fallback: str | None) -> str | None:
    for item in reversed(stack):
        if item is not None:
            return item
    return fallback


def parse_compile_diagnostics(
    log_text: str,
    repo_path: Path | str | None = None,
    main_tex: str = "main.tex",
) -> list[CompileDiagnostic]:
    """Parse structured LaTeX errors, overfull hboxes, and undefined ref/cite warnings from a TeX .log."""
    if not log_text:
        return []

    repo_root = Path(repo_path).expanduser().resolve() if repo_path else None
    fallback_file = main_tex.strip() or None
    lines = log_text.splitlines()
    stack: list[str | None] = []
    diagnostics: list[CompileDiagnostic] = []
    seen_keys: set[tuple[str, str, str | None, int | None, str]] = set()

    def _push(
        severity: str,
        kind: str,
        file_rel: str | None,
        line_num: int | None,
        message: str,
    ) -> None:
        clean_msg = re.sub(r"\s+", " ", message).strip()[:300]
        if not clean_msg:
            return
        key = (severity, kind, file_rel, line_num, clean_msg)
        if key in seen_keys:
            return
        seen_keys.add(key)
        diagnostics.append(
            CompileDiagnostic(
                severity=severity,  # type: ignore[arg-type]
                kind=kind,  # type: ignore[arg-type]
                file=file_rel,
                line=line_num,
                message=clean_msg,
            )
        )

    i = 0
    total = len(lines)
    while i < total:
        raw = lines[i]
        stripped = raw.strip()

        # 1. File:line: error format (-file-line-error)
        fle = _FILE_LINE_ERROR_RE.match(stripped)
        if fle:
            resolved_f = _resolve_log_file_token(fle.group(1), repo_root) or _top_repo_file(
                stack, fallback_file
            )
            line_num = int(fle.group(2))
            msg = fle.group(3).strip()
            # Skip non-error informational lines that might match
            if not msg.lower().startswith("warning"):
                _push("error", "latex_error", resolved_f, line_num, msg)
                i += 1
                continue

        # 2. Classic TeX "! ..." error + lookahead for "l.<N>"
        if raw.startswith("! "):
            err_msg = raw[2:].strip()
            err_line: int | None = None
            cur_file = _top_repo_file(stack, fallback_file)
            look = i + 1
            while look < min(total, i + 15):
                lm = _LOG_ERROR_LINE_RE.match(lines[look].strip())
                if lm:
                    err_line = int(lm.group(1))
                    ctx = lm.group(2).strip()
                    if ctx and ctx not in err_msg:
                        err_msg = f"{err_msg} ({ctx[:80]})"
                    break
                if lines[look].startswith("! "):
                    break
                look += 1
            _push("error", "latex_error", cur_file, err_line, err_msg)
            i += 1
            continue

        # 3. Overfull \hbox
        if _OVERFULL_RE.search(raw):
            cur_file = _top_repo_file(stack, fallback_file)
            om = _OVERFULL_LINES_RE.search(raw)
            line_num = int(om.group(1)) if (om and om.group(1)) else None
            _push("warning", "overfull", cur_file, line_num, stripped)
            i += 1
            continue

        # 4. LaTeX / Package / Class warnings (stitch wrapped continuation lines)
        if _WARNING_RE.search(raw):
            cur_file = _top_repo_file(stack, fallback_file)
            combined = stripped
            consumed = 0
            while (
                not combined.endswith(".")
                and i + consumed + 1 < total
                and consumed < 2
            ):
                nxt = lines[i + consumed + 1].strip()
                if (
                    not nxt
                    or nxt.startswith("!")
                    or nxt.startswith("(")
                    or _WARNING_RE.search(nxt)
                    or _OVERFULL_RE.search(nxt)
                ):
                    break
                combined = f"{combined} {nxt}"
                consumed += 1

            low_comb = combined.lower()
            ref_m = _UNDEF_REF_RE.search(combined)
            cite_m = _UNDEF_CITE_RE.search(combined)
            line_m = _INPUT_LINE_RE.search(combined)
            line_num = int(line_m.group(1)) if line_m else None

            if ref_m:
                r_line = int(ref_m.group(2)) if ref_m.group(2) else line_num
                _push("warning", "undef_ref", cur_file, r_line, combined)
            elif cite_m:
                c_line = int(cite_m.group(2)) if cite_m.group(2) else line_num
                _push("warning", "undef_cite", cur_file, c_line, combined)
            elif not any(noise in low_comb for noise in _NOISY_SUMMARY_WARNINGS):
                _push("warning", "warning", cur_file, line_num, combined)

            i += 1 + consumed
            continue

        # Regular log line: update TeX file-inclusion stack
        _update_log_file_stack(raw, stack, repo_root)
        i += 1

    # Cap at 200 diagnostics while preserving all errors
    if len(diagnostics) > 200:
        errors = [d for d in diagnostics if d.severity == "error"]
        warnings = [d for d in diagnostics if d.severity != "error"]
        keep_w = max(0, 200 - len(errors))
        diagnostics = errors + warnings[:keep_w]
    return diagnostics


# --- LaTeX Symbol Index (Citations, Labels, Figures, Macros) ---

_BIB_ENTRY_START_RE = re.compile(
    r"@([A-Za-z]+)\s*[{(]\s*([^,\s{}()]+)\s*,", re.MULTILINE
)
_BIB_FIELD_RE = re.compile(
    r"\b(title|author|year)\s*=\s*", re.IGNORECASE
)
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


def _extract_balanced_brace_value(text: str, open_brace_idx: int) -> tuple[str, int]:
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
            # Only strip outer braces if they balance to the very end
            inner, end_pos = _extract_balanced_brace_value(val, 0)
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

        # Slice the entry body by balancing braces/parens from the entry opener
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
                raw_val, _ = _extract_balanced_brace_value(body, pos)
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


def _strip_tex_comment(line: str) -> str:
    return re.sub(r"(?<!\\)%.*$", "", line)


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
    window_lines = [_strip_tex_comment(lines[k]) for k in range(start, zero_idx + 1)]
    window = "\n".join(window_lines)
    matches = list(_CONTEXT_CMD_RE.finditer(window))
    if not matches:
        return ""
    last = matches[-1]
    inner, _ = _extract_balanced_brace_value(window, last.end() - 1)
    # Remove any nested \label{...} and collapse whitespace
    cleaned = _LABEL_RE.sub("", inner)
    cleaned = re.sub(r"\\(?:emph|textbf|textit|texttt|textsc)\{([^{}]*)\}", r"\1", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:120]


def extract_repo_symbols(
    repo_path: Path | str, main_tex: str = "main.tex"
) -> dict[str, Any]:
    """Build a fast LaTeX symbol index: citations (.bib), labels (.tex), figures, and custom macros."""
    from .store import list_repo_source_files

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
            code = _strip_tex_comment(raw_line)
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

    # Also collect custom zero-arg macros from repo .sty files
    for rel_other in files_map["other_files"]:
        if not rel_other.lower().endswith(".sty"):
            continue
        path = repo_root / rel_other
        try:
            raw_lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for idx, raw_line in enumerate(raw_lines):
            code = _strip_tex_comment(raw_line)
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


# --- Document Outline Traversal ---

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
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _strip_comments_preserve_newlines(text: str) -> str:
    """Strip unescaped % comments while preserving exact line count/offsets."""
    out_lines: list[str] = []
    for line in text.splitlines():
        out_lines.append(_strip_tex_comment(line))
    return "\n".join(out_lines)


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
    counters = [0, 0, 0, 0, 0]  # [part/chap, sec, subsec, subsubsec, para]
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
        # Inspect up to the next 4 lines (or until next structural command)
        tail = code[after_pos : after_pos + 400]
        tail_lines = tail.splitlines()[:4]
        snippet = "\n".join(tail_lines)
        # Stop before next section/float start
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
                    raw_title, end_pos = _extract_balanced_brace_value(code, open_brace)
                    level = _OUTLINE_SECTION_LEVELS[sec_cmd]
                    number = "" if starred else _next_section_number(level)
                    current_sec_level = max(1, min(level, 3))
                    label = _find_nearby_label(code, end_pos)
                    raw_clean = re.sub(r"\s+", " ", raw_title).strip()
                    clean_title = _clean_outline_title(raw_title) or raw_clean
                    idx_id = f"sec-{len(items)}"
                    items.append(
                        {
                            "id": idx_id,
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
                    end_re = re.compile(
                        rf"\\end\{{{re.escape(float_kind)}\*?\}}"
                    )
                    end_m = end_re.search(code, m.end())
                    body_end = end_m.start() if end_m else min(n, m.end() + 4000)
                    body = code[m.end() : body_end]

                    cap_m = _OUTLINE_CAPTION_RE.search(body)
                    raw_cap = ""
                    if cap_m:
                        raw_cap, _ = _extract_balanced_brace_value(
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


def parse_latex_log(log_text: str) -> tuple[int, list[str], int, str]:
    """Parse LaTeX log text for overfull hboxes, warnings count, and tail lines."""
    lines = log_text.splitlines()
    overfull_lines: list[str] = []
    warnings_count = 0

    for line in lines:
        if _OVERFULL_RE.search(line):
            overfull_lines.append(line.strip())
        if _WARNING_RE.search(line):
            warnings_count += 1

    log_tail = "\n".join(lines[-40:])
    return len(overfull_lines), overfull_lines, warnings_count, log_tail


def parse_pages_from_log(log_text: str) -> int | None:
    """Extract total page count from LaTeX log 'Output written on ... (N pages, ...)' lines."""
    if not log_text:
        return None
    # Collapse hard 79-column line wraps inside the Output written summary
    matches = list(_LOG_PAGES_RE.finditer(log_text))
    if matches:
        return int(matches[-1].group(1))
    unwrapped = re.sub(r"\r?\n", "", log_text)
    matches = list(_LOG_PAGES_RE.finditer(unwrapped))
    if matches:
        return int(matches[-1].group(1))
    return None


def _extract_pages_from_pdf_bytes(data: bytes) -> int | None:
    counts = [int(m.group(1)) for m in _PDF_COUNT_RE.finditer(data)]
    counts.extend(int(m.group(1)) for m in _PDF_COUNT_REV_RE.finditer(data))
    if counts:
        return max(counts)
    pages = len(_PDF_PAGE_RE.findall(data))
    if pages > 0:
        return pages
    return None


def count_pdf_pages(pdf_path: Path) -> int | None:
    """Determine PDF page count via pdfinfo, raw PDF scan, or FlateDecode object stream scan."""
    if not pdf_path.is_file():
        return None

    pdfinfo = find_binary("pdfinfo")
    if pdfinfo:
        try:
            res = subprocess.run(
                [pdfinfo, str(pdf_path)],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            if res.returncode == 0:
                match = _PDFINFO_PAGES_RE.search(res.stdout)
                if match:
                    return int(match.group(1))
        except Exception:
            pass

    # Pure-Python fallback: scan raw PDF bytes and compressed object streams (PDF 1.5+)
    try:
        data = pdf_path.read_bytes()
        direct = _extract_pages_from_pdf_bytes(data)
        if direct is not None:
            return direct

        objstm_counts: list[int] = []
        objstm_pages = 0
        for match in _PDF_STREAM_RE.finditer(data):
            raw_stream = match.group(1)
            if len(raw_stream) > 2_000_000:
                continue
            try:
                decompressed = zlib.decompress(raw_stream)
            except zlib.error:
                continue
            for cm in _PDF_COUNT_RE.finditer(decompressed):
                objstm_counts.append(int(cm.group(1)))
            for cm in _PDF_COUNT_REV_RE.finditer(decompressed):
                objstm_counts.append(int(cm.group(1)))
            objstm_pages += len(_PDF_PAGE_RE.findall(decompressed))

        if objstm_counts:
            return max(objstm_counts)
        if objstm_pages > 0:
            return objstm_pages
    except OSError:
        return None
    return None


def find_existing_artifacts(
    repo_dir: Path, main_tex: str
) -> tuple[Path | None, Path | None]:
    """Find the best existing (.pdf, .log) pair in repo root, output/pdf/, output/, or build/."""
    stem = Path(main_tex).stem
    search_dirs = [
        repo_dir,
        repo_dir / "output" / "pdf",
        repo_dir / "output",
        repo_dir / "build",
        repo_dir / "out",
        repo_dir / "dist",
    ]

    pdf_candidates: list[Path] = []
    log_candidates: list[Path] = []

    for directory in search_dirs:
        if not directory.is_dir():
            continue
        exact_pdf = directory / f"{stem}.pdf"
        if exact_pdf.is_file():
            pdf_candidates.append(exact_pdf)
        exact_log = directory / f"{stem}.log"
        if exact_log.is_file():
            log_candidates.append(exact_log)

    if not pdf_candidates:
        for directory in search_dirs:
            if directory.is_dir():
                pdf_candidates.extend(sorted(directory.glob("*.pdf")))

    if not log_candidates:
        for directory in search_dirs:
            if directory.is_dir():
                log_candidates.extend(sorted(directory.glob("*.log")))

    best_pdf = (
        max(pdf_candidates, key=lambda p: p.stat().st_mtime) if pdf_candidates else None
    )
    best_log = (
        max(log_candidates, key=lambda p: p.stat().st_mtime) if log_candidates else None
    )
    return best_pdf, best_log


def _makefile_looks_like_latex(repo_dir: Path) -> bool:
    makefile = repo_dir / "Makefile"
    if not makefile.is_file():
        return False
    try:
        text = makefile.read_text(encoding="utf-8", errors="replace").lower()
    except OSError:
        return False
    return any(
        tok in text
        for tok in ("pdflatex", "latexmk", "xelatex", "tectonic", "lualatex", ".tex")
    )


def _augmented_tex_env(extra_bin_dirs_raw: list[str]) -> dict[str, str]:
    env = dict(os.environ)
    existing = env.get("PATH", "")
    parts: list[str] = []
    seen: set[str] = set()
    for d in [*extra_bin_dirs_raw, *existing.split(os.pathsep)]:
        if d and d not in seen:
            seen.add(d)
            parts.append(d)
    env["PATH"] = os.pathsep.join(parts)
    return env


def _inspect_existing_artifacts_report(
    repo_dir: Path,
    main_tex: str,
    repo_id: str,
    missing_compiler: bool = False,
    error_code: str | None = None,
    guidance: str | None = None,
) -> CompileReport:
    existing_pdf, existing_log = find_existing_artifacts(repo_dir, main_tex)
    overfull_count = 0
    overfull_lines: list[str] = []
    warnings_count = 0
    diagnostics: list[CompileDiagnostic] = []
    log_tail = ""
    log_text = ""
    if existing_log is not None:
        log_text = existing_log.read_text(encoding="utf-8", errors="replace")
        overfull_count, overfull_lines, warnings_count, log_tail = parse_latex_log(
            log_text
        )
        diagnostics = parse_compile_diagnostics(
            log_text, repo_path=repo_dir, main_tex=main_tex
        )

    if guidance:
        log_tail = guidance
    elif not log_tail:
        log_tail = (
            "No local LaTeX compiler found and no existing .log file was detected in "
            "repo root, output/pdf/, output/, or build/."
        )

    pages = count_pdf_pages(existing_pdf) if existing_pdf is not None else None
    if pages is None and log_text:
        pages = parse_pages_from_log(log_text)

    if missing_compiler:
        return CompileReport(
            repo_id=repo_id,
            ok=False,
            engine="none",
            engine_used=None,
            pdf_path=str(existing_pdf) if existing_pdf is not None else None,
            pages=pages,
            overfull_count=overfull_count,
            overfull_lines=overfull_lines,
            warnings_count=warnings_count,
            diagnostics=diagnostics,
            log_tail=log_tail,
            missing_compiler=True,
            error_code=error_code or "NO_TEX_COMPILER",
            compiled_at=utc_now_iso(),
        )

    has_artifacts = existing_pdf is not None or existing_log is not None
    return CompileReport(
        repo_id=repo_id,
        ok=has_artifacts,
        engine="existing-artifacts" if has_artifacts else "none",
        engine_used="existing-artifacts" if has_artifacts else None,
        pdf_path=str(existing_pdf) if existing_pdf is not None else None,
        pages=pages,
        overfull_count=overfull_count,
        overfull_lines=overfull_lines,
        warnings_count=warnings_count,
        diagnostics=diagnostics,
        log_tail=log_tail,
        missing_compiler=False,
        error_code=None,
        compiled_at=utc_now_iso(),
    )


def compile_latex(
    repo_path: Path | str,
    main_tex: str = "main.tex",
    engine: str = "auto",
    repo_id: str = "",
    check_only: bool = False,
    timeout_seconds: int = 120,
    data_dir: Path | str | None = None,
    extra_search_dirs: list[str | Path] | None = None,
) -> CompileReport:
    """Compile a LaTeX repository using smart toolchain discovery (Makefile / latexmk / tectonic / pdflatex / xelatex / opt-in docker)."""
    repo_dir = Path(repo_path).expanduser().resolve()

    if check_only:
        return _inspect_existing_artifacts_report(
            repo_dir=repo_dir,
            main_tex=main_tex,
            repo_id=repo_id,
            missing_compiler=False,
        )

    raw_env = _discover_tex_raw(extra_search_dirs=extra_search_dirs)
    engines_raw: dict[str, str | None] = raw_env["engines_raw"]
    env = _augmented_tex_env(raw_env["extra_bin_dirs_raw"])
    main_tex_path = repo_dir / main_tex
    stem = Path(main_tex).stem
    build_dir = get_data_dir(data_dir) / "builds" / (repo_id or repo_dir.name)

    # Explicit opt-in Docker compilation
    if engine == "docker":
        docker_bin = engines_raw.get("docker")
        if not docker_bin:
            return _inspect_existing_artifacts_report(
                repo_dir=repo_dir,
                main_tex=main_tex,
                repo_id=repo_id,
                missing_compiler=True,
                error_code="NO_TEX_COMPILER",
                guidance="Docker binary not found in PATH. Install Docker or use 'paperops tex install --engine tectonic|tinytex'.",
            )
        cmd = [
            docker_bin,
            "run",
            "--rm",
            "-v",
            f"{repo_dir}:/work",
            "-w",
            "/work",
            "texlive/texlive:latest",
            "latexmk",
            "-pdf",
            "-synctex=1",
            "-interaction=nonstopmode",
            main_tex,
        ]
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            pdf_found, log_found = find_existing_artifacts(repo_dir, main_tex)
            log_text = (
                log_found.read_text(encoding="utf-8", errors="replace")
                if log_found is not None
                else (proc.stdout + "\n" + proc.stderr)
            )
            ov_cnt, ov_lines, warn_cnt, tail = parse_latex_log(log_text)
            diagnostics = parse_compile_diagnostics(
                log_text, repo_path=repo_dir, main_tex=main_tex
            )
            pages = count_pdf_pages(pdf_found) if pdf_found is not None else None
            if pages is None:
                pages = parse_pages_from_log(log_text)
            return CompileReport(
                repo_id=repo_id,
                ok=(proc.returncode == 0 and pdf_found is not None),
                engine="docker",
                engine_used="docker",
                pdf_path=str(pdf_found) if pdf_found is not None else None,
                pages=pages,
                overfull_count=ov_cnt,
                overfull_lines=ov_lines,
                warnings_count=warn_cnt,
                diagnostics=diagnostics,
                log_tail=tail,
                missing_compiler=False,
                error_code=None if proc.returncode == 0 else "COMPILE_FAILED",
                compiled_at=utc_now_iso(),
            )
        except subprocess.TimeoutExpired:
            return CompileReport(
                repo_id=repo_id,
                ok=False,
                engine="docker",
                engine_used="docker",
                log_tail=f"Docker compilation timed out after {timeout_seconds}s.",
                error_code="COMPILE_TIMEOUT",
                compiled_at=utc_now_iso(),
            )

    # Resolve target local engine
    make_bin = find_binary("make", extra_search_dirs=extra_search_dirs)
    chosen: str | None = None
    if engine == "auto":
        if _makefile_looks_like_latex(repo_dir) and make_bin and raw_env["available"]:
            chosen = "makefile"
        elif engines_raw["latexmk"]:
            chosen = "latexmk"
        elif engines_raw["tectonic"]:
            chosen = "tectonic"
        elif engines_raw["pdflatex"]:
            chosen = "pdflatex"
        elif engines_raw["xelatex"]:
            chosen = "xelatex"
    elif engine == "makefile":
        if _makefile_looks_like_latex(repo_dir) and make_bin:
            chosen = "makefile"
    elif engines_raw.get(engine):
        chosen = engine

    if chosen is None:
        return _inspect_existing_artifacts_report(
            repo_dir=repo_dir,
            main_tex=main_tex,
            repo_id=repo_id,
            missing_compiler=True,
            error_code="NO_TEX_COMPILER",
            guidance=(
                "No local LaTeX compiler detected. Install Tectonic (~30 MB) via "
                "'paperops tex install --engine tectonic', TinyTeX (~150 MB) via "
                "'paperops tex install --engine tinytex', or drop an externally compiled PDF in the repo."
            ),
        )

    if chosen != "makefile" and not main_tex_path.is_file():
        return _inspect_existing_artifacts_report(
            repo_dir=repo_dir,
            main_tex=main_tex,
            repo_id=repo_id,
            missing_compiler=False,
            guidance=f"Main TeX file not found: {main_tex}",
        )

    try:
        if chosen == "makefile":
            assert make_bin is not None
            proc = subprocess.run(
                [make_bin],
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            pdf_found, log_found = find_existing_artifacts(repo_dir, main_tex)
            log_text = (
                log_found.read_text(encoding="utf-8", errors="replace")
                if log_found is not None
                else (proc.stdout + "\n" + proc.stderr)
            )
            ov_cnt, ov_lines, warn_cnt, tail = parse_latex_log(log_text)
            diagnostics = parse_compile_diagnostics(
                log_text, repo_path=repo_dir, main_tex=main_tex
            )
            pages = count_pdf_pages(pdf_found) if pdf_found is not None else None
            if pages is None:
                pages = parse_pages_from_log(log_text)
            return CompileReport(
                repo_id=repo_id,
                ok=(proc.returncode == 0 and pdf_found is not None),
                engine="makefile",
                engine_used="makefile",
                pdf_path=str(pdf_found) if pdf_found is not None else None,
                pages=pages,
                overfull_count=ov_cnt,
                overfull_lines=ov_lines,
                warnings_count=warn_cnt,
                diagnostics=diagnostics,
                log_tail=tail,
                missing_compiler=False,
                error_code=None if proc.returncode == 0 else "COMPILE_FAILED",
                compiled_at=utc_now_iso(),
            )

        build_dir.mkdir(parents=True, exist_ok=True)
        if chosen == "latexmk":
            bin_path = engines_raw["latexmk"]
            assert bin_path is not None
            proc = subprocess.run(
                [
                    bin_path,
                    "-pdf",
                    "-synctex=1",
                    "-interaction=nonstopmode",
                    f"-outdir={build_dir}",
                    main_tex,
                ],
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
        elif chosen == "tectonic":
            bin_path = engines_raw["tectonic"]
            assert bin_path is not None
            proc = subprocess.run(
                [
                    bin_path,
                    "-X",
                    "compile",
                    "--synctex",
                    "--outdir",
                    str(build_dir),
                    main_tex,
                ],
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            if proc.returncode != 0 and not (build_dir / f"{stem}.pdf").is_file():
                proc = subprocess.run(
                    [
                        bin_path,
                        "--synctex",
                        "--outdir",
                        str(build_dir),
                        main_tex,
                    ],
                    cwd=str(repo_dir),
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=timeout_seconds,
                    check=False,
                )
        else:
            # pdflatex or xelatex (+ optional bibtex & 2nd pass)
            bin_path = engines_raw[chosen]
            assert bin_path is not None
            tex_cmd = [
                bin_path,
                "-synctex=1",
                "-interaction=nonstopmode",
                f"-output-directory={build_dir}",
                main_tex,
            ]
            proc = subprocess.run(
                tex_cmd,
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            aux_path = build_dir / f"{stem}.aux"
            bibtex_bin = engines_raw.get("bibtex")
            if (
                proc.returncode == 0
                and bibtex_bin
                and aux_path.is_file()
                and r"\bibdata" in aux_path.read_text(encoding="utf-8", errors="replace")
            ):
                bib_env = dict(env)
                bib_env["BIBINPUTS"] = f"{repo_dir}{os.pathsep}{bib_env.get('BIBINPUTS', '')}"
                subprocess.run(
                    [bibtex_bin, stem],
                    cwd=str(build_dir),
                    env=bib_env,
                    capture_output=True,
                    text=True,
                    timeout=min(30, timeout_seconds),
                    check=False,
                )
                proc = subprocess.run(
                    tex_cmd,
                    cwd=str(repo_dir),
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=timeout_seconds,
                    check=False,
                )

        built_pdf = build_dir / f"{stem}.pdf"
        built_log = build_dir / f"{stem}.log"
        log_text = (
            built_log.read_text(encoding="utf-8", errors="replace")
            if built_log.is_file()
            else (proc.stdout + "\n" + proc.stderr)
        )
        overfull_count, overfull_lines, warnings_count, log_tail = parse_latex_log(
            log_text
        )
        diagnostics = parse_compile_diagnostics(
            log_text, repo_path=repo_dir, main_tex=main_tex
        )
        pdf_path = str(built_pdf) if built_pdf.is_file() else None
        pages = count_pdf_pages(built_pdf) if built_pdf.is_file() else None

        if pdf_path is None:
            existing_pdf, _ = find_existing_artifacts(repo_dir, main_tex)
            if existing_pdf is not None:
                pdf_path = str(existing_pdf)
                pages = count_pdf_pages(existing_pdf)

        if pages is None:
            pages = parse_pages_from_log(log_text)

        ok = proc.returncode == 0 and built_pdf.is_file()
        return CompileReport(
            repo_id=repo_id,
            ok=ok,
            engine=chosen,
            engine_used=chosen,
            pdf_path=pdf_path,
            pages=pages,
            overfull_count=overfull_count,
            overfull_lines=overfull_lines,
            warnings_count=warnings_count,
            diagnostics=diagnostics,
            log_tail=log_tail,
            missing_compiler=False,
            error_code=None if ok else "COMPILE_FAILED",
            compiled_at=utc_now_iso(),
        )
    except subprocess.TimeoutExpired:
        return CompileReport(
            repo_id=repo_id,
            ok=False,
            engine=chosen,
            engine_used=chosen,
            pdf_path=None,
            pages=None,
            overfull_count=0,
            overfull_lines=[],
            warnings_count=0,
            log_tail=f"Compilation ({chosen}) timed out after {timeout_seconds}s.",
            missing_compiler=False,
            error_code="COMPILE_TIMEOUT",
            compiled_at=utc_now_iso(),
        )


def compile_repo(
    repo: PaperRepo,
    check_only: bool = False,
    engine: str = "auto",
    timeout_seconds: int = 120,
    data_dir: Path | str | None = None,
    extra_search_dirs: list[str | Path] | None = None,
) -> CompileReport:
    """Compile a registered PaperRepo (or inspect existing PDF/.log artifacts when check_only=True)."""
    return compile_latex(
        repo_path=repo.path,
        main_tex=repo.main_tex,
        engine=engine,
        repo_id=repo.id,
        check_only=check_only,
        timeout_seconds=timeout_seconds,
        data_dir=data_dir,
        extra_search_dirs=extra_search_dirs,
    )


def open_local_pdf(pdf_path: str) -> bool:
    """Open a compiled PDF file in the local OS viewer (Preview on macOS)."""
    target = Path(pdf_path).expanduser().resolve()
    if not target.is_file() or target.suffix.lower() != ".pdf":
        return False

    if sys.platform == "darwin":
        subprocess.Popen(["open", str(target)])
        return True
    if sys.platform.startswith("linux"):
        opener = shutil.which("xdg-open")
        if opener:
            subprocess.Popen([opener, str(target)])
            return True
    return False


def find_existing_pdf(
    repo: PaperRepo, last_compile_pdf: str | None = None
) -> Path | None:
    """Resolve the best available compiled PDF path for a repository."""
    if last_compile_pdf:
        candidate = Path(last_compile_pdf).expanduser()
        if candidate.is_file() and candidate.suffix.lower() == ".pdf":
            return candidate
    repo_dir = Path(repo.path).expanduser().resolve()
    existing_pdf, _ = find_existing_artifacts(repo_dir, repo.main_tex)
    return existing_pdf


def _strip_tex_comment(line: str) -> str:
    """Strip unescaped % comments from a single LaTeX source line."""
    idx = 0
    while True:
        pos = line.find("%", idx)
        if pos == -1:
            return line
        # Count preceding backslashes to distinguish \% from %
        bs = 0
        j = pos - 1
        while j >= 0 and line[j] == "\\":
            bs += 1
            j -= 1
        if bs % 2 == 0:
            return line[:pos]
        idx = pos + 1


def _normalize_heading(text: str) -> str:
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
        code = _strip_tex_comment(raw)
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


def _lookup_page_via_synctex(
    repo_dir: Path, rel_file: str, line_start: int, pdf_path: Path | None
) -> int | None:
    """Resolve exact PDF page via synctex CLI or pure-Python .synctex(.gz) parsing."""
    if pdf_path is None or not pdf_path.is_file():
        return None

    synctex_gz = pdf_path.with_suffix(".synctex.gz")
    synctex_plain = pdf_path.with_suffix(".synctex")
    synctex_file = (
        synctex_gz
        if synctex_gz.is_file()
        else (synctex_plain if synctex_plain.is_file() else None)
    )
    if synctex_file is None:
        return None

    # 1. Try synctex CLI if installed
    synctex_bin = find_binary("synctex")
    if synctex_bin:
        abs_tex = (repo_dir / rel_file).resolve()
        try:
            proc = subprocess.run(
                [
                    synctex_bin,
                    "view",
                    "-i",
                    f"{max(1, line_start)}:1:{abs_tex}",
                    "-o",
                    str(pdf_path),
                ],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if proc.returncode == 0:
                m = _SYNCTEX_PAGE_RE.search(proc.stdout)
                if m:
                    return int(m.group(1))
        except Exception:
            pass

    # 2. Pure-Python .synctex(.gz) fallback
    target_norm = Path(rel_file).as_posix().lstrip("./")
    target_name = Path(rel_file).name
    matching_tags: set[int] = set()
    basename_tags: set[int] = set()

    current_page: int | None = None
    best_dist: int | None = None
    best_page: int | None = None
    fallback_dist: int | None = None
    fallback_page: int | None = None

    try:
        opener = gzip.open if synctex_file.suffix == ".gz" else open
        with opener(synctex_file, "rt", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("Input:"):
                    parts = line.split(":", 2)
                    if len(parts) == 3 and parts[1].isdigit():
                        tag = int(parts[1])
                        raw_path = parts[2].strip().replace("\\", "/")
                        norm_path = re.sub(r"/\./", "/", raw_path)
                        if norm_path.endswith("/" + target_norm) or norm_path == target_norm or norm_path == f"./{target_norm}":
                            matching_tags.add(tag)
                        elif Path(norm_path).name == target_name:
                            basename_tags.add(tag)
                    continue

                if line.startswith("{"):
                    rest = line[1:].strip()
                    if rest.isdigit():
                        current_page = int(rest)
                    continue
                if line.startswith("}"):
                    current_page = None
                    continue

                if current_page is None:
                    continue
                if not matching_tags and not basename_tags:
                    continue

                rec = _SYNCTEX_REC_RE.match(line)
                if not rec:
                    continue
                tag = int(rec.group(1))
                rec_line = int(rec.group(2))
                dist = abs(rec_line - line_start)

                if tag in matching_tags:
                    if best_dist is None or dist < best_dist:
                        best_dist = dist
                        best_page = current_page
                        if dist == 0:
                            return best_page
                elif tag in basename_tags:
                    if fallback_dist is None or dist < fallback_dist:
                        fallback_dist = dist
                        fallback_page = current_page
    except OSError:
        return None

    return best_page if best_page is not None else fallback_page


def _lookup_page_via_aux_toc(
    repo_dir: Path,
    file_lines: list[str],
    line_start: int,
    section_title: str | None,
    pdf_path: Path | None,
) -> int | None:
    """Resolve PDF page from .aux / .toc files via \\newlabel or \\contentsline entries."""
    search_dirs: list[Path] = []
    if pdf_path is not None:
        search_dirs.append(pdf_path.parent)
    search_dirs.extend(
        [
            repo_dir,
            repo_dir / "output" / "pdf",
            repo_dir / "output",
            repo_dir / "build",
            repo_dir / "out",
            repo_dir / "dist",
        ]
    )

    aux_toc_files: list[Path] = []
    seen: set[Path] = set()
    for d in search_dirs:
        if not d.is_dir():
            continue
        for pattern in ("*.aux", "*.toc"):
            for p in sorted(d.glob(pattern)):
                rp = p.resolve()
                if rp not in seen and p.is_file():
                    seen.add(rp)
                    aux_toc_files.append(p)

    if not aux_toc_files:
        return None

    label_pages: dict[str, int] = {}
    toc_entries: list[tuple[str, int]] = []

    for aux_path in aux_toc_files:
        try:
            text = aux_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for m in _AUX_NEWLABEL_RE.finditer(text):
            label_pages[m.group(1).strip()] = int(m.group(2))
        for m in _TOC_CONTENTSLINE_RE.finditer(text):
            norm = _normalize_heading(m.group(1))
            if norm:
                toc_entries.append((norm, int(m.group(2))))

    # 1. Check nearest \label{...} at or before line_start (or first label in file)
    clamped = max(1, min(line_start, len(file_lines))) if file_lines else 1
    nearest_label_page: int | None = None
    first_label_page: int | None = None
    for idx, raw in enumerate(file_lines, start=1):
        code = _strip_tex_comment(raw)
        for lm in _LABEL_RE.finditer(code):
            key = lm.group(1).strip()
            if key in label_pages:
                if first_label_page is None:
                    first_label_page = label_pages[key]
                if idx <= clamped:
                    nearest_label_page = label_pages[key]
    if nearest_label_page is not None:
        return nearest_label_page

    # 2. Match section/subsection heading against .aux/.toc contentsline
    if section_title and toc_entries:
        target_norm = _normalize_heading(section_title)
        if target_norm:
            for idx, (norm, page) in enumerate(toc_entries):
                if norm == target_norm or (
                    len(target_norm) >= 4 and (target_norm in norm or norm in target_norm)
                ):
                    # Interpolate within section if next entry has a higher page number
                    if idx + 1 < len(toc_entries) and len(file_lines) > 1:
                        next_page = toc_entries[idx + 1][1]
                        if next_page > page:
                            frac = max(0.0, min(1.0, (line_start - 1) / max(1, len(file_lines) - 1)))
                            return page + int(round(frac * (next_page - page)))
                    return page

    return first_label_page


def _estimate_page_proportional(
    repo_dir: Path,
    main_tex: str,
    rel_file: str,
    line_start: int,
    total_file_lines: int,
    total_pages: int | None,
) -> int | None:
    """Fallback proportional page estimate using \\input/\\include order in main.tex."""
    if not total_pages or total_pages <= 0:
        return None

    target_norm = Path(rel_file).as_posix().lstrip("./")
    ordered_files: list[str] = []
    main_path = repo_dir / main_tex
    if main_path.is_file():
        try:
            main_text = main_path.read_text(encoding="utf-8", errors="replace")
            body = main_text.split(r"\begin{document}", 1)[-1]
            for raw_line in body.splitlines():
                code = _strip_tex_comment(raw_line)
                for m in _INPUT_CMD_RE.finditer(code):
                    inc = m.group(1).strip()
                    if not inc:
                        continue
                    cand = Path(inc)
                    if cand.suffix == "":
                        cand = Path(f"{inc}.tex")
                    if (repo_dir / cand).is_file():
                        norm_inc = cand.as_posix().lstrip("./")
                        if norm_inc not in ordered_files:
                            ordered_files.append(norm_inc)
        except OSError:
            pass

    if target_norm in ordered_files:
        weights: list[tuple[str, int]] = []
        total_weight = 0
        for rel in ordered_files:
            try:
                cnt = max(1, len((repo_dir / rel).read_text(encoding="utf-8", errors="replace").splitlines()))
            except OSError:
                cnt = 1
            weights.append((rel, cnt))
            total_weight += cnt

        offset = 0
        for rel, cnt in weights:
            if rel == target_norm:
                pos = offset + min(max(1, line_start), cnt)
                frac = pos / max(1, total_weight)
                return max(1, min(total_pages, int(frac * total_pages) + 1))
            offset += cnt

    # Single-file or unlisted .tex fallback
    frac = max(0.0, min(1.0, (max(1, line_start) - 1) / max(1, total_file_lines)))
    return max(1, min(total_pages, int(frac * total_pages) + 1))


def estimate_pdf_page(
    repo: PaperRepo,
    rel_file: str,
    line_start: int,
    file_lines: list[str],
    section_title: str | None = None,
    pdf_path: Path | None = None,
    total_pages: int | None = None,
) -> int | None:
    """Determine best PDF page for (file, line_start): SyncTeX -> .aux/.toc -> proportional."""
    repo_dir = Path(repo.path).expanduser().resolve()

    if total_pages is None and pdf_path is not None:
        total_pages = count_pdf_pages(pdf_path)
    if total_pages is None:
        _, existing_log = find_existing_artifacts(repo_dir, repo.main_tex)
        if existing_log is not None:
            try:
                total_pages = parse_pages_from_log(
                    existing_log.read_text(encoding="utf-8", errors="replace")
                )
            except OSError:
                pass

    # (a) SyncTeX heading-aware boxes first (prevents \par-flush ghost page hits on \section lines)
    if pdf_path is not None:
        boxes = tex_to_pdf_boxes(
            repo_path=repo_dir,
            rel_file=rel_file,
            line_start=line_start,
            line_end=line_start,
            pdf_path=pdf_path,
            main_tex=repo.main_tex,
        )
        if boxes:
            page = int(boxes[0]["page"])
            return max(1, min(total_pages, page)) if total_pages else max(1, page)

    # (a2) SyncTeX CLI / raw node fallback
    page = _lookup_page_via_synctex(repo_dir, rel_file, line_start, pdf_path)
    if page is not None:
        return max(1, min(total_pages, page)) if total_pages else max(1, page)

    # (b) .aux / .toc labels & section headings
    page = _lookup_page_via_aux_toc(
        repo_dir, file_lines, line_start, section_title, pdf_path
    )
    if page is not None:
        return max(1, min(total_pages, page)) if total_pages else max(1, page)

    # (c) Proportional fallback across main.tex section order
    return _estimate_page_proportional(
        repo_dir=repo_dir,
        main_tex=repo.main_tex,
        rel_file=rel_file,
        line_start=line_start,
        total_file_lines=len(file_lines),
        total_pages=total_pages,
    )


# --- Bidirectional SyncTeX Coordinate Engine (Forward + Inverse, zero TeX Live deps) ---


def _find_synctex_file(
    repo_dir: Path, main_tex: str = "main.tex", pdf_path: Path | None = None
) -> Path | None:
    """Locate .synctex.gz or .synctex next to the compiled PDF or in standard build dirs."""
    candidates: list[Path] = []
    if pdf_path is not None:
        candidates.append(pdf_path.with_suffix(".synctex.gz"))
        candidates.append(pdf_path.with_suffix(".synctex"))

    existing_pdf, _ = find_existing_artifacts(repo_dir, main_tex)
    if existing_pdf is not None:
        candidates.append(existing_pdf.with_suffix(".synctex.gz"))
        candidates.append(existing_pdf.with_suffix(".synctex"))

    stem = Path(main_tex).stem
    for d in (
        repo_dir,
        repo_dir / "output" / "pdf",
        repo_dir / "output",
        repo_dir / "build",
        repo_dir / "out",
        repo_dir / "dist",
    ):
        if d.is_dir():
            candidates.append(d / f"{stem}.synctex.gz")
            candidates.append(d / f"{stem}.synctex")

    for c in candidates:
        if c.is_file():
            return c
    return None


def _parse_synctex_geometry(synctex_file: Path) -> dict[str, Any] | None:
    """Parse a .synctex(.gz) file into cached page-indexed hboxes and inline line mappings."""
    try:
        st = synctex_file.stat()
    except OSError:
        return None

    cache_key = (str(synctex_file.resolve()), st.st_mtime_ns, st.st_size)
    cached = _SYNCTEX_CACHE.get(cache_key)
    if cached is not None:
        return cached

    unit = 1.0
    magnification = 1000.0
    x_offset = 0.0
    y_offset = 0.0
    inputs: dict[int, str] = {}

    # page -> list of hbox dicts: {x, y, width, height, tag, line, nodes: [(tag, line, x_bp)]}
    pages: dict[int, list[dict[str, Any]]] = {}
    # (tag, line) -> list of (page, box_idx)
    tag_line_index: dict[tuple[int, int], list[tuple[int, int]]] = {}

    current_page: int | None = None
    hbox_stack: list[int] = []  # stack of box indices in pages[current_page]
    scale_bp = 1.0 / 65536.0 * (72.0 / 72.27)

    try:
        opener = gzip.open if synctex_file.suffix == ".gz" else open
        with opener(synctex_file, "rt", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("Input:"):
                    parts = line.split(":", 2)
                    if len(parts) == 3 and parts[1].isdigit():
                        raw_p = parts[2].strip().replace("\\", "/")
                        inputs[int(parts[1])] = re.sub(r"/\./", "/", raw_p)
                    continue
                if line.startswith("Unit:"):
                    try:
                        unit = float(line.split(":", 1)[1].strip())
                        scale_bp = unit * (magnification / 1000.0) / 65536.0 * (72.0 / 72.27)
                    except ValueError:
                        pass
                    continue
                if line.startswith("Magnification:"):
                    try:
                        magnification = float(line.split(":", 1)[1].strip())
                        scale_bp = unit * (magnification / 1000.0) / 65536.0 * (72.0 / 72.27)
                    except ValueError:
                        pass
                    continue
                if line.startswith("X Offset:"):
                    try:
                        x_offset = float(line.split(":", 1)[1].strip())
                    except ValueError:
                        pass
                    continue
                if line.startswith("Y Offset:"):
                    try:
                        y_offset = float(line.split(":", 1)[1].strip())
                    except ValueError:
                        pass
                    continue

                if line.startswith("{"):
                    rest = line[1:].strip()
                    if rest.isdigit():
                        current_page = int(rest)
                        pages.setdefault(current_page, [])
                        hbox_stack.clear()
                    continue
                if line.startswith("}"):
                    current_page = None
                    hbox_stack.clear()
                    continue

                if current_page is None:
                    continue

                ch = line[0] if line else ""
                if ch == ")":
                    if hbox_stack:
                        hbox_stack.pop()
                    continue

                if ch in ("(", "h", "v"):
                    m = _SYNCTEX_BOX_RE.match(line)
                    if not m:
                        if ch == "(":
                            hbox_stack.append(-1)
                        continue
                    kind, tag_s, ln_s, h_s, v_s, w_s, hh_s, d_s = m.groups()
                    tag = int(tag_s)
                    ln = int(ln_s)
                    h_val = float(h_s)
                    v_val = float(v_s)
                    w_val = float(w_s)
                    hh_val = float(hh_s)
                    d_val = float(d_s)

                    x_bp = (h_val + x_offset) * scale_bp
                    y_bp = (v_val - hh_val + y_offset) * scale_bp
                    w_bp = w_val * scale_bp
                    h_bp = (hh_val + d_val) * scale_bp

                    # Only index plausible text-line / inline boxes (ignore zero-size or full-page wrappers)
                    is_line_box = w_bp >= 4.0 and 3.0 <= h_bp <= 60.0 and x_bp >= -5.0 and y_bp >= -5.0
                    if is_line_box:
                        page_boxes = pages[current_page]
                        box_idx = len(page_boxes)
                        page_boxes.append(
                            {
                                "page": current_page,
                                "x": x_bp,
                                "y": y_bp,
                                "width": w_bp,
                                "height": h_bp,
                                "tag": tag,
                                "line": ln,
                                "nodes": [(tag, ln, x_bp)],
                            }
                        )
                        tag_line_index.setdefault((tag, ln), []).append((current_page, box_idx))
                        if kind == "(":
                            hbox_stack.append(box_idx)
                    elif kind == "(":
                        hbox_stack.append(-1)
                    continue

                if ch in ("x", "k", "g", "$"):
                    m = _SYNCTEX_NODE_RE.match(line)
                    if not m:
                        continue
                    _kind, tag_s, ln_s, h_s, _v_s, _w_s = m.groups()
                    tag = int(tag_s)
                    ln = int(ln_s)
                    x_bp = (float(h_s) + x_offset) * scale_bp
                    # Associate inline word/kern/glue node with innermost valid enclosing hbox
                    enclosing_idx = -1
                    for idx in reversed(hbox_stack):
                        if idx >= 0:
                            enclosing_idx = idx
                            break
                    if enclosing_idx >= 0:
                        box = pages[current_page][enclosing_idx]
                        box["nodes"].append((tag, ln, x_bp))
                        tag_line_index.setdefault((tag, ln), []).append(
                            (current_page, enclosing_idx)
                        )
    except OSError:
        return None

    parsed = {
        "inputs": inputs,
        "pages": pages,
        "tag_line_index": tag_line_index,
    }
    # Keep cache bounded
    if len(_SYNCTEX_CACHE) >= 8:
        _SYNCTEX_CACHE.clear()
    _SYNCTEX_CACHE[cache_key] = parsed
    return parsed


def _resolve_repo_relative_tag_map(
    inputs: dict[int, str], repo_dir: Path
) -> dict[int, str]:
    """Map SyncTeX Input tags to repo-relative POSIX paths, excluding external TeX system files."""
    repo_root = repo_dir.resolve()
    repo_name = repo_root.name
    resolved_map: dict[int, str] = {}

    for tag, raw_path in inputs.items():
        # Filter out TeX distribution/style/class files outside the paper repo
        suffix = Path(raw_path).suffix.lower()
        if suffix in (".sty", ".cls", ".def", ".cfg", ".clo", ".fd", ".aux", ".out", ".bbl"):
            continue
        p = Path(raw_path)
        rel_candidate: Path | None = None
        if p.is_absolute():
            try:
                rel_candidate = p.resolve().relative_to(repo_root)
            except ValueError:
                # Fallback for PDFs compiled on another machine/container with same repo folder name
                parts = raw_path.split("/")
                if repo_name in parts:
                    idx = len(parts) - 1 - parts[::-1].index(repo_name)
                    tail = "/".join(parts[idx + 1 :]).lstrip("./")
                    if tail and (repo_root / tail).is_file():
                        rel_candidate = Path(tail)
        else:
            cleaned = raw_path.lstrip("./")
            if cleaned and (repo_root / cleaned).is_file():
                rel_candidate = Path(cleaned)

        if rel_candidate is not None and (repo_root / rel_candidate).is_file():
            resolved_map[tag] = rel_candidate.as_posix()
    return resolved_map


def _merge_column_boxes(raw_boxes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge vertically adjacent boxes within the same page & column without crossing column gutters."""
    if not raw_boxes:
        return []

    # Deduplicate identical boxes first
    unique: list[dict[str, Any]] = []
    seen: set[tuple[int, int, int, int, int]] = set()
    for b in raw_boxes:
        key = (
            int(b["page"]),
            int(round(b["x"])),
            int(round(b["y"])),
            int(round(b["width"])),
            int(round(b["height"])),
        )
        if key not in seen:
            seen.add(key)
            unique.append(
                {
                    "page": int(b["page"]),
                    "x": float(b["x"]),
                    "y": float(b["y"]),
                    "width": float(b["width"]),
                    "height": float(b["height"]),
                }
            )

    # Group by page, then merge boxes on the same horizontal band / column
    unique.sort(key=lambda b: (b["page"], round(b["x"] / 40.0), b["y"], b["x"]))
    merged: list[dict[str, Any]] = []

    for box in unique:
        did_merge = False
        b_right = box["x"] + box["width"]
        b_bottom = box["y"] + box["height"]

        for prev in merged:
            if prev["page"] != box["page"]:
                continue
            p_right = prev["x"] + prev["width"]
            p_bottom = prev["y"] + prev["height"]

            # Skip boxes completely contained inside an existing merged box (e.g. inline citation boxes)
            contained = (
                prev["x"] - 1.5 <= box["x"]
                and b_right <= p_right + 1.5
                and prev["y"] - 1.5 <= box["y"]
                and b_bottom <= p_bottom + 1.5
            )
            if contained:
                did_merge = True
                break

            # Horizontal overlap / column consistency check (prevents bridging across two-column gutter!)
            overlap_x = min(p_right, b_right) - max(prev["x"], box["x"])
            min_w = max(1.0, min(prev["width"], box["width"]))
            same_col_band = (
                overlap_x >= 0.35 * min_w
                and abs(prev["x"] - box["x"]) <= 45.0
                and max(p_right, b_right) - min(prev["x"], box["x"]) <= max(prev["width"], box["width"]) + 45.0
            )
            # Same rendered line (horizontal neighbors within same column, gap <= 18pt)
            same_line_band = (
                abs(prev["y"] - box["y"]) <= 4.0
                and abs(prev["height"] - box["height"]) <= 6.0
                and max(prev["x"], box["x"]) - min(p_right, b_right) <= 18.0
            )
            # Vertically adjacent lines in same column (gap <= 6pt)
            v_gap = max(prev["y"], box["y"]) - min(p_bottom, b_bottom)
            if (same_col_band and v_gap <= 6.5) or same_line_band:
                new_x = min(prev["x"], box["x"])
                new_y = min(prev["y"], box["y"])
                new_right = max(p_right, b_right)
                new_bottom = max(p_bottom, b_bottom)
                prev["x"] = new_x
                prev["y"] = new_y
                prev["width"] = new_right - new_x
                prev["height"] = new_bottom - new_y
                did_merge = True
                break

        if not did_merge:
            merged.append(box)

    merged.sort(key=lambda b: (b["page"], 0 if b["x"] < 280.0 else 1, b["y"], b["x"]))
    return [
        {
            "page": b["page"],
            "x": round(b["x"], 2),
            "y": round(b["y"], 2),
            "width": round(b["width"], 2),
            "height": round(b["height"], 2),
        }
        for b in merged
    ]


def _is_section_heading_line(repo_dir: Path, rel_file: str, line_no: int) -> bool:
    """Return True if 1-indexed line_no in rel_file starts a LaTeX section/subsection/paragraph heading."""
    if line_no < 1:
        return False
    target = (repo_dir / rel_file).resolve()
    try:
        target.relative_to(repo_dir.resolve())
    except ValueError:
        return False
    if not target.is_file():
        return False
    try:
        lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return False
    if line_no > len(lines):
        return False
    return bool(_HEADING_START_RE.match(lines[line_no - 1]))


def tex_to_pdf_boxes(
    repo_path: Path | str,
    rel_file: str,
    line_start: int,
    line_end: int | None = None,
    pdf_path: Path | None = None,
    main_tex: str = "main.tex",
) -> list[dict[str, Any]]:
    """Forward SyncTeX lookup returning PDF highlight rectangles {page, x, y, width, height} in bp."""
    repo_dir = Path(repo_path).expanduser().resolve()
    synctex_file = _find_synctex_file(repo_dir, main_tex=main_tex, pdf_path=pdf_path)
    if synctex_file is None:
        return []

    parsed = _parse_synctex_geometry(synctex_file)
    if parsed is None:
        return []

    inputs: dict[int, str] = parsed["inputs"]
    pages: dict[int, list[dict[str, Any]]] = parsed["pages"]
    tag_line_index: dict[tuple[int, int], list[tuple[int, int]]] = parsed["tag_line_index"]

    target_norm = Path(rel_file).as_posix().lstrip("./")
    target_name = Path(rel_file).name
    repo_tags = _resolve_repo_relative_tag_map(inputs, repo_dir)

    matching_tags = {t for t, rel in repo_tags.items() if rel == target_norm}
    if not matching_tags:
        matching_tags = {
            t
            for t, raw in inputs.items()
            if raw.endswith("/" + target_norm)
            or raw == target_norm
            or raw == f"./{target_norm}"
        }
    if not matching_tags:
        matching_tags = {t for t, rel in repo_tags.items() if Path(rel).name == target_name}
    if not matching_tags:
        return []

    l_start = max(1, int(line_start))
    l_end = max(l_start, int(line_end) if line_end is not None else l_start)

    def _collect_range(a: int, b: int) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        for tag in matching_tags:
            for ln in range(a, b + 1):
                for pg, bidx in tag_line_index.get((tag, ln), ()):
                    found.append(pages[pg][bidx])
        return found

    if _is_section_heading_line(repo_dir, rel_file, l_start):
        heading_raw = _collect_range(l_start, l_start)
        heading_merged = _merge_column_boxes(heading_raw)
        if len(heading_merged) > 1:
            # Drop earlier \par-flushed ghost boxes from previous section; keep the real heading box last in reading order
            heading_merged = [heading_merged[-1]]
        if l_end > l_start:
            rest_raw = _collect_range(l_start + 1, l_end)
            return _merge_column_boxes(heading_merged + rest_raw)
        if heading_merged:
            return heading_merged

    raw_boxes = _collect_range(l_start, l_end)
    if not raw_boxes:
        # ±2 line fallback if target line contains only comments/macros/vertical glue
        for delta in (1, 2):
            raw_boxes = _collect_range(max(1, l_start - delta), l_end + delta)
            if raw_boxes:
                break

    return _merge_column_boxes(raw_boxes)


def pdf_to_tex_location(
    repo_path: Path | str,
    page: int,
    x_pt: float,
    y_pt: float,
    pdf_path: Path | None = None,
    main_tex: str = "main.tex",
    context_radius: int = 6,
) -> dict[str, Any]:
    """Inverse SyncTeX lookup mapping a PDF click (page, x_pt, y_pt in bp, top-left origin) to .tex file & line."""
    empty = {
        "found": False,
        "file": None,
        "line": None,
        "snippet": None,
        "section_title": None,
        "context_lines": [],
        "box": None,
    }
    repo_dir = Path(repo_path).expanduser().resolve()
    synctex_file = _find_synctex_file(repo_dir, main_tex=main_tex, pdf_path=pdf_path)
    if synctex_file is None:
        return empty

    parsed = _parse_synctex_geometry(synctex_file)
    if parsed is None:
        return empty

    page_boxes = parsed["pages"].get(int(page))
    if not page_boxes:
        return empty

    repo_tags = _resolve_repo_relative_tag_map(parsed["inputs"], repo_dir)
    if not repo_tags:
        return empty

    best_box: dict[str, Any] | None = None
    best_score: tuple[int, float, float] | None = None

    for box in page_boxes:
        repo_nodes = [(t, ln, nx) for (t, ln, nx) in box["nodes"] if t in repo_tags]
        if not repo_nodes:
            continue

        bx = box["x"]
        by = box["y"]
        br = bx + box["width"]
        bb = by + box["height"]

        dx = 0.0 if bx <= x_pt <= br else (bx - x_pt if x_pt < bx else x_pt - br)
        dy = 0.0 if by <= y_pt <= bb else (by - y_pt if y_pt < by else y_pt - bb)
        dist = (dx * dx + dy * dy) ** 0.5
        if dist > 30.0:
            continue

        # Tier 0: direct hit (within 4pt padding); Tier 1: nearby within 30pt
        tier = 0 if (dx <= 4.0 and dy <= 4.0) else 1
        area = box["width"] * box["height"]
        score = (tier, dist, area)
        if best_score is None or score < best_score:
            best_score = score
            best_box = box

    if best_box is None:
        return empty

    # Pick the repo-local node inside best_box closest horizontally to x_pt
    repo_nodes = [(t, ln, nx) for (t, ln, nx) in best_box["nodes"] if t in repo_tags]
    chosen_tag, chosen_line, _ = min(repo_nodes, key=lambda item: abs(item[2] - x_pt))
    rel_file = repo_tags[chosen_tag]

    target_path = (repo_dir / rel_file).resolve()
    try:
        target_path.relative_to(repo_dir)
    except ValueError:
        return empty
    if not target_path.is_file():
        return empty

    all_lines = target_path.read_text(encoding="utf-8", errors="replace").splitlines()
    total = len(all_lines)
    if total == 0:
        return empty

    resolved_line = max(1, min(int(chosen_line), total))
    ctx_start = max(1, resolved_line - context_radius)
    ctx_end = min(total, resolved_line + context_radius)
    context_lines = [
        {
            "num": idx,
            "text": all_lines[idx - 1],
            "highlight": (idx == resolved_line),
        }
        for idx in range(ctx_start, ctx_end + 1)
    ]
    section_title = extract_section_title_for_line(all_lines, resolved_line)
    snippet = all_lines[resolved_line - 1].strip()

    return {
        "found": True,
        "file": rel_file,
        "line": resolved_line,
        "snippet": snippet,
        "section_title": section_title,
        "context_lines": context_lines,
        "box": {
            "page": int(best_box["page"]),
            "x": round(float(best_box["x"]), 2),
            "y": round(float(best_box["y"]), 2),
            "width": round(float(best_box["width"]), 2),
            "height": round(float(best_box["height"]), 2),
        },
    }


def pdf_box_to_tex_range(
    repo_path: Path | str,
    page: int,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    pdf_path: Path | None = None,
    main_tex: str = "main.tex",
    radius: int = 6,
) -> dict[str, Any]:
    """Inverse SyncTeX lookup mapping a user-drawn PDF rectangle to a multi-line .tex range."""
    bx1, bx2 = min(float(x1), float(x2)), max(float(x1), float(x2))
    by1, by2 = min(float(y1), float(y2)), max(float(y1), float(y2))
    drawn_box = {
        "page": int(page),
        "x": round(bx1, 2),
        "y": round(by1, 2),
        "width": round(max(1.0, bx2 - bx1), 2),
        "height": round(max(1.0, by2 - by1), 2),
    }
    empty = {
        "found": False,
        "file": None,
        "line_start": None,
        "line_end": None,
        "snippet": None,
        "section_title": None,
        "context_lines": [],
        "box": drawn_box,
    }

    repo_dir = Path(repo_path).expanduser().resolve()
    synctex_file = _find_synctex_file(repo_dir, main_tex=main_tex, pdf_path=pdf_path)
    if synctex_file is None:
        return empty

    parsed = _parse_synctex_geometry(synctex_file)
    if parsed is None:
        return empty

    page_boxes = parsed["pages"].get(int(page))
    if not page_boxes:
        return empty

    repo_tags = _resolve_repo_relative_tag_map(parsed["inputs"], repo_dir)
    if not repo_tags:
        return empty

    # 1. Collect all repo-relative SyncTeX nodes whose boxes intersect [bx1, bx2] x [by1, by2]
    hits_by_file: dict[str, list[int]] = {}
    for box in page_boxes:
        bx = float(box["x"])
        by = float(box["y"])
        br = bx + float(box["width"])
        bb = by + float(box["height"])
        if br < bx1 or bx > bx2 or bb < by1 or by > by2:
            continue

        repo_nodes = [(t, ln, nx) for (t, ln, nx) in box["nodes"] if t in repo_tags]
        if not repo_nodes:
            continue

        # Prefer nodes horizontally within the drawn box (with small margin)
        in_x_nodes = [
            (t, ln, nx) for (t, ln, nx) in repo_nodes if (bx1 - 18.0) <= nx <= (bx2 + 18.0)
        ]
        chosen_nodes = in_x_nodes if in_x_nodes else repo_nodes
        for tag, ln, _nx in chosen_nodes:
            rel = repo_tags[tag]
            hits_by_file.setdefault(rel, []).append(int(ln))

    resolved_file: str | None = None
    raw_start: int | None = None
    raw_end: int | None = None

    if hits_by_file:
        # Dominant .tex file (most intersecting node hits)
        resolved_file = max(
            hits_by_file.keys(), key=lambda f: (len(hits_by_file[f]), -len(f))
        )
        lines_hit = hits_by_file[resolved_file]
        raw_start = min(lines_hit)
        raw_end = max(lines_hit)
    else:
        # 2. Fallback for Figures / Tables / whitespace / margins: nearest repo-local node to box center
        cx = (bx1 + bx2) / 2.0
        cy = (by1 + by2) / 2.0
        best_within_120: tuple[float, float, dict[str, Any]] | None = None
        best_any: tuple[float, float, dict[str, Any]] | None = None

        for box in page_boxes:
            repo_nodes = [(t, ln, nx) for (t, ln, nx) in box["nodes"] if t in repo_tags]
            if not repo_nodes:
                continue
            bx = float(box["x"])
            by = float(box["y"])
            br = bx + float(box["width"])
            bb = by + float(box["height"])
            dx = 0.0 if bx <= cx <= br else (bx - cx if cx < bx else cx - br)
            dy = 0.0 if by <= cy <= bb else (by - cy if cy < by else cy - bb)
            dist = (dx * dx + dy * dy) ** 0.5
            area = float(box["width"]) * float(box["height"])
            cand = (dist, area, box)
            if dist <= 120.0 and (best_within_120 is None or cand < best_within_120):
                best_within_120 = cand
            if best_any is None or cand < best_any:
                best_any = cand

        chosen_entry = best_within_120 or best_any
        if chosen_entry is None:
            return empty
        nearest_box = chosen_entry[2]
        repo_nodes = [(t, ln, nx) for (t, ln, nx) in nearest_box["nodes"] if t in repo_tags]
        chosen_tag, chosen_line, _ = min(repo_nodes, key=lambda item: abs(item[2] - cx))
        resolved_file = repo_tags[chosen_tag]
        raw_start = int(chosen_line)
        raw_end = int(chosen_line)

    assert resolved_file is not None and raw_start is not None and raw_end is not None
    target_path = (repo_dir / resolved_file).resolve()
    try:
        target_path.relative_to(repo_dir)
    except ValueError:
        return empty
    if not target_path.is_file():
        return empty

    all_lines = target_path.read_text(encoding="utf-8", errors="replace").splitlines()
    total = len(all_lines)
    if total == 0:
        return empty

    l_start = max(1, min(raw_start, total))
    l_end = max(l_start, min(raw_end, total))
    ctx_start = max(1, l_start - max(0, int(radius)))
    ctx_end = min(total, l_end + max(0, int(radius)))
    context_lines = [
        {
            "num": idx,
            "text": all_lines[idx - 1],
            "highlight": (l_start <= idx <= l_end),
        }
        for idx in range(ctx_start, ctx_end + 1)
    ]
    section_title = extract_section_title_for_line(all_lines, l_start)
    snippet_lines = [all_lines[i - 1].strip() for i in range(l_start, l_end + 1) if all_lines[i - 1].strip()]
    snippet = "\n".join(snippet_lines)
    if len(snippet) > 600:
        snippet = snippet[:597].rstrip() + "..."

    return {
        "found": True,
        "file": resolved_file,
        "line_start": l_start,
        "line_end": l_end,
        "snippet": snippet,
        "section_title": section_title,
        "context_lines": context_lines,
        "box": drawn_box,
    }
