"""One-click arXiv / DOI / DBLP citation lookup and clean BibTeX insertion."""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any
from urllib.parse import quote
import urllib.request
import xml.etree.ElementTree as ET


_ARXIV_ID_RE = re.compile(
    r"(?:https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/|arXiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?$",
    re.IGNORECASE,
)
_DOI_RE = re.compile(
    r"(?:https?://(?:dx\.)?doi\.org/|doi:\s*)?(10\.\d{4,9}/[^\s\"'<>]+)$",
    re.IGNORECASE,
)
_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "the",
        "on",
        "in",
        "of",
        "for",
        "to",
        "and",
        "with",
        "via",
        "using",
        "towards",
        "toward",
        "from",
        "by",
        "at",
    }
)
_USER_AGENT = "PaperOps/0.1 (Academic LaTeX Workbench)"


def _http_get_text(url: str, *, accept: str = "application/json", timeout: float = 10.0) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": _USER_AGENT,
            "Accept": accept,
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _make_cite_key(authors: list[str], year: str, title: str) -> str:
    first_author = authors[0] if authors else "paper"
    if "," in first_author:
        last = first_author.split(",", 1)[0]
    else:
        parts = [p for p in re.split(r"\s+", first_author.strip()) if p]
        last = parts[-1] if parts else "paper"
    last_clean = re.sub(r"[^a-zA-Z0-9]+", "", last).lower() or "paper"

    year_clean = re.sub(r"[^0-9]", "", str(year or ""))[:4] or "2025"

    words = [
        re.sub(r"[^a-zA-Z0-9]+", "", w).lower()
        for w in re.split(r"[\s:/\-_]+", title or "")
    ]
    keyword = next((w for w in words if len(w) >= 3 and w not in _STOPWORDS), "paper")
    return f"{last_clean}{year_clean}{keyword[:14]}"


def _escape_bib(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    return cleaned.replace("{", "\\{").replace("}", "\\}")


def _build_bibtex(
    *,
    entry_type: str,
    key: str,
    title: str,
    authors: list[str],
    venue: str,
    year: str,
    doi: str = "",
    url: str = "",
    arxiv_id: str = "",
    pages: str = "",
    volume: str = "",
) -> str:
    lines = [f"@{entry_type}{{{key},"]
    lines.append(f"  title = {{{{{_escape_bib(title)}}}}},")
    if authors:
        author_str = " and ".join(a.strip() for a in authors if a.strip())
        lines.append(f"  author = {{{author_str}}},")
    if venue:
        if entry_type == "inproceedings":
            lines.append(f"  booktitle = {{{_escape_bib(venue)}}},")
        elif entry_type == "article":
            lines.append(f"  journal = {{{_escape_bib(venue)}}},")
        else:
            lines.append(f"  howpublished = {{{_escape_bib(venue)}}},")
    if year:
        lines.append(f"  year = {{{year}}},")
    if volume:
        lines.append(f"  volume = {{{volume}}},")
    if pages:
        lines.append(f"  pages = {{{pages}}},")
    if arxiv_id:
        lines.append(f"  eprint = {{{arxiv_id}}},")
        lines.append("  archivePrefix = {arXiv},")
    if doi:
        lines.append(f"  doi = {{{doi}}},")
    elif url:
        lines.append(f"  url = {{{url}}},")
    lines.append("}")
    return "\n".join(lines)


def _search_dblp(query: str, limit: int = 8) -> list[dict[str, Any]]:
    url = f"https://dblp.org/search/publ/api?q={quote(query)}&format=json&h={max(1, min(20, limit))}"
    raw = _http_get_text(url, accept="application/json", timeout=10.0)
    data = json.loads(raw)
    hits = (data.get("result") or {}).get("hits", {}).get("hit") or []
    if isinstance(hits, dict):
        hits = [hits]
    results: list[dict[str, Any]] = []
    for h in hits:
        info = h.get("info") or {}
        title = str(info.get("title") or "").strip().rstrip(".")
        if not title:
            continue
        raw_authors = (info.get("authors") or {}).get("author") or []
        if isinstance(raw_authors, dict):
            raw_authors = [raw_authors]
        authors: list[str] = []
        for a in raw_authors:
            if isinstance(a, dict):
                txt = str(a.get("text") or "").strip()
            else:
                txt = str(a).strip()
            # Strip DBLP numeric disambiguation suffixes like "Wei Wang 0001"
            txt = re.sub(r"\s+\d{4}$", "", txt).strip()
            if txt:
                authors.append(txt)
        venue = str(info.get("venue") or "").strip()
        year = str(info.get("year") or "").strip()
        doi = str(info.get("doi") or "").strip()
        ee = info.get("ee")
        if isinstance(ee, list):
            ee = ee[0] if ee else ""
        url_val = str(ee or info.get("url") or "").strip()
        pages = str(info.get("pages") or "").strip()
        volume = str(info.get("volume") or "").strip()
        pub_type = str(info.get("type") or "").lower()
        is_corr = venue.upper() == "CORR" or "arxiv" in venue.lower()
        if "conference" in pub_type or "workshop" in pub_type:
            entry_type = "inproceedings"
        elif "journal" in pub_type and not is_corr:
            entry_type = "article"
        elif is_corr:
            entry_type = "misc"
        else:
            entry_type = "inproceedings" if venue else "misc"
        key = _make_cite_key(authors, year, title)
        bibtex = _build_bibtex(
            entry_type=entry_type,
            key=key,
            title=title,
            authors=authors,
            venue=("arXiv preprint" if is_corr else venue),
            year=year,
            doi=doi,
            url=url_val,
            pages=pages,
            volume=volume,
        )
        results.append(
            {
                "source": "dblp",
                "key": key,
                "title": title,
                "authors": authors,
                "venue": "arXiv" if is_corr else venue,
                "year": year,
                "doi": doi,
                "url": url_val,
                "is_preprint": is_corr,
                "bibtex": bibtex,
            }
        )
    return results


def _lookup_arxiv(arxiv_id: str) -> list[dict[str, Any]]:
    clean_id = re.sub(r"v\d+$", "", arxiv_id.strip(), flags=re.IGNORECASE)
    url = f"https://export.arxiv.org/api/query?id_list={quote(clean_id)}"
    raw = _http_get_text(url, accept="application/atom+xml", timeout=10.0)
    root = ET.fromstring(raw)
    ns = {"atom": "http://www.w3.org/2005/Atom"}
    results: list[dict[str, Any]] = []
    for entry in root.findall("atom:entry", ns):
        title = re.sub(r"\s+", " ", (entry.findtext("atom:title", "", ns) or "").strip())
        if not title or title.lower() == "error":
            continue
        authors = [
            re.sub(r"\s+", " ", (a.findtext("atom:name", "", ns) or "").strip())
            for a in entry.findall("atom:author", ns)
        ]
        authors = [a for a in authors if a]
        published = (entry.findtext("atom:published", "", ns) or "").strip()
        year = published[:4] if len(published) >= 4 else ""
        key = _make_cite_key(authors, year, title)
        bibtex = _build_bibtex(
            entry_type="misc",
            key=key,
            title=title,
            authors=authors,
            venue=f"arXiv preprint arXiv:{clean_id}",
            year=year,
            arxiv_id=clean_id,
            url=f"https://arxiv.org/abs/{clean_id}",
        )
        results.append(
            {
                "source": "arxiv",
                "key": key,
                "title": title,
                "authors": authors,
                "venue": f"arXiv:{clean_id}",
                "year": year,
                "doi": "",
                "url": f"https://arxiv.org/abs/{clean_id}",
                "is_preprint": True,
                "bibtex": bibtex,
            }
        )
        # Bonus: check DBLP by title to surface published venue version right alongside the preprint!
        try:
            dblp_hits = _search_dblp(title, limit=3)
            for hit in dblp_hits:
                if not hit["is_preprint"] and hit["title"].lower() == title.lower():
                    results.insert(0, hit)
                    break
        except Exception:
            pass
    return results


def _lookup_doi(doi: str) -> list[dict[str, Any]]:
    clean_doi = doi.strip().rstrip(".")
    url = f"https://api.crossref.org/works/{quote(clean_doi, safe='/')}"
    raw = _http_get_text(url, accept="application/json", timeout=10.0)
    msg = (json.loads(raw)).get("message") or {}
    titles = msg.get("title") or []
    title = str(titles[0]).strip() if titles else ""
    if not title:
        return []
    authors: list[str] = []
    for a in msg.get("author") or []:
        given = str(a.get("given") or "").strip()
        family = str(a.get("family") or "").strip()
        full = f"{given} {family}".strip() if (given or family) else str(a.get("name") or "").strip()
        if full:
            authors.append(full)
    containers = msg.get("container-title") or []
    venue = str(containers[0]).strip() if containers else ""
    year = ""
    for date_field in ("published-print", "published-online", "issued", "created"):
        parts = ((msg.get(date_field) or {}).get("date-parts") or [[]])[0]
        if parts:
            year = str(parts[0])
            break
    work_type = str(msg.get("type") or "").lower()
    entry_type = (
        "inproceedings"
        if "proceedings" in work_type
        else "article"
        if "journal" in work_type
        else "misc"
    )
    pages = str(msg.get("page") or "").strip()
    volume = str(msg.get("volume") or "").strip()
    key = _make_cite_key(authors, year, title)
    bibtex = _build_bibtex(
        entry_type=entry_type,
        key=key,
        title=title,
        authors=authors,
        venue=venue,
        year=year,
        doi=clean_doi,
        pages=pages,
        volume=volume,
    )
    return [
        {
            "source": "crossref",
            "key": key,
            "title": title,
            "authors": authors,
            "venue": venue or "DOI",
            "year": year,
            "doi": clean_doi,
            "url": f"https://doi.org/{clean_doi}",
            "is_preprint": False,
            "bibtex": bibtex,
        }
    ]


def lookup_citations(query: str, *, limit: int = 8) -> dict[str, Any]:
    """Resolve an arXiv ID/URL, DOI/URL, or title/author query into clean BibTeX candidates."""
    q = (query or "").strip()
    if not q:
        return {"query": q, "detected_kind": "keyword", "results": [], "error": None}

    m_arxiv = _ARXIV_ID_RE.match(q)
    if m_arxiv:
        try:
            items = _lookup_arxiv(m_arxiv.group(1))
            return {"query": q, "detected_kind": "arxiv", "results": items, "error": None}
        except Exception as exc:
            return {"query": q, "detected_kind": "arxiv", "results": [], "error": str(exc)}

    m_doi = _DOI_RE.match(q)
    if m_doi:
        try:
            items = _lookup_doi(m_doi.group(1))
            return {"query": q, "detected_kind": "doi", "results": items, "error": None}
        except Exception as exc:
            return {"query": q, "detected_kind": "doi", "results": [], "error": str(exc)}

    try:
        items = _search_dblp(q, limit=limit)
        return {"query": q, "detected_kind": "dblp", "results": items, "error": None}
    except Exception as exc:
        return {"query": q, "detected_kind": "dblp", "results": [], "error": str(exc)}


def extract_bibtex_key(bibtex: str) -> str | None:
    m = re.search(r"@\w+\s*\{\s*([^,\s]+)\s*,", bibtex or "")
    return m.group(1).strip() if m else None


def append_bibtex_entry(
    bib_path: Path, bibtex: str, cite_key: str | None = None
) -> dict[str, Any]:
    """Deduplicate by citation key and append a clean BibTeX entry to ``bib_path``."""
    clean_bib = (bibtex or "").strip()
    if not clean_bib or "@" not in clean_bib:
        raise ValueError("Invalid BibTeX entry.")

    key = (cite_key or "").strip() or extract_bibtex_key(clean_bib)
    if not key:
        raise ValueError("Could not detect citation key in BibTeX entry.")

    existing = bib_path.read_text(encoding="utf-8", errors="replace") if bib_path.is_file() else ""
    key_pattern = re.compile(rf"@\w+\s*\{{\s*{re.escape(key)}\s*,", re.IGNORECASE)
    if key_pattern.search(existing):
        return {
            "added": False,
            "duplicate": True,
            "key": key,
            "content": existing,
            "cite_snippet": f"\\cite{{{key}}}",
        }

    sep = ""
    if existing and not existing.endswith("\n\n"):
        sep = "\n" if existing.endswith("\n") else "\n\n"
    updated = f"{existing}{sep}{clean_bib}\n"
    return {
        "added": True,
        "duplicate": False,
        "key": key,
        "content": updated,
        "cite_snippet": f"\\cite{{{key}}}",
    }
