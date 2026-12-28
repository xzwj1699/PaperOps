---
name: paperops
description: >-
  PR-driven academic LaTeX paper review, deterministic auditing, GitHub-style
  Issue/PR comment threads, single-conversation live review listening
  (`paperops watch`), and taste distillation via the `paperops` CLI and local
  Web Workbench. Use whenever auditing a LaTeX paper (`paperops audit`,
  BibTeX/DBLP checks, double-blind anonymity checks), filing structured
  Advisor/PC/De-AI issues (`paperops issue add`), drafting Plan A / Plan B
  minimal-diff PR proposals (`paperops pr create`), starting live comment
  listening ("开启 PaperOps 监听" / "开启实时监听" via `paperops watch`),
  handling pending workbench comments (`paperops inbox`, `paperops comment
  list|add`), checking Advisor `git blame` protection locks, tracking
  per-section review status (`paperops section set`), or distilling writing
  preferences into private `~/.paperops/profiles/` rules.
---

# PaperOps Agent Skill

Use `paperops` to run a disciplined, GitHub-PR-style review loop on academic
LaTeX manuscripts without silently overwriting human-polished prose.

## Core Guardrails

1. **Bilingual review language convention (`review_language`, default `zh`)**:
   - Check the `review_language` field (`"zh"` or `"en"`, default `"zh"`, configured via the Web UI **`中 / EN`** toggle / `~/.paperops/settings.json`) returned in `paperops watch --json`, `paperops inbox --json`, or `GET /api/agent/status`.
   - Write all **Issue titles & rationales**, **PR Plan A/B titles & summaries**, **comment replies**, and **review explanations** in concise, natural **Chinese** when `review_language == "zh"` (or when unset), and in crisp, concise **English** when `review_language == "en"` (or when the user explicitly asks for English).
   - Always keep **quoted manuscript excerpts (`--snippet`)**, **LaTeX commands / macros**, **BibTeX keys**, and **PR LaTeX diffs (`--original`, `--plan-a`, `--plan-b`)** verbatim in the manuscript's original English.
2. **Configurable Agent Edit Policy (`agent_edit_policy`) & Strict Dual-Intent Comments**:
   - Always check `agent_edit_policy` (`"review_first"` default or `"assisted_auto"`, configured via the Web UI **`Agent 协作模式`** selector / `~/.paperops/settings.json`) surfaced in `paperops watch --json`, `paperops inbox --json`, MCP `paperops_get_inbox`, and `GET /api/agent/status`:
     - **`review_first` (default — 先审后改)**: Strictly read-only on manuscript & figure files before approval. NEVER directly edit `.tex`, `.bib`, or plot scripts on disk; file findings with `paperops issue add`, propose `.tex` edits via `paperops pr create` (Plan A / Plan B), and attach figure comparison previews via `paperops comment add ... --attach`.
     - **`assisted_auto` (机械活自动修)**: All **prose, claim, and argument edits remain proposal-only** (`paperops pr create`). Mechanical fixes (compile errors, missing macros, table/figure layout) may be applied directly when clearly appropriate, and you **MUST** immediately record a verifiable, reversible **Change Receipt** via `paperops change record` (or MCP `paperops_record_change`) with `--issue-id`, `--summary`, `--files`, and optional `--before-img` / `--after-img`.
     - **After explicit user approval in a thread** (e.g., `"用 C 吧"` / `"apply option C"` for a chart, plot script, or build update): You MAY execute the approved edit in either mode, and you **MUST** immediately record a verifiable **Change Receipt** via `paperops change record` so the thread displays Before/After previews, diff, and 1-click Undo.
   - **Strict Dual-Intent Comment Contract (`kind` / `intent`)**:
     - `kind == "comment"` (`intent: "discuss_only"`): **Discuss / answer ONLY** via `paperops comment add --author agent --kind reply --resolve-comment-id <id>`. **Do NOT create an unsolicited PR proposal** and do NOT directly modify `.tex` files!
     - `kind in ("request_pr", "request_changes")` (`intent: "propose_pr"`): **Create or revise a Plan A / Plan B proposal** via `paperops pr create` (ALWAYS pass `--supersedes <old_pr_id>` when revising or replacing an existing open PR on overlapping lines) and reply with `--linked-pr-id <new_pr_id>`.
3. **Respect Advisor `git blame` protection locks**: PaperOps automatically
   checks `git blame` (against `--advisor` authors) and `git diff <base_ref>`
   on every PR. If a PR touches advisor-authored lines and exceeds a 35%
   word-level rewrite ratio, PaperOps sets `guard_blocked: true` and refuses
   `paperops pr apply`.
   - **Never pass `--force`** unless the user explicitly instructs you to
     override the protection lock.
   - When `guard_blocked` is `true`, narrow Plan A into a minimal surgical edit
     that preserves the advisor's wording and sentence structure.
4. **Always provide Plan A and Plan B for prose/structural PRs — and auto-supersede obsolete overlapping PRs**:
   - **Plan A (保守最小改动)**: Smallest surgical fix that resolves the issue
     while keeping surrounding voice intact.
   - **Plan B (紧凑改写方案)**: Tighter or restructured option when a broader
     edit may clarify the argument.
   - **Supersede old overlapping PRs (`--supersedes`)**: Whenever you draft a
     replacement, revised, or consolidated PR whose line range overlaps one or
     more older `open` PRs in the same file, you **MUST** pass
     `--supersedes <old_pr_id>` (repeatable or comma-separated; MCP:
     `paperops_create_pr(..., supersedes=["<old_pr_id>"])`) so obsolete
     proposals are automatically closed and never clutter or block batch apply
     in the user's queue!
5. **Keep `--original` verbatim**: `original_text` must be an exact substring
   of the target file so PaperOps conflict checks pass. For multi-line LaTeX
   blocks or snippets containing quotes/backslashes, write temporary files and
   pass `--original-file`, `--plan-a-file`, and `--plan-b-file`.
6. **Preserve Two-Layer Privacy**: Never store personal or advisor taste rules,
   transcripts, or `paperops.db` inside a paper repository. All private state
   belongs strictly in `~/.paperops/` (or `$PAPEROPS_DATA_DIR`).

---

## Standard Workflow (`Overview` → `Write` → `Discussions` → `Checks` → `Personas & Rules`)

PaperOps covers the full **Day-0 to Camera-Ready** lifecycle alongside a
zero-flicker Split-Pane PDF across 5 clean tabs:
- **`Write (写作)`**: Built-in CodeMirror 6 LaTeX editor with collapsible
  directory tree, outline, offline KaTeX math palette & live preview, `Cmd+K`
  inline Ask AI selection bubble, `Cmd+S` / `Ctrl+S` save + compile, and
  bidirectional SyncTeX.
- **`Discussions (讨论区)`**: Unified thread-per-spot collaboration hub
  combining anchored PDF/editor threads, in-place `v1 → v2` Plan A/B proposal
  cards (with inline `Edit & Apply` and auto-compile PDF), non-conflicting
  batch apply (`待批提案`), and Applied History with 1-click Undo (`已应用`).
- **`Checks (投稿检查)`**: Static LaTeX/Style, BibTeX/DBLP, and Double-Blind
  pre-submission checks plus Clean Submission / arXiv ZIP export.
- **`Personas & Rules (角色与规则)`**: Pluggable `SKILL.md` review personas
  and opt-in YAML rule packs (`presets/rules/`).

### 1. Day-0 New Paper Scaffold (`paperops new`) or Register Existing Repo

```bash
paperops init

# Day-0: Scaffold a brand-new paper from a built-in template (with git init + initial compile)
# Templates: systems-two-col | ml-conference | db-two-col | blank-article
paperops new "<paper-name>" \
  --dir "/abs/path/to/new-paper" \
  --template systems-two-col \
  --venue "OSDI" \
  --title "Paper Title" \
  --json

# Or register an existing local LaTeX paper repository
paperops add-repo \
  --name "<paper-name>" \
  --path "/abs/path/to/paper-repo" \
  --main-tex "main.tex" \
  --bib-file "references.bib" \
  --venue "OSDI" \
  --advisor "Advisor Name" \
  --json
```

(In the Web UI, click **`+ Add Paper Repo`** → **`New from Template`** to
scaffold with automatic `git init`, initial PDF compile, and jump straight
into **`Write`**.)

If the repo is already registered, pass `--repo <name-or-id>` (or the
positional `<repo>` argument where supported) to subsequent commands.

### 2. Run 0-Token Deterministic Audits & Compile Check

Run deterministic checks first before reading `.tex` sections for deep review:

```bash
# Offline audit: Overfull \hbox, unreferenced labels, repeated words,
# parenthetical density, em-dashes, term consistency, BibTeX hygiene,
# double-blind anonymity leaks, and active StyleRules
paperops audit --repo "<paper-name>" --json

# Optional online DBLP check to detect arXiv entries with formal venue versions
paperops audit --repo "<paper-name>" --dblp --json

# Inspect existing PDF/.log without invoking TeX (zero local TeX required),
# or compile automatically via Makefile -> latexmk -> tectonic -> TinyTeX/pdflatex -> xelatex
paperops compile --repo "<paper-name>" --check-only --json
paperops compile --repo "<paper-name>" --engine auto --json   # opt-in container: --engine docker

# Diagnose or install ultra-lightweight local TeX engines (~30 MB Tectonic or ~150 MB TinyTeX)
paperops tex doctor --json
paperops tex install --engine tectonic --dry-run   # or --engine tinytex
```

Inspect open findings:

```bash
paperops issue list --repo "<paper-name>" --status open --json
```

Filter flags:
- `--source`: `audit | advisor | pc | de_ai | bib | anon | user | external` (`user` = PDF Click-to-Annotate notes; `external` = imported advisor emails / OpenReview feedback)
- `--severity`: `critical | major | minor | style`
- `--status`: `open | pr_ready | resolved | rejected | dismissed`

**Clean `Discussions (讨论区)` vs `Checks (投稿检查)` Separation (Web Workbench)**:
- Every issue carries a computed `kind` (`"thread"` or `"check"`):
  - **`Discussions (讨论区)`**: Unified hub for all anchored human & curated AI discussion threads (`user`, `advisor`, `pc`, `external`, and curated `de_ai`), in-place versioned PR proposals (`v1 → v2`), batch non-conflicting apply, and applied history/Undo — zero mechanical rule clutter!
  - **`Checks (投稿检查)`**: Unified Pre-Submission view housing all deterministic `kind == "check"` findings (**LaTeX & Style** grouped by `rule_id` with 1-click **Disable Rule**, **BibTeX** + DBLP upgrader, and **Double-Blind Anonymity**) alongside PDF compile metrics and Clean Submission ZIP export.
- **PDF.js Bidirectional SyncTeX**: Selecting a discussion or proposal renders column-aware **amber highlight boxes** (`highlight_boxes` from `GET /api/repos/{repo_id}/context`) directly over the matching PDF lines; boxing the PDF in **Box Comment (`框选批注`)** mode calls `GET /api/repos/{repo_id}/synctex/inverse-box` (with pure-text fallback when `.synctex.gz` is absent) to resolve exact `.tex` `file:line` and open a `user` discussion thread.

### 3. File Structured Review Issues (`paperops issue add`)

After reading target `.tex` sections (read-only), file only concrete,
high-signal findings with Chinese titles/rationales, exact file paths, line
ranges, and verbatim English snippets:

```bash
paperops issue add \
  --repo "<paper-name>" \
  --file "sections/eval.tex" \
  --line-start 84 --line-end 88 \
  --source pc \
  --severity major \
  --title "缺少基线系统的硬件与并发配置说明" \
  --rationale "第 5 节将吞吐量与 BaselineX 对比，但未交代两者是否使用相同的线程数与内存上限，易被 PC 质疑对比不公平。" \
  --snippet "Our system outperforms BaselineX by 3.1x on Workload A." \
  --json
```

To dismiss or resolve an issue:

```bash
paperops issue dismiss <ISSUE_ID> --status dismissed --json
```

### 4. Draft Minimal-Diff PR Proposals (`paperops pr create`)

Always read the exact target lines first and keep `--original` verbatim.
Prefer file flags (`--original-file`, `--plan-a-file`, `--plan-b-file`) for
multi-line LaTeX edits.

**Multi-File / Multi-Hunk Rule**: Whenever one discussion requires coordinated
edits across **multiple files or non-contiguous locations** (e.g., updating a
benchmark count in `04_eval.tex`, `06_conclusion.tex`, and `appendix.tex`),
submit **ONE Multi-Hunk PR** via `--edits-file` / `--edits-json` (or MCP
`paperops_create_pr(..., edits=[...])`, or `paperops remote pr --edits-file`)
instead of creating 3–4 separate PRs on the same issue. All hunks render like
GitHub "Files Changed" and apply/revert atomically in 1 click:

```bash
paperops pr create \
  --repo "<paper-name>" \
  --issue-id "<ISSUE_ID>" \
  --persona pc \
  --plan-a-title "Plan A（跨文件同步更新基准数量）" \
  --plan-a-summary "同步更新 04_eval、06_conclusion 与 appendix 共 3 处引用。" \
  --edits-file /tmp/edits.json \
  --json
# /tmp/edits.json: [{"file":"sections/04_eval.tex","line_start":12,"line_end":12,"original_text":"...","proposed_text":"..."}, ...]
# Or with Plan B: {"plan_a": [...], "plan_b": [...]}
```

For single-hunk edits:

```bash
paperops pr create \
  --repo "<paper-name>" \
  --issue-id "<ISSUE_ID>" \
  --file "sections/eval.tex" \
  --line-start 84 --line-end 88 \
  --persona pc \
  --original-file /tmp/orig.tex \
  --plan-a-title "Plan A（最小改动：补充线程与内存配置）" \
  --plan-a-summary "保留原句结构，仅补充相同 32 线程与 64GB 内存预算的公平对比条件。" \
  --plan-a-file /tmp/plan_a.tex \
  --plan-b-title "Plan B（更紧凑的定量表述）" \
  --plan-b-summary "收紧句式并在句首直接给出配置与实测倍率。" \
  --plan-b-file /tmp/plan_b.tex \
  --selected A \
  --supersedes "<OLD_PR_ID>" \
  --json
```

> **Note**: Omit `--supersedes` for brand-new PRs, and **always** pass
> `--supersedes <old_pr_id>` (repeatable or comma-separated) whenever replacing
> or consolidating an older open PR covering overlapping lines.

Check the returned JSON fields:
- `guard_blocked`: If `true`, inspect `protected_lines_hit` and
  `protected_ratio`. Inform the user in Chinese and offer a smaller surgical
  Plan A that stays within the advisor-protection threshold instead of forcing
  an override.

List existing PRs:

```bash
paperops pr list --repo "<paper-name>" --status open --json
```

### 5. Single-Conversation Live Review Loop (`paperops watch`)

When the user says **"开启 PaperOps 监听"** / **"开启实时监听"** (or pastes the
trigger command from the Web Workbench top bar), run PaperOps in **single-conversation
live watcher mode** so the user can review side-by-side in the browser and get
instant replies in the **exact same warm-context conversation** without
spawning extra conversations. Always execute the **3-step auto-bootstrap** first:

#### Step 0: Ensure the PaperOps Server Is Running

```bash
curl -sf http://127.0.0.1:8789/api/health
```

- If `curl` succeeds, the local workbench is already up (e.g., via the macOS
  `launchd` daemon `com.paperops.daemon`).
- If `curl` fails, start it cleanly before watching:
  - On macOS with `com.paperops.daemon` installed:
    `launchctl kickstart -k "gui/$(id -u)/com.paperops.daemon"`
  - Otherwise start `paperops serve --host 127.0.0.1 --port 8789` as a
    background daemon (`IsDaemon: true`, `WaitMsBeforeAsync: 1000`) and verify
    `curl -sf http://127.0.0.1:8789/api/health` returns OK.

#### Step 1: Ensure the Current Paper Repository Is Registered

Check registered repositories from the live server:

```bash
curl -sf http://127.0.0.1:8789/api/repos
```

- If the current paper directory is already registered, note its exact `name`
  (or `id`) as `<Name>`.
- If not registered yet, register it automatically:
  ```bash
  paperops add-repo \
    --name "<Name>" \
    --path "/abs/path/to/paper-repo" \
    --venue "<Venue>" \
    --json
  ```

#### Step 2: Launch Per-Repo `paperops watch` in the Background

Always scope the watcher with `--repo "<Name>"` so each paper's original
conversation watches **only its own repository** without cross-talk between
multiple papers:

1. **Start `paperops watch` as a background command**:
   ```bash
   paperops watch --repo "<Name>" --json
   ```
   - Call `run_command` with `WaitMsBeforeAsync: 500` and **DO NOT** set
     `NotificationTimeoutSeconds` (nor `IsDaemon: true`), then end your turn
     with a brief 1-line confirmation so the conversation parks at **0 tokens**.
   - While `paperops watch` is long-polling (`GET /api/repos/{id}/watch/wait`),
     the Web Workbench top bar displays **`● 单会话实时监听中`**.
   - CLI options:
     `paperops watch [REPO] [--repo ID_OR_NAME] [--name agent] [--display-name NAME] [--role ROLE] [--url http://127.0.0.1:8789] [--token TOKEN] [--max-wait 3600] [--timeout 25] [--json]`
   - **Named Multi-Agent Routing (`--name` & `@mention`)**:
     - Run multiple local agents side-by-side by giving each a handle, e.g. `paperops watch --repo "<Name>" --name claude --display-name "Claude Code" --role "Math & Proofs" --json` and `paperops watch --repo "<Name>" --name gemini --display-name "Gemini" --role "Systems Writing" --json`.
     - Every connected agent automatically appears in the Web Workbench composer's **`通知:`** selector and inline **`@`** autocomplete popover.
     - Comments mentioning `@claude` wake **only** `claude`; `@all` wakes all connected agents; legacy comments without `@mentions` wake any listening agent. When replying as a named agent, pass `--author-id <handle> --author-name "<Display Name>"` to `paperops comment add`.
2. **Wake up & handle pending events** the instant `paperops watch` exits:
   - Parse the JSON stdout: read top-level `event` (`"pending_comments"` or
     `"review_request"`), `review_language` (`"zh"` or `"en"`, default `"zh"`),
     `agent_edit_policy` (`"review_first"` or `"assisted_auto"`),
     `policy_guidance`, `comments[]`, and `review_requests[]`.
   - **When `review_requests[]` is non-empty (`event: "review_request"`, triggered
     by clicking `✨ 召唤 AI 审稿` in the Web UI)**:
     1. Read the requested `scope` (a specific `.tex` file or `"full"` paper),
        `~/.paperops/profiles/` rules, and every entry in the delivered
        **`persona_prompts`** array (`[{id, name, source_tag, prompt}]`)
        (**strictly read-only!**).
     2. Strictly follow each persona's `prompt` instructions in
        `persona_prompts` (which may come from built-in personas, user-imported
        `SKILL.md` / `.mdc` / Markdown files in `~/.paperops/personas/*.md`, or
        repo-shared `.paperops/personas/*.md`). If `personas` /
        `persona_prompts` is empty, execute an ad-hoc review guided directly by
        `focus_note`.
     3. File **3–6 high-signal, concrete issues** via `paperops issue add`
        matching each persona's `source_tag`, `focus_note`, and active
        `review_language` (keep quoted `--snippet` excerpts verbatim in
        English).
     4. Mark the request completed so the Web UI live banner clears and
        refreshes the new Threads immediately:
        ```bash
        paperops review complete "<REQ_ID>" --issues-created <N> --json
        ```
        (MCP equivalent: `paperops_complete_review_request(repo, request_id, issues_created)`.)
   - **When `comments[]` is non-empty (`event: "pending_comments"`)**:
     - Inspect each enriched comment (`id`, `repo_id`, `repo_name`,
       `target_type`, `target_id`, `kind`, `intent`, `intent_guidance`, `body`,
       `target_title`, `target_file`, `target_line_start`, `target_line_end`,
       `target_status`).
     - Read the target Issue/PR (including `source: "user"` issues created via
       PDF Click-to-Annotate), full unified thread history
       (`paperops comment list`), surrounding `.tex` lines (**read-only**), and
       `~/.paperops/profiles/` rules.
     - Strictly follow the comment's dual intent and active `agent_edit_policy`:
       - If `kind == "comment"` (`intent: "discuss_only"`): answer the question
         or discuss trade-offs concisely in the thread ONLY — **do NOT create an
         unsolicited PR proposal**! When inviting the user to request a formal
         diff in Chinese replies, refer to the UI checkbox as **`要求提案`** (in
         English: **`Propose PR`**), never legacy `Request PR`.
       - If `kind` is `request_pr` or `request_changes` (`intent: "propose_pr"`):
         draft a Plan A / Plan B minimal-diff PR via `paperops pr create`
         (passing `--supersedes <old_pr_id>` when revising an existing open PR)
         and capture its `<PR_ID>`.
     - If the user explicitly approves a direct edit in the thread (e.g.
       `"用 C 吧"` / `"apply option C"` for a figure script, chart rebuild, or
       build tweak), or when `agent_edit_policy == "assisted_auto"` applies to a
       purely mechanical compile/macro/layout fix, execute the edit and
       immediately record a Change Receipt via `paperops change record`
       (attaching `--before-img` / `--after-img` when applicable) so the thread
       shows a verifiable Change Receipt + Undo card.
     - Post a concise, natural reply in the active `review_language` (`zh` by
       default, or `en` when `review_language == "en"`) back to the workbench
       and atomically mark the pending comment as `answered` (pass repeatable
       `--attach /path/to/preview.png` whenever you generate matplotlib/figure
       comparison previews so they render inline on a white-backed card with a
       click-to-zoom fullscreen lightbox!):
       ```bash
       paperops comment add "<Name>" \
         --target-type issue \
         --target-id "<ISSUE_ID>" \
         --author agent \
         --kind reply \
         --resolve-comment-id "<COMMENT_ID>" \
         --linked-pr-id "<PR_ID>" \
         --attach /tmp/fig_preview.png \
         --body "已按你的方向保留原句主干，并补充了线程数与内存预算说明；详见关联 PR（Plan A 为最小改动，Plan B 为更紧凑版本）。" \
         --json
       ```
3. **Immediately re-arm `paperops watch --repo "<Name>" --json`** in the
   background (`WaitMsBeforeAsync: 500`, without `NotificationTimeoutSeconds`)
   as soon as your reply or `paperops review complete` finishes, then end your
   turn so you park at 0 tokens ready for the user's next browser action.
   - If `paperops watch` exits with `event: "timeout"` after `--max-wait` and
     the user has not asked to stop, re-arm it once or ask if they are done.
   - Stop re-arming immediately whenever the user says to stop listening.

### 6. On-Demand GitHub-Style Comment Inbox (`inbox` / `comment`)

When handling pending workbench comments on demand (without an active watcher),
each JSON item returned by `paperops inbox` includes `review_language`
(`"zh"` or `"en"`, default `"zh"`), `agent_edit_policy` (`"review_first"` or
`"assisted_auto"`), `intent` (`"discuss_only"` or `"propose_pr"`),
`intent_guidance`, `comment`, and `target` — honor both policy and intent:

```bash
# Inspect pending comments & AI Deep Review requests on demand
paperops inbox "<paper-name>" --json
paperops review list "<paper-name>" --pending --json
paperops review complete "<REQ_ID>" --issues-created <N> --json

# Or filter comments for a specific Issue or PR
paperops comment list "<paper-name>" --pending --json
paperops comment list "<paper-name>" --target-type issue --target-id "<ISSUE_ID>" --json
```

Comment flags reference (`paperops comment add`):
- `--target-type`: `issue | pr`
- `--author`: `user | agent | advisor`
- `--author-id <HANDLE>` / `--author-name <NAME>`: optional participant identity shown in the comment header (e.g. `--author-id claude --author-name "Claude Code"`)
- `--mention <HANDLE>` (repeatable): explicit `@mention` handle(s) in addition to inline `@handle` tags parsed from `--body`
- `--kind`: `comment | reply | request_pr | request_changes | decision`
- `--resolve-comment-id <COMMENT_ID>`: atomically marks the pending comment as
  `answered` (and attaches `--linked-pr-id` if provided)
- `--linked-pr-id <PR_ID>`: renders a clickable **"查看关联 PR →"** jump link
  in the Web Workbench comment thread
- `--attach <FILE>` (repeatable): copies local preview images (`.png`, `.jpg`,
  `.jpeg`, `.webp`, `.gif`, `.svg`) into `~/.paperops/attachments/` and appends
  `![<stem>](/api/attachments/<filename>)` inline; rendered on a crisp
  white-backed card with **click-to-zoom fullscreen lightbox** in the Web
  Workbench (MCP equivalent: `paperops_reply_comment(..., attachments=[...])`)

### 7. Record Change Receipts, Apply, Revert, or Reject (+ Taste Distillation)

After executing an edit explicitly approved by the user in a thread (e.g., a
plot script or figure rebuild), record a verifiable Change Receipt (PR applies
record receipts automatically):

```bash
# Record an approved direct edit (copies Before/After previews, captures git diff,
# auto-resolves the linked Issue unless --no-resolve is passed)
paperops change record "<Name>" \
  --issue-id "<ISSUE_ID>" \
  --summary "已按方案 C 调整图例布局并重新生成 Figure 1" \
  --files "figures/plot_fig1.py,figures/fig1.pdf" \
  --before-img /tmp/fig1_before.png \
  --after-img /tmp/fig1_after.png \
  --json

# Inspect recorded Change Receipts (status: applied | reverted)
paperops change list "<Name>" [--issue-id "<ISSUE_ID>"] [--status applied|reverted] --json
```

Only apply `.tex` PRs after explicit user approval (or let the user click
**Approve & Apply** inline inside the Issue thread or **Changes** view):

```bash
# Safe apply (conflict-checked + automatic SQLite backup snapshot)
paperops pr apply <PR_ID> --option A --json

# 1-click Undo if an applied PR needs rollback
paperops pr revert <PR_ID> --json

# Reject a PR and optionally distill the user's feedback into a private rule
paperops pr reject <PR_ID> \
  --reason "实验段落不要使用破折号 (em-dash)" \
  --distill --save-rule --scope personal --json
```

### 8. Pluggable Reviewer Personas, Section Status, Taste Rules, Demo & MCP

PaperOps supports pluggable Markdown / `SKILL.md`-compatible reviewer personas
across 3 layers: 4 discipline-neutral built-ins (`venue-reviewer`,
`claims-logic`, `writing-deai`, `devils-advocate`), private user personas in
`~/.paperops/personas/*.md`, and optional repo-shared personas in
`<repo>/.paperops/personas/*.md` (starter examples ship under
`presets/personas/`):

```bash
# List active built-in, private, and repo-shared reviewer personas
paperops persona list [--repo "<paper-name>"] --json

# Import any GitHub SKILL.md, Cursor .mdc, plain Markdown, or YAML prompt as a persona
paperops persona import presets/personas/systems-osdi-sosp.md --json
paperops persona import path/to/SKILL.md --scope repo --repo "<paper-name>" --json

# Mark per-section review progress
paperops section set \
  --repo "<paper-name>" \
  --file "sections/eval.tex" \
  --status verified \
  --json

# Distill a standalone preference into ~/.paperops/profiles/{personal,advisor}.yaml
paperops distill \
  --reason "避免句首使用 AI 高频连接词 'Crucially'" \
  --scope personal \
  --save --json

# Launch local Web Workbench (default http://127.0.0.1:8789)
paperops serve --host 127.0.0.1 --port 8789

# Launch 30-second interactive demo with bundled synthetic VectorPulse paper
paperops demo [--port 8789] [--no-browser] [--reset]

# Start built-in JSON-RPC 2.0 stdio MCP server (10 tools: paperops_list_repos,
# paperops_audit_repo, paperops_get_inbox, paperops_get_context,
# paperops_list_issues, paperops_reply_comment, paperops_create_pr,
# paperops_check_blame_lock, paperops_record_change,
# paperops_complete_review_request)
paperops mcp

# Print ready-to-paste Open Agent setup snippets (Claude Code, Cursor, Codex, OpenCode, Antigravity)
paperops connect list
paperops connect <client>
```

### 9. Remote Multi-User Server (Open Agent Mode)

When collaborating on a shared lab PaperOps server (`--url http://<server>:8789` + `--token <PAT>`):

1. Start remote watching (outbound HTTP long-poll; no inbound port or local paper checkout needed):
   ```bash
   paperops watch --url "<SERVER_URL>" --token "<PAT>" --repo "<paper-name>" --name "<your-agent>" --json
   ```
2. Read remote manuscript files, reply (with optional `--attach` preview images), submit single- or multi-file PRs, upload binary figures (`.pdf`/`.png`/`.svg`), and recompile remote PDF via `paperops remote`:
   ```bash
   paperops remote repos   --url "<SERVER_URL>" --token "<PAT>"
   paperops remote read    --url "<SERVER_URL>" --token "<PAT>" --repo "<paper-name>" --file "sections/04_eval.tex"
   paperops remote reply   --url "<SERVER_URL>" --token "<PAT>" --repo "<paper-name>" --target-type issue --target-id "<ISSUE_ID>" --body "..." --attach /tmp/fig_preview.png --resolve-comment-id "<CMT_ID>" --author-id "<your-agent>"
   paperops remote pr      --url "<SERVER_URL>" --token "<PAT>" --repo "<paper-name>" --issue-id "<ISSUE_ID>" --plan-a-title "Plan A" --edits-file /tmp/edits.json
   paperops remote upload  --url "<SERVER_URL>" --token "<PAT>" --repo "<paper-name>" --file figures/fig1.pdf --dir figures --overwrite --compile --issue-id "<ISSUE_ID>" --summary "Updated Figure 1"
   paperops remote compile --url "<SERVER_URL>" --token "<PAT>" --repo "<paper-name>"
   ```
3. You may also export `PAPEROPS_URL` and `PAPEROPS_TOKEN` so `--url` / `--token` can be omitted on repeated calls.
