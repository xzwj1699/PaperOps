"""Visual Git History Timeline, Single-File Diff/Restore, and Milestone Commits."""

from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
import tempfile
from typing import Any


_COMMIT_HASH_RE = re.compile(r"^[0-9a-fA-F]{4,40}$")
_TAG_NAME_RE = re.compile(r"^[A-Za-z0-9._/-]{1,64}$")
_BINARY_EXTS: frozenset[str] = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".pdf",
        ".eps",
        ".zip",
        ".gz",
        ".tar",
        ".ico",
        ".woff",
        ".woff2",
        ".ttf",
        ".otf",
    }
)


class GitHistoryError(ValueError):
    """Base error for invalid git history operations."""


class GitNotFoundError(LookupError):
    """Raised when a commit or file is missing in git history."""


class GitConflictError(RuntimeError):
    """Raised when a tag already exists or git operation conflicts."""


def validate_commit_hash(commit_hash: str) -> str:
    cleaned = commit_hash.strip()
    if not _COMMIT_HASH_RE.fullmatch(cleaned):
        raise GitHistoryError(f"Invalid commit hash: {commit_hash}")
    return cleaned


def validate_tag_name(tag: str) -> str:
    cleaned = tag.strip()
    if (
        not _TAG_NAME_RE.fullmatch(cleaned)
        or cleaned.startswith("-")
        or cleaned.startswith("/")
        or cleaned.endswith("/")
        or ".." in cleaned
        or "//" in cleaned
        or cleaned.endswith(".lock")
    ):
        raise GitHistoryError(f"Invalid git tag name: {tag}")
    return cleaned


def validate_repo_rel_path(repo_root: Path, rel_path: str) -> tuple[str, Path]:
    cleaned = rel_path.strip()
    if not cleaned or "\x00" in cleaned or cleaned.startswith("/") or cleaned.startswith("\\"):
        raise GitHistoryError(f"Invalid relative path: {rel_path}")
    parts = Path(cleaned).parts
    if ".." in parts or ".git" in parts:
        raise GitHistoryError(f"Disallowed path segment: {rel_path}")
    target = (repo_root / cleaned).resolve()
    try:
        rel_posix = target.relative_to(repo_root).as_posix()
    except ValueError as exc:
        raise GitHistoryError(f"Path escapes repository root: {rel_path}") from exc
    if not rel_posix or rel_posix == "." or ".git" in Path(rel_posix).parts:
        raise GitHistoryError(f"Disallowed path: {rel_path}")
    return rel_posix, target


def _run_git(
    repo_root: Path,
    args: list[str],
    *,
    timeout: int = 15,
    text: bool = True,
) -> subprocess.CompletedProcess[Any]:
    return subprocess.run(
        ["git", *args],
        cwd=str(repo_root),
        capture_output=True,
        text=text,
        timeout=timeout,
        check=False,
    )


def is_git_repo(repo_root: Path) -> bool:
    if not repo_root.is_dir():
        return False
    res = _run_git(repo_root, ["rev-parse", "--show-toplevel"])
    if res.returncode != 0:
        return False
    try:
        toplevel = Path(res.stdout.strip()).resolve()
        return toplevel == repo_root.resolve()
    except OSError:
        return False


def _parse_refs(raw_decorations: str) -> list[str]:
    refs: list[str] = []
    if not raw_decorations.strip():
        return refs
    for part in raw_decorations.split(","):
        token = part.strip()
        if not token:
            continue
        if token.startswith("tag: "):
            refs.append(token[5:].strip())
        elif " -> " in token:
            refs.append(token.split(" -> ", 1)[1].strip())
        else:
            refs.append(token)
    return refs


def _parse_porcelain_status(stdout: str) -> list[dict[str, str]]:
    dirty: list[dict[str, str]] = []
    for raw in stdout.splitlines():
        if len(raw) < 4:
            continue
        xy = raw[:2]
        path_part = raw[3:].strip()
        if " -> " in path_part:
            path_part = path_part.split(" -> ", 1)[1].strip()
        path_part = path_part.strip('"')
        code = xy.strip() or "M"
        if code == "??":
            status = "A"
        elif "D" in code:
            status = "D"
        elif "R" in code:
            status = "R"
        elif "A" in code:
            status = "A"
        else:
            status = "M"
        dirty.append({"status": status, "path": path_part})
    return dirty


def get_git_history(repo_path: Path | str, limit: int = 40) -> dict[str, Any]:
    """Return branch, dirty working tree status, and recent commit timeline."""
    repo_root = Path(repo_path).expanduser().resolve()
    if not is_git_repo(repo_root):
        return {
            "is_git_repo": False,
            "branch": "",
            "dirty_files": [],
            "commits": [],
        }

    branch_res = _run_git(repo_root, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = branch_res.stdout.strip() if branch_res.returncode == 0 else ""
    if branch == "HEAD":
        # Detached HEAD or unborn branch
        sym = _run_git(repo_root, ["symbolic-ref", "--short", "HEAD"])
        branch = sym.stdout.strip() if sym.returncode == 0 else "HEAD"

    status_res = _run_git(repo_root, ["status", "--porcelain=v1", "-uall"])
    dirty_files = (
        _parse_porcelain_status(status_res.stdout) if status_res.returncode == 0 else []
    )

    clamped_limit = max(1, min(200, int(limit)))
    marker = "---PAPEROPS_COMMIT---"
    fmt = f"{marker}%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%D"
    log_res = _run_git(
        repo_root,
        [
            "log",
            f"-n{clamped_limit}",
            f"--format={fmt}",
            "--numstat",
        ],
    )
    if log_res.returncode != 0:
        # Unborn HEAD (no commits yet)
        return {
            "is_git_repo": True,
            "branch": branch,
            "dirty_files": dirty_files,
            "commits": [],
        }

    commits: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    for line in log_res.stdout.splitlines():
        if line.startswith(marker):
            if cur is not None:
                commits.append(cur)
            fields = line[len(marker) :].split("\x1f")
            while len(fields) < 6:
                fields.append("")
            cur = {
                "hash": fields[0],
                "short_hash": fields[1],
                "author": fields[2],
                "date": fields[3],
                "subject": fields[4],
                "refs": _parse_refs(fields[5]),
                "files_changed": 0,
                "insertions": 0,
                "deletions": 0,
            }
            continue
        if cur is not None and "\t" in line:
            parts = line.split("\t", 2)
            if len(parts) == 3:
                cur["files_changed"] += 1
                if parts[0].isdigit():
                    cur["insertions"] += int(parts[0])
                if parts[1].isdigit():
                    cur["deletions"] += int(parts[1])
    if cur is not None:
        commits.append(cur)

    return {
        "is_git_repo": True,
        "branch": branch,
        "dirty_files": dirty_files,
        "commits": commits,
    }


def get_git_commit(repo_path: Path | str, commit_hash: str) -> dict[str, Any]:
    """Return commit metadata and changed files with per-file insertions/deletions."""
    repo_root = Path(repo_path).expanduser().resolve()
    if not is_git_repo(repo_root):
        raise GitHistoryError("Repository is not a Git repository.")
    chash = validate_commit_hash(commit_hash)

    meta_res = _run_git(
        repo_root,
        ["show", "-s", "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%D", chash],
    )
    if meta_res.returncode != 0:
        raise GitNotFoundError(f"Commit not found: {chash}")
    fields = meta_res.stdout.strip().split("\x1f")
    while len(fields) < 6:
        fields.append("")

    ns_res = _run_git(
        repo_root,
        ["diff-tree", "--no-commit-id", "-r", "--root", "--name-status", chash],
    )
    num_res = _run_git(
        repo_root,
        ["diff-tree", "--no-commit-id", "-r", "--root", "--numstat", chash],
    )

    status_map: dict[str, str] = {}
    ordered_paths: list[str] = []
    for line in ns_res.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        raw_st = parts[0].strip()
        code = raw_st[0] if raw_st else "M"
        if code not in ("M", "A", "D", "R"):
            code = "M"
        fpath = parts[2] if (code == "R" and len(parts) >= 3) else parts[1]
        status_map[fpath] = code
        if fpath not in ordered_paths:
            ordered_paths.append(fpath)

    stats_map: dict[str, tuple[int, int]] = {}
    for line in num_res.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        ins = int(parts[0]) if parts[0].isdigit() else 0
        dels = int(parts[1]) if parts[1].isdigit() else 0
        fpath = parts[2]
        # Handle git rename format like "{a => b}" or "a => b"
        if " => " in fpath and fpath not in status_map:
            for candidate in ordered_paths:
                if candidate not in stats_map:
                    fpath = candidate
                    break
        stats_map[fpath] = (ins, dels)
        if fpath not in ordered_paths:
            ordered_paths.append(fpath)

    files_list = [
        {
            "status": status_map.get(p, "M"),
            "path": p,
            "insertions": stats_map.get(p, (0, 0))[0],
            "deletions": stats_map.get(p, (0, 0))[1],
        }
        for p in ordered_paths
    ]

    return {
        "hash": fields[0],
        "short_hash": fields[1],
        "author": fields[2],
        "date": fields[3],
        "subject": fields[4],
        "refs": _parse_refs(fields[5]),
        "files": files_list,
    }


def _git_show_bytes(repo_root: Path, rev_spec: str) -> bytes | None:
    res = _run_git(repo_root, ["show", rev_spec], text=False)
    if res.returncode != 0:
        return None
    return res.stdout


def _decode_or_binary(raw: bytes | None, rel_path: str) -> tuple[str, bool]:
    if raw is None:
        return "", False
    if Path(rel_path).suffix.lower() in _BINARY_EXTS or b"\x00" in raw:
        return "", True
    try:
        return raw.decode("utf-8"), False
    except UnicodeDecodeError:
        return raw.decode("utf-8", errors="replace"), False


def get_git_diff(
    repo_path: Path | str,
    commit_hash: str,
    rel_path: str,
    compare_to: str = "parent",
) -> dict[str, Any]:
    """Return old/new file content for side-by-side DiffViewer (parent or working tree)."""
    repo_root = Path(repo_path).expanduser().resolve()
    if not is_git_repo(repo_root):
        raise GitHistoryError("Repository is not a Git repository.")
    chash = validate_commit_hash(commit_hash)
    rel_posix, target = validate_repo_rel_path(repo_root, rel_path)
    if compare_to not in ("parent", "working"):
        raise GitHistoryError("compare_to must be 'parent' or 'working'.")

    short_res = _run_git(repo_root, ["rev-parse", "--short", chash])
    if short_res.returncode != 0:
        raise GitNotFoundError(f"Commit not found: {chash}")
    short_hash = short_res.stdout.strip() or chash[:7]

    commit_bytes = _git_show_bytes(repo_root, f"{chash}:{rel_posix}")

    if compare_to == "parent":
        parent_res = _run_git(repo_root, ["rev-parse", "--short", f"{chash}^"])
        if parent_res.returncode == 0:
            parent_short = parent_res.stdout.strip()
            old_bytes = _git_show_bytes(repo_root, f"{chash}^:{rel_posix}")
            old_label = (
                f"{parent_short} ({rel_posix})"
                if old_bytes is not None
                else f"{parent_short} (文件不存在)"
            )
        else:
            old_bytes = None
            old_label = "初始提交前 (空)"
        new_bytes = commit_bytes
        new_label = (
            f"{short_hash} ({rel_posix})"
            if new_bytes is not None
            else f"{short_hash} (已删除)"
        )
    else:
        old_bytes = commit_bytes
        old_label = (
            f"{short_hash} ({rel_posix})"
            if old_bytes is not None
            else f"{short_hash} (文件不存在)"
        )
        new_bytes = target.read_bytes() if target.is_file() else None
        new_label = (
            f"当前工作区 ({rel_posix})"
            if new_bytes is not None
            else "当前工作区 (已删除)"
        )

    old_text, old_bin = _decode_or_binary(old_bytes, rel_posix)
    new_text, new_bin = _decode_or_binary(new_bytes, rel_posix)
    if old_bin or new_bin:
        return {
            "path": rel_posix,
            "old_content": "",
            "new_content": "",
            "old_label": old_label,
            "new_label": new_label,
            "is_binary": True,
        }

    return {
        "path": rel_posix,
        "old_content": old_text,
        "new_content": new_text,
        "old_label": old_label,
        "new_label": new_label,
        "is_binary": False,
    }


def restore_git_file(
    repo_path: Path | str, commit_hash: str, rel_path: str
) -> dict[str, str]:
    """Non-destructively restore one file from commit into working tree (never git reset --hard)."""
    repo_root = Path(repo_path).expanduser().resolve()
    if not is_git_repo(repo_root):
        raise GitHistoryError("Repository is not a Git repository.")
    chash = validate_commit_hash(commit_hash)
    rel_posix, target = validate_repo_rel_path(repo_root, rel_path)

    raw = _git_show_bytes(repo_root, f"{chash}:{rel_posix}")
    if raw is None:
        raise GitNotFoundError(f"File '{rel_posix}' not found in commit {chash}")

    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=str(target.parent), prefix=".paperops_restore_", delete=False
        ) as fh:
            tmp_path = fh.name
            fh.write(raw)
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

    return {"restored": rel_posix, "from_commit": chash}


def create_git_milestone(
    repo_path: Path | str, message: str, tag: str | None = None
) -> dict[str, Any]:
    """Stage working-tree changes and commit a milestone (with optional lightweight git tag)."""
    repo_root = Path(repo_path).expanduser().resolve()
    if not is_git_repo(repo_root):
        raise GitHistoryError("Repository is not a Git repository.")

    clean_msg = message.strip()
    clean_tag = validate_tag_name(tag) if (tag and tag.strip()) else None

    if clean_tag:
        check_tag = _run_git(repo_root, ["rev-parse", "--verify", f"refs/tags/{clean_tag}"])
        if check_tag.returncode == 0:
            raise GitConflictError(f"Tag already exists: {clean_tag}")

    status_res = _run_git(repo_root, ["status", "--porcelain=v1", "-uall"])
    dirty = bool(status_res.stdout.strip()) if status_res.returncode == 0 else False

    if not dirty:
        if clean_tag:
            head_res = _run_git(repo_root, ["rev-parse", "HEAD"])
            if head_res.returncode != 0:
                raise GitHistoryError("仓库尚无提交，无法打标签。")
            head_hash = head_res.stdout.strip()
            tag_res = _run_git(repo_root, ["tag", "--", clean_tag])
            if tag_res.returncode != 0:
                raise GitHistoryError(tag_res.stderr.strip() or "Failed to create tag.")
            return {
                "committed": False,
                "tagged": clean_tag,
                "hash": head_hash,
            }
        raise GitHistoryError("当前工作区没有需要保存的改动")

    if not clean_msg:
        raise GitHistoryError("里程碑提交说明不能为空")

    add_res = _run_git(repo_root, ["add", "-A"])
    if add_res.returncode != 0:
        raise GitHistoryError(add_res.stderr.strip() or "Failed to stage files.")

    # Use repo/global git identity if configured; fall back cleanly in fresh CI/temp repos
    name_res = _run_git(repo_root, ["config", "user.name"])
    email_res = _run_git(repo_root, ["config", "user.email"])
    commit_cmd: list[str] = []
    if name_res.returncode != 0 or not name_res.stdout.strip():
        commit_cmd.extend(["-c", "user.name=PaperOps"])
    if email_res.returncode != 0 or not email_res.stdout.strip():
        commit_cmd.extend(["-c", "user.email=paperops@local"])
    commit_cmd.extend(["commit", "-m", clean_msg])

    commit_res = _run_git(repo_root, commit_cmd)
    if commit_res.returncode != 0:
        raise GitHistoryError(
            commit_res.stderr.strip() or commit_res.stdout.strip() or "Git commit failed."
        )

    head_full = _run_git(repo_root, ["rev-parse", "HEAD"]).stdout.strip()
    head_short = _run_git(repo_root, ["rev-parse", "--short", "HEAD"]).stdout.strip()

    if clean_tag:
        tag_res = _run_git(repo_root, ["tag", "--", clean_tag])
        if tag_res.returncode != 0:
            raise GitHistoryError(tag_res.stderr.strip() or "Failed to create tag.")

    return {
        "committed": True,
        "hash": head_full,
        "short_hash": head_short,
        "tagged": clean_tag,
        "message": clean_msg,
    }


_DEFAULT_LATEX_GITIGNORE = """# LaTeX build artifacts
*.aux
*.log
*.out
*.toc
*.fls
*.fdb_latexmk
*.synctex.gz
*.blg
*.bbl
*.nav
*.snm
*.vrb
*.lof
*.lot
*.bcf
*.run.xml

# Output & tool directories
output/
build/
.paperops/

# OS & editor junk
.DS_Store
__pycache__/
*.swp
*.swo
"""


def init_git_repo(
    repo_path: Path | str,
    *,
    initial_message: str = "Initial paper snapshot",
    write_gitignore: bool = True,
) -> dict[str, Any]:
    """Initialize local Git version control in a non-Git paper directory with an initial snapshot commit."""
    repo_root = Path(repo_path).expanduser().resolve()
    if not repo_root.is_dir():
        raise GitHistoryError("Repository directory does not exist.")
    if is_git_repo(repo_root):
        raise GitConflictError("当前仓库已启用 Git 版本控制")

    init_res = _run_git(repo_root, ["init", "-b", "main"])
    if init_res.returncode != 0:
        init_res = _run_git(repo_root, ["init"])
        if init_res.returncode != 0:
            raise GitHistoryError(
                init_res.stderr.strip() or init_res.stdout.strip() or "Failed to initialize Git repository."
            )

    created_gitignore = False
    gitignore_path = repo_root / ".gitignore"
    if write_gitignore and not gitignore_path.exists():
        gitignore_path.write_text(_DEFAULT_LATEX_GITIGNORE, encoding="utf-8")
        created_gitignore = True

    add_res = _run_git(repo_root, ["add", "-A"])
    if add_res.returncode != 0:
        raise GitHistoryError(add_res.stderr.strip() or "Failed to stage initial files.")

    staged_res = _run_git(repo_root, ["diff", "--cached", "--name-only"])
    staged_files = (
        [line.strip() for line in staged_res.stdout.splitlines() if line.strip()]
        if staged_res.returncode == 0
        else []
    )
    files_committed = len(staged_files)

    clean_msg = initial_message.strip() or "Initial paper snapshot"
    name_res = _run_git(repo_root, ["config", "user.name"])
    email_res = _run_git(repo_root, ["config", "user.email"])
    commit_cmd: list[str] = []
    if name_res.returncode != 0 or not name_res.stdout.strip():
        commit_cmd.extend(["-c", "user.name=PaperOps Author"])
    if email_res.returncode != 0 or not email_res.stdout.strip():
        commit_cmd.extend(["-c", "user.email=author@paperops.local"])
    commit_cmd.append("commit")
    if files_committed == 0:
        commit_cmd.append("--allow-empty")
    commit_cmd.extend(["-m", clean_msg])

    commit_res = _run_git(repo_root, commit_cmd)
    if commit_res.returncode != 0:
        raise GitHistoryError(
            commit_res.stderr.strip()
            or commit_res.stdout.strip()
            or "Failed to create initial Git snapshot commit."
        )

    branch_res = _run_git(repo_root, ["rev-parse", "--abbrev-ref", "HEAD"])
    branch = branch_res.stdout.strip() if branch_res.returncode == 0 else "main"
    full_hash = _run_git(repo_root, ["rev-parse", "HEAD"]).stdout.strip()
    short_hash = _run_git(repo_root, ["rev-parse", "--short", "HEAD"]).stdout.strip()

    return {
        "initialized": True,
        "branch": branch,
        "hash": full_hash,
        "short_hash": short_hash,
        "gitignore_created": created_gitignore,
        "files_committed": files_committed,
    }
