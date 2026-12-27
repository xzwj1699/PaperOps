import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock,
  FileSearch,
  Filter,
  GitPullRequest,
  Loader2,
  MessageSquare,
  RotateCcw,
  Search,
  Sparkles,
  SquareDashedMousePointer,
  X,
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
  IssueStatus,
  PRProposal,
  ReviewerPersona,
  ReviewRequest,
  StyleRule,
} from '../types'
import { getIssueKind } from '../utils/issueKind'

type ThreadSourceFilter = 'all' | 'user' | 'ai' | 'external'
type AiPersonaSubFilter = 'all' | 'advisor' | 'pc' | 'de_ai'
type ThreadStatusFilter = 'active' | 'pr_ready' | 'resolved' | 'dismissed' | 'all'

interface IssuesViewProps {
  repoId: string
  issues: Issue[]
  prs: PRProposal[]
  changes: ChangeReceipt[]
  reviewRequests: ReviewRequest[]
  personas?: ReviewerPersona[]
  loading: boolean
  pdfPaneOpen?: boolean
  agentStatus: AgentStatus | null
  commentsByTarget: Record<string, CommentCountSummary>
  focusIssueId?: string | null
  onClearFocusIssue?: () => void
  onUpdateStatus: (issueId: string, status: IssueStatus) => Promise<void>
  onCancelReviewRequest: (reqId: string) => Promise<void>
  onOpenSummonReview: () => void
  onOpenPdfAnnotate: () => void
  onGeneratePRPrompt: (issueIds: string[]) => void
  onOpenPR: (prId: string) => void
  onApplyPR: (
    prId: string,
    option: string,
    force: boolean,
    overrideText?: string,
  ) => Promise<void>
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
  onLinkedPrSeen?: (linkedPrIds: string[]) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
}

const AI_SOURCES = new Set(['advisor', 'pc', 'de_ai'])

function ThreadStatusIcon({ status }: { status: IssueStatus }) {
  if (status === 'pr_ready') {
    return <GitPullRequest className="h-4 w-4 shrink-0 text-indigo-400" />
  }
  if (status === 'resolved') {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
  }
  if (status === 'dismissed') {
    return <XCircle className="h-4 w-4 shrink-0 text-[#6e7681]" />
  }
  return <CircleDot className="h-4 w-4 shrink-0 text-emerald-400" />
}

export function IssuesView({
  repoId,
  issues,
  prs,
  changes,
  reviewRequests,
  personas = [],
  loading,
  pdfPaneOpen = false,
  agentStatus,
  commentsByTarget,
  focusIssueId,
  onClearFocusIssue,
  onUpdateStatus,
  onCancelReviewRequest,
  onOpenSummonReview,
  onOpenPdfAnnotate,
  onGeneratePRPrompt,
  onOpenPR,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onRevertChange,
  onSaveDistilledRule,
  onCommentsMutated,
  onAgentAnswered,
  onLinkedPrSeen,
  onToast,
  onJumpToPdf,
}: IssuesViewProps) {
  const { lang, t } = useI18n()

  const [sourceFilter, setSourceFilter] = useState<ThreadSourceFilter>('all')
  const [aiSubFilter, setAiSubFilter] = useState<AiPersonaSubFilter>('all')
  const [severityFilter, setSeverityFilter] = useState<'all' | IssueSeverity>('all')
  const [statusFilter, setStatusFilter] = useState<ThreadStatusFilter>('active')
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null)
  const [viewedPrIdByIssue, setViewedPrIdByIssue] = useState<Record<string, string>>({})
  const [expandedPastPrsByIssue, setExpandedPastPrsByIssue] = useState<Record<string, boolean>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [cancellingReqId, setCancellingReqId] = useState<string | null>(null)

  const detailScrollRef = useRef<HTMLDivElement | null>(null)
  const pdfPaneOpenRef = useRef(pdfPaneOpen)
  pdfPaneOpenRef.current = pdfPaneOpen

  const threadIssues = useMemo(
    () => issues.filter((item) => getIssueKind(item) === 'thread'),
    [issues],
  )

  const pendingReviewRequests = useMemo(
    () => reviewRequests.filter((r) => r.status === 'pending'),
    [reviewRequests],
  )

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
  const contextMapRef = useRef(contextMap)
  contextMapRef.current = contextMap

  // Reset cached contexts and active detail view if repo changes
  useEffect(() => {
    setContextMap({})
    setContextLoading({})
    setContextError({})
    setActiveIssueId(null)
    setSelectedIds(new Set())
  }, [repoId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return threadIssues.filter((item) => {
      if (sourceFilter === 'user' && item.source !== 'user') return false
      if (sourceFilter === 'external' && item.source !== 'external') return false
      if (sourceFilter === 'ai') {
        if (!AI_SOURCES.has(item.source)) return false
        if (aiSubFilter !== 'all' && item.source !== aiSubFilter) return false
      }
      if (severityFilter !== 'all' && item.severity !== severityFilter) return false
      if (statusFilter === 'active') {
        if (item.status !== 'open' && item.status !== 'pr_ready') return false
      } else if (statusFilter !== 'all' && item.status !== statusFilter) {
        return false
      }
      if (q) {
        const hay =
          `${item.title} ${item.rationale} ${item.file} ${item.rule_id} ${item.snippet}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [threadIssues, sourceFilter, aiSubFilter, severityFilter, statusFilter, query])

  const activeIssue = useMemo(() => {
    if (!activeIssueId) return null
    return (
      threadIssues.find((i) => i.id === activeIssueId) ??
      issues.find((i) => i.id === activeIssueId) ??
      null
    )
  }, [activeIssueId, threadIssues, issues])

  const loadIssueContext = useCallback(
    async (issue: Issue, openPaneOnJump: boolean, syncPdfIfOpen: boolean) => {
      const label = `${issue.file}:${issue.line_start}`
      const shouldJump = openPaneOnJump || syncPdfIfOpen
      const cached = contextMapRef.current[issue.id]
      if (cached) {
        if (shouldJump) {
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
          4,
        )
        setContextMap((prev) => ({ ...prev, [issue.id]: ctx }))
        if (shouldJump) {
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
    [onJumpToPdf, repoId],
  )

  // Open Detail View directly when focusIssueId arrives (e.g. PDF box comment or cross-tab jump)
  useEffect(() => {
    if (!focusIssueId) return
    const target =
      threadIssues.find((i) => i.id === focusIssueId) ??
      issues.find((i) => i.id === focusIssueId)
    if (!target) return
    setActiveIssueId(target.id)
    onClearFocusIssue?.()
  }, [focusIssueId, threadIssues, issues, onClearFocusIssue])

  // Fetch context & non-intrusively sync Split PDF whenever active detail issue changes
  useEffect(() => {
    if (!activeIssue) return
    detailScrollRef.current?.scrollTo({ top: 0 })
    void loadIssueContext(activeIssue, false, pdfPaneOpenRef.current)
  }, [activeIssue?.id, loadIssueContext])

  // Escape key returns to List View when not editing text and no overlay/modal is open
  useEffect(() => {
    if (!activeIssueId) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return
        }
      }
      if (
        document.querySelector(
          '[role="listbox"], [role="dialog"], [data-summon-review-modal], [data-rules-import-modal], [data-appearance-popover], [data-history-modal], [data-export-modal]',
        )
      ) {
        return
      }
      e.preventDefault()
      setActiveIssueId(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeIssueId])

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

  const openIssueDetail = (issue: Issue) => {
    setActiveIssueId(issue.id)
  }

  const handleStatus = async (id: string, status: IssueStatus) => {
    setBusyId(id)
    try {
      await onUpdateStatus(id, status)
    } finally {
      setBusyId(null)
    }
  }

  const handleCancelReq = async (reqId: string) => {
    setCancellingReqId(reqId)
    try {
      await onCancelReviewRequest(reqId)
    } finally {
      setCancellingReqId(null)
    }
  }

  const formatPersonaList = (ids: string[]) => {
    if (!ids || ids.length === 0) {
      return lang === 'en' ? 'Ad-hoc Focus' : '自由审稿'
    }
    return ids
      .map((p) => {
        const match = personas.find((item) => item.id === p)
        if (match) return lang === 'en' ? match.name : match.name_zh || match.name
        if (p === 'advisor') return t('threads.aiSubAdvisor')
        if (p === 'pc') return t('threads.aiSubPc')
        if (p === 'de_ai') return t('threads.aiSubDeAi')
        return p
      })
      .join(' · ')
  }

  const SOURCE_PILLS: Array<{ id: ThreadSourceFilter; label: string }> = [
    { id: 'all', label: t('threads.filterAll') },
    { id: 'user', label: t('threads.filterUser') },
    { id: 'ai', label: t('threads.filterAi') },
    { id: 'external', label: t('threads.filterExternal') },
  ]

  const AI_SUB_PILLS: Array<{ id: AiPersonaSubFilter; label: string }> = [
    { id: 'all', label: t('threads.aiSubAll') },
    { id: 'advisor', label: t('threads.aiSubAdvisor') },
    { id: 'pc', label: t('threads.aiSubPc') },
    { id: 'de_ai', label: t('threads.aiSubDeAi') },
  ]

  const SEVERITIES: Array<{ id: 'all' | IssueSeverity; label: string }> = [
    { id: 'all', label: t('issues.allSeverities') },
    { id: 'critical', label: 'Critical' },
    { id: 'major', label: 'Major' },
    { id: 'minor', label: 'Minor' },
  ]

  const STATUSES: Array<{ id: ThreadStatusFilter; label: string }> = [
    { id: 'active', label: t('threads.statusActive') },
    { id: 'pr_ready', label: t('threads.statusPrReady') },
    { id: 'resolved', label: t('threads.statusResolved') },
    { id: 'dismissed', label: t('threads.statusDismissed') },
    { id: 'all', label: t('threads.statusAll') },
  ]

  // =========================================================================
  // View B: Dedicated Thread Detail Page (activeIssue !== null)
  // =========================================================================
  if (activeIssue) {
    const ctx = contextMap[activeIssue.id]
    const statusOrder: Record<PRProposal['status'], number> = {
      rejected: 0,
      reverted: 1,
      applied: 2,
      open: 3,
    }
    // Reverse raw newest-first `prs` so equal-second creations preserve oldest -> newest order,
    // and tie-break equal timestamps by lifecycle status (rejected/superseded < reverted < applied < open).
    const chronologicalPrs = prs
      .filter((p) => p.issue_id === activeIssue.id)
      .reverse()
      .sort((a, b) => {
        const cmp = a.created_at.localeCompare(b.created_at)
        if (cmp !== 0) return cmp
        return (statusOrder[a.status] ?? 0) - (statusOrder[b.status] ?? 0)
      })
    const latestOpenPr = [...chronologicalPrs].reverse().find((p) => p.status === 'open') ?? null
    const latestAppliedPr =
      [...chronologicalPrs].reverse().find((p) => p.status === 'applied') ?? null
    const defaultActivePr = latestOpenPr ?? latestAppliedPr
    const manualPrId = viewedPrIdByIssue[activeIssue.id]
    const manualPr = manualPrId
      ? chronologicalPrs.find((p) => p.id === manualPrId) ?? null
      : null
    const displayedPr =
      manualPr ??
      defaultActivePr ??
      (chronologicalPrs.length > 0 ? chronologicalPrs[chronologicalPrs.length - 1] : null)
    const hasOnlyPastPrs = chronologicalPrs.length > 0 && !defaultActivePr
    const showPastPrs = Boolean(expandedPastPrsByIssue[activeIssue.id])
    const linkedChanges = changesByIssueId.get(activeIssue.id) ?? []
    const isBusy = busyId === activeIssue.id
    const currentIdx = filtered.findIndex((i) => i.id === activeIssue.id)
    const hasPrev = filtered.length > 0 && (currentIdx > 0 || (currentIdx === -1 && filtered.length > 0))
    const hasNext =
      filtered.length > 0 &&
      ((currentIdx >= 0 && currentIdx < filtered.length - 1) ||
        (currentIdx === -1 && filtered.length > 0))

    const stepPrev = () => {
      if (filtered.length === 0) return
      if (currentIdx > 0) setActiveIssueId(filtered[currentIdx - 1].id)
      else if (currentIdx === -1) setActiveIssueId(filtered[0].id)
    }

    const stepNext = () => {
      if (filtered.length === 0) return
      if (currentIdx >= 0 && currentIdx < filtered.length - 1) {
        setActiveIssueId(filtered[currentIdx + 1].id)
      } else if (currentIdx === -1) {
        setActiveIssueId(filtered[0].id)
      }
    }

    const trimmedRationale = (activeIssue.rationale ?? '').trim()
    const trimmedTitle = (activeIssue.title ?? '').trim()
    const showDescription = Boolean(trimmedRationale && trimmedRationale !== trimmedTitle)

    return (
      <div
        data-threads-view="true"
        data-issue-detail={activeIssue.id}
        className="flex h-full flex-col"
      >
        {/* Top Detail Action & Navigation Bar */}
        <div
          data-issue-detail-header="true"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--po-border)] bg-[var(--po-bg-surface)] px-6 py-2.5"
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-issue-back-btn="true"
              onClick={() => setActiveIssueId(null)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-[var(--po-text-muted)]" />
              {t('threads.backToList')}
            </button>

            {filtered.length > 0 && (
              <div className="flex items-center gap-1 border-l border-[var(--po-border)] pl-2">
                <button
                  type="button"
                  data-issue-prev-btn="true"
                  disabled={!hasPrev}
                  onClick={stepPrev}
                  title={t('threads.prev')}
                  className="inline-flex items-center gap-0.5 rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] transition enabled:hover:bg-[var(--po-bg-hover)] enabled:hover:text-[var(--po-text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t('threads.prev')}</span>
                </button>

                <span
                  data-issue-position="true"
                  className="px-1.5 font-mono text-[11px] text-[var(--po-text-muted)]"
                >
                  {currentIdx >= 0 ? `${currentIdx + 1} / ${filtered.length}` : `— / ${filtered.length}`}
                </span>

                <button
                  type="button"
                  data-issue-next-btn="true"
                  disabled={!hasNext}
                  onClick={stepNext}
                  title={t('threads.next')}
                  className="inline-flex items-center gap-0.5 rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] transition enabled:hover:bg-[var(--po-bg-hover)] enabled:hover:text-[var(--po-text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <span className="hidden sm:inline">{t('threads.next')}</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-issue-detail-locate-pdf="true"
              onClick={() => void loadIssueContext(activeIssue, true, true)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-purple-500/35 bg-purple-500/12 px-2.5 py-1 text-[11px] font-medium text-purple-200 transition hover:bg-purple-500/22"
            >
              <FileSearch className="h-3 w-3 text-purple-300" />
              {t('overview.locatePdf')}
            </button>

            {activeIssue.status !== 'resolved' ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(activeIssue.id, 'resolved')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/22 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3 w-3" />
                {t('issues.resolve')}
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(activeIssue.id, 'open')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] transition hover:bg-[var(--po-bg-hover)] disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" />
                {t('issues.reopen')}
              </button>
            )}

            {activeIssue.status !== 'dismissed' ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(activeIssue.id, 'dismissed')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-muted)] transition hover:border-red-500/40 hover:text-red-300 disabled:opacity-50"
              >
                <XCircle className="h-3 w-3" />
                {t('issues.dismiss')}
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(activeIssue.id, 'open')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] transition hover:bg-[var(--po-bg-hover)] disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" />
                {t('issues.reopen')}
              </button>
            )}
          </div>
        </div>

        {/* Dedicated Full-Width Detail Content */}
        <div ref={detailScrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="space-y-4">
            {/* Thread Header */}
            <div className="space-y-2.5 border-b border-[#21262d] pb-4">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5">
                  <ThreadStatusIcon status={activeIssue.status} />
                </span>
                <h2 className="min-w-0 flex-1 text-[15px] font-semibold leading-snug text-[#e6edf3]">
                  {activeIssue.title}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2 pl-6.5 text-[11px]">
                <IssueStatusBadge status={activeIssue.status} />
                <SeverityBadge severity={activeIssue.severity} />
                <SourceBadge source={activeIssue.source} />
                <span className="rounded bg-[#161b22] px-1.5 py-0.5 font-mono text-[#c9d1d9] ring-1 ring-[#262c36]">
                  {activeIssue.file}:{activeIssue.line_start}
                  {activeIssue.line_end > activeIssue.line_start
                    ? `-${activeIssue.line_end}`
                    : ''}
                </span>
                {ctx?.section_title && (
                  <span className="inline-flex items-center gap-1 rounded bg-[#161b22] px-1.5 py-0.5 text-[10px] text-[#8b949e] ring-1 ring-[#262c36]">
                    <BookOpen className="h-2.5 w-2.5 text-sky-400" />
                    {ctx.section_title}
                  </span>
                )}
                {activeIssue.rule_id && (
                  <span className="font-mono text-[10px] text-[#6e7681]">
                    #{activeIssue.rule_id}
                  </span>
                )}
              </div>

              {showDescription && (
                <div className="pl-6.5 pt-1">
                  <MarkdownBody
                    content={trimmedRationale}
                    repoId={repoId}
                    compact
                    className="text-[#c9d1d9]"
                  />
                </div>
              )}
            </div>

            {/* 1. Target Source Snippet */}
            <ContextSnippetBox
              context={ctx}
              loading={Boolean(contextLoading[activeIssue.id])}
              error={contextError[activeIssue.id] ?? null}
              fallbackFile={activeIssue.file}
              fallbackLineStart={activeIssue.line_start}
              fallbackSnippet={activeIssue.snippet}
              metaRight={`ID: ${activeIssue.id}`}
              onJumpToPdf={(page) =>
                onJumpToPdf(page, {
                  openPane: true,
                  label: `${activeIssue.file}:${activeIssue.line_start}`,
                  highlightBoxes: ctx?.highlight_boxes ?? [],
                })
              }
            />

            {/* 2. Unified Continuous Conversation */}
            <CommentThread
              repoId={repoId}
              targetType="issue"
              targetId={activeIssue.id}
              agentStatus={agentStatus}
              onOpenPR={onOpenPR}
              onCommentsMutated={onCommentsMutated}
              onAgentAnswered={onAgentAnswered}
              onLinkedPrSeen={onLinkedPrSeen}
              onToast={onToast}
            />

            {/* 3. Single Active Versioned Proposal Slot (v1 → v2 → v3) */}
            {displayedPr &&
              (hasOnlyPastPrs ? (
                <div
                  data-collapsed-rejected-prs="true"
                  className="overflow-hidden rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedPastPrsByIssue((prev) => ({
                        ...prev,
                        [activeIssue.id]: !prev[activeIssue.id],
                      }))
                    }
                    className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--po-text-muted)] transition hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {showPastPrs ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                      <GitPullRequest className="h-3.5 w-3.5" />
                      {t('pr.pastProposals', { n: chronologicalPrs.length })}
                    </span>
                    <span className="font-mono text-[10px]">#{displayedPr.id}</span>
                  </button>
                  {showPastPrs && (
                    <div className="border-t border-[var(--po-border)] p-3">
                      <InlinePrCard
                        pr={displayedPr}
                        repoId={repoId}
                        allVersions={chronologicalPrs}
                        onSelectVersion={(prId) =>
                          setViewedPrIdByIssue((prev) => ({ ...prev, [activeIssue.id]: prId }))
                        }
                        onApplyPR={onApplyPR}
                        onRejectPR={onRejectPR}
                        onRevertPR={onRevertPR}
                        onSaveDistilledRule={onSaveDistilledRule}
                        onOpenFullView={onOpenPR}
                      />
                    </div>
                  )}
                </div>
              ) : (
                <InlinePrCard
                  pr={displayedPr}
                  repoId={repoId}
                  allVersions={chronologicalPrs}
                  onSelectVersion={(prId) =>
                    setViewedPrIdByIssue((prev) => ({ ...prev, [activeIssue.id]: prId }))
                  }
                  onApplyPR={onApplyPR}
                  onRejectPR={onRejectPR}
                  onRevertPR={onRevertPR}
                  onSaveDistilledRule={onSaveDistilledRule}
                  onOpenFullView={onOpenPR}
                />
              ))}

            {/* 4. Direct Applied Change Receipts */}
            {linkedChanges.map((chg) => (
              <ChangeReceiptCard
                key={chg.id}
                change={chg}
                repoId={repoId}
                onRevert={onRevertChange}
                onOpenPR={onOpenPR}
              />
            ))}
          </div>
        </div>
      </div>
    )
  }

  // =========================================================================
  // View A: Compact GitHub-Style Issues List (activeIssueId === null)
  // =========================================================================
  const renderCompactRow = (issue: Issue) => {
    const selected = selectedIds.has(issue.id)
    const ctx = contextMap[issue.id]
    const commentMeta = commentsByTarget[issue.id]
    const linkedPrs = prsByIssueId.get(issue.id) ?? []
    const hasOpenPr = linkedPrs.some((pr) => pr.status === 'open')
    const linkedChanges = changesByIssueId.get(issue.id) ?? []
    const appliedChangeCount = linkedChanges.filter((c) => c.status === 'applied').length

    return (
      <div
        key={issue.id}
        data-issue-row={issue.id}
        data-issue-id={issue.id}
        role="button"
        tabIndex={0}
        onClick={() => openIssueDetail(issue)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openIssueDetail(issue)
          }
        }}
        className={`group flex cursor-pointer items-center gap-3 px-4 py-3 transition ${
          selected ? 'bg-sky-500/[0.07]' : 'hover:bg-[#1c222d]/60'
        }`}
      >
        <input
          type="checkbox"
          checked={selected}
          onClick={(e) => e.stopPropagation()}
          onChange={() => toggleSelect(issue.id)}
          aria-label={`Select thread ${issue.title}`}
          className="h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
        />

        <ThreadStatusIcon status={issue.status} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-[#e6edf3] transition group-hover:text-sky-300">
              {issue.title}
            </span>
            {hasOpenPr && (
              <span
                data-issue-open-pr-badge="true"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200"
              >
                <GitPullRequest className="h-2.5 w-2.5 text-indigo-300" />
                {t('issues.prPending')}
              </span>
            )}
            {appliedChangeCount > 0 && (
              <span
                data-issue-applied-badge="true"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-teal-500/40 bg-teal-500/15 px-2 py-0.5 text-[10px] font-semibold text-teal-200"
              >
                <CheckCircle2 className="h-2.5 w-2.5 text-teal-300" />
                {t('changes.appliedPill', { n: appliedChangeCount })}
              </span>
            )}
            {commentMeta && commentMeta.pending > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                <Clock className="h-2.5 w-2.5 animate-pulse" />
                {t('issues.pendingReply')}
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
            <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              {issue.file}:{issue.line_start}
              {issue.line_end > issue.line_start ? `-${issue.line_end}` : ''}
            </span>
            {ctx?.estimated_page != null && (
              <span className="rounded bg-purple-500/15 px-1.5 py-0.5 font-mono text-[10px] text-purple-300">
                P.{ctx.estimated_page}
              </span>
            )}
            <SeverityBadge severity={issue.severity} />
            <SourceBadge source={issue.source} />
            {issue.status !== 'open' && <IssueStatusBadge status={issue.status} />}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {commentMeta && commentMeta.total > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              <MessageSquare className="h-2.5 w-2.5 text-sky-400" />
              {commentMeta.total}
            </span>
          )}
          <ChevronRight className="h-4 w-4 text-[#6e7681] transition group-hover:translate-x-0.5 group-hover:text-[#c9d1d9]" />
        </div>
      </div>
    )
  }

  const selectedArray = Array.from(selectedIds)
  const isWatcherLive = Boolean(agentStatus?.watcher_connected)

  return (
    <div data-threads-view="true" data-threads-list="true" className="flex h-full flex-col">
      {/* Clean Filter Header */}
      <div className="space-y-3 border-b border-[#262c36] bg-[#161b22]/80 px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[200px] max-w-md flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#8b949e]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('threads.searchPlaceholder')}
              className="w-full rounded-md border border-[#30363d] bg-[#0d1117] py-1.5 pr-3 pl-8 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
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
              {t('issues.showingCount', { shown: filtered.length, total: threadIssues.length })}
            </span>
          </div>
        </div>

        {/* Source Pills + Compact Severity & Status */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
          <div data-thread-source-pills="true" className="flex flex-wrap items-center gap-1">
            <Filter className="mr-1 h-3.5 w-3.5 text-[#8b949e]" />
            {SOURCE_PILLS.map((s) => (
              <button
                key={s.id}
                type="button"
                data-source-pill={s.id}
                onClick={() => {
                  setSourceFilter(s.id)
                  if (s.id !== 'ai') setAiSubFilter('all')
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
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

        {/* Sub-pills when AI Deep Review is selected */}
        {sourceFilter === 'ai' && (
          <div
            data-ai-sub-pills="true"
            className="flex flex-wrap items-center gap-1.5 border-t border-[#21262d] pt-2 text-[11px]"
          >
            {AI_SUB_PILLS.map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setAiSubFilter(sub.id)}
                className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                  aiSubFilter === sub.id
                    ? 'bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-500/40'
                    : 'bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Threads List Content */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
        {/* Live Pending AI Deep Review Request Banner(s) */}
        {pendingReviewRequests.length > 0 && (
          <div className="space-y-2">
            {pendingReviewRequests.map((req) => {
              const scopeLabel =
                req.scope === 'full' ? t('threads.reviewFullPaper') : req.scope
              const personaLabel = formatPersonaList(req.personas)
              const isCancelling = cancellingReqId === req.id
              return (
                <div
                  key={req.id}
                  data-pending-review-banner={req.id}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
                    isWatcherLive
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-100'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span
                      className={`h-2.5 w-2.5 shrink-0 animate-pulse rounded-full ${
                        isWatcherLive
                          ? 'bg-cyan-400 shadow-[0_0_8px_#22d3ee]'
                          : 'bg-amber-400'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold leading-snug">
                        {isWatcherLive
                          ? t('threads.reviewBannerLive', {
                              personas: personaLabel,
                              scope: scopeLabel,
                            })
                          : t('threads.reviewBannerQueued', {
                              personas: personaLabel,
                              scope: scopeLabel,
                            })}
                      </div>
                      {req.focus_note && (
                        <div className="mt-0.5 truncate text-[11px] opacity-80">
                          {req.focus_note}
                        </div>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isCancelling}
                    onClick={() => void handleCancelReq(req.id)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-current/30 bg-black/20 px-2.5 py-1 text-[11px] font-medium hover:bg-black/35 disabled:opacity-50"
                  >
                    {isCancelling ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <X className="h-3 w-3" />
                    )}
                    {t('threads.cancelReview')}
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {loading && issues.length === 0 ? (
          <div className="py-16 text-center text-xs text-[#8b949e]">{t('issues.loading')}</div>
        ) : filtered.length === 0 ? (
          (() => {
            const hasActiveFilters =
              sourceFilter !== 'all' ||
              aiSubFilter !== 'all' ||
              severityFilter !== 'all' ||
              statusFilter !== 'all' ||
              query.trim().length > 0
            const isFilteredEmpty = threadIssues.length > 0 && hasActiveFilters
            return (
              <div
                data-threads-empty-state="true"
                className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 px-6 py-10 text-center"
              >
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <p className="text-xs font-semibold text-[#e6edf3]">
                    {isFilteredEmpty ? t('threads.emptyFilteredTitle') : t('threads.emptyTitle')}
                  </p>
                  {isFilteredEmpty && (
                    <button
                      type="button"
                      data-threads-reset-filters="true"
                      onClick={() => {
                        setSourceFilter('all')
                        setAiSubFilter('all')
                        setSeverityFilter('all')
                        setStatusFilter('all')
                        setQuery('')
                      }}
                      className="rounded-md border border-[#30363d] bg-[#21262d] px-2 py-0.5 text-[11px] font-medium text-sky-300 transition hover:bg-[#2a313c]"
                    >
                      {t('threads.viewAll')}
                    </button>
                  )}
                </div>
                <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenSummonReview}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-sky-500"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {t('threads.ctaSummon')}
                  </button>
                  <button
                    type="button"
                    data-threads-pdf-annotate-cta="true"
                    onClick={onOpenPdfAnnotate}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/40 bg-purple-500/15 px-3 py-1.5 text-xs font-semibold text-purple-200 hover:bg-purple-500/25"
                  >
                    <SquareDashedMousePointer className="h-3.5 w-3.5 text-purple-300" />
                    {t('threads.ctaPdfBox')}
                  </button>
                </div>
              </div>
            )
          })()
        ) : (
          <div className="overflow-hidden rounded-xl border border-[#2b323d] bg-[#161b22] shadow-sm">
            <div className="flex items-center gap-3 border-b border-[#262c36] bg-[#1c222d]/60 px-4 py-2 text-[11px] font-medium text-[#8b949e]">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectAll}
                className="h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
                aria-label="Select all visible threads"
              />
              <span className="flex-1">{t('issues.tableHeader')}</span>
            </div>
            <div className="divide-y divide-[#21262d]">{filtered.map(renderCompactRow)}</div>
          </div>
        )}
      </div>
    </div>
  )
}
