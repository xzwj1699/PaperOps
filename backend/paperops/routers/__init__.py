"""Modular FastAPI routers for PaperOps."""

from __future__ import annotations

from . import (
    auth,
    collab,
    experiments_share,
    files,
    git_export,
    latex,
    personas_rules,
    repos,
    reviews,
)
from .deps import AppContext, distill_rejection_safe, run_audits_safe

__all__ = [
    "AppContext",
    "auth",
    "collab",
    "distill_rejection_safe",
    "experiments_share",
    "files",
    "git_export",
    "latex",
    "personas_rules",
    "repos",
    "reviews",
    "run_audits_safe",
]
