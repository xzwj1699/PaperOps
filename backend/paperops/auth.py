"""Zero-dependency password hashing, opaque token helpers, and RBAC utilities for PaperOps server mode."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from typing import Literal

from fastapi import Request

UserSystemRole = Literal["admin", "member"]
RepoMemberRole = Literal["owner", "editor", "commenter"]

ROLE_RANK: dict[str, int] = {
    "commenter": 1,
    "editor": 2,
    "owner": 3,
}

CURSOR_PALETTE: tuple[str, ...] = (
    "#3b82f6",  # blue
    "#10b981",  # emerald
    "#f59e0b",  # amber
    "#ec4899",  # pink
    "#8b5cf6",  # violet
    "#06b6d4",  # cyan
    "#ef4444",  # rose
    "#84cc16",  # lime
)

SESSION_COOKIE_NAME = "paperops_session"
_HANDLE_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,31}$")


def normalize_handle(raw: str) -> str:
    return (raw or "").strip().lstrip("@").lower()


def validate_handle(raw: str) -> str:
    handle = normalize_handle(raw)
    if not _HANDLE_RE.match(handle):
        raise ValueError(
            "Handle must be 2–32 chars of lowercase letters, digits, '.', '_', or '-'."
        )
    if handle in ("all", "agent", "me", "system", "admin_reserved"):
        raise ValueError(f"Handle '{handle}' is reserved.")
    return handle


def pick_cursor_color(handle: str) -> str:
    digest = hashlib.sha256(handle.encode("utf-8")).digest()
    return CURSOR_PALETTE[digest[0] % len(CURSOR_PALETTE)]


def hash_password(password: str) -> str:
    if len(password) < 6:
        raise ValueError("Password must be at least 6 characters.")
    if len(password) > 256:
        raise ValueError("Password must be at most 256 characters.")
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32
    )
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, salt_hex, dk_hex = stored.split("$", 2)
        if algo != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def generate_token(prefix: str = "po_sess") -> tuple[str, str]:
    """Return (plaintext_token, sha256_hex_hash)."""
    raw = f"{prefix}_{secrets.token_urlsafe(32)}"
    return raw, hash_token(raw)


def hash_token(plaintext: str) -> str:
    return hashlib.sha256(plaintext.encode("utf-8")).hexdigest()


def generate_invite_code() -> str:
    return secrets.token_urlsafe(12)


def extract_request_token(
    request: Request, *, allow_query: bool = False
) -> str | None:
    """Extract auth token from Authorization header, HttpOnly cookie, or (opt-in) ?token query param."""
    auth_header = request.headers.get("authorization") or ""
    if auth_header.lower().startswith("bearer "):
        tok = auth_header[7:].strip()
        if tok:
            return tok
    cookie_tok = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie_tok and cookie_tok.strip():
        return cookie_tok.strip()
    if allow_query:
        query_tok = request.query_params.get("token")
        if query_tok and query_tok.strip():
            return query_tok.strip()
    return None


def role_satisfies(actual: str | None, required: RepoMemberRole) -> bool:
    if not actual:
        return False
    return ROLE_RANK.get(actual, 0) >= ROLE_RANK.get(required, 99)
