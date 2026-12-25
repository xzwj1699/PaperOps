"""Deterministic 0-token LaTeX quality and style auditor."""

from __future__ import annotations

from collections import defaultdict
from pathlib import Path
import re

from ..models import IssueSeverity, IssueSource, PaperRepo, StyleRule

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
    ".mypy_cache",
    ".ruff_cache",
}

_VERBATIM_BEGIN_RE = re.compile(
    r"\\begin\{(verbatim\*?|lstlisting|minted|comment|Verbatim|filecontents\*?)\}"
)
_VERBATIM_END_RE = re.compile(
    r"\\end\{(verbatim\*?|lstlisting|minted|comment|Verbatim|filecontents\*?)\}"
)

_SECTION_RE = re.compile(
    r"\\(?:part|chapter|section|subsection|subsubsection|paragraph)\*?\{([^}]*)\}"
)

_LABEL_RE = re.compile(r"\\label\{([^}]+)\}")
_TRACKED_LABEL_PREFIX_RE = re.compile(r"^(?:fig|tab|table|eq|eqn):", re.IGNORECASE)

_REF_CMD_RE = re.compile(
    r"\\(?:[Cc]ref|ref|eqref|autoref|pageref|nameref|vref|subref|"
    r"[Ff]igref|[Tt]abref|[Ss]ecref|[Ee]qref|[Ee]qnref|[Aa]lgref)\*?\{([^}]+)\}"
)
_REFRANGE_CMD_RE = re.compile(
    r"\\(?:[Cc]refrange|vrefrange)\{([^}]+)\}\{([^}]+)\}"
)

_REPEATED_WORD_RE = re.compile(
    r"\b(the|and|of|in|to|a|an|is|for|with|that|as|on|by|from|or|are|be|we|it)\s+\1\b",
    re.IGNORECASE,
)

# Em-dash: exactly three hyphens (not 4+ used for ascii rules) or Unicode em-dash.
_EM_DASH_RE = re.compile(r"(?<!-)(?:---)(?!-)|—")

_OVERFULL_RE = re.compile(
    r"Overfull \\hbox \(([0-9]+(?:\.[0-9]+)?)pt too wide\).*?(?:lines?\s+(\d+)(?:--(\d+))?)"
)
_LOG_OPEN_TEX_RE = re.compile(r"\(([^\s\(\)]+\.tex)\b")

# Prose masking patterns (strip non-prose tokens while keeping word boundaries).
_INLINE_MATH_RE = re.compile(r"(?<!\\)\$[^$]+\$|\\\(.*?\\\)")
_NON_PROSE_CMD_RE = re.compile(
    r"\\(?:label|ref|cref|Cref|eqref|autoref|pageref|nameref|cite[a-zA-Z]*|"
    r"url|includegraphics|input|include|bibliography|bibliographystyle|"
    r"usepackage|documentclass|newcommand|renewcommand|definecolor|color|"
    r"begin|end)\*?(?:\[[^\]]*\])?\{[^}]*\}"
)
_CMD_NAME_RE = re.compile(r"\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?")
_WORD_RE = re.compile(r"[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*")
_PAREN_SPAN_RE = re.compile(r"\(([^()]+)\)")
_ENUM_PAREN_RE = re.compile(r"^\s*(?:[a-zA-Z]|[ivxIVX]+|\d+)\s*$")

_REGEX_META_RE = re.compile(r"[\\\[\]\(\)\|\^\$\*\+\?\{\}]")
_VALID_SEVERITIES: set[str] = {"critical", "major", "minor", "style"}

# Default paper-wide term consistency pairs:
# (label_a, pattern_a, label_b, pattern_b, flags, exclude_compound_pattern)
TERM_CONSISTENCY_PAIRS: list[tuple[str, str, str, str, int, str | None]] = [
    (
        "workers",
        r"\bworkers?\b",
        "threads",
        r"\bthreads?\b",
        re.IGNORECASE,
        r"\bworker\s+threads?\b",
    ),
    ("RAM", r"\bRAM\b", "DRAM", r"\bDRAM\b", 0, None),
    (
        "out-of-core",
        r"\bout-of-core\b",
        "disk-based",
        r"\bdisk-based\b",
        re.IGNORECASE,
        None,
    ),
    (
        "in-memory",
        r"\bin-memory\b",
        "memory-resident",
        r"\bmemory-resident\b",
        re.IGNORECASE,
        None,
    ),
    (
        "end-to-end",
        r"\bend-to-end\b",
        "end to end",
        r"\bend\s+to\s+end\b",
        re.IGNORECASE,
        None,
    ),
    (
        "state-of-the-art",
        r"\bstate-of-the-art\b",
        "state of the art",
        r"\bstate\s+of\s+the\s+art\b",
        re.IGNORECASE,
        None,
    ),
    (
        "trade-off",
        r"\btrade-offs?\b",
        "tradeoff",
        r"\btradeoffs?\b",
        re.IGNORECASE,
        None,
    ),
    (
        "fine-grained",
        r"\bfine-grained\b",
        "fine grained",
        r"\bfine\s+grained\b",
        re.IGNORECASE,
        None,
    ),
    (
        "real-world",
        r"\breal-world\b",
        "real world",
        r"\breal\s+world\b",
        re.IGNORECASE,
        None,
    ),
]


def strip_latex_comment(line: str) -> str:
    """Remove unescaped LaTeX `%` comments from a single line."""
    i = 0
    n = len(line)
    while i < n:
        if line[i] == "%":
            # Count consecutive preceding backslashes.
            bs = 0
            j = i - 1
            while j >= 0 and line[j] == "\\":
                bs += 1
                j -= 1
            if bs % 2 == 0:
                return line[:i]
        i += 1
    return line


def _normalize_severity(sev: str, default: IssueSeverity = "style") -> IssueSeverity:
    if sev in _VALID_SEVERITIES:
        return sev  # type: ignore[return-value]
    return default


def _make_issue(
    *,
    file: str,
    line_start: int,
    line_end: int,
    source: IssueSource,
    severity: IssueSeverity,
    rule_id: str,
    title: str,
    rationale: str,
    snippet: str,
) -> dict:
    return {
        "file": file,
        "line_start": max(1, line_start),
        "line_end": max(max(1, line_start), line_end),
        "source": source,
        "severity": severity,
        "rule_id": rule_id,
        "title": title,
        "rationale": rationale,
        "snippet": snippet.strip()[:280],
    }


def _rel_path(path: Path, repo_root: Path) -> str:
    try:
        return path.resolve().relative_to(repo_root.resolve()).as_posix()
    except ValueError:
        return path.name


def _find_tex_files(repo_root: Path) -> list[Path]:
    tex_files: list[Path] = []
    if not repo_root.exists():
        return tex_files
    for path in sorted(repo_root.rglob("*.tex")):
        try:
            rel_parts = path.relative_to(repo_root).parts
        except ValueError:
            continue
        if any(part in _SKIP_DIRS or part.startswith(".") for part in rel_parts[:-1]):
            continue
        if path.is_file():
            tex_files.append(path)
    return tex_files


def _find_log_files(repo_root: Path) -> list[Path]:
    candidates: list[Path] = []
    seen: set[Path] = set()
    search_dirs = [repo_root, repo_root / "build", repo_root / "output"]
    for d in search_dirs:
        if not d.exists() or not d.is_dir():
            continue
        iterator = d.glob("*.log") if d == repo_root else d.rglob("*.log")
        for p in sorted(iterator):
            resolved = p.resolve()
            if resolved not in seen and p.is_file():
                seen.add(resolved)
                candidates.append(p)
    return candidates


def _resolve_log_tex_file(
    raw_tex: str | None, repo: PaperRepo, repo_root: Path
) -> str:
    if not raw_tex:
        return repo.main_tex
    cleaned = raw_tex.strip().lstrip("./")
    p = Path(cleaned)
    if p.is_absolute():
        return _rel_path(p, repo_root)
    if (repo_root / cleaned).exists():
        return cleaned
    return cleaned


def _parse_log_overfull(repo: PaperRepo, repo_root: Path) -> list[dict]:
    issues: list[dict] = []
    seen: set[tuple[str, int, int, str]] = set()

    for log_path in _find_log_files(repo_root):
        try:
            raw_text = log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue

        # Track TeX open-file parenthesis stack as we scan lines.
        file_stack: list[str | None] = []
        active_tex: str | None = None
        lines = raw_text.splitlines()

        for idx, line in enumerate(lines):
            # Update file stack token-by-token on this line.
            pos = 0
            while pos < len(line):
                ch = line[pos]
                if ch == "(":
                    m_tex = _LOG_OPEN_TEX_RE.match(line, pos)
                    if m_tex:
                        tex_name = m_tex.group(1)
                        file_stack.append(tex_name)
                        active_tex = tex_name
                        pos = m_tex.end()
                        continue
                    file_stack.append(None)
                elif ch == ")":
                    if file_stack:
                        file_stack.pop()
                    # Recompute nearest active .tex file on stack.
                    active_tex = next(
                        (item for item in reversed(file_stack) if item is not None),
                        None,
                    )
                pos += 1

            # Combine with next line in case TeX wrapped the Overfull line at 79 cols.
            candidate_text = line
            if "Overfull \\hbox" in line and "line" not in line and idx + 1 < len(lines):
                candidate_text = line + " " + lines[idx + 1].strip()

            m = _OVERFULL_RE.search(candidate_text)
            if not m:
                continue

            overflow_pt = float(m.group(1))
            line_start = int(m.group(2))
            line_end = int(m.group(3)) if m.group(3) else line_start
            target_file = _resolve_log_tex_file(active_tex, repo, repo_root)

            dedup_key = (target_file, line_start, line_end, f"{overflow_pt:.2f}")
            if dedup_key in seen:
                continue
            seen.add(dedup_key)

            severity: IssueSeverity = "major" if overflow_pt >= 10.0 else "minor"
            issues.append(
                _make_issue(
                    file=target_file,
                    line_start=line_start,
                    line_end=line_end,
                    source="audit",
                    severity=severity,
                    rule_id="latex_overfull_hbox",
                    title=f"排版溢出：Overfull \\hbox（超出 {overflow_pt:.2f}pt）",
                    rationale=(
                        f"LaTeX 编译日志（{_rel_path(log_path, repo_root)}）在第 "
                        f"{line_start}--{line_end} 行报告 Overfull \\hbox，超出页边距 "
                        f"{overflow_pt:.2f}pt。建议微调用词、调整断词或收窄表格/分栏宽度。"
                    ),
                    snippet=candidate_text.strip(),
                )
            )

    return issues


def _mask_non_prose(text: str) -> str:
    """Replace math and non-prose LaTeX commands with spaces for prose checks."""
    cleaned = _NON_PROSE_CMD_RE.sub(" ", text)
    cleaned = _INLINE_MATH_RE.sub(" ", cleaned)
    return cleaned


def _to_plain_prose(text: str) -> str:
    """Convert LaTeX text to approximate plain prose for word & paren counts."""
    cleaned = _mask_non_prose(text)
    cleaned = _CMD_NAME_RE.sub(" ", cleaned)
    cleaned = cleaned.replace("{", " ").replace("}", " ").replace("~", " ")
    return cleaned


def _compile_rule_pattern(rule: StyleRule) -> re.Pattern[str] | None:
    pat = (rule.pattern or "").strip()
    if not pat:
        return None
    try:
        if _REGEX_META_RE.search(pat):
            return re.compile(pat, re.IGNORECASE)
        prefix = r"\b" if pat[0].isalnum() else ""
        suffix = r"\b" if pat[-1].isalnum() else ""
        return re.compile(f"{prefix}{re.escape(pat)}{suffix}", re.IGNORECASE)
    except re.error:
        return re.compile(re.escape(pat), re.IGNORECASE)


def _rule_bans_em_dash(rules: list[StyleRule]) -> bool:
    for r in rules:
        if not r.enabled:
            continue
        blob = f"{r.id} {r.pattern} {r.description}".lower()
        if "---" in r.pattern or "—" in r.pattern or "em-dash" in blob or "em dash" in blob:
            return True
    return False


def _rule_source(rule: StyleRule) -> IssueSource:
    if rule.scope == "advisor":
        return "advisor"
    if rule.category in ("banned_term", "punctuation", "structure"):
        return "de_ai"
    return "audit"


def _format_rule_title(rule: StyleRule, matched_text: str) -> str:
    if rule.scope == "advisor":
        return f"导师风格规则 (`{rule.id}`)：命中 \"{matched_text}\""
    if rule.category == "banned_term":
        return f"疑似 AI 高频/禁用词：\"{matched_text}\""
    if rule.category == "claim":
        return f"疑似存在过强断言词：\"{matched_text}\""
    if rule.category == "punctuation":
        return f"标点风格提醒 (`{rule.id}`)：命中 \"{matched_text}\""
    if rule.category == "structure":
        return f"行文结构提醒 (`{rule.id}`)：命中 \"{matched_text}\""
    return f"写作风格规则 (`{rule.id}`)：命中 \"{matched_text}\""


def _format_rule_rationale(rule: StyleRule) -> str:
    scope_label = {
        "builtin": "内置",
        "personal": "个人品味",
        "advisor": "导师偏好",
    }.get(rule.scope, rule.scope)
    if rule.description:
        return f"触发{scope_label}规则 `{rule.id}`：{rule.description}"
    return (
        f"触发{scope_label}规则 `{rule.id}`（匹配模式 `{rule.pattern}`），"
        f"建议替换为更自然克制的学术表达。"
    )


def run_latex_audit(repo: PaperRepo, rules: list[StyleRule]) -> list[dict]:
    """Run all deterministic 0-token LaTeX checks across a paper repository."""
    repo_root = Path(repo.path)
    issues: list[dict] = []

    # 1. Log parsing for Overfull \hbox.
    issues.extend(_parse_log_overfull(repo, repo_root))

    tex_files = _find_tex_files(repo_root)
    if not tex_files:
        return issues

    enabled_rules: list[tuple[StyleRule, re.Pattern[str]]] = []
    for r in rules:
        if not r.enabled:
            continue
        compiled = _compile_rule_pattern(r)
        if compiled is not None:
            enabled_rules.append((r, compiled))

    em_dash_banned = _rule_bans_em_dash(rules)

    # Cross-file trackers.
    defined_labels: list[tuple[str, int, str, str]] = []
    referenced_labels: set[str] = set()

    # Term consistency trackers: pair_idx -> {0: list[(file, line, snippet)], 1: list[...]}
    term_hits: dict[int, dict[int, list[tuple[str, int, str]]]] = {
        idx: {0: [], 1: []} for idx in range(len(TERM_CONSISTENCY_PAIRS))
    }
    compiled_term_pairs = [
        (
            label_a,
            re.compile(pat_a, flags),
            label_b,
            re.compile(pat_b, flags),
            re.compile(excl, flags) if excl else None,
        )
        for label_a, pat_a, label_b, pat_b, flags, excl in TERM_CONSISTENCY_PAIRS
    ]

    for tex_path in tex_files:
        rel_file = _rel_path(tex_path, repo_root)
        try:
            raw_lines = tex_path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue

        in_verbatim = False
        in_display_math = False
        em_dash_lines: list[tuple[int, str]] = []
        em_dash_total = 0
        rule_flagged_em_dash_lines: set[int] = set()

        # Section buckets for parenthetical density:
        # list of [section_name, start_line, end_line, prose_chunks]
        sections: list[list] = [[f"(top of {rel_file})", 1, 1, []]]

        for line_no, raw_line in enumerate(raw_lines, start=1):
            code = strip_latex_comment(raw_line)

            # Handle verbatim / comment environments.
            if not in_verbatim and _VERBATIM_BEGIN_RE.search(code):
                if not _VERBATIM_END_RE.search(code):
                    in_verbatim = True
                continue
            if in_verbatim:
                if _VERBATIM_END_RE.search(code):
                    in_verbatim = False
                continue

            if not code.strip():
                continue

            # Track labels and references even inside math/figure environments.
            for m_lab in _LABEL_RE.finditer(code):
                lbl = m_lab.group(1).strip()
                if _TRACKED_LABEL_PREFIX_RE.match(lbl):
                    defined_labels.append((rel_file, line_no, lbl, raw_line))

            for m_ref in _REF_CMD_RE.finditer(code):
                for key in m_ref.group(1).split(","):
                    k = key.strip()
                    if k:
                        referenced_labels.add(k)

            for m_rng in _REFRANGE_CMD_RE.finditer(code):
                k1, k2 = m_rng.group(1).strip(), m_rng.group(2).strip()
                if k1:
                    referenced_labels.add(k1)
                if k2:
                    referenced_labels.add(k2)

            # Skip display math blocks for prose checks.
            if re.search(r"\\begin\{(equation|align|gather|multline)\*?\}|\\\[", code):
                in_display_math = True
            if in_display_math:
                if re.search(r"\\end\{(equation|align|gather|multline)\*?\}|\\\]", code):
                    in_display_math = False
                continue

            # Track sections for parenthetical density.
            m_sec = _SECTION_RE.search(code)
            if m_sec:
                sec_title = m_sec.group(1).strip() or f"section@{line_no}"
                sections.append([sec_title, line_no, line_no, []])
            else:
                sections[-1][2] = line_no

            prose_masked = _mask_non_prose(code)
            plain_prose = _to_plain_prose(code)
            sections[-1][3].append(plain_prose)

            # 2. Repeated words check.
            for m_rep in _REPEATED_WORD_RE.finditer(plain_prose):
                dup_word = m_rep.group(1)
                issues.append(
                    _make_issue(
                        file=rel_file,
                        line_start=line_no,
                        line_end=line_no,
                        source="audit",
                        severity="minor",
                        rule_id="latex_repeated_word",
                        title=f"重复词：\"{dup_word} {dup_word}\"",
                        rationale=(
                            f"正文中出现连续重复词 \"{m_rep.group(0)}\"，疑似笔误或粘贴残留，"
                            f"建议删除多余的一个词。"
                        ),
                        snippet=raw_line,
                    )
                )

            # 3. Em-dash tracking.
            em_matches = _EM_DASH_RE.findall(prose_masked)
            if em_matches:
                em_dash_total += len(em_matches)
                em_dash_lines.append((line_no, raw_line))

            # 4. Enabled StyleRule matching.
            for rule, compiled_re in enabled_rules:
                m_rule = compiled_re.search(prose_masked)
                if not m_rule:
                    continue
                matched_text = m_rule.group(0)
                if _EM_DASH_RE.fullmatch(matched_text) or "---" in rule.pattern or "—" in rule.pattern:
                    rule_flagged_em_dash_lines.add(line_no)
                issues.append(
                    _make_issue(
                        file=rel_file,
                        line_start=line_no,
                        line_end=line_no,
                        source=_rule_source(rule),
                        severity=_normalize_severity(rule.severity, default="style"),
                        rule_id=rule.id,
                        title=_format_rule_title(rule, matched_text),
                        rationale=_format_rule_rationale(rule),
                        snippet=raw_line,
                    )
                )

            # 5. Term consistency accumulation.
            for pair_idx, (_, re_a, _, re_b, re_excl) in enumerate(compiled_term_pairs):
                scan_text = re_excl.sub(" ", plain_prose) if re_excl else plain_prose
                if re_a.search(scan_text):
                    term_hits[pair_idx][0].append((rel_file, line_no, raw_line))
                if re_b.search(scan_text):
                    term_hits[pair_idx][1].append((rel_file, line_no, raw_line))

        # 6. Parenthetical density per section (> 3.0 per 100 words).
        for sec_title, sec_start, sec_end, chunks in sections:
            full_prose = " ".join(chunks)
            words = _WORD_RE.findall(full_prose)
            word_count = len(words)
            if word_count < 20:
                continue
            paren_count = 0
            for m_p in _PAREN_SPAN_RE.finditer(full_prose):
                inner = m_p.group(1)
                if not _ENUM_PAREN_RE.match(inner):
                    paren_count += 1
            density = (paren_count / word_count) * 100.0
            if density > 3.0:
                issues.append(
                    _make_issue(
                        file=rel_file,
                        line_start=sec_start,
                        line_end=sec_end,
                        source="de_ai",
                        severity="style",
                        rule_id="latex_parenthetical_density",
                        title=(
                            f"括号表达密度过高：\"{sec_title}\"（{density:.1f} 次 / 百词）"
                        ),
                        rationale=(
                            f"章节 \"{sec_title}\" 在 {word_count} 个词中出现了 {paren_count} 处括号"
                            f"补充说明（{density:.2f} 次 / 百词，超过阈值 3.0）。高频括号堆叠数据"
                            f"是典型的 LLM 写作痕迹，建议将核心数值融入主句或移入表格。"
                        ),
                        snippet=f"Section '{sec_title}': {paren_count} parens / {word_count} words",
                    )
                )

        # 7. Em-dash per-file check.
        em_count = em_dash_total
        if em_count >= 3:
            first_line, first_snippet = em_dash_lines[0]
            last_line = em_dash_lines[-1][0]
            issues.append(
                _make_issue(
                    file=rel_file,
                    line_start=first_line,
                    line_end=last_line,
                    source="de_ai",
                    severity="style",
                    rule_id="latex_em_dash_excessive",
                    title=f"包含过多破折号 (--- / —)：`{rel_file}` 共 {em_count} 处",
                    rationale=(
                        f"文件 `{rel_file}` 中共出现 {em_count} 处破折号（`---` 或 `—`）。"
                        f"频繁使用破折号属于明显的 AI 写作痕迹，建议改用逗号、冒号或拆分为简洁短句。"
                    ),
                    snippet=first_snippet,
                )
            )
        elif em_dash_banned and em_count > 0:
            for lno, snip in em_dash_lines:
                if lno not in rule_flagged_em_dash_lines:
                    issues.append(
                        _make_issue(
                            file=rel_file,
                            line_start=lno,
                            line_end=lno,
                            source="de_ai",
                            severity="style",
                            rule_id="latex_em_dash_banned",
                            title="包含破折号 (--- / —) 表达",
                            rationale="当前启用的写作规则禁止在正文中使用破折号（`---` 或 `—`），请改用逗号、冒号或拆句。",
                            snippet=snip,
                        )
                    )

    # 8. Unreferenced labels across the paper.
    for rel_file, line_no, lbl, raw_line in defined_labels:
        if lbl not in referenced_labels:
            issues.append(
                _make_issue(
                    file=rel_file,
                    line_start=line_no,
                    line_end=line_no,
                    source="audit",
                    severity="minor",
                    rule_id="latex_unreferenced_label",
                    title=f"未被引用的标签：`{lbl}`",
                    rationale=(
                        f"标签 `\\label{{{lbl}}}` 定义于 `{rel_file}:{line_no}`，但全文未通过 "
                        f"`\\ref`/`\\cref`/`\\eqref` 引用。请补充正文引用或清理冗余标签。"
                    ),
                    snippet=raw_line,
                )
            )

    # 9. Paper-wide term consistency checks.
    for pair_idx, (label_a, _, label_b, _, _) in enumerate(compiled_term_pairs):
        hits_a = term_hits[pair_idx][0]
        hits_b = term_hits[pair_idx][1]
        if hits_a and hits_b:
            # Point to the first occurrence of the minority term.
            if len(hits_a) <= len(hits_b):
                minority_label, majority_label = label_a, label_b
                first_file, first_line, first_snip = hits_a[0]
            else:
                minority_label, majority_label = label_b, label_a
                first_file, first_line, first_snip = hits_b[0]

            issues.append(
                _make_issue(
                    file=first_file,
                    line_start=first_line,
                    line_end=first_line,
                    source="audit",
                    severity="minor",
                    rule_id="latex_term_consistency",
                    title=f"术语不统一：\"{label_a}\" 与 \"{label_b}\" 混用",
                    rationale=(
                        f"论文正文中同时混用了 \"{label_a}\"（{len(hits_a)} 行）与 "
                        f"\"{label_b}\"（{len(hits_b)} 行）。建议全文统一术语"
                        f"（例如将较少使用的 \"{minority_label}\" 统一替换为 \"{majority_label}\"）。"
                    ),
                    snippet=first_snip,
                )
            )

    return issues
