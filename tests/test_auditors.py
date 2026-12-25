"""Unit tests for PaperOps deterministic auditors and taste distillation engine."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess

import pytest

from paperops.auditors import (
    check_pr_protection,
    format_protection_warning,
    run_all_audits,
    run_anon_audit,
    run_bib_audit,
    run_latex_audit,
)
from paperops.auditors.bib_audit import parse_bib_text
from paperops.distiller import distill_from_rejection, distill_from_transcripts
from paperops.models import Issue, PaperRepo, StyleRule


def _make_repo(tmp_path: Path, **overrides) -> PaperRepo:
    defaults = {
        "id": "repo_test",
        "name": "SamplePaper",
        "path": str(tmp_path),
        "main_tex": "main.tex",
        "bib_file": "refs.bib",
        "venue": "OSDI",
        "advisor_authors": [],
        "base_ref": None,
    }
    defaults.update(overrides)
    return PaperRepo(**defaults)


def _git(cwd: Path, *args: str, env: dict[str, str] | None = None) -> None:
    subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )


# ---------------------------------------------------------------------------
# 1. LaTeX auditor tests
# ---------------------------------------------------------------------------


def test_latex_overfull_log_parsing(tmp_path: Path) -> None:
    (tmp_path / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n",
        encoding="utf-8",
    )
    sections_dir = tmp_path / "sections"
    sections_dir.mkdir()
    (sections_dir / "design.tex").write_text(
        "\\section{Design}\nSome paragraph.\n",
        encoding="utf-8",
    )

    build_dir = tmp_path / "build"
    build_dir.mkdir()
    log_text = (
        "This is pdfTeX\n"
        "(./main.tex\n"
        "(./sections/design.tex\n"
        "Overfull \\hbox (14.52pt too wide) in paragraph at lines 42--45\n"
        ")\n"
        "Overfull \\hbox (3.10pt too wide) detected at line 19\n"
        ")\n"
    )
    (build_dir / "main.log").write_text(log_text, encoding="utf-8")

    issues = run_latex_audit(_make_repo(tmp_path), rules=[])
    overfulls = [i for i in issues if i["rule_id"] == "latex_overfull_hbox"]
    assert len(overfulls) == 2

    by_file = {i["file"]: i for i in overfulls}
    assert "sections/design.tex" in by_file
    assert by_file["sections/design.tex"]["line_start"] == 42
    assert by_file["sections/design.tex"]["line_end"] == 45
    assert by_file["sections/design.tex"]["severity"] == "major"

    assert "main.tex" in by_file
    assert by_file["main.tex"]["line_start"] == 19
    assert by_file["main.tex"]["severity"] == "minor"


def test_latex_labels_repeated_words_parens_emdash_rules_and_terms(
    tmp_path: Path,
) -> None:
    tex = r"""\documentclass{article}
\begin{document}
\section{Introduction}
We introduce a storage engine that processes data in the the critical path.
% Commented out line should be ignored: Crucially, the the \label{fig:ignored} ---
Our prototype stores hot pages in RAM while cold pages remain out-of-core.
The scheduler dispatches workers across sockets and coordinates worker threads cleanly.
Meanwhile, background threads flush logs from DRAM to disk-based storage.
As shown in \cref{fig:used,tab:used} and \eqref{eq:used}, latency stays flat.
\begin{figure}\label{fig:used}\end{figure}
\begin{table}\label{tab:used}\end{table}
\begin{equation}x = 1 \label{eq:used}\end{equation}
\begin{figure}\label{fig:orphan}\end{figure}

\section{Evaluation}
Crucially, our design achieves high throughput (4.2x faster) across workloads (128 cores)
under tight memory budgets (16 GB limit) while cutting tail latency (p99 drops by 61\%)
and maintaining accuracy (99.4\% recall) with minimal overhead (under 2\% CPU).
By contrast, prior engines gracefully degrades under skew --- a major flaw ---
that breaks predictable latency --- even at moderate load.
Our approach solves three challenges: first, second, third in order.
\end{document}
"""
    (tmp_path / "main.tex").write_text(tex, encoding="utf-8")

    rules = [
        StyleRule(
            id="ban-crucially",
            scope="builtin",
            category="banned_term",
            pattern="Crucially",
            description="Avoid LLM transition filler 'Crucially'.",
            severity="style",
            enabled=True,
        ),
        StyleRule(
            id="ban-by-contrast",
            scope="personal",
            category="banned_term",
            pattern="By contrast",
            description="Avoid repetitive 'By contrast' openings.",
            severity="style",
            enabled=True,
        ),
        StyleRule(
            id="ban-gracefully-degrades",
            scope="advisor",
            category="banned_term",
            pattern="gracefully degrades",
            description="Replace cliché with concrete failure behavior.",
            severity="minor",
            enabled=True,
        ),
        StyleRule(
            id="ban-triadic",
            scope="builtin",
            category="structure",
            pattern="first, second, third",
            description="Avoid triadic template lists.",
            severity="style",
            enabled=True,
        ),
        StyleRule(
            id="disabled-rule",
            scope="personal",
            category="banned_term",
            pattern="storage",
            description="Should not fire when disabled.",
            severity="minor",
            enabled=False,
        ),
    ]

    issues = run_latex_audit(_make_repo(tmp_path), rules=rules)
    rule_ids = {i["rule_id"] for i in issues}

    # Unreferenced label: only fig:orphan (not fig:used, tab:used, eq:used, fig:ignored).
    unref = [i for i in issues if i["rule_id"] == "latex_unreferenced_label"]
    assert len(unref) == 1
    assert "fig:orphan" in unref[0]["title"]

    # Repeated word: only real prose line, not commented line.
    rep = [i for i in issues if i["rule_id"] == "latex_repeated_word"]
    assert len(rep) == 1
    assert rep[0]["line_start"] == 4

    # Parenthetical density in Evaluation section (> 3.0 per 100 words).
    assert "latex_parenthetical_density" in rule_ids

    # Em-dash excessive (3 total occurrences across lines 19-20).
    assert "latex_em_dash_excessive" in rule_ids
    assert "ban-crucially" in rule_ids
    assert "ban-by-contrast" in rule_ids
    assert "ban-gracefully-degrades" in rule_ids
    assert "ban-triadic" in rule_ids
    assert "disabled-rule" not in rule_ids

    # Advisor-scoped rule maps to source="advisor".
    adv_issue = next(i for i in issues if i["rule_id"] == "ban-gracefully-degrades")
    assert adv_issue["source"] == "advisor"

    # Term consistency pairs: workers/threads, RAM/DRAM, out-of-core/disk-based.
    term_issues = [i for i in issues if i["rule_id"] == "latex_term_consistency"]
    titles = " | ".join(i["title"] for i in term_issues)
    assert "workers" in titles and "threads" in titles
    assert "RAM" in titles and "DRAM" in titles
    assert "out-of-core" in titles and "disk-based" in titles


def test_latex_em_dash_excessive_and_rule_banned(tmp_path: Path) -> None:
    (tmp_path / "main.tex").write_text(
        "Line one --- first.\nLine two — second.\nLine three --- third.\n",
        encoding="utf-8",
    )
    issues = run_latex_audit(_make_repo(tmp_path), rules=[])
    assert any(i["rule_id"] == "latex_em_dash_excessive" for i in issues)

    # Single em-dash flagged when an enabled rule explicitly bans em-dashes.
    (tmp_path / "main.tex").write_text("Only one em-dash — here.\n", encoding="utf-8")
    ban_rule = StyleRule(
        id="personal-no-em-dash",
        scope="personal",
        category="punctuation",
        pattern=r"(?<!-)---(?!-)|—",
        description="No em-dashes.",
        severity="style",
        enabled=True,
    )
    issues2 = run_latex_audit(_make_repo(tmp_path), rules=[ban_rule])
    assert any(i["rule_id"] == "personal-no-em-dash" for i in issues2)


# ---------------------------------------------------------------------------
# 2. BibTeX auditor tests
# ---------------------------------------------------------------------------


def test_bib_parser_and_static_checks(tmp_path: Path) -> None:
    bib = r"""@comment{ignored comment}
@inproceedings{alpha2024,
  author = {Alice Researcher and Bob Engineer},
  title = {{FastIndex}: Sub-Millisecond Vector Search},
  booktitle = {Proceedings of OSDI},
  year = {2024}
}

@inproceedings{alpha2024,
  author = {Alice Researcher},
  title = {Duplicate Key Entry},
  booktitle = {SOSP},
  year = {2024}
}

@article{incomplete2023,
  author = {Carol Scientist},
  title = {Missing Journal and Year}
}

@article{preprint2025,
  author = {Dan Systems},
  title = {FlashKV: High-Throughput Key-Value Serving},
  journal = {arXiv preprint arXiv:2501.00001},
  year = {2025}
}
"""
    (tmp_path / "refs.bib").write_text(bib, encoding="utf-8")

    entries = parse_bib_text(bib)
    assert len(entries) == 4
    assert entries[0].fields["title"] == "FastIndex: Sub-Millisecond Vector Search"

    issues = run_bib_audit(_make_repo(tmp_path), check_dblp=False)
    by_rule = {i["rule_id"] for i in issues}
    assert "bib_duplicate_key" in by_rule
    assert "bib_missing_field" in by_rule
    assert "bib_arxiv_preprint" in by_rule

    missing = next(i for i in issues if i["rule_id"] == "bib_missing_field")
    assert "year" in missing["title"]
    assert "journal" in missing["title"]


def test_bib_dblp_upgrade_and_offline_fallback(tmp_path: Path) -> None:
    bib = r"""@misc{flashkv2025,
  author = {Dan Systems and Eve Storage},
  title = {FlashKV: High-Throughput Key-Value Serving},
  howpublished = {arXiv:2501.00001},
  year = {2025}
}
"""
    (tmp_path / "refs.bib").write_text(bib, encoding="utf-8")

    def fake_dblp_hit(title: str, timeout: float) -> dict | None:
        return {
            "result": {
                "hits": {
                    "hit": [
                        {
                            "info": {
                                "title": "FlashKV: High-Throughput Key-Value Serving.",
                                "venue": "CoRR",
                                "year": "2025",
                            }
                        },
                        {
                            "info": {
                                "title": "FlashKV: High-Throughput Key-Value Serving.",
                                "venue": "OSDI",
                                "year": "2025",
                                "type": "Conference and Workshop Papers",
                                "doi": "10.5555/flashkv.2025",
                                "authors": {
                                    "author": [
                                        {"text": "Dan Systems"},
                                        {"text": "Eve Storage"},
                                    ]
                                },
                            }
                        },
                    ]
                }
            }
        }

    issues = run_bib_audit(
        _make_repo(tmp_path), check_dblp=True, dblp_fetcher=fake_dblp_hit
    )
    upgraded = [i for i in issues if i["rule_id"] == "bib_arxiv_published"]
    assert len(upgraded) == 1
    assert upgraded[0]["severity"] == "major"
    assert "OSDI" in upgraded[0]["title"]
    assert "@inproceedings{flashkv2025," in upgraded[0]["rationale"]

    # Graceful offline fallback (fetcher raises RuntimeError / returns None).
    def failing_fetcher(title: str, timeout: float) -> dict | None:
        raise ConnectionError("offline")

    offline_issues = run_bib_audit(
        _make_repo(tmp_path), check_dblp=True, dblp_fetcher=failing_fetcher
    )
    assert any(i["rule_id"] == "bib_arxiv_preprint" for i in offline_issues)


# ---------------------------------------------------------------------------
# 3. Anonymity auditor tests
# ---------------------------------------------------------------------------


def test_anon_audit_detects_leaks_and_allows_anonymous_mirror(tmp_path: Path) -> None:
    tex = r"""\documentclass[sigconf]{acmart}
% Comment path should be ignored: /Users/researcher/work/paper-draft/build.sh
\author{Jane Researcher}
\begin{document}
Visible path: \includegraphics{/Users/researcher/fig1.pdf}
Code is available at \url{https://anonymous.4open.science/r/sample-1234}.
Leaked mirror: \url{https://github.com/sample-lab/private-engine}.
Contact: jane.researcher@example-univ.edu on node01.cluster.internal.
% \thanks{Commented funding should not fire.}
\begin{acks}
Supported by Grant 12345.
\end{acks}
\end{document}
"""
    (tmp_path / "main.tex").write_text(tex, encoding="utf-8")

    # Synthetic minimal PDF containing leaking /Author and /Creator metadata.
    out_dir = tmp_path / "output"
    out_dir.mkdir()
    fake_pdf = (
        b"%PDF-1.4\n1 0 obj\n<< /Author (Jane Researcher) "
        b"/Creator (Jane's MacBook Pro) >>\nendobj\n%%EOF\n"
    )
    (out_dir / "paper.pdf").write_bytes(fake_pdf)

    issues = run_anon_audit(_make_repo(tmp_path))
    by_rule = {i["rule_id"] for i in issues}

    assert "anon_abs_path" in by_rule
    assert "anon_repo_url" in by_rule
    assert "anon_email" in by_rule
    assert "anon_internal_host" in by_rule
    assert "anon_acknowledgements" in by_rule
    assert "anon_author_block" in by_rule
    assert "anon_pdf_metadata" in by_rule

    # Ensure anonymous.4open.science was NOT flagged.
    url_issues = [i for i in issues if i["rule_id"] == "anon_repo_url"]
    assert len(url_issues) == 1
    assert "github.com/sample-lab/private-engine" in url_issues[0]["title"]

    # When anonymous option is set in \documentclass, \author is suppressed.
    (tmp_path / "main.tex").write_text(
        "\\documentclass[sigconf,anonymous]{acmart}\n\\author{Jane Researcher}\n"
        "\\begin{document}\nClean.\n\\end{document}\n",
        encoding="utf-8",
    )
    issues_anon = run_anon_audit(_make_repo(tmp_path))
    assert not any(i["rule_id"] == "anon_author_block" for i in issues_anon)


def test_anon_audit_ignores_non_pdf_files_and_tex_comments(tmp_path: Path) -> None:
    # Non-PDF files (Makefile, *.py, *.sh, *.cls, *.sty) and .tex % comments must yield 0 issues.
    tex = r"""\documentclass[sigconf,anonymous]{acmart}
% Build note: /Users/researcher/draft/notes.txt
% Repo: https://github.com/my-lab/private-repo
% Email: researcher@example-univ.edu on node01.cluster.internal
% \thanks{Funding grant 12345}
\begin{document}
Clean double-blind prose with \url{https://anonymous.4open.science/r/clean-123}.
\end{document}
"""
    (tmp_path / "main.tex").write_text(tex, encoding="utf-8")
    (tmp_path / "Makefile").write_text(
        "DATA=/Users/researcher/data\nREPO=https://github.com/my-lab/scripts\n",
        encoding="utf-8",
    )
    (tmp_path / "plot.py").write_text(
        'OUT = "/home/devuser/figs/out.pdf"\nEMAIL = "dev@univ.edu"\n',
        encoding="utf-8",
    )
    (tmp_path / "run.sh").write_text(
        "#!/usr/bin/env bash\ncd /Users/researcher/exp\n",
        encoding="utf-8",
    )
    (tmp_path / "venue.cls").write_text(
        "% Template copyright maintainer@template-org.edu\n",
        encoding="utf-8",
    )
    (tmp_path / "macros.sty").write_text(
        "% Helper macro path /Users/researcher/texmf\n",
        encoding="utf-8",
    )

    clean_issues = run_anon_audit(_make_repo(tmp_path))
    assert clean_issues == []

    # Visible .tex leaks and compiled .pdf metadata/URIs still trigger critical.
    (tmp_path / "main.tex").write_text(
        "\\documentclass[sigconf,anonymous]{acmart}\n"
        "\\begin{document}\n"
        "Visible path: \\includegraphics{/Users/researcher/fig1.pdf}\n"
        "Visible URL: \\url{https://github.com/my-lab/visible-code}\n"
        "Visible email: author@univ.edu\n"
        "\\begin{acks}\nGrant 999.\n\\end{acks}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    out_dir = tmp_path / "output"
    out_dir.mkdir()
    (out_dir / "paper.pdf").write_bytes(
        b"%PDF-1.4\n1 0 obj\n<< /Author (Jane Doe) /Creator (Jane's MacBook) "
        b"/URI (https://github.com/my-lab/pdf-link) >>\nendobj\n%%EOF\n"
    )

    issues = run_anon_audit(_make_repo(tmp_path))
    # Only main.tex and output/paper.pdf appear; zero non-PDF files.
    assert {i["file"] for i in issues} == {"main.tex", "output/paper.pdf"}
    assert all(i["severity"] == "critical" for i in issues)
    rule_ids = {i["rule_id"] for i in issues}
    assert {
        "anon_abs_path",
        "anon_repo_url",
        "anon_email",
        "anon_acknowledgements",
        "anon_pdf_metadata",
        "anon_pdf_uri",
    }.issubset(rule_ids)

    # Clean UTF-16BE hyperref /Creator (LaTeX) should NOT trigger a false positive.
    (out_dir / "clean_hyperref.pdf").write_bytes(
        b"%PDF-1.5\n1 0 obj\n<< /Author () /Creator (\\376\\377\\000L\\000a\\000T\\000e\\000X) >>\nendobj\n%%EOF\n"
    )
    (out_dir / "paper.pdf").unlink()
    (tmp_path / "main.tex").write_text(
        "\\documentclass[sigconf,anonymous]{acmart}\n\\begin{document}\nClean.\n\\end{document}\n",
        encoding="utf-8",
    )
    assert run_anon_audit(_make_repo(tmp_path)) == []


# ---------------------------------------------------------------------------
# 4. Git blame / diff advisor protection guard tests
# ---------------------------------------------------------------------------


def test_blame_guard_non_git_repo_graceful(tmp_path: Path) -> None:
    (tmp_path / "intro.tex").write_text("Hello world.\n", encoding="utf-8")
    res = check_pr_protection(
        _make_repo(tmp_path, advisor_authors=["Prof Advisor"]),
        "intro.tex",
        1,
        1,
        "Hello world.",
        "Completely rewritten sentence with different wording.",
    )
    assert res == (0, 0.0, False)


def test_blame_guard_advisor_authors_and_base_ref(tmp_path: Path) -> None:
    _git(tmp_path, "init")
    _git(tmp_path, "config", "user.name", "Student Author")
    _git(tmp_path, "config", "user.email", "student@example.edu")

    tex_path = tmp_path / "intro.tex"
    tex_path.write_text(
        "Line 1 written by student for the initial draft.\n"
        "Line 2 written by student for the initial draft.\n",
        encoding="utf-8",
    )
    _git(tmp_path, "add", "intro.tex")
    _git(tmp_path, "commit", "-m", "student draft")
    _git(tmp_path, "tag", "base-v1")

    # Advisor commits polished lines 3 and 4.
    tex_path.write_text(
        "Line 1 written by student for the initial draft.\n"
        "Line 2 written by student for the initial draft.\n"
        "Modern storage engines decouple indexing from durable persistence to isolate tail latency.\n"
        "This separation eliminates cross-tenant write amplification under bursty workloads.\n",
        encoding="utf-8",
    )
    _git(tmp_path, "add", "intro.tex")
    _git(
        tmp_path,
        "-c",
        "user.name=Prof Advisor",
        "-c",
        "user.email=advisor@example.edu",
        "commit",
        "-m",
        "advisor polish",
    )

    repo_blame = _make_repo(tmp_path, advisor_authors=["Prof Advisor"])

    # 1. Student lines (1-2): not protected.
    hit, ratio, blocked = check_pr_protection(
        repo_blame,
        "intro.tex",
        1,
        2,
        "Line 1 written by student for the initial draft.",
        "Totally replaced student prose.",
    )
    assert hit == 0
    assert ratio == 0.0
    assert blocked is False

    # 2. Advisor lines (3-4) with tiny surgical fix (<= 35% word rewrite): allowed.
    orig = (
        "Modern storage engines decouple indexing from durable persistence to isolate tail latency.\n"
        "This separation eliminates cross-tenant write amplification under bursty workloads."
    )
    tiny_fix = (
        "Modern storage engines decouple indexing from durable persistence to bound tail latency.\n"
        "This separation eliminates cross-tenant write amplification under bursty workloads."
    )
    hit, ratio, blocked = check_pr_protection(
        repo_blame, "intro.tex", 3, 4, orig, tiny_fix
    )
    assert hit == 2
    assert 0.0 < ratio <= 0.35
    assert blocked is False

    # 3. Advisor lines (3-4) with heavy rewrite (> 35%): blocked!
    heavy_rewrite = (
        "Crucially, contemporary systems gracefully separate index structures from storage layers.\n"
        "By contrast, this paradigm remarkably lowers interference during peak load."
    )
    hit, ratio, blocked = check_pr_protection(
        repo_blame, "intro.tex", 3, 4, orig, heavy_rewrite
    )
    assert hit == 2
    assert ratio > 0.35
    assert blocked is True

    # Chinese human-facing lock warnings from blame_guard.
    warn_blocked = format_protection_warning(hit, ratio, blocked, file="intro.tex")
    assert "保护锁已拦截" in warn_blocked
    assert "intro.tex" in warn_blocked
    warn_allowed = format_protection_warning(2, 0.10, False, file="intro.tex")
    assert "已放行" in warn_allowed
    assert format_protection_warning(0, 0.0, False) == ""

    # 4. base_ref fallback mode (advisor_authors empty, base_ref="base-v1").
    repo_diff = _make_repo(tmp_path, advisor_authors=[], base_ref="base-v1")
    hit_d, ratio_d, blocked_d = check_pr_protection(
        repo_diff, "intro.tex", 3, 4, orig, heavy_rewrite
    )
    assert hit_d == 2
    assert ratio_d > 0.35
    assert blocked_d is True


# ---------------------------------------------------------------------------
# 5. Taste distiller tests
# ---------------------------------------------------------------------------


def test_distill_from_transcripts_and_sanitization(tmp_path: Path) -> None:
    brain_dir = tmp_path / "brain"
    conv_id = "11111111-2222-3333-4444-555555555555"
    log_dir = brain_dir / conv_id / ".system_generated" / "logs"
    log_dir.mkdir(parents=True)

    events = [
        {
            "step_index": 0,
            "source": "USER_EXPLICIT",
            "type": "USER_INPUT",
            "content": (
                "不要用 em-dash，别加括号太多，也不要用 'govern'。"
                "Check /Users/privateuser/secret.tex and email me@corp.example.org."
            ),
        },
        {
            "step_index": 1,
            "source": "MODEL",
            "type": "PLANNER_RESPONSE",
            "content": "Understood, applying minimal diff.",
        },
        {
            "step_index": 2,
            "source": "USER_EXPLICIT",
            "type": "USER_INPUT",
            "content": (
                "Advisor feedback: avoid overclaiming without benchmark numbers, "
                "and never use 'delve' in the introduction. Keep motivation crisp."
            ),
        },
    ]
    (log_dir / "transcript.jsonl").write_text(
        "\n".join(json.dumps(e) for e in events) + "\n",
        encoding="utf-8",
    )

    personal_rules, advisor_rules = distill_from_transcripts(brain_dir, [conv_id])
    assert len(personal_rules) >= 3
    assert len(advisor_rules) >= 2

    p_ids = {r.id for r in personal_rules}
    a_ids = {r.id for r in advisor_rules}
    assert "personal-no-em-dash" in p_ids
    assert "personal-no-parenthetical-overload" in p_ids
    assert "personal-ban-govern" in p_ids
    assert "advisor-no-overclaiming" in a_ids
    assert "advisor-ban-delve" in a_ids

    # Verify zero personal path/email/UUID leaks in distilled rules.
    for rule in personal_rules + advisor_rules:
        blob = f"{rule.id} {rule.pattern} {rule.description} {rule.source_note}"
        assert "/Users/" not in blob
        assert "privateuser" not in blob
        assert "me@corp.example.org" not in blob
        assert conv_id not in blob


def test_distill_from_transcripts_filters_noisy_stopwords_and_artifacts(
    tmp_path: Path,
) -> None:
    brain_dir = tmp_path / "brain"
    conv_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    log_dir = brain_dir / conv_id / ".system_generated" / "logs"
    log_dir.mkdir(parents=True)

    events = [
        {
            "step_index": 0,
            "source": "USER_EXPLICIT",
            "type": "USER_INPUT",
            "content": (
                "不要用 table 来展示，也不要用 because 开头。"
                "不要用 em-dash The user commented on line 5. "
                "Don't use 'not xxx' or 'not xx' or 'xxx' templates. "
                "Avoid using runs, controlled, log, engine, land, must. "
                "Never use leverage in this section."
            ),
        },
        {
            "step_index": 1,
            "source": "USER_EXPLICIT",
            "type": "USER_INPUT",
            "content": "Again, never use leverage anywhere in prose.",
        },
    ]
    (log_dir / "transcript.jsonl").write_text(
        "\n".join(json.dumps(e) for e in events) + "\n",
        encoding="utf-8",
    )

    personal_rules, advisor_rules = distill_from_transcripts(brain_dir, [conv_id])
    all_rules = personal_rules + advisor_rules
    banned_ids = {r.id for r in all_rules if r.category == "banned_term"}

    # Repeated genuine cliché word is kept.
    assert "personal-ban-leverage" in banned_ids

    # Stopwords, generic nouns, placeholders, and transcript metadata are filtered out.
    noisy_fragments = (
        "because",
        "table",
        "runs",
        "controlled",
        "the-user",
        "xxx",
        "xx",
        "log",
        "engine",
        "land",
        "must",
    )
    for rid in banned_ids:
        for bad in noisy_fragments:
            assert bad not in rid, f"Noisy banned_term leaked: {rid}"


@pytest.mark.parametrize(
    ("reason", "expected_cat", "sample_match"),
    [
        ("don't use govern", "banned_term", "We govern the cache"),
        ("不要用 em-dash", "punctuation", "latency --- huge win"),
        ("别加括号", "punctuation", "throughput (up to 4.2x faster)"),
        ("不要被动态", "structure", "The index was built quickly"),
        ("avoid overclaiming without numbers", "claim", "Our method is optimal."),
    ],
)
def test_distill_from_rejection(
    reason: str, expected_cat: str, sample_match: str
) -> None:
    import re

    rule = distill_from_rejection(reason, snippet=sample_match, scope="personal")
    assert rule.scope == "personal"
    assert rule.category == expected_cat
    assert rule.pattern != ""
    assert re.search(rule.pattern, sample_match, re.IGNORECASE) is not None


# ---------------------------------------------------------------------------
# 6. Aggregated run_all_audits contract test
# ---------------------------------------------------------------------------


def test_run_all_audits_schema_matches_issue_model(tmp_path: Path) -> None:
    (tmp_path / "main.tex").write_text(
        "\\documentclass{article}\n\\author{Alice}\n\\begin{document}\n"
        "We test the the cache.\n\\end{document}\n",
        encoding="utf-8",
    )
    (tmp_path / "refs.bib").write_text(
        "@article{a2024,\n  author={A},\n  title={T},\n  journal={arXiv:2401.00001},\n  year={2024}\n}\n",
        encoding="utf-8",
    )

    results = run_all_audits(_make_repo(tmp_path), rules=[], check_dblp=False)
    assert len(results) >= 3
    sources = {r["source"] for r in results}
    assert {"audit", "bib", "anon"}.issubset(sources)

    for item in results:
        validated = Issue(repo_id="repo_test", **item)
        assert validated.file
        assert validated.line_start >= 1
        assert validated.line_end >= validated.line_start
        # Verify deterministic auditor titles and rationales are localized in Chinese.
        assert any("\u4e00" <= ch <= "\u9fff" for ch in validated.title), validated.title
        assert any("\u4e00" <= ch <= "\u9fff" for ch in validated.rationale), validated.rationale
