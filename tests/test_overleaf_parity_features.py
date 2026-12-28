"""Tests for project compile settings, clean rebuild, citation lookup/insert, and latexdiff."""

from __future__ import annotations

from pathlib import Path
import subprocess

from fastapi.testclient import TestClient

from paperops.api import create_app
from paperops import citations as citations_mod
from paperops import latexdiff_runner as latexdiff_mod
from paperops.models import CompileReport
from paperops.tex.toolchain import _clean_build_caches


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=True,
    )


def test_project_settings_patch_and_clean_cache_helper(tmp_path: Path) -> None:
    paper_dir = tmp_path / "paper"
    paper_dir.mkdir()
    (paper_dir / "main.tex").write_text("\\documentclass{article}\n", encoding="utf-8")
    (paper_dir / "rebuttal.tex").write_text("\\documentclass{article}\n", encoding="utf-8")
    (paper_dir / "refs.bib").write_text("", encoding="utf-8")

    app = create_app(data_dir=tmp_path / "data", server_mode=False)
    client = TestClient(app)

    created = client.post(
        "/api/repos",
        json={"name": "Demo", "path": str(paper_dir), "main_tex": "main.tex", "bib_file": "refs.bib"},
    )
    assert created.status_code == 200
    repo_id = created.json()["id"]
    assert created.json()["compile_engine"] == "auto"

    # Update main_tex and compiler engine
    patched = client.patch(
        f"/api/repos/{repo_id}",
        json={"main_tex": "rebuttal.tex", "compile_engine": "xelatex", "venue": "ICML 2027"},
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["main_tex"] == "rebuttal.tex"
    assert body["compile_engine"] == "xelatex"
    assert body["venue"] == "ICML 2027"

    # Path traversal in main_tex must be rejected
    bad = client.patch(f"/api/repos/{repo_id}", json={"main_tex": "../outside.tex"})
    assert bad.status_code == 400

    # Clean build caches removes build_dir and stale .aux/.bbl
    build_dir = tmp_path / "data" / "builds" / repo_id
    build_dir.mkdir(parents=True)
    (build_dir / "rebuttal.aux").write_text("stale", encoding="utf-8")
    (paper_dir / "rebuttal.aux").write_text("stale", encoding="utf-8")
    (paper_dir / "rebuttal.bbl").write_text("stale", encoding="utf-8")
    _clean_build_caches(paper_dir, build_dir, "rebuttal")
    assert not build_dir.exists()
    assert not (paper_dir / "rebuttal.aux").exists()
    assert not (paper_dir / "rebuttal.bbl").exists()


def test_citation_lookup_and_deduplicated_bib_insert(tmp_path: Path, monkeypatch) -> None:
    paper_dir = tmp_path / "paper"
    paper_dir.mkdir()
    (paper_dir / "main.tex").write_text("\\documentclass{article}\n", encoding="utf-8")
    (paper_dir / "refs.bib").write_text("", encoding="utf-8")

    # Mock external HTTP lookup for deterministic offline testing
    def fake_http_get(url: str, *, accept: str = "application/json", timeout: float = 10.0) -> str:
        if "arxiv.org" in url:
            return """<?xml version="1.0" encoding="UTF-8"?>
            <feed xmlns="http://www.w3.org/2005/Atom">
              <entry>
                <title>Attention Is All You Need</title>
                <published>2017-06-12T00:00:00Z</published>
                <author><name>Ashish Vaswani</name></author>
              </entry>
            </feed>"""
        if "dblp.org" in url:
            return '{"result":{"hits":{"hit":[{"info":{"title":"Attention Is All You Need.","authors":{"author":[{"text":"Ashish Vaswani"}]},"venue":"NeurIPS","year":"2017","type":"Conference and Workshop Papers"}}]}}}'
        return "{}"

    monkeypatch.setattr(citations_mod, "_http_get_text", fake_http_get)

    app = create_app(data_dir=tmp_path / "data", server_mode=False)
    client = TestClient(app)
    repo_id = client.post(
        "/api/repos",
        json={"name": "CitePaper", "path": str(paper_dir), "main_tex": "main.tex", "bib_file": "refs.bib"},
    ).json()["id"]

    sr = client.get(f"/api/repos/{repo_id}/citations/search?q=1706.03762")
    assert sr.status_code == 200
    sdata = sr.json()
    assert sdata["detected_kind"] == "arxiv"
    assert len(sdata["results"]) >= 2
    # Published NeurIPS DBLP entry should be promoted above preprint!
    assert sdata["results"][0]["venue"] == "NeurIPS"
    assert sdata["results"][0]["is_preprint"] is False

    first = sdata["results"][0]
    ins1 = client.post(
        f"/api/repos/{repo_id}/citations/insert",
        json={"bibtex": first["bibtex"], "key": first["key"]},
    )
    assert ins1.status_code == 200
    assert ins1.json()["added"] is True
    assert ins1.json()["duplicate"] is False
    assert ins1.json()["cite_snippet"] == f"\\cite{{{first['key']}}}"
    assert first["key"] in (paper_dir / "refs.bib").read_text(encoding="utf-8")

    # Second insert of same key must deduplicate
    ins2 = client.post(
        f"/api/repos/{repo_id}/citations/insert",
        json={"bibtex": first["bibtex"], "key": first["key"]},
    )
    assert ins2.status_code == 200
    assert ins2.json()["added"] is False
    assert ins2.json()["duplicate"] is True

    # Non-.bib target rejected
    bad = client.post(
        f"/api/repos/{repo_id}/citations/insert",
        json={"bibtex": first["bibtex"], "bib_file": "main.tex"},
    )
    assert bad.status_code == 400


def test_latexdiff_generate_and_serve_pdf(tmp_path: Path, monkeypatch) -> None:
    paper_dir = tmp_path / "paper"
    paper_dir.mkdir()
    _git(paper_dir, "init", "-b", "main")
    (paper_dir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nOld version.\n\\end{document}\n",
        encoding="utf-8",
    )
    _git(paper_dir, "add", "-A")
    _git(paper_dir, "commit", "-m", "v1")
    base_hash = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=str(paper_dir), capture_output=True, text=True, check=True
    ).stdout.strip()

    (paper_dir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\nNew improved version.\n\\end{document}\n",
        encoding="utf-8",
    )

    # Create a tiny fake latexdiff executable and mock compile_latex so test runs cleanly without TeX Live
    fake_ld = tmp_path / "fake_latexdiff"
    fake_ld.write_text("#!/bin/sh\necho '\\\\documentclass{article}\\\\begin{document}DIFF\\\\end{document}'\n", encoding="utf-8")
    fake_ld.chmod(0o755)
    monkeypatch.setattr(latexdiff_mod, "find_binary", lambda name: str(fake_ld) if name == "latexdiff" else None)

    def fake_compile_latex(**kwargs) -> CompileReport:
        out_pdf = Path(kwargs["repo_path"]) / "compiled_diff.pdf"
        out_pdf.write_bytes(b"%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n")
        return CompileReport(
            repo_id=kwargs["repo_id"],
            ok=True,
            engine="pdflatex",
            engine_used="pdflatex",
            pdf_path=str(out_pdf),
            pages=2,
        )

    monkeypatch.setattr(latexdiff_mod, "compile_latex", fake_compile_latex)

    app = create_app(data_dir=tmp_path / "data", server_mode=False)
    client = TestClient(app)
    repo_id = client.post(
        "/api/repos",
        json={"name": "DiffPaper", "path": str(paper_dir), "main_tex": "main.tex"},
    ).json()["id"]

    st = client.get(f"/api/repos/{repo_id}/git/latexdiff/status")
    assert st.status_code == 200
    assert st.json()["available"] is True

    # Flag injection in base_commit rejected
    bad_ref = client.post(f"/api/repos/{repo_id}/git/latexdiff", json={"base_commit": "--evil"})
    assert bad_ref.status_code == 400

    gen = client.post(f"/api/repos/{repo_id}/git/latexdiff", json={"base_commit": base_hash})
    assert gen.status_code == 200
    gdata = gen.json()
    assert gdata["ok"] is True
    assert gdata["pages"] == 2
    assert gdata["short_hash"] == base_hash[:8]

    pdf_resp = client.get(gdata["pdf_url"])
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"] == "application/pdf"
    assert pdf_resp.headers["x-content-type-options"] == "nosniff"
    assert pdf_resp.content.startswith(b"%PDF-1.4")
