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

from . import __version__
from .latex_compiler import (
    compile_repo,
    discover_tex_environment,
    get_tex_install_command,
)
from .models import Issue, PREditHunk, PROption, PRProposal, PaperRepo, ReviewComment
from .patcher import (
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
from .rules import (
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
from .store import PaperOpsStore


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
    from .templates import (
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
        from .auditors import run_all_audits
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


# --- Issue subcommands ---


@main.group()
def issue() -> None:
    """Manage paper review issues."""


@issue.command("list")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--source", default=None, help="Filter by source (audit|advisor|pc|de_ai|bib|anon).")
@click.option("--severity", default=None, help="Filter by severity (critical|major|minor|style).")
@click.option("--status", default=None, help="Filter by status (open|pr_ready|resolved|rejected|dismissed).")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def issue_list(
    repo_ref: str | None,
    source: str | None,
    severity: str | None,
    status: str | None,
    as_json: bool,
) -> None:
    """List issues for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    issues = store.list_issues(
        repo.id, source=source, severity=severity, status=status
    )
    if as_json:
        _emit_json(issues)
        return
    table = Table(title=f"Issues — {repo.name} ({len(issues)})")
    table.add_column("ID", style="cyan")
    table.add_column("Sev")
    table.add_column("Src")
    table.add_column("Status")
    table.add_column("Location")
    table.add_column("Title")
    for iss in issues:
        table.add_row(
            iss.id,
            iss.severity,
            iss.source,
            iss.status,
            f"{iss.file}:{iss.line_start}",
            iss.title,
        )
    console.print(table)


@issue.command("add")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--file", "rel_file", required=True, help="Relative path to file in repo.")
@click.option("--line-start", type=int, default=1, show_default=True)
@click.option("--line-end", type=int, default=None)
@click.option(
    "--source",
    type=click.Choice(["audit", "advisor", "pc", "de_ai", "bib", "anon", "user", "external"]),
    default="advisor",
    show_default=True,
)
@click.option(
    "--severity",
    type=click.Choice(["critical", "major", "minor", "style"]),
    default="major",
    show_default=True,
)
@click.option("--rule-id", default="", help="Optional originating rule ID.")
@click.option("--title", required=True, help="Short actionable issue title.")
@click.option("--rationale", default="", help="Detailed rationale.")
@click.option("--snippet", default="", help="Relevant verbatim LaTeX snippet.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def issue_add(
    repo_ref: str | None,
    rel_file: str,
    line_start: int,
    line_end: int | None,
    source: str,
    severity: str,
    rule_id: str,
    title: str,
    rationale: str,
    snippet: str,
    as_json: bool,
) -> None:
    """Create a structured review issue."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    if source != "user":
        store.touch_working_watcher(repo.id)
    created = store.create_issue(
        Issue(
            repo_id=repo.id,
            file=rel_file,
            line_start=line_start,
            line_end=line_end or line_start,
            source=source,  # type: ignore[arg-type]
            severity=severity,  # type: ignore[arg-type]
            rule_id=rule_id,
            title=title,
            rationale=rationale,
            snippet=snippet,
        )
    )
    if as_json:
        _emit_json(created)
        return
    console.print(f"[green]Created issue[/green] {created.id}: {created.title}")


@issue.command("dismiss")
@click.argument("issue_id")
@click.option(
    "--status",
    type=click.Choice(["dismissed", "resolved", "rejected", "open"]),
    default="dismissed",
    show_default=True,
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def issue_dismiss(issue_id: str, status: str, as_json: bool) -> None:
    """Dismiss (or update status of) an issue."""
    store = PaperOpsStore()
    updated = store.update_issue(issue_id, status=status)
    if updated is None:
        raise click.ClickException(f"Issue not found: {issue_id}")
    if as_json:
        _emit_json(updated)
        return
    console.print(f"[yellow]Updated issue[/yellow] {updated.id} -> {updated.status}")


# --- PR subcommands ---


@main.group()
def pr() -> None:
    """Manage minimal-diff PR proposals."""


@pr.command("list")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--status", default=None, help="Filter by status (open|applied|rejected|reverted).")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_list(repo_ref: str | None, status: str | None, as_json: bool) -> None:
    """List PR proposals for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)
    prs = store.list_prs(repo.id, status=status)
    if as_json:
        _emit_json(prs)
        return
    table = Table(title=f"PR Proposals — {repo.name} ({len(prs)})")
    table.add_column("ID", style="cyan")
    table.add_column("Status")
    table.add_column("Persona")
    table.add_column("Location")
    table.add_column("Options")
    table.add_column("Guard")
    for item in prs:
        guard = (
            f"BLOCKED ({item.protected_lines_hit}L, {item.protected_ratio:.0%})"
            if item.guard_blocked
            else "ok"
        )
        table.add_row(
            item.id,
            item.status,
            item.author_persona,
            f"{item.file}:{item.line_start}-{item.line_end}",
            ",".join(o.label for o in item.options),
            guard,
        )
    console.print(table)


def _build_hunks_from_dicts(
    repo: PaperRepo, raw_hunks: list[dict[str, Any]]
) -> list[PREditHunk]:
    """Validate and convert JSON hunk dicts into PREditHunk objects, auto-extracting original_text if omitted."""
    if not raw_hunks:
        raise click.ClickException("edits list must contain at least one hunk.")
    repo_root = Path(repo.path).expanduser().resolve()
    file_lines_cache: dict[str, list[str]] = {}
    hunks: list[PREditHunk] = []
    for idx, item in enumerate(raw_hunks):
        if not isinstance(item, dict) or not item.get("file"):
            raise click.ClickException(f"Hunk #{idx + 1} is missing required 'file' field.")
        raw_rel = str(item["file"]).strip()
        target = (repo_root / raw_rel).resolve()
        try:
            rel_clean = target.relative_to(repo_root).as_posix()
        except ValueError as exc:
            raise click.ClickException(
                f"Hunk #{idx + 1} path escapes repo root: {raw_rel}"
            ) from exc
        if not target.is_file():
            raise click.ClickException(f"Hunk #{idx + 1} target file not found: {rel_clean}")
        l_start = max(1, int(item.get("line_start") or 1))
        orig = item.get("original_text")
        if orig is None or orig == "":
            if rel_clean not in file_lines_cache:
                file_lines_cache[rel_clean] = target.read_text(encoding="utf-8").splitlines()
            lines = file_lines_cache[rel_clean]
            l_end = max(l_start, int(item.get("line_end") or l_start))
            s = min(l_start, max(1, len(lines)))
            e = min(len(lines), max(s, l_end))
            orig = "\n".join(lines[s - 1 : e])
        else:
            orig = str(orig)
            l_end = max(
                l_start,
                int(item.get("line_end") or (l_start + max(0, orig.count("\n")))),
            )
        prop = str(item.get("proposed_text", ""))
        hunks.append(
            PREditHunk(
                file=rel_clean,
                line_start=l_start,
                line_end=l_end,
                original_text=orig,
                proposed_text=prop,
                unified_diff=compute_unified_diff(rel_clean, orig, prop),
            )
        )
    return hunks


@pr.command("create")
@click.option("--repo", "repo_ref", default=None, help="Repository ID or name.")
@click.option("--issue-id", default=None, help="Optional linked issue ID.")
@click.option("--file", "rel_file", default=None, help="Relative file path in repo (optional when --edits-file/--edits-json is used).")
@click.option("--line-start", type=int, default=1, show_default=True)
@click.option("--line-end", type=int, default=None)
@click.option("--persona", default="agent", show_default=True, help="Author persona (advisor|pc|de_ai|agent).")
@click.option("--original", default=None, help="Verbatim original text in target file.")
@click.option("--original-file", type=click.Path(exists=True), default=None, help="Read original text from file.")
@click.option("--plan-a", default=None, help="Proposed text for Plan A.")
@click.option("--plan-a-file", type=click.Path(exists=True), default=None, help="Read Plan A text from file.")
@click.option("--plan-a-title", default="Plan A (Minimal Diff)", show_default=True)
@click.option("--plan-a-summary", default="", help="Summary for Plan A.")
@click.option("--plan-b", default=None, help="Optional proposed text for Plan B.")
@click.option("--plan-b-file", type=click.Path(exists=True), default=None, help="Read Plan B text from file.")
@click.option("--plan-b-title", default="Plan B (Alternative)", show_default=True)
@click.option("--plan-b-summary", default="", help="Summary for Plan B.")
@click.option(
    "--edits-file",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    default=None,
    help='JSON file with multi-hunk edits: either [{"file":...,"line_start":...,"original_text":...,"proposed_text":...}] or {"plan_a":[...],"plan_b":[...]}.',
)
@click.option(
    "--edits-json",
    default=None,
    help="Inline JSON string for multi-hunk edits (same schema as --edits-file).",
)
@click.option("--selected", type=click.Choice(["A", "B"]), default="A", show_default=True)
@click.option(
    "--supersedes",
    "supersedes_raw",
    multiple=True,
    help="Old open PR ID(s) to auto-close as superseded (repeatable or comma-separated).",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_create(
    repo_ref: str | None,
    issue_id: str | None,
    rel_file: str | None,
    line_start: int,
    line_end: int | None,
    persona: str,
    original: str | None,
    original_file: str | None,
    plan_a: str | None,
    plan_a_file: str | None,
    plan_a_title: str,
    plan_a_summary: str,
    plan_b: str | None,
    plan_b_file: str | None,
    plan_b_title: str,
    plan_b_summary: str,
    edits_file: Path | None,
    edits_json: str | None,
    selected: str,
    supersedes_raw: tuple[str, ...],
    as_json: bool,
) -> None:
    """Create a minimal-diff PR proposal (single-hunk or multi-file multi-hunk, Plan A and optional Plan B)."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_ref)

    options: list[PROption] = []
    if edits_file is not None or edits_json is not None:
        raw_str = (
            edits_file.read_text(encoding="utf-8")
            if edits_file is not None
            else (edits_json or "")
        )
        try:
            parsed = json.loads(raw_str)
        except ValueError as exc:
            raise click.ClickException(f"Invalid edits JSON: {exc}") from exc

        if isinstance(parsed, list):
            plan_a_raw = parsed
            plan_b_raw = None
        elif isinstance(parsed, dict):
            plan_a_raw = parsed.get("plan_a") or parsed.get("A") or parsed.get("edits")
            plan_b_raw = parsed.get("plan_b") or parsed.get("B")
        else:
            raise click.ClickException("edits JSON must be a list of hunks or an object with plan_a/plan_b.")

        if not isinstance(plan_a_raw, list) or not plan_a_raw:
            raise click.ClickException("edits JSON must provide a non-empty list of hunks for Plan A.")

        hunks_a = _build_hunks_from_dicts(repo, plan_a_raw)
        options.append(
            PROption(
                label="A",
                title=plan_a_title,
                summary=plan_a_summary,
                original_text=hunks_a[0].original_text,
                proposed_text=hunks_a[0].proposed_text,
                unified_diff="\n".join(h.unified_diff for h in hunks_a if h.unified_diff),
                edits=hunks_a,
            )
        )
        if isinstance(plan_b_raw, list) and plan_b_raw:
            hunks_b = _build_hunks_from_dicts(repo, plan_b_raw)
            options.append(
                PROption(
                    label="B",
                    title=plan_b_title,
                    summary=plan_b_summary,
                    original_text=hunks_b[0].original_text,
                    proposed_text=hunks_b[0].proposed_text,
                    unified_diff="\n".join(h.unified_diff for h in hunks_b if h.unified_diff),
                    edits=hunks_b,
                )
            )
        primary_file = rel_file or hunks_a[0].file
        primary_start = hunks_a[0].line_start
        primary_end = hunks_a[0].line_end
    else:
        if not rel_file:
            raise click.ClickException("Provide --file (or --edits-file / --edits-json for multi-hunk PRs).")
        orig_text = _read_text_arg(original, original_file, "original")
        prop_a = _read_text_arg(plan_a, plan_a_file, "plan-a")

        options.append(
            PROption(
                label="A",
                title=plan_a_title,
                summary=plan_a_summary,
                original_text=orig_text,
                proposed_text=prop_a,
                unified_diff=compute_unified_diff(rel_file, orig_text, prop_a),
            )
        )

        if plan_b is not None or plan_b_file is not None:
            prop_b = _read_text_arg(plan_b, plan_b_file, "plan-b")
            options.append(
                PROption(
                    label="B",
                    title=plan_b_title,
                    summary=plan_b_summary,
                    original_text=orig_text,
                    proposed_text=prop_b,
                    unified_diff=compute_unified_diff(rel_file, orig_text, prop_b),
                )
            )
        primary_file = rel_file
        primary_start = line_start
        primary_end = line_end or (line_start + max(0, orig_text.count("\n")))

    chosen = next((o for o in options if o.label == selected), options[0])
    draft_pr = PRProposal(
        repo_id=repo.id,
        issue_id=issue_id,
        file=primary_file,
        line_start=primary_start,
        line_end=max(primary_start, primary_end),
        author_persona=persona,
        options=options,
        selected_option=chosen.label,
    )
    hit, ratio, blocked = evaluate_multi_hunk_protection(
        repo=repo,
        hunks=get_option_hunks(draft_pr, chosen),
    )

    store.touch_working_watcher(repo.id)
    created = store.create_pr(
        draft_pr.model_copy(
            update={
                "protected_lines_hit": hit,
                "protected_ratio": ratio,
                "guard_blocked": blocked,
            }
        )
    )
    superseded = (
        store.supersede_prs(repo.id, created.id, list(supersedes_raw))
        if supersedes_raw
        else []
    )
    refreshed = store.get_pr(created.id) or created
    if as_json:
        _emit_json(refreshed)
        return
    sup_note = f", superseded={len(superseded)}" if superseded else ""
    hunk_count = len(get_option_hunks(refreshed, chosen))
    hunk_note = f", hunks={hunk_count}" if hunk_count > 1 else ""
    console.print(
        f"[green]Created PR[/green] {refreshed.id} ({len(refreshed.options)} option(s){hunk_note}, guard_blocked={refreshed.guard_blocked}{sup_note})"
    )


@pr.command("apply")
@click.argument("pr_id")
@click.option("--option", "option_label", type=click.Choice(["A", "B"]), default=None)
@click.option("--override-text", default=None, help="Optional tweaked replacement text instead of the option's proposed_text.")
@click.option(
    "--override-edits",
    default=None,
    help="Optional JSON array (or @path/to/file.json) of per-hunk replacement texts for multi-hunk PRs.",
)
@click.option("--force", is_flag=True, help="Override Advisor Protected-Lines guard.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_apply(
    pr_id: str,
    option_label: str | None,
    override_text: str | None,
    override_edits: str | None,
    force: bool,
    as_json: bool,
) -> None:
    """Apply a PR proposal atomically with exact reverse-hunk Undo support."""
    store = PaperOpsStore()
    proposal = store.get_pr(pr_id)
    if proposal is None:
        raise click.ClickException(f"PR not found: {pr_id}")
    repo = store.get_repo(proposal.repo_id)
    if repo is None:
        raise click.ClickException(f"Repo not found: {proposal.repo_id}")

    parsed_override_edits: list[str] | None = None
    if override_edits is not None:
        raw_oe = override_edits.strip()
        if raw_oe.startswith("@"):
            raw_oe = Path(raw_oe[1:]).read_text(encoding="utf-8")
        try:
            loaded = json.loads(raw_oe)
        except ValueError as exc:
            raise click.ClickException(f"Invalid --override-edits JSON: {exc}") from exc
        if not isinstance(loaded, list) or not all(isinstance(x, str) for x in loaded):
            raise click.ClickException("--override-edits must be a JSON array of strings.")
        parsed_override_edits = loaded

    try:
        updated = apply_pr(
            store=store,
            repo=repo,
            pr_id=pr_id,
            option_label=option_label,  # type: ignore[arg-type]
            force=force,
            override_text=override_text,
            override_edits=parsed_override_edits,
        )
    except (GuardBlockedError, PatchConflictError, PatchNotFoundError) as exc:
        raise click.ClickException(str(exc)) from exc

    chosen_opt = next(
        (o for o in updated.options if o.label == updated.selected_option),
        updated.options[0] if updated.options else None,
    )
    pr_title = chosen_opt.title if chosen_opt else f"PR {updated.id}"
    hunks = get_option_hunks(updated, chosen_opt) if chosen_opt else []
    touched_files = list(dict.fromkeys(h.file for h in hunks)) or [updated.file]
    if parsed_override_edits is not None and hunks:
        was_overridden = any(
            parsed_override_edits[i] != h.proposed_text
            for i, h in enumerate(hunks)
            if i < len(parsed_override_edits)
        )
        effective_diff: str | None = "\n".join(
            compute_unified_diff(h.file, h.original_text, parsed_override_edits[i])
            for i, h in enumerate(hunks)
            if i < len(parsed_override_edits)
        )
    else:
        was_overridden = (
            override_text is not None
            and chosen_opt is not None
            and override_text != chosen_opt.proposed_text
        )
        effective_diff = (
            compute_unified_diff(updated.file, chosen_opt.original_text, override_text or "")
            if was_overridden and chosen_opt is not None
            else (chosen_opt.unified_diff if chosen_opt else None)
        )
    record_change_receipt(
        store=store,
        repo=repo,
        summary=(
            f"已微调并应用 Plan {updated.selected_option}: {pr_title}"
            if was_overridden
            else f"已应用 Plan {updated.selected_option}: {pr_title}"
        ),
        files_changed=touched_files,
        issue_id=updated.issue_id,
        pr_id=updated.id,
        author="user",
        diff_text=effective_diff,
        resolve_issue=True,
    )

    if as_json:
        _emit_json(updated)
        return
    console.print(
        f"[green]Applied PR[/green] {updated.id} (option {updated.selected_option}) to {', '.join(touched_files)}"
    )


@pr.command("reject")
@click.argument("pr_id")
@click.option("--reason", default="", help="Reason for rejecting this PR.")
@click.option("--distill/--no-distill", default=False, help="Distill rejection reason into a proposed StyleRule.")
@click.option("--save-rule", is_flag=True, help="Persist distilled rule directly into private profile.")
@click.option("--scope", type=click.Choice(["personal", "advisor"]), default="personal", show_default=True)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_reject(
    pr_id: str,
    reason: str,
    distill: bool,
    save_rule: bool,
    scope: str,
    as_json: bool,
) -> None:
    """Reject a PR proposal and optionally distill the feedback into a StyleRule."""
    store = PaperOpsStore()
    proposal = store.get_pr(pr_id)
    if proposal is None:
        raise click.ClickException(f"PR not found: {pr_id}")

    updated = store.update_pr(pr_id, status="rejected", reject_reason=reason)
    if proposal.issue_id:
        store.update_issue(proposal.issue_id, status="open")

    proposed_rule = None
    if distill and reason.strip():
        from .distiller import distill_from_rejection

        snippet = proposal.options[0].proposed_text if proposal.options else ""
        proposed_rule = distill_from_rejection(reason=reason, snippet=snippet, scope=scope)
        if save_rule:
            upsert_rule(proposed_rule)

    if as_json:
        _emit_json({"pr": updated, "proposed_rule": proposed_rule})
        return
    console.print(f"[yellow]Rejected PR[/yellow] {pr_id}")
    if proposed_rule:
        console.print(
            f"  Distilled rule [{proposed_rule.scope}/{proposed_rule.category}]: {proposed_rule.pattern}"
        )


@pr.command("revert")
@click.argument("pr_id")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def pr_revert(pr_id: str, as_json: bool) -> None:
    """Revert an applied PR via exact reverse-hunk replacement without touching other manual edits."""
    store = PaperOpsStore()
    proposal = store.get_pr(pr_id)
    if proposal is None:
        raise click.ClickException(f"PR not found: {pr_id}")
    repo = store.get_repo(proposal.repo_id)
    if repo is None:
        raise click.ClickException(f"Repo not found: {proposal.repo_id}")

    try:
        updated = revert_pr(store=store, repo=repo, pr_id=pr_id)
    except (PatchConflictError, PatchNotFoundError) as exc:
        raise click.ClickException(str(exc)) from exc

    if as_json:
        _emit_json(updated)
        return
    console.print(f"[cyan]Reverted PR[/cyan] {updated.id} ({updated.file} restored)")


# --- Change Receipt subcommands ---


@main.group("change")
def change_group() -> None:
    """Record and inspect verifiable Change Receipts for applied edits."""


@change_group.command("record")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--summary", required=True, help="Concise summary of the applied change.")
@click.option("--issue-id", default=None, help="Optional linked Issue ID.")
@click.option("--pr-id", default=None, help="Optional linked PR ID.")
@click.option(
    "--author",
    type=click.Choice(["agent", "user"]),
    default="agent",
    show_default=True,
)
@click.option(
    "--files",
    "files_raw",
    multiple=True,
    help="Modified repo-relative file(s), comma-separated or repeatable.",
)
@click.option(
    "--before-img",
    "before_imgs",
    multiple=True,
    help="Before preview image path (repeatable).",
)
@click.option(
    "--after-img",
    "after_imgs",
    multiple=True,
    help="After preview image path (repeatable).",
)
@click.option("--diff-text", default=None, help="Optional unified diff text.")
@click.option(
    "--no-resolve",
    is_flag=True,
    help="Do not automatically mark the linked Issue as resolved.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def change_record(
    repo_arg: str | None,
    repo_opt: str | None,
    summary: str,
    issue_id: str | None,
    pr_id: str | None,
    author: str,
    files_raw: tuple[str, ...],
    before_imgs: tuple[str, ...],
    after_imgs: tuple[str, ...],
    diff_text: str | None,
    no_resolve: bool,
    as_json: bool,
) -> None:
    """Record a Change Receipt (files, optional Before/After images, diff, and Undo backup)."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    files_list: list[str] = []
    for entry in files_raw:
        for part in entry.split(","):
            cleaned = part.strip()
            if cleaned:
                files_list.append(cleaned)

    try:
        store.touch_working_watcher(repo.id)
        receipt = record_change_receipt(
            store=store,
            repo=repo,
            summary=summary,
            files_changed=files_list,
            issue_id=issue_id,
            pr_id=pr_id,
            author=author,  # type: ignore[arg-type]
            before_images=list(before_imgs),
            after_images=list(after_imgs),
            diff_text=diff_text,
            resolve_issue=not no_resolve,
        )
    except (PatchConflictError, ValueError) as exc:
        raise click.ClickException(str(exc)) from exc

    if as_json:
        _emit_json(receipt)
        return
    console.print(
        f"[green]Recorded change receipt[/green] {receipt.id}: {receipt.summary} "
        f"(files={len(receipt.files_changed)}, can_revert={receipt.can_revert})"
    )


@change_group.command("list")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--issue-id", default=None, help="Filter by linked Issue ID.")
@click.option(
    "--status",
    type=click.Choice(["applied", "reverted"]),
    default=None,
    help="Filter by receipt status.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def change_list(
    repo_arg: str | None,
    repo_opt: str | None,
    issue_id: str | None,
    status: str | None,
    as_json: bool,
) -> None:
    """List recorded Change Receipts for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    receipts = store.list_change_receipts(
        repo_id=repo.id, issue_id=issue_id, status=status
    )
    if as_json:
        _emit_json(receipts)
        return
    table = Table(title=f"Change Receipts — {repo.name} ({len(receipts)})")
    table.add_column("ID", style="cyan")
    table.add_column("Status")
    table.add_column("Author")
    table.add_column("Issue")
    table.add_column("Files")
    table.add_column("Summary")
    for c in receipts:
        table.add_row(
            c.id,
            c.status,
            c.author,
            c.issue_id or "-",
            ", ".join(c.files_changed) or "-",
            c.summary[:80],
        )
    console.print(table)


# --- Comment & Inbox subcommands ---


@main.group()
def comment() -> None:
    """Manage GitHub-style comments on Issues and PR proposals."""


@comment.command("list")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option(
    "--target-type",
    type=click.Choice(["issue", "pr"]),
    default=None,
    help="Filter by target type (issue|pr).",
)
@click.option("--target-id", default=None, help="Filter by target Issue/PR ID.")
@click.option("--pending", "pending_only", is_flag=True, help="Only show pending comments awaiting reply.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def comment_list(
    repo_arg: str | None,
    repo_opt: str | None,
    target_type: str | None,
    target_id: str | None,
    pending_only: bool,
    as_json: bool,
) -> None:
    """List comments for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    items = store.list_comments(
        repo_id=repo.id,
        target_type=target_type,
        target_id=target_id,
        status="pending" if pending_only else None,
    )
    if as_json:
        _emit_json(items)
        return
    table = Table(title=f"Comments — {repo.name} ({len(items)})")
    table.add_column("ID", style="cyan")
    table.add_column("Target")
    table.add_column("Author")
    table.add_column("Kind")
    table.add_column("Status")
    table.add_column("Body")
    for c in items:
        table.add_row(
            c.id,
            f"{c.target_type}:{c.target_id}",
            c.author,
            c.kind,
            c.status,
            c.body[:80],
        )
    console.print(table)


@comment.command("add")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option(
    "--target-type",
    required=True,
    type=click.Choice(["issue", "pr"]),
    help="Target type (issue|pr).",
)
@click.option("--target-id", required=True, help="Target Issue or PR ID.")
@click.option("--body", required=True, help="Comment body (Chinese recommended for reviews/replies).")
@click.option(
    "--author",
    type=click.Choice(["user", "agent", "advisor"]),
    default="user",
    show_default=True,
)
@click.option(
    "--kind",
    type=click.Choice(["comment", "reply", "request_pr", "request_changes", "decision"]),
    default="comment",
    show_default=True,
)
@click.option("--author-id", default=None, help="Optional participant handle (e.g. claude, gemini, advisor-zhang).")
@click.option("--author-name", default=None, help="Optional display name shown in the comment header.")
@click.option("--mention", "mentions", multiple=True, help="Explicit @mention handle(s) to notify (repeatable).")
@click.option("--linked-pr-id", default=None, help="Optional PR ID created in response to this comment.")
@click.option("--resolve-comment-id", default=None, help="Mark an existing pending comment ID as answered.")
@click.option(
    "--attach",
    "attachments",
    multiple=True,
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    help="Attach local preview image(s) (.png/.jpg/.webp/.gif/.svg) inline in the comment body.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def comment_add(
    repo_arg: str | None,
    repo_opt: str | None,
    target_type: str,
    target_id: str,
    body: str,
    author: str,
    kind: str,
    author_id: str | None,
    author_name: str | None,
    mentions: tuple[str, ...],
    linked_pr_id: str | None,
    resolve_comment_id: str | None,
    attachments: tuple[Path, ...],
    as_json: bool,
) -> None:
    """Add a comment or Agent reply to an Issue or PR."""
    from .routers.deps import parse_mentions

    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)

    if target_type == "issue":
        target = store.get_issue(target_id)
    else:
        target = store.get_pr(target_id)
    if target is None or target.repo_id != repo.id:
        raise click.ClickException(f"Target {target_type} not found in {repo.name}: {target_id}")

    final_body = body.strip()
    for attach_path in attachments:
        try:
            url = save_attachment(store.data_dir, str(attach_path))
        except ValueError as exc:
            raise click.ClickException(str(exc)) from exc
        final_body += f"\n\n![{attach_path.stem}]({url})"

    merged_mentions = parse_mentions(final_body, list(mentions))
    resolved_author_id = author_id.strip().lstrip("@").lower() if author_id else None
    resolved_author_name = (
        author_name.strip()
        if author_name and author_name.strip()
        else (resolved_author_id if resolved_author_id else None)
    )

    has_agent_mention = any(m != "me" for m in merged_mentions)
    status = (
        "pending"
        if author == "user" and (kind in ("request_pr", "request_changes") or has_agent_mention)
        else ("answered" if kind == "reply" else "open")
    )
    if author == "agent":
        store.touch_working_watcher(repo.id, agent_handle=resolved_author_id)
    created = store.create_comment(
        ReviewComment(
            repo_id=repo.id,
            target_type=target_type,  # type: ignore[arg-type]
            target_id=target_id,
            author=author,  # type: ignore[arg-type]
            author_id=resolved_author_id,
            author_name=resolved_author_name,
            mentions=merged_mentions,
            kind=kind,  # type: ignore[arg-type]
            body=final_body,
            status=status,  # type: ignore[arg-type]
            linked_pr_id=linked_pr_id,
        ),
        resolve_comment_id=resolve_comment_id,
    )
    if as_json:
        _emit_json(created)
        return
    resolved_note = f" (resolved {resolve_comment_id})" if resolve_comment_id else ""
    console.print(
        f"[green]Added comment[/green] {created.id} on {target_type}:{target_id}{resolved_note}"
    )


@main.command("inbox")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def inbox_cmd(repo_arg: str | None, repo_opt: str | None, as_json: bool) -> None:
    """Show all pending user comments enriched with target Issue/PR metadata."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    store.touch_working_watcher(repo.id)
    pending = store.list_comments(repo_id=repo.id, status="pending")
    pending_reviews = store.list_review_requests(repo_id=repo.id, status="pending")
    settings = load_settings()

    policy_guidance = get_edit_policy_guidance(settings.agent_edit_policy)
    enriched: list[dict[str, Any]] = []
    for c in pending:
        intent_meta = get_comment_intent_guidance(c.kind, settings.agent_edit_policy)
        item: dict[str, Any] = {
            "comment": c.model_dump(mode="json"),
            "target": None,
            "review_language": settings.review_language,
            "agent_edit_policy": settings.agent_edit_policy,
            "policy_guidance": policy_guidance,
            "intent": intent_meta["intent"],
            "intent_guidance": intent_meta["intent_guidance"],
        }
        if c.target_type == "issue":
            iss = store.get_issue(c.target_id)
            if iss:
                item["target"] = iss.model_dump(mode="json")
        else:
            proposal = store.get_pr(c.target_id)
            if proposal:
                item["target"] = proposal.model_dump(mode="json")
        enriched.append(item)

    for req in pending_reviews:
        from .personas import resolve_persona_prompts

        req_dict = req.model_dump(mode="json")
        req_dict["persona_prompts"] = resolve_persona_prompts(
            req.personas, repo_path=repo.path
        )
        enriched.append(
            {
                "kind": "review_request",
                "review_request": req_dict,
                "persona_prompts": req_dict["persona_prompts"],
                "review_language": settings.review_language,
                "agent_edit_policy": settings.agent_edit_policy,
                "policy_guidance": policy_guidance,
            }
        )

    if as_json:
        _emit_json(enriched)
        return

    if not pending and not pending_reviews:
        console.print(
            f"[green]Inbox clean for {repo.name}[/green] — no pending comments or review requests "
            f"(policy={settings.agent_edit_policy})."
        )
        return

    console.print(
        f"[bold]Agent Edit Policy:[/bold] {settings.agent_edit_policy} — {policy_guidance}"
    )

    if pending:
        table = Table(title=f"Pending Comments — {repo.name} ({len(pending)})")
        table.add_column("Comment ID", style="cyan")
        table.add_column("Target")
        table.add_column("Kind")
        table.add_column("Intent")
        table.add_column("File:Line")
        table.add_column("Comment")
        for entry in enriched:
            if "comment" not in entry:
                continue
            c = entry["comment"]
            t = entry["target"] or {}
            loc = f"{t.get('file', '?')}:{t.get('line_start', '?')}" if t else "-"
            table.add_row(
                c["id"],
                f"{c['target_type']}:{c['target_id']}",
                c["kind"],
                entry.get("intent", "discuss_only"),
                loc,
                c["body"][:80],
            )
        console.print(table)

    if pending_reviews:
        rtable = Table(title=f"Pending Review Requests — {repo.name} ({len(pending_reviews)})")
        rtable.add_column("Request ID", style="magenta")
        rtable.add_column("Scope")
        rtable.add_column("Personas")
        rtable.add_column("Focus Note")
        for req in pending_reviews:
            rtable.add_row(
                req.id,
                req.scope,
                ", ".join(req.personas),
                req.focus_note[:80] or "-",
            )
        console.print(rtable)


@main.group("review")
def review_group() -> None:
    """Manage AI Deep Review requests queued from the Web Workbench."""


@review_group.command("list")
@click.argument("repo_arg", required=False, default=None)
@click.option("--repo", "repo_opt", default=None, help="Repository ID or name.")
@click.option("--pending", "pending_only", is_flag=True, help="Show only pending review requests.")
@click.option(
    "--status",
    type=click.Choice(["pending", "completed", "cancelled"]),
    default=None,
    help="Filter by status.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def review_list(
    repo_arg: str | None,
    repo_opt: str | None,
    pending_only: bool,
    status: str | None,
    as_json: bool,
) -> None:
    """List AI Deep Review requests for a repository."""
    store = PaperOpsStore()
    repo = _resolve_repo(store, repo_opt or repo_arg)
    eff_status = "pending" if pending_only else status
    items = store.list_review_requests(repo.id, status=eff_status)
    if as_json:
        _emit_json(items)
        return
    table = Table(title=f"Review Requests — {repo.name} ({len(items)})")
    table.add_column("ID", style="magenta")
    table.add_column("Status")
    table.add_column("Scope")
    table.add_column("Personas")
    table.add_column("Issues")
    table.add_column("Focus")
    for req in items:
        table.add_row(
            req.id,
            req.status,
            req.scope,
            ",".join(req.personas),
            str(req.issues_created),
            req.focus_note[:60] or "-",
        )
    console.print(table)


@review_group.command("complete")
@click.argument("req_id")
@click.option(
    "--issues-created",
    type=int,
    default=0,
    show_default=True,
    help="Number of high-signal issues filed during this review.",
)
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def review_complete(req_id: str, issues_created: int, as_json: bool) -> None:
    """Mark a pending AI Deep Review request as completed."""
    store = PaperOpsStore()
    updated = store.update_review_request(
        req_id, status="completed", issues_created=issues_created
    )
    if updated is not None:
        store.touch_working_watcher(updated.repo_id)
    if updated is None:
        raise click.ClickException(f"Review request not found: {req_id}")
    if as_json:
        _emit_json(updated)
        return
    console.print(
        f"[green]Completed review request[/green] {updated.id} (issues_created={updated.issues_created})"
    )


# --- Persona subcommands ---


@main.group("persona")
def persona_group() -> None:
    """Manage pluggable Markdown / SKILL.md-compatible reviewer personas."""


@persona_group.command("list")
@click.option("--repo", "repo_ref", default=None, help="Optional repo ID or name to include repo-shared personas.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def persona_list_cmd(repo_ref: str | None, as_json: bool) -> None:
    """List built-in, personal, and repo-shared reviewer personas."""
    from .personas import list_personas

    repo_path: str | None = None
    if repo_ref:
        store = PaperOpsStore()
        repo = _resolve_repo(store, repo_ref)
        repo_path = repo.path

    items = list_personas(repo_path=repo_path)
    if as_json:
        _emit_json(items)
        return
    table = Table(title=f"Reviewer Personas ({len(items)})")
    table.add_column("ID", style="cyan")
    table.add_column("Scope")
    table.add_column("Enabled")
    table.add_column("Tag")
    table.add_column("Name")
    table.add_column("Origin")
    for p in items:
        table.add_row(
            p.id,
            p.scope,
            "yes" if p.enabled else "no",
            p.source_tag,
            f"{p.name} ({p.name_zh})" if p.name_zh else p.name,
            p.origin,
        )
    console.print(table)


@persona_group.command("import")
@click.argument("file_path", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option(
    "--scope",
    type=click.Choice(["personal", "repo"]),
    default="personal",
    show_default=True,
    help="Target scope (personal ~/.paperops/personas or repo .paperops/personas).",
)
@click.option("--repo", "repo_ref", default=None, help="Repo ID or name (required when --scope repo).")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def persona_import_cmd(
    file_path: Path, scope: str, repo_ref: str | None, as_json: bool
) -> None:
    """Import a SKILL.md, Cursor .mdc, Markdown, or YAML file as a reviewer persona."""
    from .personas import PersonaError, import_persona

    repo_path: str | None = None
    if scope == "repo":
        store = PaperOpsStore()
        repo = _resolve_repo(store, repo_ref)
        repo_path = repo.path

    content = file_path.read_text(encoding="utf-8", errors="replace")
    try:
        saved = import_persona(
            content=content,
            filename=file_path.name,
            scope=scope,  # type: ignore[arg-type]
            repo_path=repo_path,
        )
    except PersonaError as exc:
        raise click.ClickException(str(exc)) from exc

    if as_json:
        _emit_json(saved)
        return
    console.print(
        f"[green]Imported persona[/green] [bold]{saved.id}[/bold] ({saved.name}) into {saved.scope}"
    )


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


# --- Distill command ---


@main.command("distill")
@click.option(
    "--conv-id",
    "conv_ids",
    multiple=True,
    help="Conversation UUID(s) under brain dir (repeatable or comma-separated).",
)
@click.option(
    "--brain-dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Path to local AI agent brain directory (defaults to ~/.gemini/antigravity/brain).",
)
@click.option(
    "--skills-dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Optional local skills directory to scan alongside transcripts.",
)
@click.option("--reason", default=None, help="Distill a single PR rejection reason into a rule.")
@click.option("--snippet", default="", help="Optional LaTeX snippet associated with --reason.")
@click.option(
    "--scope",
    type=click.Choice(["personal", "advisor"]),
    default="personal",
    show_default=True,
)
@click.option("--save/--no-save", default=True, show_default=True, help="Save distilled rules into ~/.paperops/profiles/.")
@click.option("--json", "as_json", is_flag=True, help="Output JSON.")
def distill_cmd(
    conv_ids: tuple[str, ...],
    brain_dir: Path | None,
    skills_dir: Path | None,
    reason: str | None,
    snippet: str,
    scope: str,
    save: bool,
    as_json: bool,
) -> None:
    """Distill personal/advisor taste rules from local transcripts or a rejection comment."""
    try:
        from .distiller import distill_from_rejection, distill_from_transcripts
    except ImportError as exc:
        raise click.ClickException(f"Distiller module not installed: {exc}") from exc

    if reason:
        rule = distill_from_rejection(reason=reason, snippet=snippet, scope=scope)
        if save:
            upsert_rule(rule)
        if as_json:
            _emit_json(rule)
            return
        console.print(
            f"[green]Distilled rule[/green] ({rule.scope}/{rule.category}): `{rule.pattern}` — {rule.description}"
        )
        return

    resolved_brain = brain_dir or (Path.home() / ".gemini" / "antigravity" / "brain")
    resolved_skills = skills_dir
    if resolved_skills is None:
        default_skills = Path.home() / ".gemini" / "config" / "skills"
        if default_skills.is_dir():
            resolved_skills = default_skills

    flat_conv_ids: list[str] = []
    for raw in conv_ids:
        for part in raw.split(","):
            cleaned = part.strip()
            if cleaned:
                flat_conv_ids.append(cleaned)

    personal_rules, advisor_rules = distill_from_transcripts(
        brain_dir=resolved_brain,
        conv_ids=flat_conv_ids,
        skills_dir=resolved_skills,
    )
    if save:
        personal_rules = merge_profile_rules("personal", personal_rules)
        advisor_rules = merge_profile_rules("advisor", advisor_rules)

    payload = {
        "personal_count": len(personal_rules),
        "advisor_count": len(advisor_rules),
        "personal_rules": [r.model_dump(mode="json") for r in personal_rules],
        "advisor_rules": [r.model_dump(mode="json") for r in advisor_rules],
    }
    if as_json:
        _emit_json(payload)
        return
    console.print(
        f"[green]Distilled taste profiles:[/green] "
        f"{len(personal_rules)} personal rule(s), {len(advisor_rules)} advisor rule(s)."
    )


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
    from .mcp_server import run_stdio_server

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
}


@main.command("connect")
@click.argument(
    "client",
    type=click.Choice(
        ["list", "claude-code", "cursor", "codex", "opencode", "antigravity"]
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
        table.add_row("cursor", "MCP stdio", "Add paperops to .cursor/mcp.json")
        table.add_row("codex", "MCP / CLI", r"Configure \[mcp_servers.paperops] or AGENTS.md")
        table.add_row("opencode", "MCP / CLI", "Add paperops local MCP in opencode.json")
        table.add_row("antigravity", "Live Watch + Skill", "paperops connect antigravity --install")
        console.print(table)
        console.print("Run [bold]paperops connect <client>[/bold] for ready-to-paste setup snippets.")
        return

    click.echo(_CONNECT_SNIPPETS[client])
    if client == "antigravity" and install:
        repo_skill = Path(__file__).resolve().parents[2] / "skills" / "paperops" / "SKILL.md"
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
    from .demo import launch_demo, setup_demo_workspace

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


if __name__ == "__main__":
    sys.exit(main())
