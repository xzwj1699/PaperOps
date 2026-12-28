# Multiplayer Lab Server & Admin Ops

[← Back to Docs Wiki](README.md)

Run one shared PaperOps server for your research lab (over campus LAN or VPN) with real-time Overleaf-style co-editing while keeping all manuscripts strictly on your own hardware.

## 1. One-Command Deployment to a Linux Server

Use the bundled deployment script from your local machine:

```bash
bash scripts/deploy_lab_server.sh <ssh-host> \
  --bind-host <server-lan-ip> \
  --port 8789 \
  --allow-makefile   # optional: enable Makefile builds on trusted lab servers
```

Or start manually on the server:

```bash
paperops serve \
  --host 0.0.0.0 \
  --port 8789 \
  --server-mode \
  --workspace-root ~/paperops-server/workspaces \
  --allow-makefile   # omit to enforce strict sandboxed latexmk/pdflatex only
```

On first visit, open the server URL in a browser to create the initial **Admin** account.

## 2. Real-Time Co-Editing & Collaboration

- **Yjs CRDT Sync**: Multiple authors can edit the same `.tex` file concurrently via WebSocket (`/ws/yjs/{repo_id}`) with live colored cursors, per-user undo (`yUndoManagerKeymap`), and debounced atomic disk flushes.
- **Live Presence & Silent Peek**: Click any online collaborator's avatar in the topbar to see which file and line they are editing, and click **Peek quietly** to scroll to their location **without moving your own cursor or disrupting them**.
- **Invite Links & RBAC**: Open **Share** (`协作`) to generate reusable invite links with role presets:
  - `owner`: Full project control, member management, remote credential cleanup, and repo removal.
  - `editor`: Edit source files, compile PDFs, apply/revert PRs, sync Git/Overleaf, insert citations.
  - `commenter`: Read-only source & PDF, create Discussions/comments, run format checks and `latexdiff`, and export ZIPs — cannot edit files or apply PRs.

## 3. Server Admin Ops Panel

When signed in as an `admin` in `--server-mode`, click the **Shield icon** at the bottom-left of the sidebar to open the **Server Admin & Ops Panel**:
- **Live Server Telemetry**: Registered & online user count, total papers, active Yjs rooms & WebSocket connections, disk free space, server uptime, and active Open Agent watchers.
- **User Management**: View all accounts, promote/demote `admin` / `member` roles (protected against self-lockout and deleting the last admin), reset forgotten passwords (immediately revoking old sessions and WebSockets), delete accounts, and generate server-wide registration invite links.
- **Paper Registry Overview**: Inspect per-paper disk usage (MB), member lists, remote sync providers, and open issues/PRs.

## 4. Security Hardening Built In

- **Sandboxed LaTeX Execution**: `-no-shell-escape`, `-norc`, `openin_any=p`, `openout_any=p`, stripped environment secrets, and Makefile execution disabled by default unless `--allow-makefile` is explicitly passed.
- **Strict Path & Workspace Isolation**: Blocks `.git/`, `.latexmkrc`, and `.env*` across HTTP, Yjs WebSocket, rename, PR apply, and Git restore; locks repositories to per-user subdirectories inside `--workspace-root`.
- **Live Session Revocation**: Role demotions, member removals, logouts, password resets, and PAT revocations immediately close active WebSockets (`4401` / `4403`).
- **Atomic Registration & Rate Limiting**: `BEGIN IMMEDIATE` transactions prevent initial-admin or invite-exhaustion race conditions; login brute-force protection returns `429`.
