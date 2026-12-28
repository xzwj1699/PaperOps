# Getting Started

[← Back to Docs Wiki](README.md)

## 1. Installation

Requires **Python 3.11+**.

```bash
# Install directly from GitHub
pip install git+https://github.com/xzwj1699/PaperOps.git
```

Or install from source (requires Node.js 18+ to build the frontend bundle):

```bash
git clone https://github.com/xzwj1699/PaperOps.git
cd PaperOps
bash scripts/build_dist.sh
pip install -e .
```

## 2. Try the 30-Second Interactive Demo

No TeX Live, no API keys, and no existing paper required. Launch the bundled synthetic two-column **`VectorPulse`** demo paper:

```bash
paperops demo
```

This opens the workbench at `http://127.0.0.1:8789` with a pre-compiled PDF, SyncTeX highlights, Plan A/B PR proposals, HotCRP format checks, and Git history.

## 3. Start a Paper or Add an Existing Repository

### Option A: Create from Day-0 Templates
Built-in templates: `systems-two-col` (OSDI/SOSP/EuroSys), `ml-conference` (NeurIPS/ICML/ICLR), `db-two-col` (VLDB/SIGMOD), and `blank-article`.

```bash
paperops new my-paper \
  --dir ~/papers/my-paper \
  --template systems-two-col \
  --title "My Systems Paper"
```

### Option B: Import from Overleaf, GitHub, ZIP, or Local Folder
Click **+ Add Paper Repo** in the sidebar to choose:
- **Overleaf**: Paste an Overleaf project URL + Git Token for 2-way sync (or upload a downloaded `.zip`).
- **Upload ZIP**: Import any LaTeX archive safely.
- **Git Clone**: Clone any HTTPS GitHub / GitLab repository.
- **Local Folder** (single-player mode): Point directly at an existing local LaTeX directory.

Or via CLI:

```bash
paperops init
paperops add-repo --name my-paper --path /path/to/paper --venue OSDI --advisor "Advisor Name"
paperops serve --host 127.0.0.1 --port 8789
```

## 4. Zero-Config TeX Toolchain

PaperOps automatically discovers `Makefile`, `latexmk`, `tectonic`, `~/.tinytex`, `pdflatex`, `xelatex`, and `lualatex`. If you do not have multi-GB TeX Live installed:

```bash
paperops tex doctor                       # Check detected TeX binaries
paperops tex install --engine tectonic    # ~30 MB Rust binary (auto-fetches .sty packages)
paperops tex install --engine tinytex     # ~150 MB minimal TeX Live for conference .cls files
```

## 5. Project Compiler Settings & Clean Rebuild

Open **··· More → Project & Compiler Settings** in the topbar at any time to:
- Switch **Main TeX Document** (e.g., temporarily compile `rebuttal.tex` or `appendix.tex`).
- Switch **LaTeX Compiler Engine** (`Auto`, `pdfLaTeX`, `XeLaTeX` for Chinese/custom fonts, `LuaLaTeX`, `latexmk`, `Tectonic`, or `Makefile`).
- Click **Recompile from Scratch** to wipe stale `.aux` / `.bbl` / build caches when citations or cross-references get stuck.
- Toggle **Auto Compile** in the editor toolbar to automatically save and recompile after a 2.5-second typing pause.

## 6. Optional macOS Background Daemon

Keep PaperOps running quietly at `http://127.0.0.1:8789` across logins:

```bash
bash scripts/install_launchd.sh
# Uninstall anytime:
bash scripts/uninstall_launchd.sh
```
