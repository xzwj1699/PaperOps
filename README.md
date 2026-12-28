<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-wordmark-dark.svg" />
  <img src="docs/assets/logo-wordmark-light.svg" alt="PaperOps" height="58" />
</picture>

<br />

**A local-first Overleaf alternative built for the AI era — write LaTeX offline, preview PDFs with bidirectional SyncTeX, and review AI edits like GitHub PRs.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](pyproject.toml)
[![Local-First](https://img.shields.io/badge/Privacy-Local--First-10B981.svg)](#architecture--privacy)
[![BYOA](https://img.shields.io/badge/BYOA-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Cursor%20%C2%B7%20Antigravity-8B5CF6.svg)](#bring-your-own-agent-byoa)

**English** | [**简体中文**](README.zh-CN.md) · [**Architecture**](docs/ARCHITECTURE.md) · [**Contributing**](CONTRIBUTING.md)

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/theme-tokyo-eyecare.png" />
    <img src="docs/assets/hero-overleaf-write.png" alt="PaperOps local-first LaTeX workbench" width="100%" />
  </picture>
</p>

---

## Try It in 30 Seconds

Launch an interactive demo immediately with the bundled synthetic two-column **`VectorPulse`** paper — pre-compiled PDF, SyncTeX highlights, Plan A/B diffs, and Git history included, with no TeX Live or API key required:

```bash
pip install git+https://github.com/xzwj1699/PaperOps.git
# Or from source:
# git clone https://github.com/xzwj1699/PaperOps.git && cd PaperOps && bash scripts/build_dist.sh && pip install -e .

paperops demo
```

---

## Why PaperOps?

| Dimension | Cloud Overleaf | Raw AI Chat / Coding Agent | **PaperOps** |
| --- | --- | --- | --- |
| **Local speed & privacy** | Cloud-hosted; compile queues & account limits | Uploads drafts or mutates files in place | **100% local on `127.0.0.1`; private state isolated in `~/.paperops/`** |
| **Math & table editing** | Online editor; manual table formatting | No live preview or visual builders | **123-symbol offline KaTeX palette, live equation preview, CSV/Markdown → `booktabs` builder** |
| **Themes & PDF eye-care** | Fixed light interface | No PDF preview | **6 curated light/dark themes, Focus Mode, Paper / Sepia / Dark PDF modes, Vim** |
| **Git history & submission ZIP** | Git sync behind paywall; manual cleanup | No visual milestones or clean bundling | **Visual Git History, Milestones, quick Git init, clean Submission / arXiv ZIP** |
| **Controlled diff review** | Manual editing only | One giant chat; blindly rewrites prose | **Thread-per-spot Discussions, `Ask AI (⌘K)`, Plan A/B `v1→v2` Myers diffs, Edit & Apply, Undo** |
| **Agent cost & lock-in** | Paid AI add-ons | Tied to a single provider | **Bring Your Own Agent via MCP (`paperops mcp`), CLI, and live `paperops watch`** |

---

## Visual Tour

### Overleaf-Grade Writing & Offline Math

Write comfortably offline in a bundled **CodeMirror 6** LaTeX editor with a collapsible hierarchical directory tree, semantic `\cite` / `\ref` / `\includegraphics` / macro autocomplete, document outline, `⌘⇧F` cross-file search, clickable compile diagnostics, a floating **`Ask AI (⌘K)`** selection bubble, a 123-symbol offline KaTeX palette with live equation preview, and an Excel/CSV/Markdown → `booktabs` table builder.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/hero-overleaf-write.png" alt="Overleaf Classic light theme with hierarchical directory tree, live KaTeX preview, and Retina PDF split pane" width="100%" />
      <br />
      <strong>Overleaf Classic + Live KaTeX Preview</strong> — Hierarchical tree, JetBrains Mono LaTeX, live equation bar, compile diagnostics, and 2× Retina PDF.js split pane.
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/theme-editorial-math.png" alt="Editorial Paper warm theme in Overleaf Focus Mode with offline KaTeX Math Symbol Palette" width="100%" />
      <br />
      <strong>Editorial Paper + Focus Mode + Math Palette</strong> — Warm parchment aesthetic, collapsed sidebar rail for distraction-free writing, and offline 123-symbol KaTeX palette.
    </td>
  </tr>
</table>

### 6 Curated Themes, PDF Eye-Care & Vim

Switch smoothly (with zero flash) across **PaperOps Midnight**, **Overleaf Classic**, **Editorial Paper**, **Gemini Clean**, **Tokyo Night**, and **Mono Obsidian**, or follow your OS theme automatically. Tune editor fonts (bundled offline JetBrains Mono, SF Mono, Serif, Sans), size (`12–18px`), line height, **Vim keybindings**, **Overleaf Focus Mode**, and **Paper / Sepia / Dark** PDF eye-care modes.

<p align="center">
  <img src="docs/assets/theme-tokyo-eyecare.png" alt="Tokyo Night theme with Dark Eye-Care PDF, Vim mode, and 6-theme Appearance Popover" width="100%" />
</p>

### PR-Driven AI Collaboration (Not Blind Rewrites)

Split sprawling paper chats into **anchored thread-per-spot Discussions** — box-annotate directly on the PDF canvas or select source lines with **`Ask AI (⌘K)`** to start a focused Markdown thread. Inside the unified **`Discussions`** tab (`Pending · Ready Proposals · Applied · Closed`), review single in-place **`v1 → v2`** versioned **Plan A / Plan B** Myers word-level diffs, tweak inline with **`Edit & Apply`**, apply non-conflicting proposals in batch with automatic PDF re-compile, or reverse any hunk with exact Undo. Choose per-repo `agent_edit_policy` (`Review First` default, or `Assisted Auto`), protect co-author lines via `git blame`, and customize pluggable `SKILL.md` personas (`presets/personas/`), opt-in YAML rule packs (`presets/rules/`), and shared `Team / Lab` rules.

<p align="center">
  <img src="docs/assets/pr-workbench-midnight.png" alt="PaperOps Midnight proposal review showing Plan A/B Myers word-level side-by-side diff and amber SyncTeX PDF highlight" width="100%" />
</p>

### Pre-Submission Checks & Delivery

- **Static Pre-Submission Audits**: Catch `Overfull \hbox`, unreferenced labels, repeated words, BibTeX gaps / `arXiv` preprints (with optional `--dblp` formal-venue lookup), and PDF-only / visible-`.tex` double-blind leaks.
- **Visual Git History & Milestones**: Initialize Git with a clean LaTeX `.gitignore` directly from `History`, browse per-file commit diffs, tag submission milestones, and restore any prior file version.
- **Clean Submission / arXiv ZIP**: Preview and build sanitized submission archives with in-memory `%` comment stripping, automatic `.bbl` inclusion, and unused asset filtering.

---

## Quick Start

### Start a New Paper (Day-0 Templates) or Import Existing

```bash
# Scaffold from built-in templates (systems-two-col | ml-conference | db-two-col | blank-article)
paperops new my-paper --dir ~/papers/my-paper --template systems-two-col --title "My Paper Title"

# Or register an existing local LaTeX repository
paperops init
paperops add-repo --name my-paper --path /path/to/paper --venue OSDI --advisor "Co-Author Name"
paperops audit --repo my-paper
paperops serve --host 127.0.0.1 --port 8789
```

### Zero-Config TeX Toolchain (No Multi-GB TeX Live Needed)

PaperOps automatically discovers project `Makefile`, `latexmk`, `tectonic`, `~/.tinytex`, `pdflatex`, and `xelatex` (with opt-in `--engine docker` and zero-install external PDF mode for Overleaf Git sync):

```bash
paperops tex doctor                       # Inspect detected engines
paperops tex install --engine tectonic    # ~30 MB Rust binary (auto-fetches .sty packages)
paperops tex install --engine tinytex     # ~150 MB minimal TeX Live for conference .cls templates
```

Optional macOS background daemon (`http://127.0.0.1:8789` across logins):

```bash
bash scripts/install_launchd.sh           # Uninstall anytime: bash scripts/uninstall_launchd.sh
```

---

## Bring Your Own Agent (BYOA)

Connect the AI coding agent you already use — no extra API keys or vendor lock-in. Run `paperops connect <client>` for ready-to-paste setup snippets:

| Agent / IDE | Integration | Quick Setup | Config Template |
| --- | --- | --- | --- |
| **Claude Code** | Standard stdio MCP (10 tools) | `claude mcp add paperops -- paperops mcp` | [`integrations/claude-code/CLAUDE.md`](integrations/claude-code/CLAUDE.md) |
| **Cursor** | Standard stdio MCP + `.mdc` rule | Copy to `.cursor/mcp.json` & `.cursor/rules/` | [`integrations/cursor/`](integrations/cursor/) |
| **Codex CLI** | Standard stdio MCP / CLI | `paperops connect codex` | [`integrations/codex/AGENTS.md`](integrations/codex/AGENTS.md) |
| **OpenCode** | Standard stdio MCP / CLI | `paperops connect opencode` | [`integrations/opencode/AGENTS.md`](integrations/opencode/AGENTS.md) |
| **Antigravity** | Live `paperops watch` + Skill | `paperops connect antigravity --install` | [`skills/paperops/SKILL.md`](skills/paperops/SKILL.md) |

Reusable GitHub Action for automated LaTeX PR checks: [`.github/workflows/paperops-review.yml`](.github/workflows/paperops-review.yml).

---

## Architecture & Privacy

All private state (`paperops.db`, `settings.json`, private `personas/*.md`, and `profiles/*.yaml`) lives strictly under `~/.paperops/` (`PAPEROPS_DATA_DIR`), never inside your paper repositories.

```text
backend/paperops/
├── api.py             # FastAPI app factory & static SPA mount
├── routers/           # repos, files, latex, reviews, git_export, personas_rules, deps
├── tex/               # toolchain, synctex, symbols, diagnostics
├── auditors/          # latex_audit, bib_audit, anon_audit, blame_guard
├── mcp_server.py      # Zero-dependency JSON-RPC 2.0 stdio MCP server (10 tools)
└── cli.py             # Click + Rich CLI (`paperops`)
frontend/src/
├── themes.css         # 6-theme semantic design tokens & Tailwind v4 bridge
├── utils/             # themeManager.ts, cmThemes.ts (synced CM6 + Vim)
├── views/             # 5-tab workbench: OverviewView, WriteView (+ write/), IssuesView (Discussions), BibAnonView (Checks), RulesStudioView
└── components/        # PdfSplitPane, WriteInlineAiModal, InlinePrCard, AppearancePopover, MathSymbolPopover, LiveMathBar, TableBuilderModal, HistoryModal, ExportModal
```

Read [**`docs/ARCHITECTURE.md`**](docs/ARCHITECTURE.md) for data flows and security invariants, and [**`CONTRIBUTING.md`**](CONTRIBUTING.md) to add themes, auditors, or persona presets (`presets/personas/`).

---

## License

Released under the [MIT License](LICENSE).
