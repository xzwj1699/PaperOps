"""Safe Image & Asset Management (upload, rename with LaTeX reference sync, delete, mkdir)."""

from __future__ import annotations

import os
from pathlib import Path
import re
import tempfile
from typing import Any

from .store import list_repo_source_files


MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB per file
ALLOWED_UPLOAD_EXTS: frozenset[str] = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".svg",
        ".pdf",
        ".eps",
        ".tex",
        ".bib",
        ".cls",
        ".sty",
        ".bst",
        ".txt",
        ".csv",
        ".tsv",
    }
)
IMAGE_SNIPPET_EXTS: frozenset[str] = frozenset(
    {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".pdf", ".eps"}
)

_REF_CMDS_SINGLE_RE = re.compile(
    r"(\\(?:includegraphics|includepdf)\*?(?:\[[^\]]*\])?\s*\{|\\(?:input|include|subfile)\s*\{|\\addbibresource(?:\[[^\]]*\])?\s*\{)([^{}]+)(\})"
)
_REF_CMD_BIB_RE = re.compile(r"(\\bibliography\s*\{)([^{}]+)(\})")
_GRAPHICSPATH_RE = re.compile(r"\\graphicspath\s*\{((?:\{[^{}]*\}\s*)+)\}")
_GRAPHICSPATH_ITEM_RE = re.compile(r"\{([^{}]+)\}")


class AssetError(ValueError):
    """Invalid asset path, extension, or operation."""


class AssetConflictError(RuntimeError):
    """Target path already exists."""


class AssetNotFoundError(LookupError):
    """Source path does not exist."""


class AssetTooLargeError(ValueError):
    """Uploaded file exceeds maximum allowed size."""


def _assert_safe_repo_path(
    repo_root: Path, rel_path: str, *, allow_empty: bool = False
) -> tuple[str, Path]:
    """Validate rel_path strictly stays inside repo_root (blocks .., symlinks escaping root, and .git)."""
    cleaned = rel_path.strip()
    if not cleaned:
        if allow_empty:
            return "", repo_root
        raise AssetError("Path must not be empty.")
    if "\x00" in cleaned or cleaned.startswith("/") or cleaned.startswith("\\"):
        raise AssetError(f"Invalid relative path: {rel_path}")

    raw_parts = Path(cleaned).parts
    if any(p in ("..", ".git") for p in raw_parts):
        raise AssetError(f"Disallowed path segment: {rel_path}")

    # Check every existing ancestor so no intermediate symlink escapes repo_root
    cur = repo_root
    for part in raw_parts:
        cur = cur / part
        if cur.exists() or cur.is_symlink():
            try:
                cur.resolve().relative_to(repo_root)
            except ValueError as exc:
                raise AssetError(f"Path escapes repository via symlink: {rel_path}") from exc

    resolved = (repo_root / cleaned).resolve()
    try:
        rel_posix = resolved.relative_to(repo_root).as_posix()
    except ValueError as exc:
        raise AssetError(f"Path escapes repository root: {rel_path}") from exc

    if rel_posix == ".":
        if allow_empty:
            return "", repo_root
        raise AssetError("Path must name a file or subdirectory.")
    if ".git" in Path(rel_posix).parts:
        raise AssetError(f"Access to .git directory is forbidden: {rel_path}")
    return rel_posix, resolved


def _atomic_write_bytes(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=str(target.parent), prefix=".paperops_up_", delete=False
        ) as fh:
            tmp_path = fh.name
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
        tmp_path = None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def save_uploaded_files(
    repo_path: Path | str,
    files_payload: list[tuple[str, bytes]],
    directory: str = "",
    overwrite: bool = False,
) -> list[dict[str, Any]]:
    """Validate and save uploaded files atomically into repo_path / directory."""
    repo_root = Path(repo_path).expanduser().resolve()
    dir_rel, _ = _assert_safe_repo_path(repo_root, directory, allow_empty=True)
    if dir_rel:
        dir_target = (repo_root / dir_rel).resolve()
        if dir_target.exists() and not dir_target.is_dir():
            raise AssetError(f"Target directory is a file: {dir_rel}")

    if not files_payload:
        raise AssetError("No files provided for upload.")

    # Pre-validate all files before writing any so 409/400/413 is atomic
    planned: list[tuple[str, Path, bytes, bool]] = []
    for raw_name, data in files_payload:
        base_name = Path(raw_name.replace("\\", "/")).name.strip()
        if (
            not base_name
            or base_name in (".", "..")
            or base_name.startswith(".")
            or "\x00" in base_name
        ):
            raise AssetError(f"Invalid filename: {raw_name}")
        ext = Path(base_name).suffix.lower()
        if ext not in ALLOWED_UPLOAD_EXTS:
            raise AssetError(f"Disallowed file extension: {ext or '(none)'}")
        if len(data) > MAX_UPLOAD_BYTES:
            raise AssetTooLargeError(
                f"File '{base_name}' exceeds maximum upload size of 25 MB."
            )

        rel_candidate = f"{dir_rel}/{base_name}" if dir_rel else base_name
        rel_posix, target = _assert_safe_repo_path(repo_root, rel_candidate)
        if target.exists() and target.is_dir():
            raise AssetError(f"Target path is a directory: {rel_posix}")
        if target.exists() and not overwrite:
            raise AssetConflictError(f"File already exists: {rel_posix}")
        planned.append((rel_posix, target, data, ext in IMAGE_SNIPPET_EXTS))

    uploaded: list[dict[str, Any]] = []
    for rel_posix, target, data, is_img in planned:
        _atomic_write_bytes(target, data)
        uploaded.append(
            {
                "path": rel_posix,
                "size": len(data),
                "is_image": is_img,
                "snippet": (
                    f"\\includegraphics[width=\\linewidth]{{{rel_posix}}}"
                    if is_img
                    else ""
                ),
            }
        )
    return uploaded


def _rewrite_single_ref(
    raw_ref: str,
    old_rel: str,
    new_rel: str,
    graphics_paths: list[str],
) -> str | None:
    """If raw_ref points to old_rel (with or without extension or ./ or graphicspath), return updated ref."""
    stripped = raw_ref.strip()
    if not stripped:
        return None
    leading_dot = stripped.startswith("./")
    norm = stripped[2:] if leading_dot else stripped

    old_p = Path(old_rel)
    new_p = Path(new_rel)
    old_no_ext = old_p.with_suffix("").as_posix()
    new_no_ext = new_p.with_suffix("").as_posix()

    replacement: str | None = None
    if norm == old_rel:
        replacement = new_rel
    elif norm == old_no_ext and old_p.suffix:
        replacement = new_no_ext if new_p.suffix == old_p.suffix else new_rel
    else:
        for gp in graphics_paths:
            pref = gp.strip().strip("./").rstrip("/")
            if not pref:
                continue
            pref_slash = f"{pref}/"
            if old_rel.startswith(pref_slash):
                sub_old = old_rel[len(pref_slash) :]
                sub_old_no_ext = Path(sub_old).with_suffix("").as_posix()
                if norm == sub_old:
                    replacement = (
                        new_rel[len(pref_slash) :]
                        if new_rel.startswith(pref_slash)
                        else new_rel
                    )
                    break
                if norm == sub_old_no_ext and old_p.suffix:
                    if new_rel.startswith(pref_slash):
                        sub_new = new_rel[len(pref_slash) :]
                        replacement = (
                            Path(sub_new).with_suffix("").as_posix()
                            if new_p.suffix == old_p.suffix
                            else sub_new
                        )
                    else:
                        replacement = (
                            new_no_ext if new_p.suffix == old_p.suffix else new_rel
                        )
                    break

    if replacement is None or replacement == norm:
        return None
    if leading_dot and not replacement.startswith("./"):
        replacement = f"./{replacement}"
    # Preserve original surrounding whitespace inside braces if any
    return raw_ref.replace(stripped, replacement, 1)


def rename_repo_file(
    repo_path: Path | str,
    old_path: str,
    new_path: str,
    main_tex: str = "main.tex",
    update_references: bool = True,
    *,
    allow_makefile: bool = True,
) -> dict[str, Any]:
    """Safely rename/move a file inside repo_path and optionally update LaTeX references."""
    repo_root = Path(repo_path).expanduser().resolve()
    old_rel, src = _assert_safe_repo_path(repo_root, old_path)
    new_rel, dst = _assert_safe_repo_path(repo_root, new_path)

    new_name = Path(new_rel).name
    new_name_lower = new_name.lower()
    if (
        new_name.startswith(".")
        or new_name_lower in (".latexmkrc", "latexmkrc", ".env")
        or new_name_lower.startswith(".env.")
    ):
        raise AssetError(f"Disallowed destination filename: {new_name}")
    if new_name in ("Makefile", "makefile"):
        if not allow_makefile:
            raise AssetError("Renaming to Makefile is disabled in server mode.")
    else:
        ext = Path(new_name).suffix.lower()
        if ext not in ALLOWED_UPLOAD_EXTS and ext != ".md":
            raise AssetError(f"Disallowed destination file extension: {ext or '(none)'}")

    if old_rel == new_rel:
        raise AssetError("Source and destination paths are identical.")
    if not src.exists():
        raise AssetNotFoundError(f"Source file not found: {old_rel}")
    if src.is_dir():
        raise AssetError("Renaming directories is not supported.")
    if dst.exists():
        raise AssetConflictError(f"Destination already exists: {new_rel}")

    dst.parent.mkdir(parents=True, exist_ok=True)
    os.replace(src, dst)

    updated_files: list[dict[str, Any]] = []
    if update_references:
        source_map = list_repo_source_files(repo_root, main_tex=main_tex)
        tex_files = source_map["tex_files"]

        # Collect repo-wide \graphicspath prefixes first
        graphics_paths: list[str] = []
        tex_contents: dict[str, str] = {}
        for rel_tex in tex_files:
            try:
                content = (repo_root / rel_tex).read_text(
                    encoding="utf-8", errors="replace"
                )
            except OSError:
                continue
            tex_contents[rel_tex] = content
            for gm in _GRAPHICSPATH_RE.finditer(content):
                for item in _GRAPHICSPATH_ITEM_RE.findall(gm.group(1)):
                    p = item.strip()
                    if p and p not in graphics_paths:
                        graphics_paths.append(p)

        for rel_tex, content in tex_contents.items():
            replacements = 0

            def _sub_single(m: re.Match[str]) -> str:
                nonlocal replacements
                updated_ref = _rewrite_single_ref(
                    m.group(2), old_rel, new_rel, graphics_paths
                )
                if updated_ref is not None:
                    replacements += 1
                    return f"{m.group(1)}{updated_ref}{m.group(3)}"
                return m.group(0)

            def _sub_bib(m: re.Match[str]) -> str:
                nonlocal replacements
                items = m.group(2).split(",")
                changed = False
                out_items: list[str] = []
                for item in items:
                    upd = _rewrite_single_ref(item, old_rel, new_rel, graphics_paths)
                    if upd is not None:
                        replacements += 1
                        changed = True
                        out_items.append(upd)
                    else:
                        out_items.append(item)
                if changed:
                    return f"{m.group(1)}{','.join(out_items)}{m.group(3)}"
                return m.group(0)

            new_content = _REF_CMDS_SINGLE_RE.sub(_sub_single, content)
            new_content = _REF_CMD_BIB_RE.sub(_sub_bib, new_content)

            if replacements > 0 and new_content != content:
                _atomic_write_bytes(repo_root / rel_tex, new_content.encode("utf-8"))
                updated_files.append({"file": rel_tex, "replacements": replacements})

    return {
        "old_path": old_rel,
        "new_path": new_rel,
        "updated_files": updated_files,
    }


def delete_repo_file(
    repo_path: Path | str,
    rel_path: str,
    main_tex: str = "main.tex",
    recursive: bool = False,
) -> str:
    """Safely delete a regular file or folder inside repo_path (refuses .git, repo root, and main_tex)."""
    import shutil

    repo_root = Path(repo_path).expanduser().resolve()
    rel_posix, target = _assert_safe_repo_path(repo_root, rel_path)
    main_norm = main_tex.strip().lstrip("./")
    if rel_posix == main_norm:
        raise AssetError(f"Cannot delete main TeX file: {rel_posix}")
    if not target.exists():
        raise AssetNotFoundError(f"File not found: {rel_posix}")
    if target.is_dir():
        if target == repo_root:
            raise AssetError("Cannot delete repository root directory.")
        main_target = (repo_root / main_norm).resolve()
        try:
            main_target.relative_to(target)
            raise AssetError(f"Cannot delete folder containing main TeX file: {rel_posix}")
        except ValueError:
            pass
        has_entries = any(target.iterdir())
        if has_entries and not recursive:
            raise AssetError(f"Directory is not empty: {rel_posix}")
        if has_entries:
            shutil.rmtree(target)
        else:
            target.rmdir()
        return rel_posix
    target.unlink()
    return rel_posix


def create_repo_folder(repo_path: Path | str, rel_path: str) -> str:
    """Safely create a subdirectory inside repo_path."""
    repo_root = Path(repo_path).expanduser().resolve()
    rel_posix, target = _assert_safe_repo_path(repo_root, rel_path)
    if target.exists() and not target.is_dir():
        raise AssetConflictError(f"A file already exists at: {rel_posix}")
    target.mkdir(parents=True, exist_ok=True)
    return rel_posix
