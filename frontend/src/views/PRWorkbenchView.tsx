import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileCode2,
  FileSearch,
  GitMerge,
  GitPullRequest,
  History,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  ShieldAlert,
  Sparkles,
  Undo2,
  X,
  XCircle,
} from 'lucide-react'
import { api } from '../api/client'
import { PRStatusBadge, SourceBadge } from '../components/Badge'
import { ChangeReceiptCard } from '../components/ChangeReceiptCard'
import { CommentThread } from '../components/CommentThread'
import { ContextSnippetBox } from '../components/ContextSnippetBox'
import { CustomSelect } from '../components/CustomSelect'
import { DiffViewer } from '../components/DiffViewer'
import { MarkdownBody } from '../components/MarkdownBody'
import { useI18n } from '../i18n'
import type {
  AgentStatus,
  ChangeReceipt,
  CommentCountSummary,
  CreateRulePayload,
  FileContextResponse,
  HighlightBox,
  IssueSeverity,
  PRProposal,
  PRStatus,
  RuleCategory,
  RuleScope,
  StyleRule,
} from '../types'

interface PRWorkbenchViewProps {
  repoId: string
  prs: PRProposal[]
  changes: ChangeReceipt[]
  loading: boolean
  pdfPaneOpen?: boolean
  agentStatus: AgentStatus | null
  commentsByTarget: Record<string, CommentCountSummary>
  focusPrId?: string | null
  onClearFocusPr?: () => void
  onOpenPR: (prId: string) => void
  onCommentsMutated: () => void
  onAgentAnswered: (hasLinkedPr: boolean) => void
  onLinkedPrSeen?: (linkedPrIds: string[]) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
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
  onBatchApplyPRs: (prIds: string[], option?: 'plan_a' | 'plan_b') => Promise<void>
  onBatchDismissPRs: (prIds: string[]) => Promise<void>
  onRevertChange: (changeId: string) => Promise<void>
  onSaveDistilledRule: (payload: CreateRulePayload) => Promise<void>
  onGeneratePRPrompt: () => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
}

const PR_FILTERS: Array<{ id: 'all' | PRStatus; labelKey: string }> = [
  { id: 'open', labelKey: 'pr.filterOpen' },
  { id: 'applied', labelKey: 'pr.filterApplied' },
  { id: 'rejected', labelKey: 'pr.filterRejected' },
  { id: 'all', labelKey: 'pr.all' },
]

const STORAGE_PR_LIST_W_KEY = 'paperops_pr_list_w'
const STORAGE_PR_LIST_COLLAPSED_KEY = 'paperops_pr_list_collapsed'
const DEFAULT_PR_LIST_W = 272

function cleanPrCardTitle(raw: string): string {
  const s = (raw || '').trim()
  if (!s) return ''
  // Match leading "Plan A (" / "方案 A（" etc. with matching outer closing paren
  const parenMatch = s.match(/^(?:Plan\s*[A-Z]|方案\s*[A-Z])\s*([（(])([\s\S]+)$/)
  if (parenMatch) {
    const openParen = parenMatch[1]
    const closeParen = openParen === '（' ? '）' : ')'
    let rest = parenMatch[2].trim()
    if (rest.endsWith(closeParen)) {
      rest = rest.slice(0, -1).trim()
    }
    return rest || s
  }
  // Match leading "Plan A:" / "Plan A：" / "方案A：" / "Plan A —" / "Plan A -"
  const colonMatch = s.match(/^(?:Plan\s*[A-Z]|方案\s*[A-Z])\s*(?:[:：\-—–]+)\s*([\s\S]+)$/)
  if (colonMatch) {
    return colonMatch[1].trim() || s
  }
  return s
}

export function PRWorkbenchView({
  repoId,
  prs,
  changes,
  loading,
  agentStatus,
  commentsByTarget,
  focusPrId,
  onClearFocusPr,
  onOpenPR,
  onCommentsMutated,
  onAgentAnswered,
  onLinkedPrSeen,
  onToast,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onBatchApplyPRs,
  onBatchDismissPRs,
  onRevertChange,
  onSaveDistilledRule,
  onGeneratePRPrompt,
  onJumpToPdf,
}: PRWorkbenchViewProps) {
  const { lang, t } = useI18n()
  const [subTab, setSubTab] = useState<'proposals' | 'history'>('proposals')
  const [statusFilter, setStatusFilter] = useState<'all' | PRStatus>('open')
  const [selectedPrId, setSelectedPrId] = useState<string | null>(null)
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState<'apply' | 'dismiss' | null>(null)
  const [closingConflictId, setClosingConflictId] = useState<string | null>(null)
  const [activeOptionLabel, setActiveOptionLabel] = useState<string>('A')
  const [forceApply, setForceApply] = useState(false)
  const [editingBeforeApply, setEditingBeforeApply] = useState(false)
  const [editedText, setEditedText] = useState('')
  const [actionBusy, setActionBusy] = useState<'apply' | 'reject' | 'revert' | null>(null)

  // Resizable & collapsible PR Queue column
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [prListWidth, setPrListWidth] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_PR_LIST_W_KEY)
      if (raw) {
        const val = parseFloat(raw)
        if (Number.isFinite(val)) return Math.min(380, Math.max(180, val))
      }
    } catch {
      // ignore
    }
    return DEFAULT_PR_LIST_W
  })
  const [prListCollapsed, setPrListCollapsed] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_PR_LIST_COLLAPSED_KEY)
      return raw === '1' || raw === 'true'
    } catch {
      return false
    }
  })
  const [isDraggingPrList, setIsDraggingPrList] = useState(false)

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PR_LIST_W_KEY, String(Math.round(prListWidth)))
    } catch {
      // ignore
    }
  }, [prListWidth])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PR_LIST_COLLAPSED_KEY, prListCollapsed ? '1' : '0')
    } catch {
      // ignore
    }
  }, [prListCollapsed])

  useEffect(() => {
    if (!isDraggingPrList) return
    const handleMouseMove = (e: MouseEvent) => {
      const container = containerRef.current
      if (!container) return
      const rect = container.getBoundingClientRect()
      const next = Math.min(380, Math.max(180, e.clientX - rect.left))
      setPrListWidth(next)
    }
    const handleMouseUp = () => setIsDraggingPrList(false)
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [isDraggingPrList])

  // Surrounding Context state for selected PR
  const [prContext, setPrContext] = useState<FileContextResponse | null>(null)
  const [prContextLoading, setPrContextLoading] = useState(false)
  const [prContextError, setPrContextError] = useState<string | null>(null)
  const [showFullContext, setShowFullContext] = useState(false)

  // Reject Modal state
  const [rejectModalOpen, setRejectModalOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [distillRule, setDistillRule] = useState(true)

  // Distilled Rule Confirmation Card state
  const [proposedRule, setProposedRule] = useState<CreateRulePayload | null>(null)
  const [savingRule, setSavingRule] = useState(false)
  const [savedRuleSuccess, setSavedRuleSuccess] = useState(false)

  const filteredPrs = useMemo(() => {
    if (statusFilter === 'all') return prs
    return prs.filter((p) => p.status === statusFilter)
  }, [prs, statusFilter])

  // Compute overlap map across open PRs (prefers server overlapping_pr_ids, falls back to range check)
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

  // Group visible PRs by file (alphabetical) & sort inside each file by line_start ascending
  const groupedFilteredPrs = useMemo(() => {
    const map = new Map<string, PRProposal[]>()
    for (const pr of filteredPrs) {
      const arr = map.get(pr.file) ?? []
      arr.push(pr)
      map.set(pr.file, arr)
    }
    return Array.from(map.entries())
      .sort(([fileA], [fileB]) => fileA.localeCompare(fileB))
      .map(([file, items]) => ({
        file,
        items: [...items].sort((a, b) => {
          if (a.line_start !== b.line_start) return a.line_start - b.line_start
          if (a.line_end !== b.line_end) return a.line_end - b.line_end
          return b.created_at.localeCompare(a.created_at)
        }),
      }))
  }, [filteredPrs])

  // Keep batch selection pruned to currently open PRs
  useEffect(() => {
    const openSet = new Set(prs.filter((p) => p.status === 'open').map((p) => p.id))
    setSelectedBatchIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set<string>()
      let changed = false
      for (const id of prev) {
        if (openSet.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [prs])

  // Clear batch selection on repo change
  useEffect(() => {
    setSelectedBatchIds(new Set())
  }, [repoId])

  // Detect whether selectedBatchIds contains any mutually overlapping PRs
  const selectionHasConflict = useMemo(() => {
    if (selectedBatchIds.size < 2) return false
    for (const id of selectedBatchIds) {
      const conflicts = overlapsByPrId.get(id) ?? []
      if (conflicts.some((cid) => selectedBatchIds.has(cid))) {
        return true
      }
    }
    return false
  }, [selectedBatchIds, overlapsByPrId])

  const toggleBatchSelect = (prId: string) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev)
      if (next.has(prId)) next.delete(prId)
      else next.add(prId)
      return next
    })
  }

  const handleSelectNonConflicting = () => {
    const openByFile = new Map<string, PRProposal[]>()
    for (const pr of prs) {
      if (pr.status !== 'open') continue
      const arr = openByFile.get(pr.file) ?? []
      arr.push(pr)
      openByFile.set(pr.file, arr)
    }
    const chosen = new Set<string>()
    for (const items of openByFile.values()) {
      // Sort by newest first so among overlapping PRs we keep the latest proposal
      const sorted = [...items].sort((a, b) => b.created_at.localeCompare(a.created_at))
      const accepted: PRProposal[] = []
      for (const cand of sorted) {
        const overlapsExisting = accepted.some(
          (a) => cand.line_start <= a.line_end && a.line_start <= cand.line_end,
        )
        if (!overlapsExisting) {
          accepted.push(cand)
          chosen.add(cand.id)
        }
      }
    }
    setSelectedBatchIds(chosen)
  }

  const handleBatchApplyClick = async () => {
    if (selectedBatchIds.size === 0 || selectionHasConflict || batchBusy) return
    setBatchBusy('apply')
    try {
      await onBatchApplyPRs(Array.from(selectedBatchIds), 'plan_a')
      setSelectedBatchIds(new Set())
    } finally {
      setBatchBusy(null)
    }
  }

  const handleBatchDismissClick = async () => {
    if (selectedBatchIds.size === 0 || batchBusy) return
    setBatchBusy('dismiss')
    try {
      await onBatchDismissPRs(Array.from(selectedBatchIds))
      setSelectedBatchIds(new Set())
    } finally {
      setBatchBusy(null)
    }
  }

  const handleCloseConflictPr = async (conflictId: string) => {
    setClosingConflictId(conflictId)
    try {
      await onBatchDismissPRs([conflictId])
    } finally {
      setClosingConflictId(null)
    }
  }

  // Close Reject modal on Escape
  useEffect(() => {
    if (!rejectModalOpen) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setRejectModalOpen(false)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [rejectModalOpen])

  // Focus specific PR when jumped from a comment's linked_pr_id
  useEffect(() => {
    if (!focusPrId) return
    const target = prs.find((p) => p.id === focusPrId)
    if (target) {
      setSubTab('proposals')
      if (target.status !== 'open') {
        setStatusFilter('all')
      }
      setSelectedPrId(target.id)
      onClearFocusPr?.()
    }
  }, [focusPrId, onClearFocusPr, prs])

  // Select first PR automatically if current selection is missing
  useEffect(() => {
    if (filteredPrs.length === 0) {
      setSelectedPrId(null)
      return
    }
    if (!selectedPrId || !filteredPrs.some((p) => p.id === selectedPrId)) {
      const openFirst = filteredPrs.find((p) => p.status === 'open') ?? filteredPrs[0]
      setSelectedPrId(openFirst.id)
    }
  }, [filteredPrs, selectedPrId])

  const selectedPr = useMemo(
    () => prs.find((p) => p.id === selectedPrId) ?? null,
    [prs, selectedPrId],
  )

  // Sync option selection & reset guard checkbox when switching PR
  useEffect(() => {
    if (!selectedPr) return
    const defaultLabel = selectedPr.selected_option || selectedPr.options[0]?.label || 'A'
    setActiveOptionLabel(defaultLabel)
    setForceApply(false)
    setEditingBeforeApply(false)
    setEditedText('')
  }, [selectedPr?.id, selectedPr?.selected_option])

  // Fetch ±4-line context & auto-jump PDF page whenever selected PR changes
  useEffect(() => {
    if (!selectedPr || !repoId) {
      setPrContext(null)
      setPrContextError(null)
      return
    }
    let cancelled = false
    setPrContextLoading(true)
    setPrContextError(null)

    api
      .getFileContext(repoId, selectedPr.file, selectedPr.line_start, selectedPr.line_end, 4)
      .then((ctx) => {
        if (cancelled) return
        setPrContext(ctx)
        const boxes = ctx.highlight_boxes ?? []
        const targetPage = boxes[0]?.page ?? ctx.estimated_page
        if (targetPage != null) {
          onJumpToPdf(targetPage, {
            openPane: false,
            label: `${selectedPr.file}:${selectedPr.line_start}`,
            highlightBoxes: boxes,
          })
        }
      })
      .catch((err) => {
        if (cancelled) return
        setPrContext(null)
        setPrContextError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to load context'
            : '读取上下文失败',
      )
      })
      .finally(() => {
        if (!cancelled) setPrContextLoading(false)
      })

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId, selectedPr?.id])

  const activeOption = useMemo(() => {
    if (!selectedPr || selectedPr.options.length === 0) return null
    return selectedPr.options.find((o) => o.label === activeOptionLabel) ?? selectedPr.options[0]
  }, [selectedPr, activeOptionLabel])

  const counts: Record<'all' | PRStatus, number> = useMemo(
    () => ({
      open: prs.filter((p) => p.status === 'open').length,
      applied: prs.filter((p) => p.status === 'applied').length,
      rejected: prs.filter((p) => p.status === 'rejected').length,
      reverted: prs.filter((p) => p.status === 'reverted').length,
      all: prs.length,
    }),
    [prs],
  )

  const handleApply = async (overrideText?: string) => {
    if (!selectedPr || !activeOption) return
    setActionBusy('apply')
    try {
      await onApplyPR(selectedPr.id, activeOption.label, forceApply, overrideText)
      setEditingBeforeApply(false)
    } finally {
      setActionBusy(null)
    }
  }

  const handleRevert = async () => {
    if (!selectedPr) return
    setActionBusy('revert')
    try {
      await onRevertPR(selectedPr.id)
    } finally {
      setActionBusy(null)
    }
  }

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedPr || !rejectReason.trim()) return
    setActionBusy('reject')
    try {
      const distilled = await onRejectPR(selectedPr.id, rejectReason.trim(), distillRule)
      setRejectModalOpen(false)
      setRejectReason('')
      if (distilled) {
        setProposedRule({
          scope: distilled.scope || 'personal',
          category: distilled.category || 'custom',
          pattern: distilled.pattern || '',
          description: distilled.description || rejectReason.trim(),
          severity: distilled.severity || 'style',
          enabled: true,
          source_note: distilled.source_note || `Distilled from rejected PR ${selectedPr.id}`,
        })
        setSavedRuleSuccess(false)
      }
    } finally {
      setActionBusy(null)
    }
  }

  const handleConfirmSaveRule = async () => {
    if (!proposedRule) return
    setSavingRule(true)
    try {
      await onSaveDistilledRule(proposedRule)
      setSavedRuleSuccess(true)
      setTimeout(() => {
        setProposedRule(null)
        setSavedRuleSuccess(false)
      }, 1800)
    } finally {
      setSavingRule(false)
    }
  }

  const protectedPct = selectedPr ? Math.round((selectedPr.protected_ratio || 0) * 100) : 0
  const showGuardBanner =
    selectedPr && (selectedPr.guard_blocked || selectedPr.protected_lines_hit > 0)

  const handleLocateChangeFile = async (file: string) => {
    try {
      const ctx = await api.getFileContext(repoId, file, 1, 1, 2)
      const boxes = ctx.highlight_boxes ?? []
      onJumpToPdf(boxes[0]?.page ?? ctx.estimated_page ?? 1, {
        openPane: true,
        label: file,
        highlightBoxes: boxes,
      })
    } catch {
      onJumpToPdf(null, { openPane: true, label: file })
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Sleek 2-Pill Sub-Tab Bar: Proposals vs Applied History */}
      <div className="flex items-center justify-between gap-3 border-b border-[#262c36] bg-[#141922] px-4 py-2">
        <div className="flex items-center rounded-lg border border-[#30363d] bg-[#0d1117] p-0.5 text-xs">
          <button
            type="button"
            data-changes-subtab="proposals"
            onClick={() => setSubTab('proposals')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
              subTab === 'proposals'
                ? 'bg-sky-600/25 text-sky-200 ring-1 ring-sky-500/45'
                : 'text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <GitPullRequest className="h-3.5 w-3.5" />
            {t('changes.tabProposals')}
            <span className="rounded-full bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              {counts.open}
            </span>
          </button>
          <button
            type="button"
            data-changes-subtab="history"
            onClick={() => setSubTab('history')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
              subTab === 'history'
                ? 'bg-teal-600/25 text-teal-200 ring-1 ring-teal-500/45'
                : 'text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            {t('changes.tabHistory')}
            <span className="rounded-full bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              {changes.length}
            </span>
          </button>
        </div>
      </div>

      {subTab === 'history' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {changes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 py-14 text-center text-xs text-[#8b949e]">
              {t('changes.emptyHistory')}
            </div>
          ) : (
            <div className="space-y-3">
              {changes.map((chg) => (
                <ChangeReceiptCard
                  key={chg.id}
                  change={chg}
                  repoId={repoId}
                  onRevert={onRevertChange}
                  onOpenPR={(prId) => {
                    setSubTab('proposals')
                    onOpenPR(prId)
                  }}
                  onLocateFile={(file) => void handleLocateChangeFile(file)}
                />
              ))}
            </div>
          )}
        </div>
      ) : (
      <div
        ref={containerRef}
        className={`flex min-h-0 flex-1 ${isDraggingPrList ? 'cursor-col-resize select-none' : ''}`}
      >
      {/* Left PR Queue Column (Resizable 180-380px or Collapsible) */}
      {!prListCollapsed && (
        <>
          <div
            data-pr-queue="true"
            style={{ width: `${prListWidth}px` }}
            className="flex shrink-0 flex-col border-r border-[#262c36] bg-[#11151c]"
          >
            <div className="border-b border-[#262c36] px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[#e6edf3]">
                  <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate">{t('pr.queueTitle')}</span>
                </h3>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="text-[11px] text-[#8b949e]">
                    {t('pr.count', { n: prs.length })}
                  </span>
                  <button
                    type="button"
                    data-pr-list-toggle="true"
                    onClick={() => setPrListCollapsed(true)}
                    title={lang === 'en' ? 'Collapse PR list' : '收起 PR 列表'}
                    className="rounded p-1 text-[#8b949e] transition hover:bg-[#21262d] hover:text-[#e6edf3]"
                  >
                    <PanelLeftClose className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-2 flex items-center gap-0.5 rounded-lg border border-[#262c36] bg-[#0d1117] p-0.5 text-[11px]">
                {PR_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    data-pr-filter={f.id}
                    data-active={statusFilter === f.id ? 'true' : 'false'}
                    onClick={() => setStatusFilter(f.id)}
                    className={`flex-1 whitespace-nowrap rounded-md px-1.5 py-1 font-medium transition ${
                      statusFilter === f.id
                        ? 'bg-[#21262d] text-[#e6edf3]'
                        : 'text-[#8b949e] hover:text-[#e6edf3]'
                    }`}
                  >
                    {t(f.labelKey)}
                    <span className="ml-0.5 text-[10px] text-[#6e7681]">{counts[f.id]}</span>
                  </button>
                ))}
              </div>

              {counts.open >= 2 && (statusFilter === 'open' || statusFilter === 'all') && (
                <div className="mt-2 flex items-center justify-between text-[11px]">
                  <button
                    type="button"
                    data-pr-select-non-conflicting="true"
                    onClick={handleSelectNonConflicting}
                    className="font-medium text-sky-400 hover:text-sky-300"
                  >
                    {t('pr.selectNonConflicting')}
                  </button>
                  {selectedBatchIds.size > 0 && (
                    <span className="text-[10px] text-[#8b949e]">
                      {t('pr.batchSelected', { n: selectedBatchIds.size })}
                    </span>
                  )}
                </div>
              )}
            </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading && prs.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#8b949e]">{t('pr.loading')}</div>
          ) : groupedFilteredPrs.length === 0 ? (
            <div className="p-6 text-center">
              <p className="text-xs font-medium text-[#c9d1d9]">{t('pr.empty')}</p>
              <p className="mt-1 text-[11px] text-[#8b949e]">{t('pr.emptyDesc')}</p>
              <button
                type="button"
                onClick={onGeneratePRPrompt}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t('pr.genPrompt')}
              </button>
            </div>
          ) : (
            groupedFilteredPrs.map((group) => (
              <div key={group.file} data-pr-file-group={group.file}>
                {/* Sticky File Group Header */}
                <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-y border-[#262c36] bg-[#141a22]/95 px-3 py-1.5 backdrop-blur">
                  <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-semibold text-[#c9d1d9]">
                    <FileCode2 className="h-3 w-3 shrink-0 text-sky-400/80" />
                    <span className="truncate" title={group.file}>
                      {group.file}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-[#21262d] px-1.5 py-0.2 font-mono text-[10px] font-semibold text-[#8b949e]">
                    {group.items.length}
                  </span>
                </div>

                <div className="divide-y divide-[#21262d]">
                  {group.items.map((pr) => {
                    const active = pr.id === selectedPrId
                    const rawTitle = pr.options[0]?.title || `Minimal-diff edit in ${pr.file}`
                    const cleanTitle = cleanPrCardTitle(rawTitle)
                    const commentMeta = commentsByTarget[pr.id]
                    const overlaps = pr.status === 'open' ? (overlapsByPrId.get(pr.id) ?? []) : []
                    const isChecked = selectedBatchIds.has(pr.id)
                    const lineRange =
                      pr.line_end > pr.line_start
                        ? `L${pr.line_start}–L${pr.line_end}`
                        : `L${pr.line_start}`

                    return (
                      <div
                        key={pr.id}
                        data-pr-card={pr.id}
                        onClick={() => setSelectedPrId(pr.id)}
                        className={`flex cursor-pointer items-start gap-2 px-3 py-2.5 text-left transition ${
                          active
                            ? 'border-l-2 border-l-sky-400 bg-[#1c2330]'
                            : 'border-l-2 border-l-transparent hover:bg-[#161b22]'
                        }`}
                      >
                        {pr.status === 'open' && (
                          <input
                            type="checkbox"
                            data-pr-checkbox={pr.id}
                            checked={isChecked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleBatchSelect(pr.id)}
                            aria-label={`Select PR ${pr.id}`}
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
                          />
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="line-clamp-2 text-xs font-semibold leading-snug text-[#e6edf3]">
                              {cleanTitle}
                            </span>
                            {statusFilter !== 'open' && <PRStatusBadge status={pr.status} />}
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="shrink-0 whitespace-nowrap rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
                              {lineRange}
                            </span>
                            <SourceBadge source={pr.author_persona} />
                            {overlaps.length > 0 && (
                              <span
                                data-pr-overlap-badge="true"
                                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200"
                              >
                                <AlertTriangle className="h-2.5 w-2.5 shrink-0 text-amber-300" />
                                {t('pr.overlapTag')}
                              </span>
                            )}
                            {pr.guard_blocked && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
                                {t('pr.protectedTag')}
                              </span>
                            )}
                            {commentMeta && commentMeta.total > 0 && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-[#30363d] bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
                                <MessageSquare className="h-2.5 w-2.5 text-sky-400" />
                                {commentMeta.total}
                              </span>
                            )}
                            {commentMeta && commentMeta.pending > 0 && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                                <Clock className="h-2.5 w-2.5 animate-pulse" />
                                {t('issues.pendingReply')}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Pinned Batch Action Bar */}
        {selectedBatchIds.size > 0 && (
          <div
            data-pr-batch-bar="true"
            className="space-y-1.5 border-t border-sky-500/35 bg-[#121a26] px-3 py-2.5"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-sky-200">
                {t('pr.batchSelected', { n: selectedBatchIds.size })}
              </span>
              <button
                type="button"
                onClick={() => setSelectedBatchIds(new Set())}
                className="text-[#8b949e] hover:text-[#e6edf3]"
              >
                {t('pr.batchCancel')}
              </button>
            </div>
            {selectionHasConflict && (
              <div className="text-[10px] text-amber-300">{t('pr.batchConflictTip')}</div>
            )}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-pr-batch-apply="true"
                disabled={batchBusy !== null || selectionHasConflict}
                title={selectionHasConflict ? t('pr.batchConflictTip') : t('pr.batchApply')}
                onClick={() => void handleBatchApplyClick()}
                className="inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-emerald-900/40 disabled:text-emerald-300/50"
              >
                {batchBusy === 'apply' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <GitMerge className="h-3 w-3" />
                )}
                {t('pr.batchApply')}
              </button>
              <button
                type="button"
                data-pr-batch-dismiss="true"
                disabled={batchBusy !== null}
                onClick={() => void handleBatchDismissClick()}
                className="inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-50"
              >
                {batchBusy === 'dismiss' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <XCircle className="h-3 w-3" />
                )}
                {t('pr.batchDismiss')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* PR Queue ↔ PR Detail Draggable Resize Handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize PR queue"
        data-resize-handle="pr-list"
        title={lang === 'en' ? 'Drag to resize (double-click to reset)' : '拖动调整列表宽度（双击重置）'}
        onMouseDown={(e) => {
          e.preventDefault()
          setIsDraggingPrList(true)
        }}
        onDoubleClick={() => setPrListWidth(DEFAULT_PR_LIST_W)}
        className={`group relative w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-sky-500/50 ${
          isDraggingPrList ? 'bg-sky-500' : ''
        }`}
      >
        <div className="pointer-events-none absolute top-1/2 left-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent transition-colors group-hover:bg-sky-300/80" />
      </div>
        </>
      )}

      {/* Right Diff & Decision Studio */}
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-[#0d1117]">
        {prListCollapsed && (
          <div className="flex items-center justify-between border-b border-[#262c36] bg-[#161b22]/70 px-4 py-1.5">
            <button
              type="button"
              data-pr-list-toggle="true"
              onClick={() => setPrListCollapsed(false)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-200"
            >
              <PanelLeftOpen className="h-3.5 w-3.5 text-sky-400" />
              {lang === 'en' ? `Show PR Queue (${prs.length})` : `展开 PR 列表 (${prs.length})`}
            </button>
            {selectedPr && (
              <span className="truncate font-mono text-[11px] text-[#8b949e]">
                {selectedPr.file}:{selectedPr.line_start}
              </span>
            )}
          </div>
        )}
        {/* Distilled Rule 1-Click Confirmation Card */}
        {proposedRule && (
          <div className="mx-5 mt-5 rounded-xl border border-sky-500/45 bg-gradient-to-br from-sky-950/60 via-[#161b22] to-[#161b22] p-4 shadow-lg">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300">
                  <BookmarkPlus className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="text-xs font-semibold text-sky-200">
                    {lang === 'en'
                      ? 'Style rule drafted from your rejection — confirm to save permanently'
                      : '已从你的拒绝理由提炼出风格规则 — 确认后永久生效'}
                  </h4>
                  <p className="text-[11px] text-[#8b949e]">
                    {lang === 'en'
                      ? 'Future reviews and static checks will automatically enforce this preference.'
                      : '后续审稿与静态检查将自动遵守此规则，避免同类修改反复出现。'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setProposedRule(null)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-[10px] text-[#8b949e]">
                  {t('rules.fieldScope')}
                </label>
                <CustomSelect<RuleScope>
                  value={proposedRule.scope}
                  onChange={(val) => setProposedRule({ ...proposedRule, scope: val })}
                  options={[
                    { value: 'personal', label: t('rules.scopePersonal') },
                    { value: 'advisor', label: t('rules.scopeAdvisor') },
                    { value: 'builtin', label: t('rules.scopeBuiltin') },
                  ]}
                  size="sm"
                  className="w-full"
                  dataTestId="pr-rule-scope-select"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#8b949e]">
                  {t('rules.fieldCategory')}
                </label>
                <CustomSelect<RuleCategory>
                  value={proposedRule.category}
                  onChange={(val) => setProposedRule({ ...proposedRule, category: val })}
                  options={[
                    { value: 'banned_term', label: t('rules.catBannedTerm') },
                    { value: 'punctuation', label: t('rules.catPunctuation') },
                    { value: 'structure', label: t('rules.catStructure') },
                    { value: 'claim', label: t('rules.catClaim') },
                    { value: 'figure', label: t('rules.catFigure') },
                    { value: 'custom', label: t('rules.catCustom') },
                  ]}
                  size="sm"
                  className="w-full"
                  dataTestId="pr-rule-category-select"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#8b949e]">
                  {t('rules.fieldSeverity')}
                </label>
                <CustomSelect<IssueSeverity>
                  value={proposedRule.severity}
                  onChange={(val) => setProposedRule({ ...proposedRule, severity: val })}
                  options={[
                    { value: 'style', label: 'Style' },
                    { value: 'minor', label: 'Minor' },
                    { value: 'major', label: 'Major' },
                    { value: 'critical', label: 'Critical' },
                  ]}
                  size="sm"
                  className="w-full"
                  dataTestId="pr-rule-severity-select"
                />
              </div>
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-2.5 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-[10px] text-[#8b949e]">
                  {t('rules.fieldPattern')}
                </label>
                <input
                  type="text"
                  value={proposedRule.pattern}
                  onChange={(e) => setProposedRule({ ...proposedRule, pattern: e.target.value })}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 font-mono text-xs text-[#e6edf3]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#8b949e]">
                  {t('rules.fieldDesc')}
                </label>
                <input
                  type="text"
                  value={proposedRule.description}
                  onChange={(e) =>
                    setProposedRule({ ...proposedRule, description: e.target.value })
                  }
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3]"
                />
              </div>
            </div>

            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setProposedRule(null)}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs text-[#8b949e] hover:text-[#e6edf3]"
              >
                {lang === 'en' ? 'Discard' : '放弃'}
              </button>
              <button
                type="button"
                disabled={savingRule || savedRuleSuccess}
                onClick={() => void handleConfirmSaveRule()}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-70"
              >
                {savedRuleSuccess ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    {lang === 'en' ? 'Saved to Rules' : '已保存到规则库'}
                  </>
                ) : savingRule ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('rules.saving')}
                  </>
                ) : (
                  <>
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    {lang === 'en' ? 'Save as Rule' : '沉淀为新规则'}
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {!selectedPr ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
            <GitPullRequest className="h-9 w-9 text-[#30363d]" />
            <p className="text-sm font-medium text-[#c9d1d9]">{t('pr.selectPrompt')}</p>
            <p className="max-w-md text-xs text-[#8b949e]">{t('pr.selectDesc')}</p>
          </div>
        ) : (
          <div className="space-y-4 p-5">
            {/* PR Header & Decision Bar */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#262c36] pb-4">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <PRStatusBadge status={selectedPr.status} />
                  <SourceBadge source={selectedPr.author_persona} />
                  <span className="font-mono text-xs text-[#8b949e]">PR #{selectedPr.id}</span>
                  {selectedPr.issue_id && (
                    <span className="rounded bg-[#161b22] px-1.5 py-0.5 font-mono text-[11px] text-[#8b949e]">
                      Issue: {selectedPr.issue_id}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      onJumpToPdf(
                        prContext?.highlight_boxes?.[0]?.page ?? prContext?.estimated_page ?? null,
                        {
                          openPane: true,
                          label: `${selectedPr.file}:${selectedPr.line_start}`,
                          highlightBoxes: prContext?.highlight_boxes ?? [],
                        },
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-purple-500/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-medium text-purple-200 hover:bg-purple-500/25"
                  >
                    <FileSearch className="h-3 w-3" />
                    {prContext?.estimated_page != null
                      ? t('pr.locatePdfPage', { p: prContext.estimated_page })
                      : t('overview.locatePdf')}
                  </button>
                </div>
                <h2 className="text-base font-semibold text-[#e6edf3]">
                  {activeOption?.title ||
                (lang === 'en' ? `Edit ${selectedPr.file}` : `修改 ${selectedPr.file}`)}
                </h2>
                {activeOption?.summary && (
                  <MarkdownBody
                    content={activeOption.summary}
                    repoId={repoId}
                    compact
                    className="text-[#8b949e]"
                  />
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {selectedPr.status === 'open' && (
                  <>
                    <button
                      type="button"
                      disabled={actionBusy !== null}
                      onClick={() => setRejectModalOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      {t('pr.rejectDistill')}
                    </button>

                    <button
                      type="button"
                      data-pr-edit-apply-btn="true"
                      disabled={actionBusy !== null || !activeOption}
                      onClick={() => {
                        if (editingBeforeApply) {
                          setEditingBeforeApply(false)
                        } else if (activeOption) {
                          setEditedText(activeOption.proposed_text)
                          setEditingBeforeApply(true)
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/12 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/22 disabled:opacity-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      {t('pr.editApply')}
                    </button>

                    <button
                      type="button"
                      disabled={
                        actionBusy !== null ||
                        !activeOption ||
                        (selectedPr.guard_blocked && !forceApply)
                      }
                      onClick={() => void handleApply()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-emerald-900/40 disabled:text-emerald-300/50"
                    >
                      {actionBusy === 'apply' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <GitMerge className="h-3.5 w-3.5" />
                      )}
                      {t('pr.approveApply')} {activeOption ? `(Plan ${activeOption.label})` : ''}
                    </button>
                  </>
                )}

                {selectedPr.status === 'applied' && (
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() => void handleRevert()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/45 bg-amber-500/15 px-3.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    {actionBusy === 'revert' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Undo2 className="h-3.5 w-3.5" />
                    )}
                    {t('pr.undoRevert')}
                  </button>
                )}

                {selectedPr.status === 'reverted' && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#161b22] px-3 py-1.5 text-xs text-[#8b949e]">
                    <Undo2 className="h-3.5 w-3.5" />
                    {t('pr.reverted')}
                  </span>
                )}
              </div>
            </div>

            {/* Overlap Conflict Notice (open PRs overlapping same-file lines) */}
            {selectedPr.status === 'open' &&
              (overlapsByPrId.get(selectedPr.id)?.length ?? 0) > 0 && (
                <div
                  data-pr-overlap-banner="true"
                  className="space-y-2 rounded-lg border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-100"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-amber-200">
                        {t('pr.overlapBannerTitle')}
                      </div>
                      <p className="mt-0.5 text-[11px] text-amber-100/80">
                        {t('pr.overlapBannerDesc')}
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    {(overlapsByPrId.get(selectedPr.id) ?? []).map((cid) => {
                      const other = prs.find((p) => p.id === cid)
                      const otherTitle = other
                        ? cleanPrCardTitle(other.options[0]?.title || other.file)
                        : cid
                      return (
                        <div
                          key={cid}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-[#0d1117]/75 px-3 py-2 text-[11px]"
                        >
                          <div className="flex min-w-[180px] flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="shrink-0 whitespace-nowrap font-mono font-semibold text-amber-300">
                              #{cid}
                            </span>
                            {other && (
                              <span className="shrink-0 whitespace-nowrap rounded bg-[#161b22] px-1.5 py-0.2 font-mono text-[10px] text-[#c9d1d9]">
                                L{other.line_start}–L{other.line_end}
                              </span>
                            )}
                            <span className="min-w-0 truncate text-[#9da7b3]">{otherTitle}</span>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setSelectedPrId(cid)}
                              className="shrink-0 whitespace-nowrap rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/25"
                            >
                              {t('pr.viewConflictPr')}
                            </button>
                            <button
                              type="button"
                              disabled={closingConflictId === cid}
                              onClick={() => void handleCloseConflictPr(cid)}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-medium text-red-200 hover:bg-red-500/25 disabled:opacity-50"
                            >
                              {closingConflictId === cid && (
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              )}
                              {t('pr.closeConflictPr')}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

            {/* Rejected Reason Notice */}
            {selectedPr.status === 'rejected' && selectedPr.reject_reason && (
              <div className="flex items-start gap-2.5 rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-3 text-xs text-red-200">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <div>
                  <span className="font-semibold">
                    {lang === 'en' ? 'Rejection Reason: ' : '拒绝理由：'}
                  </span>
                  {selectedPr.reject_reason}
                </div>
              </div>
            )}

            {/* Applied Confirmation Notice */}
            {selectedPr.status === 'applied' && (
              <div className="flex items-start gap-2.5 rounded-lg border border-purple-500/35 bg-purple-500/10 px-4 py-2.5 text-xs text-purple-200">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-purple-400" />
                <p className="min-w-0 flex-1 leading-relaxed">
                  {lang === 'en' ? (
                    <>
                      Applied Plan {selectedPr.selected_option} to
                      <code className="mx-1 rounded bg-purple-500/20 px-1.5 py-0.5 font-mono whitespace-nowrap text-purple-100">
                        {selectedPr.file}
                      </code>
                      . Use Undo in the top-right to cleanly revert this hunk without touching
                      other edits.
                    </>
                  ) : (
                    <>
                      已将 Plan {selectedPr.selected_option} 应用到
                      <code className="mx-1 rounded bg-purple-500/20 px-1.5 py-0.5 font-mono whitespace-nowrap text-purple-100">
                        {selectedPr.file}
                      </code>
                      ，可随时点击右上角 Undo 精确撤销本次改动（不影响同文件其他手改）。
                    </>
                  )}
                </p>
              </div>
            )}

            {/* Advisor Protected-Lines (git blame) Warning Banner */}
            {showGuardBanner && (
              <div
                className={`rounded-xl border p-4 ${
                  selectedPr.guard_blocked
                    ? 'border-amber-500/55 bg-amber-500/10'
                    : 'border-amber-500/30 bg-amber-500/5'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 rounded-lg bg-amber-500/20 p-1.5 text-amber-300">
                      <ShieldAlert className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-amber-200">
                        <span>{t('pr.protectedBannerTitle')}</span>
                        <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-[11px] text-amber-200">
                          {t('pr.protectedHit', {
                            lines: selectedPr.protected_lines_hit,
                            pct: protectedPct,
                          })}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-amber-200/80">
                        {selectedPr.guard_blocked
                          ? lang === 'en'
                            ? 'This patch modifies substantial prose authored by a protected advisor/co-author. Apply is locked to prevent accidental overwrite.'
                            : '此修改触及较多受保护作者（导师/合作者）的已定稿段落，系统已自动锁定 Apply 按钮以防误覆盖核心表述。'
                          : lang === 'en'
                            ? 'This patch touches protected author lines. Inspect the diff carefully before applying.'
                            : '此修改触及少量受保护作者的文本行，请仔细核对 Diff 确认语义未被破坏。'}
                      </p>
                    </div>
                  </div>

                  {/* Protected Ratio mini bar */}
                  <div className="w-36 shrink-0">
                    <div className="mb-1 flex justify-between text-[10px] text-amber-300">
                      <span>{lang === 'en' ? 'Protected ratio' : '受保护行占比'}</span>
                      <span className="font-mono">{protectedPct}%</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[#0d1117]">
                      <div
                        className={`h-full rounded-full ${
                          selectedPr.guard_blocked ? 'bg-amber-400' : 'bg-amber-500/70'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(4, protectedPct))}%` }}
                      />
                    </div>
                  </div>
                </div>

                {selectedPr.guard_blocked && selectedPr.status === 'open' && (
                  <label className="mt-3 flex cursor-pointer items-center gap-2 border-t border-amber-500/25 pt-2.5 text-xs font-medium text-amber-100">
                    <input
                      type="checkbox"
                      checked={forceApply}
                      onChange={(e) => setForceApply(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-amber-500/50 bg-[#0d1117] accent-amber-500"
                    />
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                    {t('pr.protectedForce')}
                  </label>
                )}
              </div>
            )}

            {/* Plan A / Plan B Option Switcher */}
            {selectedPr.options.length > 1 && (
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {selectedPr.options.map((opt) => {
                  const active = opt.label === activeOption?.label
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setActiveOptionLabel(opt.label)}
                      className={`rounded-xl border p-3.5 text-left transition ${
                        active
                          ? 'border-sky-500/70 bg-sky-500/10 ring-1 ring-sky-500/30'
                          : 'border-[#262c36] bg-[#161b22] hover:border-[#3c4452]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                            active ? 'bg-sky-500 text-white' : 'bg-[#21262d] text-[#8b949e]'
                          }`}
                        >
                          Plan {opt.label}
                        </span>
                        {active && (
                          <span className="text-[11px] font-medium text-sky-300">
                            {t('pr.activePlan')}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 text-xs font-semibold text-[#e6edf3]">{opt.title}</div>
                      {opt.summary && (
                        <div className="mt-1 line-clamp-3 text-[11px] leading-relaxed text-[#8b949e]">
                          <MarkdownBody
                            content={opt.summary}
                            compact
                            className="text-[11px] text-[#8b949e]"
                          />
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>
            )}

            {/* Inline Edit & Apply Panel */}
            {editingBeforeApply && selectedPr.status === 'open' && activeOption && (
              <div
                data-pr-edit-apply-panel="true"
                className="space-y-2.5 rounded-xl border border-sky-500/45 bg-[var(--po-bg-surface)] p-4"
              >
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--po-text-primary)]">
                  <span>
                    {t('pr.editApply')} (Plan {activeOption.label})
                  </span>
                  <span className="font-mono text-[11px] font-normal text-[var(--po-text-muted)]">
                    {selectedPr.file}:L{selectedPr.line_start}–L{selectedPr.line_end}
                  </span>
                </div>
                <textarea
                  data-pr-edit-apply-textarea="true"
                  rows={Math.min(14, Math.max(5, editedText.split('\n').length + 1))}
                  value={editedText}
                  onChange={(e) => setEditedText(e.target.value)}
                  className="w-full resize-y rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 font-mono text-xs leading-relaxed text-[var(--po-text-primary)] focus:border-sky-500 focus:outline-none"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingBeforeApply(false)}
                    className="rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
                  >
                    {lang === 'en' ? 'Cancel' : '取消'}
                  </button>
                  <button
                    type="button"
                    data-pr-confirm-edit-apply="true"
                    disabled={actionBusy !== null || (selectedPr.guard_blocked && !forceApply)}
                    onClick={() => void handleApply(editedText)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {actionBusy === 'apply' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    {t('pr.confirmEditApply')}
                  </button>
                </div>
              </div>
            )}

            {/* Crisp GitHub-style Diff Viewer */}
            {activeOption ? (
              <DiffViewer
                file={selectedPr.file}
                lineStart={selectedPr.line_start}
                lineEnd={selectedPr.line_end}
                originalText={activeOption.original_text}
                proposedText={activeOption.proposed_text}
                unifiedFallback={activeOption.unified_diff}
              />
            ) : (
              <div className="rounded-lg border border-[#262c36] bg-[#161b22] p-6 text-center text-xs text-[#8b949e]">
                {lang === 'en'
                  ? 'This PR contains no previewable diff options.'
                  : '此 PR 未包含可预览的 Diff 选项。'}
              </div>
            )}

            {/* Expandable ±10-Line Full Surrounding Paragraph Context */}
            <div className="rounded-lg border border-[#262c36] bg-[#161b22]/60">
              <button
                type="button"
                onClick={() => setShowFullContext((v) => !v)}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[#c9d1d9] hover:bg-[#1c222d]"
              >
                <span className="flex items-center gap-2">
                  {showFullContext ? (
                    <ChevronDown className="h-4 w-4 text-sky-400" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-[#8b949e]" />
                  )}
                  {t('pr.fullContext')}
                  {prContext?.section_title && (
                    <span className="rounded bg-[#0d1117] px-1.5 py-0.5 text-[10px] text-[#8b949e]">
                      {prContext.section_title}
                    </span>
                  )}
                </span>
                <span className="font-mono text-[11px] text-[#8b949e]">
                  {selectedPr.file}:{selectedPr.line_start}-{selectedPr.line_end}
                  {prContext?.estimated_page != null ? ` · P.${prContext.estimated_page}` : ''}
                </span>
              </button>

              {showFullContext && (
                <div className="border-t border-[#262c36] p-3">
                  <ContextSnippetBox
                    context={prContext}
                    loading={prContextLoading}
                    error={prContextError}
                    fallbackFile={selectedPr.file}
                    fallbackLineStart={selectedPr.line_start}
                    fallbackSnippet={activeOption?.original_text}
                    onJumpToPdf={(page) =>
                      onJumpToPdf(page, {
                        openPane: true,
                        label: `${selectedPr.file}:${selectedPr.line_start}`,
                        highlightBoxes: prContext?.highlight_boxes ?? [],
                      })
                    }
                  />
                </div>
              )}
            </div>

            {/* GitHub-Style PR Comment & Multi-Round Iteration Thread */}
            <CommentThread
              repoId={repoId}
              targetType="pr"
              targetId={selectedPr.id}
              agentStatus={agentStatus}
              onOpenPR={onOpenPR}
              onCommentsMutated={onCommentsMutated}
              onAgentAnswered={onAgentAnswered}
              onLinkedPrSeen={onLinkedPrSeen}
              onToast={onToast}
            />
          </div>
        )}
      </div>
      </div>
      )}

      {/* Reject + Distill Rule Modal */}
      {rejectModalOpen && selectedPr && (
        <div
          onClick={() => setRejectModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#262c36] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <XCircle className="h-4 w-4 text-red-400" />
                <h3 className="text-sm font-semibold text-[#e6edf3]">
                  {lang === 'en'
                    ? `Reject PR #${selectedPr.id} & Record Taste`
                    : `拒绝 PR #${selectedPr.id} 并记录偏好`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRejectModalOpen(false)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleRejectSubmit} className="space-y-4 p-5">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#c9d1d9]">
                  {lang === 'en' ? 'Rejection Reason' : '拒绝理由'}{' '}
                  <span className="text-red-400">*</span>
                </label>
                <textarea
                  rows={3}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={
                    lang === 'en'
                      ? 'e.g. Keep active voice; avoid hype phrasing; preserve the qualitative intuition here...'
                      : "例如：不要把主动语态改成被动；不要引入 'delve into' 等浮夸词；保留此处的定性直觉表述..."
                  }
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-2 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  required
                />
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3">
                <input
                  type="checkbox"
                  checked={distillRule}
                  onChange={(e) => setDistillRule(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
                />
                <div className="text-xs">
                  <div className="font-semibold text-sky-200">
                    {lang === 'en'
                      ? 'Distill into a style rule draft'
                      : '提炼为规则草稿'}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#8b949e]">
                    {lang === 'en'
                      ? 'Creates a rule preview card you can save to your profile.'
                      : '拒绝后生成规则草稿，可保存至规则库。'}
                  </p>
                </div>
              </label>

              <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-3">
                <button
                  type="button"
                  onClick={() => setRejectModalOpen(false)}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#2a313c]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={actionBusy === 'reject' || !rejectReason.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                >
                  {actionBusy === 'reject' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {lang === 'en' ? 'Confirm Reject' : '确认拒绝'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
