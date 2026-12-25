"""Double-blind anonymity leak scanner for submitted PDFs and visible LaTeX prose."""

from __future__ import annotations

from pathlib import Path
import re
import shutil
import subprocess

from ..models import PaperRepo
from .latex_audit import strip_latex_comment

_SKIP_DIRS = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "build",
    "output",
    "dist",
    "__pycache__",
    ".pytest_cache",
}

_ABS_PATH_RE = re.compile(
    r"(?:/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+)"
)

_REPO_URL_RE = re.compile(
    r"(?:https?://(?:www\.)?(?:github\.com|gitlab\.com|huggingface\.co)/[^\s\}\)\]>\"']+|"
    r"git@(?:github\.com|gitlab\.com):[^\s\}\)\]>\"']+)",
    re.IGNORECASE,
)

_EMAIL_RE = re.compile(
    r"(?<![A-Za-z0-9._%+-\\])([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)"
)

_INTERNAL_HOST_RE = re.compile(
    r"(?:\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:internal|corp(?:\.[A-Za-z]+)?|local|lan)\b|"
    r"\bintranet\.[A-Za-z0-9.-]+\b|"
    r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|"
    r"172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b)",
    re.IGNORECASE,
)

_ACKS_RE = re.compile(
    r"(?:\\thanks\s*\{|\\acks\b|\\begin\{acks\}|\\begin\{acknowledg(?:e)?ments?\}|"
    r"\\(?:sub)?section\*?\{\s*acknowledg(?:e)?ments?\s*\}|"
    r"\\(?:sub)?section\*?\{\s*funding\s*\})",
    re.IGNORECASE,
)

_ANON_MODE_RE = re.compile(
    r"(?:\\documentclass\[[^\]]*\banonymous\b[^\]]*\]|"
    r"\\anonymoustrue\b|\\def\\anonymous\{1\}|\\anonymous\b|"
    r"\\acmSubmissionID\b|\\iclrfinalcopyfalse\b)",
    re.IGNORECASE,
)

_AUTHOR_CMD_RE = re.compile(
    r"\\(?:author|affiliation|institution|icmlauthor)\*?(?:\[[^\]]*\])?\{([^}]*)\}?"
)

_ANON_PLACEHOLDER_RE = re.compile(
    r"\b(?:anonymous|blind|submission|paper\s*#|under\s+review)\b",
    re.IGNORECASE,
)

_BENIGN_CREATORS = (
    "tex",
    "latex",
    "pdftex",
    "xetex",
    "luatex",
    "dvips",
    "hyperref",
    "cairo",
    "matplotlib",
    "ghostscript",
)

_PERSONAL_CREATOR_RE = re.compile(
    r"(?:/Users/|/home/|@|'s\s|macbook|desktop|laptop|microsoft\s+word|pages)",
    re.IGNORECASE,
)

_PDF_URI_RE = re.compile(r"/URI\s*\(([^)]+)\)")


def _rel_path(path: Path, repo_root: Path) -> str:
    try:
        return path.resolve().relative_to(repo_root.resolve()).as_posix()
    except ValueError:
        return path.name


def _find_tex_files(repo_root: Path) -> list[Path]:
    files: list[Path] = []
    if not repo_root.exists():
        return files
    for p in sorted(repo_root.rglob("*.tex")):
        if not p.is_file():
            continue
        try:
            rel_parts = p.relative_to(repo_root).parts
        except ValueError:
            continue
        if any(part in _SKIP_DIRS or part.startswith(".") for part in rel_parts[:-1]):
            continue
        files.append(p)
    return files


def _find_pdf_files(repo_root: Path) -> list[Path]:
    pdfs: list[Path] = []
    seen: set[Path] = set()
    search_dirs = [repo_root, repo_root / "build", repo_root / "output"]
    for d in search_dirs:
        if not d.exists() or not d.is_dir():
            continue
        iterator = d.glob("*.pdf") if d == repo_root else d.rglob("*.pdf")
        for p in sorted(iterator):
            resolved = p.resolve()
            if resolved not in seen and p.is_file():
                seen.add(resolved)
                pdfs.append(p)
    return pdfs


def _is_anonymous_repo_url(url: str) -> bool:
    low = url.lower()
    if "anonymous.4open.science" in low:
        return True
    if re.search(r"github\.com/anonymous(?:/|$)", low):
        return True
    return False


def _repo_has_anonymous_mode(tex_files: list[Path]) -> bool:
    for p in tex_files:
        try:
            lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for raw in lines:
            code = strip_latex_comment(raw)
            if _ANON_MODE_RE.search(code):
                return True
    return False


def _decode_pdf_literal_string(raw: str) -> str:
    """Decode PDF literal string escapes (octal \\ddd and UTF-16BE BOM \\xfe\\xff)."""
    out = bytearray()
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch == "\\" and i + 1 < n:
            nxt = raw[i + 1]
            if "0" <= nxt <= "7":
                oct_digits = nxt
                j = i + 2
                while j < n and len(oct_digits) < 3 and "0" <= raw[j] <= "7":
                    oct_digits += raw[j]
                    j += 1
                out.append(int(oct_digits, 8) & 0xFF)
                i = j
                continue
            esc_map = {"n": 10, "r": 13, "t": 9, "b": 8, "f": 12}
            if nxt in esc_map:
                out.append(esc_map[nxt])
            else:
                out.append(ord(nxt) & 0xFF)
            i += 2
            continue
        out.append(ord(ch) & 0xFF)
        i += 1
    if out.startswith(b"\xfe\xff"):
        try:
            return out[2:].decode("utf-16-be", errors="ignore").strip()
        except UnicodeDecodeError:
            pass
    return out.decode("latin-1", errors="ignore").strip()


def _extract_pdf_metadata_and_uris(pdf_path: Path) -> tuple[dict[str, str], list[str]]:
    """Extract Author/Creator metadata and URI annotations from a compiled PDF."""
    meta: dict[str, str] = {}
    uris: list[str] = []

    pdfinfo_bin = shutil.which("pdfinfo")
    if not pdfinfo_bin and Path("/opt/homebrew/bin/pdfinfo").exists():
        pdfinfo_bin = "/opt/homebrew/bin/pdfinfo"

    if pdfinfo_bin:
        try:
            proc = subprocess.run(
                [pdfinfo_bin, str(pdf_path)],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if proc.returncode == 0:
                for line in proc.stdout.splitlines():
                    if ":" in line:
                        k, v = line.split(":", 1)
                        k_clean = k.strip()
                        v_clean = v.strip()
                        if k_clean in ("Author", "Creator") and v_clean:
                            meta[k_clean] = v_clean
        except (OSError, subprocess.SubprocessError):
            pass

    # Pure-Python fallback for raw PDF Info dict, XMP metadata, and /URI annotations.
    try:
        raw_bytes = pdf_path.read_bytes()
        text = raw_bytes.decode("latin-1", errors="ignore")
        if not meta:
            for key in ("Author", "Creator"):
                m = re.search(rf"/{key}\s*\(([^)]*)\)", text)
                if m:
                    decoded = _decode_pdf_literal_string(m.group(1))
                    if decoded:
                        meta[key] = decoded
            if "Author" not in meta:
                m_xmp = re.search(
                    r"<dc:creator>.*?<rdf:li[^>]*>([^<]+)</rdf:li>",
                    text,
                    re.DOTALL,
                )
                if m_xmp and m_xmp.group(1).strip():
                    meta["Author"] = m_xmp.group(1).strip()
        seen_uris: set[str] = set()
        for m_uri in _PDF_URI_RE.finditer(text):
            uri = m_uri.group(1).strip()
            if uri and uri not in seen_uris:
                seen_uris.add(uri)
                uris.append(uri)
    except OSError:
        pass

    return meta, uris


def run_anon_audit(repo: PaperRepo) -> list[dict]:
    """Audit uncommented LaTeX prose and compiled PDFs for double-blind leaks.

    Build scripts (Makefile, *.py, *.sh), style/class files (*.cls, *.sty), and
    LaTeX `%` comments are excluded because they do not render into the submitted PDF.
    """
    repo_root = Path(repo.path)
    issues: list[dict] = []

    tex_files = _find_tex_files(repo_root)
    anon_mode_enabled = _repo_has_anonymous_mode(tex_files)

    for path in tex_files:
        rel_file = _rel_path(path, repo_root)
        try:
            raw_lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue

        for line_no, raw_line in enumerate(raw_lines, start=1):
            code = strip_latex_comment(raw_line)
            if not code.strip():
                continue

            # 1. Hardcoded absolute user paths in visible LaTeX.
            m_path = _ABS_PATH_RE.search(code)
            if m_path:
                issues.append(
                    {
                        "file": rel_file,
                        "line_start": line_no,
                        "line_end": line_no,
                        "source": "anon",
                        "severity": "critical",
                        "rule_id": "anon_abs_path",
                        "title": f"正文可见内容泄露本地绝对路径：\"{m_path.group(0)}\"",
                        "rationale": (
                            f"`{rel_file}:{line_no}` 的未注释 LaTeX 正文中包含本机用户路径 "
                            f"\"{m_path.group(0)}\"，编译进双盲投稿 PDF 后可能暴露作者信息，请改为相对路径。"
                        ),
                        "snippet": code.strip()[:240],
                    }
                )

            # 2. Non-anonymous GitHub / GitLab / HuggingFace URLs in visible LaTeX.
            for m_url in _REPO_URL_RE.finditer(code):
                url = m_url.group(0).rstrip(".,;:")
                if _is_anonymous_repo_url(url):
                    continue
                issues.append(
                    {
                        "file": rel_file,
                        "line_start": line_no,
                        "line_end": line_no,
                        "source": "anon",
                        "severity": "critical",
                        "rule_id": "anon_repo_url",
                        "title": f"正文可见内容包含非匿名仓库链接：\"{url}\"",
                        "rationale": (
                            f"未注释 LaTeX 正文中的仓库链接 \"{url}\" 可能在双盲审稿中暴露作者或实验室身份。"
                            f"请替换为匿名镜像（如 `anonymous.4open.science`）或在投稿版中隐去。"
                        ),
                        "snippet": code.strip()[:240],
                    }
                )

            # 3. Emails in visible LaTeX.
            for m_email in _EMAIL_RE.finditer(code):
                email = m_email.group(1)
                if "anonymous" in email.lower() or "example.com" in email.lower():
                    continue
                issues.append(
                    {
                        "file": rel_file,
                        "line_start": line_no,
                        "line_end": line_no,
                        "source": "anon",
                        "severity": "critical",
                        "rule_id": "anon_email",
                        "title": f"正文可见内容包含邮箱地址：\"{email}\"",
                        "rationale": (
                            f"`{rel_file}:{line_no}` 的未注释 LaTeX 正文中出现邮箱 \"{email}\"，"
                            f"编译到双盲投稿 PDF 后会直接暴露作者或机构信息，请移除。"
                        ),
                        "snippet": code.strip()[:240],
                    }
                )

            # 4. Internal hostnames / private IPs in visible LaTeX.
            m_host = _INTERNAL_HOST_RE.search(code)
            if m_host:
                issues.append(
                    {
                        "file": rel_file,
                        "line_start": line_no,
                        "line_end": line_no,
                        "source": "anon",
                        "severity": "major",
                        "rule_id": "anon_internal_host",
                        "title": f"正文可见内容包含内网主机名或私有 IP：\"{m_host.group(0)}\"",
                        "rationale": (
                            f"`{rel_file}:{line_no}` 的未注释 LaTeX 正文中包含内网域名或私有地址 "
                            f"\"{m_host.group(0)}\"，请替换为通用匿名描述。"
                        ),
                        "snippet": code.strip()[:240],
                    }
                )

            # 5. Uncommented acknowledgements / thanks / funding.
            m_acks = _ACKS_RE.search(code)
            if m_acks:
                issues.append(
                    {
                        "file": rel_file,
                        "line_start": line_no,
                        "line_end": line_no,
                        "source": "anon",
                        "severity": "critical",
                        "rule_id": "anon_acknowledgements",
                        "title": f"致谢/资助信息未注释：`{m_acks.group(0).strip()}`",
                        "rationale": (
                            "未注释的致谢（Acknowledgements）、基金项目或 `\\thanks` 内容会直接编译进"
                            "双盲审稿 PDF，违反匿名要求，请注释或条件屏蔽。"
                        ),
                        "snippet": code.strip()[:240],
                    }
                )

            # 6. Author/affiliation block when anonymous mode is not set.
            if not anon_mode_enabled:
                m_auth = _AUTHOR_CMD_RE.search(code)
                if m_auth:
                    content = m_auth.group(1).strip()
                    if not content and line_no < len(raw_lines):
                        lookahead = " ".join(
                            strip_latex_comment(raw_lines[k]).strip()
                            for k in range(line_no, min(len(raw_lines), line_no + 4))
                        )
                        content = lookahead.split("}", 1)[0].strip()
                    if content and not _ANON_PLACEHOLDER_RE.search(content):
                        issues.append(
                            {
                                "file": rel_file,
                                "line_start": line_no,
                                "line_end": line_no,
                                "source": "anon",
                                "severity": "critical",
                                "rule_id": "anon_author_block",
                                "title": "检测到未匿名的作者/机构信息块",
                                "rationale": (
                                    "检测到未注释的 `\\author`/`\\affiliation`/`\\institution` 信息，"
                                    "且文档类未开启 `anonymous` 选项或匿名宏开关，请确认双盲投稿版已正确隐藏作者身份。"
                                ),
                                "snippet": code.strip()[:240],
                            }
                        )

    # 7. Compiled PDF metadata (/Author, /Creator) and URI link annotations.
    for pdf_path in _find_pdf_files(repo_root):
        rel_pdf = _rel_path(pdf_path, repo_root)
        meta, uris = _extract_pdf_metadata_and_uris(pdf_path)

        author_val = meta.get("Author", "").strip()
        if author_val and not _ANON_PLACEHOLDER_RE.search(author_val):
            issues.append(
                {
                    "file": rel_pdf,
                    "line_start": 1,
                    "line_end": 1,
                    "source": "anon",
                    "severity": "critical",
                    "rule_id": "anon_pdf_metadata",
                    "title": f"PDF 元数据 `/Author` 泄露作者信息（`{rel_pdf}`）：\"{author_val}\"",
                    "rationale": (
                        f"已编译 PDF `{rel_pdf}` 内嵌了非匿名 `/Author` 元数据（\"{author_val}\"）。"
                        f"请通过 `\\hypersetup{{pdfauthor={{}}}}` 清除 PDF 作者元数据。"
                    ),
                    "snippet": f"/Author ({author_val})",
                }
            )

        creator_val = meta.get("Creator", "").strip()
        if creator_val:
            low_creator = creator_val.lower()
            is_benign = any(tok in low_creator for tok in _BENIGN_CREATORS)
            if _PERSONAL_CREATOR_RE.search(creator_val) or not is_benign:
                issues.append(
                    {
                        "file": rel_pdf,
                        "line_start": 1,
                        "line_end": 1,
                        "source": "anon",
                        "severity": "critical",
                        "rule_id": "anon_pdf_metadata",
                        "title": f"PDF 元数据 `/Creator` 可能泄露环境/作者信息（`{rel_pdf}`）：\"{creator_val}\"",
                        "rationale": (
                            f"已编译 PDF `{rel_pdf}` 的 `/Creator` 元数据（\"{creator_val}\"）"
                            f"包含个人设备或作者环境特征，建议在导出/编译时清除。"
                        ),
                        "snippet": f"/Creator ({creator_val})",
                    }
                )

        for uri in uris:
            if _REPO_URL_RE.search(uri) and not _is_anonymous_repo_url(uri):
                issues.append(
                    {
                        "file": rel_pdf,
                        "line_start": 1,
                        "line_end": 1,
                        "source": "anon",
                        "severity": "critical",
                        "rule_id": "anon_pdf_uri",
                        "title": f"PDF 内嵌非匿名仓库超链接：\"{uri}\"",
                        "rationale": (
                            f"已编译 PDF `{rel_pdf}` 中包含可点击的非匿名仓库链接 \"{uri}\"，"
                            f"可能暴露作者或团队身份，请替换为匿名链接。"
                        ),
                        "snippet": f"/URI ({uri})",
                    }
                )
            elif uri.lower().startswith("mailto:"):
                addr = uri[len("mailto:") :].strip()
                if addr and "anonymous" not in addr.lower() and "example.com" not in addr.lower():
                    issues.append(
                        {
                            "file": rel_pdf,
                            "line_start": 1,
                            "line_end": 1,
                            "source": "anon",
                            "severity": "critical",
                            "rule_id": "anon_pdf_uri",
                            "title": f"PDF 内嵌作者邮箱超链接：\"{addr}\"",
                            "rationale": (
                                f"已编译 PDF `{rel_pdf}` 中包含 `mailto:` 链接（\"{uri}\"），"
                                f"可能破坏双盲匿名性，请移除。"
                            ),
                            "snippet": f"/URI ({uri})",
                        }
                    )

    return issues
