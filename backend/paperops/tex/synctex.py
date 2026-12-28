"""Bidirectional SyncTeX coordinate engine and PDF page estimator (zero TeX Live deps)."""

from __future__ import annotations

from collections import Counter
import gzip
from pathlib import Path
import re
import subprocess
import threading
from typing import Any
import zlib

from ..models import PaperRepo
from .diagnostics import parse_pages_from_log
from .symbols import (
    extract_section_title_for_line,
    normalize_heading,
    strip_tex_comment,
)
from .toolchain import count_pdf_pages, find_binary, find_existing_artifacts


_HEADING_START_RE = re.compile(
    r"^\s*\\(?:chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{"
)
_LABEL_RE = re.compile(r"\\label\{([^}]+)\}")
_AUX_NEWLABEL_RE = re.compile(r"\\newlabel\{([^}]+)\}\{\{[^}]*\}\{(\d+)\}")
_TOC_CONTENTSLINE_RE = re.compile(
    r"\\contentsline\s*\{(?:chapter|section|subsection|subsubsection)\}\{(?:\\numberline\s*\{[^}]*\})?(.*?)\}\{(\d+)\}"
)
_INPUT_CMD_RE = re.compile(r"\\(?:input|include)\{([^}]+)\}")
_SYNCTEX_PAGE_RE = re.compile(r"^Page:(\d+)", re.MULTILINE)
_SYNCTEX_REC_RE = re.compile(r"^[hvxkg(\[](\d+),(\d+)(?:,|:)")
_SYNCTEX_BOX_RE = re.compile(
    r"^([(\[hv])(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+):(-?\d+),(-?\d+),(-?\d+)"
)
_SYNCTEX_NODE_RE = re.compile(
    r"^([xkg$])(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+))?"
)

# Cache parsed SyncTeX geometry keyed by (resolved_path, mtime_ns, size)
_SYNCTEX_CACHE: dict[tuple[str, int, int], dict[str, Any]] = {}
_SYNCTEX_CACHE_LOCK = threading.Lock()


def _strip_dot_slash(path_str: str) -> str:
    return re.sub(r"^(?:\./)+", "", path_str)


def _lookup_page_via_synctex(
    repo_dir: Path, rel_file: str, line_start: int, pdf_path: Path | None
) -> int | None:
    """Resolve exact PDF page via synctex CLI or pure-Python .synctex(.gz) parsing."""
    if pdf_path is None or not pdf_path.is_file():
        return None

    synctex_gz = pdf_path.with_suffix(".synctex.gz")
    synctex_plain = pdf_path.with_suffix(".synctex")
    synctex_file = (
        synctex_gz
        if synctex_gz.is_file()
        else (synctex_plain if synctex_plain.is_file() else None)
    )
    if synctex_file is None:
        return None

    synctex_bin = find_binary("synctex")
    if synctex_bin:
        abs_tex = (repo_dir / rel_file).resolve()
        try:
            proc = subprocess.run(
                [
                    synctex_bin,
                    "view",
                    "-i",
                    f"{max(1, line_start)}:1:{abs_tex}",
                    "-o",
                    str(pdf_path),
                ],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if proc.returncode == 0:
                m = _SYNCTEX_PAGE_RE.search(proc.stdout)
                if m:
                    return int(m.group(1))
        except Exception:
            pass

    target_norm = _strip_dot_slash(Path(rel_file).as_posix())
    target_name = Path(rel_file).name
    matching_tags: set[int] = set()
    basename_tags: set[int] = set()

    current_page: int | None = None
    best_dist: int | None = None
    best_page: int | None = None
    fallback_dist: int | None = None
    fallback_page: int | None = None

    try:
        opener = gzip.open if synctex_file.suffix == ".gz" else open
        with opener(synctex_file, "rt", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("Input:"):
                    parts = line.split(":", 2)
                    if len(parts) == 3 and parts[1].isdigit():
                        tag = int(parts[1])
                        raw_path = parts[2].strip().replace("\\", "/")
                        norm_path = re.sub(r"/\./", "/", raw_path)
                        if (
                            norm_path.endswith("/" + target_norm)
                            or norm_path == target_norm
                            or norm_path == f"./{target_norm}"
                        ):
                            matching_tags.add(tag)
                        elif Path(norm_path).name == target_name:
                            basename_tags.add(tag)
                    continue

                if line.startswith("{"):
                    rest = line[1:].strip()
                    if rest.isdigit():
                        current_page = int(rest)
                    continue
                if line.startswith("}"):
                    current_page = None
                    continue

                if current_page is None or (not matching_tags and not basename_tags):
                    continue

                rec = _SYNCTEX_REC_RE.match(line)
                if not rec:
                    continue
                tag = int(rec.group(1))
                rec_line = int(rec.group(2))
                dist = abs(rec_line - line_start)

                if tag in matching_tags:
                    if best_dist is None or dist < best_dist:
                        best_dist = dist
                        best_page = current_page
                        if dist == 0:
                            return best_page
                elif tag in basename_tags:
                    if fallback_dist is None or dist < fallback_dist:
                        fallback_dist = dist
                        fallback_page = current_page
    except OSError:
        return None

    return best_page if best_page is not None else fallback_page


def _lookup_page_via_aux_toc(
    repo_dir: Path,
    file_lines: list[str],
    line_start: int,
    section_title: str | None,
    pdf_path: Path | None,
) -> int | None:
    """Resolve PDF page from .aux / .toc files via \\newlabel or \\contentsline entries."""
    search_dirs: list[Path] = []
    if pdf_path is not None:
        search_dirs.append(pdf_path.parent)
    search_dirs.extend(
        [
            repo_dir,
            repo_dir / "output" / "pdf",
            repo_dir / "output",
            repo_dir / "build",
            repo_dir / "out",
            repo_dir / "dist",
        ]
    )

    aux_toc_files: list[Path] = []
    seen: set[Path] = set()
    for d in search_dirs:
        if not d.is_dir():
            continue
        for pattern in ("*.aux", "*.toc"):
            for p in sorted(d.glob(pattern)):
                rp = p.resolve()
                if rp not in seen and p.is_file():
                    seen.add(rp)
                    aux_toc_files.append(p)

    if not aux_toc_files:
        return None

    label_pages: dict[str, int] = {}
    toc_entries: list[tuple[str, int]] = []

    for aux_path in aux_toc_files:
        try:
            text = aux_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for m in _AUX_NEWLABEL_RE.finditer(text):
            label_pages[m.group(1).strip()] = int(m.group(2))
        for m in _TOC_CONTENTSLINE_RE.finditer(text):
            norm = normalize_heading(m.group(1))
            if norm:
                toc_entries.append((norm, int(m.group(2))))

    clamped = max(1, min(line_start, len(file_lines))) if file_lines else 1
    nearest_label_page: int | None = None
    first_label_page: int | None = None
    for idx, raw in enumerate(file_lines, start=1):
        code = strip_tex_comment(raw)
        for lm in _LABEL_RE.finditer(code):
            key = lm.group(1).strip()
            if key in label_pages:
                if first_label_page is None:
                    first_label_page = label_pages[key]
                if idx <= clamped:
                    nearest_label_page = label_pages[key]
    if nearest_label_page is not None:
        return nearest_label_page

    if section_title and toc_entries:
        target_norm = normalize_heading(section_title)
        if target_norm:
            for idx, (norm, page) in enumerate(toc_entries):
                if norm == target_norm or (
                    len(target_norm) >= 4
                    and (target_norm in norm or norm in target_norm)
                ):
                    if idx + 1 < len(toc_entries) and len(file_lines) > 1:
                        next_page = toc_entries[idx + 1][1]
                        if next_page > page:
                            frac = max(
                                0.0,
                                min(
                                    1.0,
                                    (line_start - 1) / max(1, len(file_lines) - 1),
                                ),
                            )
                            return page + int(round(frac * (next_page - page)))
                    return page

    return first_label_page


def _estimate_page_proportional(
    repo_dir: Path,
    main_tex: str,
    rel_file: str,
    line_start: int,
    total_file_lines: int,
    total_pages: int | None,
) -> int | None:
    """Fallback proportional page estimate using \\input/\\include order in main.tex."""
    if not total_pages or total_pages <= 0:
        return None

    target_norm = _strip_dot_slash(Path(rel_file).as_posix())
    ordered_files: list[str] = []
    main_path = repo_dir / main_tex
    if main_path.is_file():
        try:
            main_text = main_path.read_text(encoding="utf-8", errors="replace")
            body = main_text.split(r"\begin{document}", 1)[-1]
            for raw_line in body.splitlines():
                code = strip_tex_comment(raw_line)
                for m in _INPUT_CMD_RE.finditer(code):
                    inc = m.group(1).strip()
                    if not inc:
                        continue
                    cand = Path(inc)
                    if cand.suffix == "":
                        cand = Path(f"{inc}.tex")
                    if (repo_dir / cand).is_file():
                        norm_inc = _strip_dot_slash(cand.as_posix())
                        if norm_inc not in ordered_files:
                            ordered_files.append(norm_inc)
        except OSError:
            pass

    if target_norm in ordered_files:
        weights: list[tuple[str, int]] = []
        total_weight = 0
        for rel in ordered_files:
            try:
                cnt = max(
                    1,
                    len(
                        (repo_dir / rel)
                        .read_text(encoding="utf-8", errors="replace")
                        .splitlines()
                    ),
                )
            except OSError:
                cnt = 1
            weights.append((rel, cnt))
            total_weight += cnt

        offset = 0
        for rel, cnt in weights:
            if rel == target_norm:
                pos = offset + min(max(1, line_start), cnt)
                frac = pos / max(1, total_weight)
                return max(1, min(total_pages, int(frac * total_pages) + 1))
            offset += cnt

    frac = max(0.0, min(1.0, (max(1, line_start) - 1) / max(1, total_file_lines)))
    return max(1, min(total_pages, int(frac * total_pages) + 1))


def estimate_pdf_page(
    repo: PaperRepo,
    rel_file: str,
    line_start: int,
    file_lines: list[str],
    section_title: str | None = None,
    pdf_path: Path | None = None,
    total_pages: int | None = None,
) -> int | None:
    """Determine best PDF page for (file, line_start): SyncTeX -> .aux/.toc -> proportional."""
    repo_dir = Path(repo.path).expanduser().resolve()

    if total_pages is None and pdf_path is not None:
        total_pages = count_pdf_pages(pdf_path)
    if total_pages is None:
        _, existing_log = find_existing_artifacts(repo_dir, repo.main_tex)
        if existing_log is not None:
            try:
                total_pages = parse_pages_from_log(
                    existing_log.read_text(encoding="utf-8", errors="replace")
                )
            except OSError:
                pass

    if pdf_path is not None:
        boxes = tex_to_pdf_boxes(
            repo_path=repo_dir,
            rel_file=rel_file,
            line_start=line_start,
            line_end=line_start,
            pdf_path=pdf_path,
            main_tex=repo.main_tex,
        )
        if boxes:
            page = int(boxes[0]["page"])
            return max(1, min(total_pages, page)) if total_pages else max(1, page)

    page = _lookup_page_via_synctex(repo_dir, rel_file, line_start, pdf_path)
    if page is not None:
        return max(1, min(total_pages, page)) if total_pages else max(1, page)

    page = _lookup_page_via_aux_toc(
        repo_dir, file_lines, line_start, section_title, pdf_path
    )
    if page is not None:
        return max(1, min(total_pages, page)) if total_pages else max(1, page)

    return _estimate_page_proportional(
        repo_dir=repo_dir,
        main_tex=repo.main_tex,
        rel_file=rel_file,
        line_start=line_start,
        total_file_lines=len(file_lines),
        total_pages=total_pages,
    )


def _find_synctex_file(
    repo_dir: Path, main_tex: str = "main.tex", pdf_path: Path | None = None
) -> Path | None:
    """Locate .synctex.gz or .synctex next to the compiled PDF or in standard build dirs."""
    candidates: list[Path] = []
    if pdf_path is not None:
        candidates.append(pdf_path.with_suffix(".synctex.gz"))
        candidates.append(pdf_path.with_suffix(".synctex"))

    existing_pdf, _ = find_existing_artifacts(repo_dir, main_tex)
    if existing_pdf is not None:
        candidates.append(existing_pdf.with_suffix(".synctex.gz"))
        candidates.append(existing_pdf.with_suffix(".synctex"))

    stem = Path(main_tex).stem
    for d in (
        repo_dir,
        repo_dir / "output" / "pdf",
        repo_dir / "output",
        repo_dir / "build",
        repo_dir / "out",
        repo_dir / "dist",
    ):
        if d.is_dir():
            candidates.append(d / f"{stem}.synctex.gz")
            candidates.append(d / f"{stem}.synctex")

    for c in candidates:
        if c.is_file():
            return c
    return None


def _parse_synctex_geometry(synctex_file: Path) -> dict[str, Any] | None:
    """Parse a .synctex(.gz) file into cached page-indexed hboxes and inline line mappings."""
    try:
        st = synctex_file.stat()
    except OSError:
        return None

    cache_key = (str(synctex_file.resolve()), st.st_mtime_ns, st.st_size)
    with _SYNCTEX_CACHE_LOCK:
        cached = _SYNCTEX_CACHE.get(cache_key)
    if cached is not None:
        return cached

    unit = 1.0
    magnification = 1000.0
    x_offset = 0.0
    y_offset = 0.0
    inputs: dict[int, str] = {}
    pages: dict[int, list[dict[str, Any]]] = {}
    tag_line_index: dict[tuple[int, int], list[tuple[int, int]]] = {}

    current_page: int | None = None
    hbox_stack: list[int] = []
    scale_bp = 1.0 / 65536.0 * (72.0 / 72.27)

    try:
        opener = gzip.open if synctex_file.suffix == ".gz" else open
        with opener(synctex_file, "rt", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("Input:"):
                    parts = line.split(":", 2)
                    if len(parts) == 3 and parts[1].isdigit():
                        raw_p = parts[2].strip().replace("\\", "/")
                        inputs[int(parts[1])] = re.sub(r"/\./", "/", raw_p)
                    continue
                if line.startswith("Unit:"):
                    try:
                        unit = float(line.split(":", 1)[1].strip())
                        scale_bp = (
                            unit * (magnification / 1000.0) / 65536.0 * (72.0 / 72.27)
                        )
                    except ValueError:
                        pass
                    continue
                if line.startswith("Magnification:"):
                    try:
                        magnification = float(line.split(":", 1)[1].strip())
                        scale_bp = (
                            unit * (magnification / 1000.0) / 65536.0 * (72.0 / 72.27)
                        )
                    except ValueError:
                        pass
                    continue
                if line.startswith("X Offset:"):
                    try:
                        x_offset = float(line.split(":", 1)[1].strip())
                    except ValueError:
                        pass
                    continue
                if line.startswith("Y Offset:"):
                    try:
                        y_offset = float(line.split(":", 1)[1].strip())
                    except ValueError:
                        pass
                    continue

                if line.startswith("{"):
                    rest = line[1:].strip()
                    if rest.isdigit():
                        current_page = int(rest)
                        pages.setdefault(current_page, [])
                        hbox_stack.clear()
                    continue
                if line.startswith("}"):
                    current_page = None
                    hbox_stack.clear()
                    continue

                if current_page is None:
                    continue

                ch = line[0] if line else ""
                if ch == ")":
                    if hbox_stack:
                        hbox_stack.pop()
                    continue

                if ch in ("(", "h", "v"):
                    m = _SYNCTEX_BOX_RE.match(line)
                    if not m:
                        if ch == "(":
                            hbox_stack.append(-1)
                        continue
                    kind, tag_s, ln_s, h_s, v_s, w_s, hh_s, d_s = m.groups()
                    tag = int(tag_s)
                    ln = int(ln_s)
                    h_val = float(h_s)
                    v_val = float(v_s)
                    w_val = float(w_s)
                    hh_val = float(hh_s)
                    d_val = float(d_s)

                    x_bp = (h_val + x_offset) * scale_bp
                    y_bp = (v_val - hh_val + y_offset) * scale_bp
                    w_bp = w_val * scale_bp
                    h_bp = (hh_val + d_val) * scale_bp

                    is_line_box = (
                        w_bp >= 4.0
                        and 3.0 <= h_bp <= 60.0
                        and x_bp >= -5.0
                        and y_bp >= -5.0
                    )
                    if is_line_box:
                        page_boxes = pages[current_page]
                        box_idx = len(page_boxes)
                        page_boxes.append(
                            {
                                "page": current_page,
                                "x": x_bp,
                                "y": y_bp,
                                "width": w_bp,
                                "height": h_bp,
                                "tag": tag,
                                "line": ln,
                                "nodes": [(tag, ln, x_bp)],
                            }
                        )
                        tag_line_index.setdefault((tag, ln), []).append(
                            (current_page, box_idx)
                        )
                        if kind == "(":
                            hbox_stack.append(box_idx)
                    elif kind == "(":
                        hbox_stack.append(-1)
                    continue

                if ch in ("x", "k", "g", "$"):
                    m = _SYNCTEX_NODE_RE.match(line)
                    if not m:
                        continue
                    _kind, tag_s, ln_s, h_s, _v_s, _w_s = m.groups()
                    tag = int(tag_s)
                    ln = int(ln_s)
                    x_bp = (float(h_s) + x_offset) * scale_bp
                    enclosing_idx = -1
                    for idx in reversed(hbox_stack):
                        if idx >= 0:
                            enclosing_idx = idx
                            break
                    if enclosing_idx >= 0:
                        box = pages[current_page][enclosing_idx]
                        box["nodes"].append((tag, ln, x_bp))
                        tag_line_index.setdefault((tag, ln), []).append(
                            (current_page, enclosing_idx)
                        )
    except (OSError, EOFError, zlib.error, gzip.BadGzipFile):
        return None

    parsed = {
        "inputs": inputs,
        "pages": pages,
        "tag_line_index": tag_line_index,
    }
    with _SYNCTEX_CACHE_LOCK:
        if len(_SYNCTEX_CACHE) >= 8:
            _SYNCTEX_CACHE.clear()
        _SYNCTEX_CACHE[cache_key] = parsed
    return parsed


def _resolve_repo_relative_tag_map(
    inputs: dict[int, str], repo_dir: Path
) -> dict[int, str]:
    """Map SyncTeX Input tags to repo-relative POSIX paths, excluding external TeX system files."""
    repo_root = repo_dir.resolve()
    repo_name = repo_root.name
    resolved_map: dict[int, str] = {}

    for tag, raw_path in inputs.items():
        suffix = Path(raw_path).suffix.lower()
        if suffix in (
            ".sty",
            ".cls",
            ".def",
            ".cfg",
            ".clo",
            ".fd",
            ".aux",
            ".out",
            ".bbl",
        ):
            continue
        p = Path(raw_path)
        rel_candidate: Path | None = None
        if p.is_absolute():
            try:
                rel_candidate = p.resolve().relative_to(repo_root)
            except ValueError:
                parts = raw_path.split("/")
                if repo_name in parts:
                    idx = len(parts) - 1 - parts[::-1].index(repo_name)
                    tail = _strip_dot_slash("/".join(parts[idx + 1 :]))
                    if tail and (repo_root / tail).is_file():
                        rel_candidate = Path(tail)
        else:
            cleaned = _strip_dot_slash(raw_path)
            if cleaned and (repo_root / cleaned).is_file():
                rel_candidate = Path(cleaned)

        if rel_candidate is not None and (repo_root / rel_candidate).is_file():
            resolved_map[tag] = rel_candidate.as_posix()
    return resolved_map


def _merge_column_boxes(raw_boxes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge vertically adjacent boxes within the same page & column without crossing column gutters."""
    if not raw_boxes:
        return []

    unique: list[dict[str, Any]] = []
    seen: set[tuple[int, int, int, int, int]] = set()
    for b in raw_boxes:
        key = (
            int(b["page"]),
            int(round(b["x"])),
            int(round(b["y"])),
            int(round(b["width"])),
            int(round(b["height"])),
        )
        if key not in seen:
            seen.add(key)
            unique.append(
                {
                    "page": int(b["page"]),
                    "x": float(b["x"]),
                    "y": float(b["y"]),
                    "width": float(b["width"]),
                    "height": float(b["height"]),
                }
            )

    unique.sort(key=lambda b: (b["page"], round(b["x"] / 40.0), b["y"], b["x"]))
    merged: list[dict[str, Any]] = []

    for box in unique:
        did_merge = False
        b_right = box["x"] + box["width"]
        b_bottom = box["y"] + box["height"]

        for prev in merged:
            if prev["page"] != box["page"]:
                continue
            p_right = prev["x"] + prev["width"]
            p_bottom = prev["y"] + prev["height"]

            contained = (
                prev["x"] - 1.5 <= box["x"]
                and b_right <= p_right + 1.5
                and prev["y"] - 1.5 <= box["y"]
                and b_bottom <= p_bottom + 1.5
            )
            if contained:
                did_merge = True
                break

            overlap_x = min(p_right, b_right) - max(prev["x"], box["x"])
            min_w = max(1.0, min(prev["width"], box["width"]))
            same_col_band = (
                overlap_x >= 0.35 * min_w
                and abs(prev["x"] - box["x"]) <= 45.0
                and max(p_right, b_right) - min(prev["x"], box["x"])
                <= max(prev["width"], box["width"]) + 45.0
            )
            same_line_band = (
                abs(prev["y"] - box["y"]) <= 4.0
                and abs(prev["height"] - box["height"]) <= 6.0
                and max(prev["x"], box["x"]) - min(p_right, b_right) <= 18.0
            )
            v_gap = max(prev["y"], box["y"]) - min(p_bottom, b_bottom)
            if (same_col_band and v_gap <= 6.5) or same_line_band:
                new_x = min(prev["x"], box["x"])
                new_y = min(prev["y"], box["y"])
                new_right = max(p_right, b_right)
                new_bottom = max(p_bottom, b_bottom)
                prev["x"] = new_x
                prev["y"] = new_y
                prev["width"] = new_right - new_x
                prev["height"] = new_bottom - new_y
                did_merge = True
                break

        if not did_merge:
            merged.append(box)

    merged.sort(key=lambda b: (b["page"], 0 if b["x"] < 280.0 else 1, b["y"], b["x"]))
    return [
        {
            "page": b["page"],
            "x": round(b["x"], 2),
            "y": round(b["y"], 2),
            "width": round(b["width"], 2),
            "height": round(b["height"], 2),
        }
        for b in merged
    ]


def _is_section_heading_line(repo_dir: Path, rel_file: str, line_no: int) -> bool:
    """Return True if 1-indexed line_no in rel_file starts a LaTeX section/subsection/paragraph heading."""
    if line_no < 1:
        return False
    target = (repo_dir / rel_file).resolve()
    try:
        target.relative_to(repo_dir.resolve())
    except ValueError:
        return False
    if not target.is_file():
        return False
    try:
        lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return False
    if line_no > len(lines):
        return False
    return bool(_HEADING_START_RE.match(lines[line_no - 1]))


def tex_to_pdf_boxes(
    repo_path: Path | str,
    rel_file: str,
    line_start: int,
    line_end: int | None = None,
    pdf_path: Path | None = None,
    main_tex: str = "main.tex",
) -> list[dict[str, Any]]:
    """Forward SyncTeX lookup returning PDF highlight rectangles {page, x, y, width, height} in bp."""
    repo_dir = Path(repo_path).expanduser().resolve()
    synctex_file = _find_synctex_file(repo_dir, main_tex=main_tex, pdf_path=pdf_path)
    if synctex_file is None:
        return []

    parsed = _parse_synctex_geometry(synctex_file)
    if parsed is None:
        return []

    inputs: dict[int, str] = parsed["inputs"]
    pages: dict[int, list[dict[str, Any]]] = parsed["pages"]
    tag_line_index: dict[tuple[int, int], list[tuple[int, int]]] = parsed[
        "tag_line_index"
    ]

    target_norm = _strip_dot_slash(Path(rel_file).as_posix())
    target_name = Path(rel_file).name
    repo_tags = _resolve_repo_relative_tag_map(inputs, repo_dir)

    matching_tags = {t for t, rel in repo_tags.items() if rel == target_norm}
    if not matching_tags:
        matching_tags = {
            t
            for t, raw in inputs.items()
            if raw.endswith("/" + target_norm)
            or raw == target_norm
            or raw == f"./{target_norm}"
        }
    if not matching_tags:
        matching_tags = {
            t for t, rel in repo_tags.items() if Path(rel).name == target_name
        }
    if not matching_tags:
        return []

    l_start = max(1, int(line_start))
    l_end = max(l_start, int(line_end) if line_end is not None else l_start)

    def _collect_range(a: int, b: int) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        for tag in matching_tags:
            for ln in range(a, b + 1):
                for pg, bidx in tag_line_index.get((tag, ln), ()):
                    found.append(pages[pg][bidx])
        return found

    if _is_section_heading_line(repo_dir, rel_file, l_start):
        heading_raw = _collect_range(l_start, l_start)
        heading_merged = _merge_column_boxes(heading_raw)
        if len(heading_merged) > 1:
            heading_merged = [heading_merged[-1]]
        if l_end > l_start:
            rest_raw = _collect_range(l_start + 1, l_end)
            return _merge_column_boxes(heading_merged + rest_raw)
        if heading_merged:
            return heading_merged

    raw_boxes = _collect_range(l_start, l_end)
    if not raw_boxes:
        for delta in (1, 2):
            raw_boxes = _collect_range(max(1, l_start - delta), l_end + delta)
            if raw_boxes:
                break

    return _merge_column_boxes(raw_boxes)


def pdf_to_tex_location(
    repo_path: Path | str,
    page: int,
    x_pt: float,
    y_pt: float,
    pdf_path: Path | None = None,
    main_tex: str = "main.tex",
    context_radius: int = 6,
) -> dict[str, Any]:
    """Inverse SyncTeX lookup mapping a PDF click (page, x_pt, y_pt in bp, top-left origin) to .tex file & line."""
    empty = {
        "found": False,
        "file": None,
        "line": None,
        "snippet": None,
        "section_title": None,
        "context_lines": [],
        "box": None,
    }
    repo_dir = Path(repo_path).expanduser().resolve()
    synctex_file = _find_synctex_file(repo_dir, main_tex=main_tex, pdf_path=pdf_path)
    if synctex_file is None:
        return empty

    parsed = _parse_synctex_geometry(synctex_file)
    if parsed is None:
        return empty

    page_boxes = parsed["pages"].get(int(page))
    if not page_boxes:
        return empty

    repo_tags = _resolve_repo_relative_tag_map(parsed["inputs"], repo_dir)
    if not repo_tags:
        return empty

    best_box: dict[str, Any] | None = None
    best_score: tuple[int, float, float] | None = None

    for box in page_boxes:
        repo_nodes = [(t, ln, nx) for (t, ln, nx) in box["nodes"] if t in repo_tags]
        if not repo_nodes:
            continue

        bx = box["x"]
        by = box["y"]
        br = bx + box["width"]
        bb = by + box["height"]

        dx = 0.0 if bx <= x_pt <= br else (bx - x_pt if x_pt < bx else x_pt - br)
        dy = 0.0 if by <= y_pt <= bb else (by - y_pt if y_pt < by else y_pt - bb)
        dist = (dx * dx + dy * dy) ** 0.5
        if dist > 30.0:
            continue

        tier = 0 if (dx <= 4.0 and dy <= 4.0) else 1
        area = box["width"] * box["height"]
        score = (tier, dist, area)
        if best_score is None or score < best_score:
            best_score = score
            best_box = box

    if best_box is None:
        return empty

    repo_nodes = [(t, ln, nx) for (t, ln, nx) in best_box["nodes"] if t in repo_tags]
    chosen_tag, chosen_line, _ = min(repo_nodes, key=lambda item: abs(item[2] - x_pt))
    rel_file = repo_tags[chosen_tag]

    target_path = (repo_dir / rel_file).resolve()
    try:
        target_path.relative_to(repo_dir)
    except ValueError:
        return empty
    if not target_path.is_file():
        return empty

    all_lines = target_path.read_text(encoding="utf-8", errors="replace").splitlines()
    total = len(all_lines)
    if total == 0:
        return empty

    resolved_line = max(1, min(int(chosen_line), total))
    ctx_start = max(1, resolved_line - context_radius)
    ctx_end = min(total, resolved_line + context_radius)
    context_lines = [
        {
            "num": idx,
            "text": all_lines[idx - 1],
            "highlight": (idx == resolved_line),
        }
        for idx in range(ctx_start, ctx_end + 1)
    ]
    section_title = extract_section_title_for_line(all_lines, resolved_line)
    snippet = all_lines[resolved_line - 1].strip()

    return {
        "found": True,
        "file": rel_file,
        "line": resolved_line,
        "snippet": snippet,
        "section_title": section_title,
        "context_lines": context_lines,
        "box": {
            "page": int(best_box["page"]),
            "x": round(float(best_box["x"]), 2),
            "y": round(float(best_box["y"]), 2),
            "width": round(float(best_box["width"]), 2),
            "height": round(float(best_box["height"]), 2),
        },
    }


pdf_point_to_tex = pdf_to_tex_location


def pdf_box_to_tex_range(
    repo_path: Path | str,
    page: int,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    pdf_path: Path | None = None,
    main_tex: str = "main.tex",
    radius: int = 6,
) -> dict[str, Any]:
    """Inverse SyncTeX lookup mapping a user-drawn PDF rectangle to a multi-line .tex range."""
    bx1, bx2 = min(float(x1), float(x2)), max(float(x1), float(x2))
    by1, by2 = min(float(y1), float(y2)), max(float(y1), float(y2))
    drawn_box = {
        "page": int(page),
        "x": round(bx1, 2),
        "y": round(by1, 2),
        "width": round(max(1.0, bx2 - bx1), 2),
        "height": round(max(1.0, by2 - by1), 2),
    }
    empty = {
        "found": False,
        "file": None,
        "line_start": None,
        "line_end": None,
        "snippet": None,
        "section_title": None,
        "context_lines": [],
        "box": drawn_box,
    }

    repo_dir = Path(repo_path).expanduser().resolve()
    synctex_file = _find_synctex_file(repo_dir, main_tex=main_tex, pdf_path=pdf_path)
    if synctex_file is None:
        return empty

    parsed = _parse_synctex_geometry(synctex_file)
    if parsed is None:
        return empty

    page_boxes = parsed["pages"].get(int(page))
    if not page_boxes:
        return empty

    repo_tags = _resolve_repo_relative_tag_map(parsed["inputs"], repo_dir)
    if not repo_tags:
        return empty

    hits_by_file: dict[str, list[int]] = {}
    for box in page_boxes:
        bx = float(box["x"])
        by = float(box["y"])
        br = bx + float(box["width"])
        bb = by + float(box["height"])
        if br < bx1 or bx > bx2 or bb < by1 or by > by2:
            continue

        repo_nodes = [(t, ln, nx) for (t, ln, nx) in box["nodes"] if t in repo_tags]
        if not repo_nodes:
            continue

        in_x_nodes = [
            (t, ln, nx)
            for (t, ln, nx) in repo_nodes
            if (bx1 - 18.0) <= nx <= (bx2 + 18.0)
        ]
        chosen_nodes = in_x_nodes if in_x_nodes else repo_nodes
        for tag, ln, _nx in chosen_nodes:
            rel = repo_tags[tag]
            hits_by_file.setdefault(rel, []).append(int(ln))

    resolved_file: str | None = None
    raw_start: int | None = None
    raw_end: int | None = None

    if hits_by_file:
        resolved_file = max(
            hits_by_file.keys(), key=lambda f: (len(hits_by_file[f]), -len(f))
        )
        lines_hit = hits_by_file[resolved_file]
        raw_start = min(lines_hit)
        raw_end = max(lines_hit)
    else:
        cx = (bx1 + bx2) / 2.0
        cy = (by1 + by2) / 2.0
        best_within_120: tuple[float, float, int, dict[str, Any]] | None = None
        best_any: tuple[float, float, int, dict[str, Any]] | None = None

        for box_idx, box in enumerate(page_boxes):
            repo_nodes = [
                (t, ln, nx) for (t, ln, nx) in box["nodes"] if t in repo_tags
            ]
            if not repo_nodes:
                continue
            bx = float(box["x"])
            by = float(box["y"])
            br = bx + float(box["width"])
            bb = by + float(box["height"])
            dx = 0.0 if bx <= cx <= br else (bx - cx if cx < bx else cx - br)
            dy = 0.0 if by <= cy <= bb else (by - cy if cy < by else cy - bb)
            dist = (dx * dx + dy * dy) ** 0.5
            area = float(box["width"]) * float(box["height"])
            cand = (dist, area, box_idx, box)
            if dist <= 120.0 and (
                best_within_120 is None or cand < best_within_120
            ):
                best_within_120 = cand
            if best_any is None or cand < best_any:
                best_any = cand

        chosen_entry = best_within_120 or best_any
        if chosen_entry is None:
            return empty
        nearest_box = chosen_entry[3]
        repo_nodes = [
            (t, ln, nx) for (t, ln, nx) in nearest_box["nodes"] if t in repo_tags
        ]
        chosen_tag, chosen_line, _ = min(
            repo_nodes, key=lambda item: abs(item[2] - cx)
        )
        resolved_file = repo_tags[chosen_tag]
        raw_start = int(chosen_line)
        raw_end = int(chosen_line)

    assert resolved_file is not None and raw_start is not None and raw_end is not None
    target_path = (repo_dir / resolved_file).resolve()
    try:
        target_path.relative_to(repo_dir)
    except ValueError:
        return empty
    if not target_path.is_file():
        return empty

    all_lines = target_path.read_text(encoding="utf-8", errors="replace").splitlines()
    total = len(all_lines)
    if total == 0:
        return empty

    l_start = max(1, min(raw_start, total))
    l_end = max(l_start, min(raw_end, total))
    ctx_start = max(1, l_start - max(0, int(radius)))
    ctx_end = min(total, l_end + max(0, int(radius)))
    context_lines = [
        {
            "num": idx,
            "text": all_lines[idx - 1],
            "highlight": (l_start <= idx <= l_end),
        }
        for idx in range(ctx_start, ctx_end + 1)
    ]
    section_title = extract_section_title_for_line(all_lines, l_start)
    snippet_lines = [
        all_lines[i - 1].strip()
        for i in range(l_start, l_end + 1)
        if all_lines[i - 1].strip()
    ]
    snippet = "\n".join(snippet_lines)
    if len(snippet) > 600:
        snippet = snippet[:597].rstrip() + "..."

    return {
        "found": True,
        "file": resolved_file,
        "line_start": l_start,
        "line_end": l_end,
        "snippet": snippet,
        "section_title": section_title,
        "context_lines": context_lines,
        "box": drawn_box,
    }


pdf_box_to_tex = pdf_box_to_tex_range
find_synctex_file = _find_synctex_file


# --- Pure-Text PDF -> .tex Fallback Matcher (when .synctex.gz is absent or misses) ---

_LIGATURE_MAP = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\u00ad": "",
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u2013": " ",
        "\u2014": " ",
    }
)
_WORD_TOKEN_RE = re.compile(r"[a-z0-9]+|[\u4e00-\u9fff]")
_DROP_CMD_WITH_ARG_RE = re.compile(
    r"\\(?:cite[a-z]*\*?(?:\[[^\]]*\])*|ref|eqref|cref|Cref|autoref|pageref|label|vspace\*?|hspace\*?|begin|end)\s*\{[^{}]*\}(?:\[[^\]]*\])?"
)
_UNWRAP_INLINE_TEX_RE = re.compile(
    r"\\(?:textbf|emph|textit|texttt|textsc|textrm|textsf|underline|text|mathrm|mathbf|mathit|paragraph\*?|section\*?|subsection\*?|subsubsection\*?|caption\*?)(?:\[[^\]]*\])?\{([^{}]*)\}"
)
_OUTLINE_INC_RE = re.compile(r"\\(?:input|include|subfile)\s*\{([^{}]+)\}")


def _normalize_text_tokens(text: str) -> tuple[str, list[str]]:
    """Normalize PDF or cleaned LaTeX text into lowercase word tokens (handling ligatures & line-break hyphens)."""
    s = text.translate(_LIGATURE_MAP)
    s = re.sub(r"([A-Za-z])-\s*\r?\n\s*([A-Za-z])", r"\1\2", s)
    s = s.lower()
    tokens = _WORD_TOKEN_RE.findall(s)
    return " ".join(tokens), tokens


def _clean_tex_line_for_text_match(raw_line: str) -> str:
    """Strip LaTeX comments and unwrap common inline formatting macros for plain-text comparison."""
    code = strip_tex_comment(raw_line)
    if not code.strip():
        return ""
    cleaned = _DROP_CMD_WITH_ARG_RE.sub(" ", code)
    for _ in range(5):
        updated = _UNWRAP_INLINE_TEX_RE.sub(r" \1 ", cleaned)
        if updated == cleaned:
            break
        cleaned = updated
    cleaned = re.sub(r"\\[a-zA-Z@]+\*?", " ", cleaned)
    cleaned = cleaned.replace("~", " ").replace("$", " ").replace("{", " ").replace("}", " ")
    return cleaned


def _ordered_repo_tex_files(repo_dir: Path, main_tex: str) -> list[str]:
    """Return repo-relative .tex files in main_tex \\input/\\include order followed by any remaining .tex files."""
    from ..store import list_repo_source_files

    ordered: list[str] = []
    visited: set[Path] = set()

    def _walk(path: Path) -> None:
        rp = path.resolve()
        if rp in visited or not rp.is_file():
            return
        try:
            rel = rp.relative_to(repo_dir).as_posix()
        except ValueError:
            return
        visited.add(rp)
        ordered.append(rel)
        try:
            txt = rp.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return
        for raw_ln in txt.splitlines():
            code = strip_tex_comment(raw_ln)
            for m in _OUTLINE_INC_RE.finditer(code):
                ref = m.group(1).strip().strip('"').strip("'")
                if not ref or ref.startswith("/") or "\\" in ref:
                    continue
                cands = [ref] if ref.lower().endswith(".tex") else [ref, f"{ref}.tex"]
                for cand in cands:
                    for base in (repo_dir, rp.parent):
                        try:
                            target = (base / cand).resolve()
                            target.relative_to(repo_dir)
                            if target.is_file():
                                _walk(target)
                                break
                        except ValueError:
                            continue

    main_path = (repo_dir / main_tex).resolve()
    if main_path.is_file():
        _walk(main_path)

    all_tex = list_repo_source_files(repo_dir, main_tex=main_tex)["tex_files"]
    for rel in all_tex:
        if rel not in ordered:
            ordered.append(rel)
    return ordered


def _longest_common_token_run(query_tokens: list[str], win_tokens: list[str]) -> int:
    """Compute the longest contiguous sequence of query tokens appearing in win_tokens."""
    if not query_tokens or not win_tokens:
        return 0
    pos_map: dict[str, list[int]] = {}
    for idx, tok in enumerate(win_tokens):
        pos_map.setdefault(tok, []).append(idx)
    best = 0
    qn = len(query_tokens)
    wn = len(win_tokens)
    for qi, qtok in enumerate(query_tokens):
        if qn - qi <= best:
            break
        for wi in pos_map.get(qtok, ()):
            run = 1
            while qi + run < qn and wi + run < wn and query_tokens[qi + run] == win_tokens[wi + run]:
                run += 1
            if run > best:
                best = run
    return best


def match_pdf_text_to_tex(
    repo_path: Path | str,
    selected_text: str,
    *,
    main_tex: str = "main.tex",
    radius: int = 6,
) -> dict[str, Any] | None:
    """Fallback matcher mapping boxed/selected PDF text directly to its .tex file and line range."""
    if not selected_text or not selected_text.strip():
        return None

    q_phrase, q_tokens = _normalize_text_tokens(selected_text)
    if len(q_tokens) < 3:
        return None

    q_counter = Counter(q_tokens)
    q_set = set(q_tokens)
    q_bigrams = set(zip(q_tokens, q_tokens[1:]))
    q_len = len(q_tokens)

    min_overlap = 3 if q_len <= 4 else 4
    min_recall = 0.6 if q_len <= 4 else 0.45

    repo_dir = Path(repo_path).expanduser().resolve()
    tex_files = _ordered_repo_tex_files(repo_dir, main_tex)

    best_score: tuple[Any, ...] | None = None
    best_hit: tuple[str, int, int, list[str]] | None = None

    for rel_file in tex_files:
        fpath = (repo_dir / rel_file).resolve()
        try:
            fpath.relative_to(repo_dir)
            raw_lines = fpath.read_text(encoding="utf-8", errors="replace").splitlines()
        except (OSError, ValueError):
            continue
        if not raw_lines:
            continue

        line_tokens: list[list[str]] = []
        line_token_sets: list[set[str]] = []
        for raw_ln in raw_lines:
            _, toks = _normalize_text_tokens(_clean_tex_line_for_text_match(raw_ln))
            line_tokens.append(toks)
            line_token_sets.append(set(toks))

        total_lines = len(raw_lines)
        for start in range(total_lines):
            if not line_tokens[start]:
                continue
            # Fast skip: start line must share at least one query token
            if not (line_token_sets[start] & q_set):
                continue

            win_tokens: list[str] = []
            max_end = min(total_lines, start + 8)
            for end in range(start, max_end):
                toks_end = line_tokens[end]
                if toks_end:
                    win_tokens.extend(toks_end)
                else:
                    # Do not extend a window across blank paragraph breaks if we already have tokens
                    if end > start:
                        break
                    continue

                if not toks_end or not (line_token_sets[end] & q_set):
                    # End line should contribute to the match so line_end stays tight
                    continue

                win_counter = Counter(win_tokens)
                overlap = sum((q_counter & win_counter).values())
                if overlap < min_overlap:
                    continue
                recall = overlap / q_len
                if recall < min_recall:
                    continue

                precision = overlap / max(1, len(win_tokens))
                win_phrase = " ".join(win_tokens)
                exact_phrase = 1 if q_phrase in win_phrase else 0
                lcs_run = _longest_common_token_run(q_tokens, win_tokens)
                lcs_ratio = lcs_run / q_len

                if q_bigrams:
                    win_bigrams = set(zip(win_tokens, win_tokens[1:]))
                    bigram_recall = len(q_bigrams & win_bigrams) / len(q_bigrams)
                else:
                    bigram_recall = 0.0

                # Require reasonable sequence coherence on longer queries so scattered stopwords don't falsely match
                if q_len >= 6 and exact_phrase == 0 and lcs_run < 2 and bigram_recall < 0.15:
                    continue

                score = (
                    exact_phrase,
                    round(lcs_ratio, 3),
                    round(recall, 3),
                    round(bigram_recall, 3),
                    round(precision, 3),
                    -(end - start),
                )
                if best_score is None or score > best_score:
                    best_score = score
                    best_hit = (rel_file, start + 1, end + 1, raw_lines)

    if best_hit is None:
        return None

    rel_file, l_start, l_end, all_lines = best_hit
    total = len(all_lines)
    ctx_start = max(1, l_start - max(0, int(radius)))
    ctx_end = min(total, l_end + max(0, int(radius)))
    context_lines = [
        {
            "num": idx,
            "text": all_lines[idx - 1],
            "highlight": (l_start <= idx <= l_end),
        }
        for idx in range(ctx_start, ctx_end + 1)
    ]
    section_title = extract_section_title_for_line(all_lines, l_start)
    snippet_lines = [
        all_lines[i - 1].strip()
        for i in range(l_start, l_end + 1)
        if all_lines[i - 1].strip()
    ]
    snippet = "\n".join(snippet_lines)
    if len(snippet) > 600:
        snippet = snippet[:597].rstrip() + "..."

    return {
        "found": True,
        "file": rel_file,
        "line": l_start,
        "line_start": l_start,
        "line_end": l_end,
        "snippet": snippet,
        "section_title": section_title,
        "context_lines": context_lines,
        "matched_by": "text_fallback",
    }
