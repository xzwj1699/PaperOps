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

## Core Guardrails

1. **Never overwrite `.tex` / `.bib` directly during review**: Inspect files
   read-only and submit revisions via `paperops_create_pr` (or
   `paperops pr create`) with **Plan A (Minimal Diff)** and optional **Plan B
   (Alternative)** so the author reviews diffs in `http://127.0.0.1:8789` with
   1-click Undo.
2. **Respect Advisor `git blame` protection locks**: Check
   `paperops_check_blame_lock` before proposing edits to advisor-authored
   paragraphs. Never bypass `guard_blocked: true` unless the user explicitly
   asks to override.
3. **Honor `review_language`**: Read `review_language` (`"zh"` or `"en"`,
   default `"zh"`) from `paperops_get_inbox` / `paperops inbox --json`. Write
   comment replies and PR explanations in that language while keeping quoted
   manuscript text and LaTeX diffs verbatim in English.
4. **Private state stays in `~/.paperops/`**: Never write local databases or
   taste YAML files into the paper repository.

## Recommended Workflow

- **MCP mode**: `paperops_list_repos` -> `paperops_audit_repo` ->
  `paperops_get_inbox` -> `paperops_list_issues` -> `paperops_get_context` ->
  `paperops_check_blame_lock` -> `paperops_create_pr` ->
  `paperops_reply_comment`.
- **CLI mode**: `paperops audit --repo "<Name>" --json`,
  `paperops inbox "<Name>" --json`, `paperops pr create ... --json`,
  `paperops comment add "<Name>" --author agent --kind reply --resolve-comment-id <CID> --body "..." --json`.
