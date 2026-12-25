import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSearch,
  GitMerge,
  GitPullRequest,
  History,
  Layers,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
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
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
  onApplyPR: (prId: string, option: string, force: boolean) => Promise<void>
  onRejectPR: (
    prId: string,
    reason: string,
    distillRule: boolean,
  ) => Promise<StyleRule | null | undefined>
  onRevertPR: (prId: string) => Promise<void>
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
const DEFAULT_PR_LIST_W = 256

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
  onToast,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onRevertChange,
  onSaveDistilledRule,
  onGeneratePRPrompt,
  onJumpToPdf,
}: PRWorkbenchViewProps) {
  const { lang, t } = useI18n()
  const [subTab, setSubTab] = useState<'proposals' | 'history'>('proposals')
  const [statusFilter, setStatusFilter] = useState<'all' | PRStatus>('open')
  const [selectedPrId, setSelectedPrId] = useState<string | null>(null)
  const [activeOptionLabel, setActiveOptionLabel] = useState<string>('A')
  const [forceApply, setForceApply] = useState(false)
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
  }, [selectedPr?.id, selectedPr?.selected_option])

  // Fetch ±10-line context & auto-jump PDF page whenever selected PR changes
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
      .getFileContext(repoId, selectedPr.file, selectedPr.line_start, selectedPr.line_end, 10)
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

  const handleApply = async () => {
    if (!selectedPr || !activeOption) return
    setActionBusy('apply')
    try {
      await onApplyPR(selectedPr.id, activeOption.label, forceApply)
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
            </div>

        <div className="min-h-0 flex-1 divide-y divide-[#21262d] overflow-y-auto">
          {loading && prs.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#8b949e]">{t('pr.loading')}</div>
          ) : filteredPrs.length === 0 ? (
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
            filteredPrs.map((pr) => {
              const active = pr.id === selectedPrId
              const firstTitle = pr.options[0]?.title || `Minimal-diff edit in ${pr.file}`
              const hasMultiPlan = pr.options.length > 1
              const commentMeta = commentsByTarget[pr.id]

              return (
                <button
                  key={pr.id}
                  type="button"
                  onClick={() => setSelectedPrId(pr.id)}
                  className={`block w-full px-3.5 py-3 text-left transition ${
                    active
                      ? 'border-l-2 border-l-sky-400 bg-[#1c2330]'
                      : 'border-l-2 border-l-transparent hover:bg-[#161b22]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="line-clamp-2 text-xs font-semibold text-[#e6edf3]">
                      {firstTitle}
                    </span>
                    <PRStatusBadge status={pr.status} />
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
                      {pr.file}:{pr.line_start}
                    </span>
                    <SourceBadge source={pr.author_persona} />
                    {hasMultiPlan && (
                      <span className="inline-flex items-center gap-0.5 rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                        <Layers className="h-2.5 w-2.5" />
                        Plan A/B
                      </span>
                    )}
                    {pr.guard_blocked && (
                      <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        <ShieldAlert className="h-2.5 w-2.5" />
                        {t('pr.protectedTag')}
                      </span>
                    )}
                    {commentMeta && commentMeta.total > 0 && (
                      <span className="inline-flex items-center gap-0.5 rounded border border-[#30363d] bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
                        <MessageSquare className="h-2.5 w-2.5 text-sky-400" />
                        {commentMeta.total}
                      </span>
                    )}
                    {commentMeta && commentMeta.pending > 0 && (
                      <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                        <Clock className="h-2.5 w-2.5 animate-pulse" />
                        {t('issues.pendingReply')}
                      </span>
                    )}
                  </div>
                </button>
              )
            })
          )}
        </div>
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
                      : '已从你的拒绝理由提炼出品味规则 — 确认后永久生效'}
                  </h4>
                  <p className="text-[11px] text-[#8b949e]">
                    {lang === 'en'
                      ? 'Future reviews and 0-token checks will automatically enforce this preference.'
                      : '后续审稿与 0-Token 审计将自动遵守此规则，避免同类修改反复出现。'}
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
                <select
                  value={proposedRule.scope}
                  onChange={(e) =>
                    setProposedRule({ ...proposedRule, scope: e.target.value as RuleScope })
                  }
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3]"
                >
                  <option value="personal">{t('rules.scopePersonal')}</option>
                  <option value="advisor">{t('rules.scopeAdvisor')}</option>
                  <option value="builtin">{t('rules.scopeBuiltin')}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#8b949e]">
                  {t('rules.fieldCategory')}
                </label>
                <select
                  value={proposedRule.category}
                  onChange={(e) =>
                    setProposedRule({
                      ...proposedRule,
                      category: e.target.value as RuleCategory,
                    })
                  }
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3]"
                >
                  <option value="banned_term">{t('rules.catBannedTerm')}</option>
                  <option value="punctuation">{t('rules.catPunctuation')}</option>
                  <option value="structure">{t('rules.catStructure')}</option>
                  <option value="claim">{t('rules.catClaim')}</option>
                  <option value="figure">{t('rules.catFigure')}</option>
                  <option value="custom">{t('rules.catCustom')}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#8b949e]">
                  {t('rules.fieldSeverity')}
                </label>
                <select
                  value={proposedRule.severity}
                  onChange={(e) =>
                    setProposedRule({
                      ...proposedRule,
                      severity: e.target.value as IssueSeverity,
                    })
                  }
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#e6edf3]"
                >
                  <option value="style">Style</option>
                  <option value="minor">Minor</option>
                  <option value="major">Major</option>
                  <option value="critical">Critical</option>
                </select>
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
                    {lang === 'en' ? 'Saved to Rules' : '已沉淀到品味规则库'}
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
                      ? 'Auto-distill into a reusable style rule'
                      : '自动提炼为品味规则草稿 (Distill Rule)'}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#8b949e]">
                    {lang === 'en'
                      ? 'Generates a structured rule card immediately so you can save it to your profile in one click.'
                      : '拒绝后立即生成一条结构化规则预览卡片，一键沉淀到个人/导师规则库。'}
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
