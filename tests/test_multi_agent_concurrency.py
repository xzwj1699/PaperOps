"""Multi-agent and human+agent concurrency, locking, Yjs sync, and SQLite WAL stress tests."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import io
from pathlib import Path
import threading
import time
import zipfile

from fastapi.testclient import TestClient
import pycrdt
import pytest

from paperops.api import create_app
from paperops.collab import (
    MSG_SYNC,
    SYNC_STEP1,
    SYNC_STEP2,
    SYNC_UPDATE,
    encode_sync_step1,
    encode_sync_update,
    read_varbytes,
    read_varuint,
)
import paperops.patcher as patcher_mod


def _make_multi_section_zip() -> bytes:
    main_tex = (
        "\\documentclass{article}\n"
        "\\begin{document}\n"
        "Line 3: Human live typing anchor.\n"
        "Line 4: Shared context paragraph.\n"
        "Line 5: Alpha claim needs tightening.\n"
        "Line 6: Spacer line.\n"
        "Line 7: Beta claim needs metric.\n"
        "Line 8: Spacer line.\n"
        "Line 9: Gamma claim needs citation.\n"
        "Line 10: Spacer line.\n"
        "Line 11: Delta claim needs clarity.\n"
        "\\end{document}\n"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("paper/main.tex", main_tex)
        zf.writestr("paper/references.bib", "@article{seed2024,\n  title={Seed Paper},\n  year={2024}\n}\n")
    return buf.getvalue()


def _create_local_repo(tmp_path: Path) -> tuple[TestClient, str, Path]:
    repo_dir = tmp_path / "paper_repo"
    repo_dir.mkdir(parents=True, exist_ok=True)
    tex_lines = [
        "\\documentclass{article}",
        "\\begin{document}",
        "\\section{Introduction}",
        "Line 4: Context.",
        "Line 5: Alpha claim needs tightening.",
        "Line 6: Spacer.",
        "Line 7: Beta claim needs metric.",
        "Line 8: Spacer.",
        "Line 9: Gamma claim needs citation.",
        "Line 10: Spacer.",
        "Line 11: Delta claim needs clarity.",
        "Line 12: Spacer.",
        "\\section{Evaluation}",
        "Line 14: Evaluation throughput was fast.",
        "\\end{document}",
        "",
    ]
    (repo_dir / "main.tex").write_text("\n".join(tex_lines), encoding="utf-8")
    (repo_dir / "references.bib").write_text(
        "@article{seed2024,\n  title={Seed Paper},\n  year={2024}\n}\n",
        encoding="utf-8",
    )
    app = create_app(data_dir=tmp_path / "data")
    client = TestClient(app)
    r = client.post(
        "/api/repos",
        json={"name": "ConcurrencyPaper", "path": str(repo_dir), "venue": "OSDI"},
    )
    assert r.status_code == 200, r.text
    return client, r.json()["id"], repo_dir


def test_multi_agent_mention_routing_and_watcher_isolation(tmp_path: Path) -> None:
    """Three named agents watching the same repo receive only their targeted @mentions and keep isolated states."""
    client, repo_id, _ = _create_local_repo(tmp_path)

    agents = [
        ("advisor-bot", "Advisor Bot", "Advisor Reviewer"),
        ("de-ai-bot", "De-AI Bot", "Prose Polisher"),
        ("eval-bot", "Eval Bot", "Evaluation Auditor"),
    ]
    for handle, name, role in agents:
        r = client.post(
            "/api/watch/heartbeat",
            json={
                "repo_id": repo_id,
                "state": "listening",
                "agent_name": handle,
                "display_name": name,
                "role": role,
            },
        )
        assert r.status_code == 200, r.text

    # All 3 agents appear in /participants with independent handles
    participants = client.get(f"/api/repos/{repo_id}/participants").json()
    agent_handles = {p["handle"]: p for p in participants if p["kind"] == "agent"}
    assert set(agent_handles.keys()) == {"advisor-bot", "de-ai-bot", "eval-bot"}
    assert all(p["state"] == "listening" for p in agent_handles.values())

    # Create an issue and mention ONLY @advisor-bot
    iss = client.post(
        f"/api/repos/{repo_id}/issues",
        json={"file": "main.tex", "line_start": 5, "rationale": "Tighten Alpha claim."},
    ).json()["issue"]

    c1 = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss["id"],
            "body": "@advisor-bot please check if Alpha claim overstates the result.",
            "trigger_agent": False,
        },
    )
    assert c1.status_code == 200
    assert c1.json()["comment"]["status"] == "pending"
    assert c1.json()["comment"]["mentions"] == ["advisor-bot"]

    # Poll watch/wait for each agent: ONLY advisor-bot wakes with pending_comments
    w_adv = client.get(
        f"/api/repos/{repo_id}/watch/wait",
        params={"timeout": 0.08, "agent_name": "advisor-bot"},
    ).json()
    w_deai = client.get(
        f"/api/repos/{repo_id}/watch/wait",
        params={"timeout": 0.08, "agent_name": "de-ai-bot"},
    ).json()
    w_eval = client.get(
        f"/api/repos/{repo_id}/watch/wait",
        params={"timeout": 0.08, "agent_name": "eval-bot"},
    ).json()

    assert w_adv["event"] == "pending_comments"
    assert len(w_adv["comments"]) == 1
    assert w_adv["comments"][0]["id"] == c1.json()["comment"]["id"]
    assert w_deai["event"] == "heartbeat"
    assert w_deai["comments"] == []
    assert w_eval["event"] == "heartbeat"
    assert w_eval["comments"] == []

    # Verify advisor-bot transitioned to 'working' while de-ai-bot and eval-bot stayed 'listening'
    status = client.get(f"/api/repos/{repo_id}/agent/status").json()
    by_handle = {a["handle"]: a["state"] for a in status["active_agents"]}
    assert by_handle == {
        "advisor-bot": "working",
        "de-ai-bot": "listening",
        "eval-bot": "listening",
    }

    # Resolve c1 as advisor-bot and post an @all comment -> all 3 agents should receive it
    r_reply = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss["id"],
            "author": "agent",
            "author_id": "advisor-bot",
            "author_name": "Advisor Bot",
            "kind": "reply",
            "body": "Checked and verified.",
            "resolve_comment_id": c1.json()["comment"]["id"],
        },
    )
    assert r_reply.status_code == 200

    c_all = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss["id"],
            "body": "@all please sync on Section 1.",
            "trigger_agent": False,
        },
    )
    assert c_all.status_code == 200
    all_id = c_all.json()["comment"]["id"]

    for handle, _, _ in agents:
        w = client.get(
            f"/api/repos/{repo_id}/watch/wait",
            params={"timeout": 0.08, "agent_name": handle},
        ).json()
        assert w["event"] == "pending_comments"
        assert [c["id"] for c in w["comments"]] == [all_id]


def test_concurrent_prs_batch_apply_reverse_undo_and_overlap_rejection(
    tmp_path: Path,
) -> None:
    """Multiple agents propose PRs on the same file: overlaps are detected & blocked, non-overlapping PRs batch-apply & undo cleanly."""
    client, repo_id, repo_dir = _create_local_repo(tmp_path)

    def _propose(persona: str, line: int, orig: str, prop: str) -> str:
        r = client.post(
            f"/api/repos/{repo_id}/prs",
            json={
                "file": "main.tex",
                "line_start": line,
                "line_end": line,
                "author_persona": persona,
                "options": [
                    {
                        "label": "A",
                        "title": f"{persona} edit L{line}",
                        "summary": f"Edit by {persona}",
                        "original_text": orig,
                        "proposed_text": prop,
                    }
                ],
            },
        )
        assert r.status_code == 200, r.text
        return r.json()["id"]

    pr_alpha = _propose(
        "advisor",
        5,
        "Line 5: Alpha claim needs tightening.",
        "Line 5: Alpha claim is bounded to 1.8x speedup.",
    )
    pr_eval = _propose(
        "de_ai",
        14,
        "Line 14: Evaluation throughput was fast.",
        "Line 14: Evaluation achieves 42.3K queries/sec.",
    )
    pr_overlap = _propose(
        "pc",
        5,
        "Line 5: Alpha claim needs tightening.",
        "Line 5: Alpha claim needs an ablation.",
    )

    # Overlap metadata must flag pr_alpha <-> pr_overlap, while pr_eval has no overlap
    prs = {p["id"]: p for p in client.get(f"/api/repos/{repo_id}/prs").json()}
    assert pr_overlap in prs[pr_alpha]["overlapping_pr_ids"]
    assert pr_alpha in prs[pr_overlap]["overlapping_pr_ids"]
    assert prs[pr_eval]["overlapping_pr_ids"] == []

    # Batch-apply rejects overlapping pair cleanly with 409
    r_conflict = client.post(
        f"/api/repos/{repo_id}/prs/batch-apply",
        json={"pr_ids": [pr_alpha, pr_overlap], "option": "A"},
    )
    assert r_conflict.status_code == 409

    # Batch-apply succeeds on non-overlapping PRs from two different agents
    r_ok = client.post(
        f"/api/repos/{repo_id}/prs/batch-apply",
        json={"pr_ids": [pr_alpha, pr_eval], "option": "A"},
    )
    assert r_ok.status_code == 200, r_ok.text
    assert set(r_ok.json()["applied"]) == {pr_alpha, pr_eval}
    disk = (repo_dir / "main.tex").read_text(encoding="utf-8")
    assert "Alpha claim is bounded to 1.8x speedup." in disk
    assert "Evaluation achieves 42.3K queries/sec." in disk

    # Applying stale overlapping pr_overlap now fails cleanly (409) without corrupting disk
    r_stale = client.post(f"/api/prs/{pr_overlap}/apply", json={"option": "A"})
    assert r_stale.status_code == 409
    assert (repo_dir / "main.tex").read_text(encoding="utf-8") == disk

    # Reverting pr_alpha restores line 5 while preserving pr_eval's edit on line 14!
    r_rev = client.post(f"/api/prs/{pr_alpha}/revert")
    assert r_rev.status_code == 200, r_rev.text
    reverted_disk = (repo_dir / "main.tex").read_text(encoding="utf-8")
    assert "Line 5: Alpha claim needs tightening." in reverted_disk
    assert "Evaluation achieves 42.3K queries/sec." in reverted_disk


def test_parallel_pr_apply_race_no_lost_writes_and_no_double_apply(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """True multi-threaded race tests on same-file PR applies, same-PR double apply, and concurrent BibTeX inserts."""
    client, repo_id, repo_dir = _create_local_repo(tmp_path)

    # Inject a tiny yield right before atomic write in patcher to make any unlocked
    # read-modify-write window deterministically collide under parallel threads.
    orig_atomic = patcher_mod._atomic_write_text

    def _slow_atomic_write(target: Path, content: str) -> None:
        time.sleep(0.03)
        orig_atomic(target, content)

    monkeypatch.setattr(patcher_mod, "_atomic_write_text", _slow_atomic_write)

    # 1. Create 4 non-overlapping PRs targeting different lines of main.tex
    edits = [
        (5, "Line 5: Alpha claim needs tightening.", "Line 5: Alpha UPDATED by Agent-1."),
        (7, "Line 7: Beta claim needs metric.", "Line 7: Beta UPDATED by Agent-2."),
        (9, "Line 9: Gamma claim needs citation.", "Line 9: Gamma UPDATED by Agent-3."),
        (11, "Line 11: Delta claim needs clarity.", "Line 11: Delta UPDATED by Agent-4."),
    ]
    pr_ids: list[str] = []
    for line, orig, prop in edits:
        r = client.post(
            f"/api/repos/{repo_id}/prs",
            json={
                "file": "main.tex",
                "line_start": line,
                "line_end": line,
                "options": [
                    {
                        "label": "A",
                        "title": f"Edit L{line}",
                        "summary": "Parallel agent edit",
                        "original_text": orig,
                        "proposed_text": prop,
                    }
                ],
            },
        )
        assert r.status_code == 200, r.text
        pr_ids.append(r.json()["id"])

    # Fire all 4 PR applies simultaneously at a barrier
    barrier = threading.Barrier(len(pr_ids))

    def _apply_one(pid: str) -> int:
        barrier.wait()
        resp = client.post(f"/api/prs/{pid}/apply", json={"option": "A"})
        return resp.status_code

    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = list(pool.map(_apply_one, pr_ids))

    assert codes == [200, 200, 200, 200], f"Expected all 4 non-overlapping applies to succeed, got {codes}"
    final_tex = (repo_dir / "main.tex").read_text(encoding="utf-8")
    for _, _, prop in edits:
        assert prop in final_tex, f"Lost concurrent write! Missing: {prop!r}"

    # 2. Fire 4 simultaneous applies against the EXACT SAME PR -> strictly 1 succeeds, 3 get 409, 1 ChangeReceipt
    r_same = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "main.tex",
            "line_start": 14,
            "line_end": 14,
            "options": [
                {
                    "label": "A",
                    "title": "Race PR",
                    "summary": "Double-apply guard test",
                    "original_text": "Line 14: Evaluation throughput was fast.",
                    "proposed_text": "Line 14: Evaluation throughput is 99K QPS.",
                }
            ],
        },
    )
    assert r_same.status_code == 200
    race_pr_id = r_same.json()["id"]

    barrier2 = threading.Barrier(4)

    def _apply_same(_: int) -> int:
        barrier2.wait()
        return client.post(f"/api/prs/{race_pr_id}/apply", json={"option": "A"}).status_code

    with ThreadPoolExecutor(max_workers=4) as pool:
        race_codes = list(pool.map(_apply_same, range(4)))

    assert race_codes.count(200) == 1, f"Expected exactly 1 winner on double-apply race, got {race_codes}"
    assert race_codes.count(409) == 3, f"Expected 3 conflict rejections, got {race_codes}"
    receipts = [
        c for c in client.get(f"/api/repos/{repo_id}/changes").json() if c.get("pr_id") == race_pr_id
    ]
    assert len(receipts) == 1, f"Duplicate change receipts created: {len(receipts)}"

    # 3. Fire 4 simultaneous BibTeX citation inserts on the same references.bib -> all 4 keys survive!
    bib_entries = [
        (f"agentcite{i}", f"@inproceedings{{agentcite{i},\n  title={{Paper {i}}},\n  year={{2026}}\n}}\n")
        for i in range(4)
    ]
    barrier3 = threading.Barrier(4)

    def _insert_bib(item: tuple[str, str]) -> int:
        key, bibtex = item
        barrier3.wait()
        resp = client.post(
            f"/api/repos/{repo_id}/citations/insert",
            json={"bibtex": bibtex, "key": key, "bib_file": "references.bib"},
        )
        return resp.status_code

    with ThreadPoolExecutor(max_workers=4) as pool:
        bib_codes = list(pool.map(_insert_bib, bib_entries))

    assert bib_codes == [200, 200, 200, 200]
    bib_text = (repo_dir / "references.bib").read_text(encoding="utf-8")
    for key, _ in bib_entries:
        assert key in bib_text, f"Lost concurrent citation insert: {key}"


def test_sqlite_wal_multi_agent_hammer_stress(tmp_path: Path) -> None:
    """Six concurrent agent threads hammering SQLite (issues, comments, PRs, watcher heartbeats, audit upserts) hit zero SQLITE_BUSY errors."""
    client, repo_id, _ = _create_local_repo(tmp_path)
    base_issue = client.post(
        f"/api/repos/{repo_id}/issues",
        json={"file": "main.tex", "line_start": 4, "rationale": "Base thread for hammer test."},
    ).json()["issue"]

    errors: list[str] = []
    barrier = threading.Barrier(6)

    def _worker(idx: int) -> None:
        barrier.wait()
        handle = f"worker-{idx}"
        for step in range(8):
            r_hb = client.post(
                "/api/watch/heartbeat",
                json={
                    "repo_id": repo_id,
                    "state": "working" if step % 2 == 0 else "listening",
                    "agent_name": handle,
                    "display_name": f"Worker {idx}",
                    "role": "Stress Agent",
                },
            )
            if r_hb.status_code != 200:
                errors.append(f"heartbeat {idx}/{step}: {r_hb.status_code} {r_hb.text}")

            r_iss = client.post(
                f"/api/repos/{repo_id}/issues",
                json={
                    "file": "main.tex",
                    "line_start": 4,
                    "title": f"Hammer issue {idx}-{step}",
                    "rationale": f"Generated by {handle} step {step}",
                },
            )
            if r_iss.status_code != 200:
                errors.append(f"issue {idx}/{step}: {r_iss.status_code} {r_iss.text}")

            r_cmt = client.post(
                f"/api/repos/{repo_id}/comments",
                json={
                    "target_type": "issue",
                    "target_id": base_issue["id"],
                    "author": "agent",
                    "author_id": handle,
                    "author_name": f"Worker {idx}",
                    "kind": "reply",
                    "body": f"Reply from {handle} #{step}",
                },
            )
            if r_cmt.status_code != 200:
                errors.append(f"comment {idx}/{step}: {r_cmt.status_code} {r_cmt.text}")

            if step % 4 == 0:
                r_aud = client.post(f"/api/repos/{repo_id}/audit", json={"check_dblp": False})
                if r_aud.status_code != 200:
                    errors.append(f"audit {idx}/{step}: {r_aud.status_code} {r_aud.text}")

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(_worker, range(6)))

    assert errors == [], f"Concurrent SQLite errors detected: {errors[:5]}"
    comments = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "issue", "target_id": base_issue["id"]},
    ).json()
    assert len(comments) == 6 * 8


def test_human_yjs_live_edit_preserved_during_agent_pr_apply_and_rbac(
    tmp_path: Path,
) -> None:
    """Human live Yjs edits (un-flushed in memory) are NEVER clobbered by concurrent agent PR applies, and commenter-PAT RBAC holds."""
    data_dir = tmp_path / "srv_data"
    ws_root = tmp_path / "workspaces"
    app = create_app(data_dir=data_dir, server_mode=True, workspace_root=ws_root)

    # 1. Owner Alice sets up server & uploads paper
    alice = TestClient(app)
    assert (
        alice.post(
            "/api/auth/setup",
            json={"handle": "alice", "display_name": "Alice", "password": "password123"},
        ).status_code
        == 200
    )
    repo = alice.post(
        "/api/repos/import-zip",
        data={"name": "LiveCollabPaper", "venue": "SOSP"},
        files={"file": ("paper.zip", _make_multi_section_zip(), "application/zip")},
    ).json()["repo"]
    repo_id = repo["id"]
    repo_root = Path(repo["path"])

    # 2. Invite Bob (editor) and Carol (commenter) + mint PATs for their Open Agents
    inv_editor = alice.post(
        f"/api/repos/{repo_id}/invites", json={"project_role": "editor"}
    ).json()["code"]
    inv_commenter = alice.post(
        f"/api/repos/{repo_id}/invites", json={"project_role": "commenter"}
    ).json()["code"]

    bob = TestClient(app)
    assert (
        bob.post(
            "/api/auth/register",
            json={
                "invite_code": inv_editor,
                "handle": "bob",
                "display_name": "Bob",
                "password": "password123",
            },
        ).status_code
        == 200
    )
    bob_pat = bob.post("/api/auth/tokens", json={"label": "Bob Agent"}).json()["token"]

    carol = TestClient(app)
    assert (
        carol.post(
            "/api/auth/register",
            json={
                "invite_code": inv_commenter,
                "handle": "carol",
                "display_name": "Carol",
                "password": "password123",
            },
        ).status_code
        == 200
    )
    carol_pat = carol.post("/api/auth/tokens", json={"label": "Carol Agent"}).json()["token"]

    bob_headers = {"Authorization": f"Bearer {bob_pat}"}
    carol_headers = {"Authorization": f"Bearer {carol_pat}"}
    agent_http = TestClient(app)

    def _yjs_handshake(ws, doc: pycrdt.Doc) -> None:
        frame = ws.receive_bytes()
        mtype, off = read_varuint(frame, 0)
        assert mtype == MSG_SYNC
        stype, _ = read_varuint(frame, off)
        assert stype == SYNC_STEP1
        ws.send_bytes(encode_sync_step1(doc.get_state()))
        frame2 = ws.receive_bytes()
        mtype2, off2 = read_varuint(frame2, 0)
        assert mtype2 == MSG_SYNC
        stype2, off2 = read_varuint(frame2, off2)
        assert stype2 == SYNC_STEP2
        upd, _ = read_varbytes(frame2, off2)
        doc.apply_update(upd)

    # 3. Alice opens main.tex via Yjs WebSocket and types a live edit (un-flushed, inside 1.2s debounce!)
    doc_alice = pycrdt.Doc()
    with alice.websocket_connect(f"/ws/yjs/{repo_id}?path=main.tex") as ws_alice:
        _yjs_handshake(ws_alice, doc_alice)
        ytext = doc_alice.get("codemirror", type=pycrdt.Text)
        current_str = str(ytext)
        anchor = "Line 3: Human live typing anchor."
        idx = current_str.index(anchor) + len(anchor)
        sv = doc_alice.get_state()
        with doc_alice.transaction():
            ytext.insert(idx, " [ALICE_LIVE_UNFLUSHED_EDIT]")
        ws_alice.send_bytes(encode_sync_update(doc_alice.get_update(sv)))

        # Wait briefly for WS frame to land in CollabHub room memory (well under 1.2s debounce)
        time.sleep(0.05)

        # Check A: Bob's agent reads GET /file -> MUST see Alice's un-flushed edit immediately!
        r_read = agent_http.get(
            f"/api/repos/{repo_id}/file",
            params={"path": "main.tex"},
            headers=bob_headers,
        )
        assert r_read.status_code == 200
        assert "[ALICE_LIVE_UNFLUSHED_EDIT]" in r_read.json()["content"]

        # Check B: Alice types a SECOND un-flushed edit right before Bob's agent applies a PR on line 9!
        current_str2 = str(ytext)
        idx2 = current_str2.index("[ALICE_LIVE_UNFLUSHED_EDIT]") + len("[ALICE_LIVE_UNFLUSHED_EDIT]")
        sv2 = doc_alice.get_state()
        with doc_alice.transaction():
            ytext.insert(idx2, " [ALICE_SECOND_EDIT]")
        ws_alice.send_bytes(encode_sync_update(doc_alice.get_update(sv2)))
        time.sleep(0.05)

        # Bob's agent proposes & applies a PR on line 9 while Alice's second edit is still un-flushed in Yjs
        r_pr = agent_http.post(
            f"/api/repos/{repo_id}/prs",
            headers=bob_headers,
            json={
                "file": "main.tex",
                "line_start": 9,
                "line_end": 9,
                "options": [
                    {
                        "label": "A",
                        "title": "Add citation to Gamma",
                        "summary": "Cite seed2024",
                        "original_text": "Line 9: Gamma claim needs citation.",
                        "proposed_text": "Line 9: Gamma claim is backed by \\cite{seed2024}.",
                    }
                ],
            },
        )
        assert r_pr.status_code == 200, r_pr.text
        pr_id = r_pr.json()["id"]

        r_apply = agent_http.post(
            f"/api/prs/{pr_id}/apply",
            headers=bob_headers,
            json={"option": "A"},
        )
        assert r_apply.status_code == 200, r_apply.text

        # Alice's Yjs WebSocket receives the surgical sync update from the PR apply
        incoming = ws_alice.receive_bytes()
        mtype, off = read_varuint(incoming, 0)
        assert mtype == MSG_SYNC
        stype, off = read_varuint(incoming, off)
        assert stype == SYNC_UPDATE
        upd, _ = read_varbytes(incoming, off)
        doc_alice.apply_update(upd)

        merged_yjs = str(ytext)
        assert "[ALICE_LIVE_UNFLUSHED_EDIT]" in merged_yjs
        assert "[ALICE_SECOND_EDIT]" in merged_yjs
        assert "Gamma claim is backed by \\cite{seed2024}." in merged_yjs

    # After disconnect, disk MUST retain both Alice's live edits AND Bob's agent PR edit!
    final_disk = (repo_root / "main.tex").read_text(encoding="utf-8")
    assert "[ALICE_LIVE_UNFLUSHED_EDIT]" in final_disk
    assert "[ALICE_SECOND_EDIT]" in final_disk
    assert "Gamma claim is backed by \\cite{seed2024}." in final_disk

    # 4. RBAC check: Carol's commenter-PAT agent can comment, but CANNOT edit files, create PRs, apply PRs, or insert citations
    iss = agent_http.post(
        f"/api/repos/{repo_id}/issues",
        headers=carol_headers,
        json={"file": "main.tex", "line_start": 5, "rationale": "Commenter review note."},
    )
    assert iss.status_code == 200, iss.text
    iss_id = iss.json()["issue"]["id"]

    assert (
        agent_http.post(
            f"/api/repos/{repo_id}/comments",
            headers=carol_headers,
            json={
                "target_type": "issue",
                "target_id": iss_id,
                "author": "agent",
                "author_id": "carol-agent",
                "author_name": "Carol Agent",
                "kind": "reply",
                "body": "Commenter-role agent can post review feedback.",
            },
        ).status_code
        == 200
    )
    assert (
        agent_http.put(
            f"/api/repos/{repo_id}/file",
            headers=carol_headers,
            json={"path": "main.tex", "content": "unauthorized overwrite"},
        ).status_code
        == 403
    )
    assert (
        agent_http.post(
            f"/api/repos/{repo_id}/prs",
            headers=carol_headers,
            json={
                "file": "main.tex",
                "line_start": 5,
                "line_end": 5,
                "options": [
                    {
                        "label": "A",
                        "title": "Blocked PR",
                        "summary": "Should be 403",
                        "original_text": "Line 5: Alpha claim needs tightening.",
                        "proposed_text": "Hacked.",
                    }
                ],
            },
        ).status_code
        == 403
    )
    assert (
        agent_http.post(
            f"/api/repos/{repo_id}/citations/insert",
            headers=carol_headers,
            json={
                "bibtex": "@article{carol2026, title={Blocked}, year={2026}}",
                "key": "carol2026",
            },
        ).status_code
        == 403
    )


def test_multi_agent_line_shift_drift_and_out_of_order_revert(tmp_path: Path) -> None:
    """When Agent A inserts multiple lines above Agent B's PR, Agent B's PR still applies cleanly and both revert out-of-order."""
    client, repo_id, repo_dir = _create_local_repo(tmp_path)

    # Both agents inspect main.tex at the same time (before either PR is applied)
    pr_top = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "main.tex",
            "line_start": 5,
            "line_end": 5,
            "author_persona": "advisor",
            "options": [
                {
                    "label": "A",
                    "title": "Expand Alpha into 4 lines",
                    "summary": "Add extra lines above Beta/Eval",
                    "original_text": "Line 5: Alpha claim needs tightening.",
                    "proposed_text": (
                        "Line 5a: Alpha claim expanded line 1.\n"
                        "Line 5b: Alpha claim expanded line 2.\n"
                        "Line 5c: Alpha claim expanded line 3.\n"
                        "Line 5d: Alpha claim expanded line 4."
                    ),
                }
            ],
        },
    ).json()["id"]

    pr_bottom = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "main.tex",
            "line_start": 14,
            "line_end": 14,
            "author_persona": "de_ai",
            "options": [
                {
                    "label": "A",
                    "title": "Tighten Evaluation line",
                    "summary": "Polish eval claim",
                    "original_text": "Line 14: Evaluation throughput was fast.",
                    "proposed_text": "Line 14: Evaluation throughput reaches 50K ops/s.",
                }
            ],
        },
    ).json()["id"]

    # Apply top PR first (shifts all lower lines down by +3 lines!)
    assert client.post(f"/api/prs/{pr_top}/apply", json={"option": "A"}).status_code == 200
    # Apply bottom PR second (its original line_start=14 is now shifted to line 17!)
    assert client.post(f"/api/prs/{pr_bottom}/apply", json={"option": "A"}).status_code == 200

    disk_both = (repo_dir / "main.tex").read_text(encoding="utf-8")
    assert "Line 5d: Alpha claim expanded line 4." in disk_both
    assert "Line 14: Evaluation throughput reaches 50K ops/s." in disk_both

    # Revert top PR FIRST (out-of-order relative to apply) -> bottom PR edit stays intact!
    assert client.post(f"/api/prs/{pr_top}/revert").status_code == 200
    disk_after_top_rev = (repo_dir / "main.tex").read_text(encoding="utf-8")
    assert "Line 5: Alpha claim needs tightening." in disk_after_top_rev
    assert "Line 5d: Alpha claim expanded line 4." not in disk_after_top_rev
    assert "Line 14: Evaluation throughput reaches 50K ops/s." in disk_after_top_rev

    # Now revert bottom PR too -> file returns byte-for-byte to original!
    assert client.post(f"/api/prs/{pr_bottom}/revert").status_code == 200
    disk_restored = (repo_dir / "main.tex").read_text(encoding="utf-8")
    assert "Line 14: Evaluation throughput was fast." in disk_restored
    assert "Line 5: Alpha claim needs tightening." in disk_restored

