"""Writing-taste distillation engine from local transcripts and PR rejections."""

from __future__ import annotations

from collections import Counter
import hashlib
import json
from pathlib import Path
import re

from .models import IssueSeverity, RuleCategory, RuleScope, StyleRule

_ABS_PATH_RE = re.compile(
    r"(?:/Users/[^\s\"'`,;)]+|/home/[^\s\"'`,;)]+|[A-Za-z]:\\Users\\[^\s\"'`,;)]+)"
)
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_URL_RE = re.compile(r"https?://[^\s\"'`,;)]+")
_UUID_RE = re.compile(
    r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b",
    re.IGNORECASE,
)

# Boilerplate/metadata snippets that can appear in IDE/agent transcripts.
_TRANSCRIPT_NOISE_RE = re.compile(
    r"(?:The\s+user\s+(?:commented|selected|highlighted|attached|replied)"
    r"(?:\s+on\s+(?:line\s+\d+|file\s+\S+|\S+))?[:.]?|"
    r"<[^>]{1,80}>|```[\s\S]*?```)",
    re.IGNORECASE,
)

# Advisor/reviewer context cues in user turns.
_ADVISOR_CONTEXT_RE = re.compile(
    r"(?:\badvisor\b|\bmentor\b|\bprof(?:essor)?\b|\breviewer\b|\bpc\b|"
    r"导师|老板|老师|审稿人|批注|修改意见|co-?author)",
    re.IGNORECASE,
)

# Banned word / phrase extraction patterns (EN + ZH).
# Group 1 = explicitly quoted term; Group 2 = unquoted single/two-word term.
_BAN_PHRASE_PATTERNS = [
    re.compile(
        r"(?:don'?t|do\s+not|never|avoid|stop)\s+(?:use|using|write|writing|say|saying)\s+"
        r"(?:the\s+(?:word|phrase|term)\s+)?"
        r"(?:[\"'“”`‘’]([^\"'“”`‘’]{2,40})[\"'“”`‘’]|([A-Za-z][A-Za-z0-9_-]{2,28}))",
        re.IGNORECASE,
    ),
    re.compile(
        r"(?:不要用|别用|少用|禁用|避免使用|去掉|不要出现|删掉)\s*"
        r"(?:[\"'“”`‘’]([^\"'“”`‘’]{1,40})[\"'“”`‘’]|([A-Za-z][A-Za-z0-9_-]{2,28}))",
        re.IGNORECASE,
    ),
    re.compile(
        r"\bban\s+(?:the\s+(?:word|phrase|term)\s+)?"
        r"(?:[\"'“”`‘’]([^\"'“”`‘’]{2,40})[\"'“”`‘’]|([A-Za-z][A-Za-z0-9_-]{2,28}))",
        re.IGNORECASE,
    ),
]

# Common English stopwords, generic academic/systems nouns, and placeholder tokens
# that must never be auto-turned into banned-term rules.
_BAN_STOPWORDS = {
    # Pronouns / determiners / prepositions / conjunctions / auxiliaries
    "it", "its", "this", "that", "these", "those", "them", "they", "their",
    "we", "our", "you", "your", "he", "she", "his", "her", "here", "there",
    "the", "and", "but", "for", "nor", "yet", "so", "or", "if", "as", "at",
    "by", "in", "of", "on", "to", "up", "an", "be", "do", "is", "are", "was",
    "were", "been", "being", "have", "has", "had", "can", "could", "may",
    "might", "must", "shall", "should", "will", "would", "not", "no", "yes",
    "with", "without", "from", "into", "onto", "over", "under", "about",
    "above", "below", "between", "through", "during", "before", "after",
    "while", "when", "where", "which", "who", "whom", "whose", "what", "why",
    "how", "than", "then", "else", "because", "since", "unless", "until",
    "although", "though", "whereas", "whether", "rather", "also", "even", "still",
    "just", "only", "very", "really", "too", "many", "much", "more", "most",
    "less", "least", "some", "any", "all", "each", "every", "both", "few",
    "several", "other", "another", "such", "same", "own", "new", "old",
    "good", "bad", "high", "low", "big", "small", "large", "long", "short",
    "first", "second", "third", "last", "next", "make", "made", "take",
    "use", "used", "using", "get", "set", "put", "run", "runs", "running",
    "see", "show", "give", "keep", "need", "want", "try", "add", "remove",
    "like", "well", "back", "way", "part", "case", "point", "fact", "thing",
    "anything", "something", "nothing", "everything",
    # Punctuation / grammar meta-words handled by dedicated canonical rules
    "em", "dash", "em-dash", "hyphen", "colon", "semicolon", "comma",
    "parentheses", "parenthetical", "parens", "brackets", "quotes",
    "passive", "active", "voice", "tense", "plural", "singular",
    "word", "words", "phrase", "phrases", "term", "terms", "sentence",
    "sentences", "paragraph", "paragraphs", "tone", "style",
    # Generic academic / systems nouns & verbs prone to false positives
    "paper", "section", "sections", "subsection", "abstract", "intro",
    "introduction", "conclusion", "appendix", "related", "background",
    "table", "tables", "figure", "figures", "fig", "tab", "plot", "plots",
    "chart", "graph", "caption", "column", "columns", "row", "rows", "list",
    "item", "items", "bullet", "bullets", "number", "numbers", "metric",
    "metrics", "result", "results", "data", "dataset", "datasets", "system",
    "systems", "engine", "engines", "model", "models", "method", "methods",
    "approach", "design", "architecture", "algorithm", "implementation",
    "evaluation", "experiment", "experiments", "benchmark", "benchmarks",
    "workload", "workloads", "baseline", "baselines", "prototype",
    "latency", "throughput", "memory", "cache", "disk", "storage", "index",
    "query", "queries", "search", "node", "nodes", "thread", "threads",
    "worker", "workers", "cpu", "gpu", "ram", "dram", "ssd", "nvme", "io",
    "log", "logs", "file", "files", "path", "code", "script", "build",
    "line", "lines", "text", "page", "pages", "time", "size", "rate",
    "cost", "load", "batch", "layer", "state", "space", "level", "order",
    "step", "steps", "stage", "phase", "pass", "mode", "type", "value",
    "values", "key", "keys", "block", "blocks", "chunk", "chunks", "buffer",
    "region", "regions", "queue", "pool", "lock", "task", "tasks", "job", "jobs", "work",
    "controlled", "control", "land", "lands", "landing", "comment",
    "comments", "commented", "review", "reviewer", "draft", "edit", "edits",
    "diff", "patch", "change", "changes", "issue", "issues", "rule", "rules",
    "pr", "prs", "git", "latex", "tex", "bib", "pdf", "markdown", "json",
    "yaml", "user", "agent", "assistant", "prompt", "note", "notes",
    # Placeholders
    "xx", "xxx", "xxxx", "yy", "yyy", "zz", "zzz", "foo", "bar", "baz",
    "todo", "tbd", "etc", "eg", "ie",
}

_PLACEHOLDER_TOKEN_RE = re.compile(r"\b(?:x{2,}|y{2,}|z{2,}|foo|bar|baz)\b", re.IGNORECASE)
_META_NOISE_PHRASE_RE = re.compile(
    r"(?:\bthe\s+user\b|\buser\s+commented\b|\bem[- ]?dash\b|\bparenthes|\bpassive\s+voice\b|"
    r"^\s*(?:not|no|the|a|an|to|in|of|this|that|our|we|is|are|was|were)\s+)",
    re.IGNORECASE,
)

_PASSIVE_VOICE_PATTERN = (
    r"\b(?:is|are|was|were|be|been|being)\s+"
    r"(?:\w+ed|built|shown|written|given|taken|made|done|seen|found|"
    r"held|kept|sent|bound|driven|chosen|known|drawn|grown|split|run)\b"
)

# Reusable canonical preference detectors:
# (rule_id_suffix, default_scope, category, pattern, description, severity, trigger_re)
_CANONICAL_DETECTORS: list[
    tuple[str, RuleScope, RuleCategory, str, str, IssueSeverity, re.Pattern[str]]
] = [
    (
        "no-em-dash",
        "personal",
        "punctuation",
        r"(?<!-)---(?!-)|—",
        "避免在正文中使用破折号（`---` / `—`），建议改用逗号、冒号或拆句。",
        "style",
        re.compile(r"(?:em[- ]?dash|破折号|---|—)", re.IGNORECASE),
    ),
    (
        "no-parenthetical-overload",
        "personal",
        "punctuation",
        r"\([^()]{4,}\)",
        "避免在正文中使用过多括号补充说明或括号堆叠数据。",
        "style",
        re.compile(
            r"(?:parenthet|parenthes|少用括号|别加括号|不要加括号|去掉括号|括号太多)",
            re.IGNORECASE,
        ),
    ),
    (
        "avoid-passive-voice",
        "personal",
        "structure",
        _PASSIVE_VOICE_PATTERN,
        "优先使用直接、简洁的主动语态，减少冗长被动语态。",
        "style",
        re.compile(
            r"(?:passive\s+voice|active\s+voice|被动态|被动语态|主动语态)",
            re.IGNORECASE,
        ),
    ),
    (
        "minimal-diff-only",
        "personal",
        "structure",
        "",
        "坚持最小化 Diff 修改原则，保留原作者句式结构与行文语气。",
        "minor",
        re.compile(
            r"(?:minimal[- ]?diff|keep\s+my\s+phrasing|don'?t\s+rewrite|"
            r"最小改动|不要重写|别重写|不要大改|保留原句|改动太大)",
            re.IGNORECASE,
        ),
    ),
    (
        "no-triadic-enumeration",
        "personal",
        "structure",
        r"\bfirst,\b.*\bsecond,\b.*\bthird,\b",
        "避免机械的 \"first, second, third\" 三段式 LLM 列举模板。",
        "style",
        re.compile(
            r"(?:first,\s*second,\s*third|triadic|三段式|机械列举|AI\s*味|AI\s*slop)",
            re.IGNORECASE,
        ),
    ),
    (
        "no-overclaiming",
        "advisor",
        "claim",
        r"\b(?:always|never|prove[sd]?|guarantee[sd]?|optimal|revolutionary|unprecedented)\b",
        "所有定量结论必须有实验数据或推导支撑，避免绝对化或过强断言。",
        "major",
        re.compile(
            r"(?:overclaim|over-?claim|unsupported\s+claim|too\s+strong|"
            r"夸大|没有数据支撑|缺少证据|太绝对|保守一点|claim)",
            re.IGNORECASE,
        ),
    ),
    (
        "figure-caption-self-contained",
        "advisor",
        "figure",
        "",
        "确保每张图表都在正文中被明确引用，且图注/表注包含自包含的核心结论。",
        "minor",
        re.compile(
            r"(?:self-?contained\s+caption|figure\s+caption|unreferenced\s+figure|"
            r"图注|表注|自包含|图没引用|caption)",
            re.IGNORECASE,
        ),
    ),
    (
        "crisp-motivation-before-design",
        "advisor",
        "structure",
        "",
        "在展开系统设计细节前，先清晰交代具体动机与现有方案的核心瓶颈。",
        "major",
        re.compile(
            r"(?:motivation|problem\s+statement|why\s+hard|key\s+insight|"
            r"动机|为什么难|核心洞察|故事线|storyline)",
            re.IGNORECASE,
        ),
    ),
    (
        "terminology-consistency",
        "advisor",
        "structure",
        "",
        "全文保持系统术语与数学符号定义严格一致。",
        "minor",
        re.compile(
            r"(?:terminology|consistent\s+term|notation\s+consist|"
            r"术语统一|术语一致|符号一致|统一称呼)",
            re.IGNORECASE,
        ),
    ),
]


def _sanitize_text(text: str) -> str:
    """Redact local paths, emails, URLs, and UUIDs so rules stay 100% portable."""
    cleaned = _ABS_PATH_RE.sub("<path>", text)
    cleaned = _EMAIL_RE.sub("<email>", cleaned)
    cleaned = _URL_RE.sub("<url>", cleaned)
    cleaned = _UUID_RE.sub("<id>", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    if not slug:
        slug = hashlib.sha1(text.encode("utf-8")).hexdigest()[:8]
    return slug[:36]


def _word_boundary_pattern(term: str) -> str:
    t = term.strip()
    if not t:
        return ""
    prefix = r"\b" if t[0].isalnum() else ""
    suffix = r"\b" if t[-1].isalnum() else ""
    return f"{prefix}{re.escape(t)}{suffix}"


def _is_valid_banned_term(term: str) -> bool:
    """Filter out stopwords, generic nouns, placeholders, and transcript metadata."""
    cleaned = re.sub(r"\s+", " ", term).strip(".,;:!?()[]{} ")
    if not cleaned or len(cleaned) < 3 or len(cleaned) > 36:
        return False
    if "/" in cleaned or "\\" in cleaned or "@" in cleaned or "<" in cleaned or ">" in cleaned:
        return False
    low = cleaned.lower()
    if low in _BAN_STOPWORDS:
        return False
    if _PLACEHOLDER_TOKEN_RE.search(low):
        return False
    if _META_NOISE_PHRASE_RE.search(low):
        return False

    words = re.findall(r"[A-Za-z0-9_-]+", low)
    if not words or len(words) > 4:
        return False
    # Reject multi-word phrases where all words are stopwords or any looks like code/flag.
    if all(w in _BAN_STOPWORDS for w in words):
        return False
    if any(w.startswith("-") or w.isdigit() for w in words):
        return False
    # Reject single words that are all-caps acronyms (likely system/hardware names).
    if len(words) == 1 and cleaned.isupper() and len(cleaned) <= 6:
        return False
    return True


def _extract_banned_terms(text: str) -> list[tuple[str, bool]]:
    """Extract candidate banned terms as (term, is_explicitly_quoted) pairs."""
    cleaned_text = _TRANSCRIPT_NOISE_RE.sub(" ", text)
    results: list[tuple[str, bool]] = []
    for pat in _BAN_PHRASE_PATTERNS:
        for m in pat.finditer(cleaned_text):
            quoted_val = m.group(1)
            unquoted_val = m.group(2)
            is_quoted = bool(quoted_val)
            raw = (quoted_val or unquoted_val or "").strip(".,;:!?()[]{} ")
            if not _is_valid_banned_term(raw):
                continue
            results.append((raw, is_quoted))
    return results


def _resolve_transcript_path(brain_dir: Path, conv_id: str) -> Path | None:
    candidates = [
        brain_dir / conv_id / ".system_generated" / "logs" / "transcript.jsonl",
        brain_dir / conv_id / "transcript.jsonl",
        brain_dir / f"{conv_id}.jsonl",
    ]
    for p in candidates:
        if p.exists() and p.is_file():
            return p
    return None


def _read_user_messages(transcript_path: Path) -> list[str]:
    """Read user-authored text turns from an Antigravity or generic JSONL transcript."""
    messages: list[str] = []
    full_path = transcript_path.with_name("transcript_full.jsonl")
    full_lines: list[str] | None = None

    try:
        lines = transcript_path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return messages

    for idx, line in enumerate(lines):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue

        source = str(obj.get("source", "")).upper()
        msg_type = str(obj.get("type", "")).upper()
        role = str(obj.get("role", "")).lower()

        is_user = (
            source in ("USER", "USER_EXPLICIT")
            or msg_type == "USER_INPUT"
            or role == "user"
        )
        if not is_user:
            continue

        # Recover full text if compact transcript truncated content.
        truncated = obj.get("truncated_fields") or []
        if "content" in truncated and full_path.exists():
            if full_lines is None:
                try:
                    full_lines = full_path.read_text(
                        encoding="utf-8", errors="replace"
                    ).splitlines()
                except OSError:
                    full_lines = []
            if idx < len(full_lines):
                try:
                    full_obj = json.loads(full_lines[idx])
                    if isinstance(full_obj, dict) and full_obj.get("content"):
                        obj = full_obj
                except json.JSONDecodeError:
                    pass

        content = obj.get("content") or obj.get("text") or ""
        if isinstance(content, str) and content.strip():
            messages.append(content)

    return messages


def _extract_skill_banned_terms(skills_dir: Path) -> list[str]:
    """Mine explicit AI-cliché / banned-word lists from local writing SKILL.md files."""
    if not skills_dir.exists() or not skills_dir.is_dir():
        return []
    found: list[str] = []
    for md in sorted(skills_dir.rglob("SKILL.md")):
        if "paper" not in md.parent.name.lower() and "writing" not in md.parent.name.lower():
            continue
        try:
            text = md.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            # Only mine lines explicitly referencing cliché / AI-slop / banned prose terms,
            # not arbitrary CLI or LaTeX instructions that happen to contain "avoid".
            if re.search(
                r"(?:banned\s+(?:word|term|phrase)|clich[eé]|ai[- ]?slop|forbidden\s+(?:word|term|phrase))",
                line,
                re.IGNORECASE,
            ):
                for quoted in re.findall(r"`([A-Za-z][A-Za-z\s-]{2,28})`", line):
                    candidate = quoted.strip()
                    if _is_valid_banned_term(candidate):
                        found.append(candidate)
    return found


def distill_from_transcripts(
    brain_dir: Path,
    conv_ids: list[str],
    skills_dir: Path | None = None,
) -> tuple[list[StyleRule], list[StyleRule]]:
    """Distill recurring personal writing preferences and advisor rules from transcripts.

    Returns:
        (personal_rules, advisor_rules) — sanitized and ready to store under
        ~/.paperops/profiles/{personal,advisor}.yaml.
    """
    personal_counts: Counter[str] = Counter()
    advisor_counts: Counter[str] = Counter()
    canonical_meta: dict[str, tuple[RuleCategory, str, str, IssueSeverity]] = {}

    personal_banned: Counter[str] = Counter()
    advisor_banned: Counter[str] = Counter()
    personal_quoted: set[str] = set()
    advisor_quoted: set[str] = set()
    banned_display: dict[str, str] = {}

    for conv_id in conv_ids:
        t_path = _resolve_transcript_path(Path(brain_dir), conv_id)
        if t_path is None:
            continue
        for msg in _read_user_messages(t_path):
            clean_msg = _TRANSCRIPT_NOISE_RE.sub(" ", msg)
            is_advisor_turn = bool(_ADVISOR_CONTEXT_RE.search(clean_msg))

            # Canonical writing-taste rules.
            for (
                suffix,
                default_scope,
                category,
                pattern,
                description,
                severity,
                trigger_re,
            ) in _CANONICAL_DETECTORS:
                if trigger_re.search(clean_msg):
                    canonical_meta[suffix] = (category, pattern, description, severity)
                    if is_advisor_turn or default_scope == "advisor":
                        advisor_counts[suffix] += 1
                    else:
                        personal_counts[suffix] += 1

            # Explicit banned words / phrases.
            for term, is_quoted in _extract_banned_terms(clean_msg):
                key = term.lower()
                banned_display.setdefault(key, term)
                if is_advisor_turn:
                    advisor_banned[key] += 1
                    if is_quoted:
                        advisor_quoted.add(key)
                else:
                    personal_banned[key] += 1
                    if is_quoted:
                        personal_quoted.add(key)

    # Optional enrichment from local writing skills (explicit cliché lists only).
    if skills_dir is not None:
        for term in _extract_skill_banned_terms(Path(skills_dir)):
            key = term.lower()
            banned_display.setdefault(key, term)
            personal_banned[key] += 1
            personal_quoted.add(key)

    personal_rules: list[StyleRule] = []
    advisor_rules: list[StyleRule] = []
    seen_personal_ids: set[str] = set()
    seen_advisor_ids: set[str] = set()

    for suffix, count in personal_counts.most_common():
        category, pattern, description, severity = canonical_meta[suffix]
        rid = f"personal-{suffix}"
        if rid in seen_personal_ids:
            continue
        seen_personal_ids.add(rid)
        personal_rules.append(
            StyleRule(
                id=rid,
                scope="personal",
                category=category,
                pattern=pattern,
                description=description,
                severity=severity,
                enabled=True,
                source_note=f"从本地写作对话记录提炼（提及 {count} 次）。",
            )
        )

    for key, count in personal_banned.most_common(25):
        # Require >= 2 mentions for unquoted captures; allow 1 mention only when explicitly quoted.
        if count < 2 and key not in personal_quoted:
            continue
        display = _sanitize_text(banned_display[key])
        if not display or not _is_valid_banned_term(display):
            continue
        rid = f"personal-ban-{_slugify(display)}"
        if rid in seen_personal_ids:
            continue
        seen_personal_ids.add(rid)
        personal_rules.append(
            StyleRule(
                id=rid,
                scope="personal",
                category="banned_term",
                pattern=_word_boundary_pattern(display),
                description=f"避免在正文中使用 \"{display}\"。",
                severity="style",
                enabled=True,
                source_note=f"从本地写作对话记录提炼（提及 {count} 次）。",
            )
        )

    for suffix, count in advisor_counts.most_common():
        category, pattern, description, severity = canonical_meta[suffix]
        rid = f"advisor-{suffix}"
        if rid in seen_advisor_ids:
            continue
        seen_advisor_ids.add(rid)
        advisor_rules.append(
            StyleRule(
                id=rid,
                scope="advisor",
                category=category,
                pattern=pattern,
                description=description,
                severity=severity,
                enabled=True,
                source_note=f"从本地导师审稿反馈提炼（提及 {count} 次）。",
            )
        )

    for key, count in advisor_banned.most_common(25):
        if count < 2 and key not in advisor_quoted:
            continue
        display = _sanitize_text(banned_display[key])
        if not display or not _is_valid_banned_term(display):
            continue
        rid = f"advisor-ban-{_slugify(display)}"
        if rid in seen_advisor_ids:
            continue
        seen_advisor_ids.add(rid)
        advisor_rules.append(
            StyleRule(
                id=rid,
                scope="advisor",
                category="banned_term",
                pattern=_word_boundary_pattern(display),
                description=f"导师偏好：避免在正文中使用 \"{display}\"。",
                severity="minor",
                enabled=True,
                source_note=f"从本地导师审稿反馈提炼（提及 {count} 次）。",
            )
        )

    return (personal_rules, advisor_rules)


def distill_from_rejection(
    reason: str,
    snippet: str = "",
    scope: RuleScope = "personal",
) -> StyleRule:
    """Parse a user's PR rejection comment into a structured StyleRule."""
    clean_reason = _sanitize_text(reason or "")
    clean_snippet = _sanitize_text(snippet or "")
    valid_scope: RuleScope = scope if scope in ("builtin", "personal", "advisor") else "personal"

    # 1. Em-dash rejection.
    if re.search(r"(?:em[- ]?dash|破折号|---|—)", clean_reason, re.IGNORECASE):
        return StyleRule(
            id=f"{valid_scope}-no-em-dash",
            scope=valid_scope,
            category="punctuation",
            pattern=r"(?<!-)---(?!-)|—",
            description="避免在正文中使用破折号（`---` / `—`）。",
            severity="style",
            enabled=True,
            source_note="从 PR 拒绝理由沉淀。",
        )

    # 2. Parenthetical rejection.
    if re.search(
        r"(?:parenthet|parenthes|少用括号|别加括号|不要加括号|去掉括号|括号)",
        clean_reason,
        re.IGNORECASE,
    ):
        return StyleRule(
            id=f"{valid_scope}-no-parenthetical",
            scope=valid_scope,
            category="punctuation",
            pattern=r"\([^()]{4,}\)",
            description="避免在正文中使用不必要的括号补充说明。",
            severity="style",
            enabled=True,
            source_note="从 PR 拒绝理由沉淀。",
        )

    # 3. Passive voice rejection.
    if re.search(
        r"(?:passive\s+voice|被动态|被动语态|不要被动|主动语态|active\s+voice)",
        clean_reason,
        re.IGNORECASE,
    ):
        return StyleRule(
            id=f"{valid_scope}-avoid-passive-voice",
            scope=valid_scope,
            category="structure",
            pattern=_PASSIVE_VOICE_PATTERN,
            description="优先使用直接主动语态，减少被动语态表达。",
            severity="style",
            enabled=True,
            source_note="从 PR 拒绝理由沉淀。",
        )

    # 4. Specific banned word or phrase.
    banned_terms = _extract_banned_terms(clean_reason)
    if banned_terms:
        term = banned_terms[0][0]
        return StyleRule(
            id=f"{valid_scope}-ban-{_slugify(term)}",
            scope=valid_scope,
            category="banned_term",
            pattern=_word_boundary_pattern(term),
            description=f"避免在正文中使用 \"{term}\"。",
            severity="style",
            enabled=True,
            source_note="从 PR 拒绝理由沉淀。",
        )

    # 5. Overclaiming / unsupported claim rejection.
    if re.search(
        r"(?:overclaim|over-?claim|too\s+strong|unsupported|夸大|太绝对|没有数据支撑)",
        clean_reason,
        re.IGNORECASE,
    ):
        return StyleRule(
            id=f"{valid_scope}-no-overclaiming",
            scope=valid_scope,
            category="claim",
            pattern=r"\b(?:always|never|prove[sd]?|guarantee[sd]?|optimal|revolutionary|unprecedented)\b",
            description="避免缺乏直接证据支撑的绝对化或过强断言。",
            severity="major",
            enabled=True,
            source_note="从 PR 拒绝理由沉淀。",
        )

    # 6. Minimal-diff / preserve author phrasing rejection.
    if re.search(
        r"(?:don'?t\s+rewrite|too\s+invasive|minimal[- ]?diff|不要重写|别重写|改动太大|保留原句)",
        clean_reason,
        re.IGNORECASE,
    ):
        return StyleRule(
            id=f"{valid_scope}-minimal-diff",
            scope=valid_scope,
            category="structure",
            pattern="",
            description="保留原作者表达，仅提出最小化 Diff 修改建议。",
            severity="minor",
            enabled=True,
            source_note="从 PR 拒绝理由沉淀。",
        )

    # 7. Quoted term fallback from reason or snippet.
    quoted_match = re.search(r"[\"'“”`‘’]([^\"'“”`‘’]{2,40})[\"'“”`‘’]", clean_reason)
    if quoted_match:
        term = quoted_match.group(1).strip()
        if _is_valid_banned_term(term):
            return StyleRule(
                id=f"{valid_scope}-ban-{_slugify(term)}",
                scope=valid_scope,
                category="banned_term",
                pattern=_word_boundary_pattern(term),
                description=clean_reason or f"避免在正文中使用 \"{term}\"。",
                severity="style",
                enabled=True,
                source_note="从 PR 拒绝理由沉淀。",
            )

    # 8. Generic custom rule fallback.
    digest = hashlib.sha1(f"{clean_reason}|{clean_snippet}".encode("utf-8")).hexdigest()[:8]
    return StyleRule(
        id=f"{valid_scope}-custom-{digest}",
        scope=valid_scope,
        category="custom",
        pattern="",
        description=clean_reason or "从 PR 拒绝反馈沉淀的自定义写作规则。",
        severity="minor",
        enabled=True,
        source_note="从 PR 拒绝理由沉淀。",
    )
