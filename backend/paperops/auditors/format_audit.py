"""Local HotCRP/banal-grade PDF format checker with figure-level font attribution."""

from __future__ import annotations

from collections import Counter
from dataclasses import asdict, dataclass
import math
from pathlib import Path
import re
from typing import Any


POINTS_PER_INCH = 72.0

_PAPER_DIMS_IN: dict[str, tuple[float, float]] = {
    "letter": (8.5, 11.0),
    "a4": (8.27, 11.69),
}


@dataclass(frozen=True)
class VenueFormatSpec:
    id: str
    name: str
    name_zh: str
    paper_size: str  # "letter" | "a4" | "any"
    body_page_limit: int | None
    columns: int | None  # 1 | 2 | None (any)
    min_font_size: float  # pt
    nominal_font_size: float  # pt
    min_leading: float  # pt
    min_margin_left: float  # in
    min_margin_right: float  # in
    min_margin_top: float  # in
    min_margin_bottom: float  # in
    max_mb: float = 25.0
    notes: str = ""
    notes_zh: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


VENUE_FORMAT_SPECS: dict[str, VenueFormatSpec] = {
    "usenix": VenueFormatSpec(
        id="usenix",
        name="USENIX (OSDI / SOSP / NSDI / FAST / ATC)",
        name_zh="USENIX（OSDI / SOSP / NSDI / FAST）",
        paper_size="letter",
        body_page_limit=12,
        columns=2,
        min_font_size=9.5,
        nominal_font_size=10.0,
        min_leading=11.0,
        min_margin_left=0.65,
        min_margin_right=0.65,
        min_margin_top=0.70,
        min_margin_bottom=0.70,
        max_mb=25.0,
        notes="US Letter, 2-col, 10pt body (min 9.5pt), 12 body pages excl. references.",
        notes_zh="US Letter、双栏、10pt 正文（下限 9.5pt）、正文 12 页（不含参考文献）。",
    ),
    "acm": VenueFormatSpec(
        id="acm",
        name="ACM (SIGMOD / SIGOPS / EuroSys / CCS)",
        name_zh="ACM（SIGMOD / EuroSys / CCS）",
        paper_size="letter",
        body_page_limit=12,
        columns=2,
        min_font_size=8.7,
        nominal_font_size=9.0,
        min_leading=10.0,
        min_margin_left=0.62,
        min_margin_right=0.62,
        min_margin_top=0.62,
        min_margin_bottom=0.68,
        max_mb=25.0,
        notes="US Letter, 2-col sigconf, 9–10pt body, 12 body pages excl. references.",
        notes_zh="US Letter、双栏 sigconf、9–10pt 正文、正文 12 页（不含参考文献）。",
    ),
    "icml": VenueFormatSpec(
        id="icml",
        name="ICML (2-col, 8 body pages)",
        name_zh="ICML（双栏，正文 8 页）",
        paper_size="letter",
        body_page_limit=8,
        columns=2,
        min_font_size=9.5,
        nominal_font_size=10.0,
        min_leading=10.5,
        min_margin_left=0.68,
        min_margin_right=0.68,
        min_margin_top=0.70,
        min_margin_bottom=0.70,
        max_mb=25.0,
        notes="US Letter, 2-col, 10pt body, 8 main pages excl. references & impact statement.",
        notes_zh="US Letter、双栏、10pt 正文、正文 8 页（不含参考文献与附录）。",
    ),
    "neurips": VenueFormatSpec(
        id="neurips",
        name="NeurIPS / ICLR (1-col, 9 body pages)",
        name_zh="NeurIPS / ICLR（单栏，正文 9 页）",
        paper_size="letter",
        body_page_limit=9,
        columns=1,
        min_font_size=9.5,
        nominal_font_size=10.0,
        min_leading=10.5,
        min_margin_left=0.90,
        min_margin_right=0.90,
        min_margin_top=0.70,
        min_margin_bottom=0.70,
        max_mb=50.0,
        notes="US Letter, 1-col, 10pt body, 9 main pages excl. references & checklist.",
        notes_zh="US Letter、单栏、10pt 正文、正文 9 页（不含参考文献与附录）。",
    ),
    "vldb": VenueFormatSpec(
        id="vldb",
        name="PVLDB / IEEE (2-col, 12 body pages)",
        name_zh="PVLDB / IEEE（双栏，正文 12 页）",
        paper_size="letter",
        body_page_limit=12,
        columns=2,
        min_font_size=8.7,
        nominal_font_size=9.0,
        min_leading=10.0,
        min_margin_left=0.58,
        min_margin_right=0.58,
        min_margin_top=0.62,
        min_margin_bottom=0.62,
        max_mb=25.0,
        notes="US Letter, 2-col, 9–10pt body, 12 body pages excl. references.",
        notes_zh="US Letter、双栏、9–10pt 正文、正文 12 页（不含参考文献）。",
    ),
    "generic": VenueFormatSpec(
        id="generic",
        name="Generic Academic (Letter / A4, Hygiene Only)",
        name_zh="通用学术检查（不限页数与栏数）",
        paper_size="any",
        body_page_limit=None,
        columns=None,
        min_font_size=8.5,
        nominal_font_size=10.0,
        min_leading=9.5,
        min_margin_left=0.50,
        min_margin_right=0.50,
        min_margin_top=0.50,
        min_margin_bottom=0.50,
        max_mb=50.0,
        notes="Checks font embedding, Type 3 fonts, uniform page sizes, margins, and metadata.",
        notes_zh="检查字体嵌入、Type 3 位图字体、纸张一致性、页边距与元数据。",
    ),
}


def list_venue_format_presets() -> list[dict[str, Any]]:
    return [spec.to_dict() for spec in VENUE_FORMAT_SPECS.values()]


def resolve_venue_preset(venue_hint: str | None, preset_override: str | None = None) -> VenueFormatSpec:
    if preset_override:
        key = preset_override.strip().lower()
        if key in VENUE_FORMAT_SPECS:
            return VENUE_FORMAT_SPECS[key]

    hint = (venue_hint or "").strip().lower()
    if any(k in hint for k in ("icml",)):
        return VENUE_FORMAT_SPECS["icml"]
    if any(k in hint for k in ("neurips", "nips", "iclr")):
        return VENUE_FORMAT_SPECS["neurips"]
    if any(k in hint for k in ("vldb", "pvldb", "ieee", "icde", "tpds", "sc")):
        return VENUE_FORMAT_SPECS["vldb"]
    if any(k in hint for k in ("sigmod", "eurosys", "ccs", "asplos", "sigcomm", "acm", "kdd", "www")):
        return VENUE_FORMAT_SPECS["acm"]
    if any(k in hint for k in ("osdi", "sosp", "nsdi", "fast", "usenix", "atc", "security")):
        return VENUE_FORMAT_SPECS["usenix"]
    return VENUE_FORMAT_SPECS["generic"]


_REF_HEADING_RE = re.compile(r"^\s*(?:\d+\.?\s+)?(references|bibliography)\s*$", re.IGNORECASE)
_IMPACT_HEADING_RE = re.compile(r"^\s*(impact\s+statement|broader\s+impact)\s*$", re.IGNORECASE)
_PURE_DIGITS_RE = re.compile(r"^\s*\d{1,4}\s*$")
_SUBSET_PREFIX_RE = re.compile(r"^[A-Z]{6}\+")
_STANDARD14_NAMES = frozenset(
    {
        "courier",
        "courier-bold",
        "courier-oblique",
        "courier-boldoblique",
        "helvetica",
        "helvetica-bold",
        "helvetica-oblique",
        "helvetica-boldoblique",
        "times-roman",
        "times-bold",
        "times-italic",
        "times-bolditalic",
        "symbol",
        "zapfdingbats",
    }
)


def _classify_paper_size(w_in: float, h_in: float) -> str:
    for name, (tw, th) in _PAPER_DIMS_IN.items():
        if abs(w_in - tw) <= 0.14 and abs(h_in - th) <= 0.14:
            return name
    return f"{w_in:.2f}x{h_in:.2f}in"


def _font_is_type3(font_tuple: tuple[Any, ...]) -> bool:
    # PyMuPDF get_fonts(full=True): (xref, ext, type, basefont, name, encoding, referencer)
    ext = str(font_tuple[1] or "").lower()
    ftype = str(font_tuple[2] or "").lower()
    return ext == "t3" or ftype == "type3"


def _font_is_embedded(doc: Any, font_tuple: tuple[Any, ...]) -> bool:
    xref = int(font_tuple[0])
    ext = str(font_tuple[1] or "").lower()
    ftype = str(font_tuple[2] or "").lower()
    basefont = str(font_tuple[3] or "")

    # Type3 fonts are inline glyph procedures (handled separately by type3_fonts check)
    if ext == "t3" or ftype == "type3":
        return True

    # Subset-prefixed font names like ABCDEF+NimbusRomNo9L-Regu are embedded subsets
    if _SUBSET_PREFIX_RE.match(basefont):
        return True

    # Inspect embedded stream directly via PyMuPDF
    try:
        extracted = doc.extract_font(xref)
        if extracted and len(extracted) >= 4:
            content = extracted[3]
            if isinstance(content, (bytes, bytearray)) and len(content) > 0:
                return True
    except Exception:
        pass

    # Fallback: check PDF object dictionary for /FontFile, /FontFile2, /FontFile3
    try:
        obj_str = doc.xref_object(xref, compressed=False)
        if any(k in obj_str for k in ("/FontFile", "/FontFile2", "/FontFile3")):
            return True
        # Type0 composite fonts reference /DescendantFonts -> check descendant xref
        if "/DescendantFonts" in obj_str:
            desc_refs = re.findall(r"(\d+)\s+0\s+R", obj_str.split("/DescendantFonts", 1)[1][:120])
            for d_xref in desc_refs:
                d_str = doc.xref_object(int(d_xref), compressed=False)
                if any(k in d_str for k in ("/FontFile", "/FontFile2", "/FontFile3")):
                    return True
                fd_refs = re.findall(r"/FontDescriptor\s+(\d+)\s+0\s+R", d_str)
                for fd_xref in fd_refs:
                    fd_str = doc.xref_object(int(fd_xref), compressed=False)
                    if any(k in fd_str for k in ("/FontFile", "/FontFile2", "/FontFile3")):
                        return True
        fd_refs = re.findall(r"/FontDescriptor\s+(\d+)\s+0\s+R", obj_str)
        for fd_xref in fd_refs:
            fd_str = doc.xref_object(int(fd_xref), compressed=False)
            if any(k in fd_str for k in ("/FontFile", "/FontFile2", "/FontFile3")):
                return True
    except Exception:
        pass

    return False


def _scan_figure_pdfs_for_font_issues(
    repo_root: Path,
    pymupdf_mod: Any,
) -> tuple[list[str], list[dict[str, Any]]]:
    """Scan local figure PDFs (e.g. figures/*.pdf) to pinpoint Type 3 or unembedded font culprits."""
    type3_figs: list[str] = []
    unembedded_figs: list[dict[str, Any]] = []

    skip_dirs = {".git", ".paperops", "output", "build", "node_modules", ".venv"}
    pdf_candidates: list[Path] = []
    for p in sorted(repo_root.rglob("*.pdf")):
        rel_parts = p.relative_to(repo_root).parts
        if any(part in skip_dirs or part.startswith(".") for part in rel_parts[:-1]):
            continue
        # Only inspect figures / assets (skip root main.pdf or top-level compiled output)
        if len(rel_parts) == 1:
            continue
        pdf_candidates.append(p)
        if len(pdf_candidates) >= 120:
            break

    for fig_path in pdf_candidates:
        rel = fig_path.relative_to(repo_root).as_posix()
        try:
            fdoc = pymupdf_mod.open(str(fig_path))
        except Exception:
            continue
        try:
            has_t3 = False
            unemb_names: list[str] = []
            for fpage in fdoc:
                for ft in fpage.get_fonts(full=True):
                    if _font_is_type3(ft):
                        has_t3 = True
                    elif not _font_is_embedded(fdoc, ft):
                        bname = str(ft[3] or ft[4] or "unknown")
                        if bname not in unemb_names:
                            unemb_names.append(bname)
            if has_t3:
                type3_figs.append(rel)
            if unemb_names:
                unembedded_figs.append({"file": rel, "fonts": unemb_names[:5]})
        finally:
            fdoc.close()

    return type3_figs, unembedded_figs


def _median(vals: list[float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    n = len(s)
    mid = n // 2
    if n % 2 == 1:
        return s[mid]
    return (s[mid - 1] + s[mid]) / 2.0


def check_pdf_format(
    repo_path: str | Path,
    pdf_path: str | Path,
    *,
    venue_hint: str | None = None,
    preset_id: str | None = None,
    body_page_limit_override: int | None = None,
) -> dict[str, Any]:
    """Run HotCRP/banal-grade local PDF format checks and return structured checklist results."""
    try:
        import pymupdf  # type: ignore[import-untyped]
    except ImportError:
        return {
            "available": False,
            "error": "PyMuPDF (pymupdf) is not installed in the PaperOps environment.",
            "checks": [],
        }

    repo_root = Path(repo_path).expanduser().resolve()
    pdf_file = Path(pdf_path).expanduser().resolve()
    if not pdf_file.exists():
        return {
            "available": False,
            "error": f"PDF not found: {pdf_file.name}",
            "checks": [],
        }

    spec = resolve_venue_preset(venue_hint, preset_id)
    effective_page_limit = (
        body_page_limit_override if body_page_limit_override is not None else spec.body_page_limit
    )

    try:
        doc = pymupdf.open(str(pdf_file))
    except Exception as exc:
        return {
            "available": False,
            "error": f"Failed to open PDF ({pdf_file.name}): {exc}",
            "presets": list_venue_format_presets(),
            "checks": [],
        }
    try:
        total_pages = len(doc)
        file_bytes = pdf_file.stat().st_size
        file_mb = file_bytes / (1024 * 1024)

        page_sizes: list[tuple[int, float, float, str]] = []
        type3_pages: list[int] = []
        type3_font_names: set[str] = set()
        unembedded_map: dict[str, list[int]] = {}

        ref_start_page: int | None = None
        font_size_weights: Counter[float] = Counter()
        leading_samples: list[float] = []
        left_col_lines = 0
        right_col_lines = 0
        center_span_lines = 0
        margin_violations: list[dict[str, Any]] = []

        for page_idx in range(total_pages):
            pno = page_idx + 1
            page = doc[page_idx]
            rect = page.rect
            w_pt = float(rect.width)
            h_pt = float(rect.height)
            w_in = w_pt / POINTS_PER_INCH
            h_in = h_pt / POINTS_PER_INCH
            page_sizes.append((pno, w_in, h_in, _classify_paper_size(w_in, h_in)))

            # --- Fonts (Type 3 & Embedding) ---
            for ft in page.get_fonts(full=True):
                bname = str(ft[3] or ft[4] or "unknown")
                if _font_is_type3(ft):
                    if pno not in type3_pages:
                        type3_pages.append(pno)
                    type3_font_names.add(bname)
                elif not _font_is_embedded(doc, ft):
                    unembedded_map.setdefault(bname, [])
                    if pno not in unembedded_map[bname]:
                        unembedded_map[bname].append(pno)

            # --- Text layout, References page, font size, leading, columns, margins ---
            text_dict = page.get_text("dict")
            blocks = text_dict.get("blocks", []) if isinstance(text_dict, dict) else []

            page_min_x = w_pt
            page_max_x = 0.0
            page_min_y = h_pt
            page_max_y = 0.0
            has_body_content = False

            for blk in blocks:
                btype = blk.get("type", 0)
                bbox = blk.get("bbox")
                if not bbox or len(bbox) != 4:
                    continue
                bx0, by0, bx1, by1 = (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))

                if btype == 1:
                    # Image block: count toward margins if substantial (skip tiny 2px artifacts)
                    if (bx1 - bx0) > 12 and (by1 - by0) > 12:
                        has_body_content = True
                        page_min_x = min(page_min_x, max(0.0, bx0))
                        page_max_x = max(page_max_x, min(w_pt, bx1))
                        page_min_y = min(page_min_y, max(0.0, by0))
                        page_max_y = max(page_max_y, min(h_pt, by1))
                    continue

                lines = blk.get("lines", [])
                prev_baseline_y: float | None = None
                prev_col_x0: float | None = None
                prev_size: float | None = None

                for ln in lines:
                    spans = ln.get("spans", [])
                    if not spans:
                        continue
                    line_text = "".join(str(s.get("text", "")) for s in spans).strip()
                    if not line_text:
                        continue
                    lbbox = ln.get("bbox")
                    if not lbbox or len(lbbox) != 4:
                        continue
                    lx0, ly0, lx1, ly1 = (
                        float(lbbox[0]),
                        float(lbbox[1]),
                        float(lbbox[2]),
                        float(lbbox[3]),
                    )

                    # Skip ICML/NeurIPS review line-number gutter (pure digits in outer left < 0.72in)
                    if _PURE_DIGITS_RE.match(line_text) and (
                        lx1 < 0.72 * POINTS_PER_INCH or ly0 > h_pt - 0.85 * POINTS_PER_INCH
                    ):
                        continue

                    # Skip running header in top 0.55in (e.g. "Anonymous Submission" / paper short title)
                    if ly1 < 0.58 * POINTS_PER_INCH and (ly1 - ly0) < 16:
                        continue

                    # Detect References (or ICML Impact Statement, excluded from 8-page main limit)
                    if ref_start_page is None and pno > 1:
                        if _REF_HEADING_RE.match(line_text) or (
                            spec.id == "icml" and _IMPACT_HEADING_RE.match(line_text)
                        ):
                            ref_start_page = pno

                    # Track margins (skip tiny decorative rules / isolated page footer numbers)
                    if not (_PURE_DIGITS_RE.match(line_text) and ly0 > h_pt - 0.9 * POINTS_PER_INCH):
                        has_body_content = True
                        page_min_x = min(page_min_x, max(0.0, lx0))
                        page_max_x = max(page_max_x, min(w_pt, lx1))
                        page_min_y = min(page_min_y, max(0.0, ly0))
                        page_max_y = max(page_max_y, min(h_pt, ly1))

                    # Only sample body typography on main paper pages (before References)
                    in_body = ref_start_page is None or pno < ref_start_page
                    if in_body:
                        dominant_sz = 0.0
                        dominant_chars = 0
                        for sp in spans:
                            stext = str(sp.get("text", "")).strip()
                            if not stext:
                                continue
                            sz = round(float(sp.get("size", 0.0)), 1)
                            clen = len(stext)
                            if 7.5 <= sz <= 13.5:
                                font_size_weights[sz] += clen
                            if clen > dominant_chars:
                                dominant_chars = clen
                                dominant_sz = sz

                        # Column classification (ignore very short lines & page 1 title/abstract top 35%)
                        line_w = lx1 - lx0
                        mid_x = w_pt / 2.0
                        if (
                            line_w >= 1.2 * POINTS_PER_INCH
                            and 7.5 <= dominant_sz <= 11.5
                            and not (pno == 1 and ly0 < 0.32 * h_pt)
                        ):
                            if lx1 <= mid_x + 12:
                                left_col_lines += 1
                            elif lx0 >= mid_x - 12:
                                right_col_lines += 1
                            elif lx0 < mid_x - 36 and lx1 > mid_x + 36:
                                center_span_lines += 1

                        # Leading calculation between adjacent lines of similar body size
                        if 8.0 <= dominant_sz <= 12.0 and len(line_text) >= 25:
                            if (
                                prev_baseline_y is not None
                                and prev_col_x0 is not None
                                and prev_size is not None
                                and abs(dominant_sz - prev_size) <= 0.4
                                and abs(lx0 - prev_col_x0) <= 24.0
                            ):
                                dy = ly0 - prev_baseline_y
                                if dominant_sz * 0.95 <= dy <= dominant_sz * 1.65:
                                    leading_samples.append(round(dy, 2))
                            prev_baseline_y = ly0
                            prev_col_x0 = lx0
                            prev_size = dominant_sz

            # Evaluate page margin violations (with 0.05in grace for font ascender/descender boxes)
            if has_body_content:
                m_left = page_min_x / POINTS_PER_INCH
                m_right = (w_pt - page_max_x) / POINTS_PER_INCH
                m_top = page_min_y / POINTS_PER_INCH
                m_bottom = (h_pt - page_max_y) / POINTS_PER_INCH
                grace = 0.05
                sides: list[str] = []
                if m_left < spec.min_margin_left - grace:
                    sides.append(f"L={m_left:.2f}in<{spec.min_margin_left:.2f}in")
                if m_right < spec.min_margin_right - grace:
                    sides.append(f"R={m_right:.2f}in<{spec.min_margin_right:.2f}in")
                if m_top < spec.min_margin_top - grace:
                    sides.append(f"T={m_top:.2f}in<{spec.min_margin_top:.2f}in")
                if m_bottom < spec.min_margin_bottom - grace:
                    sides.append(f"B={m_bottom:.2f}in<{spec.min_margin_bottom:.2f}in")
                if sides:
                    margin_violations.append({"page": pno, "sides": sides})

        # Metadata inspection
        meta = doc.metadata or {}
    finally:
        doc.close()

    # Scan figure PDFs ONLY if font issues were detected (zero overhead when clean!)
    culprit_type3_figs: list[str] = []
    culprit_unembedded_figs: list[dict[str, Any]] = []
    if type3_pages or unembedded_map:
        culprit_type3_figs, culprit_unembedded_figs = _scan_figure_pdfs_for_font_issues(
            repo_root, pymupdf
        )

    # Derived summary metrics
    body_pages = (ref_start_page - 1) if (ref_start_page and ref_start_page > 1) else total_pages
    body_font_size = font_size_weights.most_common(1)[0][0] if font_size_weights else None
    median_leading = round(_median(leading_samples), 1) if leading_samples else None

    total_col_samples = left_col_lines + right_col_lines + center_span_lines
    detected_columns: int | None = None
    if total_col_samples >= 10:
        two_col_ratio = (left_col_lines + right_col_lines) / total_col_samples
        if two_col_ratio >= 0.55 and left_col_lines >= 4 and right_col_lines >= 4:
            detected_columns = 2
        else:
            detected_columns = 1

    # --- Build structured HotCRP-style checklist items ---
    checks: list[dict[str, Any]] = []

    # 1. Paper size
    unique_sizes = sorted({s[3] for s in page_sizes})
    bad_size_pages = [
        pno
        for pno, _w, _h, cls in page_sizes
        if spec.paper_size != "any" and cls != spec.paper_size
    ]
    if len(unique_sizes) > 1:
        checks.append(
            {
                "id": "paper_size",
                "status": "fail",
                "label": "Paper Size",
                "label_zh": "纸张尺寸",
                "actual": ", ".join(unique_sizes),
                "expected": spec.paper_size.upper() if spec.paper_size != "any" else "Uniform",
                "detail": f"Mixed page sizes detected across PDF ({', '.join(unique_sizes)}).",
                "detail_zh": f"检测到混用不同纸张尺寸（{', '.join(unique_sizes)}），请统一页面尺寸。",
                "pages": bad_size_pages or [page_sizes[0][0]],
            }
        )
    elif bad_size_pages:
        actual_sz = unique_sizes[0] if unique_sizes else "unknown"
        checks.append(
            {
                "id": "paper_size",
                "status": "fail",
                "label": "Paper Size",
                "label_zh": "纸张尺寸",
                "actual": actual_sz.upper(),
                "expected": spec.paper_size.upper(),
                "detail": f"PDF is {actual_sz.upper()} instead of required {spec.paper_size.upper()} (8.5 × 11 in).",
                "detail_zh": f"当前纸张为 {actual_sz.upper()}，该会议要求 {spec.paper_size.upper()}（8.5 × 11 英寸）。",
                "pages": bad_size_pages[:8],
            }
        )
    else:
        actual_sz = unique_sizes[0].upper() if unique_sizes else "—"
        checks.append(
            {
                "id": "paper_size",
                "status": "pass",
                "label": "Paper Size",
                "label_zh": "纸张尺寸",
                "actual": f"{actual_sz} ({page_sizes[0][1]:.2f}×{page_sizes[0][2]:.2f} in)" if page_sizes else "—",
                "expected": spec.paper_size.upper() if spec.paper_size != "any" else "Uniform",
                "detail": "All pages match expected paper dimensions.",
                "detail_zh": "全部页面纸张尺寸一致且符合要求。",
                "pages": [],
            }
        )

    # 2. Page limit
    if effective_page_limit is not None:
        if body_pages > effective_page_limit:
            checks.append(
                {
                    "id": "page_limit",
                    "status": "fail",
                    "label": "Page Limit",
                    "label_zh": "正文页数限制",
                    "actual": f"{body_pages} body / {total_pages} total",
                    "actual_zh": f"正文 {body_pages} 页 / 共 {total_pages} 页",
                    "expected": f"≤ {effective_page_limit} body pages",
                    "expected_zh": f"≤ {effective_page_limit} 页正文",
                    "detail": (
                        f"Main body spans {body_pages} pages (exceeds {effective_page_limit}-page limit; "
                        f"References detected on P.{ref_start_page})."
                        if ref_start_page
                        else f"Total PDF is {total_pages} pages (no References heading detected; limit is {effective_page_limit})."
                    ),
                    "detail_zh": (
                        f"正文共 {body_pages} 页（超出 {effective_page_limit} 页上限；参考文献始于第 {ref_start_page} 页，总计 {total_pages} 页）。"
                        if ref_start_page
                        else f"共 {total_pages} 页（未检测到 References 标题，上限为 {effective_page_limit} 页）。"
                    ),
                    "pages": [effective_page_limit + 1],
                }
            )
        else:
            checks.append(
                {
                    "id": "page_limit",
                    "status": "pass",
                    "label": "Page Limit",
                    "label_zh": "正文页数限制",
                    "actual": f"{body_pages} body / {total_pages} total" if ref_start_page else f"{total_pages} pages",
                    "actual_zh": f"正文 {body_pages} 页 / 共 {total_pages} 页" if ref_start_page else f"共 {total_pages} 页",
                    "expected": f"≤ {effective_page_limit} body pages",
                    "expected_zh": f"≤ {effective_page_limit} 页正文",
                    "detail": (
                        f"Main body is {body_pages}/{effective_page_limit} pages (References start on P.{ref_start_page}; {total_pages} pages total)."
                        if ref_start_page
                        else f"{total_pages}/{effective_page_limit} pages."
                    ),
                    "detail_zh": (
                        f"正文 {body_pages} / {effective_page_limit} 页（参考文献始于第 {ref_start_page} 页，全文共 {total_pages} 页）。"
                        if ref_start_page
                        else f"全文共 {total_pages} / {effective_page_limit} 页。"
                    ),
                    "pages": [],
                }
            )
    else:
        checks.append(
            {
                "id": "page_limit",
                "status": "pass",
                "label": "Page Count",
                "label_zh": "页数统计",
                "actual": f"{body_pages} body / {total_pages} total" if ref_start_page else f"{total_pages} pages",
                "actual_zh": f"正文 {body_pages} 页 / 共 {total_pages} 页" if ref_start_page else f"共 {total_pages} 页",
                "expected": "No limit",
                "expected_zh": "不限",
                "detail": f"{total_pages} total pages.",
                "detail_zh": f"全文共 {total_pages} 页" + (f"（正文 {body_pages} 页）" if ref_start_page else "。"),
                "pages": [],
            }
        )

    # 3. Type 3 bitmap fonts
    if type3_pages:
        culprit_hint_en = (
            f" Offending figure PDF(s): {', '.join(culprit_type3_figs[:5])}."
            if culprit_type3_figs
            else ""
        )
        culprit_hint_zh = (
            f" 定位到问题图文件：{', '.join(culprit_type3_figs[:5])}。"
            if culprit_type3_figs
            else ""
        )
        checks.append(
            {
                "id": "type3_fonts",
                "status": "fail",
                "label": "Type 3 Bitmap Fonts",
                "label_zh": "Type 3 位图字体",
                "actual": f"{len(type3_pages)} page(s)",
                "expected": "0 Type 3 fonts",
                "detail": (
                    f"Type 3 bitmap font detected on page(s) {', '.join(map(str, type3_pages[:8]))}.{culprit_hint_en} "
                    "For Matplotlib figures, set `plt.rcParams['pdf.fonttype'] = 42` and re-export."
                ),
                "detail_zh": (
                    f"第 {', '.join(map(str, type3_pages[:8]))} 页检测到 Type 3 位图字体（HotCRP/IEEE 常见拒收项）。{culprit_hint_zh}"
                    " 若来自 Matplotlib，请在画图脚本加入 `plt.rcParams['pdf.fonttype'] = 42` 重新导出。"
                ),
                "pages": type3_pages[:10],
                "culprit_files": culprit_type3_figs[:10],
            }
        )
    else:
        checks.append(
            {
                "id": "type3_fonts",
                "status": "pass",
                "label": "Type 3 Bitmap Fonts",
                "label_zh": "Type 3 位图字体",
                "actual": "0",
                "expected": "0",
                "detail": "No Type 3 bitmap fonts found.",
                "detail_zh": "未检测到 Type 3 位图字体。",
                "pages": [],
            }
        )

    # 4. Font embedding
    if unembedded_map:
        all_unemb_pages = sorted({p for ps in unembedded_map.values() for p in ps})
        sample_fonts = list(unembedded_map.keys())[:5]
        fig_files = [item["file"] for item in culprit_unembedded_figs[:6]]
        culprit_en = f" Culprit figure PDF(s): {', '.join(fig_files)}." if fig_files else ""
        culprit_zh = f" 定位到未嵌字体图文件：{', '.join(fig_files)}。" if fig_files else ""
        checks.append(
            {
                "id": "font_embedding",
                "status": "fail",
                "label": "Font Embedding",
                "label_zh": "字体完整嵌入",
                "actual": f"{len(unembedded_map)} unembedded",
                "expected": "All embedded",
                "detail": (
                    f"Unembedded font(s): {', '.join(sample_fonts)} on page(s) {', '.join(map(str, all_unemb_pages[:8]))}.{culprit_en}"
                ),
                "detail_zh": (
                    f"检测到 {len(unembedded_map)} 个未嵌入字体（{', '.join(sample_fonts)}），位于第 {', '.join(map(str, all_unemb_pages[:8]))} 页。{culprit_zh}"
                ),
                "pages": all_unemb_pages[:10],
                "culprit_files": fig_files,
            }
        )
    else:
        checks.append(
            {
                "id": "font_embedding",
                "status": "pass",
                "label": "Font Embedding",
                "label_zh": "字体完整嵌入",
                "actual": "All embedded",
                "expected": "All embedded",
                "detail": "All fonts are embedded in the PDF.",
                "detail_zh": "全部字体均已正确嵌入 PDF。",
                "pages": [],
            }
        )

    # 5. Body font size
    if body_font_size is None:
        checks.append(
            {
                "id": "body_font_size",
                "status": "warn",
                "label": "Body Font Size",
                "label_zh": "正文主字号",
                "actual": "Unknown",
                "expected": f"≥ {spec.min_font_size:.1f}pt",
                "detail": "Could not measure body text font size.",
                "detail_zh": "未能识别正文主字号。",
                "pages": [],
            }
        )
    elif body_font_size < spec.min_font_size:
        checks.append(
            {
                "id": "body_font_size",
                "status": "fail",
                "label": "Body Font Size",
                "label_zh": "正文主字号",
                "actual": f"{body_font_size:.1f}pt",
                "expected": f"≥ {spec.min_font_size:.1f}pt",
                "detail": f"Dominant body font size is {body_font_size:.1f}pt (below {spec.min_font_size:.1f}pt threshold).",
                "detail_zh": f"正文主字号偏小（实测 {body_font_size:.1f}pt，低于 {spec.min_font_size:.1f}pt 下限）。",
                "pages": [1],
            }
        )
    else:
        checks.append(
            {
                "id": "body_font_size",
                "status": "pass",
                "label": "Body Font Size",
                "label_zh": "正文主字号",
                "actual": f"{body_font_size:.1f}pt",
                "expected": f"≥ {spec.min_font_size:.1f}pt",
                "detail": f"Dominant body text size is {body_font_size:.1f}pt.",
                "detail_zh": f"正文主字号为 {body_font_size:.1f}pt，符合规范。",
                "pages": [],
            }
        )

    # 6. Leading
    if median_leading is not None:
        leading_ok = median_leading >= spec.min_leading
        checks.append(
            {
                "id": "leading",
                "status": "pass" if leading_ok else "warn",
                "label": "Line Leading",
                "label_zh": "正文行距",
                "actual": f"{median_leading:.1f}pt",
                "expected": f"≥ {spec.min_leading:.1f}pt",
                "detail": (
                    f"Median body line spacing is {median_leading:.1f}pt."
                    if leading_ok
                    else f"Median line spacing is tight ({median_leading:.1f}pt < {spec.min_leading:.1f}pt); HotCRP banal may warn on compressed leading."
                ),
                "detail_zh": (
                    f"正文行距中位数 {median_leading:.1f}pt，符合规范。"
                    if leading_ok
                    else f"正文行距偏紧（{median_leading:.1f}pt < {spec.min_leading:.1f}pt），HotCRP 可能会报压缩行距警告。"
                ),
                "pages": [] if leading_ok else [1],
            }
        )

    # 7. Columns
    if spec.columns is not None and detected_columns is not None:
        col_ok = detected_columns == spec.columns
        checks.append(
            {
                "id": "columns",
                "status": "pass" if col_ok else "fail",
                "label": "Column Layout",
                "label_zh": "分栏排版",
                "actual": f"{detected_columns}-col",
                "expected": f"{spec.columns}-col",
                "detail": (
                    f"Detected {detected_columns}-column body layout."
                    if col_ok
                    else f"Detected {detected_columns}-column layout, expected {spec.columns}-column."
                ),
                "detail_zh": (
                    f"检测到 {detected_columns} 栏排版，符合要求。"
                    if col_ok
                    else f"检测到 {detected_columns} 栏排版，但该会议要求 {spec.columns} 栏。"
                ),
                "pages": [] if col_ok else [1],
            }
        )

    # 8. Margin violations
    if margin_violations:
        v_pages = [v["page"] for v in margin_violations]
        sample_desc = "; ".join(
            f"P.{v['page']} ({', '.join(v['sides'])})" for v in margin_violations[:4]
        )
        checks.append(
            {
                "id": "margins",
                "status": "warn",
                "label": "Margins & Overflow",
                "label_zh": "页边距与版心越界",
                "actual": f"{len(margin_violations)} page(s)",
                "expected": f"≥ {spec.min_margin_left:.2f}in L/R",
                "detail": f"Content protrudes into margins on {len(margin_violations)} page(s): {sample_desc}.",
                "detail_zh": f"共 {len(margin_violations)} 页存在图表/宽表或文字越过页边距：{sample_desc}。",
                "pages": v_pages[:10],
            }
        )
    else:
        checks.append(
            {
                "id": "margins",
                "status": "pass",
                "label": "Margins & Overflow",
                "label_zh": "页边距与版心越界",
                "actual": "Clean",
                "expected": f"≥ {spec.min_margin_left:.2f}in L/R",
                "detail": "All pages stay cleanly inside configured margins.",
                "detail_zh": "全部页面内容均在安全页边距以内。",
                "pages": [],
            }
        )

    # 9. PDF Metadata & File Size
    author_meta = str(meta.get("author") or "").strip()
    suspicious_meta: list[str] = []
    if author_meta and author_meta.lower() not in {"anonymous", "anonymous author", "anonymous authors", "anonymous submission"}:
        suspicious_meta.append(f"Author={author_meta}")
    if file_mb > spec.max_mb:
        checks.append(
            {
                "id": "file_size",
                "status": "fail",
                "label": "PDF File Size",
                "label_zh": "PDF 文件体积",
                "actual": f"{file_mb:.2f} MB",
                "expected": f"≤ {spec.max_mb:.0f} MB",
                "detail": f"PDF size ({file_mb:.2f} MB) exceeds {spec.max_mb:.0f} MB submission limit.",
                "detail_zh": f"PDF 体积 {file_mb:.2f} MB 超出 {spec.max_mb:.0f} MB 提交上限。",
                "pages": [],
            }
        )
    else:
        checks.append(
            {
                "id": "file_size",
                "status": "pass",
                "label": "PDF File Size",
                "label_zh": "PDF 文件体积",
                "actual": f"{file_mb:.2f} MB",
                "expected": f"≤ {spec.max_mb:.0f} MB",
                "detail": f"PDF size is {file_mb:.2f} MB.",
                "detail_zh": f"文件体积 {file_mb:.2f} MB，在限制范围内。",
                "pages": [],
            }
        )

    checks.append(
        {
            "id": "pdf_metadata",
            "status": "warn" if suspicious_meta else "pass",
            "label": "PDF Metadata",
            "label_zh": "PDF 元数据隐私",
            "actual": ", ".join(suspicious_meta) if suspicious_meta else "Clean",
            "expected": "No author leak",
            "detail": (
                f"PDF metadata contains identifying field(s): {', '.join(suspicious_meta)}. Clear via `\\hypersetup{{pdfauthor={{}}}}`."
                if suspicious_meta
                else "No identifying author metadata found in PDF header."
            ),
            "detail_zh": (
                f"PDF 元数据包含作者信息（{', '.join(suspicious_meta)}），双盲投稿建议用 `\\hypersetup{{pdfauthor={{}}}}` 清空。"
                if suspicious_meta
                else "PDF 文件头未包含泄露作者身份的元数据。"
            ),
            "pages": [],
        }
    )

    fail_count = sum(1 for c in checks if c["status"] == "fail")
    warn_count = sum(1 for c in checks if c["status"] == "warn")
    pass_count = sum(1 for c in checks if c["status"] == "pass")

    try:
        display_pdf_file = pdf_file.relative_to(repo_root).as_posix()
    except ValueError:
        display_pdf_file = pdf_file.name

    return {
        "available": True,
        "pdf_file": display_pdf_file,
        "preset": spec.to_dict(),
        "presets": list_venue_format_presets(),
        "summary": {
            "total_pages": total_pages,
            "body_pages": body_pages,
            "references_page": ref_start_page,
            "file_mb": round(file_mb, 2),
            "body_font_size": body_font_size,
            "median_leading": median_leading,
            "detected_columns": detected_columns,
            "pass_count": pass_count,
            "warn_count": warn_count,
            "fail_count": fail_count,
            "passed": fail_count == 0 and warn_count == 0,
        },
        "checks": checks,
    }
