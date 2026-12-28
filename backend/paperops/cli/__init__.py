"""Click + Rich CLI package for PaperOps."""

from __future__ import annotations

import sys

from .common import (
    _cli_http_client,
    _emit_json,
    _format_http_error,
    _is_loopback_url,
    _read_text_arg,
    _resolve_repo,
    _should_bypass_proxy,
    console,
    main,
)

# Register all subcommands onto the root `main` Click group
from . import repo_tex as _repo_tex  # noqa: F401
from . import issues_prs as _issues_prs  # noqa: F401
from . import comments_reviews as _comments_reviews  # noqa: F401
from . import watch_remote as _watch_remote  # noqa: F401
from .issues_prs import _build_hunks_from_dicts

__all__ = [
    "main",
    "console",
    "_emit_json",
    "_resolve_repo",
    "_read_text_arg",
    "_is_loopback_url",
    "_should_bypass_proxy",
    "_cli_http_client",
    "_format_http_error",
    "_build_hunks_from_dicts",
]

if __name__ == "__main__":
    sys.exit(main())
