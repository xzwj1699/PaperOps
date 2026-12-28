"""Deterministic auditors package for PaperOps."""

from __future__ import annotations

from ..models import PaperRepo, StyleRule
from .anon_audit import run_anon_audit
from .bib_audit import run_bib_audit
from .blame_guard import check_pr_protection, format_protection_warning
from .latex_audit import run_latex_audit
from .prose_audit import audit_tex_content_prose, run_prose_audit

__all__ = [
    "run_all_audits",
    "check_pr_protection",
    "format_protection_warning",
    "run_latex_audit",
    "run_bib_audit",
    "run_anon_audit",
    "run_prose_audit",
    "audit_tex_content_prose",
]

_REQUIRED_KEYS = (
    "file",
    "line_start",
    "line_end",
    "source",
    "severity",
    "rule_id",
    "title",
    "rationale",
    "snippet",
)


def run_all_audits(
    repo: PaperRepo,
    rules: list[StyleRule],
    check_dblp: bool = False,
) -> list[dict]:
    """Run LaTeX, BibTeX, and double-blind anonymity auditors and return issue dicts."""
    raw_issues: list[dict] = []
    raw_issues.extend(run_latex_audit(repo, rules))
    raw_issues.extend(run_bib_audit(repo, check_dblp=check_dblp))
    raw_issues.extend(run_anon_audit(repo))
    raw_issues.extend(run_prose_audit(repo))

    deduped: list[dict] = []
    seen: set[tuple[str, int, int, str, str]] = set()
    for item in raw_issues:
        normalized = {k: item.get(k, "") for k in _REQUIRED_KEYS}
        normalized["line_start"] = max(1, int(normalized["line_start"] or 1))
        normalized["line_end"] = max(
            normalized["line_start"], int(normalized["line_end"] or normalized["line_start"])
        )
        key = (
            str(normalized["file"]),
            normalized["line_start"],
            normalized["line_end"],
            str(normalized["rule_id"]),
            str(normalized["title"]),
        )
        if key in seen:
            continue
        seen.add(key)
        deduped.append(normalized)

    return deduped
