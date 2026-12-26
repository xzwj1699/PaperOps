"""Structured TeX .log parser: errors, overfull hboxes, warnings, and page counts."""

from __future__ import annotations

from pathlib import Path
import re

from ..models import CompileDiagnostic


_OVERFULL_RE = re.compile(r"Overfull \\hbox .*")
_WARNING_RE = re.compile(r"(?:LaTeX|Package [^\s]+|Class [^\s]+) Warning:")
_LOG_PAGES_RE = re.compile(
    r"Output written on\s+.+?\((\d+)\s+pages?", re.IGNORECASE | re.DOTALL
)
_LOG_ERROR_LINE_RE = re.compile(r"^l\.(\d+)\b(.*)$")
_FILE_LINE_ERROR_RE = re.compile(
    r"^(\.?/?[^\s:]+\.(?:tex|sty|cls|bib|ltx)):(\d+):\s*(.+)$"
)
_OVERFULL_LINES_RE = re.compile(r"at lines?\s*(\d+)(?:--(\d+))?", re.IGNORECASE)
_UNDEF_REF_RE = re.compile(
    r"Reference\s+[`'\"]([^`'\"]+)[`'\"]\s+.*?undefined(?:\s+on input line\s+(\d+))?",
    re.IGNORECASE,
)
_UNDEF_CITE_RE = re.compile(
    r"Citation\s+[`'\"]([^`'\"]+)[`'\"]\s+.*?undefined(?:\s+on input line\s+(\d+))?",
    re.IGNORECASE,
)
_INPUT_LINE_RE = re.compile(r"on input line\s+(\d+)", re.IGNORECASE)
_REPO_DIAG_EXTS = (".tex", ".bib", ".sty", ".cls", ".ltx")
_NOISY_SUMMARY_WARNINGS = (
    "there were undefined references",
    "there were multiply-defined labels",
    "label(s) may have changed",
)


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
    matches = list(_LOG_PAGES_RE.finditer(log_text))
    if matches:
        return int(matches[-1].group(1))
    unwrapped = re.sub(r"\r?\n", "", log_text)
    matches = list(_LOG_PAGES_RE.finditer(unwrapped))
    if matches:
        return int(matches[-1].group(1))
    return None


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
            if not Path(token).is_absolute() and not rel.startswith(".."):
                return rel
        except ValueError:
            return None
        return None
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
                stack.append(_resolve_log_file_token(token, repo_root))
                i = (end_q + 1) if end_q != -1 else n
                continue
            k = j
            while k < n and line[k] not in " \t\r\n()[]":
                k += 1
            token = line[j:k]
            stack.append(_resolve_log_file_token(token, repo_root))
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
            resolved_f = _resolve_log_file_token(
                fle.group(1), repo_root
            ) or _top_repo_file(stack, fallback_file)
            line_num = int(fle.group(2))
            msg = fle.group(3).strip()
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

        _update_log_file_stack(raw, stack, repo_root)
        i += 1

    if len(diagnostics) > 200:
        errors = [d for d in diagnostics if d.severity == "error"]
        warnings = [d for d in diagnostics if d.severity != "error"]
        keep_w = max(0, 200 - len(errors))
        diagnostics = errors + warnings[:keep_w]
    return diagnostics
