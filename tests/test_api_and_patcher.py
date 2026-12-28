"""End-to-end integration tests for PaperOps FastAPI endpoints and Minimal-Diff Patcher."""

from __future__ import annotations

from pathlib import Path
import subprocess

from fastapi.testclient import TestClient
import pytest

from paperops.api import create_app


def _git(cwd: Path, args: list[str], author_name: str, author_email: str) -> None:
    env = {
        "GIT_AUTHOR_NAME": author_name,
        "GIT_AUTHOR_EMAIL": author_email,
        "GIT_COMMITTER_NAME": author_name,
        "GIT_COMMITTER_EMAIL": author_email,
        "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
    }
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"git {' '.join(args)} failed: {proc.stderr}"


def _build_minimal_pdf_bytes(num_pages: int = 3) -> bytes:
    """Create a tiny valid-structure PDF blob with /Type /Pages /Count N for page counting."""
    return (
        b"%PDF-1.4\n"
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
        + f"2 0 obj << /Type /Pages /Count {num_pages} /Kids [] >> endobj\n".encode("ascii")
        + b"%%EOF\n"
    )


@pytest.fixture()
def paper_git_repo(tmp_path: Path) -> Path:
    """Create a synthetic LaTeX git repository with both student- and advisor-authored commits."""
    repo_dir = tmp_path / "sample_paper"
    repo_dir.mkdir()

    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n"
        "\\begin{document}\n"
        "\\input{1-intro}\n"
        "\\input{2-design}\n"
        "\\bibliography{references}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )

    (repo_dir / "1-intro.tex").write_text(
        "\\section{Introduction}\n"
        "Crucially, our novel framework gracefully degrades under heavy load.\n"
        "The system achieves significant speedup over the the baseline.\n"
        "See Figure~\\ref{fig:arch} for an overview.\n"
        "\\label{fig:arch}\n"
        "\\label{fig:orphan}\n",
        encoding="utf-8",
    )

    (repo_dir / "2-design.tex").write_text(
        "\\section{Design}\n"
        "Draft placeholder line before advisor revision.\n",
        encoding="utf-8",
    )

    (repo_dir / "references.bib").write_text(
        "@article{smith2024preprint,\n"
        "  author = {Alex Smith},\n"
        "  title = {Fast Storage Engines},\n"
        "  journal = {arXiv preprint arXiv:2401.00001},\n"
        "  year = {2024}\n"
        "}\n",
        encoding="utf-8",
    )

    # Synthetic build artifacts for read-only compile inspection
    build_dir = repo_dir / "output" / "pdf"
    build_dir.mkdir(parents=True)
    (build_dir / "main.pdf").write_bytes(_build_minimal_pdf_bytes(num_pages=12))
    (build_dir / "main.log").write_text(
        "(./main.tex\n"
        "(./1-intro.tex\n"
        "Overfull \\hbox (14.2pt too wide) in paragraph at lines 2--3\n"
        "LaTeX Warning: Reference `sec:missing' on page 1 undefined on input line 4.\n"
        ")\n"
        ")\n",
        encoding="utf-8",
    )

    _git(repo_dir, ["init"], "Student Author", "student@example.edu")
    _git(repo_dir, ["add", "."], "Student Author", "student@example.edu")
    _git(
        repo_dir,
        ["commit", "-m", "Initial student draft"],
        "Student Author",
        "student@example.edu",
    )

    # Second commit by advisor polishing 2-design.tex
    (repo_dir / "2-design.tex").write_text(
        "\\section{Design}\n"
        "Our scheduler pipelines asynchronous reads directly behind tile execution to hide tail latency.\n"
        "Each worker maintains a bounded per-core hash table sized to remain resident in private L2 cache.\n",
        encoding="utf-8",
    )
    _git(repo_dir, ["add", "2-design.tex"], "Prof. Advisor", "advisor@example.edu")
    _git(
        repo_dir,
        ["commit", "-m", "Advisor prose polish on Design"],
        "Prof. Advisor",
        "advisor@example.edu",
    )

    return repo_dir


@pytest.fixture()
def client(tmp_path: Path) -> TestClient:
    """Create an isolated FastAPI TestClient backed by a temp data directory."""
    data_dir = tmp_path / "paperops_data"
    app = create_app(data_dir=data_dir)
    return TestClient(app)


def _register_repo(client: TestClient, repo_dir: Path) -> dict:
    resp = client.post(
        "/api/repos",
        json={
            "name": "SampleSys",
            "path": str(repo_dir),
            "main_tex": "main.tex",
            "bib_file": "references.bib",
            "venue": "OSDI",
            "advisor_authors": ["Prof. Advisor", "advisor@example.edu"],
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_health_and_repo_lifecycle(client: TestClient, paper_git_repo: Path) -> None:
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    repos = client.get("/api/repos").json()
    assert len(repos) == 1
    assert repos[0]["id"] == repo_id

    overview = client.get(f"/api/repos/{repo_id}/overview")
    assert overview.status_code == 200
    data = overview.json()
    assert data["repo"]["name"] == "SampleSys"
    assert data["stats"]["total_sections"] >= 2
    assert any(s["file"] == "1-intro.tex" for s in data["sections"])

    deleted = client.delete(f"/api/repos/{repo_id}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert client.get("/api/repos").json() == []


def test_audit_issues_and_section_states(client: TestClient, paper_git_repo: Path) -> None:
    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    audit_resp = client.post(f"/api/repos/{repo_id}/audit?check_dblp=false")
    assert audit_resp.status_code == 200, audit_resp.text
    audit_data = audit_resp.json()
    assert audit_data["created"] >= 3
    assert audit_data["total_open"] >= 3

    issues = client.get(f"/api/repos/{repo_id}/issues").json()
    assert len(issues) >= 3
    sources = {i["source"] for i in issues}
    assert "bib" in sources or "audit" in sources or "de_ai" in sources

    # Create a manual Advisor issue and patch its status
    created_issue = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "advisor",
            "severity": "major",
            "title": "Remove AI filler 'Crucially' and quantify claim",
            "rationale": "State measured tail latency instead of generic phrasing.",
            "snippet": "Crucially, our novel framework gracefully degrades under heavy load.",
        },
    )
    assert created_issue.status_code == 200
    issue_id = created_issue.json()["id"]

    filtered = client.get(f"/api/repos/{repo_id}/issues?source=advisor&severity=major").json()
    assert any(i["id"] == issue_id for i in filtered)

    patched = client.patch(f"/api/issues/{issue_id}", json={"status": "dismissed"})
    assert patched.status_code == 200
    assert patched.json()["status"] == "dismissed"

    # Section state transitions reflected in overview
    sec_resp = client.patch(
        f"/api/repos/{repo_id}/sections",
        json={"file": "1-intro.tex", "status": "verified"},
    )
    assert sec_resp.status_code == 200
    assert sec_resp.json()["status"] == "verified"

    overview = client.get(f"/api/repos/{repo_id}/overview").json()
    assert overview["stats"]["verified_sections"] == 1


def test_pr_plan_ab_apply_revert_and_conflict(client: TestClient, paper_git_repo: Path) -> None:
    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]
    intro_file = paper_git_repo / "1-intro.tex"
    original_content = intro_file.read_text(encoding="utf-8")

    issue = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "de_ai",
            "severity": "major",
            "title": "Tighten AI-sounding sentence in Introduction",
        },
    ).json()

    orig_line = "Crucially, our novel framework gracefully degrades under heavy load."
    plan_a = "Our prototype bounds tail latency under heavy load."
    plan_b = "Under saturation, our scheduler keeps P99 latency within 1.2x of unloaded execution."

    pr_resp = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": issue["id"],
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "author_persona": "de_ai",
            "selected_option": "A",
            "options": [
                {
                    "label": "A",
                    "title": "Plan A (Conservative)",
                    "summary": "Minimal word-level tightening",
                    "original_text": orig_line,
                    "proposed_text": plan_a,
                },
                {
                    "label": "B",
                    "title": "Plan B (Quantified)",
                    "summary": "Replace vague claim with concrete bound",
                    "original_text": orig_line,
                    "proposed_text": plan_b,
                },
            ],
        },
    )
    assert pr_resp.status_code == 200, pr_resp.text
    pr = pr_resp.json()
    pr_id = pr["id"]
    assert len(pr["options"]) == 2
    assert "--- a/1-intro.tex" in pr["options"][0]["unified_diff"]
    assert "+++ b/1-intro.tex" in pr["options"][1]["unified_diff"]
    assert pr["guard_blocked"] is False

    # Apply Plan B explicitly
    apply_resp = client.post(
        f"/api/prs/{pr_id}/apply",
        json={"option": "B", "force": False},
    )
    assert apply_resp.status_code == 200, apply_resp.text
    applied_pr = apply_resp.json()["pr"]
    assert applied_pr["status"] == "applied"
    assert applied_pr["selected_option"] == "B"
    assert plan_b in intro_file.read_text(encoding="utf-8")
    assert orig_line not in intro_file.read_text(encoding="utf-8")

    # Linked issue should be marked resolved
    issues_after = client.get(f"/api/repos/{repo_id}/issues").json()
    linked = next(i for i in issues_after if i["id"] == issue["id"])
    assert linked["status"] == "resolved"

    # Revert PR and confirm file restored byte-for-byte
    revert_resp = client.post(f"/api/prs/{pr_id}/revert")
    assert revert_resp.status_code == 200, revert_resp.text
    assert revert_resp.json()["pr"]["status"] == "reverted"
    assert intro_file.read_text(encoding="utf-8") == original_content

    # Linked issue should reopen on revert
    issues_reverted = client.get(f"/api/repos/{repo_id}/issues").json()
    linked_reverted = next(i for i in issues_reverted if i["id"] == issue["id"])
    assert linked_reverted["status"] == "open"

    # Conflict check: modify target text externally, then attempting to apply a new PR must return 409
    stale_pr = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "1-intro.tex",
            "line_start": 3,
            "line_end": 3,
            "options": [
                {
                    "label": "A",
                    "title": "Fix typo",
                    "original_text": "Non-existent verbatim line that drifted.",
                    "proposed_text": "Updated line.",
                }
            ],
        },
    ).json()
    conflict = client.post(
        f"/api/prs/{stale_pr['id']}/apply",
        json={"option": "A", "force": False},
    )
    assert conflict.status_code == 409


def test_advisor_blame_guard_blocks_high_rewrite_and_allows_force(
    client: TestClient, paper_git_repo: Path
) -> None:
    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]
    design_file = paper_git_repo / "2-design.tex"
    orig_advisor_line = (
        "Our scheduler pipelines asynchronous reads directly behind tile execution to hide tail latency."
    )
    heavy_rewrite = (
        "Crucially, this completely redesigned novel subsystem seamlessly orchestrates storage operations."
    )

    pr_resp = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "2-design.tex",
            "line_start": 2,
            "line_end": 2,
            "author_persona": "agent",
            "options": [
                {
                    "label": "A",
                    "title": "Heavy rewrite of advisor prose",
                    "original_text": orig_advisor_line,
                    "proposed_text": heavy_rewrite,
                }
            ],
        },
    )
    assert pr_resp.status_code == 200, pr_resp.text
    pr = pr_resp.json()
    assert pr["protected_lines_hit"] >= 1
    assert pr["protected_ratio"] > 0.35
    assert pr["guard_blocked"] is True

    # Normal apply MUST be blocked with HTTP 409 and file must stay untouched
    blocked = client.post(
        f"/api/prs/{pr['id']}/apply",
        json={"option": "A", "force": False},
    )
    assert blocked.status_code == 409
    assert orig_advisor_line in design_file.read_text(encoding="utf-8")

    # Explicit force=True overrides the guard and allows revert cleanly
    forced = client.post(
        f"/api/prs/{pr['id']}/apply",
        json={"option": "A", "force": True},
    )
    assert forced.status_code == 200
    assert heavy_rewrite in design_file.read_text(encoding="utf-8")

    reverted = client.post(f"/api/prs/{pr['id']}/revert")
    assert reverted.status_code == 200
    assert orig_advisor_line in design_file.read_text(encoding="utf-8")


def test_reject_pr_with_distill_rule_and_rules_crud(
    client: TestClient, paper_git_repo: Path
) -> None:
    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    pr = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Alternative wording",
                    "original_text": "Crucially, our novel framework gracefully degrades under heavy load.",
                    "proposed_text": "Latency is governed by queue depth under heavy load.",
                }
            ],
        },
    ).json()

    reject_resp = client.post(
        f"/api/prs/{pr['id']}/reject",
        json={
            "reason": "don't use govern in systems prose",
            "distill_rule": True,
            "scope": "personal",
        },
    )
    assert reject_resp.status_code == 200, reject_resp.text
    payload = reject_resp.json()
    assert payload["pr"]["status"] == "rejected"
    assert payload["pr"]["reject_reason"] == "don't use govern in systems prose"
    proposed = payload["proposed_rule"]
    assert proposed is not None
    assert "govern" in proposed["pattern"].lower()

    # Save the distilled rule via Rules CRUD API
    created_rule = client.post(
        "/api/rules",
        json={
            "scope": proposed["scope"],
            "category": proposed["category"],
            "pattern": proposed["pattern"],
            "description": proposed["description"],
            "severity": proposed["severity"],
            "enabled": True,
            "source_note": proposed["source_note"],
        },
    )
    assert created_rule.status_code == 200
    rule_id = created_rule.json()["id"]

    all_rules = client.get("/api/rules").json()
    assert any(r["id"] == rule_id for r in all_rules)
    assert any(r["scope"] == "builtin" for r in all_rules)

    # Toggle personal rule off, then delete it
    patched = client.patch(f"/api/rules/{rule_id}", json={"enabled": False})
    assert patched.status_code == 200
    assert patched.json()["enabled"] is False

    deleted = client.delete(f"/api/rules/{rule_id}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert not any(r["id"] == rule_id for r in client.get("/api/rules").json())

    # Direct distill endpoint also works
    direct = client.post(
        "/api/distill/rejection",
        json={"reason": "不要用 em-dash", "snippet": "A---B", "scope": "advisor"},
    )
    assert direct.status_code == 200
    assert direct.json()["scope"] == "advisor"


def test_compile_report_and_agent_prompt(client: TestClient, paper_git_repo: Path) -> None:
    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    compile_resp = client.post(f"/api/repos/{repo_id}/compile?check_only=true")
    assert compile_resp.status_code == 200, compile_resp.text
    report = compile_resp.json()
    assert report["ok"] is True
    assert report["engine"] == "existing-artifacts"
    assert report["pages"] == 12
    assert report["overfull_count"] == 1
    assert report["warnings_count"] == 1
    assert report["pdf_path"].endswith("main.pdf")

    overview = client.get(f"/api/repos/{repo_id}/overview").json()
    assert overview["last_compile"] is not None
    assert overview["last_compile"]["pages"] == 12

    prompt_resp = client.post(
        "/api/agent/prompt",
        json={
            "repo_id": repo_id,
            "mode": "review",
            "personas": ["advisor", "pc", "de_ai"],
            "section_file": "1-intro.tex",
        },
    )
    assert prompt_resp.status_code == 200
    prompt_text = prompt_resp.json()["prompt"]
    assert "SampleSys" in prompt_text
    assert "1-intro.tex" in prompt_text
    assert "paperops issue add" in prompt_text


def test_pdf_stream_and_context_with_traversal_guard(
    client: TestClient, paper_git_repo: Path
) -> None:
    # Add a synthetic .aux file so page estimation resolves via .aux labels cleanly
    (paper_git_repo / "output" / "pdf" / "main.aux").write_text(
        "\\newlabel{sec:intro}{{1}{2}}\n"
        "\\newlabel{sec:design}{{2}{5}}\n",
        encoding="utf-8",
    )
    (paper_git_repo / "1-intro.tex").write_text(
        "\\section{Introduction}\n"
        "\\label{sec:intro}\n"
        "Crucially, our novel framework gracefully degrades under heavy load.\n"
        "The system achieves significant speedup over the baseline.\n"
        "See Figure~\\ref{fig:arch} for an overview.\n",
        encoding="utf-8",
    )

    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    # Inline PDF streaming endpoint returns application/pdf with inline Content-Disposition
    pdf_resp = client.get(f"/api/repos/{repo_id}/pdf")
    assert pdf_resp.status_code == 200, pdf_resp.text
    assert pdf_resp.headers["content-type"].startswith("application/pdf")
    assert "inline" in pdf_resp.headers.get("content-disposition", "").lower()
    assert pdf_resp.content.startswith(b"%PDF-1.4")

    # Context endpoint returns surrounding lines, highlighted target range, section title, and estimated page
    ctx_resp = client.get(
        f"/api/repos/{repo_id}/context",
        params={"file": "1-intro.tex", "line_start": 3, "line_end": 4, "radius": 10},
    )
    assert ctx_resp.status_code == 200, ctx_resp.text
    ctx = ctx_resp.json()
    assert ctx["file"] == "1-intro.tex"
    assert ctx["line_start"] == 3
    assert ctx["line_end"] == 4
    assert ctx["section_title"] == "Introduction"
    assert ctx["pdf_available"] is True
    assert ctx["estimated_page"] == 2
    highlighted_nums = [ln["num"] for ln in ctx["lines"] if ln["highlight"]]
    assert highlighted_nums == [3, 4]
    assert any("Crucially" in ln["text"] for ln in ctx["lines"])

    # Path-traversal attempts MUST be rejected with 400/403
    for bad_path in ("../etc/passwd", "../../outside.tex", "/etc/passwd"):
        traversal = client.get(
            f"/api/repos/{repo_id}/context",
            params={"file": bad_path, "line_start": 1, "line_end": 1},
        )
        assert traversal.status_code in (400, 403), (bad_path, traversal.status_code)

    # Missing file inside repo returns 404
    missing = client.get(
        f"/api/repos/{repo_id}/context",
        params={"file": "does-not-exist.tex", "line_start": 1, "line_end": 1},
    )
    assert missing.status_code == 404


def test_agent_status_never_leaks_secrets(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    secret_token = "super-secret-csrf-token-999"
    secret_addr = "127.0.0.1:59123"
    secret_llm = "sk-never-leak-this-key"

    monkeypatch.setenv("ANTIGRAVITY_LS_ADDRESS", secret_addr)
    monkeypatch.setenv("ANTIGRAVITY_CSRF_TOKEN", secret_token)
    monkeypatch.setenv("PAPEROPS_LLM_API_KEY", secret_llm)

    resp = client.get("/api/agent/status")
    assert resp.status_code == 200, resp.text
    raw_body = resp.text
    assert secret_token not in raw_body
    assert secret_addr not in raw_body
    assert secret_llm not in raw_body

    data = resp.json()
    assert data["antigravity_connected"] is True
    assert data["llm_configured"] is True
    assert data["watcher_connected"] is False
    assert data["watcher_state"] == "offline"
    # Priority: watcher > llm > manual (never defaults to spawning Antigravity conversations)
    assert data["mode"] == "llm"

    # Watcher heartbeat elevates mode to "watcher"
    hb = client.post("/api/watch/heartbeat", json={"repo_id": "*", "state": "listening"})
    assert hb.status_code == 200
    connected = client.get("/api/agent/status").json()
    assert connected["watcher_connected"] is True
    assert connected["watcher_state"] == "listening"
    assert connected["mode"] == "watcher"

    # Mark offline again and clear LLM env -> falls back to "manual"
    client.post("/api/watch/heartbeat", json={"repo_id": "*", "state": "offline"})
    monkeypatch.delenv("ANTIGRAVITY_LS_ADDRESS", raising=False)
    monkeypatch.delenv("ANTIGRAVITY_CSRF_TOKEN", raising=False)
    monkeypatch.delenv("PAPEROPS_LLM_API_KEY", raising=False)

    offline = client.get("/api/agent/status").json()
    assert offline["watcher_connected"] is False
    assert offline["antigravity_connected"] is False
    assert offline["llm_configured"] is False
    assert offline["mode"] == "manual"


def test_comments_crud_never_spawns_conversations_and_cli_inbox(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    from click.testing import CliRunner
    from paperops.cli import main as cli_main

    data_dir = tmp_path / "comments_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    client = TestClient(app)

    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]
    issue = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "advisor",
            "severity": "major",
            "title": "精简引言中的冗余表达",
            "rationale": "第一段表达偏模板化，建议改写为更直接的系统表述。",
        },
    ).json()
    issue_id = issue["id"]

    # 1. Basic CRUD (manual note, no agent trigger)
    created = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "先记个备忘：这里保留原始数字。",
            "kind": "comment",
            "author": "user",
            "trigger_agent": False,
        },
    )
    assert created.status_code == 200, created.text
    c1 = created.json()["comment"]
    assert created.json()["dispatched"] is False
    assert c1["status"] == "open"

    listed = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "issue", "target_id": issue_id},
    ).json()
    assert len(listed) == 1 and listed[0]["id"] == c1["id"]

    summary = client.get(f"/api/repos/{repo_id}/comments/summary").json()
    assert summary[issue_id]["total"] == 1
    assert summary[issue_id]["pending"] == 0

    patched = client.patch(
        f"/api/repos/{repo_id}/comments/{c1['id']}",
        json={"body": "更新备忘：保留原始数字并缩短从句。"},
    )
    assert patched.status_code == 200
    assert "缩短从句" in patched.json()["body"]

    deleted = client.delete(f"/api/repos/{repo_id}/comments/{c1['id']}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True

    # 2. POST /comments with trigger_agent=True MUST NEVER call CreateConversation!
    captured_calls: list[dict] = []

    def _forbid_create_conversation(*args, **kwargs):
        captured_calls.append({"args": args, "kwargs": kwargs})
        raise AssertionError("POST /comments must NEVER spawn CreateConversation!")

    monkeypatch.setenv("ANTIGRAVITY_LS_ADDRESS", "127.0.0.1:49999")
    monkeypatch.setenv("ANTIGRAVITY_CSRF_TOKEN", "mock-csrf-secret")
    monkeypatch.setenv("ANTIGRAVITY_PROJECT_ID", "proj_mock_01")
    monkeypatch.setattr(
        "paperops.llm_runner.dispatch_antigravity_conversation",
        _forbid_create_conversation,
    )
    monkeypatch.setattr("paperops.llm_runner.httpx.post", _forbid_create_conversation)

    queued_resp = client.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": issue_id,
            "body": "帮我按这个方向提一个 Plan A/B 的最小修改 PR。",
            "kind": "request_pr",
            "author": "user",
            "trigger_agent": True,
            "model": "pro",
        },
    )
    assert queued_resp.status_code == 200, queued_resp.text
    assert captured_calls == []
    payload = queued_resp.json()
    assert payload["dispatched"] is False
    assert payload["watcher_connected"] is False
    assert payload["mode"] == "manual"
    assert payload["conversation_id"] is None
    pending_cid = payload["comment"]["id"]
    assert payload["comment"]["status"] == "pending"

    # 3. CLI: `paperops inbox`, `paperops comment list --pending`, and `paperops comment add --resolve-comment-id`
    runner = CliRunner()
    inbox_res = runner.invoke(cli_main, ["inbox", repo_id, "--json"])
    assert inbox_res.exit_code == 0, inbox_res.output
    inbox_items = json.loads(inbox_res.output)
    assert len(inbox_items) == 1
    assert inbox_items[0]["comment"]["id"] == pending_cid

    list_res = runner.invoke(cli_main, ["comment", "list", repo_id, "--pending", "--json"])
    assert list_res.exit_code == 0, list_res.output
    pending_list = json.loads(list_res.output)
    assert len(pending_list) == 1 and pending_list[0]["id"] == pending_cid

    reply_res = runner.invoke(
        cli_main,
        [
            "comment",
            "add",
            repo_id,
            "--target-type",
            "issue",
            "--target-id",
            issue_id,
            "--author",
            "agent",
            "--kind",
            "reply",
            "--resolve-comment-id",
            pending_cid,
            "--body",
            "已根据你的建议生成最小改动方案，请审阅。",
            "--json",
        ],
    )
    assert reply_res.exit_code == 0, reply_res.output

    # Verify original pending comment is now marked answered
    thread = client.get(
        f"/api/repos/{repo_id}/comments",
        params={"target_type": "issue", "target_id": issue_id},
    ).json()
    assert len(thread) == 2
    by_id = {c["id"]: c for c in thread}
    assert by_id[pending_cid]["status"] == "answered"


@pytest.mark.asyncio
async def test_watch_wait_instant_wakeup_and_status(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio
    import time
    import httpx

    data_dir = tmp_path / "watch_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        repo = (
            await ac.post(
                "/api/repos",
                json={
                    "name": "WatchSys",
                    "path": str(paper_git_repo),
                    "main_tex": "main.tex",
                    "bib_file": "references.bib",
                    "venue": "OSDI",
                },
            )
        ).json()
        repo_id = repo["id"]

        issue = (
            await ac.post(
                f"/api/repos/{repo_id}/issues",
                json={
                    "file": "1-intro.tex",
                    "line_start": 3,
                    "line_end": 4,
                    "source": "advisor",
                    "severity": "major",
                    "title": "引言首段建议量化加速比",
                    "rationale": "避免模糊表达，直接给出实测吞吐提升。",
                },
            )
        ).json()
        issue_id = issue["id"]

        # Start long-poll watcher in background
        t0 = time.monotonic()
        wait_task = asyncio.create_task(
            ac.get(f"/api/repos/{repo_id}/watch/wait", params={"timeout": 5})
        )
        await asyncio.sleep(0.1)

        # While watcher is awaiting, /api/agent/status must report watcher_connected=True, state=listening
        status = (await ac.get("/api/agent/status", params={"repo_id": repo_id})).json()
        assert status["watcher_connected"] is True
        assert status["watcher_state"] == "listening"
        assert status["mode"] == "watcher"

        # Posting a trigger_agent=True comment must wake the watcher immediately
        comment_resp = await ac.post(
            f"/api/repos/{repo_id}/comments",
            json={
                "target_type": "issue",
                "target_id": issue_id,
                "body": "帮我把这句话改成主动语态并给出方案 A/B。",
                "kind": "request_pr",
                "author": "user",
                "trigger_agent": True,
            },
        )
        assert comment_resp.status_code == 200
        cdata = comment_resp.json()
        assert cdata["watcher_connected"] is True
        assert cdata["dispatched"] is True
        assert cdata["mode"] == "watcher"
        assert cdata["conversation_id"] is None

        watch_resp = await asyncio.wait_for(wait_task, timeout=2.0)
        elapsed = time.monotonic() - t0
        assert watch_resp.status_code == 200
        assert elapsed < 2.0, f"Watcher did not wake immediately (elapsed={elapsed:.2f}s)"

        wdata = watch_resp.json()
        assert wdata["event"] == "pending_comments"
        assert wdata["repo_id"] == repo_id
        assert len(wdata["comments"]) == 1
        enriched = wdata["comments"][0]
        assert enriched["id"] == cdata["comment"]["id"]
        assert enriched["repo_name"] == "WatchSys"
        assert enriched["target_title"] == "引言首段建议量化加速比"
        assert enriched["target_file"] == "1-intro.tex"
        assert enriched["target_line_start"] == 3
        assert enriched["target_line_end"] == 4

        # After waking on pending comments, status reflects working state
        working_status = (
            await ac.get("/api/agent/status", params={"repo_id": repo_id})
        ).json()
        assert working_status["watcher_connected"] is True
        assert working_status["watcher_state"] == "working"


def test_synctex_forward_boxes_and_inverse_lookup(
    client: TestClient, paper_git_repo: Path
) -> None:
    import gzip
    from paperops.latex_compiler import tex_to_pdf_boxes

    # Scale: unit=1, mag=1000 => 1 pt = 65536 sp (1 bp = 65781.76 sp)
    sp = 65782
    synctex_content = "\n".join(
        [
            "SyncTeX Version:1",
            f"Input:1:{paper_git_repo / 'main.tex'}",
            f"Input:2:{paper_git_repo / '1-intro.tex'}",
            f"Input:3:{paper_git_repo / '2-design.tex'}",
            "Output:main.pdf",
            "Magnification:1000",
            "Unit:1",
            "X Offset:0",
            "Y Offset:0",
            "Content:",
            "{1",
            # Left column line 2 at x=54bp, y=500bp, w=240bp, h=10bp, d=2bp
            f"[2,2:{54 * sp},{500 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h2,2:{54 * sp},{500 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "]",
            # Right column line 3 at x=318bp, y=180bp, w=240bp, h=10bp, d=2bp
            f"[2,3:{318 * sp},{180 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h2,3:{318 * sp},{180 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "]",
            "}1",
            "{2",
            f"[3,2:{54 * sp},{140 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h3,2:{54 * sp},{140 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "]",
            "}2",
            "Postamble:",
            "Count:6",
        ]
    )
    synctex_path = paper_git_repo / "output" / "pdf" / "main.synctex.gz"
    synctex_path.write_bytes(gzip.compress(synctex_content.encode("utf-8")))

    # Direct helper check: two-column lines 2..3 must NOT merge across the gutter
    boxes = tex_to_pdf_boxes(paper_git_repo, "1-intro.tex", 2, 3)
    assert len(boxes) == 2
    assert boxes[0]["page"] == 1
    assert boxes[1]["page"] == 1
    assert boxes[0]["x"] < 100 and boxes[0]["x"] + boxes[0]["width"] < 305
    assert boxes[1]["x"] > 305

    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    # Forward SyncTeX highlight boxes embedded inside /context response
    ctx_resp = client.get(
        f"/api/repos/{repo_id}/context",
        params={"file": "1-intro.tex", "line_start": 2, "line_end": 3, "radius": 6},
    )
    assert ctx_resp.status_code == 200, ctx_resp.text
    ctx = ctx_resp.json()
    assert ctx["estimated_page"] == 1
    assert len(ctx["highlight_boxes"]) == 2

    # Inverse SyncTeX click on Page 1 left column -> 1-intro.tex line 2
    inv_resp = client.get(
        f"/api/repos/{repo_id}/synctex/inverse",
        params={"page": 1, "x": 120.0, "y": 495.0, "radius": 6},
    )
    assert inv_resp.status_code == 200, inv_resp.text
    inv = inv_resp.json()
    assert inv["found"] is True
    assert inv["file"] == "1-intro.tex"
    assert inv["line"] == 2
    assert inv["section_title"] == "Introduction"
    assert "Crucially" in (inv["snippet"] or "")
    assert inv["box"] is not None and inv["box"]["page"] == 1
    assert len(inv["context_lines"]) >= 3

    # Inverse SyncTeX click on Page 2 -> 2-design.tex line 2
    inv2 = client.get(
        f"/api/repos/{repo_id}/synctex/inverse",
        params={"page": 2, "x": 100.0, "y": 136.0},
    ).json()
    assert inv2["found"] is True
    assert inv2["file"] == "2-design.tex"
    assert inv2["line"] == 2


@pytest.mark.asyncio
async def test_user_issue_creation_wakes_watcher_without_create_conversation(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio
    import time
    import httpx

    data_dir = tmp_path / "user_issue_watch_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    monkeypatch.setenv("ANTIGRAVITY_LS_ADDRESS", "127.0.0.1:49999")
    monkeypatch.setenv("ANTIGRAVITY_CSRF_TOKEN", "mock-csrf-secret")

    def _forbid_create(*args, **kwargs):
        raise AssertionError("POST /issues with trigger_agent must NEVER call CreateConversation!")

    monkeypatch.setattr("paperops.llm_runner.dispatch_antigravity_conversation", _forbid_create)
    monkeypatch.setattr("paperops.llm_runner.httpx.post", _forbid_create)

    app = create_app(data_dir=data_dir)
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        repo = (
            await ac.post(
                "/api/repos",
                json={
                    "name": "PdfAnnotateSys",
                    "path": str(paper_git_repo),
                    "main_tex": "main.tex",
                    "bib_file": "references.bib",
                    "venue": "SOSP",
                },
            )
        ).json()
        repo_id = repo["id"]

        t0 = time.monotonic()
        wait_task = asyncio.create_task(
            ac.get(f"/api/repos/{repo_id}/watch/wait", params={"timeout": 5})
        )
        await asyncio.sleep(0.1)

        create_resp = await ac.post(
            f"/api/repos/{repo_id}/issues",
            json={
                "file_path": "1-intro.tex",
                "line_start": 2,
                "line_end": 2,
                "source": "user",
                "severity": "major",
                "title": "PDF 批注：此处过渡太像模板句",
                "rationale": "从 PDF 直接点击定位，希望改为更克制的系统论文写法。",
                "initial_comment": "帮我按这个方向提一个 Plan A/B 的最小改动 PR。",
                "comment_kind": "request_pr",
                "trigger_agent": True,
            },
        )
        assert create_resp.status_code == 200, create_resp.text
        created = create_resp.json()
        assert created["source"] == "user"
        assert created["issue"]["file"] == "1-intro.tex"
        assert created["comment"] is not None
        assert created["comment"]["status"] == "pending"
        assert created["watcher_connected"] is True

        watch_resp = await asyncio.wait_for(wait_task, timeout=2.0)
        assert time.monotonic() - t0 < 2.0
        wdata = watch_resp.json()
        assert wdata["event"] == "pending_comments"
        assert wdata["review_language"] == "zh"
        assert len(wdata["comments"]) == 1
        assert wdata["comments"][0]["id"] == created["comment"]["id"]


def test_dismiss_by_rule_and_bilingual_settings(
    client: TestClient, paper_git_repo: Path
) -> None:
    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    # Opt-in import the anti-AI-slop rule pack so subjective taste rules are explicitly enabled
    imp = client.post(
        "/api/rules/import",
        json={"preset_id": "de-ai-writing", "scope": "personal"},
    )
    assert imp.status_code == 200, imp.text

    audit = client.post(f"/api/repos/{repo_id}/audit?check_dblp=false")
    assert audit.status_code == 200
    issues = client.get(f"/api/repos/{repo_id}/issues?status=open").json()
    target_issue = next((i for i in issues if i["rule_id"] == "pack_crucially"), None)
    assert target_issue is not None, f"Expected pack_crucially in {[i['rule_id'] for i in issues]}"

    mute_resp = client.post(
        f"/api/repos/{repo_id}/issues/dismiss-by-rule",
        json={"rule_id": "pack_crucially", "disable_rule": True},
    )
    assert mute_resp.status_code == 200, mute_resp.text
    mdata = mute_resp.json()
    assert mdata["dismissed_count"] >= 1
    assert mdata["rule_disabled"] is True
    assert mdata["rule_id"] == "pack_crucially"

    # Open issues must no longer contain pack_crucially, and the rule is disabled
    remaining_open = client.get(f"/api/repos/{repo_id}/issues?status=open").json()
    assert not any(i["rule_id"] == "pack_crucially" for i in remaining_open)
    rules = client.get("/api/rules").json()
    crucially_rule = next(r for r in rules if r["id"] == "pack_crucially")
    assert crucially_rule["enabled"] is False

    # Settings default & persistence + propagation into /api/agent/status
    default_settings = client.get("/api/settings")
    assert default_settings.status_code == 200
    assert default_settings.json() == {
        "ui_language": "zh",
        "review_language": "zh",
        "agent_edit_policy": "review_first",
    }

    updated = client.patch(
        "/api/settings",
        json={"ui_language": "en", "review_language": "en"},
    )
    assert updated.status_code == 200
    assert updated.json() == {
        "ui_language": "en",
        "review_language": "en",
        "agent_edit_policy": "review_first",
    }
    assert client.get("/api/settings").json() == {
        "ui_language": "en",
        "review_language": "en",
        "agent_edit_policy": "review_first",
    }
    status_json = client.get("/api/agent/status").json()
    assert status_json["review_language"] == "en"
    assert status_json["agent_edit_policy"] == "review_first"


def test_mcp_stdio_server_demo_and_connect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    from click.testing import CliRunner
    from paperops.cli import main as cli_main
    from paperops.latex_compiler import pdf_to_tex_location, tex_to_pdf_boxes
    from paperops.mcp_server import handle_jsonrpc_message

    data_dir = tmp_path / "demo_home"
    demo_dir = tmp_path / "vectorpulse_demo"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    monkeypatch.setenv("PAPEROPS_HOME", str(data_dir))

    runner = CliRunner()

    # 1. `paperops connect list` smoke check
    conn_res = runner.invoke(cli_main, ["connect", "list"])
    assert conn_res.exit_code == 0, conn_res.output
    for client_name in ("claude-code", "cursor", "codex", "opencode", "antigravity"):
        assert client_name in conn_res.output.lower()

    # 2. `paperops demo --setup-only --json` isolated in tmp_path
    demo_res = runner.invoke(
        cli_main,
        ["demo", "--dir", str(demo_dir), "--setup-only", "--no-browser", "--json"],
    )
    assert demo_res.exit_code == 0, demo_res.output
    demo_info = json.loads(demo_res.output)
    repo_id = demo_info["repo"]["id"]
    assert demo_info["repo"]["name"] == "VectorPulse (Demo)"
    assert (demo_dir / "main.pdf").is_file()
    assert (demo_dir / "main.synctex.gz").is_file()

    # Verify forward & inverse SyncTeX work directly on the copied demo_assets
    fwd_boxes = tex_to_pdf_boxes(demo_dir, "sections/1-intro.tex", 6, 7)
    assert len(fwd_boxes) >= 1 and fwd_boxes[0]["page"] == 1
    first_box = fwd_boxes[0]
    inv = pdf_to_tex_location(
        demo_dir,
        page=first_box["page"],
        x_pt=first_box["x"] + first_box["width"] * 0.5,
        y_pt=first_box["y"] + first_box["height"] * 0.5,
    )
    assert inv["found"] is True
    assert inv["file"] == "sections/1-intro.tex"

    # Verify seeded issues, Advisor blame-locked PR, and Markdown comments via FastAPI
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)
    issues = tc.get(f"/api/repos/{repo_id}/issues").json()
    prs = tc.get(f"/api/repos/{repo_id}/prs").json()
    comments = tc.get(f"/api/repos/{repo_id}/comments").json()
    assert len(issues) >= 5
    assert len(prs) >= 2
    assert any(p["guard_blocked"] is True and p["protected_lines_hit"] >= 1 for p in prs)
    assert len(comments) >= 2

    # Add a pending comment so MCP `paperops_get_inbox` + `paperops_reply_comment` can resolve it
    target_issue = issues[0]
    pending_c = tc.post(
        f"/api/repos/{repo_id}/comments",
        json={
            "target_type": "issue",
            "target_id": target_issue["id"],
            "body": "Please suggest a minimal wording fix here.",
            "kind": "request_pr",
            "author": "user",
            "trigger_agent": True,
        },
    ).json()["comment"]

    # 3. Built-in JSON-RPC 2.0 MCP server (`initialize`, `tools/list`, `tools/call`)
    init_resp = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
        data_dir=data_dir,
    )
    assert init_resp is not None
    assert init_resp["result"]["protocolVersion"] == "2024-11-05"

    tools_resp = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        data_dir=data_dir,
    )
    assert tools_resp is not None
    tool_names = {t["name"] for t in tools_resp["result"]["tools"]}
    expected_tools = {
        "paperops_list_repos",
        "paperops_audit_repo",
        "paperops_get_inbox",
        "paperops_get_context",
        "paperops_list_issues",
        "paperops_reply_comment",
        "paperops_create_pr",
        "paperops_check_blame_lock",
        "paperops_record_change",
        "paperops_complete_review_request",
    }
    assert len(tool_names) == 10
    assert tool_names == expected_tools

    def _call_tool(req_id: int, name: str, arguments: dict) -> dict:
        resp = handle_jsonrpc_message(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            },
            data_dir=data_dir,
        )
        assert resp is not None and "result" in resp, resp
        assert resp["result"].get("isError") is not True, resp
        return json.loads(resp["result"]["content"][0]["text"])

    listed_repos = _call_tool(3, "paperops_list_repos", {})
    assert any(r["id"] == repo_id for r in listed_repos["repos"])

    inbox = _call_tool(4, "paperops_get_inbox", {"repo": repo_id})
    inbox_list = inbox.get("pending") if "pending" in inbox else inbox.get("items", [])
    assert any(item["comment"]["id"] == pending_c["id"] for item in inbox_list)

    intro_text = (demo_dir / "sections" / "1-intro.tex").read_text(encoding="utf-8")
    target_line = intro_text.splitlines()[14]  # line 15 (1-indexed)
    created_pr = _call_tool(
        5,
        "paperops_create_pr",
        {
            "repo": repo_id,
            "issue_id": target_issue["id"],
            "file": "sections/1-intro.tex",
            "line_start": 15,
            "line_end": 15,
            "plan_a_title": "Plan A: Quantify speedup range",
            "plan_a_summary": "Clarify workload scope on line 15.",
            "plan_a_text": target_line.replace("by up to 3.4", "by 2.3"),
        },
    )
    pr_obj = created_pr.get("pr", created_pr)
    assert pr_obj["id"].startswith("pr_")
    # Strictly read-only: .tex file must NOT be modified by paperops_create_pr
    assert (demo_dir / "sections" / "1-intro.tex").read_text(encoding="utf-8") == intro_text

    reply = _call_tool(
        6,
        "paperops_reply_comment",
        {
            "repo": repo_id,
            "target_type": "issue",
            "target_id": target_issue["id"],
            "body": "Proposed Plan A in the PR workbench for your review.",
            "resolve_comment_id": pending_c["id"],
            "linked_pr_id": pr_obj["id"],
        },
    )
    reply_obj = reply.get("comment", reply)
    assert reply_obj["linked_pr_id"] == pr_obj["id"]
    inbox_after = _call_tool(7, "paperops_get_inbox", {"repo": repo_id})
    inbox_after_list = inbox_after.get("pending") if "pending" in inbox_after else inbox_after.get("items", [])
    assert not any(item["comment"]["id"] == pending_c["id"] for item in inbox_after_list)


def test_tex_discovery_status_missing_compiler_and_cli(
    client: TestClient, paper_git_repo: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    import os
    from click.testing import CliRunner
    from paperops.cli import main as cli_main
    from paperops import latex_compiler

    def _make_exe(path: Path) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        path.chmod(0o755)
        return path

    # 1a. Mocked ~/.tinytex discovery + home path contraction to '~'
    fake_home = tmp_path / "fake_home_user"
    tiny_bin = fake_home / ".tinytex" / "TinyTeX" / "bin" / "universal-darwin"
    _make_exe(tiny_bin / "latexmk")
    _make_exe(tiny_bin / "pdflatex")

    monkeypatch.setattr(Path, "home", classmethod(lambda cls: fake_home))
    monkeypatch.setenv("PATH", "")
    monkeypatch.setattr(latex_compiler, "_SYSTEM_TEX_DIRS", [])

    env_tiny = latex_compiler.discover_tex_environment()
    assert env_tiny["available"] is True
    assert env_tiny["tinytex_detected"] is True
    assert env_tiny["preferred_engine"] == "latexmk"
    assert env_tiny["engines"]["latexmk"].startswith("~/.tinytex/")
    assert str(fake_home) not in json.dumps(env_tiny)

    # 1b. Mocked tectonic-only discovery
    tec_home = tmp_path / "tectonic_home"
    tec_bin = tmp_path / "tectonic_bin"
    _make_exe(tec_bin / "tectonic")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tec_home))
    monkeypatch.setenv("PATH", str(tec_bin))

    env_tec = latex_compiler.discover_tex_environment()
    assert env_tec["available"] is True
    assert env_tec["tinytex_detected"] is False
    assert env_tec["preferred_engine"] == "tectonic"

    # 1c. Completely empty environment -> available=False, preferred_engine="none"
    empty_home = tmp_path / "empty_home"
    empty_home.mkdir()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: empty_home))
    monkeypatch.setenv("PATH", "")

    env_empty = latex_compiler.discover_tex_environment(extra_search_dirs=[])
    assert env_empty["available"] is False
    assert env_empty["preferred_engine"] == "none"

    # 2. GET /api/tex/status contracts home paths & never leaks raw username
    status_resp = client.get("/api/tex/status")
    assert status_resp.status_code == 200, status_resp.text
    assert str(empty_home) not in status_resp.text
    assert status_resp.json()["available"] is False
    assert status_resp.json()["preferred_engine"] == "none"

    # 3. POST /api/repos/{id}/compile when no compiler exists -> missing_compiler=True, NO_TEX_COMPILER, preserves existing PDF
    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]
    comp_resp = client.post(f"/api/repos/{repo_id}/compile")
    assert comp_resp.status_code == 200, comp_resp.text
    report = comp_resp.json()
    assert report["ok"] is False
    assert report["missing_compiler"] is True
    assert report["error_code"] == "NO_TEX_COMPILER"
    assert report["pages"] == 12
    assert report["pdf_path"] and report["pdf_path"].endswith("main.pdf")
    assert report["overfull_count"] == 1

    # 4. CLI `paperops tex doctor --json` and `paperops tex install --engine ... --dry-run --json`
    runner = CliRunner()
    doc_res = runner.invoke(cli_main, ["tex", "doctor", "--json"])
    assert doc_res.exit_code == 0, doc_res.output
    doc_data = json.loads(doc_res.output)
    assert doc_data["available"] is False
    assert doc_data["preferred_engine"] == "none"

    tec_dry = runner.invoke(
        cli_main, ["tex", "install", "--engine", "tectonic", "--dry-run", "--json"]
    )
    assert tec_dry.exit_code == 0, tec_dry.output
    tec_payload = json.loads(tec_dry.output)
    assert tec_payload["engine"] == "tectonic"
    assert tec_payload["dry_run"] is True
    assert (
        "tectonic" in tec_payload["command"].lower()
        or "fullyjustified.net" in tec_payload["command"].lower()
    )

    tiny_dry = runner.invoke(
        cli_main, ["tex", "install", "--engine", "tinytex", "--dry-run", "--json"]
    )
    assert tiny_dry.exit_code == 0, tiny_dry.output
    tiny_payload = json.loads(tiny_dry.output)
    assert tiny_payload["engine"] == "tinytex"
    assert tiny_payload["dry_run"] is True
    assert "tinytex" in tiny_payload["command"].lower()


def test_synctex_inverse_box_and_optional_issue_title(
    client: TestClient, paper_git_repo: Path
) -> None:
    import gzip

    sp = 65782
    synctex_content = "\n".join(
        [
            "SyncTeX Version:1",
            f"Input:1:{paper_git_repo / 'main.tex'}",
            f"Input:2:{paper_git_repo / '1-intro.tex'}",
            "Output:main.pdf",
            "Magnification:1000",
            "Unit:1",
            "X Offset:0",
            "Y Offset:0",
            "Content:",
            "{1",
            f"[2,2:{54 * sp},{500 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h2,2:{54 * sp},{500 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "]",
            f"[2,3:{54 * sp},{520 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h2,3:{54 * sp},{520 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "]",
            f"[2,4:{54 * sp},{540 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h2,4:{54 * sp},{540 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "]",
            "}1",
            "Postamble:",
            "Count:6",
        ]
    )
    (paper_git_repo / "output" / "pdf" / "main.synctex.gz").write_bytes(
        gzip.compress(synctex_content.encode("utf-8"))
    )

    repo = _register_repo(client, paper_git_repo)
    repo_id = repo["id"]

    # Multi-line drag box (including reversed drag x1 > x2, y1 > y2) resolves [2, 4]
    box_resp = client.get(
        f"/api/repos/{repo_id}/synctex/inverse-box",
        params={"page": 1, "x1": 280.0, "y1": 550.0, "x2": 50.0, "y2": 485.0, "radius": 6},
    )
    assert box_resp.status_code == 200, box_resp.text
    bdata = box_resp.json()
    assert bdata["found"] is True
    assert bdata["file"] == "1-intro.tex"
    assert bdata["line_start"] == 2
    assert bdata["line_end"] == 4
    assert bdata["section_title"] == "Introduction"
    assert bdata["box"]["page"] == 1
    assert bdata["box"]["width"] > 200

    # Whitespace / figure box with no direct intersection falls back cleanly to nearest node on page
    fallback_resp = client.get(
        f"/api/repos/{repo_id}/synctex/inverse-box",
        params={"page": 1, "x1": 10.0, "y1": 510.0, "x2": 30.0, "y2": 530.0},
    )
    assert fallback_resp.status_code == 200, fallback_resp.text
    fdata = fallback_resp.json()
    assert fdata["found"] is True
    assert fdata["file"] == "1-intro.tex"
    assert fdata["line_start"] in (2, 3, 4)

    # POST /issues with omitted/blank title auto-derives from initial_comment
    auto_c = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file_path": "1-intro.tex",
            "line_start": 2,
            "line_end": 4,
            "source": "user",
            "initial_comment": "这里第一段数字太多，建议拆成两句更清晰。",
            "trigger_agent": False,
        },
    )
    assert auto_c.status_code == 200, auto_c.text
    assert "这里第一段数字太多" in auto_c.json()["title"]

    # POST /issues with blank title & empty rationale/comment falls back to file:line range
    auto_fallback = client.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file_path": "1-intro.tex",
            "line_start": 2,
            "line_end": 4,
            "source": "user",
            "title": "   ",
            "rationale": "",
        },
    )
    assert auto_fallback.status_code == 200, auto_fallback.text
    assert "1-intro.tex:2-4" in auto_fallback.json()["title"]


def test_comment_attachments_and_local_image_allowlist_security(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import base64
    import json
    from click.testing import CliRunner
    from paperops.cli import main as cli_main
    from paperops.mcp_server import handle_jsonrpc_message

    # Valid minimal 1x1 transparent PNG
    png_bytes = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
    )

    data_dir = tmp_path / "attach_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)

    repo = _register_repo(tc, paper_git_repo)
    repo_id = repo["id"]
    issue = tc.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "user",
            "title": "Compare plot palette variants",
        },
    ).json()

    fig_dir = paper_git_repo / "figures"
    fig_dir.mkdir(exist_ok=True)
    repo_png = fig_dir / "compare_variants.png"
    repo_png.write_bytes(png_bytes)

    tmp_png = tmp_path / "scratch_preview.png"
    tmp_png.write_bytes(png_bytes)

    # 1. CLI `paperops comment add --attach <png>` stores under {data_dir}/attachments/ and serves HTTP 200 image/png
    runner = CliRunner()
    res = runner.invoke(
        cli_main,
        [
            "comment",
            "add",
            repo_id,
            "--target-type",
            "issue",
            "--target-id",
            issue["id"],
            "--author",
            "agent",
            "--kind",
            "reply",
            "--body",
            "Here are the A/B/C figure candidates:",
            "--attach",
            str(repo_png),
            "--json",
        ],
    )
    assert res.exit_code == 0, res.output
    comment_data = json.loads(res.output)
    assert "![compare_variants](/api/attachments/" in comment_data["body"]

    import re

    m = re.search(r"/api/attachments/([A-Za-z0-9_.-]+\.png)", comment_data["body"])
    assert m is not None
    att_filename = m.group(1)
    assert (data_dir / "attachments" / att_filename).is_file()

    att_resp = tc.get(f"/api/attachments/{att_filename}")
    assert att_resp.status_code == 200
    assert att_resp.headers["content-type"].startswith("image/png")
    assert att_resp.content == png_bytes

    # Path traversal & disallowed extension on /api/attachments/ MUST be rejected
    for bad_name in ("..%2Fpaperops.db", "evil.txt", "nested%2Ffoo.png"):
        bad_resp = tc.get(f"/api/attachments/{bad_name}")
        assert bad_resp.status_code in (400, 403, 404), (bad_name, bad_resp.status_code)

    # 2. MCP `paperops_reply_comment` with `attachments` parameter
    mcp_resp = handle_jsonrpc_message(
        {
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "paperops_reply_comment",
                "arguments": {
                    "repo": repo_id,
                    "target_type": "issue",
                    "target_id": issue["id"],
                    "body": "Attached updated figure preview.",
                    "attachments": [str(tmp_png)],
                },
            },
        },
        data_dir=data_dir,
    )
    assert mcp_resp is not None and mcp_resp["result"]["isError"] is False
    mcp_payload = json.loads(mcp_resp["result"]["content"][0]["text"])
    assert len(mcp_payload["attachment_urls"]) == 1
    assert tc.get(mcp_payload["attachment_urls"][0]).status_code == 200

    # 3. GET /api/local-image allowlist security
    # Allowed: valid PNG inside registered repo (absolute + repo-relative) and inside tmp_path
    ok_abs = tc.get("/api/local-image", params={"path": str(repo_png)})
    assert ok_abs.status_code == 200 and ok_abs.content == png_bytes

    ok_rel = tc.get(
        "/api/local-image",
        params={"path": "figures/compare_variants.png", "repo_id": repo_id},
    )
    assert ok_rel.status_code == 200 and ok_rel.content == png_bytes

    ok_tmp = tc.get("/api/local-image", params={"path": str(tmp_png)})
    assert ok_tmp.status_code == 200 and ok_tmp.content == png_bytes

    # Disallowed extensions and sensitive paths MUST return HTTP 403
    tmp_py = tmp_path / "script.py"
    tmp_py.write_text("print('nope')\n", encoding="utf-8")
    symlink_to_tex = tmp_path / "trick.png"
    symlink_to_tex.symlink_to(paper_git_repo / "1-intro.tex")

    for forbidden_path in (
        str(paper_git_repo / "1-intro.tex"),
        str(tmp_py),
        "/etc/passwd",
        "~/.ssh/id_rsa",
        str(symlink_to_tex),
    ):
        denied = tc.get("/api/local-image", params={"path": forbidden_path})
        assert denied.status_code == 403, (forbidden_path, denied.status_code, denied.text)


def test_change_receipts_pr_auto_record_cli_mcp_and_revert(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import base64
    import json
    from click.testing import CliRunner
    from paperops.cli import main as cli_main
    from paperops.mcp_server import handle_jsonrpc_message

    png_bytes = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
    )

    data_dir = tmp_path / "changes_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)

    repo = _register_repo(tc, paper_git_repo)
    repo_id = repo["id"]
    intro_file = paper_git_repo / "1-intro.tex"
    original_intro = intro_file.read_text(encoding="utf-8")

    # 1. PR Apply auto-creates a ChangeReceipt, and PR Revert marks it reverted
    issue1 = tc.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "source": "de_ai",
            "severity": "major",
            "title": "Tighten intro claim",
        },
    ).json()
    orig_line = "Crucially, our novel framework gracefully degrades under heavy load."
    new_line = "Our prototype bounds tail latency under heavy load."
    pr = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": issue1["id"],
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Minimal polish",
                    "original_text": orig_line,
                    "proposed_text": new_line,
                }
            ],
        },
    ).json()

    applied = tc.post(
        f"/api/repos/{repo_id}/prs/{pr['id']}/apply",
        json={"option": "A", "force": False},
    )
    assert applied.status_code == 200, applied.text
    applied_payload = applied.json()
    assert applied_payload["change"]["id"].startswith("chg_")
    assert applied_payload["change"]["status"] == "applied"
    assert applied_payload["change"]["can_revert"] is True
    assert applied_payload["change"]["pr_id"] == pr["id"]

    # Issue change_count increments cleanly
    issues_now = tc.get(f"/api/repos/{repo_id}/issues").json()
    matched_i1 = next(i for i in issues_now if i["id"] == issue1["id"])
    assert matched_i1["change_count"] == 1

    # Revert via PR endpoint marks linked ChangeReceipt as reverted
    rev_pr = tc.post(f"/api/repos/{repo_id}/prs/{pr['id']}/revert")
    assert rev_pr.status_code == 200, rev_pr.text
    assert intro_file.read_text(encoding="utf-8") == original_intro
    changes_after_pr_rev = tc.get(
        f"/api/repos/{repo_id}/changes", params={"issue_id": issue1["id"]}
    ).json()
    assert changes_after_pr_rev[0]["status"] == "reverted"

    # 2. CLI `paperops change record` (with --files, --after-img, --issue-id) + safe git revert
    issue2 = tc.post(
        f"/api/repos/{repo_id}/issues",
        json={
            "file": "1-intro.tex",
            "line_start": 3,
            "line_end": 3,
            "source": "user",
            "severity": "major",
            "title": "Fix figure script & repeated word",
        },
    ).json()

    after_png = tmp_path / "after_plot.png"
    after_png.write_bytes(png_bytes)

    # Simulate an approved agent edit on git-tracked 1-intro.tex
    intro_file.write_text(
        original_intro.replace("the the baseline", "the baseline"),
        encoding="utf-8",
    )

    runner = CliRunner()
    rec_res = runner.invoke(
        cli_main,
        [
            "change",
            "record",
            repo_id,
            "--issue-id",
            issue2["id"],
            "--summary",
            "Fixed repeated word and updated Figure 1 palette to Option C",
            "--files",
            "1-intro.tex",
            "--after-img",
            str(after_png),
            "--json",
        ],
    )
    assert rec_res.exit_code == 0, rec_res.output
    rec = json.loads(rec_res.output)
    assert rec["id"].startswith("chg_")
    assert rec["status"] == "applied"
    assert rec["can_revert"] is True
    assert len(rec["after_images"]) == 1
    assert rec["after_images"][0].startswith("/api/attachments/")
    assert tc.get(rec["after_images"][0]).status_code == 200
    assert "the baseline" in (rec["diff_text"] or "")

    # Issue2 should now be auto-resolved
    i2_after = next(
        i for i in tc.get(f"/api/repos/{repo_id}/issues").json() if i["id"] == issue2["id"]
    )
    assert i2_after["status"] == "resolved"
    assert i2_after["change_count"] == 1

    # Revert the ChangeReceipt via API -> restores git-tracked file to HEAD & reopens issue2
    rev_chg = tc.post(f"/api/repos/{repo_id}/changes/{rec['id']}/revert")
    assert rev_chg.status_code == 200, rev_chg.text
    assert rev_chg.json()["reverted"] is True
    assert rev_chg.json()["change"]["status"] == "reverted"
    assert intro_file.read_text(encoding="utf-8") == original_intro
    i2_reopened = next(
        i for i in tc.get(f"/api/repos/{repo_id}/issues").json() if i["id"] == issue2["id"]
    )
    assert i2_reopened["status"] == "open"

    # 3. 9th MCP tool `paperops_record_change` + CLI `paperops change list`
    mcp_res = handle_jsonrpc_message(
        {
            "jsonrpc": "2.0",
            "id": 108,
            "method": "tools/call",
            "params": {
                "name": "paperops_record_change",
                "arguments": {
                    "repo": repo_id,
                    "issue_id": issue2["id"],
                    "summary": "Regenerated clean Figure 1 via MCP",
                    "files_changed": ["1-intro.tex"],
                    "after_images": [str(after_png)],
                    "resolve_issue": True,
                },
            },
        },
        data_dir=data_dir,
    )
    assert mcp_res is not None and mcp_res["result"]["isError"] is False
    mcp_payload = json.loads(mcp_res["result"]["content"][0]["text"])
    chg_obj = mcp_payload.get("change", mcp_payload)
    assert chg_obj["id"].startswith("chg_")
    assert chg_obj["status"] == "applied"

    list_res = runner.invoke(cli_main, ["change", "list", repo_id, "--json"])
    assert list_res.exit_code == 0, list_res.output
    listed_changes = json.loads(list_res.output)
    assert any(c["id"] == chg_obj["id"] for c in listed_changes)


@pytest.mark.asyncio
async def test_threads_vs_checks_and_review_request_watcher_loop(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio
    import json
    import time
    import httpx
    from click.testing import CliRunner
    from paperops.cli import main as cli_main
    from paperops.mcp_server import handle_jsonrpc_message

    data_dir = tmp_path / "stepA_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    monkeypatch.setenv("ANTIGRAVITY_LS_ADDRESS", "127.0.0.1:49999")
    monkeypatch.setenv("ANTIGRAVITY_CSRF_TOKEN", "mock-csrf-secret")

    def _forbid_create(*args, **kwargs):
        raise AssertionError("POST /review-requests must NEVER spawn CreateConversation!")

    monkeypatch.setattr("paperops.llm_runner.dispatch_antigravity_conversation", _forbid_create)
    monkeypatch.setattr("paperops.llm_runner.httpx.post", _forbid_create)

    app = create_app(data_dir=data_dir)
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        repo = (
            await ac.post(
                "/api/repos",
                json={
                    "name": "StepASys",
                    "path": str(paper_git_repo),
                    "main_tex": "main.tex",
                    "bib_file": "references.bib",
                    "venue": "OSDI",
                },
            )
        ).json()
        repo_id = repo["id"]

        # 1. GET /api/repos/{id}/files lists .tex and .bib cleanly (skipping output/)
        files_resp = await ac.get(f"/api/repos/{repo_id}/files")
        assert files_resp.status_code == 200, files_resp.text
        fdata = files_resp.json()
        assert "1-intro.tex" in fdata["tex_files"]
        assert "2-design.tex" in fdata["tex_files"]
        assert "references.bib" in fdata["bib_files"]
        assert not any(f.startswith("output/") for f in fdata["tex_files"])

        # 2. Issue.kind classification ("thread" vs "check") + ?kind= filter
        await ac.post(f"/api/repos/{repo_id}/audit?check_dblp=false")
        thread_issue = (
            await ac.post(
                f"/api/repos/{repo_id}/issues",
                json={
                    "file": "1-intro.tex",
                    "line_start": 2,
                    "source": "external",
                    "severity": "major",
                    "title": "External reviewer asks for latency breakdown",
                },
            )
        ).json()
        assert thread_issue["kind"] == "thread"

        threads_only = (
            await ac.get(f"/api/repos/{repo_id}/issues", params={"kind": "thread"})
        ).json()
        checks_only = (
            await ac.get(f"/api/repos/{repo_id}/issues", params={"kind": "check"})
        ).json()
        assert any(i["id"] == thread_issue["id"] for i in threads_only)
        assert all(i["kind"] == "thread" for i in threads_only)
        assert len(checks_only) >= 2
        assert all(i["kind"] == "check" for i in checks_only)

        # 3. POST /review-requests wakes async watch/wait immediately with event="review_request"
        t0 = time.monotonic()
        wait_task = asyncio.create_task(
            ac.get(f"/api/repos/{repo_id}/watch/wait", params={"timeout": 5})
        )
        await asyncio.sleep(0.1)

        req_resp = await ac.post(
            f"/api/repos/{repo_id}/review-requests",
            json={
                "scope": "1-intro.tex",
                "personas": ["advisor", "pc"],
                "focus_note": "Check contribution framing and claim accuracy.",
            },
        )
        assert req_resp.status_code == 200, req_resp.text
        rdata = req_resp.json()
        req_id = rdata["request"]["id"]
        assert req_id.startswith("rev_")
        assert rdata["request"]["status"] == "pending"
        assert rdata["watcher_connected"] is True

        watch_resp = await asyncio.wait_for(wait_task, timeout=2.0)
        assert time.monotonic() - t0 < 2.0
        wdata = watch_resp.json()
        assert wdata["event"] == "review_request"
        assert wdata["comments"] == []
        assert len(wdata["review_requests"]) == 1
        assert wdata["review_requests"][0]["id"] == req_id

        # 4. CLI `paperops review list --pending` and `paperops review complete`
        runner = CliRunner()
        rev_list = runner.invoke(cli_main, ["review", "list", repo_id, "--pending", "--json"])
        assert rev_list.exit_code == 0, rev_list.output
        assert any(r["id"] == req_id for r in json.loads(rev_list.output))

        rev_done = runner.invoke(
            cli_main, ["review", "complete", req_id, "--issues-created", "4", "--json"]
        )
        assert rev_done.exit_code == 0, rev_done.output
        done_obj = json.loads(rev_done.output)
        assert done_obj["status"] == "completed"
        assert done_obj["issues_created"] == 4
        assert done_obj["completed_at"] is not None

        # 5. 10th MCP tool `paperops_complete_review_request` + `paperops_get_inbox`
        req2 = (
            await ac.post(
                f"/api/repos/{repo_id}/review-requests",
                json={"scope": "full", "personas": ["de_ai"], "focus_note": ""},
            )
        ).json()["request"]

        inbox_mcp = handle_jsonrpc_message(
            {
                "jsonrpc": "2.0",
                "id": 201,
                "method": "tools/call",
                "params": {"name": "paperops_get_inbox", "arguments": {"repo": repo_id}},
            },
            data_dir=data_dir,
        )
        assert inbox_mcp is not None and inbox_mcp["result"]["isError"] is False
        inbox_payload = json.loads(inbox_mcp["result"]["content"][0]["text"])
        assert inbox_payload["pending_review_count"] == 1
        assert inbox_payload["pending_review_requests"][0]["id"] == req2["id"]

        complete_mcp = handle_jsonrpc_message(
            {
                "jsonrpc": "2.0",
                "id": 202,
                "method": "tools/call",
                "params": {
                    "name": "paperops_complete_review_request",
                    "arguments": {
                        "repo": repo_id,
                        "request_id": req2["id"],
                        "issues_created": 3,
                    },
                },
            },
            data_dir=data_dir,
        )
        assert complete_mcp is not None and complete_mcp["result"]["isError"] is False
        comp_payload = json.loads(complete_mcp["result"]["content"][0]["text"])
        assert comp_payload["request"]["status"] == "completed"
        assert comp_payload["request"]["issues_created"] == 3


def test_file_rw_create_and_paper_scaffolder(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    import subprocess
    from click.testing import CliRunner
    from paperops.cli import main as cli_main

    data_dir = tmp_path / "stepB_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)

    # Add a Makefile & figure files (.png + .pdf) to verify categorized /files & /asset endpoints
    (paper_git_repo / "Makefile").write_text("all:\n\tpdflatex main.tex\n", encoding="utf-8")
    fig_dir = paper_git_repo / "figures"
    fig_dir.mkdir(exist_ok=True)
    (fig_dir / "fig1.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x00")
    (fig_dir / "fig1.pdf").write_bytes(_build_minimal_pdf_bytes(num_pages=1))

    repo = _register_repo(tc, paper_git_repo)
    repo_id = repo["id"]

    # 1. GET /files returns tex_files, bib_files, other_files, figure_files
    files_data = tc.get(f"/api/repos/{repo_id}/files").json()
    assert "1-intro.tex" in files_data["tex_files"]
    assert "references.bib" in files_data["bib_files"]
    assert "Makefile" in files_data["other_files"]
    assert "figures/fig1.png" in files_data["figure_files"]
    assert "figures/fig1.pdf" in files_data["figure_files"]

    # 1b. GET /asset serves .pdf & .png inline (200), rejects .tex (403), traversal (400), missing (404)
    pdf_asset = tc.get(f"/api/repos/{repo_id}/asset", params={"path": "figures/fig1.pdf"})
    assert pdf_asset.status_code == 200 and pdf_asset.headers["content-type"].startswith("application/pdf")
    png_asset = tc.get(f"/api/repos/{repo_id}/asset", params={"path": "figures/fig1.png"})
    assert png_asset.status_code == 200 and png_asset.headers["content-type"].startswith("image/png")
    assert tc.get(f"/api/repos/{repo_id}/asset", params={"path": "1-intro.tex"}).status_code == 403
    assert tc.get(f"/api/repos/{repo_id}/asset", params={"path": "../etc/passwd"}).status_code == 400
    assert tc.get(f"/api/repos/{repo_id}/asset", params={"path": "figures/missing.pdf"}).status_code == 404

    # 2. GET /file read + security guards (400 traversal, 404 missing, 415 binary)
    read_resp = tc.get(f"/api/repos/{repo_id}/file", params={"path": "1-intro.tex"})
    assert read_resp.status_code == 200, read_resp.text
    rinfo = read_resp.json()
    assert "Introduction" in rinfo["content"]
    assert rinfo["line_count"] >= 5 and len(rinfo["sha256"]) == 64

    assert tc.get(f"/api/repos/{repo_id}/file", params={"path": "../etc/passwd"}).status_code == 400
    assert tc.get(f"/api/repos/{repo_id}/file", params={"path": "nope.tex"}).status_code == 404
    assert tc.get(f"/api/repos/{repo_id}/file", params={"path": "figures/fig1.png"}).status_code == 415

    # 3. PUT /file atomic save + extension allowlist (403 on .py / .env) + traversal (400)
    updated_text = rinfo["content"] + "\n% Added via Write editor test\n"
    put_resp = tc.put(
        f"/api/repos/{repo_id}/file",
        json={"path": "1-intro.tex", "content": updated_text, "compile_after": False},
    )
    assert put_resp.status_code == 200, put_resp.text
    assert put_resp.json()["saved"] is True
    assert put_resp.json()["sha256"] != rinfo["sha256"]
    assert (paper_git_repo / "1-intro.tex").read_text(encoding="utf-8") == updated_text

    assert (
        tc.put(
            f"/api/repos/{repo_id}/file",
            json={"path": "../escape.tex", "content": "nope"},
        ).status_code
        == 400
    )
    for bad_file in ("exploit.py", ".env"):
        assert (
            tc.put(
                f"/api/repos/{repo_id}/file",
                json={"path": bad_file, "content": "x=1"},
            ).status_code
            == 403
        )

    # 4. POST /file/create (new file, 409 duplicate, 403 disallowed ext)
    create_f = tc.post(
        f"/api/repos/{repo_id}/file/create",
        json={"path": "sections/4-appendix.tex", "content": "\\section{Appendix}\n"},
    )
    assert create_f.status_code == 200, create_f.text
    assert create_f.json()["created"] is True
    assert (paper_git_repo / "sections" / "4-appendix.tex").is_file()

    assert (
        tc.post(
            f"/api/repos/{repo_id}/file/create",
            json={"path": "sections/4-appendix.tex", "content": "dup"},
        ).status_code
        == 409
    )
    assert (
        tc.post(
            f"/api/repos/{repo_id}/file/create",
            json={"path": "bad.py", "content": "print(1)"},
        ).status_code
        == 403
    )

    # 5. GET /api/templates returns all 4 built-in academic templates
    tpl_resp = tc.get("/api/templates")
    assert tpl_resp.status_code == 200
    tpl_ids = {t["id"] for t in tpl_resp.json()}
    assert {"systems-two-col", "ml-conference", "db-two-col", "blank-article"}.issubset(tpl_ids)

    # 6. POST /api/repos/create scaffolds repo + git init + commit, and rejects non-empty dir with 409
    new_dir = tmp_path / "scaffold_sys"
    create_repo = tc.post(
        "/api/repos/create",
        json={
            "name": "NovaStore",
            "directory": str(new_dir),
            "template": "systems-two-col",
            "venue": "OSDI",
            "title": "NovaStore: Fast Key-Value Storage",
            "init_git": True,
            "compile_initial": False,
        },
    )
    assert create_repo.status_code == 200, create_repo.text
    cdata = create_repo.json()
    assert cdata["repo"]["name"] == "NovaStore"
    assert cdata["git_initialized"] is True
    assert "main.tex" in cdata["files_created"]
    assert (new_dir / "sections" / "1-intro.tex").is_file()
    git_log = subprocess.run(
        ["git", "-C", str(new_dir), "log", "-1", "--pretty=%s"],
        capture_output=True,
        text=True,
        check=True,
    )
    assert "initial paper scaffold" in git_log.stdout.lower()

    # Non-empty directory must return HTTP 409 (never overwrite existing files!)
    dup_dir = tc.post(
        "/api/repos/create",
        json={
            "name": "ConflictPaper",
            "directory": str(new_dir),
            "template": "blank-article",
            "compile_initial": False,
        },
    )
    assert dup_dir.status_code == 409

    # 7. CLI `paperops new --no-compile --json`
    cli_dir = tmp_path / "cli_ml_paper"
    runner = CliRunner()
    new_res = runner.invoke(
        cli_main,
        [
            "new",
            "FreshML",
            "--dir",
            str(cli_dir),
            "--template",
            "ml-conference",
            "--venue",
            "NeurIPS",
            "--title",
            "FreshML: Scalable Training",
            "--no-compile",
            "--json",
        ],
    )
    assert new_res.exit_code == 0, new_res.output
    cli_data = json.loads(new_res.output)
    assert cli_data["repo"]["name"] == "FreshML"
    assert cli_data["git_initialized"] is True
    assert (cli_dir / "sections" / "2-method.tex").is_file()


def test_reverse_hunk_undo_preserves_manual_edits_and_detects_conflict(
    tmp_path: Path, paper_git_repo: Path
) -> None:
    data_dir = tmp_path / "reverse_hunk_data"
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)

    repo = _register_repo(tc, paper_git_repo)
    repo_id = repo["id"]
    intro_file = paper_git_repo / "1-intro.tex"

    orig_hunk = "Crucially, our novel framework gracefully degrades under heavy load."
    new_hunk = "Our scheduler keeps P99 latency bounded under saturation."

    pr = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "1-intro.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Tighten claim",
                    "original_text": orig_hunk,
                    "proposed_text": new_hunk,
                }
            ],
        },
    ).json()

    applied_resp = tc.post(f"/api/prs/{pr['id']}/apply", json={"option": "A", "force": False})
    assert applied_resp.status_code == 200, applied_resp.text
    applied_pr = applied_resp.json()["pr"]

    # 1. Zero full-file snapshot files on disk and no full-file content duplicated in backup metadata
    assert applied_pr.get("snapshot_path") is None
    assert not (data_dir / "snapshots").exists()
    assert "\\label{fig:orphan}" not in (applied_pr.get("backup_snapshot") or "")

    # 2. User manually adds lines ABOVE the hunk (shifting line numbers) and edits BELOW the hunk
    manual_top = "% Manual user note added above line 1\n% Second shifted line\n"
    manual_bottom = "\n% Manual user paragraph added at bottom of file\n"
    mutated = manual_top + intro_file.read_text(encoding="utf-8") + manual_bottom
    intro_file.write_text(mutated, encoding="utf-8")

    # Reverting PR must restore ONLY the PR hunk while preserving 100% of manual top & bottom edits
    rev_resp = tc.post(f"/api/prs/{pr['id']}/revert")
    assert rev_resp.status_code == 200, rev_resp.text
    after_revert = intro_file.read_text(encoding="utf-8")
    assert orig_hunk in after_revert
    assert new_hunk not in after_revert
    assert manual_top in after_revert
    assert manual_bottom in after_revert

    # 3. Manually modifying the applied hunk itself must fail safely with HTTP 409 without clobbering
    pr2 = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "1-intro.tex",
            "line_start": 4,
            "line_end": 4,
            "options": [
                {
                    "label": "A",
                    "title": "Tighten claim again",
                    "original_text": orig_hunk,
                    "proposed_text": new_hunk,
                }
            ],
        },
    ).json()
    assert tc.post(f"/api/prs/{pr2['id']}/apply", json={"option": "A", "force": False}).status_code == 200

    hand_edited_hunk = "Our scheduler keeps P99 latency under 2ms even at 100k QPS."
    current_text = intro_file.read_text(encoding="utf-8").replace(new_hunk, hand_edited_hunk)
    intro_file.write_text(current_text, encoding="utf-8")

    conflict_rev = tc.post(f"/api/prs/{pr2['id']}/revert")
    assert conflict_rev.status_code == 409, conflict_rev.text
    assert "手动修改" in conflict_rev.json()["detail"]
    # User's manual edit MUST remain untouched on disk!
    assert hand_edited_hunk in intro_file.read_text(encoding="utf-8")


def test_synctex_filters_section_heading_par_flush_ghost_boxes(
    paper_git_repo: Path,
) -> None:
    import gzip
    from paperops.latex_compiler import estimate_pdf_page, tex_to_pdf_boxes

    # Add a third section file starting on line 1 with \section{Evaluation}
    (paper_git_repo / "3-eval.tex").write_text(
        "\\section{Evaluation}\n"
        "We evaluate throughput across four synthetic benchmarks.\n",
        encoding="utf-8",
    )

    sp = 65782
    synctex_content = "\n".join(
        [
            "SyncTeX Version:1",
            f"Input:1:{paper_git_repo / 'main.tex'}",
            f"Input:2:{paper_git_repo / '1-intro.tex'}",
            f"Input:3:{paper_git_repo / '2-design.tex'}",
            f"Input:4:{paper_git_repo / '3-eval.tex'}",
            "Output:main.pdf",
            "Magnification:1000",
            "Unit:1",
            "X Offset:0",
            "Y Offset:0",
            "Content:",
            "{2",
            # Case A (same-column \par flush on 2-design.tex:1):
            # Ghost trailing paragraph from previous section at y=420..520 (right col),
            # real \section{Design} heading below at y=600 (h=10bp)
            f"h3,1:{318 * sp},{430 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h3,1:{318 * sp},{442 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h3,1:{318 * sp},{454 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h3,1:{318 * sp},{600 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            # Case B (cross-page \par flush on 3-eval.tex:1):
            # Ghost trailing paragraph flushed at bottom of Page 2 right col,
            # while real \section{Evaluation} heading lands at top of Page 3 left col!
            f"h4,1:{318 * sp},{700 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            f"h4,1:{318 * sp},{712 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "}2",
            "{3",
            f"h4,1:{54 * sp},{90 * sp}:{240 * sp},{10 * sp},{2 * sp}",
            "}3",
            "Postamble:",
            "Count:7",
        ]
    )
    (paper_git_repo / "output" / "pdf" / "main.synctex.gz").write_bytes(
        gzip.compress(synctex_content.encode("utf-8"))
    )

    # Same-column ghost paragraph MUST be dropped; only the y~590..602 heading remains
    design_boxes = tex_to_pdf_boxes(paper_git_repo, "2-design.tex", 1, 1)
    assert len(design_boxes) == 1
    assert design_boxes[0]["page"] == 2
    assert design_boxes[0]["y"] > 560
    assert design_boxes[0]["height"] <= 20

    # Cross-page ghost paragraph on Page 2 MUST be dropped; heading & estimated page MUST be Page 3!
    eval_boxes = tex_to_pdf_boxes(paper_git_repo, "3-eval.tex", 1, 1)
    assert len(eval_boxes) == 1
    assert eval_boxes[0]["page"] == 3
    assert eval_boxes[0]["x"] < 100 and eval_boxes[0]["y"] < 120
    assert eval_boxes[0]["height"] <= 20

    from paperops.models import PaperRepo

    repo_obj = PaperRepo(name="TestPaper", path=str(paper_git_repo), main_tex="main.tex")
    est_page = estimate_pdf_page(
        repo_obj,
        "3-eval.tex",
        1,
        (paper_git_repo / "3-eval.tex").read_text(encoding="utf-8").splitlines(),
        pdf_path=paper_git_repo / "output" / "pdf" / "main.pdf",
    )
    assert est_page == 3


def test_security_and_concurrency_hardening(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from paperops.store import PaperOpsStore

    data_dir = tmp_path / "hardening_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)

    # 1. SQLite WAL mode + busy_timeout >= 5000 configured properly
    store = PaperOpsStore(data_dir=data_dir)
    with store._conn() as conn:
        journal = conn.execute("PRAGMA journal_mode;").fetchone()[0]
        timeout = conn.execute("PRAGMA busy_timeout;").fetchone()[0]
        assert str(journal).lower() == "wal"
        assert int(timeout) >= 5000

    # 2. POST /api/repos rejects file path (not dir) and main_tex / bib_file traversal
    not_a_dir = paper_git_repo / "main.tex"
    assert (
        tc.post("/api/repos", json={"name": "Bad1", "path": str(not_a_dir)}).status_code == 400
    )
    assert (
        tc.post(
            "/api/repos",
            json={"name": "Bad2", "path": str(paper_git_repo), "main_tex": "../escape.tex"},
        ).status_code
        == 400
    )
    assert (
        tc.post(
            "/api/repos",
            json={"name": "Bad3", "path": str(paper_git_repo), "bib_file": "../../evil.bib"},
        ).status_code
        == 400
    )

    # 3. POST /api/repos/{id}/prs rejects file traversal and cross-repo issue_id
    repo1 = _register_repo(tc, paper_git_repo)
    repo2_dir = tmp_path / "second_paper"
    repo2_dir.mkdir()
    (repo2_dir / "main.tex").write_text("\\documentclass{article}\\begin{document}Hi\\end{document}\n", encoding="utf-8")
    repo2 = tc.post("/api/repos", json={"name": "Repo2", "path": str(repo2_dir)}).json()
    issue_in_repo2 = tc.post(
        f"/api/repos/{repo2['id']}/issues",
        json={"file": "main.tex", "line_start": 1, "title": "Repo2 issue"},
    ).json()

    assert (
        tc.post(
            f"/api/repos/{repo1['id']}/prs",
            json={
                "file": "../outside.tex",
                "line_start": 1,
                "options": [{"label": "A", "title": "x", "original_text": "a", "proposed_text": "b"}],
            },
        ).status_code
        == 400
    )
    assert (
        tc.post(
            f"/api/repos/{repo1['id']}/prs",
            json={
                "issue_id": issue_in_repo2["id"],
                "file": "1-intro.tex",
                "line_start": 1,
                "options": [{"label": "A", "title": "x", "original_text": "a", "proposed_text": "b"}],
            },
        ).status_code
        in (400, 404)
    )

    # 4. POST /api/repos/{id}/changes rejects disallowed image paths (e.g. /etc/passwd or non-image)
    bad_chg = tc.post(
        f"/api/repos/{repo1['id']}/changes",
        json={
            "summary": "Attempt disallowed attachment",
            "files_changed": ["1-intro.tex"],
            "after_images": ["/etc/passwd"],
        },
    )
    assert bad_chg.status_code in (400, 403)

    # 5. POST /api/repos/create refuses dangerous root/home targets
    for dangerous in ("/", str(Path.home())):
        resp = tc.post(
            "/api/repos/create",
            json={
                "name": "Dangerous",
                "directory": dangerous,
                "template": "blank-article",
                "compile_initial": False,
            },
        )
        assert resp.status_code in (400, 409)

    # 6. Overview separates open_threads vs open_checks cleanly
    tc.post(f"/api/repos/{repo1['id']}/audit?check_dblp=false")
    tc.post(
        f"/api/repos/{repo1['id']}/issues",
        json={"file": "1-intro.tex", "line_start": 2, "source": "advisor", "title": "Thread 1"},
    )
    ov = tc.get(f"/api/repos/{repo1['id']}/overview").json()
    assert ov["stats"]["open_threads"] >= 1
    assert ov["stats"]["open_checks"] >= 1


def test_pluggable_personas_import_export_watch_and_cli(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = tmp_path / "personas_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)
    repo = _register_repo(tc, paper_git_repo)

    # 1. GET /api/personas returns the 4 discipline-neutral builtins
    builtins = tc.get(f"/api/personas?repo_id={repo['id']}").json()
    builtin_ids = {p["id"] for p in builtins}
    assert {"venue-reviewer", "claims-logic", "writing-deai", "devils-advocate"}.issubset(
        builtin_ids
    )
    assert all(p["scope"] == "builtin" for p in builtins if p["id"] in {
        "venue-reviewer", "claims-logic", "writing-deai", "devils-advocate"
    })

    # 2. POST /api/personas/import: SKILL.md frontmatter file
    skill_md = """---
name: Reproducibility Auditor
name_zh: 可复现性审计员
description: Checks artifact availability, seeds, and hyperparams.
source_tag: pc
color: emerald
---
# Reproducibility Checklist
- Verify every claimed table or figure cites exact dataset version and hardware.
- Flag missing random seeds or unstated hyperparameter sweeps.
"""
    imp_skill = tc.post(
        "/api/personas/import",
        json={"content": skill_md, "filename": "SKILL.md", "scope": "personal"},
    )
    assert imp_skill.status_code in (200, 201), imp_skill.text
    p_skill = imp_skill.json()
    assert p_skill["name"] == "Reproducibility Auditor"
    assert p_skill["scope"] == "personal"
    assert "random seeds" in p_skill["prompt"]

    # 3. POST /api/personas/import: plain Markdown without frontmatter (extracts # Heading)
    plain_md = """# Security Threat Model Reviewer

Check whether the threat model clearly states adversary capabilities, trust boundaries, and out-of-scope attacks.
"""
    imp_plain = tc.post(
        "/api/personas/import",
        json={"content": plain_md, "filename": "threat-model.md", "scope": "personal"},
    )
    assert imp_plain.status_code in (200, 201), imp_plain.text
    p_plain = imp_plain.json()
    assert p_plain["name"] == "Security Threat Model Reviewer"
    assert "trust boundaries" in p_plain["prompt"]

    # 4. POST /api/personas/import: community preset presets/personas/systems-osdi-sosp.md
    preset_path = Path(__file__).resolve().parent.parent / "presets" / "personas" / "systems-osdi-sosp.md"
    assert preset_path.exists()
    imp_preset = tc.post(
        "/api/personas/import",
        json={
            "content": preset_path.read_text(encoding="utf-8"),
            "filename": preset_path.name,
            "scope": "personal",
        },
    )
    assert imp_preset.status_code in (200, 201), imp_preset.text
    p_preset = imp_preset.json()
    assert p_preset["id"] == "systems-osdi-sosp"
    assert p_preset["source_tag"] == "pc"

    # 5. GET /api/personas/{id}/export returns YAML frontmatter + Markdown body
    exp = tc.get(f"/api/personas/{p_skill['id']}/export")
    assert exp.status_code == 200
    exp_data = exp.json()
    assert exp_data["filename"].endswith(".md")
    assert exp_data["content"].startswith("---")
    assert "Reproducibility Auditor" in exp_data["content"]
    assert "random seeds" in exp_data["content"]

    # 6. PATCH personal + builtin override, and DELETE (400 on builtin, 200 on personal)
    patched = tc.patch(
        f"/api/personas/{p_plain['id']}",
        json={"description": "Updated threat model auditor", "enabled": False},
    )
    assert patched.status_code == 200
    assert patched.json()["description"] == "Updated threat model auditor"
    assert patched.json()["enabled"] is False

    patched_builtin = tc.patch("/api/personas/devils-advocate", json={"enabled": False})
    assert patched_builtin.status_code == 200
    assert patched_builtin.json()["enabled"] is False
    # Restore builtin enabled
    assert tc.patch("/api/personas/devils-advocate", json={"enabled": True}).status_code == 200

    assert tc.delete("/api/personas/venue-reviewer").status_code == 400
    assert tc.delete(f"/api/personas/{p_plain['id']}").status_code == 200

    # 7. POST /api/repos/{id}/review-requests injects custom persona_prompts into watch/wait
    rr = tc.post(
        f"/api/repos/{repo['id']}/review-requests",
        json={
            "personas": [p_skill["id"]],
            "scope": "1-intro.tex",
            "focus_note": "Verify exact claims in Introduction",
        },
    )
    assert rr.status_code in (200, 201), rr.text
    rr_body = rr.json()
    assert any(p["id"] == p_skill["id"] and "random seeds" in p["prompt"] for p in rr_body["persona_prompts"])
    assert "Reproducibility Auditor" in rr_body["fallback_prompt"]

    wait_resp = tc.get(f"/api/repos/{repo['id']}/watch/wait?timeout=0.5")
    assert wait_resp.status_code == 200
    wait_data = wait_resp.json()
    reqs = wait_data.get("review_requests", [])
    assert len(reqs) >= 1
    assert any(
        any(pp["id"] == p_skill["id"] and "random seeds" in pp["prompt"] for pp in r.get("persona_prompts", []))
        for r in reqs
    )

    # 8. Empty personas allowed when focus_note is non-empty; 400 when both empty
    bad_rr = tc.post(
        f"/api/repos/{repo['id']}/review-requests",
        json={"personas": [], "scope": "all", "focus_note": "   "},
    )
    assert bad_rr.status_code == 400

    adhoc_rr = tc.post(
        f"/api/repos/{repo['id']}/review-requests",
        json={
            "personas": [],
            "scope": "1-intro.tex",
            "focus_note": "Check all undefined acronyms in Section 1",
        },
    )
    assert adhoc_rr.status_code in (200, 201), adhoc_rr.text
    assert adhoc_rr.json()["request"]["personas"] == []
    assert adhoc_rr.json()["persona_prompts"] == []

    # 9. CLI: paperops persona list --json & paperops persona import <file> --json
    import json
    import os
    import sys

    cli_env = {**os.environ, "PAPEROPS_DATA_DIR": str(data_dir)}
    cli_preset = Path(__file__).resolve().parent.parent / "presets" / "personas" / "ml-neurips-icml.md"
    imp_cli = subprocess.run(
        [sys.executable, "-m", "paperops.cli", "persona", "import", str(cli_preset), "--json"],
        env=cli_env,
        capture_output=True,
        text=True,
        check=True,
    )
    imp_cli_data = json.loads(imp_cli.stdout)
    assert imp_cli_data["id"] == "ml-neurips-icml"

    list_cli = subprocess.run(
        [sys.executable, "-m", "paperops.cli", "persona", "list", "--json"],
        env=cli_env,
        capture_output=True,
        text=True,
        check=True,
    )
    list_cli_data = json.loads(list_cli.stdout)
    cli_ids = {p["id"] for p in list_cli_data}
    assert {"venue-reviewer", "claims-logic", "writing-deai", "devils-advocate", "ml-neurips-icml"}.issubset(
        cli_ids
    )


def test_pr_queue_overlap_batch_apply_dismiss_and_supersedes(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json
    import os
    import sys

    data_dir = tmp_path / "pr_batch_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))
    app = create_app(data_dir=data_dir)
    tc = TestClient(app)

    # Create a clean multi-line section file for bottom-to-top batch apply & overlap tests
    sec_path = paper_git_repo / "4-batch.tex"
    sec_lines = [
        "\\section{Batch Test}",
        "Line two intro claim.",
        "Line three stays untouched.",
        "Line four stays untouched.",
        "Line five middle detail.",
        "Line six stays untouched.",
        "Line seven bottom claim.",
        "Line eight tail.",
    ]
    sec_path.write_text("\n".join(sec_lines) + "\n", encoding="utf-8")
    subprocess.run(["git", "add", "4-batch.tex"], cwd=paper_git_repo, check=True)
    subprocess.run(
        [
            "git",
            "-c",
            "user.name=Student",
            "-c",
            "user.email=student@example.com",
            "commit",
            "-m",
            "Add batch test section",
        ],
        cwd=paper_git_repo,
        check=True,
        capture_output=True,
    )

    repo = _register_repo(tc, paper_git_repo)
    repo_id = repo["id"]

    # 1. Create two non-overlapping PRs (top L2 and bottom L7) + one overlapping PR (L2-L3)
    pr_top = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "4-batch.tex",
            "line_start": 2,
            "line_end": 2,
            "options": [
                {
                    "label": "A",
                    "title": "Plan A (Tighten top line)",
                    "original_text": "Line two intro claim.",
                    "proposed_text": "Line two sharpened intro claim.",
                }
            ],
        },
    ).json()

    pr_bottom = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "4-batch.tex",
            "line_start": 7,
            "line_end": 7,
            "options": [
                {
                    "label": "A",
                    "title": "Plan A (Expand bottom line to 3 lines)",
                    "original_text": "Line seven bottom claim.",
                    "proposed_text": "Line seven expanded part one.\nLine seven expanded part two.\nLine seven expanded part three.",
                }
            ],
        },
    ).json()

    pr_overlap = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "4-batch.tex",
            "line_start": 2,
            "line_end": 3,
            "options": [
                {
                    "label": "A",
                    "title": "Plan A (Overlaps top PR)",
                    "original_text": "Line two intro claim.\nLine three stays untouched.",
                    "proposed_text": "Line two alt.\nLine three alt.",
                }
            ],
        },
    ).json()

    # Verify overlapping_pr_ids detection on GET /api/repos/{id}/prs
    listed = {p["id"]: p for p in tc.get(f"/api/repos/{repo_id}/prs").json()}
    assert pr_overlap["id"] in listed[pr_top["id"]]["overlapping_pr_ids"]
    assert pr_top["id"] in listed[pr_overlap["id"]]["overlapping_pr_ids"]
    assert listed[pr_bottom["id"]]["overlapping_pr_ids"] == []

    # 2. POST /prs/batch-apply rejects overlapping PR pair with HTTP 409 Conflict
    conflict_resp = tc.post(
        f"/api/repos/{repo_id}/prs/batch-apply",
        json={"pr_ids": [pr_top["id"], pr_overlap["id"]], "option": "plan_a"},
    )
    assert conflict_resp.status_code == 409, conflict_resp.text

    # 3. POST /prs/batch-apply applies 2 non-overlapping PRs safely bottom-to-top
    #    Pass top first in input list to prove backend sorts descending (bottom-to-top)!
    batch_ok = tc.post(
        f"/api/repos/{repo_id}/prs/batch-apply",
        json={"pr_ids": [pr_top["id"], pr_bottom["id"]], "option": "plan_a", "force": True},
    )
    assert batch_ok.status_code == 200, batch_ok.text
    bdata = batch_ok.json()
    assert set(bdata["applied"]) == {pr_top["id"], pr_bottom["id"]}
    assert bdata["errors"] == []

    updated_text = sec_path.read_text(encoding="utf-8")
    assert "Line two sharpened intro claim." in updated_text
    assert "Line seven expanded part one.\nLine seven expanded part two.\nLine seven expanded part three." in updated_text
    assert "Line three stays untouched." in updated_text

    # 4. POST /prs/batch-dismiss bulk-dismisses open PRs without rule distillation
    dismiss_resp = tc.post(
        f"/api/repos/{repo_id}/prs/batch-dismiss",
        json={"pr_ids": [pr_overlap["id"]], "reason": "No longer needed"},
    )
    assert dismiss_resp.status_code == 200, dismiss_resp.text
    assert dismiss_resp.json()["dismissed"] == [pr_overlap["id"]]
    after_dismiss = {p["id"]: p for p in tc.get(f"/api/repos/{repo_id}/prs").json()}
    assert after_dismiss[pr_overlap["id"]]["status"] == "rejected"

    # 5. Auto-supersede via REST API, CLI --supersedes, and MCP paperops_create_pr
    old_api_pr = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "4-batch.tex",
            "line_start": 5,
            "line_end": 5,
            "options": [
                {
                    "label": "A",
                    "title": "Old draft v1",
                    "original_text": "Line five middle detail.",
                    "proposed_text": "Line five v1.",
                }
            ],
        },
    ).json()

    new_api_pr = tc.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "file": "4-batch.tex",
            "line_start": 5,
            "line_end": 5,
            "supersedes": [old_api_pr["id"]],
            "options": [
                {
                    "label": "A",
                    "title": "Consolidated draft v2",
                    "original_text": "Line five middle detail.",
                    "proposed_text": "Line five v2.",
                }
            ],
        },
    ).json()
    prs_after_api = {p["id"]: p for p in tc.get(f"/api/repos/{repo_id}/prs").json()}
    assert prs_after_api[old_api_pr["id"]]["status"] == "rejected"
    assert new_api_pr["id"] in (prs_after_api[old_api_pr["id"]].get("reject_reason") or "")
    assert prs_after_api[new_api_pr["id"]]["status"] == "open"

    # CLI: paperops pr create --supersedes <new_api_pr>
    cli_env = {**os.environ, "PAPEROPS_DATA_DIR": str(data_dir)}
    cli_res = subprocess.run(
        [
            sys.executable,
            "-m",
            "paperops.cli",
            "pr",
            "create",
            "--repo",
            repo_id,
            "--file",
            "4-batch.tex",
            "--line-start",
            "5",
            "--line-end",
            "5",
            "--original",
            "Line five middle detail.",
            "--plan-a",
            "Line five v3 from CLI.",
            "--plan-a-title",
            "CLI v3",
            "--supersedes",
            new_api_pr["id"],
            "--json",
        ],
        env=cli_env,
        capture_output=True,
        text=True,
        check=True,
    )
    cli_pr = json.loads(cli_res.stdout)
    prs_after_cli = {p["id"]: p for p in tc.get(f"/api/repos/{repo_id}/prs").json()}
    assert prs_after_cli[new_api_pr["id"]]["status"] == "rejected"
    assert cli_pr["id"] in (prs_after_cli[new_api_pr["id"]].get("reject_reason") or "")
    assert prs_after_cli[cli_pr["id"]]["status"] == "open"

    # MCP: paperops_create_pr(..., supersedes=[cli_pr["id"]])
    from paperops.mcp_server import handle_jsonrpc_message

    mcp_resp = handle_jsonrpc_message(
        {
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "paperops_create_pr",
                "arguments": {
                    "repo": repo_id,
                    "file": "4-batch.tex",
                    "line_start": 5,
                    "line_end": 5,
                    "plan_a_title": "MCP v4",
                    "plan_a_summary": "Supersede CLI PR cleanly via MCP.",
                    "plan_a_text": "Line five v4 from MCP.",
                    "supersedes": [cli_pr["id"]],
                },
            },
        },
        data_dir=data_dir,
    )
    assert mcp_resp is not None and "result" in mcp_resp, mcp_resp
    assert mcp_resp["result"].get("isError") is not True, mcp_resp
    mcp_out = json.loads(mcp_resp["result"]["content"][0]["text"])
    assert cli_pr["id"] in mcp_out["superseded_pr_ids"]
    prs_after_mcp = {p["id"]: p for p in tc.get(f"/api/repos/{repo_id}/prs").json()}
    assert prs_after_mcp[cli_pr["id"]]["status"] == "rejected"
    assert mcp_out["pr"]["id"] in (prs_after_mcp[cli_pr["id"]].get("reject_reason") or "")
    assert prs_after_mcp[mcp_out["pr"]["id"]]["status"] == "open"


def test_tier1_symbols_search_and_compile_diagnostics(
    tmp_path: Path, paper_git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from paperops.latex_compiler import parse_compile_diagnostics

    data_dir = tmp_path / "tier1_data"
    monkeypatch.setenv("PAPEROPS_DATA_DIR", str(data_dir))

    # Add custom macro, labeled figure, and distinct-case text for symbol/search tests
    (paper_git_repo / "main.tex").write_text(
        "\\documentclass{article}\n"
        "\\newcommand{\\sysname}{\\textsc{TurboIndex}}\n"
        "\\def\\codec{\\textsc{QFQ}}\n"
        "\\begin{document}\n"
        "\\input{1-intro}\n"
        "\\input{2-design}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    (paper_git_repo / "1-intro.tex").write_text(
        "\\section{Introduction}\\label{sec:intro}\n"
        "PipeANN achieves fast disk graph search \\cite{smith2024}.\n"
        "Lowercase pipeann check on line three.\n",
        encoding="utf-8",
    )
    (paper_git_repo / "2-design.tex").write_text(
        "\\section{System Design}\\label{sec:design}\n"
        "\\begin{figure}[t]\n"
        "\\includegraphics{figures/arch.pdf}\n"
        "\\caption{Architecture overview of PipeANN integration.}\\label{fig:arch}\n"
        "\\end{figure}\n",
        encoding="utf-8",
    )
    (paper_git_repo / "figures").mkdir(exist_ok=True)
    (paper_git_repo / "figures" / "arch.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    (paper_git_repo / "references.bib").write_text(
        "@inproceedings{smith2024,\n"
        "  author = {Alice Smith and Bob Lee},\n"
        "  title = {{Fast Disk-Graph Vector Search}},\n"
        "  booktitle = {OSDI},\n"
        "  year = {2024}\n"
        "}\n",
        encoding="utf-8",
    )

    app = create_app(data_dir=data_dir)
    tc = TestClient(app)
    repo = _register_repo(tc, paper_git_repo)
    repo_id = repo["id"]

    # 1. GET /api/repos/{id}/symbols
    syms_resp = tc.get(f"/api/repos/{repo_id}/symbols")
    assert syms_resp.status_code == 200, syms_resp.text
    syms = syms_resp.json()

    cite_keys = {c["key"]: c for c in syms["citations"]}
    assert "smith2024" in cite_keys
    assert cite_keys["smith2024"]["year"] == "2024"
    assert "Fast Disk-Graph Vector Search" in cite_keys["smith2024"]["title"]

    label_map = {lb["key"]: lb for lb in syms["labels"]}
    assert "sec:intro" in label_map
    assert label_map["sec:intro"]["file"] == "1-intro.tex"
    assert "Introduction" in (label_map["sec:intro"].get("context") or "")
    assert "fig:arch" in label_map
    assert label_map["fig:arch"]["kind"] == "fig"
    assert "Architecture overview" in (label_map["fig:arch"].get("context") or "")

    assert any(f.endswith("figures/arch.pdf") for f in syms["figures"])
    macro_names = {m["name"] for m in syms["macros"]}
    assert "\\sysname" in macro_names
    assert "\\codec" in macro_names

    # 2. GET /api/repos/{id}/search (plain, case_sensitive, regex, empty, invalid regex -> 400)
    empty_s = tc.get(f"/api/repos/{repo_id}/search", params={"q": ""}).json()
    assert empty_s["total_matches"] == 0 and empty_s["files"] == []

    plain_s = tc.get(f"/api/repos/{repo_id}/search", params={"q": "PipeANN"}).json()
    assert plain_s["total_matches"] >= 3  # 2 in 1-intro.tex (case-insensitive) + 1 in 2-design.tex
    matched_files = {f["file"] for f in plain_s["files"]}
    assert {"1-intro.tex", "2-design.tex"}.issubset(matched_files)

    case_s = tc.get(
        f"/api/repos/{repo_id}/search",
        params={"q": "PipeANN", "case_sensitive": "true"},
    ).json()
    assert case_s["total_matches"] == 2  # excludes lowercase "pipeann"

    regex_s = tc.get(
        f"/api/repos/{repo_id}/search",
        params={"q": r"\\label\{(sec|fig):[a-z]+\}", "regex": "true"},
    ).json()
    assert regex_s["total_matches"] == 3

    bad_regex = tc.get(
        f"/api/repos/{repo_id}/search",
        params={"q": "[unclosed", "regex": "true"},
    )
    assert bad_regex.status_code == 400

    # 3. parse_compile_diagnostics extracts ! error + file stack, Overfull \hbox, undef ref/cite
    sample_log = (
        "(./main.tex\n"
        "(./1-intro.tex\n"
        "! Undefined control sequence.\n"
        "l.2 PipeANN achieves \\badmacro\n"
        "                              fast search.\n"
        "Overfull \\hbox (14.2pt too wide) in paragraph at lines 2--3\n"
        "LaTeX Warning: Reference `sec:missing' on page 1 undefined on input line 3.\n"
        "LaTeX Warning: Citation `ghost2025' on page 1 undefined on input line 2.\n"
        ")\n"
        ")\n"
    )
    diags = parse_compile_diagnostics(sample_log, repo_path=paper_git_repo)
    kinds = {d.kind for d in diags}
    assert "latex_error" in kinds
    assert "overfull" in kinds
    assert "undef_ref" in kinds
    assert "undef_cite" in kinds

    err_diag = next(d for d in diags if d.kind == "latex_error")
    assert err_diag.severity == "error"
    assert err_diag.file == "1-intro.tex"
    assert err_diag.line == 2
    assert "Undefined control sequence" in err_diag.message

    ovf_diag = next(d for d in diags if d.kind == "overfull")
    assert ovf_diag.file == "1-intro.tex"
    assert ovf_diag.line == 2

    ref_diag = next(d for d in diags if d.kind == "undef_ref")
    assert ref_diag.file == "1-intro.tex"
    assert ref_diag.line == 3

    cite_diag = next(d for d in diags if d.kind == "undef_cite")
    assert cite_diag.file == "1-intro.tex"
    assert cite_diag.line == 2

















