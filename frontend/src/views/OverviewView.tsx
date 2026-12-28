import { useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  ExternalLink,
  FileSearch,
  FileText,
  Loader2,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type {
  ChangeReceipt,
  HighlightBox,
  Issue,
  NavTab,
  PRProposal,
  RepoOverview,
  SectionState,
  SectionStatus,
} from '../types'
import { getIssueKind } from '../utils/issueKind'

interface OverviewViewProps {
  repoId: string
  overview: RepoOverview | null
  issues: Issue[]
  prs?: PRProposal[]
  changes?: ChangeReceipt[]
  loading: boolean
  onUpdateSection: (file: string, status: SectionStatus) => Promise<void>
  onOpenPdf: () => Promise<void>
  onNavigate: (tab: NavTab, opts?: { discussionFilter?: 'active' | 'pr_ready' | 'applied' }) => void
  onGenerateSectionPrompt: (sectionFile: string) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
}

const NEXT_STATUS: Record<SectionStatus, SectionStatus> = {
  unreviewed: 'in_progress',
  in_progress: 'verified',
  verified: 'unreviewed',
}

const STATUS_ICON_META: Record<SectionStatus, { labelKey: string; icon: typeof Circle }> = {
  unreviewed: { labelKey: 'overview.unreviewed', icon: Circle },
  in_progress: { labelKey: 'overview.inProgress', icon: Clock },
  verified: { labelKey: 'overview.verified', icon: CheckCircle2 },
}

function cleanLatexTitle(raw: string): string {
  if (!raw) return ''
  let s = raw
  // Strip common inline LaTeX formatting wrappers (handles nesting up to 3 levels)
  const wrapperRe =
    /\\(?:emph|texttt|textsc|textbf|textit|textsf|textrm|textnormal|mbox|underline|sysname|name)\{([^{}]*)\}/g
  for (let i = 0; i < 3; i++) {
    const next = s.replace(wrapperRe, '$1')
    if (next === s) break
    s = next
  }
  return s
    .replace(/\\(?:xspace|hfill|linebreak|newline)\b/g, ' ')
    .replace(/~/g, ' ')
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function fileMatchesSection(issueFile: string, sectionFile: string): boolean {
  const a = issueFile.replace(/^\.?\//, '')
  const b = sectionFile.replace(/^\.?\//, '')
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

export function OverviewView({
  repoId,
  overview,
  issues,
  prs = [],
  changes = [],
  loading,
  onUpdateSection,
  onOpenPdf,
  onNavigate,
  onGenerateSectionPrompt,
  onJumpToPdf,
}: OverviewViewProps) {
  const { t } = useI18n()
  const [optimisticStatuses, setOptimisticStatuses] = useState<Record<string, SectionStatus>>({})
  const [locatingFile, setLocatingFile] = useState<string | null>(null)
  const [showLogTail, setShowLogTail] = useState(false)

  useEffect(() => {
    setOptimisticStatuses({})
  }, [repoId])

  const effectiveSections = useMemo(
    () =>
      (overview?.sections ?? []).map((sec) => ({
        ...sec,
        status: optimisticStatuses[sec.file] ?? sec.status,
      })),
    [overview?.sections, optimisticStatuses],
  )

  const openMetrics = useMemo(() => {
    let openThreads = 0
    let criticalThreads = 0
    let openChecks = 0
    let anonChecks = 0
    const threadIds = new Set<string>()

    for (const item of issues) {
      if (getIssueKind(item) === 'thread') {
        threadIds.add(item.id)
      }
      if (item.status !== 'open' && item.status !== 'pr_ready') continue
      if (getIssueKind(item) === 'thread') {
        openThreads += 1
        if (item.severity === 'critical') criticalThreads += 1
      } else {
        openChecks += 1
        if (item.source === 'anon') anonChecks += 1
      }
    }

    const standaloneOpenPrs = prs.filter(
      (p) => p.status === 'open' && (!p.issue_id || !threadIds.has(p.issue_id)),
    ).length
    const activeDiscussions = openThreads + standaloneOpenPrs
    const openPrs = prs.filter((p) => p.status === 'open').length
    const appliedChanges = changes.filter((c) => c.status === 'applied').length
    return {
      openThreads,
      activeDiscussions,
      openPrs,
      criticalThreads,
      openChecks,
      anonChecks,
      appliedChanges,
    }
  }, [issues, prs, changes])

  const sectionIssueCounts = useMemo(() => {
    const map = new Map<string, { threads: number; checks: number }>()
    for (const sec of effectiveSections) {
      let threads = 0
      let checks = 0
      for (const item of issues) {
        if (item.status !== 'open' && item.status !== 'pr_ready') continue
        if (!fileMatchesSection(item.file, sec.file)) continue
        if (getIssueKind(item) === 'thread') threads += 1
        else checks += 1
      }
      map.set(sec.file, { threads, checks })
    }
    return map
  }, [effectiveSections, issues])

  if (loading && !overview) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-[#8b949e]">
        {t('overview.loading')}
      </div>
    )
  }

  if (!overview) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[#8b949e]">
        <FileText className="h-8 w-8 text-[#484f58]" />
        <p>{t('overview.selectRepo')}</p>
      </div>
    )
  }

  const { stats, last_compile: compile } = overview
  const totalSections = effectiveSections.length || stats.total_sections
  const verifiedCount =
    effectiveSections.length > 0
      ? effectiveSections.filter((s) => s.status === 'verified').length
      : stats.verified_sections
  const progressPct =
    totalSections > 0 ? Math.round((verifiedCount / totalSections) * 100) : 0
  const appliedCount = Math.max(stats.applied_prs, openMetrics.appliedChanges)

  const handleSetStatus = async (sec: SectionState, next: SectionStatus) => {
    const current = optimisticStatuses[sec.file] ?? sec.status
    if (current === next) return
    // 0ms optimistic update so the sliding pill & progress bar glide immediately
    setOptimisticStatuses((prev) => ({ ...prev, [sec.file]: next }))
    try {
      await onUpdateSection(sec.file, next)
      setOptimisticStatuses((prev) => {
        if (prev[sec.file] !== next) return prev
        const copy = { ...prev }
        delete copy[sec.file]
        return copy
      })
    } catch {
      setOptimisticStatuses((prev) => {
        const copy = { ...prev }
        delete copy[sec.file]
        return copy
      })
    }
  }

  const handleJumpSectionPdf = async (sec: SectionState) => {
    setLocatingFile(sec.file)
    try {
      const ctx = await api.getFileContext(repoId, sec.file, 1, 1, 2)
      const boxes = ctx.highlight_boxes ?? []
      onJumpToPdf(boxes[0]?.page ?? ctx.estimated_page ?? 1, {
        openPane: true,
        label: cleanLatexTitle(sec.title) || sec.file,
        highlightBoxes: boxes,
      })
    } catch {
      onJumpToPdf(null, { openPane: true, label: cleanLatexTitle(sec.title) || sec.file })
    } finally {
      setLocatingFile(null)
    }
  }

  return (
    <div className="space-y-5 p-6">
      {/* Balanced 4-Card KPI Grid */}
      <div
        data-overview-kpi-grid="true"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {/* Card 1: Unified Discussions (Threads + Proposals + Applied) */}
        <div
          role="button"
          tabIndex={0}
          data-kpi-card="discussions"
          onClick={() => onNavigate('issues', { discussionFilter: 'active' })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onNavigate('issues', { discussionFilter: 'active' })
            }
          }}
          className="group cursor-pointer rounded-xl border border-[#262c36] bg-[#161b22] p-4 text-left transition hover:border-[#3c4452]"
        >
          <div className="flex items-center justify-between gap-2 text-xs text-[#8b949e]">
            <span className="truncate">{t('overview.openIssues')}</span>
            <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight whitespace-nowrap text-[#e6edf3]">
              {openMetrics.activeDiscussions}
            </span>
            <button
              type="button"
              data-kpi-open-prs-chip="true"
              onClick={(e) => {
                e.stopPropagation()
                onNavigate('issues', { discussionFilter: 'pr_ready' })
              }}
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition ${
                Math.max(stats.open_prs, openMetrics.openPrs) > 0
                  ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'bg-[#21262d] text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              {t('overview.openProposalsPill', {
                n: Math.max(stats.open_prs, openMetrics.openPrs),
              })}
            </button>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-[#8b949e] group-hover:text-sky-400">
              {t('overview.goIssues')}
            </span>
            <span className="shrink-0 whitespace-nowrap text-[#6e7681]">
              {t('overview.appliedPrs', { n: appliedCount })}
            </span>
          </div>
        </div>

        {/* Card 3: Section Progress */}
        <div
          data-kpi-card="progress"
          className="rounded-xl border border-[#262c36] bg-[#161b22] p-4"
        >
          <div className="flex items-center justify-between gap-2 text-xs text-[#8b949e]">
            <span className="truncate">{t('overview.sectionProgress')}</span>
            <CheckCircle2 className="h-4 w-4 shrink-0 text-sky-400" />
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight whitespace-nowrap text-[#e6edf3]">
              {progressPct}%
            </span>
            <span className="text-[11px] whitespace-nowrap text-[#8b949e]">
              {t('overview.sectionsFraction', {
                v: verifiedCount,
                t: totalSections,
              })}
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#0d1117]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-400 transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Card 4: PDF Layout */}
        <div
          data-kpi-card="pdf"
          className="rounded-xl border border-[#262c36] bg-[#161b22] p-4"
        >
          <div className="flex items-center justify-between gap-2 text-xs text-[#8b949e]">
            <span className="truncate">{t('overview.pdfLayout')}</span>
            <FileText className="h-4 w-4 shrink-0 text-purple-400" />
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight whitespace-nowrap text-[#e6edf3]">
              {compile?.pages != null ? t('overview.pagesUnit', { n: compile.pages }) : '—'}
            </span>
            {compile && (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                  compile.overfull_count > 0
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {compile.overfull_count} ovf
              </span>
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-[#8b949e]">
              {compile ? t('overview.engine', { e: compile.engine }) : t('overview.notCompiled')}
            </span>
            {compile?.pdf_path && (
              <button
                type="button"
                onClick={() => void onOpenPdf()}
                className="inline-flex shrink-0 items-center gap-1 font-medium whitespace-nowrap text-sky-400 hover:text-sky-300"
              >
                {t('topbar.openPdf')} <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Card 5: Pre-Submission Checks */}
        <button
          type="button"
          data-kpi-card="checks"
          onClick={() => onNavigate('bib-anon')}
          className="group rounded-xl border border-[#262c36] bg-[#161b22] p-4 text-left transition hover:border-[#3c4452]"
        >
          <div className="flex items-center justify-between gap-2 text-xs text-[#8b949e]">
            <span className="truncate">{t('overview.bibAnonAlerts')}</span>
            <ShieldCheck className="h-4 w-4 shrink-0 text-amber-400" />
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight whitespace-nowrap text-[#e6edf3]">
              {openMetrics.openChecks}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                openMetrics.anonChecks > 0
                  ? 'bg-rose-500/15 text-rose-300'
                  : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {t('overview.checksAnonPill', { n: openMetrics.anonChecks })}
            </span>
          </div>
          <div className="mt-1.5 truncate text-[11px] text-[#8b949e] group-hover:text-amber-300">
            {t('overview.goBibAnon')}
          </div>
        </button>
      </div>

      {/* Section Review Tracker */}
      <div className="rounded-xl border border-[#262c36] bg-[#161b22]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262c36] px-5 py-3.5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
            <BookOpen className="h-4 w-4 text-sky-400" />
            {t('overview.trackerTitle')}
          </h3>
          <div className="flex items-center gap-3 text-[11px] text-[#8b949e]">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-zinc-500" /> {t('overview.unreviewed')}{' '}
              {effectiveSections.filter((s) => s.status === 'unreviewed').length}
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-amber-400" /> {t('overview.inProgress')}{' '}
              {effectiveSections.filter((s) => s.status === 'in_progress').length}
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-emerald-400" /> {t('overview.verifiedShort')}{' '}
              {effectiveSections.filter((s) => s.status === 'verified').length}
            </span>
          </div>
        </div>

        {effectiveSections.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-[#8b949e]">
            {t('overview.noSections')}
          </div>
        ) : (
          <div className="divide-y divide-[#21262d]">
            {effectiveSections.map((sec) => {
              const isLocating = locatingFile === sec.file
              const nextStatus = NEXT_STATUS[sec.status] ?? 'in_progress'
              const StatusIcon = STATUS_ICON_META[sec.status]?.icon ?? Circle
              const curLabel = t(STATUS_ICON_META[sec.status]?.labelKey ?? 'overview.unreviewed')
              const nextLabel = t(STATUS_ICON_META[nextStatus].labelKey)
              const cleanTitle = cleanLatexTitle(sec.title) || sec.file
              const counts = sectionIssueCounts.get(sec.file) ?? { threads: 0, checks: 0 }

              const statusBadgeCls =
                sec.status === 'verified'
                  ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20'
                  : sec.status === 'in_progress'
                    ? 'border-amber-500/30 bg-amber-500/12 text-amber-300 hover:bg-amber-500/20'
                    : 'border-transparent bg-transparent text-[var(--po-text-muted)] hover:border-[var(--po-border)] hover:bg-[var(--po-bg-elevated)] hover:text-[var(--po-text-primary)]'

              return (
                <div
                  key={sec.file}
                  data-section-row={sec.file}
                  className="group flex items-center justify-between gap-3 px-5 py-2.5 transition-colors hover:bg-[var(--po-bg-hover)]/65"
                >
                  {/* Left: Status Icon + Clickable Section Title + Muted File Path */}
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleSetStatus(sec, nextStatus)}
                      title={t('overview.quickCycleTip', { label: nextLabel })}
                      className="shrink-0 rounded-full p-1 transition hover:bg-[var(--po-bg-elevated)] active:scale-95"
                    >
                      <StatusIcon
                        className={`h-4 w-4 transition-colors duration-200 ${
                          sec.status === 'verified'
                            ? 'text-emerald-400'
                            : sec.status === 'in_progress'
                              ? 'text-amber-400'
                              : 'text-zinc-500'
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleJumpSectionPdf(sec)}
                      title={t('overview.locatePdf')}
                      className="flex min-w-0 flex-1 items-baseline gap-2.5 text-left"
                    >
                      <span className="truncate text-[13px] font-medium text-[var(--po-text-primary)] transition-colors group-hover:text-[var(--po-accent-text)]">
                        {cleanTitle}
                      </span>
                      <span className="hidden shrink-0 truncate font-mono text-[11px] text-[var(--po-text-muted)] opacity-75 sm:inline">
                        {sec.file}
                      </span>
                    </button>
                  </div>

                  {/* Right: Hover-Reveal Actions + Non-Zero Issue Pill + Single Compact Status Pill */}
                  <div className="flex shrink-0 items-center gap-2">
                    {/* Hover-reveal ghost actions (zero button-wall clutter at rest) */}
                    <div
                      className={`flex items-center gap-1 transition-opacity duration-150 ${
                        isLocating
                          ? 'opacity-100'
                          : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isLocating}
                        onClick={() => void handleJumpSectionPdf(sec)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--po-text-muted)] transition hover:bg-[var(--po-bg-elevated)] hover:text-purple-400 disabled:opacity-50"
                      >
                        {isLocating ? (
                          <Loader2 className="h-3 w-3 animate-spin text-purple-400" />
                        ) : (
                          <FileSearch className="h-3 w-3" />
                        )}
                        {t('overview.locatePdf')}
                      </button>

                      <button
                        type="button"
                        data-section-review={sec.file}
                        onClick={() => onGenerateSectionPrompt(sec.file)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--po-text-muted)] transition hover:bg-[var(--po-bg-elevated)] hover:text-[var(--po-accent-text)]"
                      >
                        <Sparkles className="h-3 w-3" />
                        {t('overview.reviewPrompt')}
                      </button>
                    </div>

                    {/* Issue / Check badge (only shown when > 0, leaving calm whitespace at 0) */}
                    {counts.threads > 0 ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('issues')}
                        className="rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-sky-300 transition hover:bg-sky-500/22"
                      >
                        {t('overview.sectionThreads', { n: counts.threads })}
                      </button>
                    ) : counts.checks > 0 ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('bib-anon')}
                        className="rounded-full border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[var(--po-text-muted)] transition hover:border-amber-500/40 hover:text-amber-300"
                      >
                        {t('overview.sectionChecks', { n: counts.checks })}
                      </button>
                    ) : null}

                    {/* Compact Single-Pill Status Toggle (click to cycle unreviewed -> in_progress -> verified) */}
                    <button
                      type="button"
                      data-section-status-pill={sec.status}
                      onClick={() => void handleSetStatus(sec, nextStatus)}
                      title={t('overview.quickCycleTip', { label: nextLabel })}
                      className={`inline-flex w-[64px] items-center justify-center rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition active:scale-95 ${statusBadgeCls}`}
                    >
                      {curLabel}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Compile Diagnostics Panel */}
      {compile && (
        <div className="rounded-xl border border-[#262c36] bg-[#161b22]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262c36] px-5 py-3">
            <div className="flex items-center gap-2 text-xs">
              <Terminal className="h-4 w-4 text-purple-400" />
              <span className="font-semibold text-[#e6edf3]">{t('overview.compileDiag')}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  compile.ok
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-red-500/15 text-red-300'
                }`}
              >
                {compile.ok ? 'PASS' : 'ERRORS'}
              </span>
              <span className="text-[#8b949e]">
                {compile.warnings_count} Warnings · {compile.overfull_count} Overfull hbox
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-[#8b949e]">
              {compile.pdf_path && (
                <span className="max-w-xs truncate font-mono" title={compile.pdf_path}>
                  {compile.pdf_path}
                </span>
              )}
              <button
                type="button"
                onClick={() => setShowLogTail((s) => !s)}
                className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
              >
                {showLogTail ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                {showLogTail ? t('overview.collapseLog') : t('overview.expandLog')}
              </button>
            </div>
          </div>

          {compile.overfull_lines.length > 0 && (
            <div className="border-b border-[#21262d] px-5 py-3">
              <div className="mb-1.5 text-[11px] font-medium text-amber-300">
                {t('overview.overfullWarn', { n: compile.overfull_lines.length })}
              </div>
              <div className="max-h-36 space-y-1 overflow-y-auto rounded-md bg-[#0d1117] p-2.5 font-mono text-[11px] text-amber-200/90">
                {compile.overfull_lines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            </div>
          )}

          {showLogTail && (
            <div className="p-4">
              <pre className="max-h-60 overflow-auto rounded-md border border-[#262c36] bg-[#0d1117] p-3 font-mono text-[11px] leading-relaxed text-[#8b949e]">
                {compile.log_tail || t('overview.noLogOutput')}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
