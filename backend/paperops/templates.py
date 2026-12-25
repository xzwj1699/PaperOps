"""Built-in self-contained LaTeX starter templates and Day-0 paper repo scaffolder."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
from typing import Any

from .latex_compiler import compile_repo, discover_tex_environment
from .models import CompileReport, PaperRepo
from .store import PaperOpsStore


class ScaffoldError(Exception):
    """Base error raised during paper repository scaffolding."""


class ScaffoldConflictError(ScaffoldError):
    """Raised when the target directory already exists and is non-empty."""


class UnknownTemplateError(ScaffoldError):
    """Raised when an unknown template ID is requested."""


_LATEX_SPECIAL_MAP = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}


def escape_latex_title(text: str) -> str:
    """Safely escape plain text titles for insertion inside LaTeX \\title{...}."""
    return "".join(_LATEX_SPECIAL_MAP.get(ch, ch) for ch in text.strip())


_COMMON_GITIGNORE = """# LaTeX build artifacts
*.aux
*.bbl
*.blg
*.fdb_latexmk
*.fls
*.log
*.out
*.toc
*.lof
*.lot
*.nav
*.snm
*.vrb
*.synctex.gz
.DS_Store
"""

_COMMON_REFS_BIB = """@inproceedings{example2024system,
  author    = {Alex Rivera and Jordan Chen},
  title     = {Predictable Systems Under High-Concurrency Workloads},
  booktitle = {Proceedings of the Symposium on Systems Design},
  year      = {2024},
  pages     = {1--14}
}

@article{example2025method,
  author  = {Sam Patel and Morgan Lee},
  title   = {Efficient Structured Representations for Large-Scale Retrieval},
  journal = {Journal of Computing Systems},
  volume  = {42},
  number  = {3},
  pages   = {101--118},
  year    = {2025}
}
"""

_SYSTEMS_MAKEFILE = """MAIN = main
LATEX = pdflatex
BIB = bibtex

all: $(MAIN).pdf

$(MAIN).pdf: $(MAIN).tex sections/*.tex refs.bib
\t$(LATEX) -synctex=1 -interaction=nonstopmode $(MAIN).tex
\t-$(BIB) $(MAIN)
\t$(LATEX) -synctex=1 -interaction=nonstopmode $(MAIN).tex
\t$(LATEX) -synctex=1 -interaction=nonstopmode $(MAIN).tex

clean:
\trm -f *.aux *.bbl *.blg *.log *.out *.toc *.fls *.fdb_latexmk *.synctex.gz

.PHONY: all clean
"""


def _build_template_files(template_id: str, escaped_title: str) -> dict[str, str]:
    if template_id == "systems-two-col":
        return {
            "main.tex": rf"""\documentclass[twocolumn,10pt]{{article}}
\usepackage[margin=0.75in]{{geometry}}
\usepackage{{amsmath,amssymb}}
\usepackage{{booktabs}}
\usepackage{{graphicx}}
\usepackage{{hyperref}}
\usepackage{{microtype}}

\title{{{escaped_title}}}
\author{{Anonymous Submission}}
\date{{}}

\begin{{document}}
\maketitle

\begin{{abstract}}
Modern data-intensive systems face strict tail-latency budgets under growing hardware concurrency.
This paper presents a clean, verifiable architecture that balances memory efficiency and throughput.
Replace this placeholder abstract with your core problem statement, key insight, and headline quantitative results.
\end{{abstract}}

\input{{sections/1-intro}}
\input{{sections/2-design}}
\input{{sections/3-eval}}

\bibliographystyle{{plain}}
\bibliography{{refs}}
\end{{document}}
""",
            "sections/1-intro.tex": r"""\section{Introduction}
\label{sec:intro}

State the motivating systems problem and why existing designs hit a fundamental bottleneck~\cite{example2024system}.
Clearly articulate your core design insight before summarizing the concrete contributions of the paper.

\begin{itemize}
  \item \textbf{Problem characterization}: Identify the bottleneck with concrete measurements.
  \item \textbf{System design}: Summarize the key mechanism introduced in Section~\ref{sec:design}.
  \item \textbf{Empirical evaluation}: Report headline throughput and tail-latency improvements in Section~\ref{sec:eval}.
\end{itemize}
""",
            "sections/2-design.tex": r"""\section{System Design}
\label{sec:design}

Describe the architecture, data layout, and execution pipeline.
Table~\ref{tab:design} outlines the primary system components and responsibilities.

\begin{table}[t]
\centering
\caption{Summary of core system components.}
\label{tab:design}
\begin{tabular}{@{}ll@{}}
\toprule
\textbf{Component} & \textbf{Responsibility} \\
\midrule
Frontend Router & Request scheduling and load control \\
Core Engine & Low-latency indexing and execution \\
Storage Layer & Asynchronous I/O and block layout \\
\bottomrule
\end{tabular}
\end{table}
""",
            "sections/3-eval.tex": r"""\section{Evaluation}
\label{sec:eval}

Specify the hardware testbed, workloads, baselines~\cite{example2024system,example2025method}, and metrics.
Structure experiments around explicit research questions: end-to-end performance, ablation breakdown, and sensitivity under load.
""",
            "refs.bib": _COMMON_REFS_BIB,
            "Makefile": _SYSTEMS_MAKEFILE,
            ".gitignore": _COMMON_GITIGNORE,
        }

    if template_id == "ml-conference":
        return {
            "main.tex": rf"""\documentclass[11pt]{{article}}
\usepackage[margin=1in]{{geometry}}
\usepackage{{amsmath,amssymb,amsthm}}
\usepackage{{booktabs}}
\usepackage{{graphicx}}
\usepackage{{hyperref}}
\usepackage{{microtype}}

\title{{{escaped_title}}}
\author{{Anonymous Authors}}
\date{{}}

\begin{{document}}
\maketitle

\begin{{abstract}}
Summarize the learning problem, theoretical or algorithmic insight, and main empirical findings across standard benchmarks.
\end{{abstract}}

\input{{sections/1-intro}}
\input{{sections/2-method}}
\input{{sections/3-experiments}}

\bibliographystyle{{plain}}
\bibliography{{refs}}
\end{{document}}
""",
            "sections/1-intro.tex": r"""\section{Introduction}
\label{sec:intro}

Introduce the research problem, explain limitations of existing approaches~\cite{example2025method}, and state your main methodological contributions clearly.
""",
            "sections/2-method.tex": r"""\section{Method}
\label{sec:method}

Formalize the problem setup, notation, and objective function:
\begin{equation}
\label{eq:objective}
\mathcal{L}(\theta) = \mathbb{E}_{(x, y) \sim \mathcal{D}} \left[ \ell\big(f_\theta(x), y\big) \right] + \lambda \Omega(\theta).
\end{equation}
Analyze computational complexity and theoretical guarantees cleanly before moving to Section~\ref{sec:experiments}.
""",
            "sections/3-experiments.tex": r"""\section{Experiments}
\label{sec:experiments}

Detail datasets, baselines, hyperparameters, compute budget, and random-seed error bars~\cite{example2024system,example2025method}.
Include ablations isolating each component of Eq.~(\ref{eq:objective}).
""",
            "refs.bib": _COMMON_REFS_BIB,
            ".gitignore": _COMMON_GITIGNORE,
        }

    if template_id == "db-two-col":
        return {
            "main.tex": rf"""\documentclass[twocolumn,10pt]{{article}}
\usepackage[margin=0.7in]{{geometry}}
\usepackage{{amsmath,amssymb}}
\usepackage{{booktabs}}
\usepackage{{graphicx}}
\usepackage{{hyperref}}
\usepackage{{microtype}}

\title{{{escaped_title}}}
\author{{Anonymous Submission}}
\date{{}}

\begin{{document}}
\maketitle

\begin{{abstract}}
Present the query-processing or storage-engine challenge, the core data-management technique, and measured query latency and cost improvements.
\end{{abstract}}

\input{{sections/1-intro}}
\input{{sections/2-architecture}}
\input{{sections/3-eval}}

\bibliographystyle{{plain}}
\bibliography{{refs}}
\end{{document}}
""",
            "sections/1-intro.tex": r"""\section{Introduction}
\label{sec:intro}

Motivate the database workload, highlight limitations of existing query or storage engines~\cite{example2024system}, and summarize key contributions.
""",
            "sections/2-architecture.tex": r"""\section{Architecture}
\label{sec:architecture}

Detail the storage layout, index structures, query execution model, and concurrency control or durability guarantees.
""",
            "sections/3-eval.tex": r"""\section{Experimental Evaluation}
\label{sec:eval}

Evaluate end-to-end query throughput, P99 latency, memory overhead, and scalability against representative database baselines~\cite{example2024system,example2025method}.
""",
            "refs.bib": _COMMON_REFS_BIB,
            ".gitignore": _COMMON_GITIGNORE,
        }

    if template_id == "blank-article":
        return {
            "main.tex": rf"""\documentclass[11pt]{{article}}
\usepackage[margin=1in]{{geometry}}
\usepackage{{amsmath,amssymb}}
\usepackage{{hyperref}}

\title{{{escaped_title}}}
\author{{Anonymous Author}}
\date{{}}

\begin{{document}}
\maketitle

\section{{Introduction}}
\label{{sec:intro}}

Start writing your manuscript here~\cite{{example2024system}}.

\bibliographystyle{{plain}}
\bibliography{{refs}}
\end{{document}}
""",
            "refs.bib": _COMMON_REFS_BIB,
            ".gitignore": _COMMON_GITIGNORE,
        }

    raise UnknownTemplateError(f"Unknown paper template: {template_id}")


TEMPLATE_CATALOG: list[dict[str, Any]] = [
    {
        "id": "systems-two-col",
        "name": "Systems Two-Column (OSDI / SOSP / EuroSys)",
        "name_zh": "系统顶会双栏 (OSDI / SOSP / EuroSys)",
        "venue": "OSDI/SOSP",
        "description": "Two-column 10pt systems paper layout with modular sections, Makefile, and booktabs table.",
        "description_zh": "10pt 双栏系统论文结构，内置分章节 .tex、Makefile 与标准三线表示例。",
        "files": [
            "main.tex",
            "sections/1-intro.tex",
            "sections/2-design.tex",
            "sections/3-eval.tex",
            "refs.bib",
            "Makefile",
            ".gitignore",
        ],
    },
    {
        "id": "ml-conference",
        "name": "ML Conference Single-Column (NeurIPS / ICML / ICLR)",
        "name_zh": "机器学习单栏 (NeurIPS / ICML / ICLR)",
        "venue": "NeurIPS/ICML",
        "description": "Single-column 11pt layout with Intro, Method (equations), and Experiments sections.",
        "description_zh": "11pt 单栏结构，包含引言、方法公式推导与实验消融章节。",
        "files": [
            "main.tex",
            "sections/1-intro.tex",
            "sections/2-method.tex",
            "sections/3-experiments.tex",
            "refs.bib",
            ".gitignore",
        ],
    },
    {
        "id": "db-two-col",
        "name": "Database Two-Column (VLDB / SIGMOD)",
        "name_zh": "数据库双栏 (VLDB / SIGMOD)",
        "venue": "VLDB/SIGMOD",
        "description": "Compact two-column 10pt layout structured for Introduction, Architecture, and Experimental Evaluation.",
        "description_zh": "紧凑双栏 10pt 排版，适配引言、系统架构与实验评测章节结构。",
        "files": [
            "main.tex",
            "sections/1-intro.tex",
            "sections/2-architecture.tex",
            "sections/3-eval.tex",
            "refs.bib",
            ".gitignore",
        ],
    },
    {
        "id": "blank-article",
        "name": "Minimal Blank Article",
        "name_zh": "极简空白模板",
        "venue": "generic",
        "description": "Clean single-file LaTeX starter with main.tex and refs.bib.",
        "description_zh": "极简单文件 LaTeX 起步模板，仅包含 main.tex 与 refs.bib。",
        "files": ["main.tex", "refs.bib", ".gitignore"],
    },
]

_TEMPLATE_BY_ID = {t["id"]: t for t in TEMPLATE_CATALOG}


def list_templates() -> list[dict[str, Any]]:
    """Return metadata for all built-in paper starter templates."""
    return [dict(item) for item in TEMPLATE_CATALOG]


def _init_scaffold_git(target_dir: Path) -> bool:
    if not shutil.which("git"):
        return False
    env = dict(os.environ)
    env.setdefault("GIT_AUTHOR_NAME", "PaperOps Author")
    env.setdefault("GIT_AUTHOR_EMAIL", "author@example.edu")
    env.setdefault("GIT_COMMITTER_NAME", env["GIT_AUTHOR_NAME"])
    env.setdefault("GIT_COMMITTER_EMAIL", env["GIT_AUTHOR_EMAIL"])

    try:
        init_proc = subprocess.run(
            ["git", "init", "-b", "main"],
            cwd=str(target_dir),
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if init_proc.returncode != 0:
            fallback = subprocess.run(
                ["git", "init"],
                cwd=str(target_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            if fallback.returncode != 0:
                return False

        add_proc = subprocess.run(
            ["git", "add", "."],
            cwd=str(target_dir),
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if add_proc.returncode != 0:
            return False

        commit_proc = subprocess.run(
            ["git", "commit", "-m", "chore: initial paper scaffold"],
            cwd=str(target_dir),
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        return commit_proc.returncode == 0
    except subprocess.TimeoutExpired:
        return False


def scaffold_paper_repo(
    store: PaperOpsStore,
    name: str,
    directory: str | Path,
    template: str = "systems-two-col",
    venue: str | None = None,
    title: str | None = None,
    init_git: bool = True,
    compile_initial: bool = True,
    data_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Create a brand-new local LaTeX paper repository from a built-in template and register it."""
    if template not in _TEMPLATE_BY_ID:
        raise UnknownTemplateError(
            f"Unknown template '{template}'. Choose from: {', '.join(_TEMPLATE_BY_ID)}"
        )

    clean_name = name.strip()
    if not clean_name:
        raise ScaffoldError("Paper name must not be empty.")

    target_dir = Path(directory).expanduser().resolve()
    home_dir = Path.home().resolve()
    if target_dir == Path("/") or target_dir == home_dir:
        raise ScaffoldError(
            f"Refusing to scaffold directly into protected directory: {directory}"
        )
    if target_dir.exists():
        if not target_dir.is_dir():
            raise ScaffoldConflictError(f"Target path is not a directory: {directory}")
        if any(target_dir.iterdir()):
            raise ScaffoldConflictError(
                f"Target directory already exists and is not empty: {directory}"
            )
    else:
        target_dir.mkdir(parents=True, exist_ok=True)

    escaped_title = escape_latex_title(title or clean_name)
    file_map = _build_template_files(template, escaped_title)
    files_created: list[str] = []
    for rel_path, content in file_map.items():
        dest = target_dir / rel_path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(content, encoding="utf-8")
        files_created.append(rel_path)

    git_initialized = _init_scaffold_git(target_dir) if init_git else False
    resolved_venue = (venue or "").strip() or _TEMPLATE_BY_ID[template]["venue"]

    repo = store.create_repo(
        PaperRepo(
            name=clean_name,
            path=str(target_dir),
            main_tex="main.tex",
            bib_file="refs.bib",
            venue=resolved_venue,
        )
    )

    compile_report: CompileReport | None = None
    if compile_initial and discover_tex_environment()["available"]:
        compile_report = compile_repo(
            repo,
            check_only=False,
            engine="auto",
            data_dir=data_dir,
        )
        store.save_compile_report(compile_report)

    return {
        "repo": repo,
        "files_created": sorted(files_created),
        "git_initialized": git_initialized,
        "compile_report": compile_report,
    }
