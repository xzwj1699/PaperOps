"""Unit and API integration tests for Agent Collaboration 2.0 features."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess

from click.testing import CliRunner
from fastapi.testclient import TestClient
import pytest

from paperops.api import create_app
from paperops.cli import main as cli_main
from paperops.mcp_server import dispatch_tool_call
from paperops.models import ApplyPRRequest, PRApplyRequest


def _make_git_repo(tmp_path: Path, name: str = "collab_paper") -> Path:
    repo_dir = tmp_path / name
    (repo_dir / "sections").mkdir(parents=True)
    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "intro.tex").write_text(
        "\\section{Introduction}\n"
        "Our system is much faster than existing designs.\n"
        "We evaluate throughput across standard benchmarks.\n"
        "Unrelated trailing line that must stay intact.\n",
        encoding="utf-8",
    )
    (repo_dir / "references.bib").write_text("", encoding="utf-8")

    subprocess.run(["git", "init"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.name", "Author One"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.email", "author@example.edu"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(
        ["git", "commit", "-m", "initial"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
    )
    return repo_dir


def _register(client: TestClient, repo_dir: Path, advisor: list[str] | None = None) -> dict:
    resp = client.post(
        "/api/repos",
        json={
            "name": repo_dir.name,
            "path": str(repo_dir),
            "main_tex": "main.tex",
            "bib_file": "references.bib",
            "venue": "OSDI",
            "advisor_authors": advisor or [],
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_agent_edit_policy_settings_status_inbox_watch_and_mcp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = tmp_path / "policy_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    repo_dir = _make_git_repo(tmp_path)

    app = create_app(data_dir=data_dir)
    client = TestClient(app)
    repo = _register(client, repo_dir)
    repo_id = repo["id"]

    # 1. Default policy is review_first in settings and both agent/status endpoints
    s0 = client.get("/api/settings")
    assert s0.status_code == 200
    assert s0.json()["agent_edit_policy"] == "review_first"

    st_global = client.get("/api/agent/status", params={"repo_id": repo_id})
    assert st_global.status_code == 200
    assert st_global.json()["agent_edit_policy"] == "review_first"

    st_repo = client.get(f"/api/repos/{repo_id}/agent/status")
    assert st_repo.status_code == 200
    assert st_repo.json()["agent_edit_policy"] == "review_first"

    # 2. Persist via PUT /api/settings and verify reload + agent/status propagation
    put_resp = client.put(
        "/api/settings",
        json={"agent_edit_policy": "assisted_auto"},
    )
    assert put_resp.status_code == 200, put_resp.text
    assert put_resp.json()["agent_edit_policy"] == "assisted_auto"
    assert client.get("/api/settings").json()["agent_edit_policy"] == "assisted_auto"
    assert client.get("/api/agent/status").json()["agent_edit_policy"] == "assisted_auto"
    assert (
        client.get(f"/api/repos/{repo_id}/agent/status").json()["agent_edit_policy"]
        == "assisted_auto"
    )

    # 3. Create an issue and two pending comments with opposite intents:
    #    (a) kind="comment" (discuss_only) and (b) kind="request_pr" (propose_pr)
    issue = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "pc",
            "severity": "major",
            "title": "Quantify speedup claim",
            "rationale": "Avoid vague claims like 'much faster'.",
        },
    ).json()
    issue_id = issue["id"]

    c_discuss = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "这里是不是只需要说明相对吞吐量即可？先讨论一下。",
            "kind": "comment",
            "author": "user",
            "trigger_agent": True,
        },
    ).json()["comment"]

    c_pr = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "好的，请生成 Plan A/B 提案。",
            "kind": "request_pr",
            "author": "user",
            "trigger_agent": True,
        },
    ).json()["comment"]

    # 4. Verify CLI `paperops inbox --json` exposes agent_edit_policy + dual-intent guidance
    runner = CliRunner()
    inbox_res = runner.invoke(cli_main, ["inbox", repo_id, "--json"])
    assert inbox_res.exit_code == 0, inbox_res.output
    inbox_items = json.loads(inbox_res.output)
    assert len(inbox_items) == 2
    by_cid = {item["comment"]["id"]: item for item in inbox_items}
    assert by_cid[c_discuss["id"]]["agent_edit_policy"] == "assisted_auto"
    assert by_cid[c_discuss["id"]]["intent"] == "discuss_only"
    assert "Do NOT create an unsolicited PR" in by_cid[c_discuss["id"]]["intent_guidance"]
    assert by_cid[c_pr["id"]]["intent"] == "propose_pr"
    assert "--supersedes" in by_cid[c_pr["id"]]["intent_guidance"]

    # 5. Verify watch/wait endpoint exposes agent_edit_policy + per-comment intent
    watch_resp = client.get(
        f"/api/repos/{repo_id}/watch/wait", params={"timeout": 0.2}
    )
    assert watch_resp.status_code == 200
    wdata = watch_resp.json()
    assert wdata["event"] == "pending_comments"
    assert wdata["agent_edit_policy"] == "assisted_auto"
    assert "assisted_auto" in wdata["policy_guidance"]
    w_by_id = {c["id"]: c for c in wdata["comments"]}
    assert w_by_id[c_discuss["id"]]["intent"] == "discuss_only"
    assert w_by_id[c_pr["id"]]["intent"] == "propose_pr"

    # 6. Verify MCP paperops_get_inbox exposes the exact same contract
    mcp_inbox = dispatch_tool_call(
        "paperops_get_inbox", {"repo": repo_id}, data_dir=data_dir
    )
    assert mcp_inbox["agent_edit_policy"] == "assisted_auto"
    mcp_by_id = {it["comment"]["id"]: it for it in mcp_inbox["items"]}
    assert mcp_by_id[c_discuss["id"]]["intent"] == "discuss_only"
    assert mcp_by_id[c_pr["id"]]["intent"] == "propose_pr"

    # Switch back to review_first via PATCH and verify
    patch_resp = client.patch("/api/settings", json={"agent_edit_policy": "review_first"})
    assert patch_resp.status_code == 200
    assert patch_resp.json()["agent_edit_policy"] == "review_first"


def test_unified_issue_and_linked_pr_comment_stream(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = tmp_path / "unified_comments_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    repo_dir = _make_git_repo(tmp_path)

    app = create_app(data_dir=data_dir)
    client = TestClient(app)
    repo = _register(client, repo_dir)
    repo_id = repo["id"]

    # Create primary issue + unrelated issue
    iss_main = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "advisor",
            "severity": "major",
            "title": "Main discussion thread",
        },
    ).json()
    iss_other = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "sections/intro.tex",
            "line_start": 3,
            "line_end": 3,
            "source": "pc",
            "severity": "minor",
            "title": "Unrelated thread",
        },
    ).json()

    # Create two linked PR versions (v1, v2) for iss_main + one standalone PR (issue_id=None)
    pr_v1 = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": iss_main["id"],
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "v1",
                    "original_text": "Our system is much faster than existing designs.",
                    "proposed_text": "Our system achieves 2.4x higher throughput than BaselineA.",
                }
            ],
        },
    ).json()

    pr_v2 = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": iss_main["id"],
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "supersedes": [pr_v1["id"]],
            "options": [
                {
                    "label": "A",
                    "title": "v2",
                    "original_text": "Our system is much faster than existing designs.",
                    "proposed_text": "Our system achieves 2.4x higher throughput than BaselineA on Workload X.",
                }
            ],
        },
    ).json()

    pr_standalone = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": None,
            "file": "sections/intro.tex",
            "line_start": 3,
            "line_end": 3,
            "options": [
                {
                    "label": "A",
                    "title": "Standalone",
                    "original_text": "We evaluate throughput across standard benchmarks.",
                    "proposed_text": "We evaluate throughput and tail latency across four benchmarks.",
                }
            ],
        },
    ).json()

    # Post interleaved comments across issue, pr_v1, pr_v2, plus unrelated issue & standalone PR
    c1 = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss_main["id"],
            "body": "1. Issue opening comment",
            "author": "user",
        },
    ).json()["comment"]
    c2 = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "pr",
            "target_id": pr_v1["id"],
            "body": "2. Feedback on v1 PR",
            "kind": "request_changes",
            "author": "user",
        },
    ).json()["comment"]
    c3 = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss_main["id"],
            "body": "3. Agent reply with v2",
            "author": "agent",
            "kind": "reply",
            "linked_pr_id": pr_v2["id"],
            "resolve_comment_id": c2["id"],
        },
    ).json()["comment"]
    c4 = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "pr",
            "target_id": pr_v2["id"],
            "body": "4. Final check on v2 PR",
            "author": "user",
        },
    ).json()["comment"]

    # Noise comments that MUST NOT leak into iss_main / pr_v1 / pr_v2
    c_other = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss_other["id"],
            "body": "Unrelated issue comment",
            "author": "user",
        },
    ).json()["comment"]
    c_standalone = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "pr",
            "target_id": pr_standalone["id"],
            "body": "Standalone PR comment",
            "author": "user",
        },
    ).json()["comment"]

    expected_ids = [c1["id"], c2["id"], c3["id"], c4["id"]]

    # Query by issue -> unified chronological stream, zero duplicates, no leaks
    issue_stream = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "issue", "target_id": iss_main["id"]},
    ).json()
    assert [c["id"] for c in issue_stream] == expected_ids
    assert len(set(c["id"] for c in issue_stream)) == 4

    # Query by linked pr_v2 -> identical unified chronological stream
    pr_v2_stream = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "pr", "target_id": pr_v2["id"]},
    ).json()
    assert [c["id"] for c in pr_v2_stream] == expected_ids

    # Query by standalone PR (no issue_id) -> only its own comment
    standalone_stream = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "pr", "target_id": pr_standalone["id"]},
    ).json()
    assert [c["id"] for c in standalone_stream] == [c_standalone["id"]]

    # Query by unrelated issue -> only its own comment
    other_stream = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "issue", "target_id": iss_other["id"]},
    ).json()
    assert [c["id"] for c in other_stream] == [c_other["id"]]

    # Issue list comment_count reflects unified count (4)
    issues = client.get(f"/api/repos/{repo_id}/issues").json()
    main_iss_row = next(i for i in issues if i["id"] == iss_main["id"])
    assert main_iss_row["comment_count"] == 4


def test_apply_pr_with_override_text_and_exact_byte_for_byte_undo(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert ApplyPRRequest is PRApplyRequest

    data_dir = tmp_path / "override_apply_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    repo_dir = _make_git_repo(tmp_path)
    intro_file = repo_dir / "sections" / "intro.tex"
    original_bytes = intro_file.read_bytes()

    app = create_app(data_dir=data_dir)
    client = TestClient(app)
    repo = _register(client, repo_dir)
    repo_id = repo["id"]

    issue = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "pc",
            "severity": "major",
            "title": "Clarify speedup",
        },
    ).json()

    pr = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": issue["id"],
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Plan A (Conservative)",
                    "original_text": "Our system is much faster than existing designs.",
                    "proposed_text": "Our system achieves 2.4x higher throughput than BaselineA.",
                }
            ],
        },
    ).json()
    pr_id = pr["id"]

    tweaked_text = "Our system achieves 2.8x higher throughput than BaselineA under 32 threads."
    apply_resp = client.post(
        f"/api/repos/{repo_id}/prs/{pr_id}/apply",
        json={"option": "A", "force": False, "override_text": tweaked_text},
    )
    assert apply_resp.status_code == 200, apply_resp.text
    payload = apply_resp.json()
    assert payload["pr"]["status"] == "applied"
    assert payload["pr"]["applied_text"] == tweaked_text
    assert "微调" in payload["change"]["summary"]
    assert tweaked_text in (payload["change"]["diff_text"] or "")

    # File on disk MUST contain tweaked_text, NOT the original Plan A proposed_text
    after_apply_content = intro_file.read_text(encoding="utf-8")
    assert tweaked_text in after_apply_content
    assert "2.4x higher throughput" not in after_apply_content

    # Simulate an unrelated manual edit elsewhere in the file before Undo
    manual_line = "Unrelated trailing line that must stay intact."
    manual_edited_line = "Unrelated trailing line edited manually by user."
    intro_file.write_text(
        after_apply_content.replace(manual_line, manual_edited_line),
        encoding="utf-8",
    )

    # Revert via reverse-hunk Undo -> restores original hunk while keeping manual edit!
    revert_resp = client.post(f"/api/repos/{repo_id}/prs/{pr_id}/revert")
    assert revert_resp.status_code == 200, revert_resp.text
    assert revert_resp.json()["pr"]["status"] == "reverted"

    reverted_content = intro_file.read_text(encoding="utf-8")
    assert "Our system is much faster than existing designs." in reverted_content
    assert tweaked_text not in reverted_content
    assert manual_edited_line in reverted_content

    # Restore exact file for pure byte-for-byte round-trip test (without external edit)
    intro_file.write_bytes(original_bytes)
    pr2 = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": issue["id"],
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Plan A",
                    "original_text": "Our system is much faster than existing designs.",
                    "proposed_text": "Our system achieves 2.4x higher throughput than BaselineA.",
                }
            ],
        },
    ).json()

    resp2 = client.post(
        f"/api/prs/{pr2['id']}/apply",
        json={"option": "A", "override_text": "Our system delivers 3.0x speedup on YCSB-A."},
    )
    assert resp2.status_code == 200, resp2.text
    assert intro_file.read_bytes() != original_bytes

    rev2 = client.post(f"/api/prs/{pr2['id']}/revert")
    assert rev2.status_code == 200, rev2.text
    assert intro_file.read_bytes() == original_bytes
