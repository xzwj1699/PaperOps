# Contributing to PaperOps

Thank you for contributing to **PaperOps**! PaperOps is a local-first, Day-0 to Camera-Ready LaTeX writing and PR-driven AI review workbench designed to stay lightweight, modular, and 100% privacy-preserving.

---

## Local Development Setup

### Prerequisites

- **Python 3.11+**
- **Node.js 20+** and `npm`
- **Git**
- *(Optional)* A lightweight TeX engine (`paperops tex install --engine tectonic` or `tinytex`) — **not required** to run tests or `paperops demo`.

### 1. Clone & Install Backend (Editable)

```bash
git clone https://github.com/<org>/paperops.git
cd paperops

python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -e ".[dev]"
```

### 2. Install & Run Frontend (Vite Dev Server)

```bash
cd frontend
npm install
npm run dev      # http://127.0.0.1:5173 (proxies /api -> http://127.0.0.1:8789)
```

In a second terminal, launch the FastAPI backend with auto-reload:

```bash
source .venv/bin/activate
paperops serve --host 127.0.0.1 --port 8789 --reload
```

### 3. Build Single-Package Web Bundle (`_web_dist`)

`paperops serve` serves `frontend/dist/` during development and falls back to packaged `backend/paperops/_web_dist/` in built wheels. Before building a wheel or verifying the packaged daemon:

```bash
bash scripts/build_dist.sh
```

---

## Repository Map

```text
paperops/
├── backend/paperops/
│   ├── api.py                 # Crisp FastAPI entrypoint (create_app, CORS, SPA mount, compat re-exports)
│   ├── routers/               # Modular REST API routers
│   │   ├── deps.py            # Shared store, watcher hub, path containment, error helpers
│   │   ├── repos.py           # Repo CRUD, templates, sections, health, demo/onboarding
│   │   ├── files.py           # File tree, read/save, assets, upload, rename, delete, mkdir, search
│   │   ├── latex.py           # TeX doctor/install, compile, PDF stream, SyncTeX, symbols, outline, audit
│   │   ├── reviews.py         # Issues, PRs (apply/reject/batch/undo/receipts), comments, review requests, watch
│   │   ├── git_export.py      # Git history, commit, diff, restore, milestone, one-click git init, export zip
│   │   └── personas_rules.py  # Pluggable personas CRUD/import/export, rules CRUD, taste distillation
│   ├── tex/                   # Modular LaTeX & SyncTeX engine (re-exported via latex_compiler.py)
│   │   ├── toolchain.py       # Zero-config TeX discovery (Makefile/latexmk/tectonic/TinyTeX/pdflatex/docker)
│   │   ├── synctex.py         # Pure-Python .synctex(.gz) forward/inverse/box geometry engine
│   │   ├── symbols.py         # Repo symbols (\label/\cite/\includegraphics) & document outline extractor
│   │   └── diagnostics.py     # .log include-stack parser (errors, Overfull \hbox, undefined refs/cites)
│   ├── auditors/              # 0-token deterministic pre-submission auditors
│   │   ├── latex_audit.py     # Overfull, unreferenced labels, repeated words, parenthetical density, StyleRules
│   │   ├── bib_audit.py       # Pure-Python .bib parser + optional DBLP formal-venue upgrader
│   │   ├── anon_audit.py      # Double-blind anonymity scanner (uncommented .tex + PDF metadata)
│   │   └── blame_guard.py     # Advisor git-blame / git-diff protection lock (>35% rewrite guard)
│   ├── store.py               # SQLite WAL persistence (auto-migrated, ~/.paperops/paperops.db)
│   ├── models.py              # Pydantic v2 domain models and API schemas
│   ├── patcher.py             # Conflict-checked minimal-diff applier + SQLite snapshot Undo
│   ├── personas.py            # 3-layer SKILL.md / .mdc / Markdown persona loader & importer
│   ├── rules.py               # Builtin + private personal/advisor YAML rule loader & settings
│   ├── distiller.py           # Reject-to-Rule & transcript taste distillation
│   ├── asset_manager.py       # Safe asset upload, rename, delete, mkdir
│   ├── git_history.py         # Git init (.gitignore), history, diffs, milestones, restore
│   ├── exporter.py            # Clean double-blind submission ZIP preview & builder
│   ├── templates.py           # Day-0 LaTeX starter templates (OSDI/SOSP, NeurIPS/ICML, VLDB/SIGMOD, Blank)
│   ├── mcp_server.py          # Zero-dependency JSON-RPC 2.0 stdio MCP server (10 tools)
│   ├── cli.py                 # Click + Rich CLI entrypoint (`paperops`)
│   ├── demo.py & demo_assets/ # 100% synthetic VectorPulse 2-page interactive demo paper
│   └── llm_runner.py          # Agent-native prompt generator + optional OpenAI-compatible helper
├── frontend/src/
│   ├── themes.css             # 6-theme semantic CSS token & Tailwind v4 color-scale bridge
│   ├── utils/
│   │   ├── themeManager.ts    # Appearance state (theme, auto, PDF eye-care, editor font/size/lineHeight/Vim)
│   │   └── cmThemes.ts        # Hand-crafted CodeMirror 6 themes & highlight styles for all 6 themes
│   ├── views/
│   │   ├── WriteView.tsx      # CodeMirror 6 LaTeX editor + toolbar + modals
│   │   ├── write/             # Cohesive WriteView sub-panes
│   │   │   ├── WriteFileTreePane.tsx
│   │   │   ├── WriteOutlinePane.tsx
│   │   │   ├── WriteSearchPane.tsx
│   │   │   ├── WriteDiagnosticsDrawer.tsx
│   │   │   └── WriteFigureViewer.tsx
│   │   ├── OverviewView.tsx   # Balanced 4-card KPI dashboard & per-section review progress
│   │   ├── IssuesView.tsx     # Unified Discussions view (Pending / Ready Proposals / Applied / Closed, v1->v2 InlinePrCard, batch apply)
│   │   ├── BibAnonView.tsx    # Unified Pre-Submission Checks (LaTeX/Style, BibTeX, Double-Blind)
│   │   └── RulesStudioView.tsx# Personas & Rules Studio (SKILL.md importer, YAML rule packs, Team/Lab rules)
│   └── components/            # Shared UI (PdfSplitPane, WriteInlineAiModal, InlinePrCard, AppearancePopover, HistoryModal, ExportModal,
│                              # MathSymbolPopover, LiveMathBar, TableBuilderModal, DiffViewer, CommentThread, ...)
├── presets/
│   ├── personas/              # Community-sharable SKILL.md-compatible reviewer persona presets
│   └── rules/                 # Opt-in YAML style rule packs (concise-academic, de-ai-writing, quantitative-claims)
├── integrations/              # Open Agent templates for Claude Code, Cursor, Codex CLI, OpenCode
├── skills/paperops/SKILL.md   # Open-source Agent Skill
├── tests/                     # Pytest unit & integration test suite
├── scripts/                   # build_dist.sh, install_launchd.sh, uninstall_launchd.sh
└── docs/ARCHITECTURE.md       # System architecture, data flows, and safety invariants
```

---

## Common Extension Recipes

### 1. Adding a New UI Theme

PaperOps ships 6 curated themes (`midnight`, `overleaf`, `editorial`, `gemini`, `vscode`, `obsidian`) plus `auto` (system preference). To add a 7th theme:

1. **Register the theme ID & metadata** in `frontend/src/utils/themeManager.ts` (add the ID to `ThemeId`, define its light/dark polarity, localized labels, and preview swatch colors).
2. **Define semantic CSS tokens & Tailwind v4 scale overrides** in `frontend/src/themes.css` under `:root[data-theme="your-theme"]`:
   - Set `--po-bg-canvas`, `--po-bg-surface`, `--po-bg-elevated`, `--po-border`, `--po-text-primary`, `--po-text-secondary`, `--po-accent`, and `--po-accent-fg`.
   - Override `--color-slate-*` consistently so modals, badges, drawers, and cards inherit coherent surfaces.
   - Verify **contrast** in `Badge.tsx`, `DiffViewer.tsx` (red/green hunk contrast), `MarkdownBody.tsx`, and primary buttons — never place pale text on light surfaces!
3. **Add the synced CodeMirror 6 theme** in `frontend/src/utils/cmThemes.ts` (`EditorView.theme` + `HighlightStyle`) so LaTeX syntax highlighting matches the workbench chrome seamlessly.
4. **Add the preview card** to `frontend/src/components/AppearancePopover.tsx` and update the zero-flash `<script>` allowlist in `frontend/index.html` if needed.

### 2. Adding a New Deterministic Auditor Rule

1. Implement your pure-Python check inside the relevant module under `backend/paperops/auditors/`:
   - `latex_audit.py` for `.tex` / `.log` checks
   - `bib_audit.py` for `.bib` / DBLP checks
   - `anon_audit.py` for double-blind checks (strictly visible `.tex` prose and compiled `.pdf` metadata)
2. Return normalized issue dicts matching `{file, line_start, line_end, source, severity, rule_id, title, rationale, snippet}`.
3. Register the check in `run_all_audits(...)` inside `backend/paperops/auditors/__init__.py` and add synthetic offline fixtures + assertions in `tests/test_auditors.py` (never require live internet in unit tests).

### 3. Adding a Community Reviewer Persona Preset or Opt-In Rule Pack

- **Persona Presets (`presets/personas/<slug>.md`)**: Create a Markdown file with YAML frontmatter:
  ```markdown
  ---
  id: my-venue-reviewer
  name: My Venue Reviewer
  name_zh: 目标会议审稿人
  description: Short English summary of what this reviewer checks.
  description_zh: 简短中文说明该角色的审稿侧重点。
  source_tag: pc
  color: indigo
  ---

  # My Venue Reviewer

  Concise, structured rubric instructions...
  ```
  Verify it imports cleanly with `paperops persona import presets/personas/<slug>.md --json` (or `paperops.personas.parse_persona_content`).
- **Opt-In YAML Rule Packs (`presets/rules/<slug>.yaml`)**: Follow the schema in `presets/rules/concise-academic.yaml` (clean role-neutral regex rules that users or `Team / Lab` repos can toggle on demand without noisy defaults).

---

## Testing & Verification Commands

Before opening a pull request, run all checks locally:

```bash
# 1. Backend unit & integration tests (all tests must pass with 0 new warnings)
.venv/bin/pytest -v

# 2. Frontend TypeScript typecheck & production Vite bundle
cd frontend
npm run typecheck
npm run build
cd ..

# 3. Sync built frontend into packaged wheel directory & smoke-test CLI/MCP
bash scripts/build_dist.sh
.venv/bin/paperops --help
.venv/bin/paperops connect list
```

---

## Pull Request Guidelines

- **Backward compatibility**: Preserve existing CLI flags, HTTP API routes, and SQLite schema auto-migrations.
- **Strict privacy & sanitization**: Never commit personal paths, usernames, internal hostnames, API/auth tokens, or excerpts from unpublished manuscripts. Use the synthetic `VectorPulse` demo paper (`paperops demo`) for screenshots and fixtures.
- **Small, cohesive diffs**: Keep PRs focused on one capability or refactor. Include unit tests for backend logic and before/after screenshots for UI changes.
- **No external CDN runtime dependencies**: All frontend assets (including PDF.js workers, KaTeX fonts, and CodeMirror modes) must bundle cleanly into `frontend/dist` and `backend/paperops/_web_dist/`.
