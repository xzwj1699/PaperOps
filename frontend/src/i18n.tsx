import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api } from './api/client'

export type UILanguage = 'zh' | 'en'

const STORAGE_LANG_KEY = 'paperops.ui_language'

const DICT: Record<UILanguage, Record<string, string>> = {
  zh: {
    // Brand & Sidebar
    'app.subtitle': '学术论文 PR 审阅工作台',
    'sidebar.repos': '论文仓库',
    'sidebar.noRepos': '(尚未添加论文仓库)',
    'sidebar.addRepo': '添加论文仓库',
    'sidebar.deleteRepoTitle': '移除当前论文仓库',
    'sidebar.entry': '入口:',
    'sidebar.protectedAuthors': '受保护作者',
    'nav.overview': '总览',
    'nav.write': '写作',
    'nav.issues': '审阅线索',
    'nav.prs': '改动总览',
    'nav.bibAnon': '投稿体检',
    'nav.rules': '品味与规则库',

    // Top bar
    'topbar.noRepo': '未选择论文仓库',
    'topbar.refresh': '刷新数据',
    'topbar.audit': '一键审计 (0 Token)',
    'topbar.compile': '编译 & 检查 PDF',
    'topbar.openPdf': '打开 PDF',
    'topbar.splitPdf': '分屏 PDF',
    'topbar.agentPrompt': '生成 Agent 审稿指令',
    'topbar.summonReview': '召唤 AI 审稿',
    'topbar.watcherListening': '单会话实时监听中',
    'topbar.watcherWorking': 'Gemini 正在回复...',
    'topbar.watcherOffline': '未连接实时监听',
    'topbar.watcherTooltipLive':
      '复用同一个 Antigravity Gemini 对话实时响应，不新建额外对话、保留热上下文',
    'topbar.watcherTooltipOffline':
      '点击复制开启实时监听口令，发给你正在改论文的 Antigravity 对话即可开启零新对话实时回复',
    'topbar.pendingComments': '待处理评论 ({n})',
    'topbar.pendingCopyCmd': '复制「开启监听」口令（推荐）',
    'topbar.pendingCopyCmdDesc': '在当前对话开启实时监听，零额外对话',
    'topbar.pendingAutoArchive': '临时自动归档会话处理',
    'topbar.pendingAutoArchiveDesc': '后台一次性处理全部待回复评论，完成后自动归档',

    // Empty state
    'empty.welcome': '欢迎使用 PaperOps 审阅工作台',
    'empty.desc':
      '添加一个本地 LaTeX 论文仓库，即可享受 GitHub PR 级别的 Diff 审阅、PDF.js 双向 SyncTeX 高亮批注、Plan A/B 对比、导师手改行 git blame 保护锁，以及 0-Token 全自动体检。',
    'empty.addFirst': '添加第一个论文仓库',

    // Overview
    'overview.loading': '正在加载论文总览与章节进度...',
    'overview.selectRepo': '请先在左侧选择或添加一个论文仓库',
    'overview.openIssues': '待处理 Issues',
    'overview.goIssues': '前往 Issues 队列排查 →',
    'overview.openPrs': '待审 PR Diff',
    'overview.appliedPrs': '已合并 {n}',
    'overview.goPrs': '进入 PR 审阅台 (Plan A/B) →',
    'overview.sectionProgress': '章节定稿进度',
    'overview.sectionsFraction': '{v} / {t} 节',
    'overview.pdfLayout': 'PDF 页数 & 排版',
    'overview.pagesUnit': '{n} 页',
    'overview.engine': '引擎: {e}',
    'overview.notCompiled': '尚未编译检查',
    'overview.bibAnonAlerts': 'BibTeX & 双盲警报',
    'overview.goBibAnon': '查看参考文献与匿名体检 →',
    'overview.trackerTitle': '逐章节审校清单 (Section Review Tracker)',
    'overview.trackerDesc':
      '记录每个 .tex 章节的审阅状态：点击状态段可在「未审 → 进行中 → 已人工定稿」之间一键切换，点击「定位 PDF」直达对应页码。',
    'overview.unreviewed': '未审',
    'overview.inProgress': '进行中',
    'overview.verified': '已人工定稿',
    'overview.verifiedShort': '已定稿',
    'overview.locatePdf': '定位 PDF',
    'overview.reviewPrompt': '审稿指令',
    'overview.noSections': '未发现章节文件。点击顶部「一键审计 (0 Token)」扫描仓库中的 .tex 文件。',
    'overview.compileDiag': '最近编译与排版诊断',
    'overview.expandLog': '展开日志尾部',
    'overview.collapseLog': '收起日志',

    // Issues View
    'issues.searchPlaceholder': '搜索标题、文件、规则 ID 或代码片段...',
    'issues.bulkPrBtn': '为选中的 {n} 条 Issues 生成 PR 指令',
    'issues.showingCount': '共显示 {shown} / {total} 条',
    'issues.viewFocused': '聚焦审阅 (分组)',
    'issues.viewFlat': '全部平铺',
    'issues.highSignalHeader': '重点审阅项 ({n})',
    'issues.highSignalHint': 'Advisor / PC / De-AI / PDF 批注 及 Critical · Major 问题优先呈现',
    'issues.ruleGroupsHeader': '机械规则分组 ({groups} 组 · {items} 条 Minor/Style)',
    'issues.ruleGroupLabel': '规则分组',
    'issues.itemsCount': '{n} 条',
    'issues.expandGroup': '展开全部',
    'issues.collapseGroup': '收起分组',
    'issues.muteRule': '静音此规则',
    'issues.mutingRule': '静音中...',
    'issues.allSources': '全部来源',
    'issues.allSeverities': '全部级别',
    'issues.allStatuses': '全部状态',
    'issues.loading': '正在加载 Issues 队列...',
    'issues.emptyTitle': '当前筛选条件下没有匹配的 Issues',
    'issues.emptyDesc': '你可以切换状态筛选，点击「一键审计 (0 Token)」，或在右侧 PDF 上点选批注。',
    'issues.tableHeader': '问题摘要 & 位置',
    'issues.actions': '操作',
    'issues.rationale': '审阅依据',
    'issues.prPrompt': 'PR 指令',
    'issues.viewPr': '查看 PR →',
    'issues.oneClickPr': '一键提 PR',
    'issues.draftingPr': '生成中…',
    'issues.pendingReply': '待回复',
    'issues.prPending': '待批 PR',
    'issues.resolve': '已解决',
    'issues.reopen': '重新打开',
    'issues.dismiss': '不采用',

    // Step A: Threads View
    'threads.searchPlaceholder': '搜索线索标题、文件、讨论内容或代码片段...',
    'threads.filterAll': '全部线索',
    'threads.filterUser': '我的批注',
    'threads.filterAi': 'AI 深度审稿',
    'threads.filterExternal': '外部导入',
    'threads.aiSubAll': '全部角色',
    'threads.aiSubAdvisor': '导师',
    'threads.aiSubPc': 'PC 审稿人',
    'threads.aiSubDeAi': '去 AI 味',
    'threads.emptyTitle': '当前筛选条件下暂无审阅线索',
    'threads.emptyDesc': '让 AI 按导师 / PC 视角深度精读某个章节，或在右侧 PDF 上直接框选段落提批注。',
    'threads.ctaSummon': '召唤 AI 审稿',
    'threads.ctaPdfBox': '框选 PDF 提批注',
    'threads.reviewBannerLive': 'Gemini 正在按「{personas}」视角深度审阅 {scope}...',
    'threads.reviewBannerQueued': '已排队等待按「{personas}」视角深度审阅 {scope}（未连接实时监听）',
    'threads.reviewFullPaper': '整篇论文',
    'threads.cancelReview': '取消',

    // Step A: Summon AI Review Modal
    'summon.title': '召唤 AI 深度审稿',
    'summon.subtitle': '复用当前活跃 Gemini 对话热上下文，只读分析后直接生成 3–6 条高信噪比审阅线索',
    'summon.scopeLabel': '审阅范围 (Scope)',
    'summon.scopeFull': '整篇论文 (Full Paper)',
    'summon.loadingFiles': '正在读取仓库 .tex 文件列表...',
    'summon.personasLabel': '审稿视角 (可多选)',
    'summon.personaAdvisorTitle': '导师视角 (Advisor)',
    'summon.personaAdvisorDesc': '挑过强宣称、问误差棒、核对贡献定位',
    'summon.personaPcTitle': '严苛 PC 审稿人',
    'summon.personaPcDesc': '挑实验漏洞、边界条件、基线公平性',
    'summon.personaDeAiTitle': '去 AI 味精修 (De-AI)',
    'summon.personaDeAiDesc': '抓 LLM 套话、连续转折与机械句式',
    'summon.focusLabel': '关注重点 (可选)',
    'summon.focusPlaceholder': '例如：重点检查实验公平性、消融论证，或 Intro 的核心卖点衔接...',
    'summon.liveHint': '实时监听已连接：提交后将立即唤醒当前 Gemini 对话开始审稿',
    'summon.offlineHint': '当前未连接实时监听：提交后会生成审稿指令，支持一键复制或开启实时监听',
    'summon.submitLive': '立即开始深度审稿',
    'summon.submitOffline': '创建审稿任务并生成指令',
    'summon.submitting': '正在派发审稿任务...',
    'summon.offlineReadyTitle': '审稿任务已入队（尚未开启实时监听）',
    'summon.offlineReadyDesc': '你可以直接复制下方审稿指令发给 AI 对话，或复制「开启监听」口令让后续审稿自动秒回：',
    'summon.copyPrompt': '复制审稿指令',
    'summon.copiedPrompt': '已复制审稿指令',
    'summon.copyWatch': '复制开启监听口令',
    'summon.copiedWatch': '已复制监听口令',
    'summon.done': '完成',

    // Step A: Pre-Submission Checks View
    'checks.title': '投稿前确定性体检 (Pre-Submission Checks)',
    'checks.desc': '统一收敛 0-Token LaTeX/风格规则检查、BibTeX 规范与 DBLP 升级建议、双盲匿名泄露与 PDF 排版状态。',
    'checks.runAudit': '运行 0-Token 体检',
    'checks.runningAudit': '体检扫描中...',
    'checks.chipStyle': 'LaTeX & 风格',
    'checks.chipBib': 'BibTeX',
    'checks.chipAnon': '双盲匿名',
    'checks.chipPdf': 'PDF 排版',
    'checks.tabStyle': 'LaTeX & 风格',
    'checks.tabBib': 'BibTeX 引用',
    'checks.tabAnon': '双盲匿名',
    'checks.styleEmpty': '所有 LaTeX 与确定性风格规则检查均已清零！',
    'checks.pdfNotCompiled': '尚未编译',
    'checks.pdfCompileNow': '点击编译',
    'checks.passed': '已通过',
    'checks.openItems': '{n} 条待处理',
    'checks.ignore': '忽略',
    'checks.restore': '恢复',

    // Step B: Write View (CodeMirror 6 LaTeX Editor)
    'write.filesTitle': '源码文件',
    'write.newFile': '新建文件',
    'write.newFilePlaceholder': '例如: sections/4-eval.tex',
    'write.createBtn': '创建',
    'write.groupTex': 'LaTeX (.tex)',
    'write.groupBib': '参考文献 (.bib)',
    'write.groupOther': '配置与宏包',
    'write.groupFigures': '图表资源 (只读)',
    'write.unsaved': '未保存',
    'write.save': '保存',
    'write.saving': '保存中...',
    'write.saveCompile': '保存并编译 (⌘S)',
    'write.compiling': '编译中...',
    'write.locatePdf': '定位到 PDF',
    'write.wrap': '折行',
    'write.loadingFile': '正在读取源文件...',
    'write.selectFileHint': '请从左侧文件树选择一个 .tex 或 .bib 文件开始编辑',
    'write.copyInclude': '复制 \\includegraphics',
    'write.copiedInclude': '已复制引用代码',
    'write.backToSource': '返回源码',
    'write.openNewTab': '新标签打开',
    'write.renderingFigure': '正在渲染矢量图表...',
    'write.figureLoadError': '无法预览该图表文件',
    'write.collapseTree': '收起文件树',
    'write.expandTree': '展开文件树',
    'write.discardConfirm': '当前文件有未保存的改动，确定切换并放弃未保存内容吗？',
    'pdf.editSource': '编辑源码',

    // Step B: Add Repo / New from Template Modal
    'repoModal.title': '添加论文仓库',
    'repoModal.tabImport': '导入已有仓库',
    'repoModal.tabTemplate': '新建论文模板',
    'repoModal.nameLabel': '论文简称',
    'repoModal.venueLabel': '目标顶会 Venue',
    'repoModal.pathLabel': '本地 LaTeX 仓库路径',
    'repoModal.mainTexLabel': '入口主文件',
    'repoModal.bibLabel': 'BibTeX 文件',
    'repoModal.advisorLabel': '受保护作者 (git blame)',
    'repoModal.advisorHint': '逗号分隔，命中其修改行将触发保护锁',
    'repoModal.baseRefLabel': 'Git Base Ref (可选)',
    'repoModal.cancel': '取消',
    'repoModal.importSubmit': '添加仓库',
    'repoModal.importing': '注册中...',
    'repoModal.tplChoose': '选择论文模板',
    'repoModal.tplDirLabel': '目标保存目录',
    'repoModal.tplTitleLabel': '论文标题 (写入 \\title)',
    'repoModal.tplInitGit': '初始化 Git 仓库 (git init + 初始提交)',
    'repoModal.tplCompile': '首次自动编译 PDF',
    'repoModal.tplSubmit': '创建并开始写作',
    'repoModal.tplCreating': '正在生成模板与编译...',
    'repoModal.tplFilesCount': '{n} 个文件',

    // PR Workbench
    'pr.queueTitle': 'PR Diff 提案队列',
    'pr.count': '{n} 个',
    'pr.all': '全部',
    'pr.loading': '加载 PR 提案中...',
    'pr.empty': '暂无 PR 提案',
    'pr.emptyDesc': '从 Issues 队列勾选问题，或在评论区点击「评论并要求提 PR」。',
    'pr.genPrompt': '生成 PR 指令',
    'pr.selectPrompt': '选择左侧 PR 查看 Diff',
    'pr.selectDesc': '支持 Plan A / Plan B 方案对比、导师手改行 git blame 保护锁、一键合并与随时 Undo 回滚。',
    'pr.locatePdfPage': '定位 PDF (第 {p} 页)',
    'pr.rejectDistill': 'Reject + 提炼规则',
    'pr.approveApply': 'Approve & Apply',
    'pr.undoRevert': 'Undo / Revert 回滚原文件',
    'pr.reverted': '已从快照安全回滚',
    'pr.fullContext': '查看完整上下文 (±10行)',
    'pr.protectedBannerTitle': 'Advisor Protected-Lines (git blame) 保护警告',
    'pr.protectedHit': '命中 {lines} 行 · 占比 {pct}%',
    'pr.protectedForce': '我已逐行核对 Diff，确认强制覆盖受保护作者段落 (Force Apply)',
    'pr.activePlan': '当前审阅',
    'pr.protectedTag': '受保护行',

    // PDF Split Pane
    'pdf.pageBadge': '第 {page} 页',
    'pdf.pageBadgeTotal': '第 {page} 页 / 共 {total} 页',
    'pdf.prev': '上一页',
    'pdf.next': '下一页',
    'pdf.fitWidth': '适宽',
    'pdf.modePdfjs': 'PDF.js 增强',
    'pdf.modeIframe': '原生 iframe',
    'pdf.annotate': '框选批注',
    'pdf.annotateHint': '在 PDF 任意页面拖拽画框（或单击）即可反向定位 .tex 并批注；任意模式下按住 Alt+拖拽也可直接框选',
    'pdf.refresh': '刷新',
    'pdf.openTab': '新标签',
    'pdf.collapse': '收起',
    'pdf.emptyTitle': '尚未检测到已编译的 PDF',
    'pdf.emptyDesc': '点击下方按钮编译 LaTeX 或扫描现有输出目录中的 PDF 后，即可在此实时对照预览。',
    'pdf.rendering': '正在渲染高清 PDF 页面...',
    'pdf.locating': '正在通过 SyncTeX 反查 .tex 源码位置...',
    'pdf.notFound': '该位置未映射到仓库内的 .tex 源码（可能位于页边距或外部宏包区域）。',
    'pdf.popoverTitle': 'PDF 框选批注',
    'pdf.snippetToggle': 'LaTeX 源码片段',
    'pdf.boxPlaceholder': '输入批注或修改意见… (⌘+Enter 直接发给 @Agent)',
    'pdf.sendToAgent': '发给 @Agent',
    'pdf.requestPr': '要求提 PR',
    'pdf.saveIssueOnly': '仅存 Issue',

    // Comment Thread
    'comment.header': '讨论与迭代 (Comments)',
    'comment.pendingBadge': '{n} 条待回复',
    'comment.loading': '正在加载讨论记录...',
    'comment.empty':
      '还没有讨论记录。你可以在下方直接追问、说明偏好，或要求 PaperOps Agent 按你的思路生成/修改最小改动 PR。',
    'comment.authorUser': '你 (Author)',
    'comment.authorAgent': 'PaperOps Agent',
    'comment.authorAdvisor': '导师 (Advisor)',
    'comment.kindRequestPr': '请求提 PR',
    'comment.kindRequestChanges': '要求修改 PR',
    'comment.kindReply': 'Agent 回复',
    'comment.kindDecision': '审阅决定',
    'comment.waiting': '等待回复',
    'comment.answered': '已回复',
    'comment.linkedPr': '已生成关联 PR #{id}',
    'comment.viewLinkedPr': '查看关联 PR',
    'comment.liveBanner': '已实时唤醒当前 Gemini 对话，正在阅读上下文并回复...',
    'comment.livePolling': '(每 2 秒自动刷新)',
    'comment.offlineBanner': '评论已入队（尚未开启实时监听）',
    'comment.offlineHint': '发一次口令给你的 Gemini 对话，后续所有评论将自动实时回复',
    'comment.copyWatchCmd': '复制「开启监听」口令',
    'comment.copiedWatchCmd': '已复制口令',
    'comment.placeholder':
      '像 GitHub 一样追问或提出修改方向（例如：这里保留 however，但帮我把第二段过渡句改紧凑些）...',
    'comment.footerHint': '单会话热上下文，不新建额外对话',
    'comment.onlyComment': '仅留言',
    'comment.issueReply': '评论并 @Agent 回复',
    'comment.prReply': '追问 @Agent',
    'comment.issuePr': '评论并要求提 PR',
    'comment.prChanges': '要求按评论重改 PR',
    'comment.defaultPrPrompt': '请结合上下文与风格规则生成 Plan A / Plan B 最小改动 PR 提案。',
    'comment.defaultPrChangesPrompt':
      '请结合上下文与风格规则重新调整并生成 Plan A / Plan B 最小改动 PR 提案。',

    // Bib & Anon
    'bib.title': 'BibTeX 参考文献 & 双盲匿名体检中心',
    'bib.desc':
      '自动检测 arXiv 预印本可升级正式顶会版本、缺失字段/重复引用，以及投稿双盲期的机构/代码库/致谢泄露。',
    'bib.showResolved': '显示已解决/忽略',
    'bib.runDblp': '运行 DBLP 联网查正式版',
    'bib.runningDblp': '正在查询 DBLP...',
    'bib.anonRisk': '双盲匿名风险 (Anon)',
    'bib.anonPass': '双盲检查通过',
    'bib.anonWarn': '投稿前务必清零',
    'bib.bibIssues': 'BibTeX 规范问题',
    'bib.arxivUpgrades': 'arXiv / DBLP 升级建议',

    // Rules Studio
    'rules.title': '品味与规则库 (Taste & Rules Studio)',
    'rules.addRule': '新增自定义规则',
    'rules.searchPlaceholder': '搜索正则、说明或来源...',
    'rules.allRules': '全部规则',
    'rules.allCategories': '全部分类',

    // Sources
    'source.audit': 'Audit 审计',
    'source.advisor': 'Advisor 导师',
    'source.pc': 'PC 审稿人',
    'source.de_ai': 'De-AI 去味',
    'source.bib': 'BibTeX',
    'source.anon': '双盲 Anon',
    'source.user': 'PDF 批注',
    'source.external': '外部导入',

    // TeX Setup Modal
    'tex.setupBtn': 'TeX 配置',
    'tex.setupTooltip': '未检测到本地 LaTeX 编译器 — 点击查看 30 MB 轻量安装或零安装外置 PDF 方案',
    'tex.modalTitle': '本地未检测到 LaTeX 编译器 — 3 种零负担方案',
    'tex.modalSubtitle': 'PaperOps 无需安装 5 GB 完整 TeX Live，按需选择以下任一轻量方案即可：',
    'tex.optABadge': '方案 A · 最快推荐 (~30 MB)',
    'tex.optATitle': 'Tectonic 单文件编译器',
    'tex.optADesc': '基于 Rust 的现代 LaTeX 引擎，首次编译自动按需下载缺失宏包 (.sty)，几秒装完即用。',
    'tex.optAAlt': '或使用 Homebrew：',
    'tex.optBBadge': '方案 B · 顶会模板全兼容 (~150 MB)',
    'tex.optBTitle': 'TinyTeX 精简发行版',
    'tex.optBDesc': '完整兼容 OSDI / SOSP / ACM / IEEE / NeurIPS 等所有 .cls 模板，PaperOps 会自动发现 ~/.tinytex 无需改 PATH。',
    'tex.optCBadge': '方案 C · 0 MB 零本地安装',
    'tex.optCTitle': '外置 PDF 模式 (Overleaf / 远程服务器)',
    'tex.optCDesc': '无需安装任何本地 TeX：只要仓库中有外部编译好的 .pdf（以及可选的 .synctex.gz），即可直接使用 PDF.js 分屏预览、SyncTeX 高亮、Plan A/B PR 审阅和全部 0-Token 审计。',
    'tex.optCDocker': '如本机已安装 Docker，也可显式使用容器编译：',
    'tex.recheck': '重新检测编译器',
    'tex.checking': '检测中...',
    'tex.close': '关闭',
    'tex.copy': '复制',
    'tex.copied': '已复制',
    'tex.doctorHint': '终端诊断命令：',

    // Inline Figure Preview & Lightbox
    'img.zoom': '放大查看',
    'img.openTab': '新标签打开',
    'img.close': '关闭预览',
    'img.unavailable': '图片预览不可用',

    // v0.2 Unified Thread & Changes
    'changes.tabProposals': '待批复提案',
    'changes.tabHistory': '已落盘历史',
    'changes.appliedBadge': '已落盘变更',
    'changes.revertedBadge': '已回滚',
    'changes.appliedPill': '已变更 ({n})',
    'changes.undoBtn': 'Undo / 回滚',
    'changes.before': '修改前 (Before)',
    'changes.after': '修改后 (After)',
    'changes.viewDiff': '查看变更 Diff',
    'changes.hideDiff': '收起变更 Diff',
    'changes.emptyHistory': '暂无已落盘的变更记录。应用 PR 或由 Agent 记录已审批修改后，将显示在这里。',
    'changes.fullReview': '全屏审阅 ↗',
  },

  en: {
    // Brand & Sidebar
    'app.subtitle': 'Academic Paper PR Workbench',
    'sidebar.repos': 'Paper Repositories',
    'sidebar.noRepos': '(No repositories yet)',
    'sidebar.addRepo': 'Add Paper Repo',
    'sidebar.deleteRepoTitle': 'Remove current repository',
    'sidebar.entry': 'Main:',
    'sidebar.protectedAuthors': 'Protected authors',
    'nav.overview': 'Overview',
    'nav.write': 'Write',
    'nav.issues': 'Threads',
    'nav.prs': 'Changes',
    'nav.bibAnon': 'Checks',
    'nav.rules': 'Rules',

    // Top bar
    'topbar.noRepo': 'No Repository Selected',
    'topbar.refresh': 'Refresh Data',
    'topbar.audit': '0-Token Audit',
    'topbar.compile': 'Compile & Check PDF',
    'topbar.openPdf': 'Open PDF',
    'topbar.splitPdf': 'Split PDF',
    'topbar.agentPrompt': 'Agent Review Prompt',
    'topbar.summonReview': 'Summon AI Review',
    'topbar.watcherListening': 'Live Single-Chat Watch',
    'topbar.watcherWorking': 'Gemini Replying...',
    'topbar.watcherOffline': 'Watch Offline',
    'topbar.watcherTooltipLive':
      'Reuses one warm-context Antigravity Gemini conversation for instant replies with zero sidebar clutter',
    'topbar.watcherTooltipOffline':
      'Click to copy the 1-line watch command and send it to your active Antigravity paper chat',
    'topbar.pendingComments': 'Pending ({n})',
    'topbar.pendingCopyCmd': 'Copy Watch Command (Recommended)',
    'topbar.pendingCopyCmdDesc': 'Start live watch in your current chat with zero new chats',
    'topbar.pendingAutoArchive': 'Auto-Archive Batch Run',
    'topbar.pendingAutoArchiveDesc':
      'Handle all pending comments once in background and auto-archive',

    // Empty state
    'empty.welcome': 'Welcome to PaperOps Review Workbench',
    'empty.desc':
      'Add a local LaTeX repository for GitHub PR-style diffs, bidirectional PDF.js SyncTeX highlights & click-to-annotate, Plan A/B options, Advisor git-blame guards, and 0-token audits.',
    'empty.addFirst': 'Add Your First Paper Repo',

    // Overview
    'overview.loading': 'Loading overview & section tracker...',
    'overview.selectRepo': 'Select or add a paper repository from the sidebar',
    'overview.openIssues': 'Open Issues',
    'overview.goIssues': 'Inspect Issues Queue →',
    'overview.openPrs': 'Open PR Diffs',
    'overview.appliedPrs': '{n} Applied',
    'overview.goPrs': 'Open PR Workbench (Plan A/B) →',
    'overview.sectionProgress': 'Section Sign-Off',
    'overview.sectionsFraction': '{v} / {t} sections',
    'overview.pdfLayout': 'PDF Pages & Layout',
    'overview.pagesUnit': '{n} pp',
    'overview.engine': 'Engine: {e}',
    'overview.notCompiled': 'Not compiled yet',
    'overview.bibAnonAlerts': 'BibTeX & Anon Alerts',
    'overview.goBibAnon': 'Inspect BibTeX & Double-Blind →',
    'overview.trackerTitle': 'Section Review Tracker',
    'overview.trackerDesc':
      'Track every .tex section status (Unreviewed → In Progress → Verified) and jump straight to its rendered PDF page.',
    'overview.unreviewed': 'Unreviewed',
    'overview.inProgress': 'In Progress',
    'overview.verified': 'Verified',
    'overview.verifiedShort': 'Verified',
    'overview.locatePdf': 'Locate PDF',
    'overview.reviewPrompt': 'Review Prompt',
    'overview.noSections': 'No sections found yet. Click "0-Token Audit" to scan .tex files.',
    'overview.compileDiag': 'Latest Compile & Layout Diagnostics',
    'overview.expandLog': 'Show Log Tail',
    'overview.collapseLog': 'Hide Log Tail',

    // Issues View
    'issues.searchPlaceholder': 'Search title, file, rule ID, or snippet...',
    'issues.bulkPrBtn': 'Generate PR Prompt for {n} Issues',
    'issues.showingCount': 'Showing {shown} / {total}',
    'issues.viewFocused': 'Focused (Grouped)',
    'issues.viewFlat': 'Flat List',
    'issues.highSignalHeader': 'High-Signal Review Items ({n})',
    'issues.highSignalHint': 'Advisor, PC, De-AI, PDF Notes, plus Critical & Major findings',
    'issues.ruleGroupsHeader': 'Rule Groups ({groups} groups · {items} Minor/Style)',
    'issues.ruleGroupLabel': 'Rule Group',
    'issues.itemsCount': '{n} items',
    'issues.expandGroup': 'Expand All',
    'issues.collapseGroup': 'Collapse',
    'issues.muteRule': 'Mute Rule',
    'issues.mutingRule': 'Muting...',
    'issues.allSources': 'All Sources',
    'issues.allSeverities': 'All Severities',
    'issues.allStatuses': 'All Statuses',
    'issues.loading': 'Loading issues queue...',
    'issues.emptyTitle': 'No matching issues',
    'issues.emptyDesc': 'Adjust filters, run 0-Token Audit, or click any paragraph on the PDF to annotate.',
    'issues.tableHeader': 'Issue & Location',
    'issues.actions': 'Actions',
    'issues.rationale': 'Rationale',
    'issues.prPrompt': 'PR Prompt',
    'issues.viewPr': 'View PR →',
    'issues.oneClickPr': 'Request PR',
    'issues.draftingPr': 'Drafting…',
    'issues.pendingReply': 'Pending',
    'issues.prPending': 'PR Pending',
    'issues.resolve': 'Resolve',
    'issues.reopen': 'Reopen',
    'issues.dismiss': 'Dismiss',

    // Step A: Threads View
    'threads.searchPlaceholder': 'Search thread title, file, discussion, or snippet...',
    'threads.filterAll': 'All Threads',
    'threads.filterUser': 'My Notes',
    'threads.filterAi': 'AI Deep Review',
    'threads.filterExternal': 'External',
    'threads.aiSubAll': 'All Personas',
    'threads.aiSubAdvisor': 'Advisor',
    'threads.aiSubPc': 'PC Reviewer',
    'threads.aiSubDeAi': 'De-AI',
    'threads.emptyTitle': 'No matching review threads',
    'threads.emptyDesc': 'Summon an AI deep review by Advisor / PC personas, or drag a box on the PDF to leave a note.',
    'threads.ctaSummon': 'Summon AI Review',
    'threads.ctaPdfBox': 'Box Comment on PDF',
    'threads.reviewBannerLive': 'Gemini is deep-reviewing {scope} as "{personas}"...',
    'threads.reviewBannerQueued': 'Review queued for {scope} as "{personas}" (live watch offline)',
    'threads.reviewFullPaper': 'Full Paper',
    'threads.cancelReview': 'Cancel',

    // Step A: Summon AI Review Modal
    'summon.title': 'Summon AI Deep Review',
    'summon.subtitle': 'Wakes your active Gemini session to read-only audit the paper and file 3–6 high-signal review threads',
    'summon.scopeLabel': 'Review Scope',
    'summon.scopeFull': 'Full Paper',
    'summon.loadingFiles': 'Loading repository .tex files...',
    'summon.personasLabel': 'Reviewer Personas (multi-select)',
    'summon.personaAdvisorTitle': 'Advisor',
    'summon.personaAdvisorDesc': 'Challenge strong claims, error bars, and contribution framing',
    'summon.personaPcTitle': 'Strict PC Reviewer',
    'summon.personaPcDesc': 'Probe evaluation gaps, edge cases, and baseline fairness',
    'summon.personaDeAiTitle': 'De-AI Polish',
    'summon.personaDeAiDesc': 'Catch LLM clichés, consecutive transitions, and rigid phrasing',
    'summon.focusLabel': 'Focus Note (optional)',
    'summon.focusPlaceholder': 'e.g. Check evaluation fairness, ablation rigor, or Intro claims...',
    'summon.liveHint': 'Live watch connected: submitting will wake your active Gemini chat right away',
    'summon.offlineHint': 'Live watch offline: submitting will generate a ready-to-copy review prompt',
    'summon.submitLive': 'Start Deep Review',
    'summon.submitOffline': 'Queue Review & Generate Prompt',
    'summon.submitting': 'Dispatching review request...',
    'summon.offlineReadyTitle': 'Review request queued (live watch offline)',
    'summon.offlineReadyDesc': 'Copy the review prompt below to your AI chat, or copy the watch command for automatic live replies:',
    'summon.copyPrompt': 'Copy Review Prompt',
    'summon.copiedPrompt': 'Prompt Copied',
    'summon.copyWatch': 'Copy Watch Command',
    'summon.copiedWatch': 'Watch Command Copied',
    'summon.done': 'Done',

    // Step A: Pre-Submission Checks View
    'checks.title': 'Pre-Submission CI Checks',
    'checks.desc': 'Deterministic 0-token LaTeX/style rules, BibTeX & DBLP formal upgrades, double-blind anonymity checks, and PDF layout status.',
    'checks.runAudit': 'Run 0-Token Checks',
    'checks.runningAudit': 'Scanning...',
    'checks.chipStyle': 'LaTeX & Style',
    'checks.chipBib': 'BibTeX',
    'checks.chipAnon': 'Anonymity',
    'checks.chipPdf': 'PDF Layout',
    'checks.tabStyle': 'LaTeX & Style',
    'checks.tabBib': 'BibTeX',
    'checks.tabAnon': 'Double-Blind',
    'checks.styleEmpty': 'All deterministic LaTeX & style checks passed!',
    'checks.pdfNotCompiled': 'Not compiled',
    'checks.pdfCompileNow': 'Compile',
    'checks.passed': 'Passed',
    'checks.openItems': '{n} open',
    'checks.ignore': 'Ignore',
    'checks.restore': 'Restore',

    // Step B: Write View (CodeMirror 6 LaTeX Editor)
    'write.filesTitle': 'Source Files',
    'write.newFile': 'New File',
    'write.newFilePlaceholder': 'e.g. sections/4-eval.tex',
    'write.createBtn': 'Create',
    'write.groupTex': 'LaTeX (.tex)',
    'write.groupBib': 'Bibliography (.bib)',
    'write.groupOther': 'Config & Styles',
    'write.groupFigures': 'Figures (Read-only)',
    'write.unsaved': 'Unsaved',
    'write.save': 'Save',
    'write.saving': 'Saving...',
    'write.saveCompile': 'Save & Compile (⌘S)',
    'write.compiling': 'Compiling...',
    'write.locatePdf': 'Locate in PDF',
    'write.wrap': 'Wrap',
    'write.loadingFile': 'Loading source file...',
    'write.selectFileHint': 'Select a .tex or .bib file from the left tree to start editing',
    'write.copyInclude': 'Copy \\includegraphics',
    'write.copiedInclude': 'Copied snippet',
    'write.backToSource': 'Back to Source',
    'write.openNewTab': 'Open in New Tab',
    'write.renderingFigure': 'Rendering vector figure...',
    'write.figureLoadError': 'Unable to preview this figure',
    'write.collapseTree': 'Collapse file tree',
    'write.expandTree': 'Expand file tree',
    'write.discardConfirm': 'You have unsaved changes in this file. Switch and discard them?',
    'pdf.editSource': 'Edit Source',

    // Step B: Add Repo / New from Template Modal
    'repoModal.title': 'Add Paper Repository',
    'repoModal.tabImport': 'Import Existing',
    'repoModal.tabTemplate': 'New from Template',
    'repoModal.nameLabel': 'Paper Short Name',
    'repoModal.venueLabel': 'Target Venue',
    'repoModal.pathLabel': 'Local LaTeX Repo Path',
    'repoModal.mainTexLabel': 'Main TeX File',
    'repoModal.bibLabel': 'BibTeX File',
    'repoModal.advisorLabel': 'Protected Authors (git blame)',
    'repoModal.advisorHint': 'Comma-separated; triggers guard lock when touched',
    'repoModal.baseRefLabel': 'Git Base Ref (optional)',
    'repoModal.cancel': 'Cancel',
    'repoModal.importSubmit': 'Add Repo',
    'repoModal.importing': 'Registering...',
    'repoModal.tplChoose': 'Choose Starter Template',
    'repoModal.tplDirLabel': 'Target Directory',
    'repoModal.tplTitleLabel': 'Paper Title (inserted into \\title)',
    'repoModal.tplInitGit': 'Initialize Git repository (git init + initial commit)',
    'repoModal.tplCompile': 'Compile initial PDF automatically',
    'repoModal.tplSubmit': 'Create & Start Writing',
    'repoModal.tplCreating': 'Scaffolding & compiling...',
    'repoModal.tplFilesCount': '{n} files',

    // PR Workbench
    'pr.queueTitle': 'PR Proposals',
    'pr.count': '{n}',
    'pr.all': 'All',
    'pr.loading': 'Loading PR proposals...',
    'pr.empty': 'No PR proposals yet',
    'pr.emptyDesc': 'Select issues or click "Comment & Request PR" inside any discussion thread.',
    'pr.genPrompt': 'Generate PR Prompt',
    'pr.selectPrompt': 'Select a PR on the left to inspect its Diff',
    'pr.selectDesc': 'Compare Plan A/B options, check Advisor git-blame protection, apply safely, or undo anytime.',
    'pr.locatePdfPage': 'Locate PDF (P.{p})',
    'pr.rejectDistill': 'Reject + Distill Rule',
    'pr.approveApply': 'Approve & Apply',
    'pr.undoRevert': 'Undo / Revert File',
    'pr.reverted': 'Safely reverted from snapshot',
    'pr.fullContext': 'Full Context (±10 lines)',
    'pr.protectedBannerTitle': 'Advisor Protected-Lines (git blame) Guard',
    'pr.protectedHit': '{lines} protected lines · {pct}%',
    'pr.protectedForce': 'I have reviewed the diff line-by-line and confirm Force Apply',
    'pr.activePlan': 'Viewing',
    'pr.protectedTag': 'Protected',

    // PDF Split Pane
    'pdf.pageBadge': 'Page {page}',
    'pdf.pageBadgeTotal': 'Page {page} / {total}',
    'pdf.prev': 'Previous Page',
    'pdf.next': 'Next Page',
    'pdf.fitWidth': 'Fit Width',
    'pdf.modePdfjs': 'PDF.js Enhanced',
    'pdf.modeIframe': 'Native iframe',
    'pdf.annotate': 'Box Comment',
    'pdf.annotateHint': 'Drag a box (or click) on any PDF page to map to .tex & comment; Alt+Drag works anytime',
    'pdf.refresh': 'Refresh',
    'pdf.openTab': 'Open Tab',
    'pdf.collapse': 'Hide',
    'pdf.emptyTitle': 'No compiled PDF found',
    'pdf.emptyDesc': 'Run Compile & Check PDF to preview the rendered manuscript alongside your review.',
    'pdf.rendering': 'Rendering crisp PDF pages...',
    'pdf.locating': 'Resolving .tex source via SyncTeX...',
    'pdf.notFound': 'No repository .tex line maps to this region (margin or external package).',
    'pdf.popoverTitle': 'PDF Box Comment',
    'pdf.snippetToggle': 'LaTeX snippet',
    'pdf.boxPlaceholder': 'Add a comment or revision direction… (⌘+Enter to send to @Agent)',
    'pdf.sendToAgent': 'Send to @Agent',
    'pdf.requestPr': 'Request PR',
    'pdf.saveIssueOnly': 'Save Issue',

    // Comment Thread
    'comment.header': 'Discussion (Comments)',
    'comment.pendingBadge': '{n} pending',
    'comment.loading': 'Loading discussion...',
    'comment.empty': 'No comments yet. Follow up, clarify intent, or request a minimal-diff PR below.',
    'comment.authorUser': 'You (Author)',
    'comment.authorAgent': 'PaperOps Agent',
    'comment.authorAdvisor': 'Advisor',
    'comment.kindRequestPr': 'Request PR',
    'comment.kindRequestChanges': 'Request Changes',
    'comment.kindReply': 'Agent Reply',
    'comment.kindDecision': 'Decision',
    'comment.waiting': 'Pending',
    'comment.answered': 'Answered',
    'comment.linkedPr': 'Linked PR #{id}',
    'comment.viewLinkedPr': 'View PR',
    'comment.liveBanner': 'Woke active Gemini conversation — reading context & replying...',
    'comment.livePolling': '(auto-refreshing every 2s)',
    'comment.offlineBanner': 'Comment queued (live watch offline)',
    'comment.offlineHint': 'Paste the watch command once in your active Gemini chat for instant replies',
    'comment.copyWatchCmd': 'Copy Watch Command',
    'comment.copiedWatchCmd': 'Copied',
    'comment.placeholder': 'Follow up or guide the revision like GitHub (e.g. keep "however", tighten paragraph 2)...',
    'comment.footerHint': 'Single warm-context session · zero extra chats',
    'comment.onlyComment': 'Comment',
    'comment.issueReply': 'Comment & @Agent',
    'comment.prReply': 'Ask @Agent',
    'comment.issuePr': 'Comment & Request PR',
    'comment.prChanges': 'Request PR Changes',
    'comment.defaultPrPrompt':
      'Please generate minimal-diff Plan A / Plan B PR proposals based on the context and style rules.',
    'comment.defaultPrChangesPrompt':
      'Please revise and regenerate minimal-diff Plan A / Plan B PR proposals based on the context and style rules.',

    // Bib & Anon
    'bib.title': 'BibTeX & Double-Blind Anonymity Inspector',
    'bib.desc': 'Detect arXiv preprints with formal conference versions, missing fields, duplicates, and anonymity leaks.',
    'bib.showResolved': 'Show Resolved / Dismissed',
    'bib.runDblp': 'Run DBLP Formal Version Check',
    'bib.runningDblp': 'Checking DBLP...',
    'bib.anonRisk': 'Double-Blind Risks (Anon)',
    'bib.anonPass': 'Anonymity check passed',
    'bib.anonWarn': 'Must clear before submission',
    'bib.bibIssues': 'BibTeX Issues',
    'bib.arxivUpgrades': 'arXiv / DBLP Upgrades',

    // Rules Studio
    'rules.title': 'Taste & Rules Studio',
    'rules.addRule': 'Add Custom Rule',
    'rules.searchPlaceholder': 'Search regex, description, or source...',
    'rules.allRules': 'All Rules',
    'rules.allCategories': 'All Categories',

    // Sources
    'source.audit': 'Audit',
    'source.advisor': 'Advisor',
    'source.pc': 'PC Reviewer',
    'source.de_ai': 'De-AI',
    'source.bib': 'BibTeX',
    'source.anon': 'Anon',
    'source.user': 'PDF Note',
    'source.external': 'External',

    // TeX Setup Modal
    'tex.setupBtn': 'TeX Setup',
    'tex.setupTooltip': 'No local LaTeX compiler detected — click for 30 MB install or zero-install PDF options',
    'tex.modalTitle': 'No Local LaTeX Compiler Found — 3 Zero-Friction Options',
    'tex.modalSubtitle': 'No 5 GB TeX Live installation required. Pick any lightweight path below:',
    'tex.optABadge': 'Option A · Fastest (~30 MB)',
    'tex.optATitle': 'Tectonic Single-Binary Engine',
    'tex.optADesc': 'Modern Rust TeX engine that automatically fetches missing .sty packages on demand.',
    'tex.optAAlt': 'Or via Homebrew:',
    'tex.optBBadge': 'Option B · 100% Template Compatible (~150 MB)',
    'tex.optBTitle': 'TinyTeX Minimal Distribution',
    'tex.optBDesc': 'Fully compatible with OSDI / SOSP / ACM / IEEE / NeurIPS .cls templates. PaperOps auto-discovers ~/.tinytex with zero PATH edits.',
    'tex.optCBadge': 'Option C · 0 MB Zero-Install',
    'tex.optCTitle': 'External PDF Mode (Overleaf / Remote Server)',
    'tex.optCDesc': 'Zero local TeX needed: place any externally compiled .pdf (and optional .synctex.gz) in the repo to unlock PDF.js split-pane preview, SyncTeX highlights, Plan A/B PR diffs, and all 0-token audits.',
    'tex.optCDocker': 'If Docker is available, you can also run opt-in container compilation:',
    'tex.recheck': 'Re-check Compilers',
    'tex.checking': 'Checking...',
    'tex.close': 'Close',
    'tex.copy': 'Copy',
    'tex.copied': 'Copied',
    'tex.doctorHint': 'Diagnostics CLI:',

    // Inline Figure Preview & Lightbox
    'img.zoom': 'Zoom',
    'img.openTab': 'Open',
    'img.close': 'Close Preview',
    'img.unavailable': 'Image preview unavailable',

    // v0.2 Unified Thread & Changes
    'changes.tabProposals': 'Proposals',
    'changes.tabHistory': 'Applied History',
    'changes.appliedBadge': 'Applied Change',
    'changes.revertedBadge': 'Reverted',
    'changes.appliedPill': 'Applied ({n})',
    'changes.undoBtn': 'Undo / Revert',
    'changes.before': 'Before',
    'changes.after': 'After',
    'changes.viewDiff': 'View Diff',
    'changes.hideDiff': 'Hide Diff',
    'changes.emptyHistory':
      'No applied changes recorded yet. Applied PRs and approved Agent edits will appear here.',
    'changes.fullReview': 'Full View ↗',
  },
}

interface I18nContextValue {
  lang: UILanguage
  setLang: (next: UILanguage) => void
  t: (key: string, vars?: Record<string, string | number>) => string
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'zh',
  setLang: () => {},
  t: (k) => k,
})

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<UILanguage>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_LANG_KEY)
      if (saved === 'en' || saved === 'zh') return saved
    } catch {
      // ignore
    }
    return 'zh'
  })

  // Sync initial language from backend settings if available
  useEffect(() => {
    let cancelled = false
    api
      .getSettings()
      .then((settings) => {
        if (cancelled) return
        if (settings.ui_language === 'en' || settings.ui_language === 'zh') {
          setLangState(settings.ui_language)
          try {
            localStorage.setItem(STORAGE_LANG_KEY, settings.ui_language)
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {
        // Fallback to localStorage / default zh
      })
    return () => {
      cancelled = true
    }
  }, [])

  const setLang = useCallback((next: UILanguage) => {
    setLangState(next)
    try {
      localStorage.setItem(STORAGE_LANG_KEY, next)
    } catch {
      // ignore
    }
    void api.updateSettings({ ui_language: next, review_language: next }).catch(() => {
      // ignore network error; local preference already applied
    })
  }, [])

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const template = DICT[lang][key] ?? DICT.zh[key] ?? key
      if (!vars) return template
      return template.replace(/\{(\w+)\}/g, (_, k) =>
        vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
      )
    },
    [lang],
  )

  return <I18nContext.Provider value={{ lang, setLang, t }}>{children}</I18nContext.Provider>
}

export function useI18n() {
  return useContext(I18nContext)
}
