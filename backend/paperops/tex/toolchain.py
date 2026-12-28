"""TeX toolchain discovery, LaTeX compilation, PDF page counting, and artifact lookup."""

from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from typing import Any
import zlib

from ..models import CompileDiagnostic, CompileReport, PaperRepo, utc_now_iso
from ..rules import get_data_dir
from .diagnostics import (
    parse_compile_diagnostics,
    parse_latex_log,
    parse_pages_from_log,
)


_SYSTEM_TEX_DIRS = [
    "/Library/TeX/texbin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/texbin",
]
_DEFAULT_SYSTEM_TEX_DIRS = _SYSTEM_TEX_DIRS
_EXTRA_BIN_DIRS = _SYSTEM_TEX_DIRS
_TEX_ENGINE_NAMES = ("latexmk", "tectonic", "pdflatex", "xelatex", "lualatex", "bibtex", "docker")

_PDFINFO_PAGES_RE = re.compile(r"^Pages:\s*(\d+)", re.MULTILINE)
_PDF_COUNT_RE = re.compile(rb"/Type\s*/Pages\b[^>]*?/Count\s+(\d+)")
_PDF_COUNT_REV_RE = re.compile(rb"/Count\s+(\d+)\b[^>]*?/Type\s*/Pages\b")
_PDF_PAGE_RE = re.compile(rb"/Type\s*/Page(?!s)\b")
_PDF_STREAM_RE = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.DOTALL)


def _home_tinytex_dirs() -> list[Path]:
    home = Path.home()
    return [
        home / ".tinytex" / "TinyTeX" / "bin" / "universal-darwin",
        home / ".tinytex" / "TinyTeX" / "bin" / "x86_64-linux",
        home / ".tinytex" / "TinyTeX" / "bin" / "aarch64-linux",
        home / "Library" / "TinyTeX" / "bin" / "universal-darwin",
    ]


def _effective_system_tex_dirs() -> list[str]:
    """Return system TeX search dirs, honoring monkeypatches on either toolchain or legacy latex_compiler."""
    if _SYSTEM_TEX_DIRS is not _DEFAULT_SYSTEM_TEX_DIRS:
        return list(_SYSTEM_TEX_DIRS)
    shim = sys.modules.get("paperops.latex_compiler")
    if shim is not None and hasattr(shim, "_SYSTEM_TEX_DIRS"):
        shim_dirs = getattr(shim, "_SYSTEM_TEX_DIRS")
        if shim_dirs is not _DEFAULT_SYSTEM_TEX_DIRS:
            return list(shim_dirs)
    return list(_SYSTEM_TEX_DIRS)


def _contract_home_path(path_value: str | Path | None) -> str | None:
    """Replace the local user home prefix with '~' so API responses never expose usernames."""
    if path_value is None:
        return None
    raw = str(path_value)
    home_str = str(Path.home())
    if raw == home_str:
        return "~"
    if raw.startswith(home_str + os.sep) or raw.startswith(home_str + "/"):
        return "~" + raw[len(home_str) :]
    return raw


def _search_dirs(extra_search_dirs: list[str | Path] | None = None) -> list[Path]:
    dirs: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path) -> None:
        s = str(p)
        if s and s not in seen:
            seen.add(s)
            dirs.append(p)

    for raw in os.environ.get("PATH", "").split(os.pathsep):
        if raw.strip():
            _add(Path(raw).expanduser())

    if extra_search_dirs is not None:
        for raw in extra_search_dirs:
            _add(Path(raw).expanduser())
    else:
        for p in _home_tinytex_dirs():
            _add(p)
        for raw in _effective_system_tex_dirs():
            _add(Path(raw))

    return dirs


def find_binary(
    name: str, extra_search_dirs: list[str | Path] | None = None
) -> str | None:
    """Locate a TeX/PDF binary across PATH, ~/.tinytex, and standard macOS/Homebrew TeX paths."""
    for directory in _search_dirs(extra_search_dirs):
        candidate = directory / name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def _discover_tex_raw(
    extra_search_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    engines_raw: dict[str, str | None] = {}
    found_dirs: list[str] = []
    seen_dirs: set[str] = set()

    for eng in _TEX_ENGINE_NAMES:
        found = find_binary(eng, extra_search_dirs=extra_search_dirs)
        engines_raw[eng] = found
        if found and eng != "docker":
            parent = str(Path(found).parent)
            if parent not in seen_dirs:
                seen_dirs.add(parent)
                found_dirs.append(parent)

    tinytex_detected = any(
        (p is not None and "tinytex" in p.lower()) for p in engines_raw.values()
    )
    if not tinytex_detected and extra_search_dirs is None:
        for tdir in _home_tinytex_dirs():
            if tdir.is_dir() and any(
                (tdir / b).is_file() for b in ("pdflatex", "xelatex", "tlmgr")
            ):
                tinytex_detected = True
                if str(tdir) not in seen_dirs:
                    seen_dirs.add(str(tdir))
                    found_dirs.append(str(tdir))
                break

    if engines_raw["latexmk"]:
        preferred = "latexmk"
    elif engines_raw["tectonic"]:
        preferred = "tectonic"
    elif engines_raw["pdflatex"]:
        preferred = "pdflatex"
    elif engines_raw["xelatex"]:
        preferred = "xelatex"
    else:
        preferred = "none"

    return {
        "available": preferred != "none",
        "preferred_engine": preferred,
        "tinytex_detected": tinytex_detected,
        "docker_available": bool(engines_raw["docker"]),
        "engines_raw": engines_raw,
        "extra_bin_dirs_raw": found_dirs,
    }


def get_tex_install_command(engine: str) -> str:
    """Return the official installation command for lightweight TeX engines (tectonic | tinytex)."""
    if engine == "tectonic":
        if sys.platform == "darwin" and find_binary("brew"):
            return "brew install tectonic"
        return "curl --proto '=https' --tlsv1.2 -fsSL https://drop-sh.fullyjustified.net | sh"
    if engine == "tinytex":
        return 'curl -sL "https://yihui.org/tinytex/install-bin-unix.sh" | sh'
    raise ValueError(f"Unsupported engine for install: {engine}")


def discover_tex_environment(
    extra_search_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Discover local TeX compilers with ~-contracted paths and actionable install hints."""
    raw = _discover_tex_raw(extra_search_dirs=extra_search_dirs)
    engines_safe = {
        k: _contract_home_path(v) for k, v in raw["engines_raw"].items()
    }
    extra_dirs_safe = [
        _contract_home_path(d) or d for d in raw["extra_bin_dirs_raw"]
    ]
    install_hints = [
        {
            "engine": "tectonic",
            "size": "~30 MB",
            "command": "paperops tex install --engine tectonic",
            "direct_command": get_tex_install_command("tectonic"),
            "note": "Fastest single-binary Rust TeX engine; auto-downloads missing .sty packages on demand.",
        },
        {
            "engine": "tinytex",
            "size": "~150 MB",
            "command": "paperops tex install --engine tinytex",
            "direct_command": get_tex_install_command("tinytex"),
            "note": "Minimal TeX Live distribution; 100% compatible with OSDI/ACM/IEEE/NeurIPS .cls templates.",
        },
        {
            "engine": "zero-install",
            "size": "0 MB",
            "command": "Drop externally compiled .pdf (+ optional .synctex.gz) into your paper repo",
            "direct_command": "",
            "note": "Full PDF.js Split-Pane Preview, SyncTeX highlights, Plan A/B PR diffs, and 0-token audits work without local LaTeX.",
        },
    ]
    return {
        "available": raw["available"],
        "preferred_engine": raw["preferred_engine"],
        "tinytex_detected": raw["tinytex_detected"],
        "docker_available": raw["docker_available"],
        "engines": engines_safe,
        "extra_bin_dirs": extra_dirs_safe,
        "install_hints": install_hints,
    }


inspect_tex_environment = discover_tex_environment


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


def _makefile_looks_like_latex(repo_dir: Path) -> bool:
    makefile = repo_dir / "Makefile"
    if not makefile.is_file():
        return False
    try:
        text = makefile.read_text(encoding="utf-8", errors="replace").lower()
    except OSError:
        return False
    return any(
        tok in text
        for tok in ("pdflatex", "latexmk", "xelatex", "tectonic", "lualatex", ".tex")
    )


def _ensure_makefile_synctex(
    repo_dir: Path,
    main_tex: str,
    pdf_found: Path,
    engines_raw: dict[str, str | None],
    env: dict[str, str],
    timeout_seconds: int = 45,
) -> tuple[bool, str]:
    """Run a safe, non-destructive secondary SyncTeX pass after Makefile builds if .synctex.gz is missing or stale."""
    from .synctex import find_synctex_file

    existing_synctex = find_synctex_file(
        repo_dir, main_tex=main_tex, pdf_path=pdf_found
    )
    try:
        pdf_mtime = pdf_found.stat().st_mtime
        if existing_synctex is not None and existing_synctex.stat().st_mtime >= (
            pdf_mtime - 2.0
        ):
            return True, "up_to_date"
    except OSError:
        pass

    main_tex_path = repo_dir / main_tex
    if not main_tex_path.is_file():
        return False, "skipped:missing_main_tex"

    makefile_text = ""
    makefile_path = repo_dir / "Makefile"
    if makefile_path.is_file():
        try:
            makefile_text = makefile_path.read_text(
                encoding="utf-8", errors="replace"
            ).lower()
        except OSError:
            makefile_text = ""

    pdf_dir = pdf_found.parent.resolve()
    use_outdir = pdf_dir != repo_dir.resolve()
    pass_timeout = max(5, min(45, int(timeout_seconds)))

    cmd: list[str] | None = None
    fallback_cmd: list[str] | None = None
    engine_label = ""

    if "tectonic" in makefile_text and engines_raw.get("tectonic"):
        tec = engines_raw["tectonic"]
        assert tec is not None
        engine_label = "tectonic"
        cmd = [tec, "-X", "compile", main_tex, "--synctex", "--keep-logs"]
        fallback_cmd = [tec, "--synctex", "--keep-logs", main_tex]
        if use_outdir:
            cmd.extend(["--outdir", str(pdf_dir)])
            fallback_cmd.extend(["--outdir", str(pdf_dir)])
    elif "xelatex" in makefile_text and engines_raw.get("xelatex"):
        xe = engines_raw["xelatex"]
        assert xe is not None
        engine_label = "xelatex"
        cmd = [xe, "-no-shell-escape", "-synctex=1", "-interaction=nonstopmode"]
        if use_outdir:
            cmd.append(f"-output-directory={pdf_dir}")
        cmd.append(main_tex)
    elif engines_raw.get("pdflatex"):
        pdf_bin = engines_raw["pdflatex"]
        assert pdf_bin is not None
        engine_label = "pdflatex"
        cmd = [pdf_bin, "-no-shell-escape", "-synctex=1", "-interaction=nonstopmode"]
        if use_outdir:
            cmd.append(f"-output-directory={pdf_dir}")
        cmd.append(main_tex)
    elif engines_raw.get("tectonic"):
        tec = engines_raw["tectonic"]
        assert tec is not None
        engine_label = "tectonic"
        cmd = [tec, "-X", "compile", main_tex, "--synctex", "--keep-logs"]
        fallback_cmd = [tec, "--synctex", "--keep-logs", main_tex]
        if use_outdir:
            cmd.extend(["--outdir", str(pdf_dir)])
            fallback_cmd.extend(["--outdir", str(pdf_dir)])
    elif engines_raw.get("xelatex"):
        xe = engines_raw["xelatex"]
        assert xe is not None
        engine_label = "xelatex"
        cmd = [xe, "-no-shell-escape", "-synctex=1", "-interaction=nonstopmode"]
        if use_outdir:
            cmd.append(f"-output-directory={pdf_dir}")
        cmd.append(main_tex)

    if cmd is None:
        return False, "skipped:no_local_engine"

    try:
        proc = subprocess.run(
            cmd,
            cwd=str(repo_dir),
            env=env,
            capture_output=True,
            text=True,
            timeout=pass_timeout,
            check=False,
        )
        generated = find_synctex_file(repo_dir, main_tex=main_tex, pdf_path=pdf_found)
        if generated is None and fallback_cmd is not None and proc.returncode != 0:
            subprocess.run(
                fallback_cmd,
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=pass_timeout,
                check=False,
            )
            generated = find_synctex_file(
                repo_dir, main_tex=main_tex, pdf_path=pdf_found
            )
        if generated is not None:
            return True, f"generated:{engine_label}"
        return False, f"skipped:{engine_label}_no_synctex"
    except (OSError, subprocess.TimeoutExpired):
        return False, f"skipped:{engine_label}_error"


_SENSITIVE_ENV_PREFIXES: tuple[str, ...] = (
    "PAPEROPS_",
    "OPENAI_",
    "ANTHROPIC_",
    "GEMINI_",
    "GOOGLE_API",
    "AWS_",
    "AZURE_",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "HF_TOKEN",
    "SSH_",
)


def _augmented_tex_env(
    extra_bin_dirs_raw: list[str], *, sandboxed: bool = False
) -> dict[str, str]:
    env = dict(os.environ)
    if sandboxed:
        for k in list(env.keys()):
            upper = k.upper()
            if any(upper.startswith(pref) for pref in _SENSITIVE_ENV_PREFIXES) or (
                "SECRET" in upper or "TOKEN" in upper or "API_KEY" in upper or "PASSWORD" in upper
            ):
                env.pop(k, None)
    existing = env.get("PATH", "")
    parts: list[str] = []
    seen: set[str] = set()
    for d in [*extra_bin_dirs_raw, *existing.split(os.pathsep)]:
        if d and d not in seen:
            seen.add(d)
            parts.append(d)
    env["PATH"] = os.pathsep.join(parts)
    # Harden kpathsea file access & disable shell escape
    env["openin_any"] = "p"
    env["openout_any"] = "p"
    env["shell_escape"] = "f"
    return env


def _inspect_existing_artifacts_report(
    repo_dir: Path,
    main_tex: str,
    repo_id: str,
    missing_compiler: bool = False,
    error_code: str | None = None,
    guidance: str | None = None,
) -> CompileReport:
    existing_pdf, existing_log = find_existing_artifacts(repo_dir, main_tex)
    overfull_count = 0
    overfull_lines: list[str] = []
    warnings_count = 0
    diagnostics: list[CompileDiagnostic] = []
    log_tail = ""
    log_text = ""
    if existing_log is not None:
        log_text = existing_log.read_text(encoding="utf-8", errors="replace")
        overfull_count, overfull_lines, warnings_count, log_tail = parse_latex_log(
            log_text
        )
        diagnostics = parse_compile_diagnostics(
            log_text, repo_path=repo_dir, main_tex=main_tex
        )

    if guidance:
        log_tail = guidance
    elif not log_tail:
        log_tail = (
            "No local LaTeX compiler found and no existing .log file was detected in "
            "repo root, output/pdf/, output/, or build/."
        )

    pages = count_pdf_pages(existing_pdf) if existing_pdf is not None else None
    if pages is None and log_text:
        pages = parse_pages_from_log(log_text)

    if missing_compiler:
        return CompileReport(
            repo_id=repo_id,
            ok=False,
            engine="none",
            engine_used=None,
            pdf_path=str(existing_pdf) if existing_pdf is not None else None,
            pages=pages,
            overfull_count=overfull_count,
            overfull_lines=overfull_lines,
            warnings_count=warnings_count,
            diagnostics=diagnostics,
            log_tail=log_tail,
            missing_compiler=True,
            error_code=error_code or "NO_TEX_COMPILER",
            compiled_at=utc_now_iso(),
        )

    has_artifacts = existing_pdf is not None or existing_log is not None
    return CompileReport(
        repo_id=repo_id,
        ok=has_artifacts,
        engine="existing-artifacts" if has_artifacts else "none",
        engine_used="existing-artifacts" if has_artifacts else None,
        pdf_path=str(existing_pdf) if existing_pdf is not None else None,
        pages=pages,
        overfull_count=overfull_count,
        overfull_lines=overfull_lines,
        warnings_count=warnings_count,
        diagnostics=diagnostics,
        log_tail=log_tail,
        missing_compiler=False,
        error_code=None,
        compiled_at=utc_now_iso(),
    )


def _clean_build_caches(repo_dir: Path, build_dir: Path, stem: str) -> None:
    """Remove cached build directory and stale auxiliary files for a clean rebuild from scratch."""
    if build_dir.exists():
        shutil.rmtree(build_dir, ignore_errors=True)
    for ext in (".aux", ".bbl", ".blg", ".bcf", ".fls", ".fdb_latexmk", ".out", ".toc", ".lof", ".lot", ".run.xml", ".xdv"):
        cand = repo_dir / f"{stem}{ext}"
        if cand.is_file():
            try:
                cand.unlink()
            except OSError:
                pass


def compile_latex(
    repo_path: Path | str,
    main_tex: str = "main.tex",
    engine: str = "auto",
    repo_id: str = "",
    check_only: bool = False,
    clean: bool = False,
    timeout_seconds: int = 120,
    data_dir: Path | str | None = None,
    extra_search_dirs: list[str | Path] | None = None,
    allow_makefile: bool = True,
    sandboxed: bool = False,
) -> CompileReport:
    """Compile a LaTeX repository using smart toolchain discovery (Makefile / latexmk / tectonic / pdflatex / xelatex / opt-in docker)."""
    repo_dir = Path(repo_path).expanduser().resolve()

    if check_only:
        return _inspect_existing_artifacts_report(
            repo_dir=repo_dir,
            main_tex=main_tex,
            repo_id=repo_id,
            missing_compiler=False,
        )

    raw_env = _discover_tex_raw(extra_search_dirs=extra_search_dirs)
    engines_raw: dict[str, str | None] = raw_env["engines_raw"]
    env = _augmented_tex_env(raw_env["extra_bin_dirs_raw"], sandboxed=sandboxed)
    main_tex_path = repo_dir / main_tex
    stem = Path(main_tex).stem
    build_dir = get_data_dir(data_dir) / "builds" / (repo_id or repo_dir.name)
    if clean:
        _clean_build_caches(repo_dir, build_dir, stem)

    if engine == "makefile" and not allow_makefile:
        return CompileReport(
            repo_id=repo_id,
            ok=False,
            engine="makefile",
            engine_used=None,
            log_tail="Makefile compilation is disabled in server mode. Restart with --allow-makefile on trusted lab servers.",
            error_code="MAKEFILE_DISABLED",
            compiled_at=utc_now_iso(),
        )

    if engine == "docker":
        docker_bin = engines_raw.get("docker")
        if not docker_bin:
            return _inspect_existing_artifacts_report(
                repo_dir=repo_dir,
                main_tex=main_tex,
                repo_id=repo_id,
                missing_compiler=True,
                error_code="NO_TEX_COMPILER",
                guidance="Docker binary not found in PATH. Install Docker or use 'paperops tex install --engine tectonic|tinytex'.",
            )
        cmd = [
            docker_bin,
            "run",
            "--rm",
            "--network=none",
            "--cap-drop=ALL",
            "--memory=2g",
            "--pids-limit=256",
            "-e",
            "openin_any=p",
            "-e",
            "openout_any=p",
            "-e",
            "shell_escape=f",
            "-v",
            f"{repo_dir}:/work",
            "-w",
            "/work",
            "texlive/texlive:latest",
            "latexmk",
            "-norc",
            "-no-shell-escape",
            "-pdf",
            "-synctex=1",
            "-interaction=nonstopmode",
            main_tex,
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
            pdf_found, log_found = find_existing_artifacts(repo_dir, main_tex)
            log_text = (
                log_found.read_text(encoding="utf-8", errors="replace")
                if log_found is not None
                else (proc.stdout + "\n" + proc.stderr)
            )
            ov_cnt, ov_lines, warn_cnt, tail = parse_latex_log(log_text)
            diagnostics = parse_compile_diagnostics(
                log_text, repo_path=repo_dir, main_tex=main_tex
            )
            pages = count_pdf_pages(pdf_found) if pdf_found is not None else None
            if pages is None:
                pages = parse_pages_from_log(log_text)
            return CompileReport(
                repo_id=repo_id,
                ok=(proc.returncode == 0 and pdf_found is not None),
                engine="docker",
                engine_used="docker",
                pdf_path=str(pdf_found) if pdf_found is not None else None,
                pages=pages,
                overfull_count=ov_cnt,
                overfull_lines=ov_lines,
                warnings_count=warn_cnt,
                diagnostics=diagnostics,
                log_tail=tail,
                missing_compiler=False,
                error_code=None if proc.returncode == 0 else "COMPILE_FAILED",
                compiled_at=utc_now_iso(),
            )
        except subprocess.TimeoutExpired:
            return CompileReport(
                repo_id=repo_id,
                ok=False,
                engine="docker",
                engine_used="docker",
                log_tail=f"Docker compilation timed out after {timeout_seconds}s.",
                error_code="COMPILE_TIMEOUT",
                compiled_at=utc_now_iso(),
            )

    make_bin = find_binary("make", extra_search_dirs=extra_search_dirs)
    chosen: str | None = None
    if engine == "auto":
        if (
            allow_makefile
            and _makefile_looks_like_latex(repo_dir)
            and make_bin
            and raw_env["available"]
        ):
            chosen = "makefile"
        elif engines_raw["latexmk"]:
            chosen = "latexmk"
        elif engines_raw["tectonic"]:
            chosen = "tectonic"
        elif engines_raw["pdflatex"]:
            chosen = "pdflatex"
        elif engines_raw["xelatex"]:
            chosen = "xelatex"
        elif engines_raw.get("lualatex"):
            chosen = "lualatex"
    elif engine == "makefile":
        if allow_makefile and _makefile_looks_like_latex(repo_dir) and make_bin:
            chosen = "makefile"
    elif engines_raw.get(engine):
        chosen = engine

    if chosen is None:
        return _inspect_existing_artifacts_report(
            repo_dir=repo_dir,
            main_tex=main_tex,
            repo_id=repo_id,
            missing_compiler=True,
            error_code="NO_TEX_COMPILER",
            guidance=(
                "No local LaTeX compiler detected. Install Tectonic (~30 MB) via "
                "'paperops tex install --engine tectonic', TinyTeX (~150 MB) via "
                "'paperops tex install --engine tinytex', or drop an externally compiled PDF in the repo."
            ),
        )

    if chosen != "makefile" and not main_tex_path.is_file():
        return _inspect_existing_artifacts_report(
            repo_dir=repo_dir,
            main_tex=main_tex,
            repo_id=repo_id,
            missing_compiler=False,
            guidance=f"Main TeX file not found: {main_tex}",
        )

    try:
        if chosen == "makefile":
            assert make_bin is not None
            proc = subprocess.run(
                [make_bin],
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            pdf_found, log_found = find_existing_artifacts(repo_dir, main_tex)
            synctex_note = ""
            if proc.returncode == 0 and pdf_found is not None:
                ok_st, st_status = _ensure_makefile_synctex(
                    repo_dir=repo_dir,
                    main_tex=main_tex,
                    pdf_found=pdf_found,
                    engines_raw=engines_raw,
                    env=env,
                    timeout_seconds=min(45, timeout_seconds),
                )
                if st_status.startswith("generated:"):
                    synctex_note = f"\n[PaperOps] Auto-generated SyncTeX index ({st_status})."
                elif not ok_st and st_status.startswith("skipped:"):
                    synctex_note = f"\n[PaperOps] SyncTeX supplementary pass {st_status}."
            log_text = (
                log_found.read_text(encoding="utf-8", errors="replace")
                if log_found is not None
                else (proc.stdout + "\n" + proc.stderr)
            )
            ov_cnt, ov_lines, warn_cnt, tail = parse_latex_log(log_text)
            if synctex_note:
                tail = (tail + synctex_note).strip()
            diagnostics = parse_compile_diagnostics(
                log_text, repo_path=repo_dir, main_tex=main_tex
            )
            pages = count_pdf_pages(pdf_found) if pdf_found is not None else None
            if pages is None:
                pages = parse_pages_from_log(log_text)
            return CompileReport(
                repo_id=repo_id,
                ok=(proc.returncode == 0 and pdf_found is not None),
                engine="makefile",
                engine_used="makefile",
                pdf_path=str(pdf_found) if pdf_found is not None else None,
                pages=pages,
                overfull_count=ov_cnt,
                overfull_lines=ov_lines,
                warnings_count=warn_cnt,
                diagnostics=diagnostics,
                log_tail=tail,
                missing_compiler=False,
                error_code=None if proc.returncode == 0 else "COMPILE_FAILED",
                compiled_at=utc_now_iso(),
            )

        build_dir.mkdir(parents=True, exist_ok=True)
        if chosen == "latexmk":
            bin_path = engines_raw["latexmk"]
            assert bin_path is not None
            proc = subprocess.run(
                [
                    bin_path,
                    "-norc",
                    "-no-shell-escape",
                    "-pdf",
                    "-synctex=1",
                    "-interaction=nonstopmode",
                    f"-outdir={build_dir}",
                    main_tex,
                ],
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
        elif chosen == "tectonic":
            bin_path = engines_raw["tectonic"]
            assert bin_path is not None
            proc = subprocess.run(
                [
                    bin_path,
                    "-X",
                    "compile",
                    "--synctex",
                    "--outdir",
                    str(build_dir),
                    main_tex,
                ],
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            if proc.returncode != 0 and not (build_dir / f"{stem}.pdf").is_file():
                proc = subprocess.run(
                    [
                        bin_path,
                        "--synctex",
                        "--outdir",
                        str(build_dir),
                        main_tex,
                    ],
                    cwd=str(repo_dir),
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=timeout_seconds,
                    check=False,
                )
        else:
            bin_path = engines_raw[chosen]
            assert bin_path is not None
            tex_cmd = [
                bin_path,
                "-no-shell-escape",
                "-synctex=1",
                "-interaction=nonstopmode",
                f"-output-directory={build_dir}",
                main_tex,
            ]
            proc = subprocess.run(
                tex_cmd,
                cwd=str(repo_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
            aux_path = build_dir / f"{stem}.aux"
            bibtex_bin = engines_raw.get("bibtex")
            if (
                proc.returncode == 0
                and bibtex_bin
                and aux_path.is_file()
                and r"\bibdata"
                in aux_path.read_text(encoding="utf-8", errors="replace")
            ):
                bib_env = dict(env)
                bib_env["BIBINPUTS"] = (
                    f"{repo_dir}{os.pathsep}{bib_env.get('BIBINPUTS', '')}"
                )
                subprocess.run(
                    [bibtex_bin, stem],
                    cwd=str(build_dir),
                    env=bib_env,
                    capture_output=True,
                    text=True,
                    timeout=min(30, timeout_seconds),
                    check=False,
                )
                proc = subprocess.run(
                    tex_cmd,
                    cwd=str(repo_dir),
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=timeout_seconds,
                    check=False,
                )

        built_pdf = build_dir / f"{stem}.pdf"
        built_log = build_dir / f"{stem}.log"
        log_text = (
            built_log.read_text(encoding="utf-8", errors="replace")
            if built_log.is_file()
            else (proc.stdout + "\n" + proc.stderr)
        )
        overfull_count, overfull_lines, warnings_count, log_tail = parse_latex_log(
            log_text
        )
        diagnostics = parse_compile_diagnostics(
            log_text, repo_path=repo_dir, main_tex=main_tex
        )
        pdf_path = str(built_pdf) if built_pdf.is_file() else None
        pages = count_pdf_pages(built_pdf) if built_pdf.is_file() else None

        if pdf_path is None:
            existing_pdf, _ = find_existing_artifacts(repo_dir, main_tex)
            if existing_pdf is not None:
                pdf_path = str(existing_pdf)
                pages = count_pdf_pages(existing_pdf)

        if pages is None:
            pages = parse_pages_from_log(log_text)

        ok = proc.returncode == 0 and built_pdf.is_file()
        return CompileReport(
            repo_id=repo_id,
            ok=ok,
            engine=chosen,
            engine_used=chosen,
            pdf_path=pdf_path,
            pages=pages,
            overfull_count=overfull_count,
            overfull_lines=overfull_lines,
            warnings_count=warnings_count,
            diagnostics=diagnostics,
            log_tail=log_tail,
            missing_compiler=False,
            error_code=None if ok else "COMPILE_FAILED",
            compiled_at=utc_now_iso(),
        )
    except subprocess.TimeoutExpired:
        return CompileReport(
            repo_id=repo_id,
            ok=False,
            engine=chosen,
            engine_used=chosen,
            pdf_path=None,
            pages=None,
            overfull_count=0,
            overfull_lines=[],
            warnings_count=0,
            log_tail=f"Compilation ({chosen}) timed out after {timeout_seconds}s.",
            missing_compiler=False,
            error_code="COMPILE_TIMEOUT",
            compiled_at=utc_now_iso(),
        )


compile_paper = compile_latex


def compile_repo(
    repo: PaperRepo,
    check_only: bool = False,
    engine: str | None = None,
    clean: bool = False,
    timeout_seconds: int = 120,
    data_dir: Path | str | None = None,
    extra_search_dirs: list[str | Path] | None = None,
    allow_makefile: bool = True,
    sandboxed: bool = False,
) -> CompileReport:
    """Compile a registered PaperRepo (or inspect existing PDF/.log artifacts when check_only=True)."""
    effective_engine = engine if (engine and engine != "auto") else (repo.compile_engine or "auto")
    return compile_latex(
        repo_path=repo.path,
        main_tex=repo.main_tex,
        engine=effective_engine,
        repo_id=repo.id,
        check_only=check_only,
        clean=clean,
        timeout_seconds=timeout_seconds,
        data_dir=data_dir,
        extra_search_dirs=extra_search_dirs,
        allow_makefile=allow_makefile,
        sandboxed=sandboxed,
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
