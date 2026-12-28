# Writing, Citations & Pre-Submission Review

[← Back to Docs Wiki](README.md)

## 1. Overleaf-Grade LaTeX Editor

The **Write** tab pairs a bundled **CodeMirror 6** LaTeX IDE with a 2× Retina **PDF.js** split pane:

- **Navigation & Search**: Collapsible hierarchical file tree, Document Outline, and `⌘⇧F` cross-file regex/case-sensitive search.
- **Semantic Autocomplete**: Context-aware completions for `\cite{}`, `\ref{}` / `\cref{}`, `\includegraphics{}`, and project-defined `\newcommand` macros.
- **Bidirectional SyncTeX**:
  - **Source → PDF**: `⌘+Click` any line in the editor, double-click a line number in the gutter, or click the `→` button on the split divider.
  - **PDF → Source**: Double-click anywhere on the rendered PDF to jump straight to the matching `.tex` line.
- **Clipboard Paste Image (`⌘V`)**: Paste any screenshot or image directly into the editor — PaperOps saves it into `figures/paste-<timestamp>.png` and inserts `\includegraphics[width=\linewidth]{...}` at your cursor.
- **Math & Tables**: 123-symbol offline KaTeX palette, Live KaTeX equation preview bar at the cursor, and an Excel/CSV/Markdown → `booktabs` table builder.
- **Themes & Eye-Care**: Default **Overleaf Classic** light theme plus 5 additional curated light/dark themes, Focus Mode (`⌘B`), Vim keybindings, and Paper / Sepia / Dark PDF eye-care modes.

## 2. One-Click arXiv / DOI / DBLP Citation Lookup

Click **Cite** (`文献`) in the editor formatting bar to search without leaving your paper:
- Paste an **arXiv ID or URL** (e.g., `1706.03762`) — PaperOps fetches metadata and automatically cross-checks **DBLP** to promote the formal conference/journal version above the preprint.
- Paste a **DOI** (e.g., `10.1145/...`) to query **Crossref**.
- Search by **title or author keywords** on **DBLP**.
- Expand to tweak the generated BibTeX if needed, then click **Add & `\cite{}`** to deduplicate-append into your `.bib` file (synced live to Yjs) and insert `\cite{key}` at your cursor.

## 3. PR-Driven Discussions & AI Proposals

Instead of dumping an entire paper into a single unorganized chat window, PaperOps anchors every discussion to its exact source location:
- **Start a Thread**: Drag a box directly on the PDF canvas (**Box Comment**), select lines in the editor and press **`⌘K` (Ask AI)**, or click **New Discussion** for whole-paper topics.
- **Controlled Diffs**: AI agents respond with **Plan A / Plan B** Myers word-level side-by-side diffs (`v1 → v2` versioned in-place).
- **Safe Application**:
  - **Approve & Apply** applies the hunk atomically with optional auto-recompile.
  - **Edit & Apply** lets you tweak the proposed LaTeX inline before applying.
  - **Exact Undo** reverts a specific applied hunk without clobbering later manual edits in the same file.
  - **Reject + Distill Rule** turns recurring dislikes into a reusable style rule.
  - **Advisor `git blame` Protection**: Warns or guards before modifying lines authored by designated co-authors/advisors.

## 4. Pre-Submission Checks & HotCRP PDF Format Verification

Open the **Checks** tab before every deadline:
- **PDF Format (HotCRP)**: Runs local deterministic checks against conference presets (**USENIX OSDI/SOSP/NSDI/FAST/ATC**, **ACM SIGMOD/SOSP/EuroSys**, **ICML**, **NeurIPS**, **ICLR**, **IEEE**, **VLDB**) — verifying page size, body page limit (excluding references), Type 3 bitmap fonts, font embedding, body font size, line leading, column layout, margins, and file size — without spamming HotCRP submission emails.
- **Static Audits**: Checks `Overfull \hbox`, unreferenced labels, repeated words, BibTeX completeness / `arXiv` preprints (`--dblp`), and double-blind anonymity leaks.

## 5. Git History, `latexdiff` Revision PDF & Clean Submission ZIP

- **Visual Git History & Milestones** (**··· More → History**): Browse commits, view per-file diffs against parent or current working tree, tag milestones, and restore any prior file version.
- **One-Click `latexdiff` Revision PDF**: Select any historical commit in **History** and click **Diff PDF (`latexdiff`)**. PaperOps exports the baseline commit into an isolated temp directory, runs `latexdiff --flatten`, compiles the red/blue markup PDF cleanly without touching your working tree, and lets you preview or download it immediately.
- **Clean Submission / arXiv ZIP** (**··· More → Export ZIP**): Preview included/excluded files, strip `%` comments in memory, auto-include `.bbl`, and filter build artifacts and unused figures.
