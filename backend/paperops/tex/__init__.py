"""Modular LaTeX engine subpackage (toolchain, SyncTeX, symbols/outline, diagnostics)."""

from __future__ import annotations

from .diagnostics import (
    parse_compile_diagnostics,
    parse_latex_log,
    parse_pages_from_log,
)
from .symbols import (
    extract_document_outline,
    extract_repo_symbols,
    extract_section_title_for_line,
    normalize_heading,
    strip_tex_comment,
)
from .synctex import (
    estimate_pdf_page,
    pdf_box_to_tex,
    pdf_box_to_tex_range,
    pdf_point_to_tex,
    pdf_to_tex_location,
    tex_to_pdf_boxes,
)
from .toolchain import (
    _EXTRA_BIN_DIRS,
    _SYSTEM_TEX_DIRS,
    compile_latex,
    compile_paper,
    compile_repo,
    count_pdf_pages,
    discover_tex_environment,
    find_binary,
    find_existing_artifacts,
    find_existing_pdf,
    get_tex_install_command,
    inspect_tex_environment,
    open_local_pdf,
)

__all__ = [
    "_EXTRA_BIN_DIRS",
    "_SYSTEM_TEX_DIRS",
    "compile_latex",
    "compile_paper",
    "compile_repo",
    "count_pdf_pages",
    "discover_tex_environment",
    "estimate_pdf_page",
    "extract_document_outline",
    "extract_repo_symbols",
    "extract_section_title_for_line",
    "find_binary",
    "find_existing_artifacts",
    "find_existing_pdf",
    "get_tex_install_command",
    "inspect_tex_environment",
    "normalize_heading",
    "open_local_pdf",
    "parse_compile_diagnostics",
    "parse_latex_log",
    "parse_pages_from_log",
    "pdf_box_to_tex",
    "pdf_box_to_tex_range",
    "pdf_point_to_tex",
    "pdf_to_tex_location",
    "strip_tex_comment",
    "tex_to_pdf_boxes",
]
