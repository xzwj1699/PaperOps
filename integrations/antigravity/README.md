# PaperOps — Antigravity Integration

PaperOps includes a first-class Antigravity Skill at [`../../skills/paperops/SKILL.md`](../../skills/paperops/SKILL.md) supporting both **local single-player** and **remote multiplayer lab servers**.

## Local Mode Setup

Install the PaperOps Skill into your local Antigravity config with one command:

```bash
paperops connect antigravity --install
```

This copies [`skills/paperops/SKILL.md`](../../skills/paperops/SKILL.md) to `~/.gemini/config/skills/paperops/SKILL.md`.

Then simply tell Antigravity in your active paper conversation:

> `开启 PaperOps 监听`

Antigravity will verify the daemon, start `paperops watch` in the background, and automatically respond to PDF box annotations, `⌘K` inline questions, `@agent` mentions, and **Summon AI Review** requests.

## Multiplayer Lab Server Mode (Zero-Install)

1. Open **Share → Open Agent Token** in the PaperOps Web UI and generate a Personal Access Token (`po_pat_...`).
2. Click **Copy Agent Prompt** and paste it directly into Antigravity (or run `paperops watch --url http://<server>:8789 --token <PAT> --repo <repo_id> --agent-name my-agent`).
