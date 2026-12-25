# PaperOps — Claude Code Integration (`CLAUDE.md`)

PaperOps is a local-first, PR-driven review workbench for LaTeX manuscripts.
Connect Claude Code to PaperOps via the built-in stdio MCP server:

```bash
claude mcp add paperops -- paperops mcp
```

(Verify installation with `claude mcp list` or run `paperops connect claude-code`.)

## Core Guardrails

1. **Never edit `.tex` or `.bib` files directly during review**: Always read
   manuscript files read-only and submit proposed revisions via
   `paperops_create_pr` so the author inspects Side-by-Side / Unified diffs in
   the local Web Workbench and applies them with 1-click Undo.
2. **Respect Advisor `git blame` protection locks**: Before proposing edits to
   any paragraph, call `paperops_check_blame_lock`. If `guard_blocked` is
   `true` (advisor-authored lines with >35% word-level rewrite), narrow Plan A
   into a surgical minimal diff rather than rewriting the advisor's prose.
3. **Provide Plan A & Plan B**:
   - `plan_a_*`: Conservative minimal-diff fix preserving original voice.
   - `plan_b_*`: Optional tighter or restructured alternative.
4. **Honor `review_language`**: Check the `review_language` field (`"zh"` or
   `"en"`, default `"zh"`) returned by `paperops_list_repos` /
   `paperops_get_inbox`. Write Issue rationales, PR summaries, and comment
   replies in that language while keeping quoted manuscript excerpts, LaTeX
   macros, BibTeX keys, and LaTeX diffs verbatim in English.
5. **Privacy isolation**: Never write personal/advisor taste profiles or
   `paperops.db` inside a paper repository; PaperOps stores all private state
   in `~/.paperops/`.

## Standard MCP Tool Loop

1. **Discover repos & active language**: Call `paperops_list_repos`.
2. **Run 0-token deterministic audit first**: Call `paperops_audit_repo`
   (`repo`, optional `run_dblp=true`) before spending tokens on prose review.
3. **Check pending author comments**: Call `paperops_get_inbox` (`repo?`) to
   fetch pending GitHub-style comments enriched with target Issue/PR metadata,
   `review_language`, and surrounding LaTeX lines.
4. **Inspect surrounding LaTeX & SyncTeX context**: Call `paperops_get_context`
   (`repo`, `file`, `line_start`, `line_end`, `radius=12`) and
   `paperops_list_issues` (`repo`, `status="open"`).
5. **Check protection & draft PR**: Call `paperops_check_blame_lock` then
   `paperops_create_pr` (`repo`, `issue_id`, `file`, `line_start`, `line_end`,
   `plan_a_title`, `plan_a_summary`, `plan_a_text`, optional `plan_b_*`).
6. **Reply into the Web Workbench**: Call `paperops_reply_comment` (`repo`,
   `target_type`, `target_id`, `body`, `resolve_comment_id`, optional
   `linked_pr_id`, optional `attachments: list[str]` for local matplotlib /
   figure preview PNGs/SVGs) so your Markdown reply, inline white-backed figure
   preview cards (with click-to-zoom fullscreen lightbox), and clickable PR
   link appear immediately in the browser. (CLI equivalent:
   `paperops comment add ... --attach /path/to/preview.png`.)
