# PaperOps — Claude Code Integration (`CLAUDE.md`)

PaperOps is a local-first, PR-driven review workbench for LaTeX manuscripts.
Connect Claude Code to PaperOps via the built-in stdio MCP server:

```bash
claude mcp add paperops -- paperops mcp
```

(Verify installation with `claude mcp list` or run `paperops connect claude-code`.)

## Core Guardrails (Thread-First Two-Boundary Contract)

1. **Respect `agent_edit_policy` & Dual-Intent Comments (`paperops_get_inbox`)**:
   - `review_first` (default): strictly read-only on `.tex`, `.bib`, and plot scripts before approval — submit `.tex` edits via `paperops_create_pr` (Plan A / Plan B) and attach previews via `paperops_reply_comment(..., attachments=[...])`.
   - `assisted_auto`: prose/argument changes stay proposal-only; mechanical compile/macro/layout fixes may be edited directly only when appropriate and MUST immediately call `paperops_record_change` for 1-click Undo.
   - Dual-intent comments: `kind == "comment"` (`intent: "discuss_only"`) = reply/discuss ONLY (do NOT create an unsolicited PR); `kind in ("request_pr", "request_changes")` (`intent: "propose_pr"`) = create/revise Plan A/B PR with `supersedes` and link via `linked_pr_id`.
2. **After explicit user approval in a thread** (e.g., `"用 C 吧"` / `"apply
   option C"` for a chart, plot script, or build update): You MAY execute the
   approved edit, and you MUST immediately record a verifiable Change Receipt
   via `paperops_record_change` (`repo`, `summary`, `files_changed`,
   `issue_id?`, `before_images?`, `after_images?`, `diff_text?`,
   `resolve_issue=true`) — or CLI `paperops change record` — so the thread
   displays a Change Receipt card with Before/After previews, diff, and 1-click
   Undo.
3. **Respect Advisor `git blame` protection locks**: Before proposing edits to
   any paragraph, call `paperops_check_blame_lock`. If `guard_blocked` is
   `true` (advisor-authored lines with >35% word-level rewrite), narrow Plan A
   into a surgical minimal diff rather than rewriting the advisor's prose.
4. **Provide Plan A & Plan B — and auto-supersede obsolete overlapping PRs**:
   - `plan_a_*`: Conservative minimal-diff fix preserving original voice.
   - `plan_b_*`: Optional tighter or restructured alternative.
   - `supersedes: list[str]`: Whenever drafting a replacement or consolidated
     PR that overlaps an older `open` PR in the same file, you **MUST** pass
     `supersedes=["<old_pr_id>"]` (CLI: `paperops pr create --supersedes <old_pr_id>`)
     so obsolete proposals are auto-closed and never clutter the PR queue.
5. **Honor `review_language`**: Check the `review_language` field (`"zh"` or
   `"en"`, default `"zh"`) returned by `paperops_list_repos` /
   `paperops_get_inbox`. Write Issue rationales, PR summaries, change receipts,
   and comment replies in that language while keeping quoted manuscript
   excerpts, LaTeX macros, BibTeX keys, and LaTeX diffs verbatim in English.
6. **Privacy isolation**: Never write personal/advisor taste profiles or
   `paperops.db` inside a paper repository; PaperOps stores all private state
   in `~/.paperops/`.

## Standard MCP Tool Loop

1. **Discover repos & active language**: Call `paperops_list_repos`.
2. **Run 0-token deterministic audit first**: Call `paperops_audit_repo`
   (`repo`, optional `run_dblp=true`) before spending tokens on prose review.
3. **Check pending author comments & AI Deep Review requests**: Call
   `paperops_get_inbox` (`repo?`) to fetch both pending GitHub-style comments
   AND `pending_review_requests` (queued when the author clicks **Summon AI
   Review** in the Web UI), enriched with `review_language` and surrounding
   LaTeX lines.
   - For a pending `ReviewRequest` (`rev_...`): read the requested `scope`
     (`.tex` file or full paper) + `~/.paperops/profiles/` rules read-only,
     file **3–6 high-signal, concrete issues** via `paperops issue add`
     (matching `personas` and `review_language`), then mark it done with
     `paperops_complete_review_request` (`repo`, `request_id`, `issues_created`).
4. **Inspect surrounding LaTeX & SyncTeX context**: Call `paperops_get_context`
   (`repo`, `file`, `line_start`, `line_end`, `radius=12`) and
   `paperops_list_issues` (`repo`, `status="open"`).
5. **Check protection & draft PR**: Call `paperops_check_blame_lock` then
   `paperops_create_pr` (`repo`, `issue_id`, `file`, `line_start`, `line_end`,
   `plan_a_title`, `plan_a_summary`, `plan_a_text`, optional `plan_b_*`, and
   `supersedes=[old_pr_id, ...]` whenever replacing/consolidating older open
   PRs).
6. **Reply into the Web Workbench**: Call `paperops_reply_comment` (`repo`,
   `target_type`, `target_id`, `body`, `resolve_comment_id`, optional
   `linked_pr_id`, optional `attachments: list[str]` for local matplotlib /
   figure preview PNGs/SVGs) so your Markdown reply, inline white-backed figure
   preview cards (with click-to-zoom fullscreen lightbox), and clickable PR
   link appear immediately in the browser. (CLI equivalent:
   `paperops comment add ... --attach /path/to/preview.png`.)
7. **Record user-approved direct edits**: After executing an edit explicitly
   approved by the user in a thread (e.g. updating a figure script or build
   artifact), call `paperops_record_change` (`repo`, `summary`,
   `files_changed`, `issue_id`, optional `before_images`, `after_images`,
   `diff_text`) to attach a verifiable Change Receipt + Undo card to the thread.
