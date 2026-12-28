"""Tests for ExperimentOps (Phase 1), LaTeX-aware English prose auditor, and zero-login read-only share links."""

from __future__ import annotations

import io
import json
from pathlib import Path
import zipfile

from fastapi.testclient import TestClient

from paperops.api import create_app


def _make_experiment_paper(tmp_path: Path) -> tuple[TestClient, str, Path]:
    repo_dir = tmp_path / "exp_paper"
    (repo_dir / "sections").mkdir(parents=True, exist_ok=True)
    (repo_dir / "results").mkdir(parents=True, exist_ok=True)

    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n"
        "\\begin{document}\n"
        "\\begin{abstract}\n"
        "Our system achieves 2.3\\times speedup and 82.92\\% strict accuracy on Mixed-50K.\n"
        "\\end{abstract}\n"
        "\\input{sections/eval}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "eval.tex").write_text(
        "\\section{Evaluation}\n"
        "On Mixed-50K, our system achieves 2.18\\times speedup and 82.92\\% strict accuracy.\n"
        "We also run a evaluation of teh the performace with \"quoted\" text.\n"
        "Formula $a + an + \\text{teh}$ and \\cite{performace2026} must be ignored.\n"
        "We use an unified framework and a hour glass, plus an LLM and a user.\n",
        encoding="utf-8",
    )
    (repo_dir / "results" / "metrics.json").write_text(
        json.dumps({"mixed50k": {"ours": {"strict_acc": 82.92, "speedup": 2.3}}}, indent=2),
        encoding="utf-8",
    )
    (repo_dir / "results" / "table.csv").write_text(
        "model,latency_ms,qps\nOurs,12.4,42000\nBaseline,28.5,18000\n",
        encoding="utf-8",
    )

    app = create_app(data_dir=tmp_path / "data")
    client = TestClient(app)
    r = client.post(
        "/api/repos",
        json={"name": "ExpPaper", "path": str(repo_dir), "venue": "OSDI"},
    )
    assert r.status_code == 200, r.text
    return client, r.json()["id"], repo_dir


def test_experimentops_cross_section_scan_lineage_snapshot_and_sync_pr(tmp_path: Path) -> None:
    client, repo_id, repo_dir = _make_experiment_paper(tmp_path)

    # 1. Cross-section scan discovers data files AND catches Abstract 2.3x vs Eval 2.18x mismatch!
    ov = client.get(f"/api/repos/{repo_id}/experiments/overview")
    assert ov.status_code == 200, ov.text
    body = ov.json()
    assert "results/metrics.json" in body["data_files"]
    assert "results/table.csv" in body["data_files"]
    alerts = body["number_scan"]["inconsistency_alerts"]
    assert any(
        {al["a"]["value"], al["b"]["value"]} == {2.18, 2.3} for al in alerts
    ), f"Expected 2.3x vs 2.18x cross-section alert, got {alerts}"

    # 2. Bind JSON metric & CSV metric -> snapshot backed up automatically
    r_bind = client.post(
        f"/api/repos/{repo_id}/experiments/bindings",
        json={
            "label": "Mixed-50K Strict Acc",
            "data_file": "results/metrics.json",
            "selector": "mixed50k.ours.strict_acc",
            "format_spec": "{value:.2f}\\%",
        },
    )
    assert r_bind.status_code == 200, r_bind.text
    binding = r_bind.json()
    assert binding["last_value"] == "82.92\\%"
    assert len(binding["history"]) == 1
    snap_path = tmp_path / "data" / binding["snapshot_path"]
    assert snap_path.is_file()

    r_csv = client.post(
        f"/api/repos/{repo_id}/experiments/bindings",
        json={
            "label": "Ours Latency",
            "data_file": "results/table.csv",
            "selector": "Ours:latency_ms",
            "format_spec": "{value:.1f} ms",
        },
    )
    assert r_csv.status_code == 200, r_csv.text
    assert r_csv.json()["last_value"] == "12.4 ms"

    # Initial status is synced (matches both main.tex and sections/eval.tex!)
    ov2 = client.get(f"/api/repos/{repo_id}/experiments/overview").json()
    b_eval = next(b for b in ov2["bindings"] if b["id"] == binding["id"])
    assert b_eval["status"] == "synced"
    assert len(b_eval["matched_occurrences"]) == 2

    # 3. Mutate raw metrics.json -> PaperOps backs up new snapshot AND flags paper_stale across BOTH .tex files!
    (repo_dir / "results" / "metrics.json").write_text(
        json.dumps({"mixed50k": {"ours": {"strict_acc": 84.15, "speedup": 2.3}}}, indent=2),
        encoding="utf-8",
    )
    ov3 = client.get(f"/api/repos/{repo_id}/experiments/overview").json()
    b_stale = next(b for b in ov3["bindings"] if b["id"] == binding["id"])
    assert b_stale["status"] == "paper_stale"
    assert b_stale["current_value"] == "84.15\\%"
    assert len(b_stale["history"]) == 2
    assert len(b_stale["stale_occurrences"]) == 2

    # 4. 1-click Generate Sync PR -> creates multi-file atomic PR updating BOTH main.tex and sections/eval.tex
    r_pr = client.post(
        f"/api/repos/{repo_id}/experiments/bindings/{binding['id']}/sync-pr"
    )
    assert r_pr.status_code == 200, r_pr.text
    assert r_pr.json()["updated_lines"] == 2
    pr_id = r_pr.json()["pr"]["id"]

    # Apply the generated PR and verify BOTH .tex files are updated cleanly!
    r_apply = client.post(f"/api/prs/{pr_id}/apply", json={"option": "A"})
    assert r_apply.status_code == 200, r_apply.text
    assert "84.15\\%" in (repo_dir / "main.tex").read_text(encoding="utf-8")
    assert "84.15\\%" in (repo_dir / "sections" / "eval.tex").read_text(encoding="utf-8")


def test_latex_aware_prose_auditor_catches_real_issues_and_skips_math_and_macros(
    tmp_path: Path,
) -> None:
    client, repo_id, _ = _make_experiment_paper(tmp_path)

    r = client.get(
        f"/api/repos/{repo_id}/prose-check",
        params={"path": "sections/eval.tex"},
    )
    assert r.status_code == 200, r.text
    findings = r.json()["findings"]
    rule_ids = {f["rule_id"] for f in findings}
    titles = " | ".join(f["title"] for f in findings)

    # Catches real typos, repeated word, a/an mismatches, straight quotes
    assert "prose_academic_typo" in rule_ids
    assert "teh" in titles and "performace" in titles
    assert "prose_article_mismatch" in rule_ids
    assert "a evaluation" in titles
    assert "an unified" in titles
    assert "a hour" in titles
    assert "prose_straight_quotes" in rule_ids

    # Must NOT flag valid phonetic forms ("an LLM", "a user") or math/cite tokens ("performace2026")
    assert "an LLM" not in titles
    assert "a user" not in titles
    assert "performace2026" not in titles

    # Also integrated into full deterministic audit!
    r_audit = client.post(f"/api/repos/{repo_id}/audit", json={"check_dblp": False})
    assert r_audit.status_code == 200, r_audit.text
    issues = client.get(f"/api/repos/{repo_id}/issues").json()
    assert any(i["rule_id"] == "prose_academic_typo" for i in issues)


def test_zero_login_readonly_share_link_and_guest_comments_in_server_mode(
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "srv_data"
    ws_root = tmp_path / "workspaces"
    app = create_app(data_dir=data_dir, server_mode=True, workspace_root=ws_root)

    alice = TestClient(app)
    assert (
        alice.post(
            "/api/auth/setup",
            json={"handle": "alice", "display_name": "Alice", "password": "password123"},
        ).status_code
        == 200
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "paper/main.tex",
            "\\documentclass{article}\n\\begin{document}\nHello shared paper.\n\\end{document}\n",
        )
        zf.writestr("paper/main.pdf", "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n")

    repo = alice.post(
        "/api/repos/import-zip",
        data={"name": "SharedPaper", "venue": "SIGMOD"},
        files={"file": ("paper.zip", buf.getvalue(), "application/zip")},
    ).json()["repo"]
    repo_id = repo["id"]

    # Create read-only share link with guest comments enabled
    r_link = alice.post(
        f"/api/repos/{repo_id}/share-links",
        json={"label": "For Prof. Lee", "allow_comments": True, "expires_days": 14},
    )
    assert r_link.status_code == 200, r_link.text
    link = r_link.json()
    token = link["token"]
    assert token.startswith("shr_")

    # Unauthenticated guest can view metadata & PDF without logging in (in server_mode=True!)
    guest = TestClient(app)
    assert guest.get(f"/api/repos/{repo_id}/file?path=main.tex").status_code == 401

    r_pub = guest.get(f"/api/share/{token}")
    assert r_pub.status_code == 200, r_pub.text
    pub = r_pub.json()
    assert pub["paper_name"] == "SharedPaper"
    assert pub["pdf_available"] is True
    assert pub["allow_comments"] is True

    r_pdf = guest.get(f"/api/share/{token}/pdf")
    assert r_pdf.status_code == 200
    assert r_pdf.headers["content-type"].startswith("application/pdf")
    assert r_pdf.content.startswith(b"%PDF-1.4")

    # Guest posts a review note -> lands directly in Alice's Discussions as source='external'
    r_note = guest.post(
        f"/api/share/{token}/comments",
        json={"guest_name": "Prof. Lee", "page": 3, "body": "Please clarify Table 1 baseline."},
    )
    assert r_note.status_code == 200, r_note.text
    alice_issues = alice.get(f"/api/repos/{repo_id}/issues").json()
    assert any(
        i["source"] == "external" and "Prof. Lee" in i["title"] for i in alice_issues
    )

    # Revoking the link immediately blocks further guest access (404)
    assert (
        alice.delete(f"/api/repos/{repo_id}/share-links/{link['id']}").status_code == 200
    )
    assert guest.get(f"/api/share/{token}").status_code == 404
    assert guest.get(f"/api/share/{token}/pdf").status_code == 404
    assert (
        guest.post(
            f"/api/share/{token}/comments",
            json={"guest_name": "Prof. Lee", "body": "Should fail"},
        ).status_code
        == 404
    )
