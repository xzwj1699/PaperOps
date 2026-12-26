<div align="center">

# PaperOps

**The Local-First, Day-0 to Camera-Ready LaTeX Writing & PR-Driven AI Review Workbench — Bring Your Own Agent (BYOA)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](pyproject.toml)
[![Local-First](https://img.shields.io/badge/Privacy-Local--First-10B981.svg)](#core-guarantees)
[![BYOA MCP + CLI](https://img.shields.io/badge/Agents-BYOA%20%28MCP%20%2B%20CLI%29-8B5CF6.svg)](#bring-your-own-agent-byoa)

**English** | [**简体中文**](README.zh-CN.md) · [**Architecture**](docs/ARCHITECTURE.md) · [**Contributing**](CONTRIBUTING.md)

</div>

---

PaperOps brings software-engineering Pull Request discipline to academic LaTeX writing. Instead of pasting paragraphs into chat windows or letting AI agents silently rewrite your advisor's prose into generic AI slop, PaperOps combines **0-token deterministic auditing**, **PDF.js bidirectional SyncTeX**, **GitHub-style Issue/PR threads**, **Advisor `git blame` protection locks**, and **private taste distillation**—all powered by **whatever AI coding agent you already pay for**.

<p align="center">
  <img src="docs/assets/hero-split-pdf-synctex.png" alt="PaperOps Split-Pane PDF.js SyncTeX Highlight and Focused Grouped Issues" width="100%" />
  <br />
  <em>Focused Grouped Issues + Markdown Agent Discussion alongside PDF.js Canvas with column-aware SyncTeX line highlighting.</em>
</p>

---

## 30-Second Quickstart

Try the full interactive workbench immediately with the bundled, 100% synthetic two-column **`VectorPulse (Demo)`** paper (complete with pre-compiled PDF, SyncTeX coordinates, deterministic findings, a live Advisor `git blame` protection lock, Plan A/B diffs, and a Markdown discussion thread)—**no TeX Live, no API key, and no Node.js required** when installed from a built wheel:

```bash
# Install with pipx (or pip in a Python 3.11+ virtualenv)
pipx install git+https://github.com/xzwj1699/PaperOps.git
# Or from source:
# git clone https://github.com/xzwj1699/PaperOps.git && cd PaperOps
# bash scripts/build_dist.sh && pip install -e ".[dev]"

# Launch the 30-second zero-config interactive demo at http://127.0.0.1:8789
paperops demo
```

To start a brand-new paper from Day 0 (or register an existing LaTeX repo):

```bash
# Option A — Day-0: Scaffold a new paper from a built-in template (with git init + initial compile)
# Templates: systems-two-col (OSDI/SOSP), ml-conference (NeurIPS/ICML), db-two-col (VLDB/SIGMOD), blank-article
paperops new my-paper \
  --dir ~/papers/my-paper \
  --template systems-two-col \
  --title "My Systems Paper"

# Option B — Import an existing local LaTeX paper repository
paperops init
paperops add-repo \
  --name my-paper \
  --path /path/to/your-latex-paper \
  --main-tex main.tex \
  --bib-file references.bib \
  --venue OSDI \
  --advisor "Prof. Advisor"

paperops audit --repo my-paper          # 0-token offline audit (add --dblp for online arXiv check)
paperops serve --host 127.0.0.1 --port 8789
```

> **4-Stage Day-0 to Camera-Ready Loop**: **`Write`** (built-in CodeMirror 6 LaTeX editor + `Cmd+S` save & compile + bidirectional SyncTeX) → **`Threads`** (PDF box annotations + `Summon AI Review` + Markdown discussions) → **`Changes`** (Plan A/B diffs + Advisor lock + Change Receipts & Undo) → **`Checks`** (0-token LaTeX/Style/BibTeX/Double-Blind pre-submission CI)—all side-by-side with a zero-flicker Split-Pane PDF.

---

## No Local LaTeX Installed? (Zero-TeX & 30 MB Setup)

You do **not** need a multi-gigabyte MacTeX or full TeX Live installation to use PaperOps:

1. **Zero-Install / External PDF Mode**:
   - `paperops demo` ships a pre-compiled 2-page PDF + `.synctex.gz` out of the box.
   - For your own papers, dropping or syncing any externally compiled `.pdf` (and optional `.synctex.gz`, e.g., from **Overleaf Git Sync** or a remote build server) unlocks full **PDF.js Split-Pane Preview, SyncTeX line highlighting, Click-to-Annotate, Plan A/B PR diffs, and all 0-token audits** with zero local TeX installed (`paperops compile --check-only`).
2. **Ultra-Lightweight Local Engines (`paperops tex doctor` & `paperops tex install`)**:
   - **`Tectonic` (~30 MB Rust binary, auto-downloads missing `.sty` packages on demand)**:
     ```bash
     paperops tex install --engine tectonic   # add --dry-run to preview the command first
     ```
   - **`TinyTeX` (~150 MB minimal TeX Live, 100% compatible with OSDI/ACM/IEEE/NeurIPS `.cls` templates)**:
     ```bash
     paperops tex install --engine tinytex    # add --dry-run to preview the command first
     ```
   - **Zero-Config Discovery & Opt-In Docker**: PaperOps automatically discovers project `Makefile`, `latexmk`, `tectonic`, `~/.tinytex` (even without manual `PATH` configuration or inside `launchd`), `pdflatex`, and `xelatex` — check what is detected anytime with `paperops tex doctor`. Container-only compilation is also available via explicit opt-in: `paperops compile --engine docker`.

---

## Visual Tour

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/click-to-annotate.png" alt="PDF.js Click-to-Annotate Inverse SyncTeX" width="100%" />
      <br />
      <strong>Click-to-Annotate (PDF → TeX Inverse SyncTeX)</strong><br />
      Enable <em>Annotate</em> mode (or <code>Alt+Click</code>) anywhere on the PDF canvas to resolve exact <code>file:line</code> coordinates via pure-Python <code>.synctex.gz</code> parsing, file a <code>user</code> Issue, or wake your live agent directly.
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/pr-plan-ab-diff.png" alt="Plan A / Plan B PR Diff Workbench with Advisor Protection Lock" width="100%" />
      <br />
      <strong>Plan A / Plan B PR Workbench + Advisor Lock</strong><br />
      Compare conservative minimal-diff (Plan A) vs. tighter rewrite (Plan B) with word-level diffs, automatic Advisor <code>git blame</code> lock warnings, conflict-checked Apply, 1-click Undo, and Reject-to-Rule taste distillation.
    </td>
  </tr>
</table>

---

## Why PaperOps? (vs. Overleaf & ChatGPT)

| Capability | Overleaf | ChatGPT / Web LLM | **PaperOps** |
| --- | :---: | :---: | :---: |
| **Overleaf-grade LaTeX editor + Day-0 starter templates** | Cloud editor | No | **CodeMirror 6 `Write` (autocomplete, outline, `Cmd+Shift+F`, offline KaTeX, `booktabs` builder, Vim) + `paperops new`** |
| **Themes, Focus Mode & PDF Eye-Care** | Fixed light UI | Basic dark/light | **6 curated themes (`Overleaf`, `Editorial`, `Midnight`, `VS Code`, `Gemini`, `Obsidian`) + PDF Sepia/Dark + Focus Mode** |
| **Zero-token LaTeX / BibTeX / DBLP / Double-Blind audit** | Basic syntax only | Burns tokens, misses files | **Deterministic 0-token auditors + DBLP upgrader + clean Submission ZIP** |
| **Strict read-only review + Plan A/B minimal diffs** | Manual edits | Rewrites whole paragraphs | **Side-by-side / Unified Plan A & B + file-grouped queue + bottom-up batch apply + 1-click Undo** |
| **Advisor `git blame` protection lock + Git History** | Paid Git sync | No | **Blocks >35% rewrite of advisor lines + built-in one-click Git init, diffs & milestones** |
| **Bidirectional SyncTeX (Highlight + Click-to-Annotate)** | Editor jump only | No PDF awareness | **PDF.js canvas + TextLayer + pinch-to-zoom + amber overlays + Click-to-Issue popover** |
| **GitHub-style Issue/PR threads with live agent** | Static comments | Disconnected chat history | **Threaded Markdown discussion + `paperops watch` / MCP** |
| **Learns your personal & advisor writing taste privately** | No | Lost across chats | **Reject-to-Rule distilled into private `~/.paperops/`** |
| **Bring Your Own Agent (zero extra API billing)** | Paid add-on | Separate subscription | **Native MCP + CLI + Live Watch for your existing agent** |

---

## Bring Your Own Agent (BYOA)

PaperOps ships a zero-dependency **JSON-RPC 2.0 stdio MCP server (`paperops mcp`)**, a JSON-first **CLI (`paperops`)**, and ready-to-use templates in [`integrations/`](integrations/). Run `paperops connect <client>` to print copy-ready setup snippets:

| AI Agent / IDE | Transport | Quick Setup | Template |
| --- | --- | --- | --- |
| **Antigravity** | Single-Conversation Live Watch (`paperops watch`) + Skill | `paperops connect antigravity --install` | [`skills/paperops/SKILL.md`](skills/paperops/SKILL.md) |
| **Claude Code** | Standard stdio MCP (`paperops mcp`) | `claude mcp add paperops -- paperops mcp` | [`integrations/claude-code/CLAUDE.md`](integrations/claude-code/CLAUDE.md) |
| **Cursor** | Standard stdio MCP + `.mdc` Rule | Copy to `.cursor/mcp.json` & `.cursor/rules/` | [`integrations/cursor/`](integrations/cursor/) |
| **OpenAI Codex CLI** | Standard stdio MCP / CLI | `paperops connect codex` | [`integrations/codex/AGENTS.md`](integrations/codex/AGENTS.md) |
| **OpenCode** | Standard stdio MCP / CLI | `paperops connect opencode` | [`integrations/opencode/AGENTS.md`](integrations/opencode/AGENTS.md) |

### Built-in MCP Tools (`paperops mcp`)

Zero extra dependencies (`protocolVersion: "2024-11-05"`), exposing 10 safe review tools:

| MCP Tool | Purpose |
| --- | --- |
| `paperops_list_repos` | List registered paper repos + active `review_language` (`zh` / `en`) |
| `paperops_audit_repo` | Run 0-token LaTeX, BibTeX (`run_dblp`), double-blind, and style audits |
| `paperops_get_inbox` | Fetch pending author comments & `pending_review_requests` (`Summon AI Review`), enriched with `review_language` and LaTeX context |
| `paperops_get_context` | Read surrounding `.tex` lines + estimated PDF page + SyncTeX `highlight_boxes` |
| `paperops_list_issues` | Filter open/resolved issues by `source` or `severity` |
| `paperops_check_blame_lock` | Check Advisor `git blame` protection on a file/line span before drafting edits |
| `paperops_create_pr` | Submit Plan A / Plan B minimal-diff PRs into SQLite (never mutates `.tex` on disk) |
| `paperops_reply_comment` | Post a Markdown reply into an Issue/PR thread (`resolve_comment_id`, optional `linked_pr_id`, optional `attachments` for inline figure previews) |
| `paperops_record_change` | Record a verifiable Change Receipt (`summary`, `files_changed`, optional `before_images`, `after_images`, `diff_text`) after a user-approved edit |
| `paperops_complete_review_request` | Mark a queued AI Deep Review request (`rev_...`) as completed (`issues_created`) after filing high-signal Threads |

---

## Core Guarantees

1. **Thread-First Two-Boundary Contract (Read-Only Before Approval + Verifiable Change Receipts After)**:
   - **Before approval**: Strictly read-only on manuscript and figure files—agents file findings (`paperops issue add`), propose Plan A / Plan B `.tex` diffs (`paperops pr create` / `paperops_create_pr`), or attach matplotlib/plot previews (`--attach`), all reviewable **inline inside the Issue thread** without tab-switching.
   - **After explicit user approval**: Applying a `.tex` PR (conflict-checked with SQLite snapshot) or executing a user-approved chart/script edit recorded via `paperops change record` (`paperops_record_change`) attaches a verifiable **Change Receipt card** (modified files, optional Before/After previews, diff, and 1-click **Undo / Revert**) directly in the thread and the **Changes** history feed.
2. **Advisor `git blame` Protection Lock**: Automatically inspects `git blame --line-porcelain` (for `--advisor` authors) and `git diff <base_ref>`. Any PR touching protected lines with a **>35% word-level rewrite ratio** sets `guard_blocked: true` and refuses apply unless you explicitly pass `--force`.
3. **Clean `Threads` vs `Checks` Separation + Pluggable `SKILL.md` Reviewer Personas**:
   - **`Threads` (`审阅线索`)**: Houses only high-signal human PDF notes (`user`), curated AI reviews (`advisor` / `pc` / `de_ai`), and imported external feedback (`external`)—zero mechanical rule noise! Click **`Summon AI Review`** (`✨ 召唤 AI 审稿`) to choose scope (full paper or specific `.tex`) and any enabled **Reviewer Personas** (or a free-form `focus_note`), waking your live `paperops watch` session immediately with the injected `persona_prompts`.
   - **Pluggable Markdown / `SKILL.md` Personas (`Personas & Rules`)**: Ships 4 discipline-neutral starter personas (`venue-reviewer`, `claims-logic`, `writing-deai`, `devils-advocate`), supports private `~/.paperops/personas/*.md` and repo-shared `.paperops/personas/*.md`, and imports any GitHub `SKILL.md`, Cursor `.mdc`, Markdown, or YAML prompt via `paperops persona import` or the Web UI (plus ready-to-import community presets in [`presets/personas/`](presets/personas/) for OSDI/SOSP, NeurIPS/ICML, and Theory/Formal Proofs).
   - **`Checks` (`投稿体检`)**: Unified Pre-Submission CI view consolidating all 0-token deterministic audits (**LaTeX & Style** grouped by `rule_id` with **1-click Mute Rule**, **BibTeX** + `--dblp` formal-venue lookup, **Double-Blind Anonymity**, and PDF compile metrics).
4. **Overleaf-Grade `Write` Editor, 6 Curated Themes & Bidirectional SyncTeX**:
   - **Writing Superpowers**: Bundled **CodeMirror 6** LaTeX editor with a collapsible hierarchical directory tree, document outline, cross-file search (`Cmd+Shift+F`), clickable compile diagnostics drawer, semantic LaTeX autocomplete (`\cite`, `\ref`, `\includegraphics`), drag-and-drop asset manager, **offline KaTeX math symbol palette & live math preview**, and a visual **`booktabs` table builder**.
   - **6 Curated Themes + Editor Craft + PDF Eye-Care**: Switch seamlessly (with zero flash) between **PaperOps Midnight**, **Overleaf Classic**, **Editorial Paper**, **Gemini Clean**, **VS Code / Tokyo Night**, and **Mono Obsidian** (plus `Auto` system follow), customize editor font/size/line-height, toggle **Vim keymap** (`@replit/codemirror-vim`) and **Overleaf Focus Mode**, and cycle PDF Eye-Care (`Paper` / `Sepia` / `Dark`).
   - **PDF.js Canvas + SyncTeX**: Native TextLayer selection/copy, trackpad two-finger pinch-to-zoom, column-aware forward amber highlights, and inverse click/box-to-TeX annotation & **Edit Source** jump.
   - **One-Click Git Init, Version History & Submission ZIP**: Initialize Git with a safe LaTeX `.gitignore` directly from `History`, browse commit diffs/milestones/restore, and build clean double-blind submission ZIP packages.
5. **Reject-to-Rule Taste Distillation & Privacy Isolation**: Rejecting a PR with feedback (`--distill`) turns your preference into a reusable `StyleRule`. All personal/advisor profiles (`personal.yaml`, `advisor.yaml`), settings (`settings.json`), and `paperops.db` live strictly in `~/.paperops/` (`PAPEROPS_DATA_DIR` / `PAPEROPS_HOME`)—**never committed into your paper repositories**.
6. **Inline Figure Previews & Click-to-Zoom Lightbox**: Attach generated matplotlib/plot comparison images via `paperops comment add ... --attach /path/to/preview.png` (repeatable) or MCP `paperops_reply_comment(..., attachments=[...])` (or reference allowlisted local preview images). Images render inline on crisp white-backed cards inside the comment thread with a click-to-zoom fullscreen lightbox—making transparent academic figures immediately legible.
7. **Bilingual `中文 / EN` Workbench**: Toggle the UI and agent `review_language` between Chinese and English (`GET/PATCH /api/settings`) while always preserving quoted paper excerpts and LaTeX diffs verbatim in English.

---

## Architecture

See [**`docs/ARCHITECTURE.md`**](docs/ARCHITECTURE.md) for the full modular system diagram (`backend/paperops/{routers,tex,auditors}/`, `frontend/src/views/write/`, data flows, and security invariants).

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  PaperOps Multi-Theme Workbench (React 19 + CM6 + PDF.js + KaTeX, :8789)   │
│  [Overview] [Write] → [Threads] → [Changes] → [Checks] [Personas & Rules]  │
│  + Resizable PDF.js Split-Pane (TextLayer, Eye-Care, Bidirectional SyncTeX)│
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ REST API + CLI (`paperops`) + MCP (`paperops mcp`)
┌───────────────────────────────▼────────────────────────────────────────────┐
│  FastAPI Backend (`backend/paperops`)                                      │
│  ├── Modular Routers (`routers/{repos,files,latex,reviews,git_export,...}`)│
│  ├── Modular TeX & SyncTeX (`tex/{toolchain,synctex,symbols,diagnostics}`) │
│  ├── Deterministic Auditors (`auditors/{latex,bib,anon,blame_guard}`)      │
│  ├── Patcher, Git History, Asset Manager, Submission Exporter & Distiller  │
│  └── Live Single-Conversation Watcher (`paperops watch`: <50ms long-poll)  │
└───────────────┬───────────────────────────────────┬────────────────────────┘
                │ Read-only / Approved PR Patches   │ Private Local State
┌───────────────▼───────────────┐   ┌───────────────▼────────────────────────┐
│  Your LaTeX Paper Repo(s)     │   │  ~/.paperops/  (PAPEROPS_DATA_DIR)     │
│  main.tex, sections/*.tex,    │   │  ├── paperops.db (SQLite WAL)          │
│  references.bib               │   │  ├── settings.json (ui/review lang)    │
└───────────────────────────────┘   │  ├── personas/*.md (SKILL.md compat)   │
                                    │  └── profiles/                         │
                                    │      ├── personal.yaml                 │
                                    │      ├── advisor.yaml                  │
                                    │      └── builtin_overrides.yaml        │
                                    └────────────────────────────────────────┘
```

---

## CLI Reference

Every operational command supports `--json` for agent and CI scripting.

```bash
# Quickstart demo, MCP server & client setup
paperops demo [--port 8789] [--dir PATH] [--no-browser] [--reset] [--setup-only] [--json]
paperops mcp [--data-dir PATH]
paperops connect [list|claude-code|cursor|codex|opencode|antigravity] [--install]

# Workspace setup, Day-0 scaffolding, deterministic audit & compile check
paperops init [--data-dir PATH]
paperops new <NAME> --dir <PATH> [--template systems-two-col|ml-conference|db-two-col|blank-article] \
  [--venue "..."] [--title "..."] [--no-git] [--no-compile] [--json]
paperops add-repo --name NAME --path PATH [--main-tex main.tex] [--bib-file references.bib] \
  [--venue generic] [--advisor AUTHOR]... [--base-ref REF] [--json]
paperops audit [--repo ID_OR_NAME] [--dblp | --no-dblp] [--json]
paperops compile [--repo ID_OR_NAME] [--engine auto|makefile|latexmk|tectonic|pdflatex|xelatex|docker] [--check-only] [--json]
paperops tex doctor [--json]
paperops tex install --engine tectonic|tinytex [--dry-run] [--json]
paperops section set [--repo ID_OR_NAME] --file FILE --status unreviewed|in_progress|verified [--title TITLE] [--json]
paperops serve [--host 127.0.0.1] [--port 8789] [--reload]

# Structured issues (Threads vs Checks)
paperops issue list [--repo ID_OR_NAME] [--source audit|advisor|pc|de_ai|bib|anon|user|external] \
  [--severity critical|major|minor|style] [--status open|pr_ready|resolved|rejected|dismissed] [--json]
paperops issue add [--repo ID_OR_NAME] --file FILE --line-start N [--line-end M] \
  --source advisor --severity major --title "..." [--rationale "..."] [--snippet "..."] [--json]
paperops issue dismiss <ISSUE_ID> [--status dismissed|resolved|rejected|open] [--json]

# AI Deep Review requests (`Summon AI Review`)
paperops review list [REPO] [--repo ID_OR_NAME] [--pending] [--status pending|completed|cancelled] [--json]
paperops review complete <REQ_ID> [--issues-created N] [--json]

# Minimal-diff Plan A / Plan B PRs (supports --original-file / --plan-a-file / --plan-b-file)
paperops pr list [--repo ID_OR_NAME] [--status open|applied|rejected|reverted] [--json]
paperops pr create [--repo ID_OR_NAME] [--issue-id ID] --file FILE --line-start N [--line-end M] \
  --persona advisor --original "..." --plan-a-title "..." --plan-a "..." \
  [--plan-b-title "..." --plan-b "..."] [--selected A|B] [--supersedes OLD_PR_ID]... [--json]
paperops pr apply <PR_ID> [--option A|B] [--force] [--json]
paperops pr revert <PR_ID> [--json]
paperops pr reject <PR_ID> --reason "..." [--distill --save-rule --scope personal|advisor] [--json]

# GitHub-style comment threads, inbox & single-conversation live watcher
paperops watch [REPO] [--repo ID_OR_NAME] [--url http://127.0.0.1:8789] [--max-wait 3600] [--timeout 25] [--json]
paperops inbox [REPO] [--repo ID_OR_NAME] [--json]
paperops comment list [REPO] [--repo ID_OR_NAME] [--target-type issue|pr] [--target-id ID] [--pending] [--json]
paperops comment add [REPO] --target-type issue|pr --target-id ID --author agent --kind reply \
  --resolve-comment-id <CID> [--linked-pr-id <PR_ID>] [--attach /path/to/preview.png]... --body "..." [--json]

# Verifiable Change Receipts (after user-approved edits, or auto-recorded on PR apply)
paperops change record [REPO] [--repo ID_OR_NAME] --summary "..." [--issue-id ID] \
  [--files a.py,b.pdf] [--before-img PATH]... [--after-img PATH]... [--diff-text "..."] [--no-resolve] [--json]
paperops change list [REPO] [--repo ID_OR_NAME] [--issue-id ID] [--status applied|reverted] [--json]

# Pluggable Markdown / SKILL.md Reviewer Personas (`presets/personas/` ships starter examples)
paperops persona list [--repo ID_OR_NAME] [--json]
paperops persona import <FILE_PATH> [--scope personal|repo] [--repo ID_OR_NAME] [--json]

# Private taste distillation
paperops distill [--reason "..." --scope personal|advisor] [--brain-dir PATH --conv-id UUID...] [--save] [--json]
```

### Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `PAPEROPS_DATA_DIR` / `PAPEROPS_HOME` | Private directory for `paperops.db`, `settings.json`, and `profiles/*.yaml` | `~/.paperops` |
| `PAPEROPS_LLM_API_KEY` | Optional OpenAI-compatible API key (standalone/CI mode only) | _(unset)_ |
| `PAPEROPS_LLM_BASE_URL` | Optional OpenAI-compatible API base URL | `https://api.openai.com/v1` |
| `PAPEROPS_LLM_MODEL` | Optional model identifier | `gpt-4o-mini` |

---

## macOS Always-On Daemon (`launchd`)

Keep the PaperOps Web Workbench running automatically across logins on macOS (`http://127.0.0.1:8789`):

```bash
# Install and start ~/Library/LaunchAgents/com.paperops.daemon.plist
bash scripts/install_launchd.sh

# Check daemon status and logs (~/.paperops/daemon.{out,err}.log)
launchctl list | grep com.paperops.daemon
curl -sf http://127.0.0.1:8789/api/health

# Stop and remove the launchd daemon
bash scripts/uninstall_launchd.sh
```

---

## GitHub Action (`paperops-review.yml`)

Add automated 0-token deterministic LaTeX/BibTeX/double-blind PR review comments to any paper repository using [`.github/workflows/paperops-review.yml`](.github/workflows/paperops-review.yml):

```yaml
name: LaTeX Paper Audit
on:
  pull_request:
    paths: ["**/*.tex", "**/*.bib"]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    uses: xzwj1699/PaperOps/.github/workflows/paperops-review.yml@main
    with:
      paper-path: "."
      main-tex: "main.tex"
      bib-file: "references.bib"
      venue: "OSDI"
      check-dblp: false
      fail-on-critical: true
```

---

## Development, Contributing & Packaging

Contributions are warmly welcome! Read [**`CONTRIBUTING.md`**](CONTRIBUTING.md) for the full repository map, how to add new UI themes (`themes.css` / `cmThemes.ts`), auditors, or community persona presets (`presets/personas/`), and PR guidelines.

```bash
# Build frontend + sync into backend/paperops/_web_dist/ (for single-package wheel)
bash scripts/build_dist.sh

# Run full pytest suite
pytest -v

# Build a self-contained Node-free Python wheel
pip wheel --no-deps .
```

---

## License

Released under the [MIT License](LICENSE).
