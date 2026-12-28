"""LaTeX-aware English academic prose & typo auditor (zero false positives on macros/math/citations)."""

from __future__ import annotations

from pathlib import Path
import re
from typing import Any

from ..models import PaperRepo
from ..store import list_repo_source_files

# High-confidence academic CS/ML typos -> canonical spelling
ACADEMIC_TYPOS: dict[str, str] = {
    "acuracy": "accuracy",
    "accuarcy": "accuracy",
    "acheive": "achieve",
    "acheived": "achieved",
    "acheives": "achieves",
    "adn": "and",
    "agian": "again",
    "algoritm": "algorithm",
    "algoritms": "algorithms",
    "algorithim": "algorithm",
    "analize": "analyze",
    "apporach": "approach",
    "approxiamte": "approximate",
    "architecure": "architecture",
    "architechture": "architecture",
    "availabe": "available",
    "availble": "available",
    "basline": "baseline",
    "baslines": "baselines",
    "becuase": "because",
    "bechmark": "benchmark",
    "benchamrk": "benchmark",
    "benchamrks": "benchmarks",
    "betwen": "between",
    "calulate": "calculate",
    "charateristic": "characteristic",
    "comparsion": "comparison",
    "comparision": "comparison",
    "comuptation": "computation",
    "consistant": "consistent",
    "convergance": "convergence",
    "correspondance": "correspondence",
    "defintion": "definition",
    "defintions": "definitions",
    "detemine": "determine",
    "diffrent": "different",
    "disscussion": "discussion",
    "distribtion": "distribution",
    "efficent": "efficient",
    "effecient": "efficient",
    "efficency": "efficiency",
    "enviroment": "environment",
    "equivilent": "equivalent",
    "evalution": "evaluation",
    "evluation": "evaluation",
    "exisiting": "existing",
    "exmaple": "example",
    "experiement": "experiment",
    "experiements": "experiments",
    "expreiment": "experiment",
    "expreiments": "experiments",
    "futher": "further",
    "guarntee": "guarantee",
    "guarntees": "guarantees",
    "heurisitc": "heuristic",
    "hwoever": "however",
    "hyperparamter": "hyperparameter",
    "hyperparamters": "hyperparameters",
    "implemenation": "implementation",
    "imlementation": "implementation",
    "imporve": "improve",
    "imporved": "improved",
    "imporvement": "improvement",
    "imporves": "improves",
    "independant": "independent",
    "inital": "initial",
    "initalize": "initialize",
    "inlcude": "include",
    "inlcudes": "includes",
    "latnecy": "latency",
    "maintian": "maintain",
    "measurment": "measurement",
    "mthod": "method",
    "neccessary": "necessary",
    "necesary": "necessary",
    "noticable": "noticeable",
    "numebr": "number",
    "occured": "occurred",
    "occurence": "occurrence",
    "occurences": "occurrences",
    "optimzation": "optimization",
    "optimizaton": "optimization",
    "ovrehead": "overhead",
    "paralell": "parallel",
    "parrallel": "parallel",
    "paramter": "parameter",
    "paramters": "parameters",
    "performace": "performance",
    "perfomance": "performance",
    "preformance": "performance",
    "posible": "possible",
    "preceeding": "preceding",
    "priviledge": "privilege",
    "proccess": "process",
    "proposeed": "proposed",
    "quantative": "quantitative",
    "recieve": "receive",
    "recieved": "received",
    "recieves": "receives",
    "recomand": "recommend",
    "reccommend": "recommend",
    "redunant": "redundant",
    "refrence": "reference",
    "refrences": "references",
    "relavant": "relevant",
    "represenation": "representation",
    "resouce": "resource",
    "resouces": "resources",
    "resutls": "results",
    "resluts": "results",
    "retreive": "retrieve",
    "retreival": "retrieval",
    "scalablity": "scalability",
    "seciton": "section",
    "seperate": "separate",
    "seperated": "separated",
    "shwo": "show",
    "signficant": "significant",
    "siginificant": "significant",
    "similiar": "similar",
    "simualtion": "simulation",
    "specfic": "specific",
    "stategies": "strategies",
    "succesful": "successful",
    "sufficent": "sufficient",
    "supress": "suppress",
    "sytem": "system",
    "sytems": "systems",
    "tabel": "table",
    "technqiue": "technique",
    "technqiues": "techniques",
    "teh": "the",
    "tehn": "then",
    "threshhold": "threshold",
    "througput": "throughput",
    "throghput": "throughput",
    "togehter": "together",
    "traditonal": "traditional",
    "trasnfer": "transfer",
    "unfortunatly": "unfortunately",
    "utilze": "utilize",
    "varible": "variable",
    "whcih": "which",
    "wiht": "with",
    "worklaod": "workload",
    "worklaods": "workloads",
}

# Phonetic overrides for a/an checks
_AN_EXCEPTIONS_CONSONANT_LETTER = frozenset(
    {
        "hour", "hours", "hourly", "honest", "honestly", "honor", "honour", "heir",
        "llm", "llms", "sql", "http", "https", "ml", "nlp", "mdp", "mdps", "fpga",
        "fpgas", "ssd", "ssds", "nvme", "hbm", "sram", "rpc", "rpcs", "rl", "sla",
        "slo", "lru", "lfu", "f1", "l1", "l2", "l3", "s3", "n-gram", "x-ray",
        "rdma", "rnn", "rnns", "mllm", "mllms", "smt", "fft", "sgd", "svm", "mlp",
        "html", "xml", "sdk", "nfs", "ntp", "lru-k", "mr", "mrr",
    }
)
_A_EXCEPTIONS_VOWEL_LETTER = frozenset(
    {
        "user", "users", "usage", "useful", "useless", "unit", "units", "union",
        "unique", "uniquely", "uniform", "uniformly", "unified", "unify", "unifying",
        "universal", "universe", "university", "utility", "utilities", "ubiquitous",
        "unidirectional", "univariate", "unary", "one", "once", "one-shot", "one-pass",
        "one-way", "one-time", "european", "eurosys", "euler", "euclidean", "url",
        "urls", "uri", "uris", "uuid", "uuids", "u-net", "unet",
    }
)
_SKIP_ARTICLE_NEXT_ACRONYMS = frozenset(
    {
        # Ambiguous acronyms people pronounce either letter-by-letter or as words
        "api", "os", "io", "ai", "ui", "ux", "rag", "vlm", "gpu", "cpu", "tpu",
        "npu", "dram", "gan", "vae", "bert", "gpt", "clip", "json", "yaml", "csv",
        "pdf", "faq", "fifo", "lifo", "ann", "anns", "knn", "hnsw", "ivf", "pq",
        "opq", "lsh", "ood", "iid", "ewc", "moe", "kv", "lora", "qlora", "vllm",
        "sglang", "cuda", "triton", "onnx", "ir", "ast", "jit", "aot", "gc",
        "osdi", "sosp", "nsdi", "icml", "iclr", "acl", "emnlp", "cvpr", "iccv",
        "eccv", "aaai", "ijcai", "sigmod", "vldb", "pvldb", "fast", "atc", "asplos",
        "isca", "micro", "hpca", "sc", "kdd", "www", "chi", "ccs", "sp",
    }
)

_SKIP_ENVS = frozenset(
    {
        "equation", "equation*", "align", "align*", "gather", "gather*", "multline",
        "multline*", "eqnarray", "eqnarray*", "verbatim", "lstlisting", "minted",
        "tikzpicture", "algorithm", "algorithmic", "algorithm2e", "filecontents",
        "comment",
    }
)
_BEGIN_ENV_RE = re.compile(r"\\begin\{([A-Za-z0-9_*]+)\}")
_END_ENV_RE = re.compile(r"\\end\{([A-Za-z0-9_*]+)\}")

# Strip commands whose arguments are code/keys/paths rather than English prose
_NON_PROSE_CMD_RE = re.compile(
    r"\\(?:cite[a-zA-Z]*|ref|cref|Cref|eqref|autoref|pageref|label|url|href|path|"
    r"includegraphics|input|include|bibliography|bibliographystyle|usepackage|"
    r"documentclass|texttt|verb\*?|newcommand|renewcommand|providecommand|def|"
    r"DeclareMathOperator|definecolor|color|textcolor|vspace|hspace|setlength|"
    r"pagestyle|thispagestyle|setcounter|addtocounter|hypersetup|tikzset)\*?"
    r"(?:\[[^\]]*\])?(?:\{[^{}]*\})*"
)
_INLINE_MATH_RE = re.compile(r"(?<!\\)\$[^$\n]+\$|\\\([^)]*\\\)|\\\[[^\]]*\\\]")
_INLINE_VERB_RE = re.compile(r"\\verb\*?(.)(.*?)\1")
_FORMAT_MACRO_UNWRAP_RE = re.compile(
    r"\\(?:emph|textbf|textit|textrm|textsf|textsc|underline)\{([^{}]*)\}"
)

_WORD_RE = re.compile(r"\b([A-Za-z][A-Za-z'-]{1,32})\b")
_REPEATED_WORD_RE = re.compile(r"\b([A-Za-z]{1,20})\s+\1\b", re.IGNORECASE)
_ARTICLE_RE = re.compile(r"\b(a|an)\s+([A-Za-z][A-Za-z0-9-]{1,24})\b", re.IGNORECASE)
_STRAIGHT_QUOTE_RE = re.compile(r'(?<![\\=])"([A-Za-z][A-Za-z0-9 ,.;:?!-]{1,50})"')

_ALLOWED_REPEATED = frozenset({"had", "that", "can", "do", "very"})


def _mask_non_prose(line: str) -> str:
    """Replace non-prose LaTeX constructs with spaces while preserving prose words."""
    # Remove comments (preserving \%)
    s = re.sub(r"(?<!\\)%.*$", "", line)
    s = _INLINE_VERB_RE.sub(" ", s)
    s = _INLINE_MATH_RE.sub(" ", s)
    s = _NON_PROSE_CMD_RE.sub(" ", s)
    for _ in range(3):
        unwrapped = _FORMAT_MACRO_UNWRAP_RE.sub(r" \1 ", s)
        if unwrapped == s:
            break
        s = unwrapped
    # Remove remaining bare LaTeX macro names like \alpha, \SysName, \midrule
    s = re.sub(r"\\[A-Za-z@]+\*?", " ", s)
    return s


def _needs_an(word: str) -> bool | None:
    """Return True if word takes 'an', False if 'a', or None if ambiguous/unknown acronym."""
    low = word.lower()
    if low in _SKIP_ARTICLE_NEXT_ACRONYMS:
        return None
    if low in _AN_EXCEPTIONS_CONSONANT_LETTER:
        return True
    if low in _A_EXCEPTIONS_VOWEL_LETTER:
        return False
    # Skip ALL-CAPS abbreviations (2-6 chars) not in our explicit table to avoid false positives
    if word.isupper() and 2 <= len(word) <= 6:
        return None
    # Skip camelCase / PascalCase system names (e.g. VectorPulse, UniRAG, EdgeCache)
    if any(c.isupper() for c in word[1:]):
        return None
    # Skip single-letter variables or hyphenated numeric tokens
    if len(low) <= 2 or any(ch.isdigit() for ch in low):
        return None
    if low.startswith(("uni", "eu")) and not low.startswith(("unimp", "unint", "uninf", "unins", "unind", "uninv")):
        return None
    return low[0] in "aeiou"


def audit_tex_content_prose(rel_file: str, content: str) -> list[dict[str, Any]]:
    """Audit a single .tex file's prose for typos, repeated words, a/an mismatches, and straight quotes."""
    findings: list[dict[str, Any]] = []
    in_document = r"\documentclass" not in content
    env_stack: list[str] = []

    for lineno, raw_line in enumerate(content.splitlines(), start=1):
        if r"\begin{document}" in raw_line:
            in_document = True
            continue
        if not in_document:
            continue

        # Track skipped math/code environments
        for m in _BEGIN_ENV_RE.finditer(raw_line):
            env = m.group(1)
            if env in _SKIP_ENVS:
                env_stack.append(env)
        in_skip_now = bool(env_stack)
        for m in _END_ENV_RE.finditer(raw_line):
            env = m.group(1)
            if env_stack and env_stack[-1] == env:
                env_stack.pop()
            elif env in env_stack:
                env_stack.remove(env)
        if in_skip_now:
            continue

        prose = _mask_non_prose(raw_line)
        if not prose.strip():
            continue
        snippet = raw_line.strip()[:180]

        # 1. Repeated consecutive words ("the the", "in in")
        for m in _REPEATED_WORD_RE.finditer(prose):
            word = m.group(1)
            if word.lower() in _ALLOWED_REPEATED:
                continue
            findings.append(
                {
                    "file": rel_file,
                    "line_start": lineno,
                    "line_end": lineno,
                    "source": "audit",
                    "severity": "minor",
                    "rule_id": "prose_repeated_word",
                    "title": f"重复词 '{m.group(0)}'",
                    "rationale": f"检测到连续重复英文词 `{m.group(0)}`，建议替换为 `{word}`。",
                    "snippet": snippet,
                    "suggestion": word,
                }
            )

        # 2. High-confidence academic CS/ML typos
        for m in _WORD_RE.finditer(prose):
            tok = m.group(1)
            fix = ACADEMIC_TYPOS.get(tok.lower())
            if fix:
                suggested = fix.capitalize() if tok[0].isupper() else fix
                findings.append(
                    {
                        "file": rel_file,
                        "line_start": lineno,
                        "line_end": lineno,
                        "source": "audit",
                        "severity": "minor",
                        "rule_id": "prose_academic_typo",
                        "title": f"疑似拼写错误 '{tok}' → '{suggested}'",
                        "rationale": f"检测到疑似学术英文拼写错误 `{tok}`，建议修改为 `{suggested}`。",
                        "snippet": snippet,
                        "suggestion": suggested,
                    }
                )

        # 3. Indefinite article mismatch (a/an)
        for m in _ARTICLE_RE.finditer(prose):
            art = m.group(1)
            nxt = m.group(2)
            want_an = _needs_an(nxt)
            if want_an is None:
                continue
            is_an = art.lower() == "an"
            if want_an and not is_an:
                fixed_art = "An" if art[0].isupper() else "an"
                findings.append(
                    {
                        "file": rel_file,
                        "line_start": lineno,
                        "line_end": lineno,
                        "source": "audit",
                        "severity": "style",
                        "rule_id": "prose_article_mismatch",
                        "title": f"英文冠词搭配不当 '{art} {nxt}' → '{fixed_art} {nxt}'",
                        "rationale": f"建议将 `{art} {nxt}` 改为 `{fixed_art} {nxt}`。",
                        "snippet": snippet,
                        "suggestion": f"{fixed_art} {nxt}",
                    }
                )
            elif (not want_an) and is_an:
                fixed_art = "A" if art[0].isupper() else "a"
                findings.append(
                    {
                        "file": rel_file,
                        "line_start": lineno,
                        "line_end": lineno,
                        "source": "audit",
                        "severity": "style",
                        "rule_id": "prose_article_mismatch",
                        "title": f"英文冠词搭配不当 '{art} {nxt}' → '{fixed_art} {nxt}'",
                        "rationale": f"建议将 `{art} {nxt}` 改为 `{fixed_art} {nxt}`。",
                        "snippet": snippet,
                        "suggestion": f"{fixed_art} {nxt}",
                    }
                )

        # 4. Straight double quotes in LaTeX prose ("term" -> ``term'')
        for m in _STRAIGHT_QUOTE_RE.finditer(prose):
            inner = m.group(1)
            findings.append(
                {
                    "file": rel_file,
                    "line_start": lineno,
                    "line_end": lineno,
                    "source": "audit",
                    "severity": "style",
                    "rule_id": "prose_straight_quotes",
                    "title": f"LaTeX 直引号 '\"{inner[:24]}\"'",
                    "rationale": f"LaTeX 正文中建议使用弯引号 ``{inner}'' 代替 ASCII 直引号 \"{inner}\"。",
                    "snippet": snippet,
                    "suggestion": f"``{inner}''",
                }
            )

    return findings


def run_prose_audit(repo: PaperRepo) -> list[dict[str, Any]]:
    """Run LaTeX-aware English prose & typo audit across all .tex files in a repository."""
    repo_root = Path(repo.path).expanduser().resolve()
    tex_files = list_repo_source_files(repo_root, main_tex=repo.main_tex).get("tex_files", [])
    all_findings: list[dict[str, Any]] = []
    for rel in tex_files:
        target = repo_root / rel
        if not target.is_file():
            continue
        try:
            content = target.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        all_findings.extend(audit_tex_content_prose(rel, content))
    return all_findings
