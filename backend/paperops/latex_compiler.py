"""LaTeX compiler, existing PDF/log artifact inspector, and local PDF opener."""

from __future__ import annotations

import gzip
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zlib

from .models import CompileReport, PaperRepo, utc_now_iso
from .rules import get_data_dir


_EXTRA_BIN_DIRS = [
    "/Library/TeX/texbin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/texbin",
]
_OVERFULL_RE = re.compile(r"Overfull \\hbox .*")
_WARNING_RE = re.compile(r"(?:LaTeX|Package [^\s]+|Class [^\s]+) Warning:")
_PDFINFO_PAGES_RE = re.compile(r"^Pages:\s*(\d+)", re.MULTILINE)
_PDF_COUNT_RE = re.compile(rb"/Type\s*/Pages\b[^>]*?/Count\s+(\d+)")
_PDF_COUNT_REV_RE = re.compile(rb"/Count\s+(\d+)\b[^>]*?/Type\s*/Pages\b")
_PDF_PAGE_RE = re.compile(rb"/Type\s*/Page(?!s)\b")
_PDF_STREAM_RE = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.DOTALL)
_LOG_PAGES_RE = re.compile(r"Output written on\s+.+?\((\d+)\s+pages?", re.IGNORECASE | re.DOTALL)
_HEADING_LINE_RE = re.compile(
    r"\\(?:chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]{1,200})\}"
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


def find_binary(name: str) -> str | None:
    """Locate a TeX/PDF binary across PATH and standard macOS/Homebrew TeX paths."""
    found = shutil.which(name)
    if found:
        return found
    for directory in _EXTRA_BIN_DIRS:
        candidate = Path(directory) / name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def parse_latex_log(log_text: str) -> tuple[int, list[str], int, str]:
    """Parse LaTeX log text for overfull hboxes, warnings count, and tail lines."""
    lines = log_text.splitlines()
    overfull_lines: list[str] = []
    warnings_count = 0

    for line in lines:
        if _OVERFULL_RE.search(line):
            overfull_lines.append(line.strip())
        if _WARNING_RE.search(line):
            warnings_count += 1

    log_tail = "\n".join(lines[-40:])
    return len(overfull_lines), overfull_lines, warnings_count, log_tail


def parse_pages_from_log(log_text: str) -> int | None:
    """Extract total page count from LaTeX log 'Output written on ... (N pages, ...)' lines."""
    if not log_text:
        return None
    # Collapse hard 79-column line wraps inside the Output written summary
    matches = list(_LOG_PAGES_RE.finditer(log_text))
    if matches:
        return int(matches[-1].group(1))
    unwrapped = re.sub(r"\r?\n", "", log_text)
    matches = list(_LOG_PAGES_RE.finditer(unwrapped))
    if matches:
        return int(matches[-1].group(1))
    return None


def _extract_pages_from_pdf_bytes(data: bytes) -> int | None:
    counts = [int(m.group(1)) for m in _PDF_COUNT_RE.finditer(data)]
    counts.extend(int(m.group(1)) for m in _PDF_COUNT_REV_RE.finditer(data))
    if counts:
        return max(counts)
    pages = len(_PDF_PAGE_RE.findall(data))
    if pages > 0:
        return pages
    return None


def count_pdf_pages(pdf_path: Path) -> int | None:
    """Determine PDF page count via pdfinfo, raw PDF scan, or FlateDecode object stream scan."""
    if not pdf_path.is_file():
        return None

    pdfinfo = find_binary("pdfinfo")
    if pdfinfo:
        try:
            res = subprocess.run(
                [pdfinfo, str(pdf_path)],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            if res.returncode == 0:
                match = _PDFINFO_PAGES_RE.search(res.stdout)
                if match:
                    return int(match.group(1))
        except Exception:
            pass

    # Pure-Python fallback: scan raw PDF bytes and compressed object streams (PDF 1.5+)
    try:
        data = pdf_path.read_bytes()
        direct = _extract_pages_from_pdf_bytes(data)
        if direct is not None:
            return direct

        objstm_counts: list[int] = []
        objstm_pages = 0
        for match in _PDF_STREAM_RE.finditer(data):
            raw_stream = match.group(1)
            if len(raw_stream) > 2_000_000:
                continue
            try:
                decompressed = zlib.decompress(raw_stream)
            except zlib.error:
                continue
            for cm in _PDF_COUNT_RE.finditer(decompressed):
                objstm_counts.append(int(cm.group(1)))
            for cm in _PDF_COUNT_REV_RE.finditer(decompressed):
                objstm_counts.append(int(cm.group(1)))
            objstm_pages += len(_PDF_PAGE_RE.findall(decompressed))

        if objstm_counts:
            return max(objstm_counts)
        if objstm_pages > 0:
            return objstm_pages
    except OSError:
        return None
    return None


def find_existing_artifacts(
    repo_dir: Path, main_tex: str
) -> tuple[Path | None, Path | None]:
    """Find the best existing (.pdf, .log) pair in repo root, output/pdf/, output/, or build/."""
    stem = Path(main_tex).stem
    search_dirs = [
        repo_dir,
        repo_dir / "output" / "pdf",
        repo_dir / "output",
        repo_dir / "build",
        repo_dir / "out",
        repo_dir / "dist",
    ]

    pdf_candidates: list[Path] = []
    log_candidates: list[Path] = []

    for directory in search_dirs:
        if not directory.is_dir():
            continue
        exact_pdf = directory / f"{stem}.pdf"
        if exact_pdf.is_file():
            pdf_candidates.append(exact_pdf)
        exact_log = directory / f"{stem}.log"
        if exact_log.is_file():
            log_candidates.append(exact_log)

    if not pdf_candidates:
        for directory in search_dirs:
            if directory.is_dir():
                pdf_candidates.extend(sorted(directory.glob("*.pdf")))

    if not log_candidates:
        for directory in search_dirs:
            if directory.is_dir():
                log_candidates.extend(sorted(directory.glob("*.log")))

    best_pdf = (
        max(pdf_candidates, key=lambda p: p.stat().st_mtime) if pdf_candidates else None
    )
    best_log = (
        max(log_candidates, key=lambda p: p.stat().st_mtime) if log_candidates else None
    )
    return best_pdf, best_log


def compile_repo(
    repo: PaperRepo,
    check_only: bool = False,
    timeout_seconds: int = 120,
    data_dir: Path | str | None = None,
) -> CompileReport:
    """Compile a LaTeX repository into an isolated build dir, or inspect existing PDF/log artifacts."""
    repo_dir = Path(repo.path).expanduser().resolve()
    main_tex_path = repo_dir / repo.main_tex
    latexmk = None if check_only else find_binary("latexmk")
    pdflatex = None if check_only else find_binary("pdflatex")

    if not check_only and main_tex_path.is_file() and (latexmk or pdflatex):
        build_dir = get_data_dir(data_dir) / "builds" / repo.id
        build_dir.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ)
        extra_path = os.pathsep.join(_EXTRA_BIN_DIRS)
        env["PATH"] = f"{env.get('PATH', '')}{os.pathsep}{extra_path}"

        if latexmk:
            engine = "latexmk"
            cmd = [
                latexmk,
                "-pdf",
                "-interaction=nonstopmode",
                f"-outdir={build_dir}",
                repo.main_tex,
            ]
        else:
            assert pdflatex is not None
            engine = "pdflatex"
            cmd = [
                pdflatex,
                "-interaction=nonstopmode",
                f"-output-directory={build_dir}",
                repo.main_tex,
            ]

        try:
            proc = subprocess.run(
                cmd,
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            stem = Path(repo.main_tex).stem
            built_pdf = build_dir / f"{stem}.pdf"
            built_log = build_dir / f"{stem}.log"
            log_text = (
                built_log.read_text(encoding="utf-8", errors="ignore")
                if built_log.is_file()
                else (proc.stdout + "\n" + proc.stderr)
            )
            overfull_count, overfull_lines, warnings_count, log_tail = parse_latex_log(
                log_text
            )
            pdf_path = str(built_pdf) if built_pdf.is_file() else None
            pages = count_pdf_pages(built_pdf) if built_pdf.is_file() else None

            # Fallback to existing repo PDF if isolated compile couldn't find custom build outputs
            if pdf_path is None:
                existing_pdf, _ = find_existing_artifacts(repo_dir, repo.main_tex)
                if existing_pdf is not None:
                    pdf_path = str(existing_pdf)
                    pages = count_pdf_pages(existing_pdf)

            if pages is None:
                pages = parse_pages_from_log(log_text)

            return CompileReport(
                repo_id=repo.id,
                ok=(proc.returncode == 0 and built_pdf.is_file()),
                engine=engine,
                pdf_path=pdf_path,
                pages=pages,
                overfull_count=overfull_count,
                overfull_lines=overfull_lines,
                warnings_count=warnings_count,
                log_tail=log_tail,
                compiled_at=utc_now_iso(),
            )
        except subprocess.TimeoutExpired:
            return CompileReport(
                repo_id=repo.id,
                ok=False,
                engine=engine,
                pdf_path=None,
                pages=None,
                overfull_count=0,
                overfull_lines=[],
                warnings_count=0,
                log_tail=f"Compilation timed out after {timeout_seconds}s.",
                compiled_at=utc_now_iso(),
            )

    # Read-only / TeX-not-installed fallback: inspect existing PDF & .log artifacts
    existing_pdf, existing_log = find_existing_artifacts(repo_dir, repo.main_tex)
    overfull_count = 0
    overfull_lines: list[str] = []
    warnings_count = 0
    log_tail = ""
    log_text = ""
    if existing_log is not None:
        log_text = existing_log.read_text(encoding="utf-8", errors="ignore")
        overfull_count, overfull_lines, warnings_count, log_tail = parse_latex_log(
            log_text
        )
    else:
        log_tail = (
            "No local LaTeX compiler (latexmk/pdflatex) found and no existing .log file "
            "was detected in repo root, output/pdf/, output/, or build/."
        )

    pages = count_pdf_pages(existing_pdf) if existing_pdf is not None else None
    if pages is None and log_text:
        pages = parse_pages_from_log(log_text)
    return CompileReport(
        repo_id=repo.id,
        ok=(existing_pdf is not None or existing_log is not None),
        engine="existing-artifacts" if (existing_pdf or existing_log) else "none",
        pdf_path=str(existing_pdf) if existing_pdf is not None else None,
        pages=pages,
        overfull_count=overfull_count,
        overfull_lines=overfull_lines,
        warnings_count=warnings_count,
        log_tail=log_tail,
        compiled_at=utc_now_iso(),
    )


def open_local_pdf(pdf_path: str) -> bool:
    """Open a compiled PDF file in the local OS viewer (Preview on macOS)."""
    target = Path(pdf_path).expanduser().resolve()
    if not target.is_file() or target.suffix.lower() != ".pdf":
        return False

    if sys.platform == "darwin":
        subprocess.Popen(["open", str(target)])
        return True
    if sys.platform.startswith("linux"):
        opener = shutil.which("xdg-open")
        if opener:
            subprocess.Popen([opener, str(target)])
            return True
    return False


def find_existing_pdf(
    repo: PaperRepo, last_compile_pdf: str | None = None
) -> Path | None:
    """Resolve the best available compiled PDF path for a repository."""
    if last_compile_pdf:
        candidate = Path(last_compile_pdf).expanduser()
        if candidate.is_file() and candidate.suffix.lower() == ".pdf":
            return candidate
    repo_dir = Path(repo.path).expanduser().resolve()
    existing_pdf, _ = find_existing_artifacts(repo_dir, repo.main_tex)
    return existing_pdf


def _strip_tex_comment(line: str) -> str:
    """Strip unescaped % comments from a single LaTeX source line."""
    idx = 0
    while True:
        pos = line.find("%", idx)
        if pos == -1:
            return line
        # Count preceding backslashes to distinguish \% from %
        bs = 0
        j = pos - 1
        while j >= 0 and line[j] == "\\":
            bs += 1
            j -= 1
        if bs % 2 == 0:
            return line[:pos]
        idx = pos + 1


def _normalize_heading(text: str) -> str:
    """Normalize a LaTeX heading string for resilient comparison against .aux/.toc entries."""
    cleaned = re.sub(r"\\[a-zA-Z]+\*?\{([^}]*)\}", r"\1", text)
    cleaned = re.sub(r"\\[a-zA-Z]+\*?", " ", cleaned)
    cleaned = re.sub(r"[^a-zA-Z0-9]+", " ", cleaned).strip().lower()
    return cleaned


def extract_section_title_for_line(
    file_lines: list[str], line_start: int
) -> str | None:
    """Return the nearest preceding section/subsection heading (or first heading in file)."""
    clamped = max(1, min(line_start, len(file_lines))) if file_lines else 1
    nearest: str | None = None
    first_any: str | None = None

    for idx, raw in enumerate(file_lines, start=1):
        code = _strip_tex_comment(raw)
        match = _HEADING_LINE_RE.search(code)
        if not match:
            continue
        title = re.sub(r"\s+", " ", match.group(1)).strip()
        if not title:
            continue
        if first_any is None:
            first_any = title
        if idx <= clamped:
            nearest = title
    return nearest or first_any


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

    # 1. Try synctex CLI if installed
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

    # 2. Pure-Python .synctex(.gz) fallback
    target_norm = Path(rel_file).as_posix().lstrip("./")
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
        with opener(synctex_file, "rt", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if line.startswith("Input:"):
                    parts = line.split(":", 2)
                    if len(parts) == 3 and parts[1].isdigit():
                        tag = int(parts[1])
                        raw_path = parts[2].strip().replace("\\", "/")
                        norm_path = re.sub(r"/\./", "/", raw_path)
                        if norm_path.endswith("/" + target_norm) or norm_path == target_norm or norm_path == f"./{target_norm}":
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

                if current_page is None:
                    continue
                if not matching_tags and not basename_tags:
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
            text = aux_path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for m in _AUX_NEWLABEL_RE.finditer(text):
            label_pages[m.group(1).strip()] = int(m.group(2))
        for m in _TOC_CONTENTSLINE_RE.finditer(text):
            norm = _normalize_heading(m.group(1))
            if norm:
                toc_entries.append((norm, int(m.group(2))))

    # 1. Check nearest \label{...} at or before line_start (or first label in file)
    clamped = max(1, min(line_start, len(file_lines))) if file_lines else 1
    nearest_label_page: int | None = None
    first_label_page: int | None = None
    for idx, raw in enumerate(file_lines, start=1):
        code = _strip_tex_comment(raw)
        for lm in _LABEL_RE.finditer(code):
            key = lm.group(1).strip()
            if key in label_pages:
                if first_label_page is None:
                    first_label_page = label_pages[key]
                if idx <= clamped:
                    nearest_label_page = label_pages[key]
    if nearest_label_page is not None:
        return nearest_label_page

    # 2. Match section/subsection heading against .aux/.toc contentsline
    if section_title and toc_entries:
        target_norm = _normalize_heading(section_title)
        if target_norm:
            for idx, (norm, page) in enumerate(toc_entries):
                if norm == target_norm or (
                    len(target_norm) >= 4 and (target_norm in norm or norm in target_norm)
                ):
                    # Interpolate within section if next entry has a higher page number
                    if idx + 1 < len(toc_entries) and len(file_lines) > 1:
                        next_page = toc_entries[idx + 1][1]
                        if next_page > page:
                            frac = max(0.0, min(1.0, (line_start - 1) / max(1, len(file_lines) - 1)))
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

    target_norm = Path(rel_file).as_posix().lstrip("./")
    ordered_files: list[str] = []
    main_path = repo_dir / main_tex
    if main_path.is_file():
        try:
            main_text = main_path.read_text(encoding="utf-8", errors="ignore")
            body = main_text.split(r"\begin{document}", 1)[-1]
            for raw_line in body.splitlines():
                code = _strip_tex_comment(raw_line)
                for m in _INPUT_CMD_RE.finditer(code):
                    inc = m.group(1).strip()
                    if not inc:
                        continue
                    cand = Path(inc)
                    if cand.suffix == "":
                        cand = Path(f"{inc}.tex")
                    if (repo_dir / cand).is_file():
                        norm_inc = cand.as_posix().lstrip("./")
                        if norm_inc not in ordered_files:
                            ordered_files.append(norm_inc)
        except OSError:
            pass

    if target_norm in ordered_files:
        weights: list[tuple[str, int]] = []
        total_weight = 0
        for rel in ordered_files:
            try:
                cnt = max(1, len((repo_dir / rel).read_text(encoding="utf-8", errors="ignore").splitlines()))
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

    # Single-file or unlisted .tex fallback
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
                    existing_log.read_text(encoding="utf-8", errors="ignore")
                )
            except OSError:
                pass

    # (a) SyncTeX (CLI or pure-Python .synctex.gz)
    page = _lookup_page_via_synctex(repo_dir, rel_file, line_start, pdf_path)
    if page is not None:
        return max(1, min(total_pages, page)) if total_pages else max(1, page)

    # (b) .aux / .toc labels & section headings
    page = _lookup_page_via_aux_toc(
        repo_dir, file_lines, line_start, section_title, pdf_path
    )
    if page is not None:
        return max(1, min(total_pages, page)) if total_pages else max(1, page)

    # (c) Proportional fallback across main.tex section order
    return _estimate_page_proportional(
        repo_dir=repo_dir,
        main_tex=repo.main_tex,
        rel_file=rel_file,
        line_start=line_start,
        total_file_lines=len(file_lines),
        total_pages=total_pages,
    )


# --- Bidirectional SyncTeX Coordinate Engine (Forward + Inverse, zero TeX Live deps) ---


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
    cached = _SYNCTEX_CACHE.get(cache_key)
    if cached is not None:
        return cached

    unit = 1.0
    magnification = 1000.0
    x_offset = 0.0
    y_offset = 0.0
    inputs: dict[int, str] = {}

    # page -> list of hbox dicts: {x, y, width, height, tag, line, nodes: [(tag, line, x_bp)]}
    pages: dict[int, list[dict[str, Any]]] = {}
    # (tag, line) -> list of (page, box_idx)
    tag_line_index: dict[tuple[int, int], list[tuple[int, int]]] = {}

    current_page: int | None = None
    hbox_stack: list[int] = []  # stack of box indices in pages[current_page]
    scale_bp = 1.0 / 65536.0 * (72.0 / 72.27)

    try:
        opener = gzip.open if synctex_file.suffix == ".gz" else open
        with opener(synctex_file, "rt", encoding="utf-8", errors="ignore") as fh:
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
                        scale_bp = unit * (magnification / 1000.0) / 65536.0 * (72.0 / 72.27)
                    except ValueError:
                        pass
                    continue
                if line.startswith("Magnification:"):
                    try:
                        magnification = float(line.split(":", 1)[1].strip())
                        scale_bp = unit * (magnification / 1000.0) / 65536.0 * (72.0 / 72.27)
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

                    # Only index plausible text-line / inline boxes (ignore zero-size or full-page wrappers)
                    is_line_box = w_bp >= 4.0 and 3.0 <= h_bp <= 60.0 and x_bp >= -5.0 and y_bp >= -5.0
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
                        tag_line_index.setdefault((tag, ln), []).append((current_page, box_idx))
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
                    # Associate inline word/kern/glue node with innermost valid enclosing hbox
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
    except OSError:
        return None

    parsed = {
        "inputs": inputs,
        "pages": pages,
        "tag_line_index": tag_line_index,
    }
    # Keep cache bounded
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
        # Filter out TeX distribution/style/class files outside the paper repo
        suffix = Path(raw_path).suffix.lower()
        if suffix in (".sty", ".cls", ".def", ".cfg", ".clo", ".fd", ".aux", ".out", ".bbl"):
            continue
        p = Path(raw_path)
        rel_candidate: Path | None = None
        if p.is_absolute():
            try:
                rel_candidate = p.resolve().relative_to(repo_root)
            except ValueError:
                # Fallback for PDFs compiled on another machine/container with same repo folder name
                parts = raw_path.split("/")
                if repo_name in parts:
                    idx = len(parts) - 1 - parts[::-1].index(repo_name)
                    tail = "/".join(parts[idx + 1 :]).lstrip("./")
                    if tail and (repo_root / tail).is_file():
                        rel_candidate = Path(tail)
        else:
            cleaned = raw_path.lstrip("./")
            if cleaned and (repo_root / cleaned).is_file():
                rel_candidate = Path(cleaned)

        if rel_candidate is not None and (repo_root / rel_candidate).is_file():
            resolved_map[tag] = rel_candidate.as_posix()
    return resolved_map


def _merge_column_boxes(raw_boxes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge vertically adjacent boxes within the same page & column without crossing column gutters."""
    if not raw_boxes:
        return []

    # Deduplicate identical boxes first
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

    # Group by page, then merge boxes on the same horizontal band / column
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

            # Skip boxes completely contained inside an existing merged box (e.g. inline citation boxes)
            contained = (
                prev["x"] - 1.5 <= box["x"]
                and b_right <= p_right + 1.5
                and prev["y"] - 1.5 <= box["y"]
                and b_bottom <= p_bottom + 1.5
            )
            if contained:
                did_merge = True
                break

            # Horizontal overlap / column consistency check (prevents bridging across two-column gutter!)
            overlap_x = min(p_right, b_right) - max(prev["x"], box["x"])
            min_w = max(1.0, min(prev["width"], box["width"]))
            same_col_band = (
                overlap_x >= 0.35 * min_w
                and abs(prev["x"] - box["x"]) <= 45.0
                and max(p_right, b_right) - min(prev["x"], box["x"]) <= max(prev["width"], box["width"]) + 45.0
            )
            # Same rendered line (horizontal neighbors within same column, gap <= 18pt)
            same_line_band = (
                abs(prev["y"] - box["y"]) <= 4.0
                and abs(prev["height"] - box["height"]) <= 6.0
                and max(prev["x"], box["x"]) - min(p_right, b_right) <= 18.0
            )
            # Vertically adjacent lines in same column (gap <= 6pt)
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
    tag_line_index: dict[tuple[int, int], list[tuple[int, int]]] = parsed["tag_line_index"]

    target_norm = Path(rel_file).as_posix().lstrip("./")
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
        matching_tags = {t for t, rel in repo_tags.items() if Path(rel).name == target_name}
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

    raw_boxes = _collect_range(l_start, l_end)
    if not raw_boxes:
        # ±2 line fallback if target line contains only comments/macros/vertical glue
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

        # Tier 0: direct hit (within 4pt padding); Tier 1: nearby within 30pt
        tier = 0 if (dx <= 4.0 and dy <= 4.0) else 1
        area = box["width"] * box["height"]
        score = (tier, dist, area)
        if best_score is None or score < best_score:
            best_score = score
            best_box = box

    if best_box is None:
        return empty

    # Pick the repo-local node inside best_box closest horizontally to x_pt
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

    all_lines = target_path.read_text(encoding="utf-8", errors="ignore").splitlines()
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
