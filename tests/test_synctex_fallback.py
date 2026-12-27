"""Tests for pure-text PDF -> .tex fallback and Makefile auto-SyncTeX generation."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from paperops.api import create_app
from paperops.tex.synctex import match_pdf_text_to_tex
from paperops.tex.toolchain import compile_latex


def test_match_pdf_text_to_tex_handles_macros_ligatures_and_multiline(tmp_path: Path) -> None:
    repo = tmp_path / "paper"
    (repo / "sections").mkdir(parents=True)
    (repo / "main.tex").write_text(
        "\\documentclass{article}\n"
        "\\begin{document}\n"
        "\\input{sections/eval}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    (repo / "sections" / "eval.tex").write_text(
        "\\section{Evaluation}\n"
        "Some unrelated intro sentence about storage.\n"
        "\n"
        "\\paragraph{Metrics.} We evaluate \\texttt{Recall@10} and tail latency ($P_{99}$) across\n"
        "\\textbf{five} benchmark datasets following prior work~\\cite{smith2024fast}.\n"
        "Our filtering stage achieves $2.4\\times$ higher throughput under strict SLA budgets.\n"
        "% \\paragraph{Metrics.} commented out decoy line\n",
        encoding="utf-8",
    )

    # Boxed PDF text with ligatures ('ﬁ'), line-break hyphenation, and dropped citation markers
    boxed_pdf_text = (
        "Metrics. We evaluate Recall@10 and tail latency across\n"
        "ﬁve benchmark datasets following prior work [12].\n"
        "Our ﬁltering stage achieves higher throughput under strict SLA budgets."
    )
    hit = match_pdf_text_to_tex(repo, boxed_pdf_text, main_tex="main.tex")
    assert hit is not None
    assert hit["found"] is True
    assert hit["file"] == "sections/eval.tex"
    assert hit["line_start"] == 4
    assert hit["line_end"] == 6
    assert hit["matched_by"] == "text_fallback"
    assert hit["section_title"] == "Evaluation"
    assert "Metrics." in hit["snippet"]

    # Too short (<3 tokens) or completely unrelated text returns None
    assert match_pdf_text_to_tex(repo, "tiny two", main_tex="main.tex") is None
    assert (
        match_pdf_text_to_tex(
            repo,
            "quantum entanglement superconducting qubit coherence time",
            main_tex="main.tex",
        )
        is None
    )


def test_inverse_box_and_inverse_text_fallback_and_no_synctex_reason(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    repo_dir = tmp_path / "paper_no_synctex"
    repo_dir.mkdir(parents=True)

    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n"
        "\\begin{document}\n"
        "\\section{Design}\n"
        "We decouple coarse routing from fine-grained distance refinement using an\n"
        "adaptive prefetch pipeline that eliminates redundant disk round trips.\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    # Valid minimal PDF WITHOUT any .synctex.gz file
    (repo_dir / "main.pdf").write_bytes(
        b"%PDF-1.4\n"
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
        b"2 0 obj << /Type /Pages /Count 1 /Kids [] >> endobj\n"
        b"%%EOF\n"
    )

    app = create_app(data_dir=data_dir)
    client = TestClient(app)
    repo_id = client.post(
        "/api/repos", json={"name": "NoSyncTeXPaper", "path": str(repo_dir)}
    ).json()["id"]

    # 1. Empty selected_text without .synctex.gz -> found=False, synctex_available=False, reason="no_synctex"
    r_empty = client.get(
        f"/api/repos/{repo_id}/synctex/inverse-box",
        params={"page": 1, "x1": 50, "y1": 100, "x2": 250, "y2": 140},
    )
    assert r_empty.status_code == 200, r_empty.text
    d_empty = r_empty.json()
    assert d_empty["found"] is False
    assert d_empty["synctex_available"] is False
    assert d_empty["matched_by"] is None
    assert d_empty["reason"] == "no_synctex"

    # 2. With selected_text -> found=True, matched_by="text_fallback", exact line range!
    r_fb = client.get(
        f"/api/repos/{repo_id}/synctex/inverse-box",
        params={
            "page": 1,
            "x1": 50,
            "y1": 100,
            "x2": 250,
            "y2": 140,
            "selected_text": "decouple coarse routing from ﬁne-grained distance refinement using an adaptive prefetch pipeline",
        },
    )
    assert r_fb.status_code == 200, r_fb.text
    d_fb = r_fb.json()
    assert d_fb["found"] is True
    assert d_fb["file"] == "main.tex"
    assert d_fb["line_start"] == 4
    assert d_fb["line_end"] == 5
    assert d_fb["synctex_available"] is False
    assert d_fb["matched_by"] == "text_fallback"
    assert d_fb["reason"] is None

    # 3. Point inverse endpoint without .synctex.gz reports reason="no_synctex" when no text given,
    #    and supports selected_text fallback when provided
    r_pt_empty = client.get(
        f"/api/repos/{repo_id}/synctex/inverse",
        params={"page": 1, "x": 100, "y": 120},
    )
    assert r_pt_empty.status_code == 200
    assert r_pt_empty.json()["found"] is False
    assert r_pt_empty.json()["reason"] == "no_synctex"

    r_pt_fb = client.get(
        f"/api/repos/{repo_id}/synctex/inverse",
        params={
            "page": 1,
            "x": 100,
            "y": 120,
            "selected_text": "eliminates redundant disk round trips",
        },
    )
    assert r_pt_fb.status_code == 200
    assert r_pt_fb.json()["found"] is True
    assert r_pt_fb.json()["line"] == 5
    assert r_pt_fb.json()["matched_by"] == "text_fallback"


def test_makefile_compile_auto_generates_missing_synctex(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo_dir = tmp_path / "mk_paper"
    repo_dir.mkdir(parents=True)
    bin_dir = tmp_path / "fake_bin"
    bin_dir.mkdir(parents=True)

    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}Hello\\end{document}\n",
        encoding="utf-8",
    )
    # Makefile looks like a LaTeX build using tectonic (without --synctex)
    (repo_dir / "Makefile").write_text(
        "all:\n\ttectonic main.tex\n",
        encoding="utf-8",
    )

    # Fake 'make' that writes main.pdf WITHOUT generating main.synctex.gz
    fake_make = bin_dir / "make"
    fake_make.write_text(
        "#!/bin/sh\n"
        "printf '%%PDF-1.4\\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\\n"
        "2 0 obj << /Type /Pages /Count 1 /Kids [] >> endobj\\n%%%%EOF\\n' > main.pdf\n"
        "exit 0\n",
        encoding="utf-8",
    )
    fake_make.chmod(0o755)

    # Fake 'tectonic' that records invocation and writes main.synctex.gz when --synctex is passed
    marker_file = tmp_path / "tectonic_args.txt"
    fake_tectonic = bin_dir / "tectonic"
    fake_tectonic.write_text(
        "#!/bin/sh\n"
        f"echo \"$@\" > \"{marker_file}\"\n"
        "case \"$*\" in\n"
        "  *--synctex*) /usr/bin/gzip -c <<'EOF' > main.synctex.gz\n"
        "SyncTeX Version:1\n"
        "Input:1:main.tex\n"
        "EOF\n"
        "  ;;\n"
        "esac\n"
        "exit 0\n",
        encoding="utf-8",
    )
    fake_tectonic.chmod(0o755)

    monkeypatch.setenv("PATH", str(bin_dir))
    report = compile_latex(
        repo_path=repo_dir,
        main_tex="main.tex",
        engine="makefile",
        repo_id="repo_mk_test",
        data_dir=tmp_path / "data",
        extra_search_dirs=[],
    )
    assert report.ok is True
    assert report.engine_used == "makefile"
    assert (repo_dir / "main.synctex.gz").is_file()
    assert marker_file.is_file()
    assert "--synctex" in marker_file.read_text(encoding="utf-8")
    assert "Auto-generated SyncTeX index" in report.log_tail
