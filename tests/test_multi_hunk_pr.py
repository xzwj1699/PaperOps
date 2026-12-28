"""Tests for Multi-File / Multi-Hunk PR proposals (API, CLI, MCP, atomic apply & revert, overlap detection)."""

from __future__ import annotations

import json
from pathlib import Path

from click.testing import CliRunner
from fastapi.testclient import TestClient

from paperops.api import create_app
from paperops.cli import main as cli
from paperops.mcp_server import dispatch_tool_call
from paperops.models import PaperRepo
from paperops.store import PaperOpsStore


def _make_multi_file_repo(tmp_path: Path) -> Path:
    repo_dir = tmp_path / "paper_multi"
    (repo_dir / "sections").mkdir(parents=True)
    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\n"
        "\\input{sections/eval}\n\\input{sections/conclusion}\n\\input{sections/appendix}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "eval.tex").write_text(
        "\\section{Evaluation}\n"
        "We evaluate across five document benchmarks.\n"
        "Extra neutral context line.\n"
        "\\subsection{Ablation}\n"
        "MMLongBench-Doc shows similar trends.\n"
        "End of eval.\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "conclusion.tex").write_text(
        "\\section{Conclusion}\n"
        "Across five document benchmarks, our method excels.\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "appendix.tex").write_text(
        "\\section{Appendix}\n"
        "Evaluated on A100 with legacy split.\n",
        encoding="utf-8",
    )
    return repo_dir


def test_multi_hunk_pr_api_apply_revert_and_manual_edit_preservation(
    tmp_path: Path, monkeypatch
) -> None:
    data_dir = tmp_path / "data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    repo_dir = _make_multi_file_repo(tmp_path)

    app = create_app(data_dir=data_dir)
    client = TestClient(app)

    r_repo = client.post(
        "/api/repos",
        json={"name": "MultiPaper", "path": str(repo_dir)},
    )
    assert r_repo.status_code == 200
    repo_id = r_repo.json()["id"]

    r_iss = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "sections/eval.tex",
            "line_start": 2,
            "line_end": 5,
            "source": "pc",
            "severity": "major",
            "title": "Sync benchmark count across 3 files",
            "rationale": "Update all four references atomically.",
        },
    )
    assert r_iss.status_code == 200
    issue_id = r_iss.json()["issue"]["id"]

    # Create ONE multi-hunk PR touching 3 files & 4 locations (2 hunks in the same file!)
    r_pr = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": issue_id,
            "author_persona": "pc",
            "options": [
                {
                    "label": "A",
                    "title": "Plan A (Sync all 4 references)",
                    "summary": "Updates eval (2 hunks), conclusion, and appendix in one atomic PR.",
                    "edits": [
                        {
                            "file": "sections/eval.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "We evaluate across five document benchmarks.",
                            "proposed_text": "We evaluate across four document benchmarks.",
                        },
                        {
                            "file": "sections/eval.tex",
                            "line_start": 5,
                            "line_end": 5,
                            "original_text": "MMLongBench-Doc shows similar trends.\n",
                            "proposed_text": "",
                        },
                        {
                            "file": "sections/conclusion.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "Across five document benchmarks, our method excels.",
                            "proposed_text": "Across four document benchmarks, our method excels.",
                        },
                        {
                            "file": "sections/appendix.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "Evaluated on A100 with legacy split.",
                            "proposed_text": "Evaluated on H20 with Mixed-50K.",
                        },
                    ],
                }
            ],
        },
    )
    assert r_pr.status_code == 200, r_pr.text
    pr_data = r_pr.json()
    pr_id = pr_data["id"]
    assert pr_data["file"] == "sections/eval.tex"
    assert len(pr_data["options"][0]["edits"]) == 4

    # Overlap detection works against hunk #3 in sections/conclusion.tex!
    r_other = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "sections/conclusion.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Competing conclusion edit",
                    "original_text": "Across five document benchmarks, our method excels.",
                    "proposed_text": "Across 5 benchmarks, our method excels.",
                }
            ],
        },
    )
    assert r_other.status_code == 200
    other_id = r_other.json()["id"]
    assert pr_id in r_other.json()["overlapping_pr_ids"]

    # Apply the 4-hunk PR atomically in 1 click
    r_apply = client.post(f"/api/prs/{pr_id}/apply", json={"option": "A"})
    assert r_apply.status_code == 200, r_apply.text
    applied = r_apply.json()
    assert applied["pr"]["status"] == "applied"
    assert set(applied["change"]["files_changed"]) == {
        "sections/eval.tex",
        "sections/conclusion.tex",
        "sections/appendix.tex",
    }

    assert "four document benchmarks" in (repo_dir / "sections/eval.tex").read_text(encoding="utf-8")
    assert "MMLongBench-Doc" not in (repo_dir / "sections/eval.tex").read_text(encoding="utf-8")
    assert "Across four document benchmarks" in (repo_dir / "sections/conclusion.tex").read_text(encoding="utf-8")
    assert "Mixed-50K" in (repo_dir / "sections/appendix.tex").read_text(encoding="utf-8")

    # Add an unrelated manual edit in eval.tex after applying
    eval_after = (repo_dir / "sections/eval.tex").read_text(encoding="utf-8")
    (repo_dir / "sections/eval.tex").write_text(
        eval_after + "% Manual user note\n", encoding="utf-8"
    )

    # Revert atomically: all 4 hunks revert cleanly AND manual user note is preserved!
    r_rev = client.post(f"/api/prs/{pr_id}/revert")
    assert r_rev.status_code == 200, r_rev.text
    assert r_rev.json()["pr"]["status"] == "reverted"

    eval_reverted = (repo_dir / "sections/eval.tex").read_text(encoding="utf-8")
    assert "five document benchmarks" in eval_reverted
    assert "MMLongBench-Doc shows similar trends." in eval_reverted
    assert "% Manual user note" in eval_reverted
    assert "Across five document benchmarks" in (repo_dir / "sections/conclusion.tex").read_text(encoding="utf-8")
    assert "Evaluated on A100" in (repo_dir / "sections/appendix.tex").read_text(encoding="utf-8")

    # Clean up unused variable reference
    assert other_id.startswith("pr_")


def test_multi_hunk_pr_atomic_conflict_writes_zero_files_and_override_edits(
    tmp_path: Path, monkeypatch
) -> None:
    data_dir = tmp_path / "data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    repo_dir = _make_multi_file_repo(tmp_path)

    app = create_app(data_dir=data_dir)
    client = TestClient(app)
    repo_id = client.post(
        "/api/repos", json={"name": "AtomicPaper", "path": str(repo_dir)}
    ).json()["id"]

    # Hunk 1 matches, hunk 2 does NOT match -> apply must return 409 and leave eval.tex untouched!
    bad_pr = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "options": [
                {
                    "label": "A",
                    "title": "Broken second hunk",
                    "edits": [
                        {
                            "file": "sections/eval.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "We evaluate across five document benchmarks.",
                            "proposed_text": "SHOULD NOT BE WRITTEN",
                        },
                        {
                            "file": "sections/conclusion.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "NONEXISTENT TEXT",
                            "proposed_text": "Replacement",
                        },
                    ],
                }
            ]
        },
    ).json()

    r_fail = client.post(f"/api/prs/{bad_pr['id']}/apply", json={"option": "A"})
    assert r_fail.status_code == 409
    assert "SHOULD NOT BE WRITTEN" not in (repo_dir / "sections/eval.tex").read_text(encoding="utf-8")

    # Valid 2-file PR applied with override_edits
    good_pr = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "options": [
                {
                    "label": "A",
                    "title": "Two-file edit",
                    "edits": [
                        {
                            "file": "sections/eval.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "We evaluate across five document benchmarks.",
                            "proposed_text": "Default eval text.",
                        },
                        {
                            "file": "sections/appendix.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "Evaluated on A100 with legacy split.",
                            "proposed_text": "Default appendix text.",
                        },
                    ],
                }
            ]
        },
    ).json()

    r_ok = client.post(
        f"/api/prs/{good_pr['id']}/apply",
        json={
            "option": "A",
            "override_edits": [
                "Custom user-tweaked eval text.",
                "Custom user-tweaked appendix text.",
            ],
        },
    )
    assert r_ok.status_code == 200
    assert "Custom user-tweaked eval text." in (repo_dir / "sections/eval.tex").read_text(encoding="utf-8")
    assert "Custom user-tweaked appendix text." in (repo_dir / "sections/appendix.tex").read_text(encoding="utf-8")

    # Revert reverses the overridden text cleanly
    r_rev = client.post(f"/api/prs/{good_pr['id']}/revert")
    assert r_rev.status_code == 200
    assert "We evaluate across five document benchmarks." in (repo_dir / "sections/eval.tex").read_text(encoding="utf-8")
    assert "Evaluated on A100 with legacy split." in (repo_dir / "sections/appendix.tex").read_text(encoding="utf-8")


def test_multi_hunk_pr_via_cli_and_mcp(tmp_path: Path, monkeypatch) -> None:
    data_dir = tmp_path / "data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    repo_dir = _make_multi_file_repo(tmp_path)

    store = PaperOpsStore(data_dir=data_dir)
    store.create_repo(PaperRepo(name="CliMulti", path=str(repo_dir)))

    runner = CliRunner()

    edits_payload = {
        "plan_a": [
            {
                "file": "sections/eval.tex",
                "line_start": 2,
                "line_end": 2,
                "proposed_text": "We evaluate across four document benchmarks.",
            },
            {
                "file": "sections/conclusion.tex",
                "line_start": 2,
                "line_end": 2,
                "proposed_text": "Across four document benchmarks, our method excels.",
            },
        ]
    }
    edits_file = tmp_path / "edits.json"
    edits_file.write_text(json.dumps(edits_payload), encoding="utf-8")

    res_pr = runner.invoke(
        cli,
        [
            "pr",
            "create",
            "--repo",
            "CliMulti",
            "--edits-file",
            str(edits_file),
            "--plan-a-title",
            "CLI Multi-Hunk",
            "--json",
        ],
    )
    assert res_pr.exit_code == 0, res_pr.output
    cli_pr = json.loads(res_pr.output)
    assert len(cli_pr["options"][0]["edits"]) == 2
    assert cli_pr["options"][0]["edits"][0]["original_text"] == "We evaluate across five document benchmarks."

    # Also test MCP paperops_create_pr with edits[]
    mcp_res = dispatch_tool_call(
        "paperops_create_pr",
        {
            "repo": "CliMulti",
            "plan_a_title": "MCP Multi-Hunk",
            "edits": [
                {
                    "file": "sections/eval.tex",
                    "line_start": 2,
                    "line_end": 2,
                    "proposed_text": "MCP eval replacement.",
                },
                {
                    "file": "sections/appendix.tex",
                    "line_start": 2,
                    "line_end": 2,
                    "proposed_text": "MCP appendix replacement.",
                },
            ],
        },
        data_dir=data_dir,
    )
    assert mcp_res["pr"]["id"].startswith("pr_")
    stored_mcp = store.get_pr(mcp_res["pr"]["id"])
    assert stored_mcp is not None
    assert len(stored_mcp.options[0].edits) == 2
