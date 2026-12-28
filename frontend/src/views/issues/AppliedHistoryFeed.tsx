import { ChangeReceiptCard } from '../../components/ChangeReceiptCard'
import { InlinePrCard } from '../../components/InlinePrCard'
import { useI18n } from '../../i18n'
import type { ChangeReceipt, CreateRulePayload, PRProposal, StyleRule } from '../../types'

interface AppliedHistoryFeedProps {
  repoId: string
  canEdit: boolean
  query: string
  appliedPrs: PRProposal[]
  directAppliedReceipts: ChangeReceipt[]
  onClearQuery: () => void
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
  onRevertChange: (changeId: string) => Promise<void>
  onOpenPR: (prId: string) => void
  onSaveDistilledRule: (payload: CreateRulePayload) => Promise<void>
}

export function AppliedHistoryFeed({
  repoId,
  canEdit,
  query,
  appliedPrs,
  directAppliedReceipts,
  onClearQuery,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onRevertChange,
  onOpenPR,
  onSaveDistilledRule,
}: AppliedHistoryFeedProps) {
  const { t } = useI18n()

  if (appliedPrs.length === 0 && directAppliedReceipts.length === 0) {
    return (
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
              onClick={onClearQuery}
              className="rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--po-accent-text)] transition hover:bg-[var(--po-bg-hover)]"
            >
              {t('threads.resetFilters')}
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div data-applied-history-feed="true" className="space-y-4">
      {appliedPrs.map((pr) => (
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
      {directAppliedReceipts.map((chg) => (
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
}
