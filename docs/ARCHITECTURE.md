# PaperOps Architecture

PaperOps is a **local-first, Day-0 to Camera-Ready** LaTeX writing and PR-driven AI review workbench. It runs entirely on the author's machine (`127.0.0.1:8789`), keeps private state strictly outside paper repositories, and connects to any external AI coding agent via **Bring Your Own Agent (BYOA)** protocols (MCP stdio, CLI, and `<50ms` single-conversation long-poll).

---

## High-Level System Architecture

```mermaid
flowchart TB
    subgraph UI["Local Multi-Theme 5-Tab Web Workbench (React 19 + CodeMirror 6 + PDF.js + KaTeX)"]
        WRITE["Write View (write/ sub-panes + CM6 + Vim + Ask AI Cmd+K + Math/Table)"]
        DISCUSS["Discussions View (Pending / Ready Proposals / Applied / Closed + v1->v2 Inline PRs & Batch Apply)"]
        CHECKS["Checks View (Static LaTeX/Style + BibTeX + Double-Blind)"]
        STUDIO["Personas & Rules Studio (SKILL.md Importer + YAML Rule Packs + Team/Lab Rules)"]
        PDF["Split-Pane PDF.js Canvas (TextLayer + SyncTeX + Eye-Care)"]
        THEME["6-Theme Engine (themes.css + cmThemes.ts + AppearancePopover)"]
    end

    subgraph AGENTS["Bring Your Own Agent (BYOA)"]
        WATCH["Antigravity / Codex (paperops watch long-poll)"]
        MCP["Claude Code / Cursor / OpenCode (paperops mcp stdio, 10 tools)"]
        CLI["paperops CLI (Click + Rich, --json)"]
    end

    subgraph BACKEND["FastAPI Backend (backend/paperops)"]
        APP["api.py (create_app + SPA static mount)"]
        ROUTERS["routers/ (repos, files, latex, reviews, git_export, personas_rules, deps)"]
        TEX["tex/ (toolchain, synctex, symbols, diagnostics)"]
        AUDIT["auditors/ (latex_audit, bib_audit, anon_audit, blame_guard)"]
        CORE["Core Engines (patcher, personas, rules, distiller, git_history, exporter, asset_manager)"]
    end

    subgraph STORAGE["Two-Layer Storage Isolation"]
        REPO["LaTeX Paper Repo(s) (.tex, .bib, figures/, .git, .paperops/personas/)"]
        PRIVATE["Private Local State (~/.paperops/ via PAPEROPS_DATA_DIR)"]
    end

    UI -->|"HTTP REST /api/*"| APP
    WATCH -->|"GET /watch/wait (<50ms)"| APP
    MCP -->|"Direct Store + Engine Calls"| CORE
    CLI -->|"Direct Store / HTTP"| CORE
    APP --> ROUTERS
    ROUTERS --> TEX
    ROUTERS --> AUDIT
    ROUTERS --> CORE
    TEX -->|"Read / Atomic Save / Compile"| REPO
    AUDIT -->|"Read-Only Scan + git blame"| REPO
    CORE -->|"Approved Patches + Git Snapshots"| REPO
    CORE -->|"SQLite WAL + profiles/*.yaml + personas/*.md + settings.json"| PRIVATE
```

---

## Core Subsystems

### 1. FastAPI Router Layer (`backend/paperops/routers/`)

`backend/paperops/api.py` is a slim application factory (`create_app()`) that mounts 6 domain routers, configures CORS, and serves the built SPA (`frontend/dist/` in dev mode, falling back automatically to wheel-packaged `backend/paperops/_web_dist/`):

| Router | Responsibility |
| --- | --- |
| `deps.py` | Shared `PaperOpsStore` factory, in-memory async watcher hub (`_watch_events`), strict path-containment helpers, error mapping |
| `repos.py` | Repo CRUD, Day-0 template scaffolding (`POST /api/repos/create`), section review tracking, `/api/health`, `/api/settings` |
| `files.py` | Hierarchical file listing, atomic read/write/create (`GET/PUT /file`), asset upload/rename/delete/mkdir, cross-file search |
| `latex.py` | Zero-config TeX doctor/install, compilation, PDF streaming, forward/inverse/box SyncTeX, repo symbols, document outline, 0-token audit |
| `reviews.py` | Issues (`thread` vs `check`), PR proposals (Plan A/B, overlap detection, bottom-up batch apply/dismiss, revert), Change Receipts, comments, `review_requests`, `watch/wait` |
| `git_export.py` | One-click Git init (with LaTeX `.gitignore`), commit timeline, diffs, milestones, restore, and clean submission ZIP preview/export |
| `personas_rules.py` | 3-layer `SKILL.md`-compatible reviewer personas CRUD/import/export, StyleRules CRUD, and Reject-to-Rule taste distillation |

### 2. Modular TeX & SyncTeX Engine (`backend/paperops/tex/`)

Re-exported via `backend/paperops/latex_compiler.py` for full backward compatibility:

- **`toolchain.py`**: Zero-config discovery across `PATH`, `~/.tinytex`, `/Library/TeX/texbin`, and Homebrew (`Makefile` → `latexmk` → `tectonic` → `pdflatex` → `xelatex`, with `docker` strictly opt-in). Home directory paths are contracted to `~` in API payloads.
- **`synctex.py`**: Pure-Python cached `.synctex(.gz)` coordinate engine requiring zero local TeX Live installation. Computes column-aware forward highlight boxes (`tex_to_pdf_boxes`, never merging across two-column gutters) and inverse click/box-to-TeX resolution (`pdf_point_to_tex`, `pdf_box_to_tex`).
- **`symbols.py`**: Parses `.tex` and `.bib` files to supply CodeMirror semantic autocomplete (`\cite`, `\ref`, `\includegraphics`, macros) and the hierarchical document outline tree.
- **`diagnostics.py`**: Parses `.log` file-include stacks to attribute `Overfull \hbox`, LaTeX errors, and undefined references/citations to exact source files and line numbers.

### 3. Deterministic Auditors & Blame Guard (`backend/paperops/auditors/`)

All deterministic checks consume **0 LLM tokens**:
- **`latex_audit.py`**: `Overfull \hbox`, unreferenced labels, repeated words, high parenthetical density (>3.0/100 words), em-dash overuse, terminology drift, and active `StyleRule` regexes.
- **`bib_audit.py`**: Pure-Python `.bib` parser flagging duplicates, missing required fields, and `arXiv`/`CoRR` preprints, plus optional bounded-concurrency DBLP lookups (`--dblp`).
- **`anon_audit.py`**: Double-blind leak detector scoped strictly to compiled PDF metadata and uncommented `.tex` prose (avoiding false positives from build scripts).
- **`blame_guard.py`**: Inspects `git blame --line-porcelain` (for configured `--advisor` authors) and `git diff <base_ref>`. Any PR touching protected lines with a word-level rewrite ratio **>35%** sets `guard_blocked = True`.

### 4. Multi-Theme Frontend Workbench (`frontend/src/`)

- **6-Theme Semantic Design System (`themes.css`, `themeManager.ts`, `cmThemes.ts`)**: Drives 6 curated themes (`midnight`, `overleaf`, `editorial`, `gemini`, `vscode`, `obsidian`) + system `auto` mode, persisted in `localStorage` with a pre-paint `<script>` in `index.html` to eliminate flash. CodeMirror 6 themes, font family/size/line-height, and optional Vim keymaps (`@replit/codemirror-vim`) reconfigure live via `Compartment` without losing cursor position or unsaved edits.
- **5-Tab Unified Workbench (`Overview | Write | Discussions | Checks | Personas & Rules`)**:
  - **Modular `WriteView` (`src/views/write/`)**: Splits the Overleaf-grade editor into focused sub-panes (`WriteFileTreePane`, `WriteOutlinePane`, `WriteSearchPane`, `WriteDiagnosticsDrawer`, `WriteFigureViewer`) alongside a floating **`Ask AI (⌘K)`** selection bubble (`WriteInlineAiModal`), offline KaTeX math tools (`MathSymbolPopover`, `LiveMathBar`), and a visual `booktabs` table builder (`TableBuilderModal`).
  - **Unified `Discussions` (`IssuesView.tsx` + `InlinePrCard.tsx`)**: Consolidates anchored review threads, standalone PRs, in-place **`v1 → v2`** versioned Plan A/B diffs (`Edit & Apply`, auto-compile PDF on apply, non-conflicting batch apply), and `Applied` Change Receipts with exact reverse-hunk Undo into a single tabbed view (`Pending · Ready Proposals · Applied · Closed`).
  - **Personas & Opt-In Rule Packs (`RulesStudioView.tsx`)**: Manages pluggable `SKILL.md` personas (`presets/personas/`), opt-in YAML rule packs (`presets/rules/`), and role-neutral `Team / Lab` rules alongside per-repo `agent_edit_policy` (`Review First` default / `Assisted Auto`).
- **PDF.js Canvas Split-Pane (`PdfSplitPane.tsx`)**: Bundled local PDF.js worker (zero CDN), Retina canvas + pixel-aligned TextLayer, two-finger pinch-to-zoom, PDF Eye-Care filters (`paper` / `sepia` / `dark`), forward SyncTeX amber overlays, and inverse click/box-to-TeX annotation popovers.

---

## Key Data Flows

### Single-Conversation Live Review Loop (`paperops watch`)

1. The author starts `paperops watch --repo <Name> --json` once inside their active AI agent session (or via MCP `paperops_get_inbox`).
2. `paperops watch` long-polls `GET /api/repos/{id}/watch/wait?timeout=25`, updating the in-memory heartbeat (`watcher_connected: true`, 180s TTL).
3. When the author posts a comment (`@Agent` / `Request PR`) or clicks **`Summon AI Review`** (`POST /review-requests`), FastAPI persists the item in SQLite and triggers the repo's `asyncio.Event`—waking `paperops watch` in **<50ms** without spawning any extra agent conversations.
4. The agent receives the enriched JSON payload (including `review_language` and resolved `persona_prompts`), inspects `.tex` files read-only, files Issues / Plan A–B PRs / replies via CLI or MCP, and immediately re-arms `paperops watch`.

### Thread-First Agent Collaboration 2.0 & Undo Flow

1. **Per-Repo Edit Policy (`agent_edit_policy`)**: Defaults to **`Review First`** (agents stay strictly read-only and submit Plan A / Plan B `PRProposal` records — revising in place as `v1 → v2` inside the same thread — or inline `--attach` figure previews), with an explicit opt-in **`Assisted Auto`** mode for trusted autonomous edits recorded via Change Receipts.
2. **Apply / Edit & Apply / Record**:
   - Applying a `.tex` PR (`POST /api/prs/{id}/apply`, inline `Edit & Apply`, or bottom-up `POST /api/repos/{id}/prs/batch-apply` for non-conflicting proposals) verifies verbatim `original_text` matching, stores exact revert metadata/snapshots in SQLite, writes atomically, auto-creates a `ChangeReceipt`, and optionally auto-compiles the PDF.
   - Executing a user-approved script/figure edit records a `ChangeReceipt` via `paperops change record` / `paperops_record_change` (storing Before/After attachment images and `git diff HEAD` metadata).
3. **Exact Undo**: Reverting a PR or Change Receipt restores the reverse-hunk / pre-apply snapshot or path-validated `git checkout HEAD -- <files>` and reopens the linked discussion thread.

---

## Security & Privacy Invariants

1. **Two-Layer Storage Isolation**: Private personal/advisor rules (`~/.paperops/profiles/*.yaml`), custom personas (`~/.paperops/personas/*.md`), user settings (`settings.json`), image attachments (`attachments/`), and `paperops.db` live strictly inside `PAPEROPS_DATA_DIR` (`~/.paperops/`), never inside a paper repository.
2. **Strict Path Containment & Extension Allowlists**:
   - File read/write/create/delete/rename and Git checkout endpoints resolve symlinks and reject any path escaping `repo.path` with HTTP `400`.
   - File write/create endpoints restrict modifications to LaTeX/text extensions (`{.tex, .bib, .sty, .cls, .bst, .txt, .md}` and `Makefile`).
   - `/api/local-image` strictly requires both raw and symlink-resolved extensions in `{.png, .jpg, .jpeg, .webp, .gif, .svg}` inside explicitly allowlisted roots (`~/.paperops/`, registered repo roots, agent scratch dir, `/tmp`), returning HTTP `403` otherwise.
3. **Zero Secret Exposure**: Status endpoints (`/api/agent/status`, `/api/tex/status`) never return environment secrets, auth tokens, or raw local home directory prefixes (paths are contracted to `~`).
4. **Atomic File Writes**: All editor saves and PR patches write safely without truncating files on crash, and `POST /api/repos/create` refuses to overwrite non-empty directories (`HTTP 409`).
