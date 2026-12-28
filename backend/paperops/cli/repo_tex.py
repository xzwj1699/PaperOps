"""Repository lifecycle, audit, LaTeX toolchain, section status, and server CLI commands."""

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


@main.command()
@click.option("--data-dir", type=click.Path(path_type=Path), default=None, help="Override data directory.")
def init(data_dir: Path | None) -> None:
    """Initialize PaperOps SQLite store and private personal/advisor rule profiles."""
    resolved = get_data_dir(data_dir)
    store = PaperOpsStore(data_dir=resolved)
    personal_path, advisor_path = ensure_default_profiles(resolved)
    console.print(f"[green]Initialized PaperOps data directory:[/green] {resolved}")
    console.print(f"  Database: {store.db_path}")
    console.print(f"  Personal rules: {personal_path}")
    console.print(f"  Advisor rules:  {advisor_path}")


@main.command("add-repo")
@click.option("--name", required=True, help="Human-readable paper name.")
@click.option("--path", "repo_path", required=True, type=click.Path(exists=True, file_okay=False, path_type=Path), help="Path to the LaTeX repository.")
@click.option("--main-tex", default="main.tex", show_default=True, help="Main LaTeX file relative to repo root.")
@click.option("--bib-file", default="references.bib", show_default=True, help="BibTeX file relative to repo root.")
@click.option("--venue", default="generic", show_default=True, help="Target venue (e.g. OSDI, SOSP, SIGMOD, NeurIPS).")
@click.option("--advisor", "advisor_authors", multiple=True, help="Advisor git author name/email to protect (repeatable).")
@click.option("--base-ref", default=None, help="Optional git base ref for protection diff.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def add_repo(
    name: str,
    repo_path: Path,
    main_tex: str,
    bib_file: str,
    venue: str,
    advisor_authors: tuple[str, ...],
    base_ref: str | None,
    as_json: bool,
) -> None:
    """Register a local LaTeX paper repository."""
    store = PaperOpsStore()
    repo = PaperRepo(
        name=name,
        path=str(repo_path),
        main_tex=main_tex,
        bib_file=bib_file,
        venue=venue,
        advisor_authors=list(advisor_authors),
        base_ref=base_ref,
    )
    saved = store.create_repo(repo)
    sections = store.list_sections(saved.id)
    if as_json:
        _emit_json(saved)
        return
    console.print(
        f"[green]Registered repo[/green] [bold]{saved.name}[/bold] ({saved.id})"
    )
    console.print(
        f"  Path: {saved.path}\n  Main: {saved.main_tex} | Bib: {saved.bib_file} | Venue: {saved.venue} | Sections: {len(sections)}"
    )


@main.command("new")
@click.argument("name")
@click.option(
    "--dir",
    "target_dir",
    required=True,
    type=click.Path(path_type=Path),
    help="Target directory for the new paper repository (must not be non-empty).",
)
@click.option(
    "--template",
    type=click.Choice(["systems-two-col", "ml-conference", "db-two-col", "blank-article"]),
    default="systems-two-col",
    show_default=True,
    help="Built-in LaTeX starter template.",
)
@click.option("--venue", default=None, help="Override target venue (defaults to template venue).")
@click.option("--title", default=None, help="Paper title placed inside \\title{...}.")
@click.option("--no-git", is_flag=True, help="Skip git initialization and initial commit.")
@click.option("--no-compile", is_flag=True, help="Skip initial PDF compilation.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def new_paper_cmd(
    name: str,
    target_dir: Path,
    template: str,
    venue: str | None,
    title: str | None,
    no_git: bool,
    no_compile: bool,
    as_json: bool,
) -> None:
    """Scaffold a new local LaTeX paper repository from a built-in template and register it."""
    from ..templates import (
        ScaffoldConflictError,
        ScaffoldError,
        UnknownTemplateError,
        scaffold_paper_repo,
    )

    store = PaperOpsStore()
    try:
        res = scaffold_paper_repo(
            store=store,
            name=name,
            directory=target_dir,
            template=template,
            venue=venue,
            title=title,
            init_git=not no_git,
            compile_initial=not no_compile,
        )
    except (ScaffoldConflictError, UnknownTemplateError, ScaffoldError) as exc:
        raise click.ClickException(str(exc)) from exc

    repo = res["repo"]
    compile_rep = res["compile_report"]
    payload = {
        "repo": repo.model_dump(mode="json"),
        "files_created": res["files_created"],
        "git_initialized": res["git_initialized"],
        "compile_report": (
            compile_rep.model_dump(mode="json") if compile_rep is not None else None
        ),
    }
    if as_json:
        _emit_json(payload)
        return
    console.print(
        f"[green]Created paper[/green] [bold]{repo.name}[/bold] ({repo.id}) "
        f"from template [cyan]{template}[/cyan]"
    )
    console.print(
        f"  Directory: {repo.path}\n"
        f"  Files: {len(res['files_created'])} | Git initialized: {res['git_initialized']}"
    )
    if compile_rep is not None:
        console.print(
            f"  Initial compile: ok={compile_rep.ok} (engine={compile_rep.engine}, pages={compile_rep.pages})"
        )


@main.command()
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--dblp/--no-dblp", default=False, help="Query DBLP online to check arXiv entries for published versions.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def audit(repo_ref: str | None, dblp: bool, as_json: bool) -> None:
    """Run deterministic LaTeX, BibTeX, anonymity, and style-rule audits."""
    try:
        from ..auditors import run_all_audits
    except ImportError as exc:
        raise click.ClickException(f"Auditors module not installed: {exc}") from exc

    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    rules = load_all_rules()
    raw_issues = run_all_audits(repo, rules, check_dblp=dblp)
    created, total_open = store.upsert_audit_issues(repo.id, raw_issues)
    store.sync_sections(repo)

    summary = {
        "repo_id": repo.id,
        "repo_name": repo.name,
        "scanned_findings": len(raw_issues),
        "created": created,
        "total_open": total_open,
        "check_dblp": dblp,
    }
    if as_json:
        _emit_json(summary)
        return
    console.print(
        f"[bold cyan]Audit complete for {repo.name}[/bold cyan]: "
        f"{len(raw_issues)} finding(s), [green]{created} new[/green], {total_open} total open."
    )


@main.command("compile")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option(
    "--engine",
    type=click.Choice(["auto", "makefile", "latexmk", "tectonic", "pdflatex", "xelatex", "docker"]),
    default="auto",
    show_default=True,
    help="Compilation engine (auto discovers Makefile/latexmk/tectonic/TinyTeX/pdflatex; docker is opt-in).",
)
@click.option("--check-only", is_flag=True, help="Inspect existing PDF/.log artifacts without invoking TeX.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def compile_cmd(repo_ref: str | None, engine: str, check_only: bool, as_json: bool) -> None:
    """Compile paper (or inspect existing PDF/.log) and record page/overfull metrics."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    report = compile_repo(repo, check_only=check_only, engine=engine)
    store.save_compile_report(report)

    if as_json:
        _emit_json(report)
        return
    status = "[green]OK[/green]" if report.ok else "[red]FAILED[/red]"
    console.print(
        f"Compile {repo.name}: {status} (engine={report.engine}, pages={report.pages}, "
        f"overfull={report.overfull_count}, warnings={report.warnings_count})"
    )
    if report.missing_compiler:
        console.print(
            "[yellow]No local LaTeX compiler detected.[/yellow] Run "
            "[bold]paperops tex install --engine tectonic[/bold] (~30 MB) or "
            "[bold]paperops tex install --engine tinytex[/bold] (~150 MB)."
        )
    if report.pdf_path:
        console.print(f"  PDF: {report.pdf_path}")


# --- TeX Toolchain subcommands ---


@main.group("tex")
def tex_group() -> None:
    """Inspect and install lightweight local LaTeX toolchains (Tectonic / TinyTeX)."""


@tex_group.command("doctor")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def tex_doctor(as_json: bool) -> None:
    """Inspect local LaTeX engines (latexmk, tectonic, TinyTeX, pdflatex, xelatex, bibtex, docker)."""
    env_info = discover_tex_environment()
    if as_json:
        _emit_json(env_info)
        return

    table = Table(title="PaperOps LaTeX Toolchain Doctor")
    table.add_column("Engine", style="cyan")
    table.add_column("Status")
    table.add_column("Path")
    for eng, path_val in env_info["engines"].items():
        status = "[green]available[/green]" if path_val else "[dim]missing[/dim]"
        table.add_row(eng, status, path_val or "-")
    console.print(table)
    console.print(
        f"Preferred engine: [bold]{env_info['preferred_engine']}[/bold] | "
        f"TinyTeX detected: [bold]{env_info['tinytex_detected']}[/bold] | "
        f"Docker opt-in: [bold]{env_info['docker_available']}[/bold]"
    )
    if not env_info["available"]:
        console.print("\n[yellow]Recommended lightweight installers:[/yellow]")
        for hint in env_info["install_hints"]:
            console.print(f"  - {hint['engine']} ({hint['size']}): {hint['command']}")


@tex_group.command("install")
@click.option(
    "--engine",
    required=True,
    type=click.Choice(["tectonic", "tinytex"]),
    help="Lightweight TeX engine to install (tectonic ~30 MB or tinytex ~150 MB).",
)
@click.option("--dry-run", is_flag=True, help="Print the official installer command without executing.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def tex_install(engine: str, dry_run: bool, as_json: bool) -> None:
    """Install Tectonic (~30 MB) or TinyTeX (~150 MB) via official installers."""
    import subprocess

    cmd = get_tex_install_command(engine)
    if dry_run:
        payload = {
            "engine": engine,
            "command": cmd,
            "dry_run": True,
            "executed": False,
        }
        if as_json:
            _emit_json(payload)
            return
        console.print(f"[cyan]Dry-run ({engine}):[/cyan] {cmd}")
        return

    console.print(f"[bold]Installing {engine}...[/bold]\n  $ {cmd}")
    proc = subprocess.run(["sh", "-c", cmd], timeout=600, check=False)
    status = discover_tex_environment()
    payload = {
        "engine": engine,
        "command": cmd,
        "dry_run": False,
        "executed": True,
        "returncode": proc.returncode,
        "tex_status": status,
    }
    if as_json:
        _emit_json(payload)
        return
    if proc.returncode == 0 and status["available"]:
        console.print(
            f"[green]Installed {engine} successfully![/green] Preferred engine: [bold]{status['preferred_engine']}[/bold]"
        )
    else:
        raise click.ClickException(
            f"Installer exited with code {proc.returncode}. Run 'paperops tex doctor' to inspect."
        )




# --- Section subcommand ---


@main.group()
def section() -> None:
    """Track per-section manual review status."""


@section.command("set")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--file", "rel_file", required=True, help="Relative .tex file path.")
@click.option(
    "--status",
    required=True,
    type=click.Choice(["unreviewed", "in_progress", "verified"]),
)
@click.option("--title", default=None, help="Optional section display title.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def section_set(
    repo_ref: str | None,
    rel_file: str,
    status: str,
    title: str | None,
    as_json: bool,
) -> None:
    """Set review status for a paper section."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    state = store.update_section_status(
        repo_id=repo.id,
        file=rel_file,
        status=status,  # type: ignore[arg-type]
        title=title,
    )
    if as_json:
        _emit_json(state)
        return
    console.print(f"[green]Section updated:[/green] {state.file} -> {state.status}")




@main.command()
@click.option("--host", default="127.0.0.1", show_default=True, help="Bind host.")
@click.option("--port", type=int, default=8789, show_default=True, help="Bind port.")
@click.option("--reload", is_flag=True, help="Enable auto-reload for development.")
@click.option(
    "--server-mode",
    is_flag=True,
    default=False,
    help="Enable multi-user lab server mode (mandatory auth, invite links, RBAC, and workspace sandbox).",
)
@click.option(
    "--workspace-root",
    default=None,
    help="Restrict server-mode paper repositories to this directory (defaults to <data_dir>/workspaces).",
)
@click.option(
    "--allow-makefile",
    is_flag=True,
    default=False,
    help="Allow Makefile compilation (and owner/admin Makefile edits) in --server-mode for trusted lab servers.",
)
def serve(
    host: str,
    port: int,
    reload: bool,
    server_mode: bool,
    workspace_root: str | None,
    allow_makefile: bool,
) -> None:
    """Start the PaperOps web workbench and REST/WebSocket API server."""
    import os

    if server_mode:
        os.environ["PAPEROPS_SERVER_MODE"] = "1"
    if workspace_root:
        os.environ["PAPEROPS_WORKSPACE_ROOT"] = str(Path(workspace_root).expanduser().resolve())
    if allow_makefile:
        os.environ["PAPEROPS_ALLOW_MAKEFILE"] = "1"
    mode_tag = " [multi-user server mode]" if server_mode else ""
    console.print(
        f"[bold green]PaperOps[/bold green]{mode_tag} serving at http://{host}:{port}"
    )
    uvicorn.run(
        "paperops.api:app",
        host=host,
        port=port,
        reload=reload,
        log_level="info",
    )


