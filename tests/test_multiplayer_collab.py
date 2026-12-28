"""Tests for PaperOps v0.3 multiplayer server mode: auth, invites, RBAC, workspace sandbox, and Yjs CRDT."""

from __future__ import annotations

import io
from pathlib import Path
import zipfile

from fastapi.testclient import TestClient
import pycrdt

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


def _make_latex_zip() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "demo/main.tex",
            "\\documentclass{article}\n\\begin{document}\nHello lab paper.\n\\end{document}\n",
        )
        zf.writestr("demo/references.bib", "@inproceedings{foo2025, title={Foo}}\n")
    return buf.getvalue()


def test_server_mode_auth_invites_rbac_sandbox_and_human_mentions(tmp_path: Path) -> None:
    data_dir = tmp_path / "server_data"
    ws_root = tmp_path / "workspaces"
    outside_dir = tmp_path / "outside_secret"
    outside_dir.mkdir()
    (outside_dir / "main.tex").write_text("secret\n", encoding="utf-8")

    app = create_app(data_dir=data_dir, server_mode=True, workspace_root=ws_root)
    anon = TestClient(app)

    # 1. Unauthenticated requests blocked in server mode; auth/status shows needs_setup=True
    assert anon.get("/api/repos").status_code == 401
    st = anon.get("/api/auth/status").json()
    assert st["server_mode"] is True
    assert st["needs_setup"] is True
    assert st["authenticated"] is False

    # 2. Initial admin setup
    admin = TestClient(app)
    r_setup = admin.post(
        "/api/auth/setup",
        json={"handle": "alice", "display_name": "Alice Zhang", "password": "password123"},
    )
    assert r_setup.status_code == 200, r_setup.text
    assert r_setup.json()["user"]["role"] == "admin"

    # Second setup attempt rejected
    assert (
        anon.post(
            "/api/auth/setup",
            json={"handle": "evil", "display_name": "Evil", "password": "password123"},
        ).status_code
        == 409
    )

    # 3. Strict workspace sandbox blocks importing outside paths
    r_escape = admin.post(
        "/api/repos",
        json={"name": "Escape", "path": str(outside_dir)},
    )
    assert r_escape.status_code == 403

    # 4. Upload LaTeX ZIP safely into workspace sandbox
    r_zip = admin.post(
        "/api/repos/import-zip",
        data={"name": "LabPaper", "venue": "OSDI"},
        files={"file": ("paper.zip", _make_latex_zip(), "application/zip")},
    )
    assert r_zip.status_code == 200, r_zip.text
    repo = r_zip.json()["repo"]
    repo_id = repo["id"]
    assert Path(repo["path"]).resolve().is_relative_to(ws_root.resolve())

    # 5. Create invite link for Advisor (commenter role) & register Bob
    r_inv = admin.post(
        f"/api/repos/{repo_id}/invites",
        json={"project_role": "commenter", "max_uses": 5, "expires_hours": 24},
    )
    assert r_inv.status_code == 200
    inv_code = r_inv.json()["code"]
    assert anon.get(f"/api/auth/invites/{inv_code}").json()["repo_name"] == "LabPaper"

    bob = TestClient(app)
    r_reg = bob.post(
        "/api/auth/register",
        json={
            "invite_code": inv_code,
            "handle": "prof_bob",
            "display_name": "Prof. Bob",
            "password": "bobpassword",
        },
    )
    assert r_reg.status_code == 200, r_reg.text
    assert r_reg.json()["joined_repo_id"] == repo_id

    # Bob sees LabPaper, can read files & post comments, CANNOT overwrite .tex (403)
    assert len(bob.get("/api/repos").json()) == 1
    assert bob.get(f"/api/repos/{repo_id}/file", params={"path": "main.tex"}).status_code == 200
    assert (
        bob.put(
            f"/api/repos/{repo_id}/file",
            json={"path": "main.tex", "content": "hacked"},
        ).status_code
        == 403
    )

    # 6. Human @mention (@alice) does NOT mark comment pending for AI Agent; auto-stamps Prof. Bob
    iss = bob.post(
        f"/api/repos/{repo_id}/issues",
        json={"file": "main.tex", "line_start": 3, "rationale": "Clarify opening."},
    ).json()["issue"]

    c_human = bob.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss["id"],
            "body": "@alice 请补充一下这里的实验数字",
            "trigger_agent": False,
        },
    )
    assert c_human.status_code == 200
    cmt = c_human.json()["comment"]
    assert cmt["author_id"] == "prof_bob"
    assert cmt["author_name"] == "Prof. Bob"
    assert cmt["mentions"] == ["alice"]
    assert cmt["status"] == "open"  # Human mention does NOT wake AI Agent!

    # 7. Personal Access Token works with Bearer header for remote Open Agent
    pat_resp = admin.post("/api/auth/tokens", json={"label": "Laptop Agent"})
    assert pat_resp.status_code == 200
    pat = pat_resp.json()["token"]
    assert pat.startswith("po_pat_")

    agent_client = TestClient(app)
    r_pat_status = agent_client.get(
        f"/api/agent/status?repo_id={repo_id}",
        headers={"Authorization": f"Bearer {pat}"},
    )
    assert r_pat_status.status_code == 200


def test_yjs_crdt_coediting_and_workspace_presence(tmp_path: Path) -> None:
    data_dir = tmp_path / "yjs_data"
    ws_root = tmp_path / "workspaces"
    app = create_app(data_dir=data_dir, server_mode=True, workspace_root=ws_root)

    admin = TestClient(app)
    admin.post(
        "/api/auth/setup",
        json={"handle": "alice", "display_name": "Alice", "password": "password123"},
    )
    repo = admin.post(
        "/api/repos/import-zip",
        data={"name": "CoEditPaper", "venue": "ICML"},
        files={"file": ("paper.zip", _make_latex_zip(), "application/zip")},
    ).json()["repo"]
    repo_id = repo["id"]
    inv_code = admin.post(
        f"/api/repos/{repo_id}/invites",
        json={"project_role": "editor"},
    ).json()["code"]

    bob = TestClient(app)
    bob.post(
        "/api/auth/register",
        json={
            "invite_code": inv_code,
            "handle": "bob",
            "display_name": "Bob",
            "password": "password123",
        },
    )

    def _sync_handshake(ws, doc: pycrdt.Doc) -> None:
        # Receive server SyncStep1
        frame = ws.receive_bytes()
        mtype, off = read_varuint(frame, 0)
        assert mtype == MSG_SYNC
        stype, off = read_varuint(frame, off)
        assert stype == SYNC_STEP1
        # Send client SyncStep1 to pull initial document text
        ws.send_bytes(encode_sync_step1(doc.get_state()))
        frame2 = ws.receive_bytes()
        mtype2, off2 = read_varuint(frame2, 0)
        assert mtype2 == MSG_SYNC
        stype2, off2 = read_varuint(frame2, off2)
        assert stype2 == SYNC_STEP2
        update, _ = read_varbytes(frame2, off2)
        doc.apply_update(update)

    doc_a = pycrdt.Doc()
    doc_b = pycrdt.Doc()

    with admin.websocket_connect(f"/ws/yjs/{repo_id}?path=main.tex") as ws_a:
        _sync_handshake(ws_a, doc_a)
        text_a = doc_a.get("codemirror", type=pycrdt.Text)
        assert "Hello lab paper." in str(text_a)

        with bob.websocket_connect(f"/ws/yjs/{repo_id}?path=main.tex") as ws_b:
            _sync_handshake(ws_b, doc_b)
            text_b = doc_b.get("codemirror", type=pycrdt.Text)
            assert str(text_b) == str(text_a)

            # Alice edits concurrently and sends Yjs update
            sv_a = doc_a.get_state()
            with doc_a.transaction():
                text_a += "% Edited by Alice\n"
            ws_a.send_bytes(encode_sync_update(doc_a.get_update(sv_a)))

            # Bob receives Alice's live Yjs update
            incoming = ws_b.receive_bytes()
            mtype, off = read_varuint(incoming, 0)
            assert mtype == MSG_SYNC
            stype, off = read_varuint(incoming, off)
            assert stype == SYNC_UPDATE
            upd, _ = read_varbytes(incoming, off)
            doc_b.apply_update(upd)
            assert "% Edited by Alice\n" in str(text_b)

            # Bob edits concurrently and Alice receives it
            sv_b = doc_b.get_state()
            with doc_b.transaction():
                text_b += "% Edited by Bob\n"
            ws_b.send_bytes(encode_sync_update(doc_b.get_update(sv_b)))

            incoming_a = ws_a.receive_bytes()
            _, off_a = read_varuint(incoming_a, 0)
            _, off_a = read_varuint(incoming_a, off_a)
            upd_a, _ = read_varbytes(incoming_a, off_a)
            doc_a.apply_update(upd_a)
            assert "% Edited by Bob\n" in str(text_a)

    # After both clients disconnect, the merged CRDT text is flushed cleanly to disk!
    disk_text = (Path(repo["path"]) / "main.tex").read_text(encoding="utf-8")
    assert "% Edited by Alice\n" in disk_text
    assert "% Edited by Bob\n" in disk_text

    # Workspace presence WebSocket broadcasts online humans
    with admin.websocket_connect(f"/ws/workspace/{repo_id}") as w_ws:
        msg = w_ws.receive_json()
        assert msg["type"] == "presence"
        assert any(u["handle"] == "alice" for u in msg["users"])

    # Self-bootstrapping /agent-guide.md is publicly readable without auth (zero-skill Open Agent onboarding)
    unauth = TestClient(app)
    r_guide = unauth.get("/agent-guide.md")
    assert r_guide.status_code == 200
    assert "PaperOps Open Agent Guide" in r_guide.text
    assert "/watch/wait" in r_guide.text
    r_guide_api = unauth.get("/api/agent-guide")
    assert r_guide_api.status_code == 200
    assert "Zero-Install HTTP Mode" in r_guide_api.text

    # Remote binary figure upload & comment preview attachment upload
    r_att = admin.post(
        f"/api/repos/{repo_id}/attachments",
        files={"file": ("fig1_preview.png", b"\x89PNG\r\n\x1a\nfake-png-bytes", "image/png")},
    )
    assert r_att.status_code == 200, r_att.text
    att_data = r_att.json()
    assert att_data["url"].startswith(f"/api/repos/{repo_id}/attachments/")
    assert att_data["markdown"].startswith(f"![fig1_preview](/api/repos/{repo_id}/attachments/")
    r_att_get = admin.get(att_data["url"])
    assert r_att_get.status_code == 200
    assert r_att_get.headers.get("x-content-type-options") == "nosniff"
    assert "sandbox" in (r_att_get.headers.get("content-security-policy") or "")

    r_up = admin.post(
        f"/api/repos/{repo_id}/files/upload",
        files={"files": ("fig1.pdf", b"%PDF-1.4\n%fake-figure", "application/pdf")},
        data={"directory": "figures", "overwrite": "true"},
    )
    assert r_up.status_code == 200, r_up.text
    assert (Path(repo["path"]) / "figures" / "fig1.pdf").read_bytes().startswith(b"%PDF-1.4")

    # Regression test: stale pre-restart client reconnecting with an old Y.Doc must NEVER duplicate file content!
    before_text = (Path(repo["path"]) / "main.tex").read_text(encoding="utf-8")
    stale_doc = pycrdt.Doc()
    stale_text = stale_doc.get("codemirror", type=pycrdt.Text)
    with stale_doc.transaction():
        stale_text += before_text
    with admin.websocket_connect(f"/ws/yjs/{repo_id}?path=main.tex") as stale_ws:
        _ = stale_ws.receive_bytes()  # server SyncStep1
        stale_ws.send_bytes(encode_sync_step1(stale_doc.get_state()))
        _ = stale_ws.receive_bytes()  # server SyncStep2
        # Simulate stale browser tab sending full old doc as SyncStep2
        from paperops.collab import encode_sync_step2
        stale_ws.send_bytes(encode_sync_step2(stale_doc.get_update()))
    after_text = (Path(repo["path"]) / "main.tex").read_text(encoding="utf-8")
    assert after_text == before_text
