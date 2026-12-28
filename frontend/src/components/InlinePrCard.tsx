import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  GitMerge,
  GitPullRequest,
  Loader2,
  Pencil,
  ShieldAlert,
  Undo2,
  XCircle,
} from 'lucide-react'
import { useI18n } from '../i18n'
import type { CreateRulePayload, PREditHunk, PRProposal, StyleRule } from '../types'
import { PRStatusBadge, SourceBadge } from './Badge'
import { CustomSelect } from './CustomSelect'
import { DiffViewer } from './DiffViewer'
import { MarkdownBody } from './MarkdownBody'

interface InlinePrCardProps {
  pr: PRProposal
  repoId: string
  canEdit?: boolean
  allVersions?: PRProposal[]
  onSelectVersion?: (prId: string) => void
  onOpenPR?: (prId: string) => void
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
  onSaveDistilledRule: (payload: CreateRulePayload) => Promise<void>
}

export function InlinePrCard({
  pr,
  repoId,
  canEdit = true,
  allVersions,
  onSelectVersion,
  onOpenPR,
  onApplyPR,
  onRejectPR,
  onRevertPR,
  onSaveDistilledRule,
}: InlinePrCardProps) {
  const { lang, t } = useI18n()
  const [activeOptionLabel, setActiveOptionLabel] = useState(
    pr.selected_option || pr.options[0]?.label || 'A',
  )
  const [forceApply, setForceApply] = useState(false)
  const [busy, setBusy] = useState<'apply' | 'reject' | 'revert' | null>(null)
  const [editingBeforeApply, setEditingBeforeApply] = useState(false)
  const [editedText, setEditedText] = useState('')
  const [editedHunks, setEditedHunks] = useState<string[]>([])

  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [distillRule, setDistillRule] = useState(true)
  const [proposedRule, setProposedRule] = useState<CreateRulePayload | null>(null)
  const [savingRule, setSavingRule] = useState(false)
  const [savedRule, setSavedRule] = useState(false)

  useEffect(() => {
    setActiveOptionLabel(pr.selected_option || pr.options[0]?.label || 'A')
    setForceApply(false)
    setEditingBeforeApply(false)
    setEditedText('')
    setEditedHunks([])
    setRejectOpen(false)
    setRejectReason('')
    setProposedRule(null)
    setSavedRule(false)
  }, [pr.id, pr.selected_option])

  const activeOption = useMemo(() => {
    if (pr.options.length === 0) return null
    return pr.options.find((o) => o.label === activeOptionLabel) ?? pr.options[0]
  }, [pr.options, activeOptionLabel])

  const activeHunks = useMemo<PREditHunk[]>(() => {
    if (!activeOption) return []
    if (activeOption.edits && activeOption.edits.length > 0) {
      return activeOption.edits
    }
    return [
      {
        file: pr.file,
        line_start: pr.line_start,
        line_end: pr.line_end,
        original_text: activeOption.original_text,
        proposed_text: activeOption.proposed_text,
        unified_diff: activeOption.unified_diff,
      },
    ]
  }, [activeOption, pr.file, pr.line_start, pr.line_end])

  const isMultiHunk = activeHunks.length > 1
  const uniqueFiles = useMemo(
    () => Array.from(new Set(activeHunks.map((h) => h.file))),
    [activeHunks],
  )

  const protectedPct = Math.round((pr.protected_ratio || 0) * 100)
  const showGuard = pr.guard_blocked || pr.protected_lines_hit > 0

  const handleApply = async (overrideText?: string, overrideEdits?: string[]) => {
    if (!activeOption) return
    setBusy('apply')
    try {
      await onApplyPR(pr.id, activeOption.label, forceApply, overrideText, overrideEdits)
      setEditingBeforeApply(false)
    } finally {
      setBusy(null)
    }
  }

  const openEditBeforeApply = () => {
    if (!activeOption) return
    setRejectOpen(false)
    if (isMultiHunk) {
      setEditedHunks(activeHunks.map((h) => h.proposed_text))
    } else {
      setEditedText(activeOption.proposed_text)
    }
    setEditingBeforeApply(true)
  }

  const handleRevert = async () => {
    setBusy('revert')
    try {
      await onRevertPR(pr.id)
    } finally {
      setBusy(null)
    }
  }

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!rejectReason.trim()) return
    setBusy('reject')
    try {
      const distilled = await onRejectPR(pr.id, rejectReason.trim(), distillRule)
      setRejectOpen(false)
      setRejectReason('')
      if (distilled) {
        setProposedRule({
          scope: distilled.scope || 'personal',
          category: distilled.category || 'custom',
          pattern: distilled.pattern || '',
          description: distilled.description || rejectReason.trim(),
          severity: distilled.severity || 'style',
          enabled: true,
          source_note: distilled.source_note || `Distilled from rejected PR ${pr.id}`,
        })
        setSavedRule(false)
      }
    } finally {
      setBusy(null)
    }
  }

  const handleSaveRule = async () => {
    if (!proposedRule) return
    setSavingRule(true)
    try {
      await onSaveDistilledRule(proposedRule)
      setSavedRule(true)
      setTimeout(() => {
        setProposedRule(null)
        setSavedRule(false)
      }, 1600)
    } finally {
      setSavingRule(false)
    }
  }

  return (
    <div
      data-inline-pr-card="true"
      data-pr-id={pr.id}
      className="overflow-hidden rounded-lg border border-indigo-500/35 bg-[#121822]"
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#21262d] bg-[#161d29] px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <GitPullRequest className="h-3.5 w-3.5 text-emerald-400" />
          <span className="font-mono text-xs font-semibold text-[#e6edf3]">PR #{pr.id}</span>
          <PRStatusBadge status={pr.status} />
          <SourceBadge source={pr.author_persona} />

          {isMultiHunk && (
            <span
              data-multi-hunk-badge="true"
              className="inline-flex items-center gap-1 rounded-full border border-indigo-500/35 bg-indigo-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-200"
            >
              {lang === 'en'
                ? `${uniqueFiles.length} ${uniqueFiles.length === 1 ? 'file' : 'files'} · ${activeHunks.length} hunks`
                : `${uniqueFiles.length} 个文件 · ${activeHunks.length} 处改动`}
            </span>
          )}

          {/* Version Switcher when multiple PR versions exist on this thread */}
          {allVersions && allVersions.length > 1 && onSelectVersion && (
            <CustomSelect
              value={pr.id}
              onChange={onSelectVersion}
              options={allVersions.map((ver, idx) => {
                const statusLabel =
                  ver.status === 'open'
                    ? t('pr.filterOpen')
                    : ver.status === 'applied'
                      ? t('pr.filterApplied')
                      : ver.status === 'rejected'
                        ? t('pr.superseded')
                        : ver.status
                return {
                  value: ver.id,
                  label: `v${idx + 1} / ${allVersions.length}`,
                  sublabel: `#${ver.id} · ${statusLabel}`,
                }
              })}
              size="xs"
              className="w-[84px] shrink-0"
              buttonClassName="font-mono"
              menuMinWidth={180}
              dataTestId="inline-pr-version-select"
            />
          )}

          {/* Compact Plan A / Plan B Switcher */}
          {pr.options.length > 1 && (
            <div className="flex items-center rounded-md border border-[#30363d] bg-[#0d1117] p-0.5 text-[11px]">
              {pr.options.map((opt) => {
                const active = opt.label === activeOption?.label
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => {
                      setActiveOptionLabel(opt.label)
                      setEditingBeforeApply(false)
                    }}
                    className={`rounded px-2 py-0.5 font-semibold transition ${
                      active
                        ? 'bg-sky-600 text-white'
                        : 'text-[#8b949e] hover:text-[#e6edf3]'
                    }`}
                  >
                    Plan {opt.label}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="space-y-3 p-3.5">
        {activeOption && (
          <div className="space-y-1">
            <div className="text-xs font-semibold text-[#e6edf3]">{activeOption.title}</div>
            {activeOption.summary && (
              <MarkdownBody
                content={activeOption.summary}
                repoId={repoId}
                compact
                className="text-[#9da7b3]"
              />
            )}
          </div>
        )}

        {/* Advisor Protection Guard */}
        {showGuard && (
          <div className="rounded-lg border border-amber-500/45 bg-amber-500/10 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 font-semibold text-amber-200">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>{t('pr.protectedBannerTitle')}</span>
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-[10px]">
                {t('pr.protectedHit', { lines: pr.protected_lines_hit, pct: protectedPct })}
              </span>
            </div>
            {pr.guard_blocked && pr.status === 'open' && (
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11px] font-medium text-amber-100">
                <input
                  type="checkbox"
                  checked={forceApply}
                  onChange={(e) => setForceApply(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-amber-500/50 bg-[#0d1117] accent-amber-500"
                />
                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                {t('pr.protectedForce')}
              </label>
            )}
          </div>
        )}

        {/* Side-by-Side / Unified Diff (single hunk or multi-file Files Changed stack) */}
        {activeOption && activeHunks.length > 0 && (
          <div className="space-y-3" data-pr-hunks-container="true">
            {activeHunks.map((hunk, idx) => (
              <DiffViewer
                key={`${pr.id}:${activeOption.label}:${idx}:${hunk.file}:${hunk.line_start}`}
                file={hunk.file}
                lineStart={hunk.line_start}
                lineEnd={hunk.line_end}
                originalText={hunk.original_text}
                proposedText={hunk.proposed_text}
                unifiedFallback={hunk.unified_diff}
              />
            ))}
          </div>
        )}

        {/* Applied / Rejected Banners */}
        {pr.status === 'applied' && (
          <div className="flex items-start gap-2 rounded-md border border-purple-500/35 bg-purple-500/10 px-3 py-2 text-xs text-purple-200">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-purple-400" />
            <p className="min-w-0 flex-1 leading-relaxed">
              {lang === 'en' ? (
                <>
                  Applied Plan {pr.selected_option} to{' '}
                  {uniqueFiles.map((f, i) => (
                    <span key={f}>
                      {i > 0 ? ', ' : ''}
                      <code className="rounded bg-purple-500/20 px-1.5 py-0.5 font-mono whitespace-nowrap text-purple-100">
                        {f}
                      </code>
                    </span>
                  ))}
                  {isMultiHunk ? ` (${activeHunks.length} hunks)` : ''}. Use Undo to cleanly revert
                  without touching other edits.
                </>
              ) : (
                <>
                  已将 Plan {pr.selected_option} 应用到{' '}
                  {uniqueFiles.map((f, i) => (
                    <span key={f}>
                      {i > 0 ? '、' : ''}
                      <code className="rounded bg-purple-500/20 px-1.5 py-0.5 font-mono whitespace-nowrap text-purple-100">
                        {f}
                      </code>
                    </span>
                  ))}
                  {isMultiHunk ? `（共 ${activeHunks.length} 处改动）` : ''}
                  ，支持随时精确撤销本次改动（不影响同文件其他手改）。
                </>
              )}
            </p>
          </div>
        )}

        {pr.status === 'rejected' && pr.reject_reason && (() => {
          const match = pr.reject_reason.match(/#(pr_[A-Za-z0-9_-]+)/)
          const supersedingId = match ? match[1] : null
          return (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
                supersedingId
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                  : 'border-red-500/35 bg-red-500/10 text-red-200'
              }`}
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                {supersedingId ? (
                  <GitPullRequest className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : (
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                )}
                <p className="leading-relaxed">{pr.reject_reason}</p>
              </div>
              {supersedingId && onOpenPR && (
                <button
                  type="button"
                  data-jump-superseding-pr={supersedingId}
                  onClick={() => onOpenPR(supersedingId)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                >
                  <span>
                    {lang === 'en' ? `Open #${supersedingId}` : `查看新提案 #${supersedingId}`}
                  </span>
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              )}
            </div>
          )
        })()}

        {/* Distilled Rule 1-Click Confirmation */}
        {proposedRule && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/45 bg-sky-500/10 px-3 py-2 text-xs">
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-sky-200">
                {lang === 'en' ? 'Distilled style rule draft:' : '已提炼风格规则草稿：'}
              </div>
              <div className="truncate text-[11px] text-[#c9d1d9]">{proposedRule.description}</div>
            </div>
            <button
              type="button"
              disabled={savingRule || savedRule}
              onClick={() => void handleSaveRule()}
              className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-60"
            >
              {savedRule ? (
                <>
                  <Check className="h-3 w-3" />
                  {lang === 'en' ? 'Saved' : '已沉淀'}
                </>
              ) : (
                <>
                  <BookmarkPlus className="h-3 w-3" />
                  {lang === 'en' ? 'Save Rule' : '沉淀为新规则'}
                </>
              )}
            </button>
          </div>
        )}

        {/* Inline Reject Reason Form */}
        {rejectOpen && pr.status === 'open' && (
          <form
            onSubmit={handleReject}
            className="space-y-2 rounded-lg border border-red-500/35 bg-[#0d1117] p-3"
          >
            <textarea
              rows={2}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder={
                lang === 'en'
                  ? 'Why reject this proposal? (used to distill a taste rule)'
                  : '填写拒绝理由（将自动提炼为个人规则，避免后续重复建议）...'
              }
              className="w-full rounded border border-[#30363d] bg-[#161b22] px-2.5 py-1.5 text-xs text-[#e6edf3] placeholder-[#6e7681] focus:border-sky-500 focus:outline-none"
              required
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-sky-200">
                <input
                  type="checkbox"
                  checked={distillRule}
                  onChange={(e) => setDistillRule(e.target.checked)}
                  className="h-3.5 w-3.5 accent-sky-500"
                />
                {lang === 'en' ? 'Distill into style rule' : '自动提炼为风格规则'}
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRejectOpen(false)}
                  className="rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] text-[#c9d1d9]"
                >
                  {lang === 'en' ? 'Cancel' : '取消'}
                </button>
                <button
                  type="submit"
                  disabled={busy === 'reject' || !rejectReason.trim()}
                  className="inline-flex items-center gap-1 rounded bg-red-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                >
                  {busy === 'reject' && <Loader2 className="h-3 w-3 animate-spin" />}
                  {lang === 'en' ? 'Confirm Reject' : '确认拒绝'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Inline Edit & Apply Editor */}
        {editingBeforeApply && pr.status === 'open' && activeOption && (
          <div
            data-pr-edit-apply-panel="true"
            className="space-y-2.5 rounded-lg border border-sky-500/45 bg-[var(--po-bg-canvas)] p-3"
          >
            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--po-text-secondary)]">
              <span>
                {t('pr.editApply')} (Plan {activeOption.label})
              </span>
              <span className="font-mono text-[10px] text-[var(--po-text-muted)]">
                {isMultiHunk
                  ? lang === 'en'
                    ? `${uniqueFiles.length} files · ${activeHunks.length} hunks`
                    : `${uniqueFiles.length} 个文件 · ${activeHunks.length} 处改动`
                  : `${pr.file}:L${pr.line_start}–L${pr.line_end}`}
              </span>
            </div>

            {isMultiHunk ? (
              <div className="space-y-2.5">
                {activeHunks.map((hunk, idx) => (
                  <div key={`${hunk.file}:${hunk.line_start}:${idx}`} className="space-y-1">
                    <div className="font-mono text-[10px] text-[var(--po-text-muted)]">
                      #{idx + 1} · {hunk.file}:L{hunk.line_start}–L{hunk.line_end}
                    </div>
                    <textarea
                      data-pr-edit-apply-textarea="true"
                      rows={Math.min(
                        10,
                        Math.max(3, (editedHunks[idx] ?? hunk.proposed_text).split('\n').length + 1),
                      )}
                      value={editedHunks[idx] ?? hunk.proposed_text}
                      onChange={(e) => {
                        const next = [...editedHunks]
                        next[idx] = e.target.value
                        setEditedHunks(next)
                      }}
                      className="w-full resize-y rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-3 py-2 font-mono text-xs leading-relaxed text-[var(--po-text-primary)] focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            ) : (
              <textarea
                data-pr-edit-apply-textarea="true"
                rows={Math.min(12, Math.max(4, editedText.split('\n').length + 1))}
                value={editedText}
                onChange={(e) => setEditedText(e.target.value)}
                className="w-full resize-y rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-3 py-2 font-mono text-xs leading-relaxed text-[var(--po-text-primary)] focus:border-sky-500 focus:outline-none"
              />
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingBeforeApply(false)}
                className="rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
              >
                {lang === 'en' ? 'Cancel' : '取消'}
              </button>
              <button
                type="button"
                data-pr-confirm-edit-apply="true"
                disabled={busy !== null || (pr.guard_blocked && !forceApply)}
                onClick={() =>
                  void (isMultiHunk ? handleApply(undefined, editedHunks) : handleApply(editedText))
                }
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'apply' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Check className="h-3 w-3" />
                )}
                {t('pr.confirmEditApply')}
              </button>
            </div>
          </div>
        )}

        {/* Action Bar */}
        {canEdit ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {pr.status === 'open' && (
              <>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => {
                    setEditingBeforeApply(false)
                    setRejectOpen((o) => !o)
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  {t('pr.rejectDistill')}
                </button>

                <button
                  type="button"
                  data-pr-edit-apply-btn="true"
                  disabled={busy !== null || !activeOption}
                  onClick={() =>
                    editingBeforeApply ? setEditingBeforeApply(false) : openEditBeforeApply()
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/12 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/22 disabled:opacity-50"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {t('pr.editApply')}
                </button>

                <button
                  type="button"
                  disabled={busy !== null || !activeOption || (pr.guard_blocked && !forceApply)}
                  onClick={() => void handleApply()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {busy === 'apply' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <GitMerge className="h-3.5 w-3.5" />
                  )}
                  {t('pr.approveApply')} {activeOption ? `(Plan ${activeOption.label})` : ''}
                </button>
              </>
            )}

            {pr.status === 'applied' && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleRevert()}
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/45 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
              >
                {busy === 'revert' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Undo2 className="h-3.5 w-3.5" />
                )}
                {t('pr.undoRevert')}
              </button>
            )}
          </div>
        ) : (
          <div className="flex justify-end text-[11px] text-[var(--po-text-muted)]">
            {lang === 'en' ? 'Read-only reviewer (comment only)' : '只读审阅权限（仅可评论）'}
          </div>
        )}
      </div>
    </div>
  )
}
