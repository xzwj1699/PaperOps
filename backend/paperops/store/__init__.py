"""SQLite WAL persistence store package for PaperOps."""

from __future__ import annotations

from .auth import AuthStoreMixin
from .base import (
    BaseStore,
    detect_repo_defaults,
    discover_tex_sections,
    list_repo_source_files,
)
from .collab_records import CollabRecordsStoreMixin
from .issues_prs import IssuesPRsStoreMixin
from .repos import ReposStoreMixin


class PaperOpsStore(
    ReposStoreMixin,
    IssuesPRsStoreMixin,
    CollabRecordsStoreMixin,
    AuthStoreMixin,
    BaseStore,
):
    """Thread-safe SQLite WAL store for repositories, issues, PRs, sections, collab, and auth."""


__all__ = [
    "PaperOpsStore",
    "detect_repo_defaults",
    "discover_tex_sections",
    "list_repo_source_files",
]
