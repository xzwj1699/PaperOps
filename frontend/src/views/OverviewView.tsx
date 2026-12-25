import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  ExternalLink,
  FileSearch,
  FileText,
  GitPullRequest,
  Loader2,
  ShieldAlert,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { api } from '../api/client'
import { SectionStatusControl } from '../components/SectionStatusControl'
import { useI18n } from '../i18n'
import type { HighlightBox, NavTab, RepoOverview, SectionState, SectionStatus } from '../types'

interface OverviewViewProps {
  repoId: string
  overview: RepoOverview | null
  loading: boolean
  onUpdateSection: (file: string, status: SectionStatus) => Promise<void>
  onOpenPdf: () => Promise<void>
  onNavigate: (tab: NavTab) => void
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

const STATUS_META: Record<
  SectionStatus,
  { label: string; icon: typeof Circle; pillCls: string; activeBtn: string }
> = {
  unreviewed: {
    label: '未审',
    icon: Circle,
    pillCls: 'border-zinc-700 bg-zinc-800/80 text-zinc-400',
    activeBtn: 'bg-zinc-700 text-zinc-100',
  },
  in_progress: {
    label: '进行中',
    icon: Clock,
    pillCls: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    activeBtn: 'bg-amber-500/25 text-amber-200 border border-amber-500/40',
  },
  verified: {
    label: '已人工定稿',
    icon: CheckCircle2,
    pillCls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    activeBtn: 'bg-emerald-600/30 text-emerald-200 border border-emerald-500/50',
  },
}

export function OverviewView({
  repoId,
  overview,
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

  if (loading && !overview) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-[#8b949e]">
        正在加载论文总览与章节进度...
      </div>
    )
  }

  if (!overview) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[#8b949e]">
        <FileText className="h-8 w-8 text-[#484f58]" />
        <p>请先在左侧选择或添加一个论文仓库</p>
      </div>
    )
  }

  const { stats, last_compile: compile } = overview
  const bibCount = stats.bib_issues ?? overview.bib_issues_count ?? 0
  const anonCount = stats.anon_issues ?? overview.anon_issues_count ?? 0
  const totalSections = effectiveSections.length || stats.total_sections
  const verifiedCount =
    effectiveSections.length > 0
      ? effectiveSections.filter((s) => s.status === 'verified').length
      : stats.verified_sections
  const progressPct =
    totalSections > 0 ? Math.round((verifiedCount / totalSections) * 100) : 0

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
      // Revert only if backend PATCH fails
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
        label: sec.title || sec.file,
        highlightBoxes: boxes,
      })
    } catch {
      onJumpToPdf(null, { openPane: true, label: sec.title || sec.file })
    } finally {
      setLocatingFile(null)
    }
  }

  return (
    <div className="space-y-5 p-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {/* Open Issues */}
        <button
          type="button"
          onClick={() => onNavigate('issues')}
          className="group rounded-xl border border-[#262c36] bg-[#161b22] p-4 text-left transition hover:border-[#3c4452]"
        >
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('overview.openIssues')}</span>
            <AlertCircle className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-[#e6edf3]">
              {stats.open_issues}
            </span>
            {stats.critical_issues > 0 ? (
              <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-300">
                {stats.critical_issues} Critical
              </span>
            ) : (
              <span className="text-[11px] text-emerald-400">0 Critical</span>
            )}
          </div>
          <div className="mt-1.5 text-[11px] text-[#8b949e] group-hover:text-sky-400">
            {t('overview.goIssues')}
          </div>
        </button>

        {/* Open PRs */}
        <button
          type="button"
          onClick={() => onNavigate('prs')}
          className="group rounded-xl border border-[#262c36] bg-[#161b22] p-4 text-left transition hover:border-[#3c4452]"
        >
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('overview.openPrs')}</span>
            <GitPullRequest className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-[#e6edf3]">
              {stats.open_prs}
            </span>
            <span className="text-[11px] text-[#8b949e]">
              {t('overview.appliedPrs', { n: stats.applied_prs })}
            </span>
          </div>
          <div className="mt-1.5 text-[11px] text-[#8b949e] group-hover:text-emerald-400">
            {t('overview.goPrs')}
          </div>
        </button>

        {/* Section Progress */}
        <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-4">
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('overview.sectionProgress')}</span>
            <CheckCircle2 className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-[#e6edf3]">
              {progressPct}%
            </span>
            <span className="text-[11px] text-[#8b949e]">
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

        {/* PDF & Overfull */}
        <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-4">
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('overview.pdfLayout')}</span>
            <FileText className="h-4 w-4 text-purple-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-[#e6edf3]">
              {compile?.pages != null ? t('overview.pagesUnit', { n: compile.pages }) : '—'}
            </span>
            {compile && (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  compile.overfull_count > 0
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {compile.overfull_count} Overfull
              </span>
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px]">
            <span className="text-[#8b949e]">
              {compile ? t('overview.engine', { e: compile.engine }) : t('overview.notCompiled')}
            </span>
            {compile?.pdf_path && (
              <button
                type="button"
                onClick={() => void onOpenPdf()}
                className="inline-flex items-center gap-1 font-medium text-sky-400 hover:text-sky-300"
              >
                {t('topbar.openPdf')} <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Bib & Anon Alerts */}
        <button
          type="button"
          onClick={() => onNavigate('bib-anon')}
          className="group rounded-xl border border-[#262c36] bg-[#161b22] p-4 text-left transition hover:border-[#3c4452]"
        >
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('overview.bibAnonAlerts')}</span>
            <ShieldAlert className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <div className="flex items-baseline gap-1">
              <span className="text-2xl font-bold tracking-tight text-[#e6edf3]">{bibCount}</span>
              <span className="text-[11px] text-cyan-300">Bib</span>
            </div>
            <span className="text-[#30363d]">/</span>
            <div className="flex items-baseline gap-1">
              <span
                className={`text-2xl font-bold tracking-tight ${
                  anonCount > 0 ? 'text-rose-400' : 'text-[#e6edf3]'
                }`}
              >
                {anonCount}
              </span>
              <span className="text-[11px] text-rose-300">Anon</span>
            </div>
          </div>
          <div className="mt-1.5 text-[11px] text-[#8b949e] group-hover:text-rose-300">
            {t('overview.goBibAnon')}
          </div>
        </button>
      </div>

      {/* Section Review Tracker */}
      <div className="rounded-xl border border-[#262c36] bg-[#161b22]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262c36] px-5 py-3.5">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
              <BookOpen className="h-4 w-4 text-sky-400" />
              {t('overview.trackerTitle')}
            </h3>
            <p className="mt-0.5 text-[11px] text-[#8b949e]">{t('overview.trackerDesc')}</p>
          </div>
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
            未发现章节文件。点击顶部「一键审计 (0 Token)」扫描仓库中的 .tex 文件。
          </div>
        ) : (
          <div className="divide-y divide-[#21262d]">
            {effectiveSections.map((sec) => {
              const isLocating = locatingFile === sec.file
              const nextStatus = NEXT_STATUS[sec.status] ?? 'in_progress'
              const StatusIcon = STATUS_META[sec.status]?.icon ?? Circle

              return (
                <div
                  key={sec.file}
                  data-section-row={sec.file}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 transition hover:bg-[#1c222d]/60"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleSetStatus(sec, nextStatus)}
                      title={`点击快速切换为「${STATUS_META[nextStatus].label}」`}
                      className="shrink-0 rounded-full p-1 transition hover:bg-[#262c36] active:scale-95"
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

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-xs font-semibold text-[#e6edf3]">
                          {sec.title || sec.file}
                        </span>
                        <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[11px] text-[#8b949e]">
                          {sec.file}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {/* Open issues count */}
                    {sec.open_issues > 0 ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('issues')}
                        className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20"
                      >
                        {sec.open_issues} Issues
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#484f58]">0 Issues</span>
                    )}

                    {/* Apple/Linear-Style Sliding Pill Segmented Control */}
                    <SectionStatusControl
                      value={sec.status}
                      onChange={(st) => void handleSetStatus(sec, st)}
                    />

                    {/* Jump to PDF section page */}
                    <button
                      type="button"
                      disabled={isLocating}
                      onClick={() => void handleJumpSectionPdf(sec)}
                      className="inline-flex items-center gap-1 rounded-md border border-purple-500/35 bg-purple-500/10 px-2 py-1 text-[11px] font-medium text-purple-200 hover:bg-purple-500/20 disabled:opacity-50"
                    >
                      {isLocating ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <FileSearch className="h-3 w-3 text-purple-300" />
                      )}
                      {t('overview.locatePdf')}
                    </button>

                    {/* Quick Agent Review Prompt for this section */}
                    <button
                      type="button"
                      onClick={() => onGenerateSectionPrompt(sec.file)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] font-medium text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-300"
                    >
                      <Sparkles className="h-3 w-3 text-sky-400" />
                      {t('overview.reviewPrompt')}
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
              <span className="font-semibold text-[#e6edf3]">最近编译与排版诊断</span>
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
                {showLogTail ? '收起日志' : '展开日志尾部'}
              </button>
            </div>
          </div>

          {compile.overfull_lines.length > 0 && (
            <div className="border-b border-[#21262d] px-5 py-3">
              <div className="mb-1.5 text-[11px] font-medium text-amber-300">
                Overfull \hbox 溢出警告 ({compile.overfull_lines.length})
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
                {compile.log_tail || '(无日志输出)'}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
