# PaperOps — OpenAI Codex CLI Integration (`AGENTS.md`)

PaperOps provides both a standard stdio MCP server (`paperops mcp`) and a
JSON-first CLI (`paperops`) for PR-driven academic LaTeX review.

## Setup (Optional MCP in `~/.codex/config.toml`)

```toml
[mcp_servers.paperops]
command = "paperops"
args = ["mcp"]
```

(Run `paperops connect codex` anytime to print this configuration.)

## Core Guardrails (Thread-First Two-Boundary Contract)

1. **Respect `agent_edit_policy` & Dual-Intent Comments (`inbox` / `watch`)**:
   - `review_first` (default): strictly read-only before approval — file findings with `paperops issue add`, attach previews via `paperops comment add --attach`, and propose `.tex` edits via `paperops pr create` (Plan A / Plan B).
   - `assisted_auto`: prose/argument changes stay proposal-only; mechanical compile/macro/layout fixes may be applied directly only with an immediate `paperops change record` receipt.
   - Dual intent: `kind == "comment"` (`discuss_only`) = answer in thread ONLY (no unsolicited PR); `kind in ("request_pr", "request_changes")` (`propose_pr`) = draft/revise PR with `--supersedes` and link via `--linked-pr-id`.
2. **After explicit user approval in a thread** (e.g., `"用 C 吧"` / `"apply
   option C"` for a chart, script, or build update): You MAY execute the
   approved edit and MUST immediately record a verifiable Change Receipt via
   `paperops change record <Name> --issue-id <ID> --summary "..." --files ...`
   (or MCP `paperops_record_change`) so the thread shows a Change Receipt +
   Before/After + 1-click Undo card.
3. **Respect Advisor `git blame` locks**: PaperOps automatically checks
   `git blame` / `git diff <base_ref>` and flags `guard_blocked: true` when
   advisor-authored lines exceed a 35% rewrite ratio. Never pass `--force`
   unless explicitly instructed by the user; tighten Plan A into a surgical
   minimal diff instead.
4. **Honor `review_language`**: Read `review_language` (`"zh"` or `"en"`,
   default `"zh"`) from `paperops inbox --json` or `paperops watch --json`.
   Write Issue titles/rationales, PR descriptions, change receipts, and comment
   replies in that language while preserving quoted manuscript excerpts and
   LaTeX diffs verbatim in English.
5. **Two-layer privacy**: Keep personal/advisor taste profiles and
   `paperops.db` strictly in `~/.paperops/` (never inside the paper repo).

## CLI Review & Comment Loop

```bash
# 1. Run 0-token deterministic audit (add --dblp for online arXiv upgrade check)
paperops audit --repo "<Name>" --json

# 2. Check pending comments & Summon AI Review requests (or long-poll via `paperops watch`)
paperops inbox "<Name>" --json
paperops review list "<Name>" --pending --json
paperops watch --repo "<Name>" --json

# 3. File a structured issue (appears in focused Threads view; --source external also supported)
paperops issue add --repo "<Name>" \
  --file "sections/1-intro.tex" --line-start 15 --line-end 15 \
  --source advisor --severity major \
  --title "Qualify speedup claim with baseline and workload" \
  --rationale "State exact dataset, DRAM budget, and baseline comparison." \
  --snippet "..." --json

# After filing 3-6 high-signal issues for a queued Summon AI Review request (rev_...):
paperops review complete "<REQ_ID>" --issues-created 4 --json

# 4. Create a Plan A / Plan B minimal-diff PR (use --*-file for multi-line LaTeX;
#    ALWAYS pass --supersedes <old_pr_id> when replacing/consolidating an overlapping open PR!)
paperops pr create --repo "<Name>" --issue-id "<ISSUE_ID>" \
  --file "sections/1-intro.tex" --line-start 15 --line-end 15 \
  --persona advisor \
  --original-file /tmp/orig.tex \
  --plan-a-title "Plan A (Minimal Diff)" --plan-a-file /tmp/plan_a.tex \
  --plan-b-title "Plan B (Tighter Rewrite)" --plan-b-file /tmp/plan_b.tex \
  [--supersedes "<OLD_PR_ID>"] \
  --json

# 5. Reply back to the workbench and resolve the pending user comment
paperops comment add "<Name>" \
  --target-type issue --target-id "<ISSUE_ID>" \
  --author agent --kind reply \
  --resolve-comment-id "<COMMENT_ID>" \
  --linked-pr-id "<PR_ID>" \
  [--attach /tmp/preview.png] \
  --body "..." --json

# 6. After executing a user-approved edit (e.g., plot script / figure rebuild),
#    record a verifiable Change Receipt with Before/After previews & Undo metadata
paperops change record "<Name>" \
  --issue-id "<ISSUE_ID>" \
  --summary "Applied approved Option C legend layout and regenerated fig1.pdf" \
  --files "figures/plot_fig1.py,figures/fig1.pdf" \
  --before-img /tmp/fig1_before.png \
  --after-img /tmp/fig1_after.png \
  --json
```
