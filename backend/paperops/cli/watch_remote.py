"""Live watcher, MCP server, client connect, demo, and remote server CLI commands."""

from __future__ import annotations

from contextlib import ExitStack
import json
from pathlib import Path
import signal
import sys
import time
from typing import Any
import uuid

import click
import httpx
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


@main.command("watch")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name (omit to watch all repos).")
@click.option("--url", default="http://127.0.0.1:8789", envvar="PAPEROPS_URL", show_default=True, help="PaperOps server base URL.")
@click.option("--name", "agent_name", default="agent", show_default=True, help="Handle for this agent watcher (e.g. claude, gemini, reviewer) for @mention routing.")
@click.option("--display-name", default=None, help="Human-readable display name shown in the UI (defaults to --name).")
@click.option("--role", default="", help="Optional role subtitle (e.g. 'Math Proofs', 'De-AI Editor').")
@click.option("--token", default=None, envvar="PAPEROPS_TOKEN", help="Optional bearer token for remote/authenticated servers.")
@click.option("--max-wait", type=int, default=3600, show_default=True, help="Maximum total seconds to listen before exiting cleanly.")
@click.option("--timeout", type=int, default=25, show_default=True, help="Per-request long-poll timeout in seconds (1-60).")
@click.option("--json", "as_json", is_flag=True, help="Emit pure JSON output.")
def watch_cmd(
    repo_arg: str | None,
    repo_opt: str | None,
    url: str,
    agent_name: str,
    display_name: str | None,
    role: str,
    token: str | None,
    max_wait: int,
    timeout: int,
    as_json: bool,
) -> None:
    """Long-poll PaperOps for pending user comments and exit immediately when one arrives."""
    base_url = url.rstrip("/")
    repo_ref = repo_opt or repo_arg
    headers: dict[str, str] = {}
    if token and token.strip():
        headers["Authorization"] = f"Bearer {token.strip()}"

    watch_key = "*"
    is_remote = bool(headers) or not _is_loopback_url(base_url)
    if repo_ref:
        if is_remote:
            try:
                with _cli_http_client(base_url, headers=headers, timeout=10.0) as c:
                    r = c.get(f"{base_url}/api/repos")
            except httpx.HTTPError as exc:
                raise click.ClickException(
                    f"Cannot reach remote PaperOps server at {base_url}: {exc}"
                ) from exc
            if r.status_code in (401, 403):
                raise click.ClickException(
                    f"Authentication failed on {base_url} ({_format_http_error(r)}). Check PAPEROPS_TOKEN."
                )
            if r.status_code != 200:
                raise click.ClickException(
                    f"Failed to list remote repos ({_format_http_error(r)})."
                )
            resolved_remote: str | None = None
            try:
                repo_items = r.json()
            except ValueError as exc:
                raise click.ClickException(f"Invalid JSON from {base_url}/api/repos") from exc
            for item in repo_items:
                if item.get("id") == repo_ref or str(item.get("name", "")).lower() == repo_ref.lower():
                    resolved_remote = str(item["id"])
                    break
            if not resolved_remote:
                raise click.ClickException(f"Remote repository not found: {repo_ref}")
            watch_key = resolved_remote
        else:
            store = PaperOpsStore()
            found = store.get_repo_by_name_or_id(repo_ref)
            watch_key = found.id if found is not None else repo_ref

    normalized_name = (agent_name or "agent").strip().lstrip("@").lower() or "agent"
    client_id = f"cli_{uuid.uuid4().hex[:8]}"
    poll_timeout = max(1, min(60, timeout))
    deadline = time.monotonic() + max(1, max_wait)

    endpoint = (
        f"{base_url}/api/watch/wait"
        if watch_key == "*"
        else f"{base_url}/api/repos/{watch_key}/watch/wait"
    )

    def _send_offline() -> None:
        try:
            with _cli_http_client(base_url, headers=headers, timeout=2.0) as c:
                c.post(
                    f"{base_url}/api/watch/heartbeat",
                    json={
                        "repo_id": watch_key,
                        "state": "offline",
                        "agent_name": normalized_name,
                    },
                )
        except Exception:
            pass

    stop_requested = False

    def _handle_terminate(signum: int, _frame: Any) -> None:
        nonlocal stop_requested
        stop_requested = True
        raise KeyboardInterrupt()

    prev_sigterm = signal.getsignal(signal.SIGTERM)
    prev_sighup = signal.getsignal(signal.SIGHUP) if hasattr(signal, "SIGHUP") else None
    try:
        signal.signal(signal.SIGTERM, _handle_terminate)
        if hasattr(signal, "SIGHUP"):
            signal.signal(signal.SIGHUP, _handle_terminate)
    except (ValueError, OSError):
        pass

    try:
        with _cli_http_client(base_url, headers=headers, timeout=poll_timeout + 10.0) as client:
            while not stop_requested:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    _send_offline()
                    payload = {
                        "event": "timeout",
                        "repo_id": watch_key,
                        "agent_name": normalized_name,
                        "comments": [],
                    }
                    _emit_json(payload)
                    return

                req_timeout = min(float(poll_timeout), max(1.0, remaining))
                params: dict[str, Any] = {
                    "timeout": int(round(req_timeout)),
                    "client_id": client_id,
                    "agent_name": normalized_name,
                }
                if display_name and display_name.strip():
                    params["display_name"] = display_name.strip()
                if role and role.strip():
                    params["role"] = role.strip()
                if watch_key == "*":
                    params["repo_id"] = "*"

                try:
                    resp = client.get(endpoint, params=params)
                    if resp.status_code in (401, 403, 404):
                        raise click.ClickException(
                            f"PaperOps watch stopped ({_format_http_error(resp)})."
                        )
                    if resp.status_code == 200:
                        try:
                            data = resp.json()
                        except ValueError:
                            time.sleep(2.0)
                            continue
                        ev = data.get("event")
                        has_comments = ev == "pending_comments" and bool(data.get("comments"))
                        has_reviews = ev == "review_request" and bool(data.get("review_requests"))
                        if has_comments or has_reviews:
                            if as_json:
                                _emit_json(data)
                            else:
                                policy_tag = data.get("agent_edit_policy", "review_first")
                                agent_tag = f" @{normalized_name}" if normalized_name != "agent" else ""
                                if has_comments:
                                    count = len(data["comments"])
                                    click.echo(
                                        f"[PaperOps Watch{agent_tag}] 收到 {count} 条待处理评论 (repo={data.get('repo_id')}, policy={policy_tag}):"
                                    )
                                else:
                                    count = len(data["review_requests"])
                                    click.echo(
                                        f"[PaperOps Watch{agent_tag}] 收到 {count} 条深度审稿请求 (repo={data.get('repo_id')}, policy={policy_tag}):"
                                    )
                                _emit_json(data)
                            return
                    else:
                        time.sleep(2.0)
                except httpx.HTTPError:
                    if stop_requested:
                        break
                    if time.monotonic() + 2.0 >= deadline:
                        _send_offline()
                        _emit_json(
                            {
                                "event": "timeout",
                                "repo_id": watch_key,
                                "agent_name": normalized_name,
                                "comments": [],
                            }
                        )
                        return
                    time.sleep(2.0)
    except KeyboardInterrupt:
        _send_offline()
        sys.exit(0)
    finally:
        try:
            signal.signal(signal.SIGTERM, prev_sigterm)
            if prev_sighup is not None and hasattr(signal, "SIGHUP"):
                signal.signal(signal.SIGHUP, prev_sighup)
        except (ValueError, OSError):
            pass




# --- MCP, Connect & Serve commands ---


@main.command("mcp")
@click.option(
    "--data-dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Override PaperOps data directory.",
)
def mcp_cmd(data_dir: Path | None) -> None:
    """Start the standard JSON-RPC 2.0 stdio MCP server for Claude Code, Cursor, Codex, and OpenCode."""
    from ..mcp_server import run_stdio_server

    run_stdio_server(data_dir=data_dir)


_CONNECT_SNIPPETS: dict[str, str] = {
    "claude-code": """# Claude Code — PaperOps MCP Integration
claude mcp add paperops -- paperops mcp

# Optional: copy integrations/claude-code/CLAUDE.md into your paper repo or ~/.claude/CLAUDE.md
# Then ask Claude Code:
#   "Check my PaperOps inbox (paperops_get_inbox) and propose Plan A/B PRs without editing .tex directly."
""",
    "cursor": """# Cursor — Add to .cursor/mcp.json (or ~/.cursor/mcp.json):
{
  "mcpServers": {
    "paperops": {
      "command": "paperops",
      "args": ["mcp"]
    }
  }
}

# Optional: copy integrations/cursor/paperops.mdc to .cursor/rules/paperops.mdc
""",
    "codex": """# OpenAI Codex CLI — PaperOps Integration
# 1) Add MCP server in ~/.codex/config.toml:
[mcp_servers.paperops]
command = "paperops"
args = ["mcp"]

# 2) Or use direct CLI workflow in AGENTS.md (see integrations/codex/AGENTS.md):
#    paperops inbox --json
#    paperops comment add <repo> --target-type issue --target-id <id> --author agent --kind reply --resolve-comment-id <cid> --body "..."
#    paperops pr create --repo <repo> ...
""",
    "opencode": """# OpenCode — Add to opencode.json:
{
  "mcp": {
    "paperops": {
      "type": "local",
      "command": ["paperops", "mcp"],
      "enabled": true
    }
  }
}

# See integrations/opencode/AGENTS.md for full review instructions.
""",
    "antigravity": """# Antigravity — Native Single-Conversation Live Watcher + Skill
# Skill path: ~/.gemini/config/skills/paperops/SKILL.md
# Install/update skill with:
#   paperops connect antigravity --install
#
# In any paper conversation, simply say:
#   "开启 PaperOps 监听"  (or "Start PaperOps live watch")
# Antigravity will auto-check the daemon, register the repo, and run `paperops watch` in the background.
""",
    "gemini-cli": """# === PaperOps + Gemini CLI (MCP stdio + GEMINI.md) ===
# 1. Register the built-in stdio MCP server:
gemini mcp add paperops paperops mcp

# Or add to ~/.gemini/settings.json (template in integrations/gemini-cli/settings.json):
{
  "mcpServers": {
    "paperops": {
      "command": "paperops",
      "args": ["mcp"]
    }
  }
}

# 2. Copy `integrations/gemini-cli/GEMINI.md` into your paper workspace or ~/.gemini/GEMINI.md.
""",
}


@main.command("connect")
@click.argument(
    "client",
    type=click.Choice(
        ["list", "claude-code", "cursor", "codex", "gemini-cli", "opencode", "antigravity"]
    ),
    default="list",
)
@click.option(
    "--install",
    is_flag=True,
    help="Install the Antigravity skill copy into ~/.gemini/config/skills/paperops/SKILL.md (antigravity only).",
)
def connect_cmd(client: str, install: bool) -> None:
    """Print ready-to-paste Open Agent integration snippets for AI coding agents."""
    if client == "list":
        table = Table(title="PaperOps Open Agent Integrations")
        table.add_column("Client", style="cyan")
        table.add_column("Transport")
        table.add_column("Quick Command")
        table.add_row("claude-code", "MCP stdio", "claude mcp add paperops -- paperops mcp")
        table.add_row("gemini-cli", "MCP stdio", "gemini mcp add paperops paperops mcp")
        table.add_row("cursor", "MCP stdio", "Add paperops to .cursor/mcp.json")
        table.add_row("codex", "MCP / CLI", r"Configure \[mcp_servers.paperops] or AGENTS.md")
        table.add_row("opencode", "MCP / CLI", "Add paperops local MCP in opencode.json")
        table.add_row("antigravity", "Live Watch + Skill", "paperops connect antigravity --install")
        console.print(table)
        console.print("Run [bold]paperops connect <client>[/bold] for ready-to-paste setup snippets.")
        return

    click.echo(_CONNECT_SNIPPETS[client])
    if client == "antigravity" and install:
        repo_skill = Path(__file__).resolve().parents[3] / "skills" / "paperops" / "SKILL.md"
        if not repo_skill.is_file():
            raise click.ClickException(
                f"Skill template not found at {repo_skill}. Clone the PaperOps repo to install locally."
            )
        dest = Path.home() / ".gemini" / "config" / "skills" / "paperops" / "SKILL.md"
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(repo_skill.read_text(encoding="utf-8"), encoding="utf-8")
        console.print(f"[green]Installed Antigravity skill to[/green] {dest}")


@main.command("demo")
@click.option("--port", type=int, default=8789, show_default=True, help="Workbench port.")
@click.option(
    "--dir",
    "demo_dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Target directory for the synthetic VectorPulse demo paper (defaults to ~/.paperops/demo-paper).",
)
@click.option("--no-browser", is_flag=True, help="Do not open the browser automatically.")
@click.option("--reset", is_flag=True, help="Reset the demo paper directory and seeded DB records.")
@click.option("--setup-only", is_flag=True, help="Initialize and seed the demo repository without starting uvicorn.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON summary (implies --setup-only).")
def demo_cmd(
    port: int,
    demo_dir: Path | None,
    no_browser: bool,
    reset: bool,
    setup_only: bool,
    as_json: bool,
) -> None:
    """Launch a 30-second zero-config interactive demo with the synthetic VectorPulse paper."""
    from ..demo import launch_demo, setup_demo_workspace

    if setup_only or as_json:
        info = setup_demo_workspace(demo_dir=demo_dir, reset=reset)
        repo = info["repo"]
        payload = {
            "repo": repo.model_dump(mode="json"),  # type: ignore[union-attr]
            "demo_dir": str(info["demo_dir"]),
            "issues_count": info["issues_count"],
            "prs_count": info["prs_count"],
        }
        if as_json:
            _emit_json(payload)
            return
        console.print(
            f"[green]VectorPulse demo ready[/green] at {info['demo_dir']} "
            f"({info['issues_count']} issues, {info['prs_count']} PRs)."
        )
        return

    console.print(
        f"[bold green]PaperOps Demo[/bold green] preparing VectorPulse (Demo) on http://127.0.0.1:{port} ..."
    )
    launch_demo(port=port, demo_dir=demo_dir, no_browser=no_browser, reset=reset)




@main.group("remote")
def remote_grp() -> None:
    """Interact with a remote PaperOps lab server over HTTP + Personal Access Token."""


def _remote_headers(token: str | None) -> dict[str, str]:
    if token and token.strip():
        return {"Authorization": f"Bearer {token.strip()}"}
    return {}


def _remote_request(
    method: str,
    base_url: str,
    path: str,
    *,
    headers: dict[str, str],
    timeout: float = 20.0,
    **kwargs: Any,
) -> Any:
    try:
        with _cli_http_client(base_url, headers=headers, timeout=timeout) as client:
            resp = client.request(method, f"{base_url}{path}", **kwargs)
    except httpx.HTTPError as exc:
        raise click.ClickException(f"Request to {base_url}{path} failed: {exc}") from exc
    if resp.status_code >= 400:
        raise click.ClickException(_format_http_error(resp))
    try:
        return resp.json()
    except ValueError as exc:
        raise click.ClickException(f"Invalid JSON response from {base_url}{path}") from exc


def _remote_resolve_repo_id(base_url: str, repo_ref: str, headers: dict[str, str]) -> str:
    items = _remote_request("GET", base_url, "/api/repos", headers=headers, timeout=15.0)
    for item in items:
        if item.get("id") == repo_ref or str(item.get("name", "")).lower() == repo_ref.lower():
            return str(item["id"])
    raise click.ClickException(f"Remote repository not found: {repo_ref}")


@remote_grp.command("repos")
@click.option("--url", envvar="PAPEROPS_URL", required=True, help="PaperOps server URL.")
@click.option("--token", envvar="PAPEROPS_TOKEN", default=None, help="Personal Access Token.")
def remote_repos(url: str, token: str | None) -> None:
    """List repositories accessible on the remote PaperOps server."""
    base = url.rstrip("/")
    _emit_json(_remote_request("GET", base, "/api/repos", headers=_remote_headers(token), timeout=15.0))


@remote_grp.command("read")
@click.option("--url", envvar="PAPEROPS_URL", required=True)
@click.option("--token", envvar="PAPEROPS_TOKEN", default=None)
@click.option("--repo", "repo_ref", required=True, help="Remote repo ID or name.")
@click.option("--file", "rel_path", required=True, help="Repo-relative file path (e.g. sections/01_intro.tex).")
def remote_read(url: str, token: str | None, repo_ref: str, rel_path: str) -> None:
    """Read a source file from a remote PaperOps server."""
    base = url.rstrip("/")
    hdrs = _remote_headers(token)
    rid = _remote_resolve_repo_id(base, repo_ref, hdrs)
    data = _remote_request(
        "GET", base, f"/api/repos/{rid}/file", headers=hdrs, params={"path": rel_path}, timeout=15.0
    )
    _emit_json(data)


@remote_grp.command("reply")
@click.option("--url", envvar="PAPEROPS_URL", required=True)
@click.option("--token", envvar="PAPEROPS_TOKEN", default=None)
@click.option("--repo", "repo_ref", required=True)
@click.option("--target-type", type=click.Choice(["issue", "pr"]), default="issue")
@click.option("--target-id", required=True)
@click.option("--body", required=True)
@click.option("--author-id", default="agent")
@click.option("--author-name", default=None)
@click.option("--resolve-comment-id", default=None)
@click.option("--linked-pr-id", default=None)
@click.option(
    "--attach",
    "attach_files",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    multiple=True,
    help="Upload local preview image(s) (.png/.jpg/.webp/.svg) to the remote server and embed inline.",
)
def remote_reply(
    url: str,
    token: str | None,
    repo_ref: str,
    target_type: str,
    target_id: str,
    body: str,
    author_id: str,
    author_name: str | None,
    resolve_comment_id: str | None,
    linked_pr_id: str | None,
    attach_files: tuple[Path, ...],
) -> None:
    """Post an Agent reply (with optional preview image attachments) to a remote PaperOps thread."""
    base = url.rstrip("/")
    hdrs = _remote_headers(token)
    rid = _remote_resolve_repo_id(base, repo_ref, hdrs)
    final_body = body
    if attach_files:
        md_lines: list[str] = []
        for img_path in attach_files:
            with img_path.open("rb") as fh:
                up = _remote_request(
                    "POST",
                    base,
                    f"/api/repos/{rid}/attachments",
                    headers=hdrs,
                    files={"file": (img_path.name, fh)},
                    timeout=30.0,
                )
            md_lines.append(str(up["markdown"]))
        final_body = f"{final_body.rstrip()}\n\n" + "\n\n".join(md_lines)
    payload: dict[str, Any] = {
        "target_type": target_type,
        "target_id": target_id,
        "author": "agent",
        "author_id": author_id,
        "author_name": author_name or author_id,
        "kind": "reply",
        "body": final_body,
        "resolve_comment_id": resolve_comment_id,
        "linked_pr_id": linked_pr_id,
    }
    data = _remote_request(
        "POST", base, f"/api/repos/{rid}/comments", headers=hdrs, json=payload, timeout=20.0
    )
    _emit_json(data)


@remote_grp.command("upload")
@click.option("--url", envvar="PAPEROPS_URL", required=True)
@click.option("--token", envvar="PAPEROPS_TOKEN", default=None)
@click.option("--repo", "repo_ref", required=True)
@click.option(
    "--file",
    "local_files",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    multiple=True,
    required=True,
    help="Local binary/asset file(s) to upload (e.g. figures/fig1.pdf, figures/plot.py).",
)
@click.option("--dir", "target_dir", default="", help="Target subdirectory inside remote repo (e.g. figures).")
@click.option("--overwrite/--no-overwrite", default=True, show_default=True)
@click.option("--compile", "compile_after", is_flag=True, help="Trigger remote PDF compilation after upload.")
@click.option("--issue-id", default=None, help="Optional linked issue ID when recording a Change Receipt.")
@click.option("--summary", default="", help="Optional summary to record a Change Receipt for uploaded assets.")
def remote_upload(
    url: str,
    token: str | None,
    repo_ref: str,
    local_files: tuple[Path, ...],
    target_dir: str,
    overwrite: bool,
    compile_after: bool,
    issue_id: str | None,
    summary: str,
) -> None:
    """Upload binary figures (.pdf/.png/.svg) or scripts directly to a remote PaperOps repo and optionally recompile PDF."""
    base = url.rstrip("/")
    hdrs = _remote_headers(token)
    rid = _remote_resolve_repo_id(base, repo_ref, hdrs)
    with ExitStack() as stack:
        files_param = [
            ("files", (p.name, stack.enter_context(p.open("rb"))))
            for p in local_files
        ]
        out: dict[str, Any] = _remote_request(
            "POST",
            base,
            f"/api/repos/{rid}/files/upload",
            headers=hdrs,
            files=files_param,
            data={"directory": target_dir, "overwrite": "true" if overwrite else "false"},
            timeout=60.0,
        )
    uploaded_paths = [str(item["path"]) for item in out.get("uploaded", [])]
    if summary.strip() and uploaded_paths:
        out["change"] = _remote_request(
            "POST",
            base,
            f"/api/repos/{rid}/changes",
            headers=hdrs,
            json={
                "summary": summary.strip(),
                "files_changed": uploaded_paths,
                "issue_id": issue_id,
                "author": "agent",
                "resolve_issue": False,
            },
            timeout=20.0,
        )
    if compile_after:
        out["compile"] = _remote_request(
            "POST",
            base,
            f"/api/repos/{rid}/compile",
            headers=hdrs,
            json={"engine": "auto"},
            timeout=180.0,
        )
    _emit_json(out)


@remote_grp.command("compile")
@click.option("--url", envvar="PAPEROPS_URL", required=True)
@click.option("--token", envvar="PAPEROPS_TOKEN", default=None)
@click.option("--repo", "repo_ref", required=True)
def remote_compile(url: str, token: str | None, repo_ref: str) -> None:
    """Trigger LaTeX PDF compilation on a remote PaperOps server."""
    base = url.rstrip("/")
    hdrs = _remote_headers(token)
    rid = _remote_resolve_repo_id(base, repo_ref, hdrs)
    data = _remote_request(
        "POST",
        base,
        f"/api/repos/{rid}/compile",
        headers=hdrs,
        json={"engine": "auto"},
        timeout=180.0,
    )
    _emit_json(data)


@remote_grp.command("pr")
@click.option("--url", envvar="PAPEROPS_URL", required=True)
@click.option("--token", envvar="PAPEROPS_TOKEN", default=None)
@click.option("--repo", "repo_ref", required=True)
@click.option("--issue-id", default=None)
@click.option("--file", "rel_file", default=None)
@click.option("--line-start", type=int, default=1)
@click.option("--line-end", type=int, default=1)
@click.option("--persona", default="advisor")
@click.option("--original-file", type=click.Path(exists=True, dir_okay=False, path_type=Path), default=None)
@click.option("--plan-a-title", required=True)
@click.option("--plan-a-summary", default="")
@click.option("--plan-a-file", type=click.Path(exists=True, dir_okay=False, path_type=Path), default=None)
@click.option("--plan-b-title", default=None)
@click.option("--plan-b-summary", default="")
@click.option("--plan-b-file", type=click.Path(exists=True, dir_okay=False, path_type=Path), default=None)
@click.option("--edits-file", type=click.Path(exists=True, dir_okay=False, path_type=Path), default=None)
@click.option("--supersedes", multiple=True)
def remote_pr(
    url: str,
    token: str | None,
    repo_ref: str,
    issue_id: str | None,
    rel_file: str | None,
    line_start: int,
    line_end: int,
    persona: str,
    original_file: Path | None,
    plan_a_title: str,
    plan_a_summary: str,
    plan_a_file: Path | None,
    plan_b_title: str | None,
    plan_b_summary: str,
    plan_b_file: Path | None,
    edits_file: Path | None,
    supersedes: tuple[str, ...],
) -> None:
    """Submit a single-hunk or multi-hunk Plan A / Plan B PR proposal to a remote PaperOps server."""
    base = url.rstrip("/")
    hdrs = _remote_headers(token)
    rid = _remote_resolve_repo_id(base, repo_ref, hdrs)

    options: list[dict[str, Any]] = []
    if edits_file is not None:
        parsed = json.loads(edits_file.read_text(encoding="utf-8"))
        if isinstance(parsed, list):
            edits_a = parsed
            edits_b = None
        elif isinstance(parsed, dict):
            edits_a = parsed.get("plan_a") or parsed.get("A") or parsed.get("edits")
            edits_b = parsed.get("plan_b") or parsed.get("B")
        else:
            raise click.ClickException("edits-file must be a JSON array or {plan_a, plan_b} object.")
        if not isinstance(edits_a, list) or not edits_a:
            raise click.ClickException("edits-file must include at least one hunk for Plan A.")
        options.append(
            {
                "label": "A",
                "title": plan_a_title,
                "summary": plan_a_summary,
                "edits": edits_a,
            }
        )
        if isinstance(edits_b, list) and edits_b:
            options.append(
                {
                    "label": "B",
                    "title": plan_b_title or "Plan B",
                    "summary": plan_b_summary,
                    "edits": edits_b,
                }
            )
        payload: dict[str, Any] = {
            "issue_id": issue_id,
            "file": rel_file or str(edits_a[0].get("file") or ""),
            "line_start": int(edits_a[0].get("line_start") or 1),
            "line_end": int(edits_a[0].get("line_end") or edits_a[0].get("line_start") or 1),
            "author_persona": persona,
            "options": options,
            "selected_option": "A",
            "supersedes": list(supersedes),
        }
    else:
        if not rel_file or original_file is None or plan_a_file is None:
            raise click.ClickException(
                "Provide --file, --original-file, and --plan-a-file (or use --edits-file for multi-hunk PRs)."
            )
        orig = original_file.read_text(encoding="utf-8")
        options.append(
            {
                "label": "A",
                "title": plan_a_title,
                "summary": plan_a_summary,
                "original_text": orig,
                "proposed_text": plan_a_file.read_text(encoding="utf-8"),
            }
        )
        if plan_b_file is not None:
            options.append(
                {
                    "label": "B",
                    "title": plan_b_title or "Plan B",
                    "summary": plan_b_summary,
                    "original_text": orig,
                    "proposed_text": plan_b_file.read_text(encoding="utf-8"),
                }
            )
        payload = {
            "issue_id": issue_id,
            "file": rel_file,
            "line_start": line_start,
            "line_end": line_end,
            "author_persona": persona,
            "options": options,
            "selected_option": "A",
            "supersedes": list(supersedes),
        }
    data = _remote_request(
        "POST", base, f"/api/repos/{rid}/prs", headers=hdrs, json=payload, timeout=20.0
    )
    _emit_json(data)


