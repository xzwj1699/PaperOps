# PaperOps — OpenCode Integration (`AGENTS.md`)

PaperOps integrates with OpenCode via its built-in stdio MCP server
(`paperops mcp`) and JSON-first CLI (`paperops`).

## MCP Configuration (`opencode.json`)

```json
{
  "mcp": {
    "paperops": {
      "type": "local",
      "command": ["paperops", "mcp"],
      "enabled": true
    }
  }
}
```

(Run `paperops connect opencode` anytime to print this snippet.)

## Core Guardrails (Thread-First Two-Boundary Contract)

1. **Respect `agent_edit_policy` & Dual-Intent Comments (`inbox` / `paperops_get_inbox`)**:
   - `review_first` (default): strictly read-only before approval — propose `.tex` revisions via `paperops_create_pr` / `paperops pr create` (Plan A / Plan B) and attach previews via `--attach` / `attachments`.
   - `assisted_auto`: prose/argument changes remain proposal-only; mechanical compile/macro/layout fixes may be edited directly only with an immediate reversible `paperops_record_change` / `paperops change record` receipt.
   - Dual intent: `kind == "comment"` (`discuss_only`) = reply/discuss ONLY (no unsolicited PR); `kind in ("request_pr", "request_changes")` (`propose_pr`) = create/revise PR with `supersedes` / `--supersedes` and reply with `linked_pr_id`.
2. **After explicit user approval in a thread** (e.g. `"用 C 吧"` / `"apply
   option C"` for a chart, script, or build update): You MAY execute the
   approved edit and MUST immediately record a verifiable Change Receipt via
   `paperops_record_change` (or `paperops change record`) with `files_changed`
   and optional `before_images` / `after_images` so the thread shows a Change
   Receipt + Undo card.
3. **Respect Advisor `git blame` protection locks**: Check
   `paperops_check_blame_lock` before proposing edits to advisor-authored
   paragraphs. Never bypass `guard_blocked: true` unless the user explicitly
   asks to override.
4. **Honor `review_language`**: Read `review_language` (`"zh"` or `"en"`,
   default `"zh"`) from `paperops_get_inbox` / `paperops inbox --json`. Write
   comment replies, change receipts, and PR explanations in that language while
   keeping quoted manuscript text and LaTeX diffs verbatim in English.
5. **Private state stays in `~/.paperops/`**: Never write local databases or
   taste YAML files into the paper repository.

## Recommended Workflow

- **MCP mode**: `paperops_list_repos` -> `paperops_audit_repo` ->
  `paperops_get_inbox` (comments + `pending_review_requests`) ->
  `paperops_list_issues` -> `paperops_get_context` ->
  `paperops_check_blame_lock` -> `paperops_create_pr` ->
  `paperops_reply_comment` -> `paperops_record_change` (after user approval) /
  `paperops_complete_review_request` (after finishing a queued AI Deep Review).
- **CLI mode**: `paperops audit --repo "<Name>" --json`,
  `paperops inbox "<Name>" --json`, `paperops review list "<Name>" --pending --json`,
  `paperops review complete <REQ_ID> --issues-created N --json`,
  `paperops pr create ... --json`,
  `paperops comment add "<Name>" --author agent --kind reply --resolve-comment-id <CID> [--attach /path/to/preview.png] --body "..." --json`,
  `paperops change record "<Name>" --issue-id <ID> --summary "..." --files ... --json`.
