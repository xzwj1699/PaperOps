"""Secure Git & Overleaf bidirectional sync engine for PaperOps."""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import subprocess
import tempfile
from typing import Any, Callable
from urllib.parse import urlparse

from fastapi import HTTPException

from .git_history import init_git_repo
from .rules import get_data_dir


_OVERLEAF_PROJECT_RE = re.compile(
    r"^https?://(?:www\.)?overleaf\.com/(?:project|read)/([A-Za-z0-9_-]{8,64})(?:/.*)?$",
    re.IGNORECASE,
)
_OVERLEAF_GIT_RE = re.compile(
    r"^https?://git\.overleaf\.com/([A-Za-z0-9_-]{8,64})(?:\.git)?/?$",
    re.IGNORECASE,
)

_DEFAULT_TEX_GITIGNORE = """# LaTeX build artifacts (auto-added by PaperOps)
*.aux
*.bbl
*.bcf
*.blg
*.fdb_latexmk
*.fls
*.lof
*.log
*.lot
*.nav
*.out
*.run.xml
*.snm
*.synctex.gz
*.toc
*.xdv
_minted-*
.DS_Store
"""


class GitSyncError(RuntimeError):
    """Raised when a Git sync operation fails."""


# --- Authenticated Secret Storage (stdlib-only Encrypt-then-MAC) ---


def _load_or_create_secret_key(data_dir: Path | str | None = None) -> bytes:
    root = get_data_dir(data_dir)
    root.mkdir(parents=True, exist_ok=True)
    key_path = root / ".paperops_secret.key"
    if key_path.is_file():
        try:
            raw = bytes.fromhex(key_path.read_text(encoding="utf-8").strip())
            if len(raw) == 32:
                return raw
        except (OSError, ValueError):
            pass
    raw = secrets.token_bytes(32)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(root),
            prefix=".paperops_key_",
            delete=False,
        ) as fh:
            tmp_path = fh.name
            fh.write(raw.hex())
            fh.flush()
        os.chmod(tmp_path, 0o600)
        os.replace(tmp_path, key_path)
        tmp_path = None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    return raw


def _derive_keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hashlib.sha256(enc_key + nonce + counter.to_bytes(4, "big")).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_secret(plaintext: str, data_dir: Path | str | None = None) -> str:
    if not plaintext:
        return ""
    master = _load_or_create_secret_key(data_dir)
    enc_key = hashlib.sha256(master + b":enc").digest()
    mac_key = hashlib.sha256(master + b":mac").digest()
    nonce = secrets.token_bytes(16)
    pt = plaintext.encode("utf-8")
    stream = _derive_keystream(enc_key, nonce, len(pt))
    ct = bytes(a ^ b for a, b in zip(pt, stream))
    tag = hmac.new(mac_key, b"v1:" + nonce + ct, hashlib.sha256).digest()
    payload = base64.urlsafe_b64encode(nonce + tag + ct).decode("ascii")
    return f"v1:{payload}"


def decrypt_secret(blob: str, data_dir: Path | str | None = None) -> str:
    if not blob:
        return ""
    if not blob.startswith("v1:"):
        return ""
    try:
        raw = base64.urlsafe_b64decode(blob[3:].encode("ascii"))
    except Exception:
        return ""
    if len(raw) < 48:
        return ""
    nonce = raw[:16]
    tag = raw[16:48]
    ct = raw[48:]
    master = _load_or_create_secret_key(data_dir)
    enc_key = hashlib.sha256(master + b":enc").digest()
    mac_key = hashlib.sha256(master + b":mac").digest()
    expected = hmac.new(mac_key, b"v1:" + nonce + ct, hashlib.sha256).digest()
    if not hmac.compare_digest(tag, expected):
        return ""
    stream = _derive_keystream(enc_key, nonce, len(ct))
    pt = bytes(a ^ b for a, b in zip(ct, stream))
    try:
        return pt.decode("utf-8")
    except UnicodeDecodeError:
        return ""


# --- URL Normalization & SSRF Guard ---


def normalize_remote_url(raw_url: str) -> tuple[str, str, str]:
    """Normalize user-supplied Overleaf / GitHub / GitLab / Git URLs.

    Returns ``(clean_url, provider, default_username)``.
    """
    url = (raw_url or "").strip()
    m_ol_web = _OVERLEAF_PROJECT_RE.match(url)
    if m_ol_web:
        project_id = m_ol_web.group(1)
        return f"https://git.overleaf.com/{project_id}", "overleaf", "git"

    m_ol_git = _OVERLEAF_GIT_RE.match(url)
    if m_ol_git:
        project_id = m_ol_git.group(1)
        return f"https://git.overleaf.com/{project_id}", "overleaf", "git"

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host == "github.com" or host.endswith(".github.com"):
        return url, "github", "x-access-token"
    if host == "gitlab.com" or "gitlab" in host:
        return url, "gitlab", "oauth2"
    if host == "git.overleaf.com" or host.endswith(".overleaf.com"):
        return url, "overleaf", "git"
    return url, "git", "x-access-token"


def assert_safe_git_url(url: str, *, server_mode: bool) -> None:
    """Validate remote Git URL against SSRF, embedded credentials, and unsafe schemes."""
    cleaned = (url or "").strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Git remote URL is required.")

    # In local single-player mode, allow SSH URLs (git@github.com:...) or local bare remotes if user set them
    if not server_mode and (cleaned.startswith("git@") or cleaned.startswith("ssh://")):
        return

    parsed = urlparse(cleaned)
    if parsed.scheme not in ("https", "http") or not parsed.hostname:
        if not server_mode and Path(cleaned).exists():
            return
        raise HTTPException(
            status_code=400,
            detail="Only valid https:// or http:// Git URLs are allowed.",
        )
    if parsed.username or parsed.password:
        raise HTTPException(
            status_code=400,
            detail="Pass credentials via git_token rather than embedding them in the URL.",
        )
    if not server_mode:
        return

    host = parsed.hostname.strip().lower()
    if host in ("localhost", "localhost.localdomain") or host.endswith(".local"):
        raise HTTPException(
            status_code=403,
            detail="Loopback or local hostnames are blocked in server mode.",
        )
    try:
        infos = socket.getaddrinfo(
            host,
            parsed.port or (443 if parsed.scheme == "https" else 80),
            type=socket.SOCK_STREAM,
        )
    except socket.gaierror as exc:
        raise HTTPException(
            status_code=400, detail=f"Cannot resolve Git host: {host}"
        ) from exc
    for _, _, _, _, sockaddr in infos:
        ip_str = sockaddr[0]
        try:
            ip = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise HTTPException(
                status_code=403,
                detail="Private, loopback, or metadata IP addresses are blocked in server mode.",
            )


def _scrub_token(text: str, token: str) -> str:
    if not token:
        return text
    return text.replace(token, "***")


def run_git_with_auth(
    args: list[str],
    *,
    cwd: Path | None = None,
    token: str = "",
    username: str = "x-access-token",
    timeout: int = 90,
    allow_file_protocol: bool = False,
) -> subprocess.CompletedProcess[str]:
    """Run git with hooks disabled and optional temporary GIT_ASKPASS credentials."""
    cmd = [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
    ]
    if not allow_file_protocol:
        cmd.extend(["-c", "protocol.file.allow=never"])
    cmd.extend(args)

    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"
    askpass_path: Path | None = None
    clean_tok = (token or "").strip()
    clean_user = (username or "x-access-token").strip() or "x-access-token"
    try:
        if clean_tok:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                prefix=".paperops_askpass_",
                suffix=".sh",
                delete=False,
            ) as fh:
                askpass_path = Path(fh.name)
                fh.write(
                    "#!/bin/sh\n"
                    'case "$1" in\n'
                    '  *Username*|*username*) printf \'%s\\n\' "$PAPEROPS_GIT_USERNAME" ;;\n'
                    '  *) printf \'%s\\n\' "$PAPEROPS_GIT_TOKEN" ;;\n'
                    "esac\n"
                )
            os.chmod(askpass_path, stat.S_IRWXU)
            env["GIT_ASKPASS"] = str(askpass_path)
            env["PAPEROPS_GIT_USERNAME"] = clean_user
            env["PAPEROPS_GIT_TOKEN"] = clean_tok
        res = subprocess.run(
            cmd,
            cwd=str(cwd) if cwd is not None else None,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return res
    finally:
        if askpass_path is not None:
            askpass_path.unlink(missing_ok=True)


def _git_quick(repo_root: Path, args: list[str], timeout: int = 15) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", *args],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def _is_git_repo(repo_root: Path) -> bool:
    if not (repo_root / ".git").exists():
        res = _git_quick(repo_root, ["rev-parse", "--is-inside-work-tree"])
        return res.returncode == 0 and res.stdout.strip() == "true"
    return True


def _detect_current_branch(repo_root: Path) -> str:
    res = _git_quick(repo_root, ["symbolic-ref", "--short", "HEAD"])
    if res.returncode == 0 and res.stdout.strip():
        return res.stdout.strip()
    res2 = _git_quick(repo_root, ["rev-parse", "--abbrev-ref", "HEAD"])
    if res2.returncode == 0 and res2.stdout.strip() and res2.stdout.strip() != "HEAD":
        return res2.stdout.strip()
    return "master"


def _detect_origin_url(repo_root: Path) -> str:
    res = _git_quick(repo_root, ["remote", "get-url", "origin"])
    if res.returncode == 0:
        url = res.stdout.strip()
        # Never expose any embedded credentials if a pre-existing local repo had them
        parsed = urlparse(url)
        if parsed.scheme in ("http", "https") and (parsed.username or parsed.password):
            host_part = parsed.hostname or ""
            if parsed.port:
                host_part = f"{host_part}:{parsed.port}"
            return f"{parsed.scheme}://{host_part}{parsed.path}"
        return url
    return ""


def _list_dirty_files(repo_root: Path) -> list[str]:
    res = _git_quick(repo_root, ["status", "--porcelain"])
    if res.returncode != 0:
        return []
    files: list[str] = []
    for line in res.stdout.splitlines():
        if len(line) >= 4:
            rel = line[3:].strip()
            if " -> " in rel:
                rel = rel.split(" -> ", 1)[1].strip()
            if rel:
                files.append(rel)
    return files


def _resolve_tracking_branch(repo_root: Path, configured_branch: str, current_branch: str) -> str:
    candidates: list[str] = []
    if configured_branch.strip():
        candidates.append(configured_branch.strip())
    if current_branch and current_branch not in candidates:
        candidates.append(current_branch)
    for b in ("master", "main"):
        if b not in candidates:
            candidates.append(b)
    for b in candidates:
        chk = _git_quick(repo_root, ["rev-parse", "--verify", f"refs/remotes/origin/{b}"])
        if chk.returncode == 0:
            return b
    return candidates[0] if candidates else "master"


def _ensure_git_identity(repo_root: Path, author_name: str | None = None, author_email: str | None = None) -> list[str]:
    name = (author_name or "").strip()
    email = (author_email or "").strip()
    if not name:
        r = _git_quick(repo_root, ["config", "user.name"])
        name = r.stdout.strip() if r.returncode == 0 else ""
    if not email:
        r = _git_quick(repo_root, ["config", "user.email"])
        email = r.stdout.strip() if r.returncode == 0 else ""
    return [
        "-c",
        f"user.name={name or 'PaperOps'}",
        "-c",
        f"user.email={email or 'paperops@local'}",
    ]


def _ensure_safe_gitignore(repo_root: Path) -> None:
    gi = repo_root / ".gitignore"
    if not gi.exists():
        try:
            gi.write_text(_DEFAULT_TEX_GITIGNORE, encoding="utf-8")
        except OSError:
            pass


def configure_remote(
    *,
    repo_root: Path,
    raw_url: str,
    branch: str = "",
    token: str | None = None,
    username: str | None = None,
    server_mode: bool,
    data_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Configure or update git `origin` remote and prepare encrypted remote metadata."""
    clean_url, provider, default_user = normalize_remote_url(raw_url)
    assert_safe_git_url(clean_url, server_mode=server_mode)

    if not _is_git_repo(repo_root):
        init_git_repo(repo_root)

    existing = _git_quick(repo_root, ["remote", "get-url", "origin"])
    if existing.returncode == 0:
        res = _git_quick(repo_root, ["remote", "set-url", "origin", clean_url])
    else:
        res = _git_quick(repo_root, ["remote", "add", "origin", clean_url])
    if res.returncode != 0:
        raise GitSyncError((res.stderr or res.stdout or "Failed to configure git remote").strip())

    resolved_user = (username or "").strip() or default_user
    resolved_branch = (branch or "").strip()
    if not resolved_branch and provider == "overleaf":
        resolved_branch = "master"

    token_enc: str | None = None
    if token is not None:
        cleaned_tok = token.strip()
        token_enc = encrypt_secret(cleaned_tok, data_dir) if cleaned_tok else ""

    return {
        "provider": provider,
        "remote_url": clean_url,
        "branch": resolved_branch,
        "username": resolved_user,
        "token_enc": token_enc,
    }


def get_sync_status(
    *,
    repo_root: Path,
    remote_cfg: dict[str, Any] | None,
    server_mode: bool,
    data_dir: Path | str | None = None,
    fetch: bool = False,
) -> dict[str, Any]:
    is_git = _is_git_repo(repo_root)
    if not is_git:
        return {
            "is_git_repo": False,
            "configured": False,
            "provider": None,
            "remote_url": "",
            "has_token": False,
            "branch": "",
            "remote_branch": "",
            "ahead": 0,
            "behind": 0,
            "dirty_files": [],
            "last_sync_at": remote_cfg.get("last_sync_at") if remote_cfg else None,
            "last_sync_status": remote_cfg.get("last_sync_status") if remote_cfg else None,
            "last_sync_message": remote_cfg.get("last_sync_message") if remote_cfg else None,
            "fetch_error": None,
        }

    current_branch = _detect_current_branch(repo_root)
    origin_url = (remote_cfg.get("remote_url") if remote_cfg else "") or _detect_origin_url(repo_root)
    provider = remote_cfg.get("provider") if remote_cfg else None
    default_user = "x-access-token"
    if origin_url and not provider:
        _, provider, default_user = normalize_remote_url(origin_url)
    elif origin_url:
        _, _, default_user = normalize_remote_url(origin_url)

    configured_branch = str(remote_cfg.get("branch") or "") if remote_cfg else ""
    username = (str(remote_cfg.get("username") or "") if remote_cfg else "") or default_user
    token_enc = str(remote_cfg.get("token_enc") or "") if remote_cfg else ""
    has_token = bool(token_enc)
    token = decrypt_secret(token_enc, data_dir) if has_token else ""

    fetch_error: str | None = None
    if fetch and origin_url:
        try:
            assert_safe_git_url(origin_url, server_mode=server_mode)
            allow_file = not server_mode and Path(origin_url).exists()
            f_res = run_git_with_auth(
                ["fetch", "--prune", "origin"],
                cwd=repo_root,
                token=token,
                username=username,
                timeout=45,
                allow_file_protocol=allow_file,
            )
            if f_res.returncode != 0:
                fetch_error = _scrub_token(
                    (f_res.stderr or f_res.stdout or "git fetch failed").strip(), token
                )[:300]
        except HTTPException as exc:
            fetch_error = str(exc.detail)
        except Exception as exc:
            fetch_error = _scrub_token(str(exc), token)[:300]

    remote_branch = _resolve_tracking_branch(repo_root, configured_branch, current_branch)
    ahead = 0
    behind = 0
    if origin_url:
        cnt = _git_quick(
            repo_root,
            ["rev-list", "--left-right", "--count", f"HEAD...refs/remotes/origin/{remote_branch}"],
        )
        if cnt.returncode == 0:
            parts = cnt.stdout.strip().split()
            if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                ahead = int(parts[0])
                behind = int(parts[1])

    dirty_files = _list_dirty_files(repo_root)
    return {
        "is_git_repo": True,
        "configured": bool(origin_url),
        "provider": provider,
        "remote_url": origin_url,
        "has_token": has_token,
        "branch": current_branch,
        "remote_branch": remote_branch,
        "ahead": ahead,
        "behind": behind,
        "dirty_files": dirty_files[:50],
        "dirty_count": len(dirty_files),
        "last_sync_at": remote_cfg.get("last_sync_at") if remote_cfg else None,
        "last_sync_status": remote_cfg.get("last_sync_status") if remote_cfg else None,
        "last_sync_message": remote_cfg.get("last_sync_message") if remote_cfg else None,
        "fetch_error": fetch_error,
    }


def pull_from_remote(
    *,
    repo_root: Path,
    remote_cfg: dict[str, Any] | None,
    server_mode: bool,
    data_dir: Path | str | None = None,
    author_name: str | None = None,
    author_email: str | None = None,
    flush_cb: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Fetch and safely merge updates from Overleaf / GitHub without leaving conflict markers."""
    if not _is_git_repo(repo_root):
        raise GitSyncError("This paper is not initialized as a Git repository yet.")

    origin_url = (remote_cfg.get("remote_url") if remote_cfg else "") or _detect_origin_url(repo_root)
    if not origin_url:
        raise GitSyncError("No Git / Overleaf remote configured for this repository.")
    assert_safe_git_url(origin_url, server_mode=server_mode)

    _, _, default_user = normalize_remote_url(origin_url)
    username = (str(remote_cfg.get("username") or "") if remote_cfg else "") or default_user
    token_enc = str(remote_cfg.get("token_enc") or "") if remote_cfg else ""
    token = decrypt_secret(token_enc, data_dir) if token_enc else ""
    allow_file = not server_mode and Path(origin_url).exists()

    if flush_cb is not None:
        flush_cb()

    identity_flags = _ensure_git_identity(repo_root, author_name, author_email)

    # Auto-commit any uncommitted edits first so merge is clean and reversible
    auto_committed = False
    if _list_dirty_files(repo_root):
        _ensure_safe_gitignore(repo_root)
        _git_quick(repo_root, ["add", "-A"])
        c_res = _git_quick(
            repo_root,
            [*identity_flags, "commit", "-m", "PaperOps: auto-save before pull"],
        )
        if c_res.returncode == 0:
            auto_committed = True

    current_branch = _detect_current_branch(repo_root)
    configured_branch = str(remote_cfg.get("branch") or "") if remote_cfg else ""

    fetch_args = ["fetch", "--prune", "origin"]
    if configured_branch.strip():
        fetch_args.append(configured_branch.strip())
    f_res = run_git_with_auth(
        fetch_args,
        cwd=repo_root,
        token=token,
        username=username,
        timeout=60,
        allow_file_protocol=allow_file,
    )
    if f_res.returncode != 0:
        err = _scrub_token((f_res.stderr or f_res.stdout or "git fetch failed").strip(), token)
        raise GitSyncError(err[:400])

    target_branch = _resolve_tracking_branch(repo_root, configured_branch, current_branch)
    target_ref = f"refs/remotes/origin/{target_branch}"
    if _git_quick(repo_root, ["rev-parse", "--verify", target_ref]).returncode != 0:
        target_ref = "FETCH_HEAD"

    head_before_res = _git_quick(repo_root, ["rev-parse", "HEAD"])
    head_before = head_before_res.stdout.strip() if head_before_res.returncode == 0 else ""

    # Count commits behind
    behind_res = _git_quick(repo_root, ["rev-list", "--count", f"HEAD..{target_ref}"])
    incoming_commits = int(behind_res.stdout.strip()) if (behind_res.returncode == 0 and behind_res.stdout.strip().isdigit()) else 0
    if incoming_commits == 0:
        return {
            "ok": True,
            "status": "up_to_date",
            "branch": target_branch,
            "incoming_commits": 0,
            "changed_files": [],
            "conflict_files": [],
            "auto_committed": auto_committed,
            "message": "Already up to date with remote.",
        }

    merge_res = _git_quick(
        repo_root,
        [*identity_flags, "merge", "--no-edit", target_ref],
        timeout=45,
    )
    if merge_res.returncode != 0:
        # Check for merge conflicts and abort immediately to keep manuscript clean
        conf_res = _git_quick(repo_root, ["diff", "--name-only", "--diff-filter=U"])
        conflict_files = [
            line.strip() for line in conf_res.stdout.splitlines() if line.strip()
        ]
        _git_quick(repo_root, ["merge", "--abort"])
        if conflict_files:
            return {
                "ok": False,
                "status": "conflict",
                "branch": target_branch,
                "incoming_commits": incoming_commits,
                "changed_files": [],
                "conflict_files": conflict_files,
                "auto_committed": auto_committed,
                "message": (
                    f"Merge conflict in {len(conflict_files)} file(s): {', '.join(conflict_files[:5])}. "
                    "Your local manuscript was safely preserved untouched."
                ),
            }
        err = _scrub_token((merge_res.stderr or merge_res.stdout or "git merge failed").strip(), token)
        raise GitSyncError(err[:400])

    head_after_res = _git_quick(repo_root, ["rev-parse", "HEAD"])
    head_after = head_after_res.stdout.strip() if head_after_res.returncode == 0 else ""

    changed_files: list[str] = []
    if head_before and head_after and head_before != head_after:
        diff_res = _git_quick(repo_root, ["diff", "--name-only", head_before, head_after])
        if diff_res.returncode == 0:
            changed_files = [
                line.strip() for line in diff_res.stdout.splitlines() if line.strip()
            ]

    return {
        "ok": True,
        "status": "pulled",
        "branch": target_branch,
        "incoming_commits": incoming_commits,
        "changed_files": changed_files,
        "conflict_files": [],
        "auto_committed": auto_committed,
        "message": f"Pulled {incoming_commits} commit(s) and updated {len(changed_files)} file(s).",
    }


def push_to_remote(
    *,
    repo_root: Path,
    remote_cfg: dict[str, Any] | None,
    server_mode: bool,
    data_dir: Path | str | None = None,
    commit_message: str = "",
    author_name: str | None = None,
    author_email: str | None = None,
    flush_cb: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Commit dirty changes (if any) and push cleanly (non-force) to Overleaf / GitHub."""
    if not _is_git_repo(repo_root):
        raise GitSyncError("This paper is not initialized as a Git repository yet.")

    origin_url = (remote_cfg.get("remote_url") if remote_cfg else "") or _detect_origin_url(repo_root)
    if not origin_url:
        raise GitSyncError("No Git / Overleaf remote configured for this repository.")
    assert_safe_git_url(origin_url, server_mode=server_mode)

    _, _, default_user = normalize_remote_url(origin_url)
    username = (str(remote_cfg.get("username") or "") if remote_cfg else "") or default_user
    token_enc = str(remote_cfg.get("token_enc") or "") if remote_cfg else ""
    token = decrypt_secret(token_enc, data_dir) if token_enc else ""
    allow_file = not server_mode and Path(origin_url).exists()

    if flush_cb is not None:
        flush_cb()

    identity_flags = _ensure_git_identity(repo_root, author_name, author_email)
    committed = False
    commit_hash: str | None = None

    if _list_dirty_files(repo_root):
        _ensure_safe_gitignore(repo_root)
        _git_quick(repo_root, ["add", "-A"])
        # Ensure restricted secrets are never staged
        _git_quick(repo_root, ["reset", "-q", "--", ".env", ".env.local", ".latexmkrc"])
        msg = (commit_message or "").strip() or "PaperOps sync update"
        c_res = _git_quick(repo_root, [*identity_flags, "commit", "-m", msg])
        if c_res.returncode == 0:
            committed = True
            h_res = _git_quick(repo_root, ["rev-parse", "--short", "HEAD"])
            commit_hash = h_res.stdout.strip() if h_res.returncode == 0 else None

    current_branch = _detect_current_branch(repo_root)
    configured_branch = str(remote_cfg.get("branch") or "") if remote_cfg else ""
    target_branch = configured_branch.strip() or _resolve_tracking_branch(
        repo_root, configured_branch, current_branch
    )

    p_res = run_git_with_auth(
        ["push", "origin", f"HEAD:{target_branch}"],
        cwd=repo_root,
        token=token,
        username=username,
        timeout=60,
        allow_file_protocol=allow_file,
    )
    if p_res.returncode != 0:
        raw_err = _scrub_token((p_res.stderr or p_res.stdout or "git push failed").strip(), token)
        low = raw_err.lower()
        if "non-fast-forward" in low or "fetch first" in low or "rejected" in low:
            return {
                "ok": False,
                "status": "remote_ahead",
                "committed": committed,
                "commit_hash": commit_hash,
                "pushed_branch": target_branch,
                "message": "Remote has newer commits (e.g., edits on Overleaf). Please Pull first, then Push again.",
            }
        raise GitSyncError(raw_err[:400])

    # Keep remote tracking ref fresh
    _git_quick(repo_root, ["update-ref", f"refs/remotes/origin/{target_branch}", "HEAD"])

    return {
        "ok": True,
        "status": "pushed",
        "committed": committed,
        "commit_hash": commit_hash,
        "pushed_branch": target_branch,
        "message": (
            f"Committed ({commit_hash}) and pushed to {target_branch}."
            if committed and commit_hash
            else f"Pushed to {target_branch}."
        ),
    }
