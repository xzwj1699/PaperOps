"""One-click Git-based latexdiff red/blue revision PDF generator."""

from __future__ import annotations

from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
from typing import Any

from .models import PaperRepo
from .rules import get_data_dir
from .tex.toolchain import compile_latex, count_pdf_pages, find_binary


_SAFE_REF_RE = re.compile(r"^[A-Za-z0-9_./~^@\-]{1,120}$")
_SKIP_COPY_NAMES = frozenset(
    {
        ".git",
        ".venv",
        "node_modules",
        "__pycache__",
        ".DS_Store",
    }
)


class LatexdiffError(RuntimeError):
    """Raised when generating a latexdiff revision PDF fails."""


def get_latexdiff_status() -> dict[str, Any]:
    binary = find_binary("latexdiff")
    return {
        "available": binary is not None,
        "binary": binary,
    }


def _resolve_commit_hash(repo_root: Path, base_commit: str) -> tuple[str, str]:
    ref = (base_commit or "").strip()
    if not ref or ref.startswith("-") or not _SAFE_REF_RE.match(ref):
        raise LatexdiffError("Invalid base commit reference.")
    res = subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "rev-parse", "--verify", f"{ref}^{{commit}}"],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        timeout=15,
    )
    if res.returncode != 0:
        raise LatexdiffError(f"Commit not found in Git history: {ref}")
    full_hash = res.stdout.strip()
    return full_hash, full_hash[:8]


def _extract_commit_tree(repo_root: Path, commit_hash: str, dest_dir: Path) -> None:
    archive_path = dest_dir.parent / "old_tree.tar"
    res = subprocess.run(
        [
            "git",
            "-c",
            "core.hooksPath=/dev/null",
            "archive",
            "--format=tar",
            f"--output={archive_path}",
            commit_hash,
        ],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        timeout=30,
    )
    if res.returncode != 0:
        raise LatexdiffError(
            (res.stderr or res.stdout or "Failed to archive base commit").strip()[:300]
        )
    dest_dir.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive_path, "r") as tf:
        for member in tf.getmembers():
            # Prevent path traversal / symlinks escaping temp dir
            if member.issym() or member.islnk():
                continue
            target = (dest_dir / member.name).resolve()
            try:
                target.relative_to(dest_dir.resolve())
            except ValueError:
                continue
            tf.extract(member, path=dest_dir)
    archive_path.unlink(missing_ok=True)


def _copy_working_tree(repo_root: Path, dest_dir: Path) -> None:
    def _ignore(_dir: str, names: list[str]) -> set[str]:
        return {n for n in names if n in _SKIP_COPY_NAMES}

    shutil.copytree(repo_root, dest_dir, ignore=_ignore, symlinks=False)


def generate_latexdiff_pdf(
    *,
    repo: PaperRepo,
    base_commit: str,
    data_dir: Path | str | None = None,
    sandboxed: bool = False,
) -> dict[str, Any]:
    """Generate a red/blue revision PDF comparing ``base_commit`` to the current working tree."""
    latexdiff_bin = find_binary("latexdiff")
    if not latexdiff_bin:
        raise LatexdiffError(
            "latexdiff binary not found on this machine. Install TeX Live latexdiff (e.g. tlmgr install latexdiff)."
        )

    repo_root = Path(repo.path).expanduser().resolve()
    full_hash, short_hash = _resolve_commit_hash(repo_root, base_commit)

    main_tex = repo.main_tex or "main.tex"
    if not (repo_root / main_tex).is_file():
        raise LatexdiffError(f"Main TeX file not found: {main_tex}")

    out_dir = get_data_dir(data_dir) / "builds" / repo.id
    out_dir.mkdir(parents=True, exist_ok=True)
    out_pdf = out_dir / f"latexdiff_{short_hash}.pdf"

    with tempfile.TemporaryDirectory(prefix="paperops_latexdiff_") as tmp:
        tmp_root = Path(tmp)
        old_dir = tmp_root / "old"
        new_dir = tmp_root / "new"
        _extract_commit_tree(repo_root, full_hash, old_dir)
        _copy_working_tree(repo_root, new_dir)

        old_main = old_dir / main_tex
        new_main = new_dir / main_tex
        if not old_main.is_file():
            raise LatexdiffError(
                f"Main TeX file '{main_tex}' did not exist at commit {short_hash}."
            )

        diff_tex_name = f"__paperops_diff_{short_hash}.tex"
        diff_tex_path = new_dir / diff_tex_name

        # Prefer --flatten so multi-file \input{sections/...} papers diff across all sections!
        ld_cmd = [
            latexdiff_bin,
            "--flatten",
            "--encoding=utf8",
            str(old_main),
            str(new_main),
        ]
        ld_res = subprocess.run(
            ld_cmd,
            cwd=str(new_dir),
            capture_output=True,
            text=True,
            timeout=60,
        )
        if ld_res.returncode != 0 or not (ld_res.stdout or "").strip():
            # Fallback without --flatten if an external package/input trips latexdiff --flatten
            ld_res = subprocess.run(
                [latexdiff_bin, "--encoding=utf8", str(old_main), str(new_main)],
                cwd=str(new_dir),
                capture_output=True,
                text=True,
                timeout=60,
            )
        if ld_res.returncode != 0 or not (ld_res.stdout or "").strip():
            err = (ld_res.stderr or ld_res.stdout or "latexdiff failed").strip()
            raise LatexdiffError(err[:400])

        diff_tex_path.write_text(ld_res.stdout, encoding="utf-8")

        engine = repo.compile_engine if repo.compile_engine not in ("", "makefile") else "auto"
        compile_report = compile_latex(
            repo_path=new_dir,
            main_tex=diff_tex_name,
            engine=engine,
            repo_id=f"{repo.id}_diff_{short_hash}",
            clean=True,
            timeout_seconds=120,
            data_dir=tmp_root / "build_data",
            allow_makefile=False,
            sandboxed=sandboxed,
        )
        if not compile_report.pdf_path or not Path(compile_report.pdf_path).is_file():
            tail = (compile_report.log_tail or "Failed to compile latexdiff TeX").strip()
            raise LatexdiffError(f"latexdiff generated TeX but PDF compile failed:\n{tail[-350:]}")

        shutil.copyfile(compile_report.pdf_path, out_pdf)
        pages = compile_report.pages or count_pdf_pages(out_pdf)

    return {
        "ok": True,
        "base_commit": full_hash,
        "short_hash": short_hash,
        "filename": f"{Path(repo.name).stem or 'paper'}_diff_{short_hash}.pdf",
        "pdf_url": f"/api/repos/{repo.id}/git/latexdiff/{short_hash}.pdf",
        "pages": pages,
        "compile_ok": compile_report.ok,
        "warnings_count": compile_report.warnings_count,
    }
