# PaperOps — Gemini CLI Integration (`GEMINI.md`)

PaperOps is a local-first & self-hostable PR-driven review workbench for LaTeX manuscripts.

## Quick Setup (MCP + Live Watch)

1. Add PaperOps to your Gemini CLI MCP settings (`~/.gemini/settings.json` or `.gemini/settings.json`):

```json
{
  "mcpServers": {
    "paperops": {
      "command": "paperops",
      "args": ["mcp"]
    }
  }
}
```

Or run via CLI:
```bash
gemini mcp add paperops paperops mcp
```

2. Copy this `GEMINI.md` into your paper workspace (or `~/.gemini/GEMINI.md`).
3. Start live single-conversation listening:
```bash
paperops watch --repo <paper-name>
```
For a remote lab server (`--server-mode`), pass `--url http://<server>:8789 --token <PAT>`.

## Core Guardrails (Proposal-First Contract)

1. **Respect `agent_edit_policy` & Dual-Intent Comments (`paperops_get_inbox`)**:
   - `review_first` (default): Stay strictly read-only on `.tex`, `.bib`, and plot scripts before human approval. Propose `.tex` edits via `paperops_create_pr` (Plan A / Plan B) and attach figure previews via `paperops_reply_comment(..., attachments=[...])`.
   - `assisted_auto`: Prose/argument changes remain proposal-only; mechanical compile/macro/layout fixes may be edited directly only when appropriate and MUST immediately call `paperops_record_change` for 1-click Undo.
   - Dual-intent comments: `kind == "comment"` (`intent: "discuss_only"`) = reply/discuss ONLY (do NOT create an unsolicited PR); `kind in ("request_pr", "request_changes")` (`intent: "propose_pr"`) = create/revise Plan A/B PR with `supersedes` and link via `linked_pr_id`.
2. **Respect Advisor `git blame` protection locks**: Call `paperops_check_blame_lock` before proposing edits to protected lines; narrow Plan A into a surgical minimal diff if `guard_blocked` is `true`.
3. **Provide Plan A & Plan B + auto-supersede**: Pass `supersedes=["<old_pr_id>"]` whenever drafting a replacement PR overlapping an older `open` PR in the same file.
4. **Honor `review_language`**: Write summaries, rationales, and replies in the repo's configured `review_language` (`"zh"` or `"en"`), keeping quoted manuscript excerpts and LaTeX diffs verbatim.
5. **Privacy isolation**: Never write private profiles, tokens, or `paperops.db` inside a paper repository.

## Standard MCP Loop

1. `paperops_list_repos` → discover repos and active language.
2. `paperops_audit_repo` → run 0-token deterministic checks first.
3. `paperops_get_inbox` → check pending comments and `pending_review_requests`.
4. `paperops_get_context` + `paperops_check_blame_lock` → inspect surrounding LaTeX & SyncTeX lines.
5. `paperops_create_pr` → submit minimal-diff Plan A / Plan B PRs.
6. `paperops_reply_comment` → reply into the Web Workbench with optional `linked_pr_id` and `attachments`.
7. `paperops_record_change` → attach a verifiable Change Receipt + Undo card after any user-approved direct edit.
