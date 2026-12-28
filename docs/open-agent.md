# Open Agent Integration

[← Back to Docs Wiki](README.md)

PaperOps is **agent-agnostic** — bring **Claude Code**, **Cursor**, **Codex CLI**, **OpenCode**, **Antigravity**, or any custom LLM script with zero extra API billing or vendor lock-in.

## 1. Local Mode: MCP Server & Live Watch

Generate ready-to-paste setup config for your preferred agent:

```bash
paperops connect claude-code # Claude Code (`claude mcp add paperops -- paperops mcp`)
paperops connect gemini-cli  # Gemini CLI (`gemini mcp add paperops paperops mcp`)
paperops connect cursor      # Cursor (.cursor/mcp.json + .cursor/rules/)
paperops connect codex       # Codex CLI
paperops connect opencode    # OpenCode
paperops connect antigravity --install
```

### Live Single-Conversation Watch
Start a zero-polling background listener inside your active coding agent session:

```bash
paperops watch --repo my-paper
```

When you box-annotate the PDF, press `⌘K` in the editor, mention `@agent` in Discussions, or click **Summon AI Review**, `paperops watch` wakes immediately with full file context, style rules, and persona instructions.

## 2. Multiplayer Server Mode: Zero-Install Self-Bootstrapping

Connecting an agent to a remote lab server requires **no pre-installed Skill or CLI**:
1. Open **Share → Open Agent Token** in the web UI and create a Personal Access Token (`po_pat_...`).
2. Copy the 1-click **Agent Onboarding Prompt** and paste it into any agent chat.
3. The agent reads `GET <server-url>/api/agent-guide`, which returns the complete self-contained HTTP + `curl` protocol for watching, reading files, replying to threads, and proposing multi-file atomic PRs.

Or use the CLI remotely:

```bash
paperops watch \
  --url http://<server>:8789 \
  --token po_pat_xxx \
  --repo <repo_id> \
  --agent-name my-agent
```

## 3. Collaboration Guardrails

- **Dual-Intent Comments**:
  - Plain comments (`discuss_only`) instruct the agent to answer/discuss **without** opening an unsolicited PR.
  - Checking **Propose PR** (`request_pr`) instructs the agent to file a minimal-diff Plan A / Plan B PR linked to the thread.
- **`@mention` Routing**: Target specific teammates or multiple named agents (`@advisor-bot`, `@de-ai`, `@all`).
- **Per-Repo Edit Policy**:
  - `review_first` (default): All edits go through Plan A/B PR cards for human review.
  - `assisted_auto`: Allows low-risk mechanical fixes with automatic Change Receipts and 1-click Undo.
- **Custom Personas & Rule Packs**:
  - Drop Markdown personas into `presets/personas/` or `~/.paperops/personas/`.
  - Import opt-in YAML style rule packs (`presets/rules/`) or distill rules directly from rejected PRs.
