"""Click + Rich CLI entry point for PaperOps."""

from __future__ import annotations

from contextlib import ExitStack
import ipaddress
import json
from pathlib import Path
import signal
import sys
import time
from typing import Any
from urllib.parse import urlparse
import uuid

import click
import httpx
from rich.console import Console
from rich.table import Table
import uvicorn

from .. import __version__
from ..latex_compiler import (
    compile_repo,
    discover_tex_environment,
    get_tex_install_command,
)
from ..models import Issue, PREditHunk, PROption, PRProposal, PaperRepo, ReviewComment
from ..patcher import (
    GuardBlockedError,
    PatchConflictError,
    PatchNotFoundError,
    apply_pr,
    compute_unified_diff,
    evaluate_multi_hunk_protection,
    evaluate_pr_protection,
    get_option_hunks,
    record_change_receipt,
    revert_pr,
)
from ..rules import (
    ensure_default_profiles,
    get_comment_intent_guidance,
    get_data_dir,
    get_edit_policy_guidance,
    load_all_rules,
    load_settings,
    merge_profile_rules,
    save_attachment,
    upsert_rule,
)
from ..store import PaperOpsStore


console = Console()


def _resolve_repo(store: PaperOpsStore, repo_ref: str | None) -> PaperRepo:
    if repo_ref:
        repo = store.get_repo_by_name_or_id(repo_ref)
        if repo is None:
            raise click.ClickException(f"Repository not found: {repo_ref}")
        return repo

    cwd = Path.cwd().resolve()
    repos = store.list_repos()
    for r in repos:
        try:
            cwd.relative_to(Path(r.path).resolve())
            return r
        except ValueError:
            continue
    if len(repos) == 1:
        return repos[0]
    if not repos:
        raise click.ClickException(
            "No repositories registered. Run 'paperops add-repo --name ... --path ...' first."
        )
    raise click.ClickException(
        "Multiple repositories registered; specify one with --repo <id-or-name>."
    )


def _emit_json(obj: Any) -> None:
    if hasattr(obj, "model_dump"):
        payload = obj.model_dump(mode="json")
    elif isinstance(obj, list):
        payload = [
            item.model_dump(mode="json") if hasattr(item, "model_dump") else item
            for item in obj
        ]
    else:
        payload = obj
    click.echo(json.dumps(payload, indent=2, ensure_ascii=False))


def _read_text_arg(inline: str | None, file_path: str | None, name: str) -> str:
    if file_path:
        return Path(file_path).read_text(encoding="utf-8")
    if inline is not None:
        return inline
    raise click.ClickException(f"Provide either --{name} or --{name}-file.")


@click.group()
@click.version_option(version=__version__, prog_name="paperops")
def main() -> None:
    """PaperOps: PR-driven academic paper review and audit workbench."""




def _is_loopback_url(base_url: str) -> bool:
    host = (urlparse(base_url).hostname or "").strip().lower()
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _should_bypass_proxy(base_url: str) -> bool:
    """Bypass HTTP(S)_PROXY env vars when talking to loopback, .local, or raw IP lab servers."""
    host = (urlparse(base_url).hostname or "").strip().lower()
    if not host or host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local"):
        return True
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def _cli_http_client(
    base_url: str, *, headers: dict[str, str] | None = None, timeout: float = 15.0
) -> httpx.Client:
    return httpx.Client(
        headers=headers or {},
        timeout=timeout,
        trust_env=not _should_bypass_proxy(base_url),
    )


def _format_http_error(resp: httpx.Response) -> str:
    detail = f"HTTP {resp.status_code}"
    try:
        data = resp.json()
        if isinstance(data, dict) and data.get("detail"):
            detail = f"HTTP {resp.status_code}: {data['detail']}"
    except ValueError:
        txt = (resp.text or "").strip()
        if txt:
            detail = f"HTTP {resp.status_code}: {txt[:200]}"
    return detail


