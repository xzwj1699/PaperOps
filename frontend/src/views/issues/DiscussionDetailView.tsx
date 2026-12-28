import type { RefObject } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileSearch,
  GitMerge,
  GitPullRequest,
  RotateCcw,
  XCircle,
} from 'lucide-react'
import { IssueStatusBadge, PRStatusBadge, SeverityBadge, SourceBadge } from '../../components/Badge'
import { ChangeReceiptCard } from '../../components/ChangeReceiptCard'
import { CommentThread } from '../../components/CommentThread'
import { ContextSnippetBox } from '../../components/ContextSnippetBox'
import { InlinePrCard } from '../../components/InlinePrCard'
import { MarkdownBody } from '../../components/MarkdownBody'
import { useI18n } from '../../i18n'
import type {
  AgentStatus,
  ChangeReceipt,
  CreateRulePayload,
  FileContextResponse,
  HighlightBox,
  Issue,
  IssueStatus,
  PRProposal,
  StyleRule,
} from '../../types'
import {
  type DiscussionItem,
  StandalonePrStatusIcon,
  ThreadStatusIcon,
  getStandalonePrTitle,
} from './types'

interface DiscussionDetailViewProps {
  repoId: string
  activeIssue: Issue | null
  activeStandalonePr: PRProposal | null
  filteredItems: DiscussionItem[]
  detailScrollRef: RefObject<HTMLDivElement | null>
  contextMap: Record<string, FileContextResponse>
  contextLoading: Record<string, boolean>
  contextError: Record<string, string>
  chronologicalPrsByIssueId: Map<string, PRProposal[]>
  changesByIssueId: Map<string, ChangeReceipt[]>
  changesByPrId: Map<string, ChangeReceipt[]>
  viewedPrIdByIssue: Record<string, string>
  expandedPastPrsByIssue: Record<string, boolean>
  busyId: string | null
  batchBusy: 'apply' | 'dismiss' | null
  canEdit: boolean
  workspaceMutatedNonce: number
  agentStatus: AgentStatus | null
  onBack: () => void
  onOpenItemDetail: (item: DiscussionItem) => void
  onLoadContext: (
    cacheKey: string,
    file: string,
    lineStart: number,
    lineEnd: number,
    openPaneOnJump: boolean,
    syncPdfIfOpen: boolean,
  ) => Promise<void>
  onUpdateStatus: (id: string, status: IssueStatus) => Promise<void>
  onSelectVersion: (issueId: string, prId: string) => void
  onToggleExpandPastPrs: (issueId: string) => void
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

export function DiscussionDetailView({
  repoId,
  activeIssue,
  activeStandalonePr,
  filteredItems,
  detailScrollRef,
  contextMap,
  contextLoading,
  contextError,
  chronologicalPrsByIssueId,
  changesByIssueId,
  changesByPrId,
  viewedPrIdByIssue,
  expandedPastPrsByIssue,
  busyId,
  batchBusy,
  canEdit,
  workspaceMutatedNonce,
  agentStatus,
  onBack,
  onOpenItemDetail,
  onLoadContext,
  onUpdateStatus,
  onSelectVersion,
  onToggleExpandPastPrs,
  onOpenPR,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onBatchApplyPRs,
  onRevertChange,
  onSaveDistilledRule,
  onCommentsMutated,
  onAgentAnswered,
  onLinkedPrSeen,
  onToast,
  onJumpToPdf,
}: DiscussionDetailViewProps) {
  const { lang, t } = useI18n()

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
    if (currentIdx > 0) onOpenItemDetail(filteredItems[currentIdx - 1])
    else if (currentIdx === -1) onOpenItemDetail(filteredItems[0])
  }

  const stepNext = () => {
    if (filteredItems.length === 0) return
    if (currentIdx >= 0 && currentIdx < filteredItems.length - 1) {
      onOpenItemDetail(filteredItems[currentIdx + 1])
    } else if (currentIdx === -1) {
      onOpenItemDetail(filteredItems[0])
    }
  }

  const navControls = (
    <div className="flex items-center gap-2">
      <button
        type="button"
        data-issue-back-btn="true"
        onClick={onBack}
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
  )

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
          {navControls}

          <div className="flex flex-wrap items-center gap-1.5">
            {activeIssue.file && (
              <button
                type="button"
                data-issue-detail-locate-pdf="true"
                onClick={() =>
                  void onLoadContext(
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
                onClick={() => void onUpdateStatus(activeIssue.id, 'resolved')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/22 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3 w-3" />
                {t('issues.resolve')}
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onUpdateStatus(activeIssue.id, 'open')}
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
                onClick={() => void onUpdateStatus(activeIssue.id, 'dismissed')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-muted)] transition hover:border-red-500/40 hover:text-red-300 disabled:opacity-50"
              >
                <XCircle className="h-3 w-3" />
                {t('issues.dismiss')}
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onUpdateStatus(activeIssue.id, 'open')}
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
                      onClick={() => onToggleExpandPastPrs(activeIssue.id)}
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
                        onClick={() => onToggleExpandPastPrs(activeIssue.id)}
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
                          onSelectVersion={(prId) => onSelectVersion(activeIssue.id, prId)}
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
                  onSelectVersion={(prId) => onSelectVersion(activeIssue.id, prId)}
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
        {navControls}

        <button
          type="button"
          data-issue-detail-locate-pdf="true"
          onClick={() =>
            void onLoadContext(ctxKey, pr.file, pr.line_start, pr.line_end, true, true)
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
