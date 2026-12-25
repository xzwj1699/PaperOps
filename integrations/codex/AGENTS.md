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

## Core Guardrails

1. **Read-only `.tex` during review**: Never mutate `.tex` or `.bib` files
   directly while reviewing. File findings with `paperops issue add` and submit
   Plan A / Plan B minimal-diff patches with `paperops pr create` (or MCP
   `paperops_create_pr`).
2. **Respect Advisor `git blame` locks**: PaperOps automatically checks
   `git blame` / `git diff <base_ref>` and flags `guard_blocked: true` when
   advisor-authored lines exceed a 35% rewrite ratio. Never pass `--force`
   unless explicitly instructed by the user; tighten Plan A into a surgical
   minimal diff instead.
3. **Honor `review_language`**: Read `review_language` (`"zh"` or `"en"`,
   default `"zh"`) from `paperops inbox --json` or `paperops watch --json`.
   Write Issue titles/rationales, PR descriptions, and comment replies in that
   language while preserving quoted manuscript excerpts and LaTeX diffs
   verbatim in English.
4. **Two-layer privacy**: Keep personal/advisor taste profiles and
   `paperops.db` strictly in `~/.paperops/` (never inside the paper repo).

## CLI Review & Comment Loop

```bash
# 1. Run 0-token deterministic audit (add --dblp for online arXiv upgrade check)
paperops audit --repo "<Name>" --json

# 2. Check pending workbench comments (or long-poll via `paperops watch`)
paperops inbox "<Name>" --json
paperops watch --repo "<Name>" --json

# 3. File a structured issue
paperops issue add --repo "<Name>" \
  --file "sections/1-intro.tex" --line-start 15 --line-end 15 \
  --source advisor --severity major \
  --title "Qualify speedup claim with baseline and workload" \
  --rationale "State exact dataset, DRAM budget, and baseline comparison." \
  --snippet "..." --json

# 4. Create a Plan A / Plan B minimal-diff PR (use --*-file for multi-line LaTeX)
paperops pr create --repo "<Name>" --issue-id "<ISSUE_ID>" \
  --file "sections/1-intro.tex" --line-start 15 --line-end 15 \
  --persona advisor \
  --original-file /tmp/orig.tex \
  --plan-a-title "Plan A (Minimal Diff)" --plan-a-file /tmp/plan_a.tex \
  --plan-b-title "Plan B (Tighter Rewrite)" --plan-b-file /tmp/plan_b.tex \
  --json

# 5. Reply back to the workbench and resolve the pending user comment
paperops comment add "<Name>" \
  --target-type issue --target-id "<ISSUE_ID>" \
  --author agent --kind reply \
  --resolve-comment-id "<COMMENT_ID>" \
  --linked-pr-id "<PR_ID>" \
  --body "..." --json
```
