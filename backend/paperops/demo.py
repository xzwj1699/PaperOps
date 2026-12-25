"""30-second zero-config interactive demo setup (`paperops demo`) using the bundled synthetic VectorPulse paper."""

from __future__ import annotations

from pathlib import Path
import shutil
import subprocess
import time
import webbrowser

import httpx

from .auditors import run_all_audits
from .latex_compiler import compile_repo
from .models import Issue, PROption, PRProposal, PaperRepo, ReviewComment
from .patcher import compute_unified_diff, evaluate_pr_protection
from .rules import ensure_default_profiles, get_data_dir, load_all_rules
from .store import PaperOpsStore


DEMO_REPO_NAME = "VectorPulse (Demo)"
DEMO_ADVISOR_NAME = "Prof. Advisor"
DEMO_ADVISOR_EMAIL = "advisor@example.edu"
DEMO_AUTHOR_NAME = "Author"
DEMO_AUTHOR_EMAIL = "author@example.edu"

_ADVISOR_PROTECTED_DRAFT_PARA = (
    "Our scheduler overlaps NVMe reads with quantized scoring under load.\n"
    "Each worker keeps a small per-core ring to saturate flash channels."
)
_ADVISOR_PROTECTED_FINAL_PARA = (
    "Our scheduler pipelines asynchronous \\texttt{io\\_uring} reads directly behind "
    "quantized distance evaluation to hide NVMe round-trip latency under concurrent load.\n"
    "Each worker thread maintains a bounded per-core submission ring sized to keep "
    "flash channels saturated without inflating queueing delay."
)


def _demo_assets_dir() -> Path:
    return Path(__file__).resolve().parent / "demo_assets"


def _git(repo_dir: Path, *args: str, author_name: str, author_email: str) -> None:
    env = {
        "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
        "GIT_AUTHOR_NAME": author_name,
        "GIT_AUTHOR_EMAIL": author_email,
        "GIT_COMMITTER_NAME": author_name,
        "GIT_COMMITTER_EMAIL": author_email,
    }
    subprocess.run(
        ["git", *args],
        cwd=str(repo_dir),
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
        check=True,
    )


def _init_demo_git_history(demo_dir: Path) -> None:
    """Create a 2-commit git repo where commit 2 is by Prof. Advisor on sections/2-design.tex:31-32."""
    if not shutil.which("git"):
        return

    design_tex = demo_dir / "sections" / "2-design.tex"
    final_design = design_tex.read_text(encoding="utf-8")

    # Commit 1: Author initial draft (with a rough draft of lines 32-33)
    draft_design = final_design.replace(
        _ADVISOR_PROTECTED_FINAL_PARA,
        _ADVISOR_PROTECTED_DRAFT_PARA,
        1,
    )
    design_tex.write_text(draft_design, encoding="utf-8")

    _git(demo_dir, "init", "-q", author_name=DEMO_AUTHOR_NAME, author_email=DEMO_AUTHOR_EMAIL)
    _git(demo_dir, "add", "-A", author_name=DEMO_AUTHOR_NAME, author_email=DEMO_AUTHOR_EMAIL)
    _git(
        demo_dir,
        "commit",
        "-q",
        "-m",
        "Initial VectorPulse manuscript draft",
        author_name=DEMO_AUTHOR_NAME,
        author_email=DEMO_AUTHOR_EMAIL,
    )

    # Commit 2: Prof. Advisor polishes lines 31-32 in sections/2-design.tex (activates git blame lock!)
    design_tex.write_text(final_design, encoding="utf-8")
    _git(
        demo_dir,
        "add",
        "sections/2-design.tex",
        author_name=DEMO_ADVISOR_NAME,
        author_email=DEMO_ADVISOR_EMAIL,
    )
    _git(
        demo_dir,
        "commit",
        "-q",
        "-m",
        "Polish io_uring pipeline phrasing in Section 2",
        author_name=DEMO_ADVISOR_NAME,
        author_email=DEMO_ADVISOR_EMAIL,
    )


def setup_demo_workspace(
    demo_dir: Path | None = None,
    data_dir: Path | str | None = None,
    reset: bool = False,
) -> dict[str, object]:
    """Copy bundled VectorPulse demo assets, initialize git history, register repo, and seed rich demo data."""
    assets_dir = _demo_assets_dir()
    if not assets_dir.is_dir() or not (assets_dir / "main.tex").is_file():
        raise RuntimeError(f"Bundled demo_assets not found at {assets_dir}")

    resolved_data = get_data_dir(data_dir)
    ensure_default_profiles(resolved_data)
    target_dir = (
        Path(demo_dir).expanduser().resolve()
        if demo_dir is not None
        else (resolved_data / "demo-paper").resolve()
    )

    store = PaperOpsStore(data_dir=resolved_data)
    existing = store.get_repo_by_name_or_id(DEMO_REPO_NAME)
    if existing is not None and reset:
        store.delete_repo(existing.id)
        existing = None

    if reset and target_dir.exists():
        shutil.rmtree(target_dir)

    if not target_dir.exists() or not (target_dir / "main.tex").is_file():
        if target_dir.exists():
            shutil.rmtree(target_dir)
        shutil.copytree(assets_dir, target_dir)
        _init_demo_git_history(target_dir)

    repo = store.create_repo(
        PaperRepo(
            name=DEMO_REPO_NAME,
            path=str(target_dir),
            main_tex="main.tex",
            bib_file="refs.bib",
            venue="OSDI/SOSP",
            advisor_authors=[DEMO_ADVISOR_NAME, DEMO_ADVISOR_EMAIL],
        )
    )

    # Record compiled PDF report (read-only inspection of bundled main.pdf + main.log)
    compile_report = compile_repo(repo, check_only=True, data_dir=resolved_data)
    store.save_compile_report(compile_report)

    # Run deterministic 0-token audit
    rules = load_all_rules(resolved_data)
    raw_findings = run_all_audits(repo, rules, check_dblp=False)
    store.upsert_audit_issues(repo.id, raw_findings)
    store.sync_sections(repo)

    # Mark sections with realistic review progress
    store.update_section_status(repo.id, "sections/1-intro.tex", "in_progress")
    store.update_section_status(repo.id, "sections/2-design.tex", "in_progress")
    store.update_section_status(repo.id, "sections/3-eval.tex", "unreviewed")

    # Seed curated high-signal issues, Plan A/B PRs, and Markdown comment thread (idempotent unless reset)
    existing_issues = store.list_issues(repo.id)
    seeded_titles = {i.title for i in existing_issues}

    intro_orig = (
        "However, storing full-precision vectors alongside multi-layer adjacency lists requires hundreds of gigabytes of DRAM at billion scale, inflating cluster hardware cost.\n"
        "However, off-the-shelf disk-based engines such as DiskANN~\\cite{subramanya2019diskann} and SPANN~\\cite{chen2021spann} issue serialized synchronous reads along each hop of beam search, directly shaping tail latency."
    )
    intro_plan_a = (
        "However, storing full-precision vectors alongside multi-layer adjacency lists requires hundreds of gigabytes of DRAM at billion scale, inflating cluster hardware cost.\n"
        "In contrast, disk-based engines such as DiskANN~\\cite{subramanya2019diskann} and SPANN~\\cite{chen2021spann} issue serialized synchronous reads along each hop of beam search, dominating tail latency."
    )
    intro_plan_b = (
        "Yet storing full-precision vectors and multi-layer adjacency lists requires hundreds of gigabytes of DRAM at billion scale.\n"
        "Disk-based engines such as DiskANN~\\cite{subramanya2019diskann} and SPANN~\\cite{chen2021spann} cut DRAM footprint, but serialize synchronous reads across beam-search hops and inflate P99 latency."
    )

    intro_issue_id: str | None = None
    title_de_ai = "Back-to-back 'However,' pivots & trailing participle tell"
    if title_de_ai not in seeded_titles:
        iss1 = store.create_issue(
            Issue(
                repo_id=repo.id,
                file="sections/1-intro.tex",
                line_start=6,
                line_end=7,
                source="de_ai",
                severity="major",
                title=title_de_ai,
                rationale=(
                    "Lines 6 and 7 both open with `However,`, and line 7 ends with the classic LLM trailing participle "
                    "`directly shaping tail latency`. Replace the second pivot with a concrete contrast (`In contrast,`) "
                    "and use an active systems verb (`dominating tail latency` or `inflating P99 latency`)."
                ),
                snippet=intro_orig,
            )
        )
        intro_issue_id = iss1.id
    else:
        intro_issue_id = next(i.id for i in existing_issues if i.title == title_de_ai)

    title_advisor = "Align headline speedup range with Section 3 numbers & math notation"
    if title_advisor not in seeded_titles:
        store.create_issue(
            Issue(
                repo_id=repo.id,
                file="sections/1-intro.tex",
                line_start=15,
                line_end=15,
                source="advisor",
                severity="major",
                title=title_advisor,
                rationale=(
                    "Line 15 states `by up to 3.4x--6.8x` while Section 3 reports `2.3$\\times$--2.9$\\times$` P99 reduction "
                    "at `95\\% recall@10`. Mixing `up to` with a range (`A--B`) is ambiguous, and ASCII `x` should use LaTeX `$\\times$`."
                ),
                snippet="\\textsc{VectorPulse} reduces P99 query latency by up to 3.4x--6.8x over disk-based baselines while sustaining high recall.",
            )
        )

    title_pc = "Limitations omit offline packing cost and index build overhead"
    if title_pc not in seeded_titles:
        store.create_issue(
            Issue(
                repo_id=repo.id,
                file="sections/3-eval.tex",
                line_start=25,
                line_end=26,
                source="pc",
                severity="major",
                title=title_pc,
                rationale=(
                    "PC reviewers routinely push back when offline locality packing (`Section 2.1`) is evaluated only on query latency. "
                    "Quantify the one-time packing wall-clock time and peak memory on `100M-Emb` alongside the static-snapshot limitation."
                ),
                snippet="Our current prototype focuses on static read-heavy snapshots and does not yet implement online deletes or background compaction.",
            )
        )

    # Seed 2 Plan A/B PR proposals (one normal, one Advisor git-blame protected!)
    existing_prs = store.list_prs(repo.id)
    pr_files = {(p.file, p.line_start) for p in existing_prs}

    intro_pr_id: str | None = None
    if ("sections/1-intro.tex", 6) not in pr_files:
        h1, r1, b1 = evaluate_pr_protection(
            repo, "sections/1-intro.tex", 6, 7, intro_orig, intro_plan_a
        )
        pr1 = store.create_pr(
            PRProposal(
                repo_id=repo.id,
                issue_id=intro_issue_id,
                file="sections/1-intro.tex",
                line_start=6,
                line_end=7,
                author_persona="de_ai",
                options=[
                    PROption(
                        label="A",
                        title="Plan A: Minimal Pivot & Verb Fix (Recommended)",
                        summary="Preserves sentence structure on line 6; replaces the duplicate `However,` with `In contrast,` and tightens `directly shaping` to `dominating`.",
                        original_text=intro_orig,
                        proposed_text=intro_plan_a,
                        unified_diff=compute_unified_diff(
                            "sections/1-intro.tex", intro_orig, intro_plan_a
                        ),
                    ),
                    PROption(
                        label="B",
                        title="Plan B: Tighter Two-Sentence Contrast",
                        summary="Trims 10 words and explicitly highlights the DRAM-vs-P99 tradeoff between HNSW and disk-based indexes.",
                        original_text=intro_orig,
                        proposed_text=intro_plan_b,
                        unified_diff=compute_unified_diff(
                            "sections/1-intro.tex", intro_orig, intro_plan_b
                        ),
                    ),
                ],
                selected_option="A",
                protected_lines_hit=h1,
                protected_ratio=r1,
                guard_blocked=b1,
            )
        )
        intro_pr_id = pr1.id
    else:
        intro_pr_id = next(
            p.id for p in existing_prs if (p.file, p.line_start) == ("sections/1-intro.tex", 6)
        )

    # PR #2 touches Prof. Advisor's commit on sections/2-design.tex:31-32 -> triggers Advisor git blame guard!
    design_orig = (
        "Our scheduler pipelines asynchronous \\texttt{io\\_uring} reads directly behind quantized distance evaluation to hide NVMe round-trip latency under concurrent load.\n"
        "Each worker thread maintains a bounded per-core submission ring sized to keep flash channels saturated without inflating queueing delay."
    )
    design_plan_a = (
        "Our scheduler overlaps asynchronous \\texttt{io\\_uring} disk reads with quantized scoring so flash transfers complete while cores evaluate candidates.\n"
        "Per-core rings cap outstanding requests to keep SSD lanes busy while preventing queue-induced tail spikes."
    )
    design_plan_b = (
        "Our scheduler pipelines asynchronous \\texttt{io\\_uring} reads behind quantized distance evaluation to hide NVMe latency under concurrency.\n"
        "Each worker maintains a bounded per-core submission ring to saturate flash channels without inflating queueing delay."
    )
    if ("sections/2-design.tex", 32) not in pr_files:
        h2, r2, b2 = evaluate_pr_protection(
            repo, "sections/2-design.tex", 32, 33, design_orig, design_plan_a
        )
        store.create_pr(
            PRProposal(
                repo_id=repo.id,
                issue_id=None,
                file="sections/2-design.tex",
                line_start=32,
                line_end=33,
                author_persona="advisor",
                options=[
                    PROption(
                        label="A",
                        title="Plan A: Aggressive Compression (Hits Advisor Lock)",
                        summary="Substantially rewrites lines polished by Prof. Advisor (>35% word diff) — intentionally blocked by the `git blame` protection lock unless overridden.",
                        original_text=design_orig,
                        proposed_text=design_plan_a,
                        unified_diff=compute_unified_diff(
                            "sections/2-design.tex", design_orig, design_plan_a
                        ),
                    ),
                    PROption(
                        label="B",
                        title="Plan B: Light Minimal Polish",
                        summary="Trims 4 redundant words while keeping Prof. Advisor's core phrasing and rhythm intact.",
                        original_text=design_orig,
                        proposed_text=design_plan_b,
                        unified_diff=compute_unified_diff(
                            "sections/2-design.tex", design_orig, design_plan_b
                        ),
                    ),
                ],
                selected_option="A",
                protected_lines_hit=h2,
                protected_ratio=r2,
                guard_blocked=b2,
            )
        )

    # Seed realistic 2-turn Markdown Comment Thread on the Intro Issue
    if intro_issue_id:
        existing_comments = store.list_comments(
            repo.id, target_type="issue", target_id=intro_issue_id
        )
        if not existing_comments:
            user_c = store.create_comment(
                ReviewComment(
                    repo_id=repo.id,
                    target_type="issue",
                    target_id=intro_issue_id,
                    author="user",
                    kind="request_pr",
                    body=(
                        "Keep `However,` on line 6 since it pivots cleanly from HNSW, "
                        "but tighten line 7 and remove `directly shaping tail latency`. Please draft Plan A / B."
                    ),
                    status="answered",
                    linked_pr_id=intro_pr_id,
                )
            )
            store.create_comment(
                ReviewComment(
                    repo_id=repo.id,
                    target_type="issue",
                    target_id=intro_issue_id,
                    author="agent",
                    kind="reply",
                    body=(
                        "Done — I preserved `However,` on line 6 and prepared **Plan A / Plan B** minimal-diff proposals:\n\n"
                        "1. **Plan A (Minimal Fix — Recommended)**: replaces only the second `However,` with `In contrast,` "
                        "and tightens `directly shaping tail latency` to `dominating tail latency`.\n"
                        "2. **Plan B (Tighter Contrast)**: trims 10 words to sharpen the DRAM-vs-P99 tension before introducing `\\textsc{VectorPulse}`.\n\n"
                        "```latex\n"
                        "In contrast, disk-based engines such as DiskANN~\\cite{subramanya2019diskann} and SPANN~\\cite{chen2021spann} "
                        "issue serialized synchronous reads along each hop of beam search, dominating tail latency.\n"
                        "```\n\n"
                        "Click **View Linked PR** above to inspect the diff side-by-side with Page 1."
                    ),
                    status="answered",
                    linked_pr_id=intro_pr_id,
                ),
                resolve_comment_id=user_c.id,
            )

    return {
        "repo": repo,
        "demo_dir": target_dir,
        "compile_report": compile_report,
        "issues_count": len(store.list_issues(repo.id)),
        "prs_count": len(store.list_prs(repo.id)),
    }


def is_server_healthy(host: str, port: int) -> bool:
    try:
        resp = httpx.get(f"http://{host}:{port}/api/health", timeout=1.5)
        return resp.status_code == 200
    except Exception:
        return False


def launch_demo(
    port: int = 8789,
    demo_dir: Path | None = None,
    no_browser: bool = False,
    reset: bool = False,
    data_dir: Path | str | None = None,
) -> dict[str, object]:
    """Prepare the VectorPulse demo repo and ensure the PaperOps workbench server is running."""
    summary = setup_demo_workspace(
        demo_dir=demo_dir, data_dir=data_dir, reset=reset
    )
    host = "127.0.0.1"
    url = f"http://{host}:{port}"

    already_running = is_server_healthy(host, port)
    summary["url"] = url
    summary["already_running"] = already_running

    if not already_running:
        if not no_browser:
            # Open browser slightly after uvicorn starts in foreground
            def _open_later() -> None:
                for _ in range(20):
                    time.sleep(0.25)
                    if is_server_healthy(host, port):
                        webbrowser.open(url)
                        return

            import threading

            threading.Thread(target=_open_later, daemon=True).start()

        import uvicorn

        uvicorn.run(
            "paperops.api:app",
            host=host,
            port=port,
            log_level="info",
        )
    elif not no_browser:
        webbrowser.open(url)

    return summary
