"""Security, RBAC matrix, sandbox isolation, and CollabHub regression tests."""

from __future__ import annotations

import io
from pathlib import Path
import zipfile

from fastapi.testclient import TestClient
import pycrdt
import pytest
from starlette.websockets import WebSocketDisconnect

from paperops.api import create_app
from paperops.collab import (
    MSG_SYNC,
    SYNC_STEP1,
    SYNC_STEP2,
    encode_sync_step1,
    encode_sync_update,
    read_varbytes,
    read_varuint,
)


def _make_zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


def _setup_multiuser_env(tmp_path: Path, *, allow_makefile: bool = False):
    data_dir = tmp_path / "sec_data"
    ws_root = tmp_path / "sec_ws"
    app = create_app(
        data_dir=data_dir,
        server_mode=True,
        workspace_root=ws_root,
        allow_makefile=allow_makefile,
    )

    admin = TestClient(app)
    r = admin.post(
        "/api/auth/setup",
        json={"handle": "alice", "display_name": "Alice", "password": "password123"},
    )
    assert r.status_code == 200

    repo_resp = admin.post(
        "/api/repos/import-zip",
        data={"name": "SecPaper", "venue": "ICML"},
        files={
            "file": (
                "paper.zip",
                _make_zip(
                    {
                        "main.tex": b"\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n",
                        "sections/intro.tex": b"Line 1\nLine 2\nLine 3\nLine 4\n",
                        "sections/eval.tex": b"Eval 1\nEval 2\nEval 3\n",
                        "references.bib": b"@article{k2025, title={T}, author={A}, year={2025}}\n",
                    }
                ),
                "application/zip",
            )
        },
    )
    assert repo_resp.status_code == 200, repo_resp.text
    repo = repo_resp.json()["repo"]
    repo_id = repo["id"]

    # Create editor, commenter, and outsider users
    inv_ed = admin.post(f"/api/repos/{repo_id}/invites", json={"project_role": "editor"}).json()["code"]
    inv_cm = admin.post(f"/api/repos/{repo_id}/invites", json={"project_role": "commenter"}).json()["code"]

    editor = TestClient(app)
    assert editor.post(
        "/api/auth/register",
        json={"invite_code": inv_ed, "handle": "bob", "display_name": "Bob", "password": "password123"},
    ).status_code == 200

    commenter = TestClient(app)
    assert commenter.post(
        "/api/auth/register",
        json={"invite_code": inv_cm, "handle": "carol", "display_name": "Carol", "password": "password123"},
    ).status_code == 200

    # Outsider registers via a separate repo invite and has zero membership on repo_id
    repo2 = admin.post(
        "/api/repos/import-zip",
        data={"name": "OtherPaper", "venue": "ICML"},
        files={"file": ("p2.zip", _make_zip({"main.tex": b"Hi\n"}), "application/zip")},
    ).json()["repo"]
    inv_out = admin.post(f"/api/repos/{repo2['id']}/invites", json={"project_role": "editor"}).json()["code"]
    outsider = TestClient(app)
    assert outsider.post(
        "/api/auth/register",
        json={"invite_code": inv_out, "handle": "eve", "display_name": "Eve", "password": "password123"},
    ).status_code == 200

    return app, ws_root, repo, admin, editor, commenter, outsider


def test_rbac_matrix_outsider_and_commenter(tmp_path: Path) -> None:
    _, _, repo, admin, editor, commenter, outsider = _setup_multiuser_env(tmp_path)
    repo_id = repo["id"]

    # 1. Verify repo_role is exposed properly to each user
    assert commenter.get("/api/repos").json()[0]["repo_role"] == "commenter"
    assert editor.get("/api/repos").json()[0]["repo_role"] == "editor"
    assert commenter.get(f"/api/repos/{repo_id}/overview").json()["repo"]["repo_role"] == "commenter"

    # 2. Outsider gets 403 across ALL repo endpoints
    for method, url, kwargs in [
        ("get", f"/api/repos/{repo_id}/overview", {}),
        ("get", f"/api/repos/{repo_id}/files", {}),
        ("get", f"/api/repos/{repo_id}/file", {"params": {"path": "main.tex"}}),
        ("get", f"/api/repos/{repo_id}/search", {"params": {"q": "Line"}}),
        ("get", f"/api/repos/{repo_id}/issues", {}),
        ("get", f"/api/repos/{repo_id}/prs", {}),
        ("get", f"/api/repos/{repo_id}/comments", {}),
        ("get", f"/api/repos/{repo_id}/changes", {}),
        ("get", f"/api/repos/{repo_id}/git/history", {}),
        ("get", f"/api/repos/{repo_id}/export/preview", {}),
        ("post", f"/api/repos/{repo_id}/export/zip", {"json": {}}),
        ("get", f"/api/repos/{repo_id}/symbols", {}),
        ("get", f"/api/repos/{repo_id}/outline", {}),
        ("get", f"/api/repos/{repo_id}/format-check", {}),
        ("get", f"/api/repos/{repo_id}/watch/wait", {"params": {"timeout": 0.05}}),
        ("post", "/api/watch/heartbeat", {"json": {"repo_id": repo_id, "state": "listening"}}),
        ("post", "/api/agent/prompt", {"json": {"repo_id": repo_id, "mode": "review"}}),
    ]:
        res = getattr(outsider, method)(url, **kwargs)
        assert res.status_code == 403, f"Outsider should get 403 on {method.upper()} {url}, got {res.status_code}"

    # 3. Commenter can read & comment, but CANNOT mutate files, PRs, issues, git, settings, or rules
    assert commenter.get(f"/api/repos/{repo_id}/files").status_code == 200
    iss = commenter.post(
        f"/api/repos/{repo_id}/issues",
        json={"file": "sections/intro.tex", "line_start": 1, "title": "Reviewer note"},
    )
    assert iss.status_code == 200
    issue_id = iss.json()["id"]

    # Create a comment as admin and verify commenter cannot delete/edit admin's comment
    admin_cmt = admin.post(
        f"/api/repos/{repo_id}/comments",
        json={"target_type": "issue", "target_id": issue_id, "body": "Admin note"},
    ).json()["comment"]
    assert commenter.delete(f"/api/repos/{repo_id}/comments/{admin_cmt['id']}").status_code == 403
    assert commenter.patch(
        f"/api/repos/{repo_id}/comments/{admin_cmt['id']}", json={"body": "Hacked"}
    ).status_code == 403

    # Commenter CAN delete their own comment
    carol_cmt = commenter.post(
        f"/api/repos/{repo_id}/comments",
        json={"target_type": "issue", "target_id": issue_id, "body": "Carol note"},
    ).json()["comment"]
    assert commenter.delete(f"/api/repos/{repo_id}/comments/{carol_cmt['id']}").status_code == 200

    # Create a PR as editor so we can test commenter attempting apply/reject
    pr = editor.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": issue_id,
            "file": "sections/intro.tex",
            "line_start": 1,
            "line_end": 1,
            "options": [
                {
                    "label": "A",
                    "title": "Plan A",
                    "original_text": "Line 1",
                    "proposed_text": "Line 1 edited",
                }
            ],
        },
    ).json()
    pr_id = pr["id"]

    for method, url, kwargs in [
        ("put", f"/api/repos/{repo_id}/file", {"json": {"path": "sections/intro.tex", "content": "hacked"}}),
        ("post", f"/api/repos/{repo_id}/file/create", {"json": {"path": "new.tex", "content": "x"}}),
        ("post", f"/api/repos/{repo_id}/files/rename", {"json": {"old_path": "sections/intro.tex", "new_path": "sections/i2.tex"}}),
        ("post", f"/api/repos/{repo_id}/files/mkdir", {"json": {"path": "newdir"}}),
        ("delete", f"/api/repos/{repo_id}/files", {"params": {"path": "sections/intro.tex"}}),
        ("patch", f"/api/repos/{repo_id}/sections", {"json": {"file": "sections/intro.tex", "status": "verified"}}),
        ("post", f"/api/repos/{repo_id}/audit", {}),
        ("post", f"/api/repos/{repo_id}/compile", {"json": {"engine": "auto"}}),
        ("post", f"/api/repos/{repo_id}/prs", {"json": {"file": "sections/intro.tex", "line_start": 1, "options": [{"label": "A", "title": "t", "original_text": "Line 1", "proposed_text": "X"}]}}),
        ("post", f"/api/repos/{repo_id}/prs/batch-apply", {"json": {"pr_ids": [pr_id]}}),
        ("post", f"/api/repos/{repo_id}/prs/batch-dismiss", {"json": {"pr_ids": [pr_id]}}),
        ("post", f"/api/prs/{pr_id}/apply", {"json": {"option": "A"}}),
        ("post", f"/api/prs/{pr_id}/reject", {"json": {"reason": "no"}}),
        ("patch", f"/api/issues/{issue_id}", {"json": {"status": "resolved"}}),
        ("post", f"/api/repos/{repo_id}/git/milestone", {"json": {"message": "m"}}),
        ("post", f"/api/repos/{repo_id}/git/init", {"json": {}}),
        ("patch", "/api/settings", {"json": {"review_language": "en"}}),
        ("post", "/api/rules", {"json": {"pattern": "foo", "description": "bar"}}),
    ]:
        res = getattr(commenter, method)(url, **kwargs)
        assert res.status_code == 403, f"Commenter should get 403 on {method.upper()} {url}, got {res.status_code}"

    # Global watch/wait?repo_id=* must NOT leak repo_id's pending comments to outsider
    admin.post(
        f"/api/repos/{repo_id}/comments",
        json={"target_type": "issue", "target_id": issue_id, "body": "@agent secret", "trigger_agent": True},
    )
    w_out = outsider.get("/api/watch/wait", params={"repo_id": "*", "timeout": 0.05}).json()
    assert all(c["repo_id"] != repo_id for c in w_out["comments"])


def test_repo_hijack_and_invite_downgrade_blocked(tmp_path: Path) -> None:
    _, ws_root, repo, admin, editor, _, outsider = _setup_multiuser_env(tmp_path)
    repo_id = repo["id"]

    # Outsider cannot call POST /api/repos at all in server mode
    assert outsider.post("/api/repos", json={"name": "Hijack", "path": repo["path"]}).status_code == 403
    # Admin cannot register workspace_root itself or an existing/nested repo path
    assert admin.post("/api/repos", json={"name": "Root", "path": str(ws_root)}).status_code == 403
    assert admin.post("/api/repos", json={"name": "Dup", "path": repo["path"]}).status_code == 409
    assert admin.post("/api/repos", json={"name": "Sub", "path": str(Path(repo["path"]) / "sections")}).status_code == 409

    # Owner accepting a commenter invite must NEVER downgrade their own role
    inv_cm = admin.post(f"/api/repos/{repo_id}/invites", json={"project_role": "commenter"}).json()["code"]
    acc = admin.post(f"/api/auth/invites/{inv_cm}/accept")
    assert acc.status_code == 200
    assert acc.json()["role"] == "owner"

    # Editor cannot escape their per-user workspace namespace
    r_esc = editor.post(
        "/api/repos/create",
        json={"name": "Escape", "directory": str(Path(repo["path"]) / "sub")},
    )
    assert r_esc.status_code == 403


def test_sandbox_git_latexmkrc_makefile_svg_ssrf_and_zip(tmp_path: Path) -> None:
    _, _, repo, admin, editor, commenter, outsider = _setup_multiuser_env(tmp_path, allow_makefile=False)
    repo_id = repo["id"]
    repo_dir = Path(repo["path"])
    (repo_dir / ".git").mkdir(exist_ok=True)
    (repo_dir / ".git" / "config").write_text("[core]\nsecret=1\n", encoding="utf-8")
    (repo_dir / ".latexmkrc").write_text("system('id');\n", encoding="utf-8")

    # 1. .git/config and .latexmkrc blocked across HTTP file read, write, rename, and Yjs WS
    assert admin.get(f"/api/repos/{repo_id}/file", params={"path": ".git/config"}).status_code == 403
    assert admin.get(f"/api/repos/{repo_id}/file", params={"path": ".latexmkrc"}).status_code == 403
    assert admin.put(f"/api/repos/{repo_id}/file", json={"path": ".latexmkrc", "content": "x"}).status_code == 403
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with admin.websocket_connect(f"/ws/yjs/{repo_id}?path=.git/config"):
            pass
    assert exc_info.value.code == 4403

    # 2. Makefile blocked by default in server_mode (allow_makefile=False)
    assert admin.put(f"/api/repos/{repo_id}/file", json={"path": "Makefile", "content": "all:\n\techo hi\n"}).status_code == 403
    assert admin.post(
        f"/api/repos/{repo_id}/files/rename",
        json={"old_path": "sections/eval.tex", "new_path": "Makefile"},
    ).status_code == 400
    comp = admin.post(f"/api/repos/{repo_id}/compile", json={"engine": "makefile"}).json()
    assert comp["ok"] is False
    assert comp["error_code"] == "MAKEFILE_DISABLED"

    # 3. open-pdf disabled in server mode
    assert admin.post(f"/api/repos/{repo_id}/open-pdf").status_code == 403

    # 4. SVG attachment gets CSP sandbox + nosniff and is blocked for outsiders
    up_svg = commenter.post(
        f"/api/repos/{repo_id}/attachments",
        files={"file": ("xss.svg", b"<svg onload=alert(1)></svg>", "image/svg+xml")},
    )
    assert up_svg.status_code == 200
    svg_url = up_svg.json()["url"]
    assert outsider.get(svg_url).status_code == 403
    r_svg = commenter.get(svg_url)
    assert r_svg.status_code == 200
    assert "sandbox" in (r_svg.headers.get("content-security-policy") or "")
    assert r_svg.headers.get("x-content-type-options") == "nosniff"

    # 5. /api/local-image blocks absolute host paths in server mode
    assert admin.get("/api/local-image", params={"path": "/tmp/a.png", "repo_id": repo_id}).status_code == 403
    assert admin.get("/api/local-image", params={"path": "file:///tmp/a.png", "repo_id": repo_id}).status_code == 403

    # 6. git clone blocks loopback/private/metadata SSRF
    assert admin.post(
        "/api/repos/clone",
        json={"name": "SSRF1", "git_url": "http://127.0.0.1:8789/repo.git"},
    ).status_code == 403
    assert admin.post(
        "/api/repos/clone",
        json={"name": "SSRF2", "git_url": "http://169.254.169.254/latest/meta-data"},
    ).status_code == 403

    # 7. import-zip skips .git, .latexmkrc, and Makefile when allow_makefile=False
    r_zip = admin.post(
        "/api/repos/import-zip",
        data={"name": "ZipFilter", "venue": "ICML"},
        files={
            "file": (
                "evil.zip",
                _make_zip(
                    {
                        "main.tex": b"OK\n",
                        "Makefile": b"all:\n\tid\n",
                        "sub/.latexmkrc": b"system('id');\n",
                        "sub/.git/config": b"bad\n",
                    }
                ),
                "application/zip",
            )
        },
    )
    assert r_zip.status_code == 200
    zdir = Path(r_zip.json()["repo"]["path"])
    assert (zdir / "main.tex").is_file()
    assert not (zdir / "Makefile").exists()
    assert not (zdir / "sub" / ".latexmkrc").exists()
    assert not (zdir / "sub" / ".git" / "config").exists()

    # 8. With allow_makefile=True, owner/admin CAN edit Makefile, while editor still cannot
    _, _, repo_m, admin_m, editor_m, _, _ = _setup_multiuser_env(tmp_path / "mk_ok", allow_makefile=True)
    assert admin_m.put(
        f"/api/repos/{repo_m['id']}/file",
        json={"path": "Makefile", "content": "all:\n\tpdflatex main.tex\n"},
    ).status_code == 200
    assert editor_m.put(
        f"/api/repos/{repo_m['id']}/file",
        json={"path": "Makefile", "content": "all:\n\techo hacked\n"},
    ).status_code == 403


def test_collab_delete_eviction_and_multi_hunk_batch_apply(tmp_path: Path) -> None:
    app, _, repo, admin, editor, _, _ = _setup_multiuser_env(tmp_path)
    repo_id = repo["id"]
    repo_dir = Path(repo["path"])

    # 1. Deleting a file while a dirty Yjs room is open must NOT resurrect the file on disconnect
    doc = pycrdt.Doc()
    with admin.websocket_connect(f"/ws/yjs/{repo_id}?path=sections/eval.tex") as ws:
        _ = ws.receive_bytes()  # server SyncStep1
        ws.send_bytes(encode_sync_step1(doc.get_state()))
        frame2 = ws.receive_bytes()
        _, off = read_varuint(frame2, 0)
        _, off = read_varuint(frame2, off)
        upd, _ = read_varbytes(frame2, off)
        doc.apply_update(upd)

        sv = doc.get_state()
        ytext = doc.get("codemirror", type=pycrdt.Text)
        with doc.transaction():
            ytext += "% unsaved edit\n"
        ws.send_bytes(encode_sync_update(doc.get_update(sv)))

        # Another collaborator deletes sections/eval.tex
        r_del = editor.delete(f"/api/repos/{repo_id}/files", params={"path": "sections/eval.tex"})
        assert r_del.status_code == 200

    assert not (repo_dir / "sections" / "eval.tex").exists()

    # 2. batch-apply detects overlap on secondary multi-hunk edits across different primary files!
    pr1 = admin.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "main.tex",
            "line_start": 1,
            "line_end": 1,
            "options": [
                {
                    "label": "A",
                    "title": "PR1",
                    "edits": [
                        {
                            "file": "main.tex",
                            "line_start": 1,
                            "line_end": 1,
                            "original_text": "\\documentclass{article}",
                            "proposed_text": "\\documentclass[10pt]{article}",
                        },
                        {
                            "file": "sections/intro.tex",
                            "line_start": 2,
                            "line_end": 2,
                            "original_text": "Line 2",
                            "proposed_text": "Line 2 by PR1",
                        },
                    ],
                }
            ],
        },
    ).json()
    pr2 = admin.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "sections/intro.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "PR2",
                    "original_text": "Line 2",
                    "proposed_text": "Line 2 by PR2",
                }
            ],
        },
    ).json()

    r_conflict = admin.post(
        f"/api/repos/{repo_id}/prs/batch-apply",
        json={"pr_ids": [pr1["id"], pr2["id"]]},
    )
    assert r_conflict.status_code == 409


def test_patcher_overlap_store_atomic_and_comment_spoofing(tmp_path: Path) -> None:
    from paperops.store import discover_tex_sections

    app, _, repo, admin, editor, commenter, _ = _setup_multiuser_env(tmp_path)
    repo_id = repo["id"]
    repo_dir = Path(repo["path"])

    # 1. discover_tex_sections preserves escaped \% inside section title
    (repo_dir / "sections" / "perf.tex").write_text(
        "\\section{99\\% Faster Indexing}\nBody text % trailing comment\n",
        encoding="utf-8",
    )
    sections = dict(discover_tex_sections(repo_dir))
    assert "99\\% Faster Indexing" in sections["sections/perf.tex"]

    # 2. Intra-PR overlapping hunks are rejected cleanly with 409
    pr_overlap = admin.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "sections/intro.tex",
            "line_start": 1,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Overlapping hunks",
                    "edits": [
                        {
                            "file": "sections/intro.tex",
                            "line_start": 1,
                            "line_end": 2,
                            "original_text": "Line 1\nLine 2",
                            "proposed_text": "Line 1A\nLine 2A",
                        },
                        {
                            "file": "sections/intro.tex",
                            "line_start": 2,
                            "line_end": 3,
                            "original_text": "Line 2\nLine 3",
                            "proposed_text": "Line 2B\nLine 3B",
                        },
                    ],
                }
            ],
        },
    ).json()
    res_ov = admin.post(f"/api/prs/{pr_overlap['id']}/apply", json={"option": "A"})
    assert res_ov.status_code == 409

    # 3. Duplicate handle during invite registration must NOT burn single-use invite
    inv_one = admin.post(
        f"/api/repos/{repo_id}/invites",
        json={"project_role": "commenter", "max_uses": 1},
    ).json()["code"]
    anon = TestClient(app)
    dup = anon.post(
        "/api/auth/register",
        json={
            "invite_code": inv_one,
            "handle": "alice",
            "display_name": "Fake Alice",
            "password": "password123",
        },
    )
    assert dup.status_code == 409
    # Now register a fresh handle with the same single-use invite — must succeed!
    ok_reg = anon.post(
        "/api/auth/register",
        json={
            "invite_code": inv_one,
            "handle": "dave",
            "display_name": "Dave",
            "password": "password123",
        },
    )
    assert ok_reg.status_code == 200

    # 4. Human session cookie cannot spoof author="advisor" or another human's author_id
    iss = commenter.post(
        f"/api/repos/{repo_id}/issues",
        json={"file": "sections/intro.tex", "line_start": 1, "title": "Spoof test"},
    ).json()
    spoof = commenter.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": iss["id"],
            "author": "advisor",
            "author_id": "alice",
            "author_name": "Alice",
            "body": "Impersonation attempt",
        },
    )
    assert spoof.status_code == 200
    saved_c = spoof.json()["comment"]
    assert saved_c["author"] == "user"
    assert saved_c["author_id"] == "carol"

    # 5. touch_working_watcher(repo_id) without handle does not clobber multiple named agents
    store = app.state.ctx.store()
    store.upsert_watcher_session(repo_id, "claude", state="listening", display_name="Claude")
    store.upsert_watcher_session(repo_id, "codex", state="listening", display_name="Codex")
    assert store.touch_working_watcher(repo_id) == 0
    sessions = {s["handle"]: s["state"] for s in store.list_watcher_sessions(repo_id)}
    assert sessions["claude"] == "listening"
    assert sessions["codex"] == "listening"


def test_mcp_cli_and_corrupt_pdf_hardening(tmp_path: Path) -> None:
    from paperops.auditors.format_audit import check_pdf_format
    from paperops.cli import _is_loopback_url, _should_bypass_proxy
    from paperops.mcp_server import dispatch_tool_call, handle_jsonrpc_message
    from paperops.models import PaperRepo
    from paperops.store import PaperOpsStore

    # 1. Proxy bypass & loopback detection
    assert _is_loopback_url("http://127.0.0.1:8789") is True
    assert _is_loopback_url("http://localhost:8789") is True
    assert _is_loopback_url("http://[::1]:8789") is True
    assert _is_loopback_url("http://10.0.0.5:8789") is False
    assert _should_bypass_proxy("http://10.0.0.5:8789") is True
    assert _should_bypass_proxy("https://paperops.example.com") is False

    # 2. Corrupt PDF in format_audit returns clean available=False instead of crashing
    bad_pdf = tmp_path / "broken.pdf"
    bad_pdf.write_bytes(b"not a valid pdf")
    rep = check_pdf_format(tmp_path, bad_pdf)
    assert rep["available"] is False
    assert "Failed to open PDF" in rep["error"]

    # 3. MCP handles non-dict params safely and preserves empty-string Plan B
    resp = handle_jsonrpc_message({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": "bad"})
    assert resp is not None and "result" in resp

    data_dir = tmp_path / "mcp_data"
    repo_dir = tmp_path / "mcp_repo"
    repo_dir.mkdir()
    (repo_dir / "main.tex").write_text("Line 1\nLine 2\n", encoding="utf-8")
    store = PaperOpsStore(data_dir=data_dir)
    repo = store.create_repo(PaperRepo(name="McpPaper", path=str(repo_dir)))

    pr_res = dispatch_tool_call(
        "paperops_create_pr",
        {
            "repo": repo.id,
            "file": "main.tex",
            "line_start": 1,
            "original_text": "Line 1",
            "plan_a_title": "Edit",
            "plan_a_text": "Line 1 edited",
            "plan_b_title": "Delete line",
            "plan_b_text": "",
        },
        data_dir=data_dir,
    )
    assert len(pr_res["pr"]["options"]) == 2
    assert pr_res["pr"]["options"][1]["proposed_text"] == ""
