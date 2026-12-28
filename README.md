<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-wordmark-dark.svg" />
  <img src="docs/assets/logo-wordmark-light.svg" alt="PaperOps" height="58" />
</picture>

<br />

**A local-first & self-hostable Overleaf alternative built for the AI era — write LaTeX with real-time multiplayer sync, 2-way Overleaf/Git sync, HotCRP format checks, and PR-driven Open Agent review.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](pyproject.toml)
[![Local-First & Lab Server](https://img.shields.io/badge/Mode-Local--First%20%2B%20Lab%20Server-47A141.svg)](docs/multiplayer-server.md)
[![Open Agent](https://img.shields.io/badge/Open%20Agent-Gemini%20CLI%20%C2%B7%20Antigravity%20%C2%B7%20Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Cursor-8B5CF6.svg)](docs/open-agent.md)

**English** · [**简体中文**](README.zh-CN.md) · [**Docs Wiki**](docs/README.md) · [**Architecture**](docs/ARCHITECTURE.md) · [**Contributing**](CONTRIBUTING.md)

</div>

<p align="center">
  <img src="docs/assets/hero-overleaf-write.png" alt="PaperOps Overleaf Classic light-theme LaTeX workbench with Live KaTeX preview and Retina PDF split pane" width="100%" />
</p>

---

## Try It in 30 Seconds

Launch an interactive demo immediately with the bundled synthetic two-column **`VectorPulse`** paper — pre-compiled PDF, SyncTeX highlights, Plan A/B diffs, HotCRP format checks, and Git history included (no TeX Live or API key required):

```bash
pip install git+https://github.com/xzwj1699/PaperOps.git
paperops demo
```

---

## Why PaperOps?

| Capability | Cloud Overleaf | Raw AI Chat / Coding Agent | **PaperOps** |
| --- | --- | --- | --- |
| **Privacy & Speed** | Cloud queues & compile limits | Uploads drafts or mutates files blindly | **Local-first (`127.0.0.1`) or self-hosted Lab Server; private DB outside repos** |
| **Overleaf & Git Compatibility** | Git sync behind paywall | No Overleaf sync | **1-click Overleaf import + encrypted 2-way Pull/Push Sync (safe conflict abort)** |
| **LaTeX IDE & Citations** | Online editor; manual BibTeX | No PDF preview or SyncTeX | **CM6 + Vim + `⌘V` paste-image + Live KaTeX + 1-click arXiv/DOI/DBLP `\cite{}`** |
| **AI Collaboration** | Paid AI add-ons | One giant chat; loses context | **Thread-per-spot Discussions, `Ask AI (⌘K)`, Plan A/B Myers diffs, Edit & Apply, exact Undo** |
| **Pre-Submission Quality** | Compile only | No deterministic format audit | **HotCRP PDF Format Check (USENIX/ACM/ICML/NeurIPS/VLDB), `latexdiff` PDF, clean arXiv ZIP** |
| **Multiplayer & Agents** | No Open Agent protocol | Single-player only | **Real-time Yjs CRDT co-editing, Silent Peek, RBAC, Admin Ops Panel, Open Agent MCP/HTTP** |

---

## Visual Tour

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/discussions-pr-light.png" alt="PR-driven Discussions with Plan A/B Myers diff and SyncTeX PDF highlight" width="100%" />
      <br />
      <strong>PR-Driven AI Review (Plan A / Plan B)</strong><br />
      Anchor threads to PDF boxes or source lines (<code>⌘K</code>), inspect side-by-side Myers word-level diffs with amber SyncTeX PDF highlights, tweak inline with <em>Edit &amp; Apply</em>, or revert any hunk with exact Undo.
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/checks-format-light.png" alt="HotCRP-style local PDF format verification and static submission checks" width="100%" />
      <br />
      <strong>Local HotCRP PDF Format Check</strong><br />
      Verify paper size, body page limit, Type 3 fonts, font embedding, body font size, line leading, margins, double-blind leaks, and BibTeX preprints locally before uploading.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/overview-light.png" alt="Paper readiness overview with section tracker and compile diagnostics" width="100%" />
      <br />
      <strong>Paper Readiness &amp; Section Tracker</strong><br />
      Track section review states, open proposals, layout warnings, and jump directly into any section or PDF page.
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/hero-overleaf-write.png" alt="Overleaf Classic editor with Live KaTeX equation preview, Auto Compile, and Retina PDF" width="100%" />
      <br />
      <strong>Overleaf-Grade Writing Workbench</strong><br />
      CodeMirror 6 + Vim, <code>⌘V</code> paste-image upload, 1-click arXiv/DOI/DBLP citation search, Live KaTeX preview, Auto Compile, compiler switching (<code>pdfLaTeX</code>/<code>XeLaTeX</code>/<code>LuaLaTeX</code>), and 1-click <code>latexdiff</code> revision PDFs.
    </td>
  </tr>
</table>

---

## Quick Start

### 1. Local Single-Player Mode
```bash
# Scaffold a new paper from built-in conference templates
paperops new my-paper --dir ~/papers/my-paper --template systems-two-col

# Or launch the workbench and import from Overleaf / GitHub / ZIP / local folder
paperops serve --host 127.0.0.1 --port 8789
```

### 2. Multiplayer Lab Server Mode
Deploy one shared server for your lab with real-time Yjs co-editing, invite links, RBAC, and the Admin Ops Panel:
```bash
bash scripts/deploy_lab_server.sh <ssh-host> --bind-host <server-ip> --port 8789 --allow-makefile
```

### 3. Connect Your AI Agent (Open Agent)
```bash
paperops connect gemini-cli    # Gemini CLI (stdio MCP + GEMINI.md)
paperops connect antigravity --install  # Antigravity Skill + live watch
paperops connect claude-code   # Claude Code (stdio MCP, 10 tools)
paperops connect cursor        # Cursor (.cursor/mcp.json + rule)
paperops watch --repo my-paper # Live <50ms single-conversation listener
```

---

## Documentation Wiki

Everything is organized into concise, topic-focused guides inside [`docs/`](docs/README.md):

| Guide | Summary |
| --- | --- |
| [**Getting Started**](docs/getting-started.md) | Installation, `paperops demo`, Day-0 templates, lightweight TeX (`Tectonic`/`TinyTeX`), compiler settings, clean rebuild, macOS daemon |
| [**Writing, Citations & Review**](docs/writing-and-review.md) | Editor shortcuts, `⌘V` paste-image, arXiv/DOI/DBLP BibTeX lookup, Plan A/B PRs, HotCRP format check, `latexdiff` PDF, clean arXiv ZIP |
| [**Overleaf & Git Sync**](docs/overleaf-and-git-sync.md) | Overleaf Pro/Campus 2-way Git Bridge, Overleaf Free ZIP import, encrypted token storage, Yjs-safe Pull/Push, conflict auto-abort |
| [**Multiplayer Lab Server**](docs/multiplayer-server.md) | Self-hosting `--server-mode`, Yjs CRDT co-editing, Silent Peek, RBAC & invite links, Server Admin Ops Panel, security hardening |
| [**Open Agent Integration**](docs/open-agent.md) | MCP, CLI, zero-install HTTP `/api/agent-guide`, `@mention` routing, `review_first` vs `assisted_auto`, custom `SKILL.md` personas |
| [**Architecture & Security**](docs/ARCHITECTURE.md) | System diagram, modular backend/frontend layout, and security/privacy invariants |

---

## License

Released under the [MIT License](LICENSE).
