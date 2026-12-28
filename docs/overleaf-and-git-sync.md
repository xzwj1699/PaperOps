# Overleaf Import & Bidirectional Git Sync

[← Back to Docs Wiki](README.md)

PaperOps is designed to coexist smoothly with teams where advisors or co-authors still edit on **Overleaf** or **GitHub** — both in **local single-player mode** and **multiplayer lab server mode**.

## 1. Importing from Overleaf

Open **+ Add Paper Repo → Overleaf**:

### Overleaf Pro / Campus Edition (Recommended — 2-Way Sync)
1. In Overleaf, open **Account Settings → Git Integration** and generate a **Git Authentication Token**.
2. Copy your Overleaf project URL straight from the browser address bar (e.g., `https://www.overleaf.com/project/65f1a2b3c4d5e6f7a8b9c0d1`).
3. Paste the URL and Token into PaperOps and click **Import & Link Sync**.
   - PaperOps automatically converts the web URL to `https://git.overleaf.com/<project_id>` and uses Overleaf's `git` username spec.
   - Your token is encrypted at rest and ready for 1-click Pull / Push immediately.

### Overleaf Free Edition (ZIP Import)
1. In Overleaf, click **Menu → Download → Source (.zip)**.
2. Switch to **Upload ZIP** in PaperOps and upload the archive (with automatic `main.tex` / `.bib` detection and Zip-Bomb/path-traversal protection).

## 2. Bidirectional Pull & Push Sync

Open **··· More → Overleaf / Git Sync** for any paper:
- **Check Remote**: Runs `git fetch` and displays `↓ Remote updates`, `↑ Commits to push`, and local modified file counts.
- **Pull from Remote**:
  1. Flushes all active multiplayer Yjs editor buffers to disk first.
  2. Auto-snapshots any uncommitted local edits so nothing is lost.
  3. Merges remote updates cleanly and broadcasts changed files straight back into live Yjs editors + refreshes the PDF.
  4. **Safe Conflict Protection**: If the same lines were edited simultaneously on Overleaf and PaperOps, PaperOps immediately aborts the merge (`git merge --abort`), preserves your local manuscript untouched with zero `<<<<<<<` markers, and lists the exact conflicting files.
- **Commit & Push**:
  - Stages safe source changes (automatically ignoring TeX build artifacts and restricted `.env` / `.latexmkrc` files), commits with your message, and pushes **non-force** to Overleaf / GitHub.
  - If remote has newer edits, PaperOps returns a clear prompt to **Pull** first instead of overwriting Overleaf history.

## 3. Credential Security

- Git tokens are **never written into `.git/config`** and **never echoed back** to the browser.
- Tokens are encrypted using authenticated Encrypt-then-MAC (`v1:` keystream + HMAC-SHA256) with a `0o600` per-instance key (`.paperops_secret.key`) and injected ephemerally via temporary `0o700` `GIT_ASKPASS` scripts during Git operations.
- In server mode, SSRF protection blocks loopback, private, and cloud metadata IP ranges.
