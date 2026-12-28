<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-wordmark-dark.svg" />
  <img src="docs/assets/logo-wordmark-light.svg" alt="PaperOps" height="58" />
</picture>

<br />

**面向 AI 时代的本地优先 & 可自部署 Overleaf 替代方案 — 实时多人协同、Overleaf/Git 双向同步、HotCRP 风格格式检查，以及 GitHub PR 式 Open Agent 审稿协作。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](pyproject.toml)
[![本地优先 & 实验室多人版](https://img.shields.io/badge/%E9%83%A8%E7%BD%B2-%E6%9C%AC%E5%9C%B0%E5%8D%95%E4%BA%BA%20%2B%20%E5%AE%9E%E9%AA%8C%E5%AE%A4%E5%A4%9A%E4%BA%BA%E7%89%88-47A141.svg)](docs/multiplayer-server.md)
[![Open Agent](https://img.shields.io/badge/Open%20Agent-Gemini%20CLI%20%C2%B7%20Antigravity%20%C2%B7%20Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Cursor-8B5CF6.svg)](docs/open-agent.md)

[**English**](README.md) · **简体中文** · [**文档 Wiki**](docs/README.md) · [**系统架构**](docs/ARCHITECTURE.md) · [**参与贡献**](CONTRIBUTING.md)

</div>

<p align="center">
  <img src="docs/assets/hero-overleaf-write.png" alt="PaperOps Overleaf 经典浅色主题工作台：实时 KaTeX 预览与 Retina PDF 分屏" width="100%" />
</p>

---

## 30 秒上手体验

无需安装 TeX Live，也无需 API Key，一条命令即可用内置的合成双栏系统论文 **`VectorPulse`** 启动完整体验（预编译 PDF、SyncTeX 高亮、Plan A/B PR 提案、HotCRP 格式检查、Git 历史全部就绪）：

```bash
pip install git+https://github.com/xzwj1699/PaperOps.git
paperops demo
```

---

## 为什么选择 PaperOps？

| 维度 | 云端 Overleaf | 普通 AI 对话 / Coding Agent | **PaperOps** |
| --- | --- | --- | --- |
| **隐私与编译速度** | 云端排队、编译超时限制 | 上传草稿或直接盲改本地文件 | **本地 `127.0.0.1` 或实验室自部署服务器；私有状态完全隔离在论文目录之外** |
| **Overleaf 兼容链路** | Git 同步需付费订阅 | 无法同步 Overleaf | **一键 Overleaf 导入 + 加密双向 Pull/Push 同步（冲突自动中止保护现场）** |
| **写作与文献体验** | 网页编辑、手动贴 BibTeX | 无 PDF 预览与双向定位 | **CM6 + Vim + `⌘V` 粘贴截图直插 + 实时 KaTeX + 一键 arXiv/DOI/DBLP 搜文献写入 `.bib`** |
| **可控 AI 协作** | 付费插件能力有限 | 单一大对话易失控、直接覆盖 | **按位置锚定讨论区、`问 AI (⌘K)`、Plan A/B 词级 Diff、微调应用与精确 Undo** |
| **投稿前质量把关** | 仅支持编译 | 缺乏确定性格式与匿名校验 | **本地 HotCRP 风格 PDF 格式检查、一键 `latexdiff` 红蓝修订 PDF、干净 arXiv ZIP** |
| **多人协同 & Open Agent** | 无 Open Agent 协议 | 仅限单人使用 | **Yjs CRDT 实时多人编辑、静默查看合作者位置、RBAC、管理员运维面板、Open Agent 协议** |

---

## 核心界面一览

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/discussions-pr-light.png" alt="PR 驱动的审稿讨论区：Plan A/B 词级 Diff 与 PDF 定位高亮" width="100%" />
      <br />
      <strong>PR 驱动的 AI 审稿协作（Plan A / Plan B）</strong><br />
      在 PDF 画框批注或编辑器选中文字按 <code>⌘K</code> 发起聚焦讨论；Agent 提交带左右对照词级 Diff 的提案，支持在线 <em>微调并应用</em>、自动重编 PDF 与精确单块 Undo。
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/checks-format-light.png" alt="本地 HotCRP 风格 PDF 格式检查与静态投稿审计" width="100%" />
      <br />
      <strong>本地 HotCRP 风格 PDF 格式检查</strong><br />
      内置 USENIX / ACM / ICML / NeurIPS / ICLR / IEEE / VLDB 预设，本地一键核对纸张尺寸、正文页数、Type 3 字体、字号行距、双盲泄密与 BibTeX 预印本，告别反复提交 HotCRP 刷邮件。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/overview-light.png" alt="论文总览、章节审阅进度与排版诊断" width="100%" />
      <br />
      <strong>论文就绪度总览与章节追踪</strong><br />
      清晰追踪各章节审阅状态、待批提案数与编译诊断，一键跳转源码或 PDF 对应页面。
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/hero-overleaf-write.png" alt="Overleaf 经典浅色编辑器、实时 KaTeX 预览与自动编译" width="100%" />
      <br />
      <strong>Overleaf 级写作工作台</strong><br />
      支持目录树、大纲、跨文件搜索、<code>⌘V</code> 粘贴截图自动上传、一键 arXiv/DOI/DBLP 文献插入、自动编译开关、随时切换主 <code>.tex</code> / <code>XeLaTeX</code> 引擎与清缓存重编，以及一键 <code>latexdiff</code> 修订 PDF。
    </td>
  </tr>
</table>

---

## 快速开始

### 1. 本地单人模式
```bash
# 从内置顶会模板创建新论文
paperops new my-paper --dir ~/papers/my-paper --template systems-two-col

# 或直接启动工作台，从 Overleaf / GitHub / ZIP / 本地文件夹导入
paperops serve --host 127.0.0.1 --port 8789
```

### 2. 实验室多人服务器模式
一键部署到实验室 Linux 服务器，开启 Yjs 实时多人协同、邀请链接、权限分级（Owner / Editor / Commenter）与管理员运维面板：
```bash
bash scripts/deploy_lab_server.sh <ssh-host> --bind-host <server-ip> --port 8789 --allow-makefile
```

### 3. 接入你常用的 AI Agent（Open Agent）
```bash
paperops connect gemini-cli    # Gemini CLI (标准 stdio MCP + GEMINI.md)
paperops connect antigravity --install  # Antigravity Skill + 实时监听
paperops connect claude-code   # Claude Code (标准 stdio MCP, 10 工具)
paperops connect cursor        # Cursor (.cursor/mcp.json + 规则)
paperops watch --repo my-paper # 实时监听（<50ms 唤醒，支持多 Agent @路由）
```

---

## 文档 Wiki 导航

完整使用说明已按主题拆分整理至 [`docs/`](docs/README.md) 目录：

| 文档 | 内容说明 |
| --- | --- |
| [**快速上手与编译配置**](docs/getting-started.md) | 安装、`paperops demo`、顶会模板、轻量 TeX（`Tectonic`/`TinyTeX`）、项目编译设置与清缓存重编、macOS 后台常驻 |
| [**写作、引文与投稿检查**](docs/writing-and-review.md) | 编辑器快捷键、`⌘V` 粘贴插图、arXiv/DOI/DBLP 一键引文、Plan A/B 审稿提案、HotCRP 格式检查、`latexdiff` 修订 PDF、干净 arXiv ZIP |
| [**Overleaf 导入与 Git 双向同步**](docs/overleaf-and-git-sync.md) | Overleaf 机构版/Pro 双向同步、免费版 ZIP 导入、Token 加密存储、Yjs 安全 Pull/Push 与冲突保护 |
| [**实验室多人服务器与运维面板**](docs/multiplayer-server.md) | `--server-mode` 自部署、Yjs 实时协同、静默查看位置、角色权限与邀请链接、管理员运维面板与安全加固 |
| [**Open Agent 接入指南**](docs/open-agent.md) | MCP、CLI、零安装 HTTP `/api/agent-guide`、`@mention` 路由、`先审后改 / 自动修` 策略与自定义角色/规则包 |
| [**系统架构与安全设计**](docs/ARCHITECTURE.md) | 架构图、模块化前后端结构与核心安全隔离不变量 |

---

## 开源协议

基于 [MIT License](LICENSE) 开源。
