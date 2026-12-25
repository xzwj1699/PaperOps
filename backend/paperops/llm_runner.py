"""Dual-mode LLM runner: Chinese-first Agent-Native prompts, Antigravity local dispatcher, and optional OpenAI-compatible HTTP client."""

from __future__ import annotations

import asyncio
import os
import time
from typing import Any, Literal

import httpx

from .models import (
    AgentMode,
    Issue,
    PRProposal,
    PaperRepo,
    ReviewComment,
    StyleRule,
)


_PERSONA_GUIDANCE: dict[str, str] = {
    "advisor": (
        "导师视角 (Advisor)：重点审查论点与实验证据是否一致、叙事逻辑是否连贯、"
        "是否缺失关键消融实验或前提假设，并以最小化 Diff 保留人工打磨过的英文表达。"
    ),
    "pc": (
        "顶会审稿人视角 (PC Reviewer)：重点查找方法论漏洞、基线对比是否公平、"
        "未量化的加速断言、缺失的系统开销说明以及实验设置不清晰之处。"
    ),
    "de_ai": (
        "去 AI 味编辑视角 (De-AI)：消除典型 LLM 过渡词、过度破折号、"
        "括号数字堆砌以及模板化三段式排比，同时保持系统论文的高信息密度。"
    ),
    "clarity": (
        "清晰度与结构视角 (Clarity)：检查章节衔接、符号一致性以及图表核心结论。"
    ),
}

_CHINESE_LANGUAGE_RULE = (
    "**语言要求（强制）**：所有 Issue 标题 (`--title`)、审阅依据 (`--rationale`)、"
    "PR 方案标题/说明 (`--plan-a-title`, `--plan-a-summary`, `--plan-b-title`, `--plan-b-summary`) "
    "以及 Comment 回复 (`--body`) **必须使用自然、精炼的中文撰写**；"
    "仅在引用论文英文原句、LaTeX 命令/宏、BibTeX key 或编写英文 LaTeX Diff (`--original`, `--plan-a`, `--plan-b`) 时保留英文原文。"
)


def is_llm_configured() -> bool:
    """Return True when standalone OpenAI-compatible credentials are present."""
    return bool(os.environ.get("PAPEROPS_LLM_API_KEY", "").strip())


def is_antigravity_connected() -> bool:
    """Return True when local Antigravity ConversationService credentials are present in env."""
    address = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    return bool(address and token)


def get_agent_mode(watcher_connected: bool = False) -> AgentMode:
    """Return active agent mode without exposing secrets (never auto-spawns per-comment conversations)."""
    if watcher_connected:
        return "watcher"
    if is_llm_configured():
        return "llm"
    return "manual"


def _antigravity_connection() -> tuple[str, str] | None:
    address = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    csrf_token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    if not address or not csrf_token:
        return None
    return address, csrf_token


def dispatch_antigravity_conversation(
    title: str,
    prompt_text: str,
    model: str = "pro",
    tags: list[str] | None = None,
    timeout_seconds: float = 8.0,
) -> str | None:
    """Create a local Antigravity conversation via Connect HTTP+JSON and return its conversation ID.

    Used only for explicit opt-in fallback batch dispatch. Never logs or exposes credentials.
    """
    conn = _antigravity_connection()
    if conn is None:
        return None
    address, csrf_token = conn

    project_id = os.environ.get("ANTIGRAVITY_PROJECT_ID", "").strip()
    payload: dict[str, Any] = {
        "title": title[:120],
        "model": model or "pro",
        "tags": tags or ["paperops"],
        "prompt": [{"text": prompt_text}],
    }
    if project_id:
        payload["projectId"] = project_id

    url = f"http://{address}/product.v1.ConversationService/CreateConversation"
    headers = {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrf_token,
    }

    try:
        resp = httpx.post(
            url,
            headers=headers,
            json=payload,
            timeout=timeout_seconds,
        )
        if resp.status_code >= 400:
            return None
        data = resp.json()
        conv = data.get("conversation") if isinstance(data, dict) else None
        if isinstance(conv, dict) and conv.get("id"):
            return str(conv["id"])
        if isinstance(data, dict) and data.get("id"):
            return str(data["id"])
        return None
    except Exception:
        return None


async def get_antigravity_conversation_state(
    conversation_id: str, timeout_seconds: float = 5.0
) -> str | None:
    """Poll GetConversation runState for a fallback batch conversation."""
    conn = _antigravity_connection()
    if conn is None:
        return None
    address, csrf_token = conn
    url = f"http://{address}/product.v1.ConversationService/GetConversation"
    headers = {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrf_token,
    }
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            resp = await client.post(
                url, headers=headers, json={"conversationId": conversation_id}
            )
            if resp.status_code >= 400:
                return None
            data = resp.json()
            state = data.get("state") if isinstance(data, dict) else None
            if isinstance(state, dict) and state.get("runState"):
                return str(state["runState"])
            return None
    except Exception:
        return None


async def archive_antigravity_conversation(
    conversation_id: str, timeout_seconds: float = 5.0
) -> bool:
    """Archive a completed fallback conversation so it never clutters the sidebar."""
    conn = _antigravity_connection()
    if conn is None:
        return False
    address, csrf_token = conn
    url = f"http://{address}/product.v1.ConversationService/UpdateConversation"
    headers = {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrf_token,
    }
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            resp = await client.post(
                url,
                headers=headers,
                json={
                    "conversationId": conversation_id,
                    "annotations": {"archived": True},
                },
            )
            return resp.status_code < 400
    except Exception:
        return False


async def auto_archive_when_idle(
    conversation_id: str,
    poll_interval: float = 5.0,
    max_wait: float = 600.0,
) -> None:
    """Background task that archives an opt-in fallback conversation once it finishes running."""
    started_at = time.monotonic()
    saw_running = False
    while (time.monotonic() - started_at) < max_wait:
        await asyncio.sleep(poll_interval)
        run_state = await get_antigravity_conversation_state(conversation_id)
        if run_state == "RUN_STATE_RUNNING":
            saw_running = True
            continue
        if run_state == "RUN_STATE_IDLE" and (
            saw_running or (time.monotonic() - started_at) >= 10.0
        ):
            await archive_antigravity_conversation(conversation_id)
            return


def build_agent_prompt(
    repo: PaperRepo,
    mode: Literal["review", "pr"] = "review",
    personas: list[str] | None = None,
    rules: list[StyleRule] | None = None,
    section_file: str | None = None,
    issues: list[Issue] | None = None,
) -> str:
    """Build a Chinese-first copy-ready prompt for Agent-Native sessions."""
    active_personas = personas or ["advisor", "pc", "de_ai"]
    enabled_rules = [r for r in (rules or []) if r.enabled]
    personal_and_advisor = [
        r for r in enabled_rules if r.scope in ("personal", "advisor")
    ]

    lines: list[str] = [
        f"# PaperOps Agent 协同任务：{'起草最小化 Diff PR' if mode == 'pr' else '论文深度审阅'}",
        "",
        f"- **论文仓库**: `{repo.name}` (`{repo.path}`)",
        f"- **目标会议/期刊**: `{repo.venue}`",
        f"- **主 TeX**: `{repo.main_tex}` | **BibTeX**: `{repo.bib_file}`",
        f"- {_CHINESE_LANGUAGE_RULE}",
    ]
    if section_file:
        lines.append(f"- **聚焦文件**: `{section_file}`")
    if repo.advisor_authors:
        lines.append(
            f"- **导师保护作者 (`git blame`)**: {', '.join(repo.advisor_authors)} "
            "（严禁在无充分理由时大幅改写导师已润色段落 >35%！）"
        )

    lines.extend(["", "## 启用的审阅视角"])
    for p in active_personas:
        desc = _PERSONA_GUIDANCE.get(p, f"{p} 视角：按顶会标准严格审视。")
        lines.append(f"- **{p}**: {desc}")

    if personal_and_advisor:
        lines.extend(["", "## 作者与导师品味规则（必须遵守）"])
        for r in personal_and_advisor[:25]:
            lines.append(
                f"- `[{r.scope}/{r.category}]` `{r.pattern}` — {r.description or r.source_note}"
            )

    if mode == "review":
        target_hint = section_file or "各章节 .tex 文件"
        lines.extend(
            [
                "",
                "## 执行步骤",
                f"1. 只读阅读 `{repo.path}` 中的 `{target_hint}`（**不要直接修改 `.tex` 文件**）。",
                "2. 仅提交高价值、可落地的审阅问题（避免吹毛求疵），附精确文件名、行号与论文英文原句摘录。",
                "3. 使用下方 `paperops issue add` 命令写入工作台（标题和依据请全部使用中文）：",
                "",
                "```bash",
                f'paperops issue add --repo "{repo.id}" \\',
                '  --file "sections/example.tex" --line-start 42 --line-end 46 \\',
                '  --source advisor --severity major \\',
                '  --title "此处断言缺少定量数据支撑" \\',
                '  --rationale "正文写到 \\"significantly faster\\"，建议补充具体加速比与工作负载条件。" \\',
                '  --snippet "Verbatim English LaTeX excerpt"',
                "```",
            ]
        )
    else:
        lines.extend(["", "## 待起草 Minimal-Diff PR 的目标 Issues"])
        if issues:
            for iss in issues:
                lines.append(
                    f"- `{iss.id}` [{iss.severity}/{iss.source}] `{iss.file}:{iss.line_start}-{iss.line_end}` — **{iss.title}**"
                )
                if iss.rationale:
                    lines.append(f"  - 依据: {iss.rationale}")
                if iss.snippet:
                    lines.append(f"  - 原文摘录: `{iss.snippet[:200]}`")
        else:
            lines.append("- 请通过 `paperops issue list` 选取待处理的 critical/major Issues。")

        lines.extend(
            [
                "",
                "## 执行步骤（Minimal-Diff PR 工作流）",
                "1. **严禁直接修改 `.tex` 文件**！请先阅读上下文并设计 **Plan A（保守最小改动）** 与 **Plan B（更紧凑/重构表达）** 两套英文修改方案。",
                "2. `--original` 必须是目标 `.tex` 文件中**逐字完全匹配**的子串，以确保 PaperOps 冲突检测通过。",
                "3. 方案标题与说明请用中文，英文论文修改内容放入 `--plan-a` / `--plan-b`：",
                "",
                "```bash",
                f'paperops pr create --repo "{repo.id}" \\',
                '  --issue-id "<issue_id>" \\',
                '  --file "sections/example.tex" --line-start 42 --line-end 46 \\',
                '  --persona advisor \\',
                '  --original "Exact verbatim original English LaTeX from file" \\',
                '  --plan-a-title "方案 A：保守最小改动" \\',
                '  --plan-a-summary "仅补充定量数据，保留原句主干结构" \\',
                '  --plan-a "Proposed English LaTeX for Plan A" \\',
                '  --plan-b-title "方案 B：更紧凑表达" \\',
                '  --plan-b-summary "合并冗余从句，进一步压缩篇幅" \\',
                '  --plan-b "Proposed English LaTeX for Plan B"',
                "```",
            ]
        )

    return "\n".join(lines) + "\n"


def build_comment_reply_prompt(
    repo: PaperRepo,
    target_type: Literal["issue", "pr"],
    target: Issue | PRProposal | None,
    comments: list[ReviewComment],
    rules: list[StyleRule],
    trigger_comment: ReviewComment,
) -> str:
    """Build a focused prompt instructing a spawned Antigravity agent to reply to a user comment."""
    needs_pr = trigger_comment.kind in ("request_pr", "request_changes")
    enabled_rules = [
        r for r in rules if r.enabled and r.scope in ("personal", "advisor")
    ]

    lines: list[str] = [
        f"# PaperOps 评论自动响应任务 ({target_type.upper()} `{trigger_comment.target_id}`)",
        "",
        f"- **论文仓库**: `{repo.name}` (ID: `{repo.id}`, 路径: `{repo.path}`, 会议: `{repo.venue}`)",
        f"- **触发评论 ID**: `{trigger_comment.id}` | **类型**: `{trigger_comment.kind}`",
        f"- {_CHINESE_LANGUAGE_RULE}",
        "",
    ]

    if isinstance(target, Issue):
        lines.extend(
            [
                "## 目标 Issue 信息",
                f"- **ID**: `{target.id}` | **位置**: `{target.file}:{target.line_start}-{target.line_end}`",
                f"- **来源/严重度**: `{target.source}` / `{target.severity}` | **状态**: `{target.status}`",
                f"- **标题**: {target.title}",
                f"- **依据**: {target.rationale}",
                f"- **原文片段**: `{target.snippet[:260]}`",
                "",
            ]
        )
    elif isinstance(target, PRProposal):
        lines.extend(
            [
                "## 目标 PR 信息",
                f"- **ID**: `{target.id}` | **关联 Issue**: `{target.issue_id or '无'}`",
                f"- **位置**: `{target.file}:{target.line_start}-{target.line_end}` | **状态**: `{target.status}`",
                f"- **当前选项**: {', '.join(f'{o.label}: {o.title}' for o in target.options)}",
                "",
            ]
        )

    lines.append("## 完整评论上下文")
    for c in comments:
        marker = " ← [当前待回复]" if c.id == trigger_comment.id else ""
        lines.append(
            f"- [{c.created_at}] **{c.author}** (`{c.kind}`, `{c.id}`){marker}: {c.body}"
        )

    if enabled_rules:
        lines.extend(["", "## 需要遵守的私人/导师品味规则（摘要）"])
        for r in enabled_rules[:15]:
            lines.append(
                f"- `[{r.scope}/{r.category}]` `{r.pattern}` — {r.description or r.source_note}"
            )

    lines.extend(
        [
            "",
            "## 执行要求",
            f"1. 读取 `{repo.path}` 中对应 `.tex` 文件的完整上下文（以及 `~/.paperops/profiles/` 下的品味规则）。",
            "2. **严禁直接修改任何 `.tex` 或 `.bib` 文件！**",
        ]
    )

    if needs_pr:
        issue_flag = ""
        if isinstance(target, Issue):
            issue_flag = f'  --issue-id "{target.id}" \\\n'
        elif isinstance(target, PRProposal) and target.issue_id:
            issue_flag = f'  --issue-id "{target.issue_id}" \\\n'
        target_file = target.file if target is not None else "main.tex"
        target_l1 = target.line_start if target is not None else 1
        target_l2 = target.line_end if target is not None else target_l1
        lines.extend(
            [
                "3. 根据用户评论方向，用 `paperops pr create` 生成包含 **Plan A / Plan B** 的最小化 Diff PR（`--original` 必须逐字匹配目标文件；方案标题与说明用中文，LaTeX 修改内容用英文）：",
                "```bash",
                f'paperops pr create --repo "{repo.id}" \\',
                f"{issue_flag}"
                f'  --file "{target_file}" --line-start {target_l1} --line-end {target_l2} \\',
                '  --persona advisor \\',
                '  --original "Exact verbatim original English LaTeX" \\',
                '  --plan-a-title "方案 A：保守最小改动" \\',
                '  --plan-a-summary "中文说明改动点" \\',
                '  --plan-a "Proposed English LaTeX A" \\',
                '  --plan-b-title "方案 B：更紧凑重写" \\',
                '  --plan-b-summary "中文说明改动点" \\',
                '  --plan-b "Proposed English LaTeX B" --json',
                "```",
                "4. 创建 PR 后，务必使用下方命令用**自然中文**回复该评论并附上 `--linked-pr-id <新PR的ID>`（同时自动标记原评论为已回复）：",
                "```bash",
                f'paperops comment add "{repo.id}" \\',
                f'  --target-type {target_type} --target-id "{trigger_comment.target_id}" \\',
                '  --author agent --kind reply \\',
                f'  --resolve-comment-id "{trigger_comment.id}" \\',
                '  --linked-pr-id "<PR_ID>" \\',
                '  --body "已按你的建议生成最小化 Diff PR（含方案 A / B），请到 PR 审阅台对比查看。..."',
                "```",
            ]
        )
    else:
        lines.extend(
            [
                "3. 结合论文原文上下文，用**自然、清晰、有理有据的中文**直接回答用户的追问或讨论意见，通过下方命令写回工作台（自动将原评论标记为已回复）：",
                "```bash",
                f'paperops comment add "{repo.id}" \\',
                f'  --target-type {target_type} --target-id "{trigger_comment.target_id}" \\',
                '  --author agent --kind reply \\',
                f'  --resolve-comment-id "{trigger_comment.id}" \\',
                '  --body "你的中文专业回复..."',
                "```",
            ]
        )

    return "\n".join(lines) + "\n"


def build_batch_inbox_prompt(
    repo: PaperRepo,
    pending_comments: list[ReviewComment],
    rules: list[StyleRule],
) -> str:
    """Build a batch review prompt to process all pending user comments in one Antigravity turn."""
    enabled_rules = [
        r for r in rules if r.enabled and r.scope in ("personal", "advisor")
    ]
    lines: list[str] = [
        f"# PaperOps 批量评论响应任务（共 {len(pending_comments)} 条待处理评论）",
        "",
        f"- **论文仓库**: `{repo.name}` (ID: `{repo.id}`, 路径: `{repo.path}`, 会议: `{repo.venue}`)",
        f"- {_CHINESE_LANGUAGE_RULE}",
        "- **红线**：严禁直接编辑任何 `.tex` 文件；需要修改时统一使用 `paperops pr create` 提交 Plan A / B 提案。",
        "",
        "## 待处理评论列表",
    ]
    for c in pending_comments:
        lines.append(
            f"- `{c.id}` | `{c.target_type}:{c.target_id}` | 类型=`{c.kind}` | 内容: {c.body}"
        )

    if enabled_rules:
        lines.extend(["", "## 私人/导师品味规则（摘要）"])
        for r in enabled_rules[:12]:
            lines.append(
                f"- `[{r.scope}/{r.category}]` `{r.pattern}` — {r.description or r.source_note}"
            )

    lines.extend(
        [
            "",
            "## 执行流程",
            f'1. 先运行 `paperops inbox "{repo.id}" --json` 查看每条待处理评论对应的完整 Issue/PR 详情与文件路径。',
            "2. 逐条只读检查对应 `.tex` 上下文；若评论类型为 `request_pr` 或 `request_changes`，先运行 `paperops pr create` 生成 Plan A/B 最小化 Diff PR。",
            "3. 对每条待处理评论运行 `paperops comment add` 用中文回复，并传入 `--resolve-comment-id <comment_id>`（如有新 PR 同时传入 `--linked-pr-id <pr_id>`）。",
        ]
    )
    return "\n".join(lines) + "\n"


async def run_llm_completion(
    system_prompt: str,
    user_prompt: str,
    temperature: float = 0.2,
    timeout_seconds: float = 60.0,
) -> str:
    """Call an optional OpenAI-compatible chat completions endpoint (for CI / standalone mode)."""
    api_key = os.environ.get("PAPEROPS_LLM_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError(
            "PAPEROPS_LLM_API_KEY is not set. Use Agent-Native prompt mode or set "
            "PAPEROPS_LLM_API_KEY, PAPEROPS_LLM_BASE_URL, and PAPEROPS_LLM_MODEL."
        )
    base_url = os.environ.get(
        "PAPEROPS_LLM_BASE_URL", "https://api.openai.com/v1"
    ).rstrip("/")
    model = os.environ.get("PAPEROPS_LLM_MODEL", "gpt-4o-mini")

    chinese_enforced_system = (
        f"{system_prompt}\n\n{_CHINESE_LANGUAGE_RULE}"
        if "中文" not in system_prompt
        else system_prompt
    )

    async with httpx.AsyncClient(timeout=timeout_seconds) as client:
        resp = await client.post(
            f"{base_url}/chat/completions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": model,
                "temperature": temperature,
                "messages": [
                    {"role": "system", "content": chinese_enforced_system},
                    {"role": "user", "content": user_prompt},
                ],
            },
        )
        resp.raise_for_status()
        data = resp.json()
        return str(data["choices"][0]["message"]["content"])
