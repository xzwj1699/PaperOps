"""Tests for Participant Identity, @mention routing, and named multi-agent watchers."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi.testclient import TestClient

from paperops.api import create_app
from paperops.routers.deps import mentions_match_agent, parse_mentions


def _make_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "demo_paper"
    repo.mkdir(parents=True, exist_ok=True)
    (repo / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nHello world.\n\\end{document}\n",
        encoding="utf-8",
    )
    return repo


def _setup_client_and_issue(tmp_path: Path) -> tuple[TestClient, str, str]:
    data_dir = tmp_path / "data"
    repo_dir = _make_repo(tmp_path)
    app = create_app(data_dir=data_dir)
    client = TestClient(app)

    r_repo = client.post(
        "/api/repos",
        json={
            "name": "DemoPaper",
            "path": str(repo_dir),
            "main_tex": "main.tex",
            "bib_file": "",
            "venue": "USENIX",
            "advisor_authors": [],
        },
    )
    assert r_repo.status_code == 200
    repo_id = r_repo.json()["id"]

    r_issue = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "main.tex",
            "line_start": 3,
            "line_end": 3,
            "source": "user",
            "severity": "minor",
            "title": "Clarify opening sentence",
            "rationale": "Make it crisper.",
        },
    )
    assert r_issue.status_code == 200
    issue_id = r_issue.json()["issue"]["id"]
    return client, repo_id, issue_id


def test_parse_mentions_ignores_emails_and_deduplicates() -> None:
    mentions = parse_mentions(
        "Hi @Claude and @gemini-pro, cc alice@example.com and @claude again!",
        explicit=["@Gemini-Pro", "reviewer"],
    )
    assert mentions == ["gemini-pro", "reviewer", "claude"]


def test_mentions_match_agent_routing_rules() -> None:
    active_two = {"claude", "gemini"}
    # Exact match
    assert mentions_match_agent(["claude"], "claude", active_two) is True
    assert mentions_match_agent(["claude"], "gemini", active_two) is False
    # @all wakes everyone
    assert mentions_match_agent(["all"], "claude", active_two) is True
    assert mentions_match_agent(["all"], "gemini", active_two) is True
    # Legacy empty mentions wakes any watcher
    assert mentions_match_agent([], "claude", active_two) is True
    assert mentions_match_agent([], "gemini", active_two) is True
    # Fallback: @agent wakes named agent if no literal `agent` handle is online
    assert mentions_match_agent(["agent"], "claude", active_two) is True
    # Strict when literal `agent` IS online alongside `claude`
    active_with_default = {"agent", "claude"}
    assert mentions_match_agent(["agent"], "agent", active_with_default) is True
    assert mentions_match_agent(["agent"], "claude", active_with_default) is False


def test_multi_agent_status_participants_and_selective_routing(tmp_path: Path) -> None:
    client, repo_id, issue_id = _setup_client_and_issue(tmp_path)

    # Register two named agents via heartbeat
    hb1 = client.post(
        "/api/watch/heartbeat",
        json={
            "repo_id": repo_id,
            "state": "listening",
            "agent_name": "claude",
            "display_name": "Claude Code",
            "role": "Math & Proofs",
        },
    )
    assert hb1.status_code == 200
    hb2 = client.post(
        "/api/watch/heartbeat",
        json={
            "repo_id": repo_id,
            "state": "listening",
            "agent_name": "gemini",
            "display_name": "Gemini",
            "role": "Systems Writing",
        },
    )
    assert hb2.status_code == 200

    # /api/agent/status exposes active_agents
    st = client.get(f"/api/agent/status?repo_id={repo_id}")
    assert st.status_code == 200
    st_data = st.json()
    assert st_data["watcher_connected"] is True
    handles = [a["handle"] for a in st_data["active_agents"]]
    assert handles == ["claude", "gemini"]

    # /api/repos/{repo_id}/participants includes local `me` + active agents
    part = client.get(f"/api/repos/{repo_id}/participants")
    assert part.status_code == 200
    part_handles = [p["handle"] for p in part.json()]
    assert part_handles == ["me", "claude", "gemini"]

    # Post a silent note (no mentions, trigger_agent=False) -> stays `open`, not pending
    c_note = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "Personal reminder: check citation year later.",
            "author": "user",
            "kind": "comment",
            "trigger_agent": False,
            "mentions": [],
        },
    )
    assert c_note.status_code == 200
    assert c_note.json()["comment"]["status"] == "open"
    assert c_note.json()["dispatched"] is False

    # Post a comment mentioning @claude -> pending, routes ONLY to claude
    c_claude = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "@claude 确认执行，帮我把这两处重命名一下",
            "author": "user",
            "kind": "comment",
            "trigger_agent": False,
        },
    )
    assert c_claude.status_code == 200
    c_claude_data = c_claude.json()
    assert c_claude_data["comment"]["status"] == "pending"
    assert c_claude_data["comment"]["mentions"] == ["claude"]
    assert c_claude_data["dispatched"] is True

    # Gemini waits briefly and gets heartbeat (0 comments)
    w_gemini = client.get(
        f"/api/repos/{repo_id}/watch/wait",
        params={"timeout": 0.08, "agent_name": "gemini"},
    )
    assert w_gemini.status_code == 200
    assert w_gemini.json()["event"] == "heartbeat"
    assert w_gemini.json()["comments"] == []

    # Claude waits and immediately receives the @claude comment
    w_claude = client.get(
        f"/api/repos/{repo_id}/watch/wait",
        params={"timeout": 0.5, "agent_name": "claude"},
    )
    assert w_claude.status_code == 200
    w_claude_data = w_claude.json()
    assert w_claude_data["event"] == "pending_comments"
    assert w_claude_data["agent_name"] == "claude"
    assert len(w_claude_data["comments"]) == 1
    assert w_claude_data["comments"][0]["id"] == c_claude_data["comment"]["id"]

    # Claude posts named reply resolving the pending comment
    c_reply = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "已完成重命名并通过编译。",
            "author": "agent",
            "author_id": "claude",
            "author_name": "Claude Code",
            "kind": "reply",
            "resolve_comment_id": c_claude_data["comment"]["id"],
        },
    )
    assert c_reply.status_code == 200
    reply_obj = c_reply.json()["comment"]
    assert reply_obj["author_id"] == "claude"
    assert reply_obj["author_name"] == "Claude Code"

    # Reload comments from SQLite and verify persistence of author_id, author_name, mentions
    listed = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "issue", "target_id": issue_id},
    )
    assert listed.status_code == 200
    by_id = {item["id"]: item for item in listed.json()}
    assert by_id[c_claude_data["comment"]["id"]]["mentions"] == ["claude"]
    assert by_id[reply_obj["id"]]["author_id"] == "claude"
    assert by_id[reply_obj["id"]]["author_name"] == "Claude Code"

    # Post an @all comment -> BOTH claude and gemini see it
    c_all = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "@all 请各自给出修改意见",
            "author": "user",
            "kind": "comment",
            "trigger_agent": True,
        },
    )
    assert c_all.status_code == 200
    w_claude_all = client.get(
        f"/api/repos/{repo_id}/watch/wait",
        params={"timeout": 0.2, "agent_name": "claude"},
    )
    w_gemini_all = client.get(
        f"/api/repos/{repo_id}/watch/wait",
        params={"timeout": 0.2, "agent_name": "gemini"},
    )
    assert len(w_claude_all.json()["comments"]) == 1
    assert len(w_gemini_all.json()["comments"]) == 1

    # Marking claude offline removes only claude from active_agents
    hb_off = client.post(
        "/api/watch/heartbeat",
        json={"repo_id": repo_id, "state": "offline", "agent_name": "claude"},
    )
    assert hb_off.status_code == 200
    st_after = client.get(f"/api/agent/status?repo_id={repo_id}").json()
    assert st_after["watcher_connected"] is True
    assert [a["handle"] for a in st_after["active_agents"]] == ["gemini"]
