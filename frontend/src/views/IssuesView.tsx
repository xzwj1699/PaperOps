import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSearch,
  Filter,
  GitPullRequest,
  Layers,
  List,
  Loader2,
  MessageSquare,
  Package,
  RotateCcw,
  Search,
  Sparkles,
  VolumeX,
  XCircle,
} from 'lucide-react'
import { api } from '../api/client'
import { IssueStatusBadge, SeverityBadge, SourceBadge } from '../components/Badge'
import { ChangeReceiptCard } from '../components/ChangeReceiptCard'
import { CommentThread } from '../components/CommentThread'
import { ContextSnippetBox } from '../components/ContextSnippetBox'
import { InlinePrCard } from '../components/InlinePrCard'
import { MarkdownBody } from '../components/MarkdownBody'
import { useI18n } from '../i18n'
import type {
  AgentStatus,
  ChangeReceipt,
  CommentCountSummary,
  CreateRulePayload,
  FileContextResponse,
  HighlightBox,
  Issue,
  IssueSeverity,
  IssueSource,
  IssueStatus,
  PRProposal,
  StyleRule,
} from '../types'

interface IssuesViewProps {
  repoId: string
  issues: Issue[]
  prs: PRProposal[]
  changes: ChangeReceipt[]
  loading: boolean
  agentStatus: AgentStatus | null
  commentsByTarget: Record<string, CommentCountSummary>
  focusIssueId?: string | null
  onClearFocusIssue?: () => void
  onUpdateStatus: (issueId: string, status: IssueStatus) => Promise<void>
  onMuteRule: (ruleId: string) => Promise<void>
  onGeneratePRPrompt: (issueIds: string[]) => void
  onOpenPR: (prId: string) => void
  onApplyPR: (prId: string, option: string, force: boolean) => Promise<void>
  onRejectPR: (
    prId: string,
    reason: string,
    distillRule: boolean,
  ) => Promise<StyleRule | null | undefined>
  onRevertPR: (prId: string) => Promise<void>
  onRevertChange: (changeId: string) => Promise<void>
  onSaveDistilledRule: (payload: CreateRulePayload) => Promise<void>
  onCommentsMutated: () => void
  onAgentAnswered: (hasLinkedPr: boolean) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
}

const DETERMINISTIC_SOURCES = new Set<IssueSource>(['audit', 'bib', 'anon'])

export function IssuesView({
  repoId,
  issues,
  prs,
  changes,
  loading,
  agentStatus,
  commentsByTarget,
  focusIssueId,
  onClearFocusIssue,
  onUpdateStatus,
  onMuteRule,
  onGeneratePRPrompt,
  onOpenPR,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onRevertChange,
  onSaveDistilledRule,
  onCommentsMutated,
  onAgentAnswered,
  onToast,
  onJumpToPdf,
}: IssuesViewProps) {
  const { lang, t } = useI18n()

  const [viewMode, setViewMode] = useState<'focused' | 'flat'>('focused')
  const [sourceFilter, setSourceFilter] = useState<'all' | IssueSource>('all')
  const [severityFilter, setSeverityFilter] = useState<'all' | IssueSeverity>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | IssueStatus>('open')
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [busyId, setBusyId] = useState<string | null>(null)
  const [mutingRuleId, setMutingRuleId] = useState<string | null>(null)
  const [requestingPrId, setRequestingPrId] = useState<string | null>(null)
  const [commentRefreshKeys, setCommentRefreshKeys] = useState<Record<string, number>>({})

  const prsByIssueId = useMemo(() => {
    const map = new Map<string, PRProposal[]>()
    for (const pr of prs) {
      if (!pr.issue_id) continue
      const arr = map.get(pr.issue_id) ?? []
      arr.push(pr)
      map.set(pr.issue_id, arr)
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => {
        const aOpen = a.status === 'open' ? 0 : 1
        const bOpen = b.status === 'open' ? 0 : 1
        if (aOpen !== bOpen) return aOpen - bOpen
        return b.created_at.localeCompare(a.created_at)
      })
    }
    return map
  }, [prs])

  const changesByIssueId = useMemo(() => {
    const map = new Map<string, ChangeReceipt[]>()
    for (const chg of changes) {
      if (!chg.issue_id) continue
      const arr = map.get(chg.issue_id) ?? []
      arr.push(chg)
      map.set(chg.issue_id, arr)
    }
    return map
  }, [changes])

  const [contextMap, setContextMap] = useState<Record<string, FileContextResponse>>({})
  const [contextLoading, setContextLoading] = useState<Record<string, boolean>>({})
  const [contextError, setContextError] = useState<Record<string, string>>({})

  // Reset cached contexts if repo changes
  useEffect(() => {
    setContextMap({})
    setContextLoading({})
    setContextError({})
    setExpandedIds(new Set())
    setExpandedGroups(new Set())
    setSelectedIds(new Set())
  }, [repoId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return issues.filter((item) => {
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false
      if (severityFilter !== 'all' && item.severity !== severityFilter) return false
      if (statusFilter !== 'all' && item.status !== statusFilter) return false
      if (q) {
        const hay =
          `${item.title} ${item.rationale} ${item.file} ${item.rule_id} ${item.snippet}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [issues, sourceFilter, severityFilter, statusFilter, query])

  const { highSignalIssues, ruleGroups } = useMemo(() => {
    const ruleIdCounts = new Map<string, number>()
    for (const item of filtered) {
      const rid = item.rule_id?.trim()
      if (rid) {
        ruleIdCounts.set(rid, (ruleIdCounts.get(rid) ?? 0) + 1)
      }
    }

    const high: Issue[] = []
    const groupMap = new Map<string, Issue[]>()

    for (const item of filtered) {
      const rid = item.rule_id?.trim() || ''
      const isLowSeverity = item.severity === 'minor' || item.severity === 'style'
      const isRepetitiveRule = Boolean(rid) && (ruleIdCounts.get(rid) ?? 0) >= 2
      const shouldGroup =
        isLowSeverity &&
        item.source !== 'user' &&
        (DETERMINISTIC_SOURCES.has(item.source) || isRepetitiveRule)

      if (!shouldGroup) {
        high.push(item)
      } else {
        const key = rid || `${item.source}_general`
        const arr = groupMap.get(key) ?? []
        arr.push(item)
        groupMap.set(key, arr)
      }
    }

    const groups = Array.from(groupMap.entries())
      .map(([ruleId, items]) => ({
        ruleId,
        items,
        sampleTitle: items[0]?.title ?? ruleId,
        source: items[0]?.source ?? 'audit',
        severity: items[0]?.severity ?? 'minor',
      }))
      .sort((a, b) => b.items.length - a.items.length)

    return { highSignalIssues: high, ruleGroups: groups }
  }, [filtered])

  const loadIssueContext = useCallback(
    async (issue: Issue, openPaneOnJump: boolean) => {
      const label = `${issue.file}:${issue.line_start}`
      const cached = contextMap[issue.id]
      if (cached) {
        const boxes = cached.highlight_boxes ?? []
        const targetPage = boxes[0]?.page ?? cached.estimated_page
        if (targetPage != null) {
          onJumpToPdf(targetPage, {
            openPane: openPaneOnJump,
            label,
            highlightBoxes: boxes,
          })
        } else if (openPaneOnJump) {
          onJumpToPdf(null, { openPane: true, label, highlightBoxes: boxes })
        }
        return
      }

      setContextLoading((prev) => ({ ...prev, [issue.id]: true }))
      setContextError((prev) => {
        const copy = { ...prev }
        delete copy[issue.id]
        return copy
      })

      try {
        const ctx = await api.getFileContext(
          repoId,
          issue.file,
          issue.line_start,
          issue.line_end,
          10,
        )
        setContextMap((prev) => ({ ...prev, [issue.id]: ctx }))
        const boxes = ctx.highlight_boxes ?? []
        const targetPage = boxes[0]?.page ?? ctx.estimated_page
        if (targetPage != null) {
          onJumpToPdf(targetPage, {
            openPane: openPaneOnJump,
            label,
            highlightBoxes: boxes,
          })
        } else if (openPaneOnJump) {
          onJumpToPdf(null, { openPane: true, label, highlightBoxes: boxes })
        }
      } catch (err) {
        setContextError((prev) => ({
          ...prev,
          [issue.id]: err instanceof Error ? err.message : 'Failed to load context',
        }))
        if (openPaneOnJump) {
          onJumpToPdf(null, { openPane: true, label })
        }
      } finally {
        setContextLoading((prev) => ({ ...prev, [issue.id]: false }))
      }
    },
    [contextMap, onJumpToPdf, repoId],
  )

  // Auto-expand newly created issue from PDF Click-to-Annotate
  useEffect(() => {
    if (!focusIssueId) return
    const target = issues.find((i) => i.id === focusIssueId)
    if (!target) return
    setStatusFilter('open')
    setSourceFilter('all')
    setSeverityFilter('all')
    setExpandedIds((prev) => {
      const next = new Set(prev)
      next.add(target.id)
      return next
    })
    void loadIssueContext(target, true)
    onClearFocusIssue?.()
  }, [focusIssueId, issues, loadIssueContext, onClearFocusIssue])

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((item) => selectedIds.has(item.id))

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(filtered.map((item) => item.id)))
    }
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleExpand = (issue: Issue) => {
    const willExpand = !expandedIds.has(issue.id)
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (willExpand) next.add(issue.id)
      else next.delete(issue.id)
      return next
    })
    if (willExpand) {
      void loadIssueContext(issue, false)
    }
  }

  const toggleGroup = (ruleId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(ruleId)) next.delete(ruleId)
      else next.add(ruleId)
      return next
    })
  }

  const handleLocatePdf = (issue: Issue) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      next.add(issue.id)
      return next
    })
    void loadIssueContext(issue, true)
  }

  const handleStatus = async (id: string, status: IssueStatus) => {
    setBusyId(id)
    try {
      await onUpdateStatus(id, status)
    } finally {
      setBusyId(null)
    }
  }

  const handleMuteRuleClick = async (ruleId: string) => {
    setMutingRuleId(ruleId)
    try {
      await onMuteRule(ruleId)
    } finally {
      setMutingRuleId(null)
    }
  }

  const handleOneClickRequestPr = async (issue: Issue) => {
    setRequestingPrId(issue.id)
    try {
      await api.createComment(repoId, {
        target_type: 'issue',
        target_id: issue.id,
        kind: 'request_pr',
        author: 'user',
        trigger_agent: true,
        body:
          lang === 'en'
            ? 'Please draft minimal-diff Plan A / Plan B PR proposals for this issue following my style rules.'
            : '请结合上下文与我的风格规则，为这条 Issue 生成 Plan A / Plan B 最小改动 PR 提案。',
      })
      setExpandedIds((prev) => {
        const next = new Set(prev)
        next.add(issue.id)
        return next
      })
      setCommentRefreshKeys((prev) => ({
        ...prev,
        [issue.id]: (prev[issue.id] ?? 0) + 1,
      }))
      void loadIssueContext(issue, false)
      onCommentsMutated()
      onToast(
        'success',
        lang === 'en' ? 'Requested PR from live Gemini session' : '已实时唤醒当前 Gemini 对话提 PR',
        lang === 'en'
          ? 'Drafting Plan A / Plan B minimal-diff proposals…'
          : '正在阅读上下文并生成 Plan A / Plan B 最小改动 PR…',
      )
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Failed to request PR' : '一键提 PR 失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setRequestingPrId(null)
    }
  }

  const SOURCES: Array<{ id: 'all' | IssueSource; label: string }> = [
    { id: 'all', label: t('issues.allSources') },
    { id: 'advisor', label: t('source.advisor') },
    { id: 'pc', label: t('source.pc') },
    { id: 'de_ai', label: t('source.de_ai') },
    { id: 'user', label: t('source.user') },
    { id: 'audit', label: t('source.audit') },
    { id: 'bib', label: t('source.bib') },
    { id: 'anon', label: t('source.anon') },
  ]

  const SEVERITIES: Array<{ id: 'all' | IssueSeverity; label: string }> = [
    { id: 'all', label: t('issues.allSeverities') },
    { id: 'critical', label: 'Critical' },
    { id: 'major', label: 'Major' },
    { id: 'minor', label: 'Minor' },
    { id: 'style', label: 'Style' },
  ]

  const STATUSES: Array<{ id: 'all' | IssueStatus; label: string }> = [
    { id: 'open', label: 'Open' },
    { id: 'pr_ready', label: 'PR Ready' },
    { id: 'resolved', label: 'Resolved' },
    { id: 'dismissed', label: 'Dismissed' },
    { id: 'all', label: t('issues.allStatuses') },
  ]

  const renderIssueRow = (issue: Issue) => {
    const expanded = expandedIds.has(issue.id)
    const selected = selectedIds.has(issue.id)
    const isBusy = busyId === issue.id
    const ctx = contextMap[issue.id]
    const commentMeta = commentsByTarget[issue.id]
    const linkedPrs = prsByIssueId.get(issue.id) ?? []
    const primaryPr = linkedPrs[0] ?? null
    const linkedChanges = changesByIssueId.get(issue.id) ?? []
    const appliedChangeCount = linkedChanges.filter((c) => c.status === 'applied').length
    const isActionableStatus = issue.status === 'open' || issue.status === 'pr_ready'
    const watcherLive = Boolean(agentStatus?.watcher_connected)
    const isDraftingPr = requestingPrId === issue.id || (commentMeta?.pending ?? 0) > 0

    return (
      <div
        key={issue.id}
        data-issue-id={issue.id}
        className={`transition ${selected ? 'bg-sky-500/[0.06]' : 'hover:bg-[#1c222d]/50'}`}
      >
        <div className="flex items-start gap-3 px-4 py-3">
          <input
            type="checkbox"
            checked={selected}
            onChange={() => toggleSelect(issue.id)}
            className="mt-1 h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
          />

          <button
            type="button"
            onClick={() => toggleExpand(issue)}
            className="mt-0.5 rounded p-0.5 text-[#8b949e] hover:bg-[#262c36] hover:text-[#e6edf3]"
            aria-label="Expand issue context and comments"
          >
            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>

          <div className="min-w-0 flex-1 cursor-pointer" onClick={() => toggleExpand(issue)}>
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge severity={issue.severity} />
              <SourceBadge source={issue.source} />
              <span className="text-xs font-semibold text-[#e6edf3]">{issue.title}</span>
              <IssueStatusBadge status={issue.status} />
              {appliedChangeCount > 0 && (
                <span
                  data-issue-applied-badge="true"
                  className="inline-flex items-center gap-1 rounded-full border border-teal-500/40 bg-teal-500/15 px-2 py-0.5 text-[10px] font-semibold text-teal-200"
                >
                  <CheckCircle2 className="h-2.5 w-2.5 text-teal-300" />
                  {t('changes.appliedPill', { n: appliedChangeCount })}
                </span>
              )}
              {commentMeta && commentMeta.total > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
                  <MessageSquare className="h-2.5 w-2.5 text-sky-400" />
                  {commentMeta.total}
                </span>
              )}
              {commentMeta && commentMeta.pending > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                  <Clock className="h-2.5 w-2.5 animate-pulse" />
                  {t('issues.pendingReply')}
                </span>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[11px] text-[#8b949e]">
              <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[#c9d1d9]">
                {issue.file}:{issue.line_start}
                {issue.line_end > issue.line_start ? `-${issue.line_end}` : ''}
              </span>
              {ctx?.estimated_page != null && (
                <span className="rounded bg-purple-500/15 px-1.5 py-0.5 font-mono text-[10px] text-purple-300">
                  P.{ctx.estimated_page}
                </span>
              )}
              {issue.rule_id && (
                <span className="font-mono text-[10px] text-[#6e7681]">#{issue.rule_id}</span>
              )}
              <span className="line-clamp-1">{issue.rationale}</span>
            </div>
          </div>

          {/* Row Actions */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleLocatePdf(issue)}
              title={t('overview.locatePdf')}
              className="inline-flex items-center gap-1 rounded border border-purple-500/35 bg-purple-500/10 px-2 py-1 text-[11px] font-medium text-purple-200 hover:bg-purple-500/20"
            >
              <FileSearch className="h-3 w-3 text-purple-300" />
              {t('overview.locatePdf')}
            </button>

            {/* Smart PR Action Button: NEVER show Request PR / PR Prompt on resolved or dismissed issues! */}
            {primaryPr && (primaryPr.status === 'open' || isActionableStatus) ? (
              <button
                type="button"
                onClick={() => onOpenPR(primaryPr.id)}
                title={
                  lang === 'en'
                    ? `Jump to PR #${primaryPr.id} in Changes`
                    : `跳转到改动总览查看 PR #${primaryPr.id}`
                }
                className="inline-flex items-center gap-1 rounded border border-indigo-500/45 bg-indigo-500/15 px-2 py-1 text-[11px] font-semibold text-indigo-200 hover:bg-indigo-500/25"
              >
                <GitPullRequest className="h-3 w-3 text-indigo-300" />
                {t('issues.viewPr')}
              </button>
            ) : isActionableStatus ? (
              watcherLive ? (
                isDraftingPr ? (
                  <button
                    type="button"
                    disabled
                    title={
                      lang === 'en'
                        ? 'Active Gemini session is drafting a response / PR'
                        : '当前 Gemini 对话正在生成回复或 PR 提案'
                    }
                    className="inline-flex cursor-wait items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 text-[11px] font-medium text-cyan-200"
                  >
                    <Loader2 className="h-3 w-3 animate-spin text-cyan-300" />
                    {t('issues.draftingPr')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleOneClickRequestPr(issue)}
                    title={
                      lang === 'en'
                        ? 'Instantly wake active Gemini session to draft Plan A / Plan B PR proposals'
                        : '立即唤醒当前实时监听的 Gemini 对话，为这条 Issue 生成 Plan A / Plan B 最小改动 PR'
                    }
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                  >
                    <Sparkles className="h-3 w-3 text-emerald-300" />
                    {t('issues.oneClickPr')}
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => onGeneratePRPrompt([issue.id])}
                  title={
                    lang === 'en'
                      ? 'Copy a minimal-diff PR prompt for your AI Agent'
                      : '复制最小改动 PR 指令到 AI Agent 会话'
                  }
                  className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] font-medium text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-300"
                >
                  <Sparkles className="h-3 w-3 text-sky-400" />
                  {t('issues.prPrompt')}
                </button>
              )
            ) : null}

            {issue.status !== 'resolved' ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'resolved')}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3 w-3" />
                Resolve
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'open')}
                className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#8b949e] hover:text-[#e6edf3]"
              >
                <RotateCcw className="h-3 w-3" />
                Reopen
              </button>
            )}

            {issue.status !== 'dismissed' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'dismissed')}
                className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#8b949e] hover:border-red-500/40 hover:text-red-300 disabled:opacity-50"
              >
                <XCircle className="h-3 w-3" />
                Dismiss
              </button>
            )}
          </div>
        </div>

        {/* Expanded Full ±10-Line Context, Rationale & GitHub Comment Thread */}
        {expanded && (
          <div className="space-y-3 border-t border-[#21262d] bg-[#0d1117]/70 px-10 py-3.5">
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-[#8b949e]">
                {t('issues.rationale')}
              </div>
              <MarkdownBody
                content={issue.rationale}
                repoId={repoId}
                compact
                className="text-[#c9d1d9]"
              />
            </div>

            <ContextSnippetBox
              context={ctx}
              loading={Boolean(contextLoading[issue.id])}
              error={contextError[issue.id] ?? null}
              fallbackFile={issue.file}
              fallbackLineStart={issue.line_start}
              fallbackSnippet={issue.snippet}
              metaRight={`ID: ${issue.id}`}
              onJumpToPdf={(page) =>
                onJumpToPdf(page, {
                  openPane: true,
                  label: `${issue.file}:${issue.line_start}`,
                  highlightBoxes: ctx?.highlight_boxes ?? [],
                })
              }
            />

            {/* Embedded Inline PR Proposal Card(s) — Review & Apply right inside the Thread! */}
            {linkedPrs.map((pr) => (
              <InlinePrCard
                key={pr.id}
                pr={pr}
                repoId={repoId}
                onApplyPR={onApplyPR}
                onRejectPR={onRejectPR}
                onRevertPR={onRevertPR}
                onSaveDistilledRule={onSaveDistilledRule}
                onOpenFullView={onOpenPR}
              />
            ))}

            {/* Embedded Change Receipt Card(s) — Verifiable Applied Edits + Before/After + Undo */}
            {linkedChanges.map((chg) => (
              <ChangeReceiptCard
                key={chg.id}
                change={chg}
                repoId={repoId}
                onRevert={onRevertChange}
                onOpenPR={onOpenPR}
              />
            ))}

            <CommentThread
              key={`${issue.id}-${commentRefreshKeys[issue.id] ?? 0}`}
              repoId={repoId}
              targetType="issue"
              targetId={issue.id}
              agentStatus={agentStatus}
              onOpenPR={onOpenPR}
              onCommentsMutated={onCommentsMutated}
              onAgentAnswered={onAgentAnswered}
              onToast={onToast}
            />
          </div>
        )}
      </div>
    )
  }

  const selectedArray = Array.from(selectedIds)
  const groupedTotalItems = ruleGroups.reduce((acc, g) => acc + g.items.length, 0)

  return (
    <div className="flex h-full flex-col">
      {/* Filter & View Mode Header */}
      <div className="space-y-3 border-b border-[#262c36] bg-[#161b22]/80 px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[200px] max-w-md flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#8b949e]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('issues.searchPlaceholder')}
              className="w-full rounded-md border border-[#30363d] bg-[#0d1117] py-1.5 pr-3 pl-8 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Segmented View Mode Toggle: Focused (Grouped) vs Flat List */}
            <div className="flex items-center rounded-lg border border-[#30363d] bg-[#0d1117] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setViewMode('focused')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                  viewMode === 'focused'
                    ? 'bg-sky-600/25 text-sky-200 ring-1 ring-sky-500/45'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                <Layers className="h-3 w-3" />
                {t('issues.viewFocused')}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('flat')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                  viewMode === 'flat'
                    ? 'bg-[#21262d] text-[#e6edf3]'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                <List className="h-3 w-3" />
                {t('issues.viewFlat')}
              </button>
            </div>

            {selectedArray.length > 0 && (
              <button
                type="button"
                onClick={() => onGeneratePRPrompt(selectedArray)}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t('issues.bulkPrBtn', { n: selectedArray.length })}
              </button>
            )}
            <span className="rounded-md border border-[#262c36] bg-[#0d1117] px-2.5 py-1.5 text-[11px] text-[#8b949e]">
              {t('issues.showingCount', { shown: filtered.length, total: issues.length })}
            </span>
          </div>
        </div>

        {/* Filter Pills */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            <Filter className="mr-1 h-3.5 w-3.5 text-[#8b949e]" />
            {SOURCES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSourceFilter(s.id)}
                className={`rounded-md px-2 py-1 font-medium transition ${
                  sourceFilter === s.id
                    ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40'
                    : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 border-l border-[#262c36] pl-3">
            {SEVERITIES.map((sev) => (
              <button
                key={sev.id}
                type="button"
                onClick={() => setSeverityFilter(sev.id)}
                className={`rounded-md px-2 py-1 font-medium transition ${
                  severityFilter === sev.id
                    ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                    : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
                }`}
              >
                {sev.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 border-l border-[#262c36] pl-3">
            {STATUSES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStatusFilter(st.id)}
                className={`rounded-md px-2 py-1 font-medium transition ${
                  statusFilter === st.id
                    ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
                    : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Issues Content */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {loading && issues.length === 0 ? (
          <div className="py-16 text-center text-xs text-[#8b949e]">{t('issues.loading')}</div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 py-14 text-center">
            <p className="text-xs font-medium text-[#c9d1d9]">{t('issues.emptyTitle')}</p>
            <p className="mt-1 text-[11px] text-[#8b949e]">{t('issues.emptyDesc')}</p>
          </div>
        ) : viewMode === 'flat' ? (
          <div className="overflow-hidden rounded-xl border border-[#262c36] bg-[#161b22]">
            <div className="flex items-center gap-3 border-b border-[#262c36] bg-[#1c222d]/60 px-4 py-2 text-[11px] font-medium text-[#8b949e]">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectAll}
                className="h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
                aria-label="Select all visible issues"
              />
              <span className="flex-1">{t('issues.tableHeader')}</span>
              <span>{t('issues.actions')}</span>
            </div>
            <div className="divide-y divide-[#21262d]">{filtered.map(renderIssueRow)}</div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Tier 1: High-Signal Review Items */}
            {highSignalIssues.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[#e6edf3]">
                    {t('issues.highSignalHeader', { n: highSignalIssues.length })}
                  </h3>
                </div>
                <div className="overflow-hidden rounded-xl border border-[#2b323d] bg-[#161b22] shadow-sm">
                  <div className="flex items-center gap-3 border-b border-[#262c36] bg-[#1c222d]/60 px-4 py-2 text-[11px] font-medium text-[#8b949e]">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                      className="h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
                      aria-label="Select all visible issues"
                    />
                    <span className="flex-1">{t('issues.tableHeader')}</span>
                    <span>{t('issues.actions')}</span>
                  </div>
                  <div className="divide-y divide-[#21262d]">
                    {highSignalIssues.map(renderIssueRow)}
                  </div>
                </div>
              </div>
            )}

            {/* Tier 2: Collapsed Repetitive Rule Groups */}
            {ruleGroups.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#8b949e]">
                    <Package className="h-3.5 w-3.5 text-slate-400" />
                    {t('issues.ruleGroupsHeader', {
                      groups: ruleGroups.length,
                      items: groupedTotalItems,
                    })}
                  </h3>
                </div>

                <div className="space-y-2">
                  {ruleGroups.map((group) => {
                    const isGroupOpen = expandedGroups.has(group.ruleId)
                    const isMuting = mutingRuleId === group.ruleId
                    return (
                      <div
                        key={group.ruleId}
                        data-rule-group={group.ruleId}
                        className="overflow-hidden rounded-xl border border-[#262c36] bg-[#131820]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 hover:bg-[#1a202c]/70">
                          <button
                            type="button"
                            onClick={() => toggleGroup(group.ruleId)}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            {isGroupOpen ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-sky-400" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-[#8b949e]" />
                            )}
                            <Package className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <span className="text-xs font-semibold text-[#c9d1d9]">
                              {t('issues.ruleGroupLabel')} ·{' '}
                              <code className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[11px] text-amber-200/90">
                                {group.ruleId}
                              </code>
                            </span>
                            <span className="rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#e6edf3]">
                              {t('issues.itemsCount', { n: group.items.length })}
                            </span>
                            <SourceBadge source={group.source} />
                            <SeverityBadge severity={group.severity} />
                            <span className="hidden truncate text-[11px] text-[#8b949e] lg:inline">
                              {group.sampleTitle}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => toggleGroup(group.ruleId)}
                              className="rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
                            >
                              {isGroupOpen ? t('issues.collapseGroup') : t('issues.expandGroup')}
                            </button>
                            <button
                              type="button"
                              disabled={isMuting}
                              onClick={() => void handleMuteRuleClick(group.ruleId)}
                              className="inline-flex items-center gap-1 rounded-md border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                            >
                              {isMuting ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <VolumeX className="h-3 w-3" />
                              )}
                              {isMuting ? t('issues.mutingRule') : t('issues.muteRule')}
                            </button>
                          </div>
                        </div>

                        {isGroupOpen && (
                          <div className="divide-y divide-[#21262d] border-t border-[#262c36] bg-[#161b22]">
                            {group.items.map(renderIssueRow)}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
