"""Tests for Overleaf/Git bidirectional sync and Server Admin Ops Panel."""

from __future__ import annotations

from pathlib import Path
import subprocess

from fastapi.testclient import TestClient

from paperops.api import create_app
from paperops.git_sync import decrypt_secret, encrypt_secret, normalize_remote_url


def _git(cwd: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=True,
    )


def test_overleaf_url_normalization_and_secret_encryption(tmp_path: Path) -> None:
    url, provider, user = normalize_remote_url(
        "https://www.overleaf.com/project/65f1a2b3c4d5e6f7a8b9c0d1"
    )
    assert url == "https://git.overleaf.com/65f1a2b3c4d5e6f7a8b9c0d1"
    assert provider == "overleaf"
    assert user == "git"

    url2, provider2, user2 = normalize_remote_url("https://github.com/org/paper.git")
    assert url2 == "https://github.com/org/paper.git"
    assert provider2 == "github"
    assert user2 == "x-access-token"

    blob = encrypt_secret("olp_super_secret_token_123", data_dir=tmp_path)
    assert blob.startswith("v1:")
    assert "olp_super_secret_token_123" not in blob
    assert decrypt_secret(blob, data_dir=tmp_path) == "olp_super_secret_token_123"
    # Tampered ciphertext must fail authentication tag check
    tampered = blob[:-2] + ("AA" if not blob.endswith("AA") else "BB")
    assert decrypt_secret(tampered, data_dir=tmp_path) == ""


def test_git_sync_push_pull_and_safe_conflict_abort(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    bare_remote = tmp_path / "remote.git"
    bare_remote.mkdir()
    _git(bare_remote, "init", "--bare", "-b", "master")

    # Seed remote with initial commit from a simulated Overleaf collaborator
    ol_work = tmp_path / "overleaf_sim"
    ol_work.mkdir()
    _git(ol_work, "init", "-b", "master")
    (ol_work / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nLine A\n\\end{document}\n",
        encoding="utf-8",
    )
    _git(ol_work, "add", "-A")
    _git(ol_work, "commit", "-m", "Initial Overleaf draft")
    _git(ol_work, "remote", "add", "origin", str(bare_remote))
    _git(ol_work, "push", "-u", "origin", "master")

    # Clone into PaperOps local workspace
    paper_dir = tmp_path / "paper_local"
    _git(tmp_path, "clone", str(bare_remote), str(paper_dir))

    app = create_app(data_dir=data_dir, server_mode=False)
    client = TestClient(app)
    r = client.post(
        "/api/repos",
        json={"name": "SyncPaper", "path": str(paper_dir), "main_tex": "main.tex"},
    )
    assert r.status_code == 200
    repo_id = r.json()["id"]

    # Configure remote with token and ensure token never leaks into .git/config or API status
    cfg = client.put(
        f"/api/repos/{repo_id}/git/sync/remote",
        json={
            "remote_url": str(bare_remote),
            "branch": "master",
            "git_token": "olp_secret_never_leak",
        },
    )
    assert cfg.status_code == 200
    st = cfg.json()
    assert st["configured"] is True
    assert st["has_token"] is True
    assert "olp_secret_never_leak" not in str(st)
    assert "olp_secret_never_leak" not in (paper_dir / ".git" / "config").read_text(encoding="utf-8")

    # Local edit -> Push to remote
    (paper_dir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nLine A updated in PaperOps\n\\end{document}\n",
        encoding="utf-8",
    )
    push_res = client.post(
        f"/api/repos/{repo_id}/git/sync/push",
        json={"commit_message": "Edit from PaperOps"},
    )
    assert push_res.status_code == 200
    assert push_res.json()["ok"] is True
    assert push_res.json()["status"] == "pushed"

    # Collaborator edits another file on Overleaf -> Pull into PaperOps
    _git(ol_work, "pull", "origin", "master")
    (ol_work / "appendix.tex").write_text("\\section{Appendix}\nFrom Overleaf\n", encoding="utf-8")
    _git(ol_work, "add", "-A")
    _git(ol_work, "commit", "-m", "Advisor added appendix on Overleaf")
    _git(ol_work, "push", "origin", "master")

    st_after = client.get(f"/api/repos/{repo_id}/git/sync/status?fetch=true").json()
    assert st_after["behind"] == 1
    assert st_after["ahead"] == 0

    # Pushing before pulling should return remote_ahead (never force push)
    (paper_dir / "notes.txt").write_text("local note\n", encoding="utf-8")
    blocked_push = client.post(
        f"/api/repos/{repo_id}/git/sync/push", json={"commit_message": "Local note"}
    )
    assert blocked_push.status_code == 200
    assert blocked_push.json()["status"] == "remote_ahead"

    pull_res = client.post(f"/api/repos/{repo_id}/git/sync/pull")
    assert pull_res.status_code == 200
    assert pull_res.json()["status"] == "pulled"
    assert (paper_dir / "appendix.tex").is_file()

    # Concurrent conflicting edits on main.tex -> Pull aborts cleanly without leaving conflict markers
    (ol_work / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nAdvisor version of Line A\n\\end{document}\n",
        encoding="utf-8",
    )
    _git(ol_work, "add", "-A")
    _git(ol_work, "commit", "-m", "Advisor conflict edit")
    _git(ol_work, "push", "origin", "master")

    (paper_dir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nStudent conflicting version of Line A\n\\end{document}\n",
        encoding="utf-8",
    )
    conflict_res = client.post(f"/api/repos/{repo_id}/git/sync/pull")
    assert conflict_res.status_code == 200
    body = conflict_res.json()
    assert body["ok"] is False
    assert body["status"] == "conflict"
    assert "main.tex" in body["conflict_files"]
    # Crucial: local manuscript is preserved cleanly with zero conflict markers!
    content_after = (paper_dir / "main.tex").read_text(encoding="utf-8")
    assert "<<<<<<<" not in content_after
    assert "Student conflicting version of Line A" in content_after


def test_server_admin_ops_panel_rbac_and_lifecycle(tmp_path: Path) -> None:
    app = create_app(
        data_dir=tmp_path / "data",
        server_mode=True,
        workspace_root=tmp_path / "workspaces",
    )
    admin_client = TestClient(app)
    r_setup = admin_client.post(
        "/api/auth/setup",
        json={"handle": "boss", "display_name": "Boss", "password": "password123"},
    )
    assert r_setup.status_code == 200
    admin_id = r_setup.json()["user"]["id"]

    # Create server-wide registration invite
    inv_res = admin_client.post("/api/admin/invites", json={"max_uses": 5, "expires_hours": 24})
    assert inv_res.status_code == 200
    inv_code = inv_res.json()["code"]
    assert inv_res.json()["repo_id"] is None

    # Register a regular labmate via server invite
    member_client = TestClient(app)
    r_reg = member_client.post(
        "/api/auth/register",
        json={
            "invite_code": inv_code,
            "handle": "alice",
            "display_name": "Alice",
            "password": "password123",
        },
    )
    assert r_reg.status_code == 200
    alice_id = r_reg.json()["user"]["id"]

    # Member must get 403 on all admin routes
    assert member_client.get("/api/admin/overview").status_code == 403
    assert member_client.post("/api/admin/invites", json={}).status_code == 403
    assert (
        member_client.patch(f"/api/admin/users/{alice_id}", json={"role": "admin"}).status_code
        == 403
    )
    assert member_client.delete(f"/api/admin/users/{admin_id}").status_code == 403

    # Admin overview returns users, server info, invites, and zero password hashes
    ov_res = admin_client.get("/api/admin/overview")
    assert ov_res.status_code == 200
    ov = ov_res.json()
    assert ov["server"]["server_mode"] is True
    assert len(ov["users"]) == 2
    assert "password_hash" not in str(ov)
    assert len(ov["server_invites"]) == 1

    # Admin cannot self-demote or self-delete
    assert (
        admin_client.patch(f"/api/admin/users/{admin_id}", json={"role": "member"}).status_code
        == 400
    )
    assert admin_client.delete(f"/api/admin/users/{admin_id}").status_code == 400

    # Admin promotes Alice, resets her password (invalidating old session), then deletes her
    upd = admin_client.patch(
        f"/api/admin/users/{alice_id}",
        json={"role": "admin", "reset_password": "newpassword999"},
    )
    assert upd.status_code == 200
    assert upd.json()["user"]["role"] == "admin"
    assert upd.json()["password_reset"] is True
    # Alice's old session cookie must now be rejected
    assert member_client.get("/api/repos").status_code == 401
    # Alice can log in with the reset password
    relogin = member_client.post(
        "/api/auth/login", json={"handle": "alice", "password": "newpassword999"}
    )
    assert relogin.status_code == 200

    # Admin deletes Alice
    del_res = admin_client.delete(f"/api/admin/users/{alice_id}")
    assert del_res.status_code == 200
    assert len(admin_client.get("/api/admin/overview").json()["users"]) == 1
