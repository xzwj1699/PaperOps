"""Clean Submission / arXiv Zip Exporter with safe in-memory LaTeX comment stripping."""

from __future__ import annotations

import io
from pathlib import Path
import re
from typing import Any
import zipfile


ARXIV_LIMIT_BYTES = 52_428_800  # 50 MiB

_BUILD_ARTIFACT_EXTS: frozenset[str] = frozenset(
    {
        ".aux",
        ".log",
        ".out",
        ".toc",
        ".lof",
        ".lot",
        ".fls",
        ".fdb_latexmk",
        ".synctex",
        ".blg",
        ".nav",
        ".snm",
        ".vrb",
        ".dvi",
        ".ps",
        ".bcf",
        ".run.xml",
        ".bak",
        ".tmp",
    }
)
_BUILD_DIR_NAMES: frozenset[str] = frozenset({"build", "output", "out", "__pycache__"})
_VCS_META_NAMES: frozenset[str] = frozenset(
    {".git", ".paperops", ".DS_Store", ".gitignore", ".gitattributes", ".github"}
)
_IMAGE_EXTS: tuple[str, ...] = (".pdf", ".png", ".jpg", ".jpeg", ".eps", ".svg", ".webp", ".gif")

_INPUT_CMD_RE = re.compile(
    r"\\(?:input|include|subfile)\s*\{([^{}]+)\}"
)
_DOC_CLASS_RE = re.compile(
    r"\\documentclass(?:\[[^\]]*\])?\s*\{([^{}]+)\}"
)
_USE_PKG_RE = re.compile(
    r"\\usepackage(?:\[[^\]]*\])?\s*\{([^{}]+)\}"
)
_BIB_STYLE_RE = re.compile(
    r"\\bibliographystyle\s*\{([^{}]+)\}"
)
_BIB_CMD_RE = re.compile(
    r"\\bibliography\s*\{([^{}]+)\}"
)
_ADD_BIB_RE = re.compile(
    r"\\addbibresource(?:\[[^\]]*\])?\s*\{([^{}]+)\}"
)
_GRAPHIC_CMD_RE = re.compile(
    r"\\(?:includegraphics|includepdf)\*?(?:\[[^\]]*\])?\s*\{([^{}]+)\}"
)
_LST_INPUT_RE = re.compile(
    r"\\lstinputlisting(?:\[[^\]]*\])?\s*\{([^{}]+)\}"
)
_GRAPHICSPATH_RE = re.compile(r"\\graphicspath\s*\{((?:\{[^{}]*\}\s*)+)\}")
_GRAPHICSPATH_ITEM_RE = re.compile(r"\{([^{}]+)\}")

_VERBATIM_BEGIN_RE = re.compile(
    r"\\begin\{(verbatim\*?|lstlisting|minted)\}"
)
_VERBATIM_END_TEMPLATE = r"\\end\{{{env}\}}"


def _strip_line_comments_for_parse(text: str) -> str:
    """Strip unescaped % comments for dependency parsing."""
    out: list[str] = []
    for line in text.splitlines():
        idx = _find_comment_start(line)
        out.append(line if idx is None else line[:idx])
    return "\n".join(out)


def _find_comment_start(line: str) -> int | None:
    """Return index of first unescaped % outside \\verb|...| on a single line, or None."""
    n = len(line)
    i = 0
    while i < n:
        ch = line[i]
        if ch == "\\":
            # Handle inline \verb<delim>...<delim>
            if line.startswith("\\verb", i):
                j = i + 5
                if j < n and line[j] == "*":
                    j += 1
                if j < n and not line[j].isalpha():
                    delim = line[j]
                    end_d = line.find(delim, j + 1)
                    if end_d != -1:
                        i = end_d + 1
                        continue
            i += 2
            continue
        if ch == "%":
            return i
        i += 1
    return None


def strip_latex_comments(text: str) -> str:
    """Safely strip LaTeX % comments in-memory without breaking \\%, verbatim blocks, or TeX spacing.

    Rules:
    - Preserve verbatim / verbatim* / lstlisting / minted environments untouched.
    - Preserve escaped \\% and % inside \\verb|...|.
    - Drop full-line comments (lines where % is the first non-whitespace char).
    - Strip inline comment text; if % immediately follows non-whitespace, keep a bare `%`
      at line end so TeX does not introduce an unwanted space token.
    """
    lines = text.splitlines(keepends=True)
    result: list[str] = []
    in_verbatim_env: str | None = None
    end_re: re.Pattern[str] | None = None

    for raw_line in lines:
        if in_verbatim_env is not None:
            result.append(raw_line)
            if end_re is not None and end_re.search(raw_line):
                in_verbatim_env = None
                end_re = None
            continue

        # Detect line ending
        if raw_line.endswith("\r\n"):
            body, eol = raw_line[:-2], "\r\n"
        elif raw_line.endswith("\n"):
            body, eol = raw_line[:-1], "\n"
        else:
            body, eol = raw_line, ""

        # Check verbatim start before stripping comments
        cidx = _find_comment_start(body)
        code_part = body if cidx is None else body[:cidx]

        bm = _VERBATIM_BEGIN_RE.search(code_part)
        if bm:
            env_name = bm.group(1)
            candidate_end = re.compile(
                _VERBATIM_END_TEMPLATE.format(env=re.escape(env_name))
            )
            if not candidate_end.search(body[bm.end() :]):
                in_verbatim_env = env_name
                end_re = candidate_end
            result.append(raw_line)
            continue

        if cidx is None:
            result.append(raw_line)
            continue

        # Full-line comment: drop entirely
        if body[:cidx].strip() == "":
            continue

        # Inline comment: keep bare '%' if immediately preceded by non-whitespace
        if cidx > 0 and not body[cidx - 1].isspace():
            result.append(body[:cidx] + "%" + eol)
        else:
            result.append(body[:cidx].rstrip(" \t") + eol)

    return "".join(result)


def _resolve_under_repo(repo_root: Path, rel_candidate: str) -> str | None:
    cleaned = rel_candidate.strip().strip('"').strip("'")
    if not cleaned or cleaned.startswith("/") or cleaned.startswith("\\"):
        return None
    try:
        target = (repo_root / cleaned).resolve()
        rel = target.relative_to(repo_root).as_posix()
    except ValueError:
        return None
    if target.is_file():
        return rel
    return None


def _resolve_tex_include(
    repo_root: Path, current_dir: Path, raw_ref: str
) -> str | None:
    ref = raw_ref.strip().strip('"').strip("'")
    if not ref or ref.startswith("/") or "\\" in ref:
        return None
    candidates = [ref]
    if not ref.lower().endswith(".tex"):
        candidates.append(f"{ref}.tex")
    for cand in candidates:
        # Try relative to repo root first (standard LaTeX \input behavior), then relative to current file dir
        hit = _resolve_under_repo(repo_root, cand)
        if hit:
            return hit
        if current_dir != repo_root:
            try:
                rel_from_cur = (current_dir / cand).resolve().relative_to(repo_root).as_posix()
                hit2 = _resolve_under_repo(repo_root, rel_from_cur)
                if hit2:
                    return hit2
            except ValueError:
                pass
    return None


def _resolve_graphic(
    repo_root: Path,
    raw_ref: str,
    graphics_paths: list[str],
) -> str | None:
    ref = raw_ref.strip().strip('"').strip("'")
    if not ref or ref.startswith("/"):
        return None
    prefixes = [""] + [p.rstrip("/") + "/" for p in graphics_paths if p.strip()]
    has_ext = bool(Path(ref).suffix)
    for pref in prefixes:
        base = f"{pref}{ref}" if pref else ref
        hit = _resolve_under_repo(repo_root, base)
        if hit:
            return hit
        if not has_ext:
            for ext in _IMAGE_EXTS:
                hit2 = _resolve_under_repo(repo_root, f"{base}{ext}")
                if hit2:
                    return hit2
    return None


def _categorize_included(rel_path: str) -> str:
    ext = Path(rel_path).suffix.lower()
    if ext == ".tex":
        return "tex"
    if ext == ".bib":
        return "bib"
    if ext == ".bbl":
        return "bbl"
    if ext in (".cls", ".sty", ".bst", ".def", ".cfg"):
        return "style"
    if ext in _IMAGE_EXTS:
        return "figure"
    return "other"


def _is_build_artifact(rel_path: str) -> bool:
    p = Path(rel_path)
    parts = p.parts
    if any(part in _BUILD_DIR_NAMES for part in parts[:-1]):
        return True
    name_low = p.name.lower()
    if name_low.endswith(".synctex.gz") or name_low.endswith(".run.xml"):
        return True
    return p.suffix.lower() in _BUILD_ARTIFACT_EXTS


def _safe_archive_name(repo_name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", repo_name.strip()).strip("-.")
    return cleaned or "paper"


def preview_submission_export(
    repo_path: Path | str,
    main_tex: str = "main.tex",
    strip_comments: bool = False,
    include_bbl: bool = True,
) -> dict[str, Any]:
    """Discover all files required for a clean arXiv/conference submission package."""
    repo_root = Path(repo_path).expanduser().resolve()
    main_rel = _resolve_under_repo(repo_root, main_tex) or main_tex

    included_set: set[str] = set()
    warnings: list[str] = []
    graphics_paths: list[str] = []
    visited_tex: set[str] = set()
    tex_queue: list[str] = []

    if _resolve_under_repo(repo_root, main_rel):
        included_set.add(main_rel)
        tex_queue.append(main_rel)
    else:
        warnings.append(f"未找到主文件 {main_tex}")

    # Pass 1: discover all reachable .tex files & graphicspath declarations first
    raw_graphic_refs: list[tuple[str, str]] = []
    raw_bib_refs: list[str] = []
    raw_style_refs: list[tuple[str, str]] = []
    raw_lst_refs: list[str] = []

    while tex_queue:
        cur_rel = tex_queue.pop(0)
        if cur_rel in visited_tex:
            continue
        visited_tex.add(cur_rel)
        cur_path = repo_root / cur_rel
        try:
            text = cur_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        code = _strip_line_comments_for_parse(text)

        for gm in _GRAPHICSPATH_RE.finditer(code):
            for item in _GRAPHICSPATH_ITEM_RE.findall(gm.group(1)):
                p = item.strip()
                if p and p not in graphics_paths:
                    graphics_paths.append(p)

        for m in _INPUT_CMD_RE.finditer(code):
            resolved = _resolve_tex_include(repo_root, cur_path.parent, m.group(1))
            if resolved:
                included_set.add(resolved)
                if resolved not in visited_tex:
                    tex_queue.append(resolved)
            else:
                ref_name = m.group(1).strip()
                if ref_name and "\\" not in ref_name:
                    warnings.append(f"未找到引用的 TeX 文件: {ref_name}（位于 {cur_rel}）")

        for m in _DOC_CLASS_RE.finditer(code):
            raw_style_refs.append((m.group(1).strip(), ".cls"))

        for m in _USE_PKG_RE.finditer(code):
            for pkg in m.group(1).split(","):
                if pkg.strip():
                    raw_style_refs.append((pkg.strip(), ".sty"))

        for m in _BIB_STYLE_RE.finditer(code):
            if m.group(1).strip():
                raw_style_refs.append((m.group(1).strip(), ".bst"))

        for m in _BIB_CMD_RE.finditer(code):
            for b in m.group(1).split(","):
                if b.strip():
                    raw_bib_refs.append(b.strip())

        for m in _ADD_BIB_RE.finditer(code):
            if m.group(1).strip():
                raw_bib_refs.append(m.group(1).strip())

        for m in _GRAPHIC_CMD_RE.finditer(code):
            ref = m.group(1).strip()
            if ref and "\\" not in ref:
                raw_graphic_refs.append((cur_rel, ref))

        for m in _LST_INPUT_RE.finditer(code):
            ref = m.group(1).strip()
            if ref and "\\" not in ref:
                raw_lst_refs.append(ref)

    # Pass 2: resolve local styles, bibs, graphics, and listings
    for name, ext in raw_style_refs:
        cand = name if name.lower().endswith(ext) else f"{name}{ext}"
        hit = _resolve_under_repo(repo_root, cand)
        if hit:
            included_set.add(hit)

    for bref in raw_bib_refs:
        cand = bref if bref.lower().endswith(".bib") else f"{bref}.bib"
        hit = _resolve_under_repo(repo_root, cand)
        if hit:
            included_set.add(hit)

    seen_missing_gfx: set[str] = set()
    for src_file, gref in raw_graphic_refs:
        hit = _resolve_graphic(repo_root, gref, graphics_paths)
        if hit:
            included_set.add(hit)
        elif gref not in seen_missing_gfx:
            seen_missing_gfx.add(gref)
            warnings.append(f"未找到引用的图表资源: {gref}（位于 {src_file}）")

    for lref in raw_lst_refs:
        hit = _resolve_under_repo(repo_root, lref)
        if hit:
            included_set.add(hit)

    # Optional .bbl file for arXiv (check root first, then common build output directories)
    main_stem = Path(main_rel).stem
    bbl_rel: str | None = None
    for bbl_cand in (
        f"{main_stem}.bbl",
        f"output/pdf/{main_stem}.bbl",
        f"output/{main_stem}.bbl",
        f"build/{main_stem}.bbl",
    ):
        hit = _resolve_under_repo(repo_root, bbl_cand)
        if hit:
            bbl_rel = hit
            break
    if include_bbl:
        if bbl_rel:
            included_set.add(bbl_rel)
        elif raw_bib_refs:
            warnings.append(
                f"未找到 {main_stem}.bbl（提交 arXiv 时通常需要该编译产物，可先点击编译生成）"
            )

    # Walk repository to build included_files & excluded_files with explicit reasons
    main_pdf_name = f"{main_stem}.pdf"
    included_files: list[dict[str, Any]] = []
    excluded_files: list[dict[str, Any]] = []
    total_bytes = 0

    for rel in sorted(included_set):
        fpath = repo_root / rel
        try:
            size = fpath.stat().st_size
            if strip_comments and rel.lower().endswith(".tex"):
                stripped_bytes = strip_latex_comments(
                    fpath.read_text(encoding="utf-8", errors="replace")
                ).encode("utf-8")
                size = len(stripped_bytes)
        except OSError:
            continue
        total_bytes += size
        included_files.append(
            {
                "path": rel,
                "size": size,
                "category": _categorize_included(rel),
            }
        )

    for path in sorted(repo_root.rglob("*")):
        rel_obj = path.relative_to(repo_root)
        parts = rel_obj.parts
        # Never walk inside .git object store (list top-level .git marker only once if desired)
        if ".git" in parts:
            continue
        if not path.is_file():
            continue
        rel_posix = rel_obj.as_posix()
        if rel_posix in included_set:
            continue
        try:
            size = path.stat().st_size
        except OSError:
            size = 0

        if any(part in _VCS_META_NAMES or part.startswith(".") for part in parts):
            reason = "vcs_or_meta"
        elif (len(parts) == 1 and path.name == main_pdf_name) or (
            any(part in _BUILD_DIR_NAMES for part in parts[:-1])
            and path.suffix.lower() == ".pdf"
        ):
            reason = "output_pdf"
        elif _is_build_artifact(rel_posix):
            reason = "build_artifact"
        else:
            reason = "unreferenced_asset"

        excluded_files.append(
            {
                "path": rel_posix,
                "size": size,
                "reason": reason,
            }
        )

    if total_bytes > ARXIV_LIMIT_BYTES:
        mb = total_bytes / (1024 * 1024)
        warnings.append(f"导出包预估大小 {mb:.1f} MB，已超过 arXiv 50 MB 上限")

    return {
        "main_tex": main_rel,
        "included_files": included_files,
        "excluded_files": excluded_files,
        "warnings": warnings,
        "total_bytes": total_bytes,
        "arxiv_limit_bytes": ARXIV_LIMIT_BYTES,
    }


def build_submission_zip(
    repo_path: Path | str,
    repo_name: str,
    main_tex: str = "main.tex",
    strip_comments: bool = False,
    include_bbl: bool = True,
    exclude_paths: list[str] | None = None,
    extra_include_paths: list[str] | None = None,
) -> tuple[bytes, str]:
    """Build an in-memory clean ZIP_DEFLATED archive (never modifies disk files)."""
    repo_root = Path(repo_path).expanduser().resolve()
    preview = preview_submission_export(
        repo_path=repo_root,
        main_tex=main_tex,
        strip_comments=strip_comments,
        include_bbl=include_bbl,
    )

    exclude_set = {p.strip().lstrip("./") for p in (exclude_paths or []) if p.strip()}
    final_paths: list[str] = [
        item["path"]
        for item in preview["included_files"]
        if item["path"] not in exclude_set
    ]
    seen = set(final_paths)

    for raw_extra in extra_include_paths or []:
        cleaned = raw_extra.strip()
        if not cleaned or cleaned.startswith("/") or cleaned.startswith("\\"):
            raise ValueError(f"Invalid extra_include_paths entry: {raw_extra}")
        if ".git" in Path(cleaned).parts or ".." in Path(cleaned).parts:
            raise ValueError(f"Disallowed extra_include_paths entry: {raw_extra}")
        resolved = _resolve_under_repo(repo_root, cleaned)
        if resolved is None:
            raise ValueError(f"Extra file not found inside repository: {raw_extra}")
        if resolved not in seen and resolved not in exclude_set:
            seen.add(resolved)
            final_paths.append(resolved)

    main_stem = Path(preview["main_tex"]).stem
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel in sorted(final_paths):
            fpath = (repo_root / rel).resolve()
            fpath.relative_to(repo_root)
            if not fpath.is_file():
                continue
            # Place compiled <main_stem>.bbl from output/build dir at archive root for arXiv compatibility
            arcname = (
                f"{main_stem}.bbl"
                if rel.endswith(f"/{main_stem}.bbl")
                else rel
            )
            if strip_comments and rel.lower().endswith(".tex"):
                raw_text = fpath.read_text(encoding="utf-8", errors="replace")
                cleaned_text = strip_latex_comments(raw_text)
                zf.writestr(arcname, cleaned_text.encode("utf-8"))
            else:
                zf.write(fpath, arcname=arcname)

    filename = f"{_safe_archive_name(repo_name)}-submission.zip"
    return buf.getvalue(), filename
