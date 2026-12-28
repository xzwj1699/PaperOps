<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-wordmark-dark.svg" />
  <img src="docs/assets/logo-wordmark-light.svg" alt="PaperOps" height="58" />
</picture>

<br />

**面向 AI 时代的本地 Overleaf 替代品 —— 离线极速写 LaTeX、双向 SyncTeX 阅览 PDF，并像审 GitHub PR 一样掌控每一处 AI 改动。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](pyproject.toml)
[![Local-First](https://img.shields.io/badge/Privacy-Local--First-10B981.svg)](#架构与隐私隔离)
[![Open Agent](https://img.shields.io/badge/Open%20Agent-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Cursor%20%C2%B7%20Antigravity-8B5CF6.svg)](#开放-agent-接入open-agent)

[**English**](README.md) | **简体中文** · [**架构文档**](docs/ARCHITECTURE.md) · [**参与贡献**](CONTRIBUTING.md)

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/theme-tokyo-eyecare.png" />
    <img src="docs/assets/hero-overleaf-write.png" alt="PaperOps 本地 LaTeX 写作与审阅工作台" width="100%" />
  </picture>
</p>

---

## 30 秒立即体验

内置合成双栏演示论文 **`VectorPulse`** —— 自带预编译 PDF、SyncTeX 高亮、Plan A/B Diff 与 Git 历史，无需预先安装 TeX Live 或配置 API Key：

```bash
pip install git+https://github.com/xzwj1699/PaperOps.git
# 或从源码安装：
# git clone https://github.com/xzwj1699/PaperOps.git && cd PaperOps && bash scripts/build_dist.sh && pip install -e .

paperops demo
```

---

## 为什么选择 PaperOps？

| 对比维度 | 云端 Overleaf | 直接用 AI 聊天 / 编程 Agent | **PaperOps** |
| --- | --- | --- | --- |
| **本地速度与隐私** | 云端托管，受限于编译队列与额度 | 上传草稿或直接覆写本地文件 | **纯本地运行于 `127.0.0.1`，私有数据隔离在 `~/.paperops/`** |
| **数学公式与表格** | 在线纯手工编写 | 无实时公式预览与建表工具 | **123 符号离线 KaTeX 面板、实时公式预览、CSV/Markdown → `booktabs` 建表器** |
| **主题与 PDF 护眼** | 固定单一浅色界面 | 无法预览排版 PDF | **6 套精选明暗主题、专注写作模式、原纸 / 护眼 / 暗色 PDF、Vim 键位** |
| **Git 历史与投稿打包** | Git 同步需付费，手工清理注释 | 缺乏可视化里程碑与干净打包 | **可视化 Git 版本历史、里程碑、快速初始化 Git、干净投稿 / arXiv ZIP 导出** |
| **可控 Diff 审阅** | 仅手工修改 | 单一长聊天框，容易整段重写 | **按位置锚定讨论区、`问 AI (⌘K)`、Plan A/B `v1→v2` 词级 Diff、微调后应用与精确撤回** |
| **Agent 成本与锁定** | 付费 AI 插件 | 绑定单一模型厂商 | **开放 Agent 接入（Open Agent）：原生 MCP（`paperops mcp`）、CLI 与实时 `paperops watch`** |

---

## 界面一览

### Overleaf 级离线写作与数学体验

内置 **CodeMirror 6** LaTeX 编辑器，完整配备可折叠层级目录树、`\cite` / `\ref` / `\includegraphics` / 宏命令语义补全、文档大纲、`⌘⇧F` 跨文件搜索、可点击编译诊断抽屉、选中即现的 **`问 AI (⌘K)`** 悬浮入口、123 符号离线 KaTeX 公式面板与实时预览栏，以及支持从 Excel / CSV / Markdown 导入的 `booktabs` 可视化建表器。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/hero-overleaf-write.png" alt="Overleaf Classic 浅色主题写作界面、层级目录树、实时 KaTeX 预览与高清 PDF 分屏" width="100%" />
      <br />
      <strong>Overleaf Classic + 实时 KaTeX 预览</strong> —— 层级目录树、JetBrains Mono 源码排版、实时公式栏、编译诊断与 2× Retina PDF.js 分屏。
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/theme-editorial-math.png" alt="Editorial Paper 暖纸风专注写作模式与离线 KaTeX 数学符号面板" width="100%" />
      <br />
      <strong>Editorial Paper 暖纸风 + 专注模式 + 公式面板</strong> —— 柔和护眼纸感、收起左侧导航栏沉浸写作，随时调出离线 KaTeX 符号面板。
    </td>
  </tr>
</table>

### 6 套精选主题、PDF 护眼与 Vim 键位

零闪烁切换 **PaperOps Midnight**、**Overleaf Classic**、**Editorial Paper（暖纸风）**、**Gemini Clean**、**Tokyo Night** 与 **Mono Obsidian**，支持**跟随系统**自动切换。可自由调整离线字体（JetBrains Mono / SF Mono / Serif / Sans）、字号（`12–18px`）、行距、**Vim 键位**、**Overleaf 专注写作模式**，以及 **原纸 / 护眼 / 暗色** 三档 PDF 阅览模式。

<p align="center">
  <img src="docs/assets/theme-tokyo-eyecare.png" alt="Tokyo Night 暗色主题、暗色护眼 PDF、Vim 模式与 6 主题外观面板" width="100%" />
</p>

### PR 驱动的 AI 协作（告别盲目整段改写）

把杂乱的长对话拆分为**按段落锚定的讨论区线程** —— 在 PDF 画布上框选批注，或在源码中划词按 **`问 AI (⌘K)`** 即可就地发起讨论。在统一的 **`讨论区`** 标签页（`待处理 · 待批提案 · 已应用 · 已关闭`）内，直接在单张 **`v1 → v2`** 版本化提案卡片中对比 **Plan A / Plan B** Myers 词级并排 Diff，支持 **`微调后应用`**、无冲突提案批量采纳、采纳后自动重编译 PDF，以及精确逆向撤回。支持按仓库配置 `agent_edit_policy`（默认`先审后改`，可选`辅助直改`）、人工段落 `git blame` 保护锁、可插拔 `SKILL.md` 审稿角色（`presets/personas/`）、按需启用的 YAML 规则包（`presets/rules/`）与团队共享规则（`Team / Lab`）。

<p align="center">
  <img src="docs/assets/pr-workbench-midnight.png" alt="PaperOps Midnight 主题提案审阅、Plan A/B Myers 词级并排 Diff 与 SyncTeX 琥珀色高亮" width="100%" />
</p>

### 投稿前静态检查与干净交付

- **静态预审检查**：自动定位 `Overfull \hbox`、未引用标签、重复词、BibTeX 缺漏与 `arXiv` 预印本（支持 `--dblp` 核对正式发表版），以及针对编译后 PDF 与可见正文的严格双盲匿名检查。
- **可视化 Git 版本历史与里程碑**：在 `版本历史` 中快速初始化 Git 并生成安全 LaTeX `.gitignore`，直观查看每次提交的文件差异、标记投稿里程碑并随时恢复任意历史版本。
- **干净投稿 / arXiv ZIP 打包**：预览并导出符合会议或 arXiv 要求的压缩包，支持内存级剥离 `%` 注释、自动携带 `.bbl` 并过滤未引用资源。

---

## 快速上手

### 从模板新建论文或导入已有仓库

```bash
# 从内置模板新建论文（systems-two-col | ml-conference | db-two-col | blank-article）
paperops new my-paper --dir ~/papers/my-paper --template systems-two-col --title "My Paper Title"

# 或导入本地已有 LaTeX 仓库
paperops init
paperops add-repo --name my-paper --path /path/to/paper --venue OSDI --advisor "Co-Author Name"
paperops audit --repo my-paper
paperops serve --host 127.0.0.1 --port 8789
```

### 自动发现本地 TeX 工具链（无需安装数 GB 完整 TeX Live）

PaperOps 自动发现项目 `Makefile`、`latexmk`、`tectonic`、`~/.tinytex`、`pdflatex` 与 `xelatex`（亦支持显式 `--engine docker`，以及对接 Overleaf Git 同步的外部 PDF 零编译预览模式）：

```bash
paperops tex doctor                       # 查看本机已识别的编译引擎
paperops tex install --engine tectonic    # 约 30 MB 单文件 Rust 编译器（自动拉取缺失宏包）
paperops tex install --engine tinytex     # 约 150 MB 精简 TeX Live，完整兼容各类会议 .cls 模板
```

可选 macOS 后台常驻服务（开机自启 `http://127.0.0.1:8789`）：

```bash
bash scripts/install_launchd.sh           # 随时卸载：bash scripts/uninstall_launchd.sh
```

---

## 开放 Agent 接入（Open Agent）

直接复用你正在使用的 AI 编程工具，无需额外购买 API。运行 `paperops connect <client>` 即可获取配置片段：

| Agent / IDE | 接入方式 | 快速配置 | 配置模板 |
| --- | --- | --- | --- |
| **Claude Code** | 标准 stdio MCP（10 个工具） | `claude mcp add paperops -- paperops mcp` | [`integrations/claude-code/CLAUDE.md`](integrations/claude-code/CLAUDE.md) |
| **Cursor** | 标准 stdio MCP + `.mdc` 规则 | 复制至 `.cursor/mcp.json` 与 `.cursor/rules/` | [`integrations/cursor/`](integrations/cursor/) |
| **Codex CLI** | 标准 stdio MCP / CLI | `paperops connect codex` | [`integrations/codex/AGENTS.md`](integrations/codex/AGENTS.md) |
| **OpenCode** | 标准 stdio MCP / CLI | `paperops connect opencode` | [`integrations/opencode/AGENTS.md`](integrations/opencode/AGENTS.md) |
| **Antigravity** | 实时 `paperops watch` + Skill | `paperops connect antigravity --install` | [`skills/paperops/SKILL.md`](skills/paperops/SKILL.md) |

亦提供可复用的 GitHub Action 工作流：[`.github/workflows/paperops-review.yml`](.github/workflows/paperops-review.yml)。

---

## 架构与隐私隔离

所有私有状态（`paperops.db`、`settings.json`、私有角色 `personas/*.md` 与偏好规则 `profiles/*.yaml`）均严格保存在 `~/.paperops/`（可通过 `PAPEROPS_DATA_DIR` 覆盖），永不写入你的论文仓库。

```text
backend/paperops/
├── api.py             # FastAPI 应用入口与静态前端挂载
├── routers/           # repos, files, latex, reviews, git_export, personas_rules, deps
├── tex/               # toolchain, synctex, symbols, diagnostics
├── auditors/          # latex_audit, bib_audit, anon_audit, blame_guard
├── mcp_server.py      # 零外部依赖 JSON-RPC 2.0 stdio MCP 服务（10 个工具）
└── cli.py             # Click + Rich 命令行入口（`paperops`）
frontend/src/
├── themes.css         # 6 套主题语义设计令牌与 Tailwind v4 桥接
├── utils/             # themeManager.ts, cmThemes.ts（同步 CM6 主题与 Vim）
├── views/             # 5 标签工作台：OverviewView, WriteView (+ write/), IssuesView（讨论区）, BibAnonView（投稿检查）, RulesStudioView
└── components/        # PdfSplitPane, WriteInlineAiModal, InlinePrCard, AppearancePopover, MathSymbolPopover, LiveMathBar, TableBuilderModal, HistoryModal, ExportModal
```

更多模块数据流与安全不变量请参阅 [**`docs/ARCHITECTURE.md`**](docs/ARCHITECTURE.md)；如需新增主题、静态审计规则或社区角色预设（`presets/personas/`），欢迎阅读 [**`CONTRIBUTING.md`**](CONTRIBUTING.md)。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
