# PaperOps Architecture

[← Back to Docs Wiki](README.md)

PaperOps is a **local-first & self-hostable** LaTeX writing and PR-driven AI review workbench. The exact same codebase powers both a zero-config single-player workbench (`127.0.0.1:8789`) and a real-time multiplayer lab server (`--server-mode` with Yjs CRDT co-editing, RBAC, and Admin Ops).

---

## High-Level System Architecture

```mermaid
flowchart TB
    subgraph UI["Modular 5-Tab Web Workbench (React 19 + CodeMirror 6 + PDF.js + KaTeX + Yjs)"]
        LAYOUT["Layout & Hooks (Sidebar, Topbar, useWorkspaceSocket)"]
        WRITE["Write View (cmSetup, useWriteYjsCollab, FileTree, Outline, Search, Toolbar, Modals, Cite Lookup)"]
        DISCUSS["Discussions View (DiscussionRow, DiscussionDetailView, AppliedHistoryFeed, Plan A/B PRs)"]
        CHECKS["Checks View (HotCRP PDF Format Check + Static LaTeX/Bib/Anon Audits)"]
        STUDIO["Personas & Rules Studio (SKILL.md Personas + YAML Rule Packs)"]
        PDF["Split-Pane PDF.js (PdfPageCanvas, PdfToolbar, PdfAnnotatePopover, SyncTeX)"]
    end

    subgraph AGENTS["Open Agent Protocol"]
        WATCH["Live Watch (paperops watch / HTTP long-poll)"]
        MCP["MCP Server (paperops mcp stdio, 10 tools)"]
        GUIDE["Zero-Install HTTP Onboarding (/api/agent-guide + PAT)"]
    end

    subgraph BACKEND["FastAPI Backend (backend/paperops)"]
        APP["api.py (create_app + Auth Middleware + SPA static mount)"]
        ROUTERS["routers/ (repos, files, latex, reviews, git_export, auth, collab, personas_rules, deps)"]
        COLLAB["collab.py (YjsDocRoom + CollabHub + Atomic Debounced Disk Flush)"]
        STORE["store/ (SQLite WAL: base, repos, issues_prs, collab_records, auth)"]
        TEX["tex/ (toolchain, synctex, symbols, diagnostics)"]
        ENGINES["Domain Engines (git_sync, citations, latexdiff_runner, patcher, auditors/, exporter)"]
        CLI["cli/ (common, repo_tex, issues_prs, comments_reviews, watch_remote)"]
    end

    subgraph STORAGE["Two-Layer Storage Isolation"]
        REPO["LaTeX Paper Repo(s) (.tex, .bib, figures/, .git)"]
        PRIVATE["Private Data Dir (~/.paperops/ or server data/)"]
    end

    UI -->|"HTTP REST /api/*"| APP
    UI <-->|"WS /ws/yjs & /ws/workspace"| COLLAB
    WATCH -->|"GET /watch/wait (<50ms)"| APP
    MCP -->|"Direct Store + Engine Calls"| STORE
    GUIDE -->|"Bearer PAT HTTP"| APP
    APP --> ROUTERS
    ROUTERS --> COLLAB
    ROUTERS --> STORE
    ROUTERS --> TEX
    ROUTERS --> ENGINES
    TEX -->|"Read / Atomic Save / Sandboxed Compile"| REPO
    COLLAB -->|"Debounced Atomic Flush"| REPO
    ENGINES -->|"Approved Patches / Git Sync / latexdiff"| REPO
    STORE -->|"SQLite WAL + Encrypted Remotes + Rules/Personas"| PRIVATE
```

---

## Modular Codebase Layout

### Backend (`backend/paperops/`)

| Module | Responsibility |
| --- | --- |
| `api.py` | FastAPI app factory (`create_app`), auth middleware, `/api/agent-guide`, SPA serving |
| `routers/` | 8 domain routers (`repos`, `files`, `latex`, `reviews`, `git_export`, `auth`, `collab`, `personas_rules`) + shared `deps.py` (`AppContext`) |
| `store/` | SQLite WAL persistence package (`base.py`, `repos.py`, `issues_prs.py`, `collab_records.py`, `auth.py`) |
| `cli/` | Click + Rich CLI package (`common.py`, `repo_tex.py`, `issues_prs.py`, `comments_reviews.py`, `watch_remote.py`, `__main__.py`) |
| `collab.py` | `CollabHub` & `YjsDocRoom` (`pycrdt`) for multiplayer CRDT sync, presence, 5s max flush cap, room eviction, and live session revocation |
| `tex/` | Toolchain discovery & sandboxed compilation (`toolchain.py`), pure-Python SyncTeX (`synctex.py`), autocomplete/outline (`symbols.py`), log parser (`diagnostics.py`) |
| `auditors/` | Zero-token auditors: `latex_audit.py`, `bib_audit.py`, `anon_audit.py`, `format_audit.py` (HotCRP presets), `blame_guard.py` |
| `git_sync.py` | Overleaf URL normalization, SSRF guard, authenticated stdlib token encryption (`v1:` Encrypt-then-MAC), `GIT_ASKPASS` pull/push with conflict auto-abort |
| `citations.py` | arXiv / DOI / DBLP citation lookup with DBLP formal-venue promotion and deduplicated `.bib` insertion |
| `latexdiff_runner.py` | Isolated Git archive + `latexdiff --flatten` + sandboxed compile pipeline for red/blue revision PDFs |
| `mcp_server.py` | Zero-dependency JSON-RPC 2.0 stdio MCP server (10 tools) |

### Frontend (`frontend/src/`)

| Module | Responsibility |
| --- | --- |
| `App.tsx` + `components/layout/` + `hooks/` | Workspace orchestration, `Sidebar`, `Topbar`, and `useWorkspaceSocket` presence/mutation sync |
| `components/PdfSplitPane.tsx` + `components/pdf/` | Bundled offline PDF.js Retina viewer (`PdfPageCanvas`, `PdfToolbar`, `PdfAnnotatePopover`) |
| `views/WriteView.tsx` + `views/write/` | CodeMirror 6 IDE (`cmSetup.ts`, `useWriteYjsCollab.ts`, `WriteEditorToolbar`, `WriteFileTreePane`, `WriteOutlinePane`, `WriteSearchPane`, `WriteDiagnosticsDrawer`, `WriteFigureViewer`, `WriteModals`) |
| `views/IssuesView.tsx` + `views/issues/` | Unified Discussions (`types.tsx`, `DiscussionRow`, `DiscussionDetailView`, `AppliedHistoryFeed`) |
| `views/BibAnonView.tsx`, `OverviewView.tsx`, `RulesStudioView.tsx` | HotCRP PDF Format Check & static audits, readiness overview, personas & rule studio |
| Feature Modals (`components/`) | `AddRepoModal` (Overleaf/ZIP/Git/Template), `GitSyncModal`, `ProjectSettingsModal`, `CitationLookupModal`, `HistoryModal` (`latexdiff`), `ExportModal`, `TeamShareModal`, `AdminOpsModal` |

---

## Security & Privacy Invariants

1. **Two-Layer Storage Isolation**: `paperops.db`, `.paperops_secret.key` (`0o600`), private personas/rules, and build caches live strictly inside `PAPEROPS_DATA_DIR`, never inside paper repositories.
2. **Sandboxed LaTeX Execution**: `-no-shell-escape`, `-norc`, `openin_any=p`, `openout_any=p`, stripped secret env vars; `Makefile` execution disabled in `--server-mode` unless `--allow-makefile` is explicitly enabled.
3. **RBAC & Live Revocation**: Every route enforces `owner` / `editor` / `commenter` (or global `admin`) permissions; role downgrades, logouts, password resets, and PAT revocations immediately disconnect active WebSockets (`4401` / `4403`).
4. **Strict Path & Credential Hygiene**: `.git/`, `.latexmkrc`, and `.env*` are blocked across HTTP, Yjs WS, rename, PR apply, and Git restore; Git/Overleaf tokens are encrypted in SQLite (never in `.git/config`) and injected via temporary `0o700` `GIT_ASKPASS` scripts with SSRF IP validation.
5. **Atomic Transactions & File Writes**: Initial admin creation and invite consumption run in SQLite `BEGIN IMMEDIATE` transactions; source writes use temp-file + `os.replace` atomic swaps; ZIP imports enforce streaming size & file-count limits.
