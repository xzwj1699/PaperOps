import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock,
  FileSearch,
  GitMerge,
  GitPullRequest,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  SquareDashedMousePointer,
  X,
  XCircle,
} from 'lucide-react'
import { api } from '../api/client'
import { IssueStatusBadge, PRStatusBadge, SeverityBadge, SourceBadge } from '../components/Badge'
import { ChangeReceiptCard } from '../components/ChangeReceiptCard'
import { CommentThread } from '../components/CommentThread'
import { ContextSnippetBox } from '../components/ContextSnippetBox'
import { CustomSelect, type CustomSelectOption } from '../components/CustomSelect'
import { InlinePrCard } from '../components/InlinePrCard'
import { MarkdownBody } from '../components/MarkdownBody'
import { NewDiscussionModal } from '../components/NewDiscussionModal'
import { useI18n } from '../i18n'
import type {
  AgentStatus,
  ChangeReceipt,
  CommentCountSummary,
  CreateIssuePayload,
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
export type DiscussionStatusFilter = 'active' | 'pr_ready' | 'applied' | 'closed' | 'all'

type DiscussionItem =
  | {
      kind: 'issue'
      key: string
      issue: Issue
      chronologicalPrs: PRProposal[]
      openPr: PRProposal | null
      appliedPr: PRProposal | null
      linkedChanges: ChangeReceipt[]
    }
  | {
      kind: 'standalone_pr'
      key: string
      pr: PRProposal
      linkedChanges: ChangeReceipt[]
    }

interface IssuesViewProps {
  repoId: string
  issues: Issue[]
  prs: PRProposal[]
  changes: ChangeReceipt[]
  reviewRequests: ReviewRequest[]
  personas?: ReviewerPersona[]
  sectionFiles?: string[]
  loading: boolean
  pdfPaneOpen?: boolean
  canEdit?: boolean
  workspaceMutatedNonce?: number
  agentStatus: AgentStatus | null
  commentsByTarget: Record<string, CommentCountSummary>
  focusIssueId?: string | null
  focusPrId?: string | null
  requestedFilter?: { filter: DiscussionStatusFilter; nonce: number } | null
  onClearFocusIssue?: () => void
  onClearFocusPr?: () => void
  onClearRequestedFilter?: () => void
  onCreateIssue?: (payload: CreateIssuePayload) => Promise<void>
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
    overrideEdits?: string[],
  ) => Promise<void>
  onRejectPR: (
    prId: string,
    reason: string,
    distillRule: boolean,
  ) => Promise<StyleRule | null | undefined>
  onRevertPR: (prId: string) => Promise<void>
  onBatchApplyPRs: (prIds: string[], option?: 'plan_a' | 'plan_b') => Promise<void>
  onBatchDismissPRs: (prIds: string[]) => Promise<void>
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

const NON_AI_SOURCES = new Set(['user', 'external', 'audit', 'bib', 'anon'])

const PR_STATUS_ORDER: Record<PRProposal['status'], number> = {
  rejected: 0,
  reverted: 1,
  applied: 2,
  open: 3,
}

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

function StandalonePrStatusIcon({ status }: { status: PRProposal['status'] }) {
  if (status === 'open') {
    return <GitPullRequest className="h-4 w-4 shrink-0 text-emerald-400" />
  }
  if (status === 'applied') {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-purple-400" />
  }
  return <XCircle className="h-4 w-4 shrink-0 text-[#6e7681]" />
}

function getStandalonePrTitle(pr: PRProposal, lang: 'zh' | 'en'): string {
  const raw = (pr.options[0]?.title ?? '').trim()
  if (raw) {
    return raw.replace(/^Plan\s+[A-Z]\s*[:：\-—–]\s*/i, '').trim() || raw
  }
  return lang === 'en' ? `Proposal for ${pr.file}` : `修改提案 · ${pr.file}`
}

export function IssuesView({
  repoId,
  issues,
  prs,
  changes,
  reviewRequests,
  personas = [],
  sectionFiles = [],
  loading,
  pdfPaneOpen = false,
  canEdit = true,
  workspaceMutatedNonce = 0,
  agentStatus,
  commentsByTarget,
  focusIssueId,
  focusPrId,
  requestedFilter,
  onClearFocusIssue,
  onClearFocusPr,
  onClearRequestedFilter,
  onCreateIssue,
  onUpdateStatus,
  onCancelReviewRequest,
  onOpenSummonReview,
  onOpenPdfAnnotate,
  onGeneratePRPrompt,
  onOpenPR,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onBatchApplyPRs,
  onBatchDismissPRs,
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
  const [aiSubFilter, setAiSubFilter] = useState<string>('all')
  const [severityFilter, setSeverityFilter] = useState<'all' | IssueSeverity>('all')
  const [statusFilter, setStatusFilter] = useState<DiscussionStatusFilter>('active')
  const [query, setQuery] = useState('')
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [activeSelection, setActiveSelection] = useState<{
    kind: 'issue' | 'standalone_pr'
    id: string
  } | null>(null)
  const [viewedPrIdByIssue, setViewedPrIdByIssue] = useState<Record<string, string>>({})
  const [expandedPastPrsByIssue, setExpandedPastPrsByIssue] = useState<Record<string, boolean>>({})
  const [newDiscussionOpen, setNewDiscussionOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [batchBusy, setBatchBusy] = useState<'apply' | 'dismiss' | null>(null)
  const [cancellingReqId, setCancellingReqId] = useState<string | null>(null)

  const detailScrollRef = useRef<HTMLDivElement | null>(null)
  const pdfPaneOpenRef = useRef(pdfPaneOpen)
  pdfPaneOpenRef.current = pdfPaneOpen

  const threadIssues = useMemo(
    () => issues.filter((item) => getIssueKind(item) === 'thread'),
    [issues],
  )
  const threadIssueIdSet = useMemo(
    () => new Set(threadIssues.map((i) => i.id)),
    [threadIssues],
  )

  const pendingReviewRequests = useMemo(
    () => reviewRequests.filter((r) => r.status === 'pending'),
    [reviewRequests],
  )

  // Chronological PRs per issue (reversed from newest-first `prs` + status tie-breaker)
  const chronologicalPrsByIssueId = useMemo(() => {
    const map = new Map<string, PRProposal[]>()
    for (const pr of [...prs].reverse()) {
      if (!pr.issue_id) continue
      const arr = map.get(pr.issue_id) ?? []
      arr.push(pr)
      map.set(pr.issue_id, arr)
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => {
        const cmp = a.created_at.localeCompare(b.created_at)
        if (cmp !== 0) return cmp
        return (PR_STATUS_ORDER[a.status] ?? 0) - (PR_STATUS_ORDER[b.status] ?? 0)
      })
    }
    return map
  }, [prs])

  // Standalone PRs (no issue_id, or orphaned issue_id not in threadIssues)
  const standalonePrs = useMemo(
    () => prs.filter((p) => !p.issue_id || !threadIssueIdSet.has(p.issue_id)),
    [prs, threadIssueIdSet],
  )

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

  const changesByPrId = useMemo(() => {
    const map = new Map<string, ChangeReceipt[]>()
    for (const chg of changes) {
      if (!chg.pr_id) continue
      const arr = map.get(chg.pr_id) ?? []
      arr.push(chg)
      map.set(chg.pr_id, arr)
    }
    return map
  }, [changes])

  // Overlap detection across all open PRs (same file + overlapping [line_start, line_end])
  const overlapsByPrId = useMemo(() => {
    const map = new Map<string, string[]>()
    const openPrs = prs.filter((p) => p.status === 'open')
    for (const a of openPrs) {
      if (Array.isArray(a.overlapping_pr_ids) && a.overlapping_pr_ids.length > 0) {
        map.set(a.id, a.overlapping_pr_ids)
        continue
      }
      const hits: string[] = []
      for (const b of openPrs) {
        if (a.id === b.id || a.file !== b.file) continue
        if (a.line_start <= b.line_end && b.line_start <= a.line_end) {
          hits.push(b.id)
        }
      }
      map.set(a.id, hits)
    }
    return map
  }, [prs])

  // Unified items list (issues + standalone PRs)
  const allItems = useMemo<DiscussionItem[]>(() => {
    const issueItems: DiscussionItem[] = threadIssues.map((issue) => {
      const chronologicalPrs = chronologicalPrsByIssueId.get(issue.id) ?? []
      const openPr = [...chronologicalPrs].reverse().find((p) => p.status === 'open') ?? null
      const appliedPr = [...chronologicalPrs].reverse().find((p) => p.status === 'applied') ?? null
      return {
        kind: 'issue',
        key: issue.id,
        issue,
        chronologicalPrs,
        openPr,
        appliedPr,
        linkedChanges: changesByIssueId.get(issue.id) ?? [],
      }
    })
    const prItems: DiscussionItem[] = standalonePrs.map((pr) => ({
      kind: 'standalone_pr',
      key: `pr:${pr.id}`,
      pr,
      linkedChanges: changesByPrId.get(pr.id) ?? [],
    }))
    return [...issueItems, ...prItems]
  }, [threadIssues, chronologicalPrsByIssueId, changesByIssueId, standalonePrs, changesByPrId])

  // Applied PRs + direct applied ChangeReceipts (for the `已应用` tab)
  const appliedPrsList = useMemo(
    () => prs.filter((p) => p.status === 'applied'),
    [prs],
  )
  const directAppliedReceipts = useMemo(() => {
    const appliedPrIdSet = new Set(appliedPrsList.map((p) => p.id))
    return changes.filter(
      (c) => c.status === 'applied' && (!c.pr_id || !appliedPrIdSet.has(c.pr_id)),
    )
  }, [changes, appliedPrsList])

  // Live pill counts (guaranteed: active + closed === all, pr_ready <= active)
  const statusCounts = useMemo(() => {
    let active = 0
    let prReady = 0
    let closed = 0
    for (const item of allItems) {
      if (item.kind === 'issue') {
        if (item.issue.status === 'open' || item.issue.status === 'pr_ready') {
          active += 1
        } else {
          closed += 1
        }
        if (item.openPr) prReady += 1
      } else {
        if (item.pr.status === 'open') {
          active += 1
          prReady += 1
        } else {
          closed += 1
        }
      }
    }
    return {
      active,
      pr_ready: prReady,
      applied: appliedPrsList.length + directAppliedReceipts.length,
      closed,
      all: allItems.length,
    }
  }, [allItems, appliedPrsList.length, directAppliedReceipts.length])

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
    setActiveSelection(null)
    setSelectedKeys(new Set())
  }, [repoId])

  // Honor requested filter jumps from Overview (e.g., clicking "N 待批提案")
  useEffect(() => {
    if (!requestedFilter) return
    setStatusFilter(requestedFilter.filter)
    setActiveSelection(null)
    setSelectedKeys(new Set())
    onClearRequestedFilter?.()
  }, [requestedFilter, onClearRequestedFilter])

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return allItems.filter((item) => {
      // Status filter
      if (statusFilter === 'active') {
        if (item.kind === 'issue') {
          if (item.issue.status !== 'open' && item.issue.status !== 'pr_ready') return false
        } else {
          if (item.pr.status !== 'open') return false
        }
      } else if (statusFilter === 'pr_ready') {
        if (item.kind === 'issue') {
          if (!item.openPr) return false
        } else {
          if (item.pr.status !== 'open') return false
        }
      } else if (statusFilter === 'closed') {
        if (item.kind === 'issue') {
          if (item.issue.status === 'open' || item.issue.status === 'pr_ready') return false
        } else {
          if (item.pr.status === 'open') return false
        }
      } else if (statusFilter === 'applied') {
        // Rendered by dedicated applied feed below
        return false
      }

      // Source & Severity filters
      const itemSource = item.kind === 'issue' ? item.issue.source : item.pr.author_persona
      if (sourceFilter === 'user' && itemSource !== 'user') return false
      if (sourceFilter === 'external' && itemSource !== 'external') return false
      if (sourceFilter === 'ai') {
        if (!itemSource || NON_AI_SOURCES.has(itemSource)) return false
        if (aiSubFilter !== 'all' && itemSource !== aiSubFilter) return false
      }
      if (severityFilter !== 'all') {
        if (item.kind === 'standalone_pr') return false
        if (item.issue.severity !== severityFilter) return false
      }

      if (q) {
        const hay =
          item.kind === 'issue'
            ? `${item.issue.title} ${item.issue.rationale} ${item.issue.file} ${item.issue.rule_id} ${item.issue.snippet}`.toLowerCase()
            : `${item.pr.id} ${item.pr.file} ${item.pr.options.map((o) => `${o.title} ${o.summary}`).join(' ')}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [allItems, statusFilter, sourceFilter, aiSubFilter, severityFilter, query])

  const activeIssue = useMemo(() => {
    if (!activeSelection || activeSelection.kind !== 'issue') return null
    return (
      threadIssues.find((i) => i.id === activeSelection.id) ??
      issues.find((i) => i.id === activeSelection.id) ??
      null
    )
  }, [activeSelection, threadIssues, issues])

  const activeStandalonePr = useMemo(() => {
    if (!activeSelection || activeSelection.kind !== 'standalone_pr') return null
    return prs.find((p) => p.id === activeSelection.id) ?? null
  }, [activeSelection, prs])

  const loadContextForTarget = useCallback(
    async (
      cacheKey: string,
      file: string,
      lineStart: number,
      lineEnd: number,
      openPaneOnJump: boolean,
      syncPdfIfOpen: boolean,
    ) => {
      const label = `${file}:${lineStart}`
      const shouldJump = openPaneOnJump || syncPdfIfOpen
      const cached = contextMapRef.current[cacheKey]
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

      setContextLoading((prev) => ({ ...prev, [cacheKey]: true }))
      setContextError((prev) => {
        const copy = { ...prev }
        delete copy[cacheKey]
        return copy
      })

      try {
        const ctx = await api.getFileContext(repoId, file, lineStart, lineEnd, 4)
        setContextMap((prev) => ({ ...prev, [cacheKey]: ctx }))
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
          [cacheKey]: err instanceof Error ? err.message : 'Failed to load context',
        }))
        if (openPaneOnJump) {
          onJumpToPdf(null, { openPane: true, label })
        }
      } finally {
        setContextLoading((prev) => ({ ...prev, [cacheKey]: false }))
      }
    },
    [onJumpToPdf, repoId],
  )

  // Open Detail View directly when focusIssueId arrives
  useEffect(() => {
    if (!focusIssueId) return
    const target =
      threadIssues.find((i) => i.id === focusIssueId) ??
      issues.find((i) => i.id === focusIssueId)
    if (!target) return
    setActiveSelection({ kind: 'issue', id: target.id })
    onClearFocusIssue?.()
  }, [focusIssueId, threadIssues, issues, onClearFocusIssue])

  // Open Detail View directly when focusPrId arrives (either its linked issue or standalone PR!)
  useEffect(() => {
    if (!focusPrId) return
    const pr = prs.find((p) => p.id === focusPrId)
    if (!pr) return
    if (pr.issue_id && threadIssueIdSet.has(pr.issue_id)) {
      setViewedPrIdByIssue((prev) => ({ ...prev, [pr.issue_id!]: pr.id }))
      setActiveSelection({ kind: 'issue', id: pr.issue_id })
    } else {
      setActiveSelection({ kind: 'standalone_pr', id: pr.id })
    }
    onClearFocusPr?.()
  }, [focusPrId, prs, threadIssueIdSet, onClearFocusPr])

  // Fetch context & non-intrusively sync Split PDF whenever active detail target changes
  useEffect(() => {
    if (activeIssue) {
      detailScrollRef.current?.scrollTo({ top: 0 })
      if (activeIssue.file) {
        void loadContextForTarget(
          activeIssue.id,
          activeIssue.file,
          activeIssue.line_start,
          activeIssue.line_end,
          false,
          pdfPaneOpenRef.current,
        )
      }
    } else if (activeStandalonePr) {
      detailScrollRef.current?.scrollTo({ top: 0 })
      void loadContextForTarget(
        `pr:${activeStandalonePr.id}`,
        activeStandalonePr.file,
        activeStandalonePr.line_start,
        activeStandalonePr.line_end,
        false,
        pdfPaneOpenRef.current,
      )
    }
  }, [activeIssue?.id, activeStandalonePr?.id, loadContextForTarget])

  // Escape key returns to List View when not editing text and no overlay/modal is open
  useEffect(() => {
    if (!activeSelection) return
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
      setActiveSelection(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeSelection])

  // Batch selection helpers (supports both issue PR prompt generation AND batch PR apply/dismiss!)
  const visibleKeys = useMemo(() => filteredItems.map((i) => i.key), [filteredItems])
  const allVisibleSelected =
    visibleKeys.length > 0 && visibleKeys.every((k) => selectedKeys.has(k))

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedKeys(new Set())
    } else {
      setSelectedKeys(new Set(visibleKeys))
    }
  }

  const toggleSelectKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectedItems = useMemo(
    () => filteredItems.filter((item) => selectedKeys.has(item.key)),
    [filteredItems, selectedKeys],
  )

  const selectedIssueIds = useMemo(
    () =>
      selectedItems
        .filter((i): i is Extract<DiscussionItem, { kind: 'issue' }> => i.kind === 'issue')
        .map((i) => i.issue.id),
    [selectedItems],
  )

  const selectedOpenPrIds = useMemo(() => {
    const ids: string[] = []
    for (const item of selectedItems) {
      if (item.kind === 'issue' && item.openPr) ids.push(item.openPr.id)
      else if (item.kind === 'standalone_pr' && item.pr.status === 'open') ids.push(item.pr.id)
    }
    return ids
  }, [selectedItems])

  const selectedPrsHaveConflict = useMemo(() => {
    const idSet = new Set(selectedOpenPrIds)
    for (const id of selectedOpenPrIds) {
      const ov = overlapsByPrId.get(id) ?? []
      if (ov.some((other) => idSet.has(other))) return true
    }
    return false
  }, [selectedOpenPrIds, overlapsByPrId])

  const handleSelectNonConflictingPrs = () => {
    const chosenKeys = new Set<string>()
    const chosenPrIds = new Set<string>()
    for (const item of filteredItems) {
      const openPr =
        item.kind === 'issue'
          ? item.openPr
          : item.pr.status === 'open'
            ? item.pr
            : null
      if (!openPr) continue
      const conflicts = overlapsByPrId.get(openPr.id) ?? []
      if (conflicts.some((cid) => chosenPrIds.has(cid))) continue
      chosenPrIds.add(openPr.id)
      chosenKeys.add(item.key)
    }
    setSelectedKeys(chosenKeys)
  }

  const handleBatchApply = async () => {
    if (selectedOpenPrIds.length === 0 || selectedPrsHaveConflict) return
    setBatchBusy('apply')
    try {
      await onBatchApplyPRs(selectedOpenPrIds, 'plan_a')
      setSelectedKeys(new Set())
    } finally {
      setBatchBusy(null)
    }
  }

  const handleBatchDismiss = async () => {
    if (selectedOpenPrIds.length === 0) return
    setBatchBusy('dismiss')
    try {
      await onBatchDismissPRs(selectedOpenPrIds)
      setSelectedKeys(new Set())
    } finally {
      setBatchBusy(null)
    }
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

  const SOURCE_OPTIONS: Array<CustomSelectOption<ThreadSourceFilter>> = [
    { value: 'all', label: t('threads.filterAll') },
    { value: 'user', label: t('threads.filterUser') },
    { value: 'ai', label: t('threads.filterAi') },
    { value: 'external', label: t('threads.filterExternal') },
  ]

  const aiPersonaOptions = useMemo<Array<CustomSelectOption<string>>>(() => {
    const seen = new Set<string>()
    const opts: Array<CustomSelectOption<string>> = [
      { value: 'all', label: t('threads.aiSubAll') },
    ]
    for (const p of personas) {
      if (!p.id || seen.has(p.id)) continue
      seen.add(p.id)
      opts.push({
        value: p.id,
        label: lang === 'en' ? p.name : p.name_zh || p.name,
      })
    }
    for (const item of allItems) {
      const src = item.kind === 'issue' ? item.issue.source : item.pr.author_persona
      if (!src || NON_AI_SOURCES.has(src) || seen.has(src)) continue
      seen.add(src)
      opts.push({ value: src, label: src })
    }
    return opts
  }, [personas, allItems, lang, t])

  const SEVERITY_OPTIONS: Array<CustomSelectOption<'all' | IssueSeverity>> = [
    { value: 'all', label: t('issues.allSeverities') },
    { value: 'critical', label: 'Critical' },
    { value: 'major', label: 'Major' },
    { value: 'minor', label: 'Minor' },
  ]

  const THREAD_STATUSES: Array<{
    id: Exclude<DiscussionStatusFilter, 'applied'>
    label: string
    count: number
  }> = [
    { id: 'active', label: t('threads.statusActive'), count: statusCounts.active },
    { id: 'pr_ready', label: t('threads.statusPrReady'), count: statusCounts.pr_ready },
    { id: 'closed', label: t('threads.statusClosed'), count: statusCounts.closed },
    { id: 'all', label: t('threads.statusAll'), count: statusCounts.all },
  ]

  const filteredAppliedPrs = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return appliedPrsList
    return appliedPrsList.filter((pr) =>
      `${pr.id} ${pr.file} ${pr.options.map((o) => `${o.title} ${o.summary}`).join(' ')}`
        .toLowerCase()
        .includes(q),
    )
  }, [appliedPrsList, query])

  const filteredDirectAppliedReceipts = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return directAppliedReceipts
    return directAppliedReceipts.filter((chg) =>
      `${chg.id} ${chg.summary} ${chg.files_changed.join(' ')}`.toLowerCase().includes(q),
    )
  }, [directAppliedReceipts, query])

  const hasSecondaryFilters =
    query.trim().length > 0 ||
    (statusFilter !== 'applied' &&
      (sourceFilter !== 'all' || aiSubFilter !== 'all' || severityFilter !== 'all'))

  const resetSecondaryFilters = () => {
    setQuery('')
    setSourceFilter('all')
    setAiSubFilter('all')
    setSeverityFilter('all')
  }

  const openItemDetail = (item: DiscussionItem) => {
    if (item.kind === 'issue') {
      setActiveSelection({ kind: 'issue', id: item.issue.id })
    } else {
      setActiveSelection({ kind: 'standalone_pr', id: item.pr.id })
    }
  }

  // =========================================================================
  // View B: Dedicated Detail Page (Issue Thread OR Standalone PR)
  // =========================================================================
  if (activeIssue || activeStandalonePr) {
    const activeKey = activeIssue ? activeIssue.id : `pr:${activeStandalonePr!.id}`
    const currentIdx = filteredItems.findIndex((i) => i.key === activeKey)
    const hasPrev =
      filteredItems.length > 0 && (currentIdx > 0 || (currentIdx === -1 && filteredItems.length > 0))
    const hasNext =
      filteredItems.length > 0 &&
      ((currentIdx >= 0 && currentIdx < filteredItems.length - 1) ||
        (currentIdx === -1 && filteredItems.length > 0))

    const stepPrev = () => {
      if (filteredItems.length === 0) return
      if (currentIdx > 0) openItemDetail(filteredItems[currentIdx - 1])
      else if (currentIdx === -1) openItemDetail(filteredItems[0])
    }

    const stepNext = () => {
      if (filteredItems.length === 0) return
      if (currentIdx >= 0 && currentIdx < filteredItems.length - 1) {
        openItemDetail(filteredItems[currentIdx + 1])
      } else if (currentIdx === -1) {
        openItemDetail(filteredItems[0])
      }
    }

    if (activeIssue) {
      const ctx = contextMap[activeIssue.id]
      const chronologicalPrs = chronologicalPrsByIssueId.get(activeIssue.id) ?? []
      const openPrs = chronologicalPrs.filter((p) => p.status === 'open')
      const nonOpenPrs = chronologicalPrs.filter((p) => p.status !== 'open')
      const hasMultipleOpenPrs = openPrs.length > 1
      const latestOpenPr = openPrs.length > 0 ? openPrs[openPrs.length - 1] : null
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
                onClick={() => setActiveSelection(null)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
              >
                <ArrowLeft className="h-3.5 w-3.5 text-[var(--po-text-muted)]" />
                {t('threads.backToList')}
              </button>

              {filteredItems.length > 0 && (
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
                    {currentIdx >= 0
                      ? `${currentIdx + 1} / ${filteredItems.length}`
                      : `— / ${filteredItems.length}`}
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
              {activeIssue.file && (
                <button
                  type="button"
                  data-issue-detail-locate-pdf="true"
                  onClick={() =>
                    void loadContextForTarget(
                      activeIssue.id,
                      activeIssue.file,
                      activeIssue.line_start,
                      activeIssue.line_end,
                      true,
                      true,
                    )
                  }
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-purple-500/35 bg-purple-500/12 px-2.5 py-1 text-[11px] font-medium text-purple-200 transition hover:bg-purple-500/22"
                >
                  <FileSearch className="h-3 w-3 text-purple-300" />
                  {t('overview.locatePdf')}
                </button>
              )}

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
              <div className="space-y-2.5 border-b border-[var(--po-border)] pb-4">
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
                    {activeIssue.file
                      ? `${activeIssue.file}${
                          activeIssue.line_start > 0
                            ? `:${activeIssue.line_start}${
                                activeIssue.line_end > activeIssue.line_start
                                  ? `-${activeIssue.line_end}`
                                  : ''
                              }`
                            : ''
                        }`
                      : lang === 'en'
                        ? 'Whole Paper'
                        : '整篇论文'}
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

              {/* 1. Target Source Snippet (only shown for file-anchored issues) */}
              {activeIssue.file && (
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
              )}

              {/* 2. Unified Continuous Conversation */}
              <CommentThread
                repoId={repoId}
                targetType="issue"
                targetId={activeIssue.id}
                agentStatus={agentStatus}
                workspaceMutatedNonce={workspaceMutatedNonce}
                onOpenPR={onOpenPR}
                onCommentsMutated={onCommentsMutated}
                onAgentAnswered={onAgentAnswered}
                onLinkedPrSeen={onLinkedPrSeen}
                onToast={onToast}
              />

              {/* 3. Proposals: stack parallel open PRs cleanly, or show versioned single slot */}
              {hasMultipleOpenPrs ? (
                <div className="space-y-3" data-parallel-open-prs="true">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/[0.08] px-3.5 py-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-indigo-200">
                      <GitPullRequest className="h-3.5 w-3.5 text-indigo-300" />
                      <span>
                        {lang === 'en'
                          ? `${openPrs.length} parallel proposals ready to review`
                          : `共 ${openPrs.length} 个并行待批提案`}
                      </span>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        disabled={batchBusy !== null}
                        onClick={() => void onBatchApplyPRs(openPrs.map((p) => p.id), 'plan_a')}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <GitMerge className="h-3 w-3" />
                        {lang === 'en' ? 'Apply All' : '一键全部应用'}
                      </button>
                    )}
                  </div>
                  {openPrs.map((openPr) => (
                    <InlinePrCard
                      key={openPr.id}
                      pr={openPr}
                      repoId={repoId}
                      canEdit={canEdit}
                      onOpenPR={onOpenPR}
                      onApplyPR={onApplyPR}
                      onRejectPR={onRejectPR}
                      onRevertPR={onRevertPR}
                      onSaveDistilledRule={onSaveDistilledRule}
                    />
                  ))}
                  {nonOpenPrs.length > 0 && (
                    <div className="overflow-hidden rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)]">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedPastPrsByIssue((prev) => ({
                            ...prev,
                            [activeIssue.id]: !prev[activeIssue.id],
                          }))
                        }
                        className="flex w-full items-center gap-1.5 px-3.5 py-2 text-left text-xs font-medium text-[var(--po-text-muted)] transition hover:text-[var(--po-text-primary)]"
                      >
                        {showPastPrs ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <GitPullRequest className="h-3.5 w-3.5 shrink-0" />
                        <span>{t('pr.pastProposals', { n: nonOpenPrs.length })}</span>
                      </button>
                      {showPastPrs && (
                        <div className="space-y-3 border-t border-[var(--po-border)] p-3">
                          {nonOpenPrs.map((pastPr) => (
                            <InlinePrCard
                              key={pastPr.id}
                              pr={pastPr}
                              repoId={repoId}
                              canEdit={canEdit}
                              onOpenPR={onOpenPR}
                              onApplyPR={onApplyPR}
                              onRejectPR={onRejectPR}
                              onRevertPR={onRevertPR}
                              onSaveDistilledRule={onSaveDistilledRule}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                displayedPr &&
                (hasOnlyPastPrs ? (() => {
                  const supMatch = (displayedPr.reject_reason ?? '').match(
                    /#(pr_[A-Za-z0-9_-]+)/,
                  )
                  const supersedingPrId = supMatch ? supMatch[1] : null
                  return (
                    <div
                      data-collapsed-rejected-prs="true"
                      className="overflow-hidden rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedPastPrsByIssue((prev) => ({
                              ...prev,
                              [activeIssue.id]: !prev[activeIssue.id],
                            }))
                          }
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-[var(--po-text-muted)] transition hover:text-[var(--po-text-primary)]"
                        >
                          {showPastPrs ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <GitPullRequest className="h-3.5 w-3.5 shrink-0" />
                          <span>{t('pr.pastProposals', { n: chronologicalPrs.length })}</span>
                          <span className="font-mono text-[10px] opacity-80">
                            #{displayedPr.id}
                          </span>
                          {supersedingPrId && (
                            <span className="truncate text-[11px] text-amber-200">
                              ·{' '}
                              {lang === 'en'
                                ? `Superseded by #${supersedingPrId}`
                                : `已合并至新提案 #${supersedingPrId}`}
                            </span>
                          )}
                        </button>

                        {supersedingPrId && (
                          <button
                            type="button"
                            data-collapsed-jump-superseding={supersedingPrId}
                            onClick={() => onOpenPR(supersedingPrId)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                          >
                            {lang === 'en'
                              ? `Open #${supersedingPrId}`
                              : `查看新提案 #${supersedingPrId}`}
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      {showPastPrs && (
                        <div className="border-t border-[var(--po-border)] p-3">
                          <InlinePrCard
                            pr={displayedPr}
                            repoId={repoId}
                            canEdit={canEdit}
                            allVersions={chronologicalPrs}
                            onSelectVersion={(prId) =>
                              setViewedPrIdByIssue((prev) => ({ ...prev, [activeIssue.id]: prId }))
                            }
                            onOpenPR={onOpenPR}
                            onApplyPR={onApplyPR}
                            onRejectPR={onRejectPR}
                            onRevertPR={onRevertPR}
                            onSaveDistilledRule={onSaveDistilledRule}
                          />
                        </div>
                      )}
                    </div>
                  )
                })() : (
                  <InlinePrCard
                    pr={displayedPr}
                    repoId={repoId}
                    canEdit={canEdit}
                    allVersions={chronologicalPrs}
                    onSelectVersion={(prId) =>
                      setViewedPrIdByIssue((prev) => ({ ...prev, [activeIssue.id]: prId }))
                    }
                    onOpenPR={onOpenPR}
                    onApplyPR={onApplyPR}
                    onRejectPR={onRejectPR}
                    onRevertPR={onRevertPR}
                    onSaveDistilledRule={onSaveDistilledRule}
                  />
                ))
              )}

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

    // Standalone PR Detail Page
    const pr = activeStandalonePr!
    const ctxKey = `pr:${pr.id}`
    const ctx = contextMap[ctxKey]
    const linkedChanges = changesByPrId.get(pr.id) ?? []

    return (
      <div
        data-threads-view="true"
        data-issue-detail={pr.id}
        data-standalone-pr-detail={pr.id}
        className="flex h-full flex-col"
      >
        <div
          data-issue-detail-header="true"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--po-border)] bg-[var(--po-bg-surface)] px-6 py-2.5"
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-issue-back-btn="true"
              onClick={() => setActiveSelection(null)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-[var(--po-text-muted)]" />
              {t('threads.backToList')}
            </button>

            {filteredItems.length > 0 && (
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
                  {currentIdx >= 0
                    ? `${currentIdx + 1} / ${filteredItems.length}`
                    : `— / ${filteredItems.length}`}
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

          <button
            type="button"
            data-issue-detail-locate-pdf="true"
            onClick={() =>
              void loadContextForTarget(ctxKey, pr.file, pr.line_start, pr.line_end, true, true)
            }
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-purple-500/35 bg-purple-500/12 px-2.5 py-1 text-[11px] font-medium text-purple-200 transition hover:bg-purple-500/22"
          >
            <FileSearch className="h-3 w-3 text-purple-300" />
            {t('overview.locatePdf')}
          </button>
        </div>

        <div ref={detailScrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="space-y-4">
            <div className="space-y-2.5 border-b border-[var(--po-border)] pb-4">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5">
                  <StandalonePrStatusIcon status={pr.status} />
                </span>
                <h2 className="min-w-0 flex-1 text-[15px] font-semibold leading-snug text-[#e6edf3]">
                  {getStandalonePrTitle(pr, lang)}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2 pl-6.5 text-[11px]">
                <PRStatusBadge status={pr.status} />
                <SourceBadge source={pr.author_persona} />
                <span className="rounded bg-[#161b22] px-1.5 py-0.5 font-mono text-[#c9d1d9] ring-1 ring-[#262c36]">
                  {pr.file}:{pr.line_start}
                  {pr.line_end > pr.line_start ? `-${pr.line_end}` : ''}
                </span>
                {ctx?.section_title && (
                  <span className="inline-flex items-center gap-1 rounded bg-[#161b22] px-1.5 py-0.5 text-[10px] text-[#8b949e] ring-1 ring-[#262c36]">
                    <BookOpen className="h-2.5 w-2.5 text-sky-400" />
                    {ctx.section_title}
                  </span>
                )}
              </div>
            </div>

            <ContextSnippetBox
              context={ctx}
              loading={Boolean(contextLoading[ctxKey])}
              error={contextError[ctxKey] ?? null}
              fallbackFile={pr.file}
              fallbackLineStart={pr.line_start}
              fallbackSnippet={pr.options[0]?.original_text}
              metaRight={`PR #${pr.id}`}
              onJumpToPdf={(page) =>
                onJumpToPdf(page, {
                  openPane: true,
                  label: `${pr.file}:${pr.line_start}`,
                  highlightBoxes: ctx?.highlight_boxes ?? [],
                })
              }
            />

            <CommentThread
              repoId={repoId}
              targetType="pr"
              targetId={pr.id}
              agentStatus={agentStatus}
              workspaceMutatedNonce={workspaceMutatedNonce}
              onOpenPR={onOpenPR}
              onCommentsMutated={onCommentsMutated}
              onAgentAnswered={onAgentAnswered}
              onLinkedPrSeen={onLinkedPrSeen}
              onToast={onToast}
            />

            <InlinePrCard
              pr={pr}
              repoId={repoId}
              canEdit={canEdit}
              onOpenPR={onOpenPR}
              onApplyPR={onApplyPR}
              onRejectPR={onRejectPR}
              onRevertPR={onRevertPR}
              onSaveDistilledRule={onSaveDistilledRule}
            />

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
  // View A: Unified Discussions List (Threads + Standalone PRs + Applied History)
  // =========================================================================
  const renderCompactRow = (item: DiscussionItem) => {
    const selected = selectedKeys.has(item.key)

    if (item.kind === 'issue') {
      const { issue, openPr, linkedChanges } = item
      const ctx = contextMap[issue.id]
      const commentMeta = commentsByTarget[issue.id]
      const appliedChangeCount = linkedChanges.filter((c) => c.status === 'applied').length
      const hasOverlap = Boolean(openPr && (overlapsByPrId.get(openPr.id)?.length ?? 0) > 0)

      return (
        <div
          key={item.key}
          data-issue-row={issue.id}
          data-issue-id={issue.id}
          role="button"
          tabIndex={0}
          onClick={() => openItemDetail(item)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              openItemDetail(item)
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
            onChange={() => toggleSelectKey(item.key)}
            aria-label={`Select discussion ${issue.title}`}
            className="h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
          />

          <ThreadStatusIcon status={issue.status} />

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-[13px] font-semibold text-[#e6edf3] transition group-hover:text-sky-300">
                {issue.title}
              </span>
              {openPr && (
                <span
                  data-issue-open-pr-badge="true"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200"
                >
                  <GitPullRequest className="h-2.5 w-2.5 text-indigo-300" />
                  {t('issues.prPending')}
                </span>
              )}
              {hasOverlap && (
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                  <AlertTriangle className="h-2.5 w-2.5" />
                  {t('pr.overlapTag')}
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
                {issue.file
                  ? `${issue.file}${
                      issue.line_start > 0
                        ? `:${issue.line_start}${
                            issue.line_end > issue.line_start ? `-${issue.line_end}` : ''
                          }`
                        : ''
                    }`
                  : lang === 'en'
                    ? 'Whole Paper'
                    : '整篇论文'}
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

    // Standalone PR row
    const { pr } = item
    const commentMeta = commentsByTarget[pr.id]
    const hasOverlap = pr.status === 'open' && (overlapsByPrId.get(pr.id)?.length ?? 0) > 0

    return (
      <div
        key={item.key}
        data-issue-row={item.key}
        data-standalone-pr-id={pr.id}
        role="button"
        tabIndex={0}
        onClick={() => openItemDetail(item)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openItemDetail(item)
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
          onChange={() => toggleSelectKey(item.key)}
          aria-label={`Select proposal ${pr.id}`}
          className="h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
        />

        <StandalonePrStatusIcon status={pr.status} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-[#e6edf3] transition group-hover:text-sky-300">
              {getStandalonePrTitle(pr, lang)}
            </span>
            <PRStatusBadge status={pr.status} />
            {hasOverlap && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                <AlertTriangle className="h-2.5 w-2.5" />
                {t('pr.overlapTag')}
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
            <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              {pr.file}:{pr.line_start}
              {pr.line_end > pr.line_start ? `-${pr.line_end}` : ''}
            </span>
            <SourceBadge source={pr.author_persona} />
            <span className="font-mono text-[10px] text-[#6e7681]">#{pr.id}</span>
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

  const isWatcherLive = Boolean(agentStatus?.watcher_connected)
  const hasVisibleOpenPrs = filteredItems.some((item) =>
    item.kind === 'issue' ? Boolean(item.openPr) : item.pr.status === 'open',
  )
  const showBatchProposalTools =
    statusFilter === 'pr_ready' || selectedOpenPrIds.length > 0

  return (
    <div data-threads-view="true" data-threads-list="true" className="flex h-full flex-col">
      {/* Ultra-clean 2-Row Linear / GitHub Issues Header */}
      <div
        data-discussions-header="true"
        className="space-y-2.5 border-b border-[var(--po-border)] bg-[var(--po-bg-surface)] px-5 py-3"
      >
        {/* Row 1: Calm Theme-Aligned Thread Tabs (left) + Distinct Applied History (right) */}
        <div
          data-discussions-row-1="true"
          className="flex items-center justify-between gap-2"
        >
          <div
            data-discussion-status-group="true"
            className="po-select-segmented inline-flex min-w-0 items-center rounded-lg p-0.5 text-[11px]"
          >
            {THREAD_STATUSES.map((st) => {
              const isActive = statusFilter === st.id
              return (
                <button
                  key={st.id}
                  type="button"
                  data-discussion-status-pill={st.id}
                  onClick={() => {
                    setStatusFilter(st.id)
                    setSelectedKeys(new Set())
                  }}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition ${
                    isActive ? 'po-select-seg-active' : 'po-select-seg-idle'
                  }`}
                >
                  <span>{st.label}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      isActive ? 'opacity-90' : 'text-[var(--po-text-faint)]'
                    }`}
                  >
                    {st.count}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {onCreateIssue && (
              <button
                type="button"
                data-new-discussion-btn="true"
                onClick={() => setNewDiscussionOpen(true)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[#47A141] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-[#3d8d38]"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span>{lang === 'en' ? 'New Discussion' : '新建讨论'}</span>
              </button>
            )}
            <button
              type="button"
              data-discussion-status-pill="applied"
              onClick={() => {
                setStatusFilter('applied')
                setSelectedKeys(new Set())
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                statusFilter === 'applied'
                  ? 'po-select-seg-active'
                  : 'border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]'
              }`}
            >
              <GitMerge className="h-3 w-3 shrink-0 opacity-80" />
              <span>{t('threads.statusAppliedHistory')}</span>
              <span
                className={`font-mono text-[10px] ${
                  statusFilter === 'applied' ? 'opacity-90' : 'text-[var(--po-text-faint)]'
                }`}
              >
                {statusCounts.applied}
              </span>
            </button>
          </div>
        </div>

        {/* Row 2: Single Sleek Search + Compact CustomSelect Dropdowns (ZERO wrapping, ZERO orphan pipes) */}
        <div
          data-discussions-row-2="true"
          className="flex items-center gap-2"
        >
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--po-text-muted)]" />
            <input
              type="text"
              data-discussions-search="true"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('threads.searchPlaceholder')}
              className="h-[28px] w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] pr-7 pl-8 text-xs text-[var(--po-text-primary)] placeholder-[var(--po-text-faint)] transition focus:border-[var(--po-accent)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-[var(--po-text-muted)] transition hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {statusFilter !== 'applied' && (
            <>
              <CustomSelect<ThreadSourceFilter>
                size="xs"
                value={sourceFilter}
                onChange={(next) => {
                  setSourceFilter(next)
                  if (next !== 'ai') setAiSubFilter('all')
                }}
                options={SOURCE_OPTIONS}
                menuMinWidth={128}
                ariaLabel={t('threads.sourceLabel')}
                dataTestId="discussions-source-select"
                className="shrink-0"
                buttonClassName="h-[28px]"
              />

              {sourceFilter === 'ai' && aiPersonaOptions.length > 1 && (
                <CustomSelect<string>
                  size="xs"
                  value={aiSubFilter}
                  onChange={setAiSubFilter}
                  options={aiPersonaOptions}
                  menuMinWidth={140}
                  ariaLabel={t('threads.personaLabel')}
                  dataTestId="discussions-persona-select"
                  className="shrink-0"
                  buttonClassName="h-[28px] max-w-[140px]"
                />
              )}

              <CustomSelect<'all' | IssueSeverity>
                size="xs"
                value={severityFilter}
                onChange={setSeverityFilter}
                options={SEVERITY_OPTIONS}
                menuMinWidth={112}
                ariaLabel={t('threads.severityLabel')}
                dataTestId="discussions-severity-select"
                className="shrink-0"
                buttonClassName="h-[28px]"
              />
            </>
          )}

          {hasSecondaryFilters && (
            <button
              type="button"
              data-discussions-reset-btn="true"
              onClick={resetSecondaryFilters}
              className="shrink-0 whitespace-nowrap rounded-md px-1.5 py-1 text-[11px] font-medium text-[var(--po-accent-text)] transition hover:bg-[var(--po-bg-hover)]"
            >
              {t('threads.resetFilters')}
            </button>
          )}
        </div>
      </div>

      {/* Discussions Body */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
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
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-current/30 bg-[var(--po-bg-surface)]/60 px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--po-bg-surface)] disabled:opacity-50"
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

        {/* Dedicated Applied Changes Feed (Applied PRs + Direct Change Receipts with Undo!) */}
        {statusFilter === 'applied' ? (
          filteredAppliedPrs.length === 0 && filteredDirectAppliedReceipts.length === 0 ? (
            <div
              data-threads-empty-state="true"
              className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-6 py-10 text-center"
            >
              <div className="flex flex-wrap items-center justify-center gap-2">
                <p className="text-xs font-semibold text-[var(--po-text-primary)]">
                  {query.trim() ? t('threads.emptyFilteredTitle') : t('threads.emptyApplied')}
                </p>
                {query.trim() && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--po-accent-text)] transition hover:bg-[var(--po-bg-hover)]"
                  >
                    {t('threads.resetFilters')}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div data-applied-history-feed="true" className="space-y-4">
              {filteredAppliedPrs.map((pr) => (
                <div key={pr.id} className="space-y-1.5">
                  <InlinePrCard
                    pr={pr}
                    repoId={repoId}
                    canEdit={canEdit}
                    onApplyPR={onApplyPR}
                    onRejectPR={onRejectPR}
                    onRevertPR={onRevertPR}
                    onSaveDistilledRule={onSaveDistilledRule}
                  />
                </div>
              ))}
              {filteredDirectAppliedReceipts.map((chg) => (
                <ChangeReceiptCard
                  key={chg.id}
                  change={chg}
                  repoId={repoId}
                  onRevert={onRevertChange}
                  onOpenPR={onOpenPR}
                />
              ))}
            </div>
          )
        ) : loading && issues.length === 0 && prs.length === 0 ? (
          <div className="py-16 text-center text-xs text-[var(--po-text-muted)]">
            {t('issues.loading')}
          </div>
        ) : filteredItems.length === 0 ? (
          (() => {
            const hasActiveFilters =
              sourceFilter !== 'all' ||
              aiSubFilter !== 'all' ||
              severityFilter !== 'all' ||
              statusFilter !== 'all' ||
              query.trim().length > 0
            const isFilteredEmpty = allItems.length > 0 && hasActiveFilters
            return (
              <div
                data-threads-empty-state="true"
                className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-6 py-10 text-center"
              >
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <p className="text-xs font-semibold text-[var(--po-text-primary)]">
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
                      className="rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--po-accent-text)] transition hover:bg-[var(--po-bg-hover)]"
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
          <div className="overflow-hidden rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)] shadow-sm">
            {/* GitHub Issues-style List Table Header with integrated Batch Proposal Actions */}
            <div
              data-discussions-table-header="true"
              className="flex min-h-[38px] flex-wrap items-center justify-between gap-2 border-b border-[var(--po-border)] bg-[var(--po-bg-subtle)] px-4 py-1.5 text-[11px] font-medium text-[var(--po-text-muted)]"
            >
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleSelectAll}
                  className="h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
                  aria-label="Select all visible discussions"
                />
                {selectedKeys.size > 0 ? (
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[var(--po-text-primary)]">
                      {t('pr.batchSelected', { n: selectedKeys.size })}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedKeys(new Set())}
                      className="text-[11px] font-medium text-[var(--po-text-muted)] transition hover:text-[var(--po-text-primary)]"
                    >
                      {t('pr.batchCancel')}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span>{t('issues.tableHeader')}</span>
                    <span className="font-mono text-[10px] text-[var(--po-text-faint)]">
                      {filteredItems.length}
                    </span>
                  </div>
                )}
              </div>

              {(showBatchProposalTools || selectedIssueIds.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {showBatchProposalTools && hasVisibleOpenPrs && (
                    <button
                      type="button"
                      data-discussions-select-nonconflicting="true"
                      onClick={handleSelectNonConflictingPrs}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] transition hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
                    >
                      {t('threads.batchSelectNonConflicting')}
                    </button>
                  )}

                  {selectedOpenPrIds.length > 0 && (
                    <>
                      <button
                        type="button"
                        data-discussions-batch-apply="true"
                        disabled={batchBusy !== null || selectedPrsHaveConflict}
                        title={selectedPrsHaveConflict ? t('pr.batchConflictTip') : undefined}
                        onClick={() => void handleBatchApply()}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {batchBusy === 'apply' ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <GitMerge className="h-3 w-3" />
                        )}
                        {t('threads.batchApplySelected', { n: selectedOpenPrIds.length })}
                      </button>
                      <button
                        type="button"
                        data-discussions-batch-dismiss="true"
                        disabled={batchBusy !== null}
                        onClick={() => void handleBatchDismiss()}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-300 transition hover:bg-red-500/20 disabled:opacity-45"
                      >
                        {batchBusy === 'dismiss' ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <XCircle className="h-3 w-3" />
                        )}
                        {t('threads.batchDismissSelected')}
                      </button>
                    </>
                  )}

                  {selectedIssueIds.length > 0 && selectedOpenPrIds.length === 0 && (
                    <button
                      type="button"
                      onClick={() => onGeneratePRPrompt(selectedIssueIds)}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm transition hover:bg-emerald-500"
                    >
                      <Sparkles className="h-3 w-3" />
                      {t('issues.bulkPrBtn', { n: selectedIssueIds.length })}
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="divide-y divide-[var(--po-border-muted)]">
              {filteredItems.map(renderCompactRow)}
            </div>
          </div>
        )}
      </div>

      {onCreateIssue && (
        <NewDiscussionModal
          open={newDiscussionOpen}
          repoId={repoId}
          sectionFiles={sectionFiles}
          onClose={() => setNewDiscussionOpen(false)}
          onSubmit={onCreateIssue}
        />
      )}
    </div>
  )
}
