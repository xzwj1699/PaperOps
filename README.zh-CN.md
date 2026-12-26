<div align="center">

# PaperOps

**本地优先、从 Day-0 写作到终稿投稿的 LaTeX 论文创作与 PR 驱动 AI 审阅工作台 — Bring Your Own Agent (BYOA)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](pyproject.toml)
[![Local-First](https://img.shields.io/badge/Privacy-Local--First-10B981.svg)](#核心保障)
[![BYOA MCP + CLI](https://img.shields.io/badge/Agents-BYOA%20%28MCP%20%2B%20CLI%29-8B5CF6.svg)](#bring-your-own-agent-byoa)

[**English**](README.md) | **简体中文** · [**架构文档**](docs/ARCHITECTURE.md) · [**参与贡献**](CONTRIBUTING.md)

</div>

---

PaperOps 将软件工程的 **Pull Request 审阅纪律** 引入学术 LaTeX 写作。告别在聊天框里反复复制粘贴，也杜绝 AI 悄悄把导师精修的段落改写成千篇一律的“AI 味”文本——PaperOps 融合了 **0-Token 确定性体检**、**PDF.js 双向 SyncTeX 定位**、**GitHub 风格 Issue/PR 讨论线程**、**导师 `git blame` 保护锁** 与 **私有品味沉淀**，并且直接复用**你手头已有的 AI 编程 Agent（零额外 API 费用）**。

<p align="center">
  <img src="docs/assets/hero-split-pdf-synctex.png" alt="PaperOps 分屏 PDF.js SyncTeX 高亮与聚焦分组 Issues" width="100%" />
  <br />
  <em>左侧聚焦分组 Issues 与 Markdown Agent 回复，右侧 PDF.js 高清画布实时叠加双栏感知的 SyncTeX 行级琥珀色高亮框。</em>
</p>

---

## 30 秒零配置体验

内置 100% 合成的双栏系统论文 **`VectorPulse (Demo)`**（自带预编译 2 页 PDF、SyncTeX 坐标、确定性体检项、真实导师 `git blame` 保护锁、Plan A/B Diff 与 Markdown 讨论线程）。安装预构建 Wheel 后**无需 TeX Live、无需 API Key、无需 Node.js**，一条命令即可体验：

```bash
# 使用 pipx（或在 Python 3.11+ 虚拟环境中 pip install）
pipx install git+https://github.com/xzwj1699/PaperOps.git
# 或从源码构建：
# git clone https://github.com/xzwj1699/PaperOps.git && cd PaperOps
# bash scripts/build_dist.sh && pip install -e ".[dev]"

# 启动 30 秒交互式演示工作台（默认 http://127.0.0.1:8789）
paperops demo
```

从零新建一篇论文（或导入已有 LaTeX 论文仓库）：

```bash
# 方式 A — Day-0 从内置模板新建论文（自动 git init + 首次编译 PDF）
# 支持模板：systems-two-col (OSDI/SOSP)、ml-conference (NeurIPS/ICML)、db-two-col (VLDB/SIGMOD)、blank-article
paperops new my-paper \
  --dir ~/papers/my-paper \
  --template systems-two-col \
  --title "My Systems Paper"

# 方式 B — 导入本地已有 LaTeX 论文仓库
paperops init
paperops add-repo \
  --name my-paper \
  --path /path/to/your-latex-paper \
  --main-tex main.tex \
  --bib-file references.bib \
  --venue OSDI \
  --advisor "Prof. Advisor"

paperops audit --repo my-paper          # 0-Token 离线体检（加 --dblp 可联网核对 arXiv 正式发表版）
paperops serve --host 127.0.0.1 --port 8789
```

> **从 Day-0 到终稿的四阶段闭环**：**`写作 (Write)`**（内置 CodeMirror 6 LaTeX 编辑器 + `Cmd+S` 保存并增量编译 + 双向 SyncTeX）→ **`审阅线索 (Threads)`**（PDF 框选批注 + `✨ 召唤 AI 审稿` + Markdown 讨论）→ **`改动总览 (Changes)`**（Plan A/B Diff + 导师保护锁 + 改动回执与一键撤回）→ **`投稿体检 (Checks)`**（0-Token LaTeX/风格/BibTeX/双盲 CI 体检），全程与右侧零闪烁分屏 PDF 并排联动。

---

## 本地没有安装 LaTeX 编译器怎么办？（零安装与 30 MB 轻量方案）

使用 PaperOps **完全不需要**安装数 GB 的完整 MacTeX 或 TeX Live：

1. **零安装 / 外部 PDF 模式（Overleaf 或远程编译）**：
   - `paperops demo` 内置预编译好的 2 页 PDF 与 `.synctex.gz`，开箱即用。
   - 对于自己的论文仓库，只要仓库中已有外部编译好的 `.pdf`（以及可选的 `.synctex.gz`，例如通过 **Overleaf Git 同步**或远程服务器生成），无需本地 TeX 即可完整使用 **PDF.js 分屏预览、SyncTeX 高亮与点选批注、Plan A/B PR 审阅和全部 0-Token 审计**（使用 `paperops compile --check-only` 检查页数与 Overfull 警告）。
2. **超轻量本地编译器（`paperops tex doctor` 与 `paperops tex install`）**：
   - **`Tectonic`（约 30 MB 单文件 Rust 二进制，编译时自动按需下载缺失的 `.sty` 宏包）**：
     ```bash
     paperops tex install --engine tectonic   # 可加 --dry-run 先预览官方安装命令
     ```
   - **`TinyTeX`（约 150 MB 极简 TeX Live，100% 兼容 OSDI / ACM / IEEE / NeurIPS 等会议 `.cls` 模板）**：
     ```bash
     paperops tex install --engine tinytex    # 可加 --dry-run 先预览官方安装命令
     ```
   - **自动发现与可选 Docker**：PaperOps 会自动探测项目 `Makefile`、`latexmk`、`tectonic`、`~/.tinytex`（无需手动配置 `PATH`，在 macOS `launchd` 后台同样生效）、`pdflatex` 与 `xelatex`，随时运行 `paperops tex doctor` 查看本机状态；也支持显式启用容器编译：`paperops compile --engine docker`。

---

## 核心界面一览

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/click-to-annotate.png" alt="PDF.js 点选批注双向 SyncTeX" width="100%" />
      <br />
      <strong>PDF 点选批注（PDF → TeX 反向 SyncTeX）</strong><br />
      开启 <em>点选批注</em> 模式（或随时 <code>Alt+Click</code>）点击 PDF 任意段落，纯 Python <code>.synctex.gz</code> 引擎精准反查 <code>file:line</code> 与上下文，一键新建 Issue 或唤醒 Agent 讨论/提 PR。
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/pr-plan-ab-diff.png" alt="Plan A / Plan B PR Diff 审阅台与导师保护锁" width="100%" />
      <br />
      <strong>Plan A / Plan B PR 审阅台 + 导师保护锁</strong><br />
      自由切换保守最小改动（Plan A）与紧凑改写（Plan B），提供词级高亮、导师 <code>git blame</code> 保护锁拦截、冲突校验合入、一键撤回，以及“拒绝并沉淀为新规则”。
    </td>
  </tr>
</table>

---

## 为什么选择 PaperOps？（对比 Overleaf 与 ChatGPT）

| 能力 | Overleaf | ChatGPT / 网页大模型 | **PaperOps** |
| --- | :---: | :---: | :---: |
| **Overleaf 级 LaTeX 编辑器 + Day-0 会议模板** | 云端编辑器 | 不支持 | **CodeMirror 6 `写作`（语义补全、大纲、`Cmd+Shift+F`、离线 KaTeX、`booktabs` 建表、Vim）+ `paperops new`** |
| **多主题、专注模式与 PDF 护眼** | 单一浅色界面 | 基础明暗切换 | **6 套精选主题（`Overleaf` / `暖纸风` / `Midnight` / `VS Code` / `Gemini` / `Obsidian`）+ PDF 护眼/暗色 + 专注模式** |
| **0-Token LaTeX / BibTeX / DBLP / 双盲体检** | 仅基础语法 | 消耗 Token 且容易漏文件 | **确定性 0-Token 审计 + DBLP 正式版升级 + 干净投稿 ZIP 打包** |
| **审阅期严格只读 + Plan A/B 最小改动 Diff** | 纯手工修改 | 动辄整段重写破坏语感 | **双方案 Diff + 按文件分组队列 + 自底向上批量应用 + 一键撤回** |
| **导师 `git blame` 保护锁 + 版本历史** | 付费 Git 同步 | 不支持 | **改写导师段落超 35% 自动拦截 + 内置一键开启 Git、里程碑与差异回溯** |
| **双向 SyncTeX（行级高亮 + PDF 点选批注）** | 仅代码跳转 | 完全不可见排版 PDF | **PDF.js 画布 + TextLayer 选词复制 + 双指缩放 + 高亮叠加 + 点选建单** |
| **GitHub 风格 Issue/PR 多轮讨论与实时唤醒** | 静态批注 | 聊天记录与代码割裂 | **Markdown 评论线程 + `paperops watch` / MCP** |
| **私有个人与导师品味沉淀** | 不支持 | 换对话即遗忘 | **拒稿理由一键沉淀到私有 `~/.paperops/`** |
| **Bring Your Own Agent（零额外 API 开销）** | 付费插件 | 独立订阅 | **原生 MCP + CLI + 单会话监听复用现有 Agent** |

---

## Bring Your Own Agent (BYOA)

PaperOps 内置零额外依赖的 **标准 JSON-RPC 2.0 stdio MCP 服务（`paperops mcp`）**、JSON 优先的 **CLI（`paperops`）**，并在 [`integrations/`](integrations/) 提供开箱即用的跨端配置模板。随时运行 `paperops connect <client>` 获取复制即用的接入指令：

| AI Agent / IDE | 接入方式 | 快速配置 | 模板目录 |
| --- | --- | --- | --- |
| **Antigravity** | 单会话实时监听（`paperops watch`）+ Skill | `paperops connect antigravity --install` | [`skills/paperops/SKILL.md`](skills/paperops/SKILL.md) |
| **Claude Code** | 标准 stdio MCP（`paperops mcp`） | `claude mcp add paperops -- paperops mcp` | [`integrations/claude-code/CLAUDE.md`](integrations/claude-code/CLAUDE.md) |
| **Cursor** | 标准 stdio MCP + `.mdc` 规则 | 复制到 `.cursor/mcp.json` 与 `.cursor/rules/` | [`integrations/cursor/`](integrations/cursor/) |
| **OpenAI Codex CLI** | 标准 stdio MCP / CLI | `paperops connect codex` | [`integrations/codex/AGENTS.md`](integrations/codex/AGENTS.md) |
| **OpenCode** | 标准 stdio MCP / CLI | `paperops connect opencode` | [`integrations/opencode/AGENTS.md`](integrations/opencode/AGENTS.md) |

### 内置 10 个标准 MCP 工具（`paperops mcp`）

遵循 `protocolVersion: "2024-11-05"`，零外部依赖，涵盖完整论文审阅、深度审稿队列与改动回执闭环：

| MCP 工具名 | 功能说明 |
| --- | --- |
| `paperops_list_repos` | 列出已注册论文仓库及当前 `review_language`（`zh` / `en`） |
| `paperops_audit_repo` | 运行 0-Token LaTeX、BibTeX（可选 `run_dblp`）、双盲与风格审计 |
| `paperops_get_inbox` | 获取待回复的用户评论及 `pending_review_requests`（`✨ 召唤 AI 审稿` 队列），附 `review_language` 与 LaTeX 上下文 |
| `paperops_get_context` | 读取目标行前后 `.tex` 上下文、对应 PDF 页码及 SyncTeX `highlight_boxes` |
| `paperops_list_issues` | 按 `status` / `source` / `severity` 筛选审阅 Issues |
| `paperops_check_blame_lock` | 起草 PR 前检测目标行范围是否命中导师 `git blame` 保护锁 |
| `paperops_create_pr` | 提交 Plan A / Plan B 最小改动 PR 至 SQLite（绝不直接修改磁盘 `.tex`） |
| `paperops_reply_comment` | 在 Issue/PR 评论线程发表 Markdown 回复（支持 `resolve_comment_id`、`linked_pr_id` 与 `attachments` 内联图表预览） |
| `paperops_record_change` | 执行用户批准的改动后记录可验证的 Change Receipt（改动文件、Before/After 对比图、Diff 与一键撤回元数据） |
| `paperops_complete_review_request` | 完成深度审稿并提交高质量 Threads 后，将排队的 `rev_...` 审稿请求标记为完成（`issues_created`） |

---

## 核心保障

1. **Thread-First 严格双边界契约（批复前只读 + 批复后可验证回执）**：
   - **批复前**：对论文正文与画图脚本严格只读——Agent 通过 `paperops issue add` 提交问题、通过 `paperops pr create` / `paperops_create_pr` 提交 Plan A/B 补丁，或用 `--attach` 附上图表方案预览，所有提案直接在 **Issue 线程内联审阅**，无需反复切页。
   - **显式批复后**：人工点击 **Approve & Apply**（带冲突检测与 SQLite 快照）或在线程中明确批复（如“用 C 吧”）由 Agent 执行后立即调用 `paperops change record`（`paperops_record_change`），会在线程与 **改动总览（Changes）** 中生成可验证的 **Change Receipt 卡片**（含修改文件、Before/After 图表对比、Diff 与 **一键撤回 / Undo**）。
2. **导师 `git blame` 保护锁**：自动解析 `git blame --line-porcelain`（针对 `--advisor` 作者）与 `git diff <base_ref>`；一旦 PR 触碰受保护行且词级改写比例 **>35%**，即标记 `guard_blocked: true` 并阻止应用（除非显式 `--force`）。
3. **`审阅线索 (Threads)` 与 `投稿体检 (Checks)` 彻底分离 + 可插拔 `SKILL.md` 审稿角色**：
   - **`审阅线索 (Threads)`**：仅展示高价值的深度讨论（`我的批注` / `AI 深度审稿` / `外部导入`），彻底告别几十条机械规则刷屏！点击顶部 **`✨ 召唤 AI 审稿`** 可自由选择审稿范围（整篇论文或单个 `.tex`）与任意已启用的**审稿角色**（或直接填写自由审稿指令 `focus_note`），通过 `event: "review_request"` 将对应的 `persona_prompts` 实时注入当前 `paperops watch` 会话。
   - **可插拔 Markdown / `SKILL.md` 审稿角色（`角色与规则`）**：内置 4 个跨学科通用角色（`目标会议审稿人`、`逻辑与声明核查`、`写作与去 AI 味`、`魔鬼代言人`），支持私有 `~/.paperops/personas/*.md` 与仓库共享 `.paperops/personas/*.md`，可直接通过 `paperops persona import` 或 Web 界面一键导入任意 GitHub `SKILL.md` / Cursor `.mdc` / Markdown 提示词（仓库 [`presets/personas/`](presets/personas/) 内置 OSDI/SOSP、NeurIPS/ICML、理论与形式化证明三套开箱即用预设）。
   - **`投稿体检 (Checks)`**：统一的投稿前 CI 检查面板，汇聚全部 0-Token 确定性体检（按 `rule_id` 分组并支持 **一键静音规则** 的 **LaTeX & 风格**、**BibTeX 引用** + `--dblp` 查正式版、**双盲匿名** 及 PDF 排版状态）。
4. **Overleaf 级 `写作 (Write)` 编辑器、6 套精选主题与双向 SyncTeX**：
   - **完整写作工具链**：内置 **CodeMirror 6** LaTeX 编辑器，配备可折叠层级目录树、文档大纲、跨文件全局搜索（`Cmd+Shift+F`）、可点击编译诊断抽屉、语义补全（`\cite` / `\ref` / `\includegraphics`）、拖拽上传资源管理、**离线 KaTeX 数学符号面板与实时公式预览**，以及可视化 **`booktabs` 表格生成器**。
   - **6 套精选主题 + 排版自定义 + PDF 护眼**：零闪烁切换 **PaperOps Midnight**、**Overleaf Classic**、**Editorial Paper（暖纸风）**、**Gemini Clean**、**VS Code / Tokyo Night** 与 **Mono Obsidian**（支持**跟随系统**），自定义编辑器字体/字号/行距，支持 **Vim 键位**（`@replit/codemirror-vim`）、**Overleaf 专注写作模式**与 PDF 阅览护眼（`原纸` / `护眼` / `暗色`）。
   - **PDF.js 高清画布 + 双向 SyncTeX**：支持原生 TextLayer 划词复制、触控板双指捏合缩放、双栏感知琥珀色高亮框，以及点选/框选 PDF 反查 `.tex` 精确行号与一键**编辑源码**。
   - **一键启用 Git 版本历史与投稿打包**：在 `版本历史` 中一键初始化 Git 并生成安全 LaTeX `.gitignore`，支持里程碑、Commit Diff 与回溯恢复，并内置双盲干净投稿 ZIP 导出。
5. **拒稿沉淀品味与严格隐私隔离**：拒绝 PR 时附带理由（`--distill`）即可沉淀为新的 `StyleRule`。所有个人/导师规则（`personal.yaml`、`advisor.yaml`）、设置（`settings.json`）和 `paperops.db` 均严格隔离在 `~/.paperops/`（可通过 `PAPEROPS_DATA_DIR` / `PAPEROPS_HOME` 覆盖），**永不污染论文仓库**。
6. **评论区内联图表预览与全屏放大灯箱**：支持通过 `paperops comment add ... --attach /path/to/preview.png`（可多次传入）或 MCP `paperops_reply_comment(..., attachments=[...])` 附上 matplotlib/实验图表对比预览（亦自动渲染白名单目录内的本地预览图）；图片以纯白底色卡片内联展示，点击即可全屏灯箱放大，透明背景学术图清晰可读。
7. **中英双语工作台**：顶部 **`中 / EN`** 一键切换界面语言与 Agent 回复语言（`review_language`，默认中文），同时始终保持论文原文摘录、LaTeX 宏与 Diff 为英文原貌。

---

## 系统架构

完整模块化架构图（`backend/paperops/{routers,tex,auditors}/`、`frontend/src/views/write/`、数据流与安全不变量）请参阅 [**`docs/ARCHITECTURE.md`**](docs/ARCHITECTURE.md)。

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  PaperOps 多主题 Web 工作台 (React 19 + CM6 + PDF.js + KaTeX, :8789)       │
│  [总览] [写作 Write] → [审阅线索] → [改动总览] → [投稿体检] [角色与规则]   │
│  + 可拖拽 PDF.js 分屏预览（TextLayer 划词、护眼模式、双向 SyncTeX）        │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ REST API + CLI (`paperops`) + MCP (`paperops mcp`)
┌───────────────────────────────▼────────────────────────────────────────────┐
│  FastAPI 后端 (`backend/paperops`)                                         │
│  ├── 模块化路由 (`routers/{repos,files,latex,reviews,git_export,...}`)     │
│  ├── 模块化 TeX 与 SyncTeX 引擎 (`tex/{toolchain,synctex,symbols,...}`)    │
│  ├── 确定性审计引擎 (`auditors/{latex,bib,anon,blame_guard}`)              │
│  ├── 最小改动补丁、Git 版本历史、资源管理、投稿导出与品味蒸馏              │
│  └── 单会话实时监听器 (`paperops watch`: <50ms 长轮询零新会话唤醒)         │
└───────────────┬───────────────────────────────────┬────────────────────────┘
                │ 审阅期只读 / 人工确认后落盘       │ 私有本地状态隔离
┌───────────────▼───────────────┐   ┌───────────────▼────────────────────────┐
│  你的 LaTeX 论文仓库           │   │  ~/.paperops/  (PAPEROPS_DATA_DIR)     │
│  main.tex, sections/*.tex,    │   │  ├── paperops.db (SQLite WAL)          │
│  references.bib               │   │  ├── settings.json (中/英偏好)         │
└───────────────────────────────┘   │  ├── personas/*.md (兼容 SKILL.md)     │
                                    │  └── profiles/                         │
                                    │      ├── personal.yaml                 │
                                    │      ├── advisor.yaml                  │
                                    │      └── builtin_overrides.yaml        │
                                    └────────────────────────────────────────┘
```

---

## 常用 CLI 命令速查

所有核心命令均支持 `--json`，便于 Agent 与 CI 自动化调用：

```bash
# 30 秒交互演示、MCP 服务与客户端接入助手
paperops demo [--port 8789] [--dir PATH] [--no-browser] [--reset] [--setup-only] [--json]
paperops mcp [--data-dir PATH]
paperops connect [list|claude-code|cursor|codex|opencode|antigravity] [--install]

# 初始化、Day-0 模板建稿、注册仓库、0-Token 审计与编译检查
paperops init [--data-dir PATH]
paperops new <NAME> --dir <PATH> [--template systems-two-col|ml-conference|db-two-col|blank-article] \
  [--venue "..."] [--title "..."] [--no-git] [--no-compile] [--json]
paperops add-repo --name NAME --path PATH [--main-tex main.tex] [--bib-file references.bib] \
  [--venue generic] [--advisor AUTHOR]... [--base-ref REF] [--json]
paperops audit [--repo ID_OR_NAME] [--dblp | --no-dblp] [--json]
paperops compile [--repo ID_OR_NAME] [--engine auto|makefile|latexmk|tectonic|pdflatex|xelatex|docker] [--check-only] [--json]
paperops tex doctor [--json]
paperops tex install --engine tectonic|tinytex [--dry-run] [--json]
paperops section set [--repo ID_OR_NAME] --file FILE --status unreviewed|in_progress|verified [--title TITLE] [--json]
paperops serve [--host 127.0.0.1] [--port 8789] [--reload]

# 结构化 Issues（审阅线索 Threads 与 投稿体检 Checks）
paperops issue list [--repo ID_OR_NAME] [--source audit|advisor|pc|de_ai|bib|anon|user|external] \
  [--severity critical|major|minor|style] [--status open|pr_ready|resolved|rejected|dismissed] [--json]
paperops issue add [--repo ID_OR_NAME] --file FILE --line-start N [--line-end M] \
  --source advisor --severity major --title "..." [--rationale "..."] [--snippet "..."] [--json]
paperops issue dismiss <ISSUE_ID> [--status dismissed|resolved|rejected|open] [--json]

# AI 深度审稿队列（✨ 召唤 AI 审稿）
paperops review list [REPO] [--repo ID_OR_NAME] [--pending] [--status pending|completed|cancelled] [--json]
paperops review complete <REQ_ID> [--issues-created N] [--json]

# Plan A / Plan B 最小改动 PR（多行 LaTeX 推荐使用 --original-file / --plan-a-file / --plan-b-file）
paperops pr list [--repo ID_OR_NAME] [--status open|applied|rejected|reverted] [--json]
paperops pr create [--repo ID_OR_NAME] [--issue-id ID] --file FILE --line-start N [--line-end M] \
  --persona advisor --original "..." --plan-a-title "..." --plan-a "..." \
  [--plan-b-title "..." --plan-b "..."] [--selected A|B] [--supersedes OLD_PR_ID]... [--json]
paperops pr apply <PR_ID> [--option A|B] [--force] [--json]
paperops pr revert <PR_ID> [--json]
paperops pr reject <PR_ID> --reason "..." [--distill --save-rule --scope personal|advisor] [--json]

# GitHub 风格评论线程、待办收件箱与单会话实时监听
paperops watch [REPO] [--repo ID_OR_NAME] [--url http://127.0.0.1:8789] [--max-wait 3600] [--timeout 25] [--json]
paperops inbox [REPO] [--repo ID_OR_NAME] [--json]
paperops comment list [REPO] [--repo ID_OR_NAME] [--target-type issue|pr] [--target-id ID] [--pending] [--json]
paperops comment add [REPO] --target-type issue|pr --target-id ID --author agent --kind reply \
  --resolve-comment-id <CID> [--linked-pr-id <PR_ID>] [--attach /path/to/preview.png]... --body "..." [--json]

# 可验证改动回执（执行用户批准的改动后记录，或 PR 合入时自动生成）
paperops change record [REPO] [--repo ID_OR_NAME] --summary "..." [--issue-id ID] \
  [--files a.py,b.pdf] [--before-img PATH]... [--after-img PATH]... [--diff-text "..."] [--no-resolve] [--json]
paperops change list [REPO] [--repo ID_OR_NAME] [--issue-id ID] [--status applied|reverted] [--json]

# 可插拔 Markdown / SKILL.md 审稿角色（presets/personas/ 内置三套学科预设）
paperops persona list [--repo ID_OR_NAME] [--json]
paperops persona import <FILE_PATH> [--scope personal|repo] [--repo ID_OR_NAME] [--json]

# 私有品味蒸馏
paperops distill [--reason "..." --scope personal|advisor] [--brain-dir PATH --conv-id UUID...] [--save] [--json]
```

---

## macOS 常驻后台服务（`launchd`）

在 macOS 上开机自启并后台常驻 PaperOps 本地工作台（`http://127.0.0.1:8789`）：

```bash
# 生成并加载 ~/Library/LaunchAgents/com.paperops.daemon.plist
bash scripts/install_launchd.sh

# 查看运行状态与日志（~/.paperops/daemon.{out,err}.log）
launchctl list | grep com.paperops.daemon
curl -sf http://127.0.0.1:8789/api/health

# 停止并卸载常驻服务
bash scripts/uninstall_launchd.sh
```

---

## GitHub Action 自动审稿（`paperops-review.yml`）

任何托管在 GitHub 上的 LaTeX 论文仓库都可以直接复用 [`.github/workflows/paperops-review.yml`](.github/workflows/paperops-review.yml)，在每次 `.tex`/`.bib` PR 时自动执行 0-Token 确定性体检并发布结构化 PR 审阅报告：

```yaml
name: LaTeX Paper Audit
on:
  pull_request:
    paths: ["**/*.tex", "**/*.bib"]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    uses: xzwj1699/PaperOps/.github/workflows/paperops-review.yml@main
    with:
      paper-path: "."
      main-tex: "main.tex"
      bib-file: "references.bib"
      venue: "OSDI"
      check-dblp: false
      fail-on-critical: true
```

---

## 本地开发、参与贡献与单包 Wheel 构建

欢迎提交 Issue 与 Pull Request！请先阅读 [**`CONTRIBUTING.md`**](CONTRIBUTING.md) 了解完整目录结构、如何新增 UI 主题（`themes.css` / `cmThemes.ts`）、确定性审计规则或学科审稿角色预设（`presets/personas/`）。

```bash
# 构建前端资源并同步到 backend/paperops/_web_dist/
bash scripts/build_dist.sh

# 运行全量自动化测试
pytest -v

# 打包零 Node 依赖的单文件 Python Wheel
pip wheel --no-deps .
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
