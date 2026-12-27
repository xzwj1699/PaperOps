"""Tests for local HotCRP/banal-grade PDF format checker."""

from __future__ import annotations

from pathlib import Path
from fastapi.testclient import TestClient
import pymupdf

from paperops.api import create_app
from paperops.auditors.format_audit import check_pdf_format, list_venue_format_presets, resolve_venue_preset


def _create_synthetic_pdf(
    path: Path,
    *,
    width_pt: float = 612.0,
    height_pt: float = 792.0,
    pages: int = 2,
    font_size: float = 10.0,
    left_margin_pt: float = 60.0,
    author_meta: str = "",
    add_references_on_last: bool = True,
) -> Path:
    doc = pymupdf.open()
    if author_meta:
        doc.set_metadata({"author": author_meta})
    for idx in range(pages):
        page = doc.new_page(width=width_pt, height=height_pt)
        is_ref_page = add_references_on_last and pages > 1 and idx == pages - 1
        if is_ref_page:
            page.insert_text((left_margin_pt, 90), "References", fontsize=12)
            page.insert_text((left_margin_pt, 115), "[1] Example Reference, 2025.", fontsize=font_size)
        else:
            # Two-column synthetic text lines
            for row in range(10):
                y = 100 + row * 12.0
                page.insert_text(
                    (left_margin_pt, y),
                    "Sample left column academic text here.",
                    fontsize=font_size,
                )
                page.insert_text(
                    (width_pt / 2 + 12, y),
                    "Sample right column academic text here.",
                    fontsize=font_size,
                )
    doc.save(str(path))
    doc.close()
    return path


def test_venue_preset_resolution_and_list() -> None:
    presets = list_venue_format_presets()
    ids = {p["id"] for p in presets}
    assert {"usenix", "acm", "icml", "neurips", "vldb", "generic"}.issubset(ids)
    assert resolve_venue_preset("OSDI/SOSP").id == "usenix"
    assert resolve_venue_preset("ICML").id == "icml"
    assert resolve_venue_preset("SIGMOD").id == "acm"
    assert resolve_venue_preset("NeurIPS").id == "neurips"
    assert resolve_venue_preset("PVLDB").id == "vldb"
    assert resolve_venue_preset("OSDI", preset_override="icml").id == "icml"


def test_format_check_detects_a4_page_limit_margin_and_metadata(tmp_path: Path) -> None:
    # A4 paper with 10 body pages + References on P.11, tight margin, and author leak
    pdf_path = _create_synthetic_pdf(
        tmp_path / "main.pdf",
        width_pt=595.0,
        height_pt=842.0,
        pages=11,
        font_size=10.0,
        left_margin_pt=20.0,
        author_meta="Jane Doe",
    )
    res = check_pdf_format(tmp_path, pdf_path, venue_hint="ICML")
    assert res["available"] is True
    by_id = {c["id"]: c for c in res["checks"]}
    assert by_id["paper_size"]["status"] == "fail"
    assert by_id["page_limit"]["status"] == "fail"
    assert res["summary"]["body_pages"] == 10
    assert res["summary"]["references_page"] == 11
    assert by_id["margins"]["status"] == "warn"
    assert by_id["pdf_metadata"]["status"] == "warn"
    assert "Jane Doe" in by_id["pdf_metadata"]["actual"]


def test_format_check_api_endpoint(tmp_path: Path) -> None:
    repo_dir = tmp_path / "paper"
    repo_dir.mkdir()
    (repo_dir / "main.tex").write_text("\\documentclass{article}\\begin{document}Hello\\end{document}\n")
    _create_synthetic_pdf(repo_dir / "main.pdf", pages=2, font_size=10.0, left_margin_pt=60.0)

    app = create_app(data_dir=tmp_path / "data")
    client = TestClient(app)

    presets = client.get("/api/format-presets")
    assert presets.status_code == 200
    assert len(presets.json()) >= 6

    reg = client.post(
        "/api/repos",
        json={"name": "FmtTest", "path": str(repo_dir), "venue": "OSDI/SOSP", "main_tex": "main.tex"},
    )
    assert reg.status_code == 200
    repo_id = reg.json()["id"]

    res = client.get(f"/api/repos/{repo_id}/format-check")
    assert res.status_code == 200
    body = res.json()
    assert body["available"] is True
    assert body["preset"]["id"] == "usenix"
    by_id = {c["id"]: c for c in body["checks"]}
    assert by_id["paper_size"]["status"] == "pass"
    assert by_id["page_limit"]["status"] == "pass"
    assert by_id["margins"]["status"] == "pass"
    assert by_id["pdf_metadata"]["status"] == "pass"
