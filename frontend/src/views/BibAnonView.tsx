import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileArchive,
  FileSearch,
  FileWarning,
  Globe,
  Hammer,
  Loader2,
  Package,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  VolumeX,
  XCircle,
} from 'lucide-react'
import { api } from '../api/client'
import { IssueStatusBadge, SeverityBadge, SourceBadge } from '../components/Badge'
import { CustomSelect, type CustomSelectOption } from '../components/CustomSelect'
import { ExperimentOpsPanel } from '../components/ExperimentOpsPanel'
import { MarkdownBody } from '../components/MarkdownBody'
import { useI18n } from '../i18n'
import type {
  CompileReport,
  HighlightBox,
  Issue,
  IssueStatus,
  PdfFormatCheckItem,
  PdfFormatCheckResponse,
} from '../types'
import { getIssueKind } from '../utils/issueKind'

type ChecksSubTab = 'format' | 'anon' | 'bib' | 'style' | 'numbers'

interface BibAnonViewProps {
  repoId: string
  issues: Issue[]
  compile: CompileReport | null
  runningAudit: boolean
  runningDblp: boolean
  compiling: boolean
  onRunAudit: () => Promise<void>
  onRunDblpAudit: () => Promise<void>
  onCompile: () => Promise<void>
  onUpdateStatus: (issueId: string, status: IssueStatus) => Promise<void>
  onMuteRule: (ruleId: string) => Promise<void>
  onGeneratePRPrompt: (issueIds: string[]) => void
  onOpenExport?: () => void
  onJumpToWrite?: (file: string, line?: number) => void
  onOpenPr?: (prId: string, issueId?: string | null) => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
}

export function BibAnonView({
  repoId,
  issues,
  compile,
  runningAudit,
  runningDblp,
  compiling,
  onRunAudit,
  onRunDblpAudit,
  onCompile,
  onUpdateStatus,
  onMuteRule,
  onGeneratePRPrompt,
  onOpenExport,
  onJumpToWrite,
  onOpenPr,
  onToast,
  onJumpToPdf,
}: BibAnonViewProps) {
  const { lang, t } = useI18n()
  const [activeSubTab, setActiveSubTab] = useState<ChecksSubTab>('format')
  const [showResolved, setShowResolved] = useState(false)
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [expandedCheckIds, setExpandedCheckIds] = useState<Set<string>>(new Set())
  const [busyId, setBusyId] = useState<string | null>(null)
  const [mutingRuleId, setMutingRuleId] = useState<string | null>(null)
  const [locatingId, setLocatingId] = useState<string | null>(null)

  // Local HotCRP/banal PDF format check state
  const [formatPreset, setFormatPreset] = useState<string>('')
  const [formatReport, setFormatReport] = useState<PdfFormatCheckResponse | null>(null)
  const [loadingFormat, setLoadingFormat] = useState(false)

  const loadFormatCheck = useCallback(
    async (presetOverride?: string) => {
      if (!repoId) return
      setLoadingFormat(true)
      try {
        const res = await api.getPdfFormatCheck(repoId, {
          preset: presetOverride || undefined,
        })
        setFormatReport(res)
        if (!presetOverride && res.preset?.id) {
          setFormatPreset(res.preset.id)
        }
      } catch {
        setFormatReport(null)
      } finally {
        setLoadingFormat(false)
      }
    },
    [repoId],
  )

  // Reset preset and fetch when switching repos or after a fresh compile
  useEffect(() => {
    setFormatPreset('')
    void loadFormatCheck('')
  }, [repoId, compile?.compiled_at, loadFormatCheck])

  const handlePresetChange = (nextPreset: string) => {
    setFormatPreset(nextPreset)
    void loadFormatCheck(nextPreset)
  }

  const handleRunAllChecks = async () => {
    await Promise.all([onRunAudit(), loadFormatCheck(formatPreset)])
  }

  const handleCompileAndRecheck = async () => {
    await onCompile()
    await loadFormatCheck(formatPreset)
  }

  const checkIssues = useMemo(
    () => issues.filter((i) => getIssueKind(i) === 'check'),
    [issues],
  )

  const openCounts = useMemo(() => {
    const openOnly = checkIssues.filter((i) => i.status === 'open' || i.status === 'pr_ready')
    return {
      style: openOnly.filter((i) => i.source !== 'bib' && i.source !== 'anon').length,
      bib: openOnly.filter((i) => i.source === 'bib').length,
      anon: openOnly.filter((i) => i.source === 'anon').length,
    }
  }, [checkIssues])

  const { bibChecks, anonChecks, arxivUpgrades, ruleGroups } = useMemo(() => {
    const visible = showResolved
      ? checkIssues
      : checkIssues.filter((i) => i.status === 'open' || i.status === 'pr_ready')

    const style = visible.filter((i) => i.source !== 'bib' && i.source !== 'anon')
    const bib = visible.filter((i) => i.source === 'bib')
    const anon = visible.filter((i) => i.source === 'anon')
    const arxiv = bib.filter(
      (i) =>
        `${i.title} ${i.rationale} ${i.rule_id}`.toLowerCase().includes('arxiv') ||
        `${i.title} ${i.rationale} ${i.rule_id}`.toLowerCase().includes('dblp'),
    )

    const groupMap = new Map<string, Issue[]>()
    for (const item of style) {
      const key = item.rule_id?.trim() || `${item.source}_general`
      const arr = groupMap.get(key) ?? []
      arr.push(item)
      groupMap.set(key, arr)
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

    return {
      bibChecks: bib,
      anonChecks: anon,
      arxivUpgrades: arxiv,
      ruleGroups: groups,
    }
  }, [checkIssues, showResolved])

  const presetOptions = useMemo<CustomSelectOption[]>(() => {
    const list = formatReport?.presets ?? []
    return list.map((p) => ({
      value: p.id,
      label: lang === 'en' ? p.name : p.name_zh,
    }))
  }, [formatReport?.presets, lang])

  const formatIssueCount =
    (formatReport?.summary?.fail_count ?? 0) + (formatReport?.summary?.warn_count ?? 0)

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

  const handleLocatePdf = async (issue: Issue) => {
    setLocatingId(issue.id)
    try {
      const ctx = await api.getFileContext(
        repoId,
        issue.file,
        issue.line_start,
        issue.line_end,
        4,
      )
      const boxes = ctx.highlight_boxes ?? []
      onJumpToPdf(boxes[0]?.page ?? ctx.estimated_page ?? null, {
        openPane: true,
        label: `${issue.file}:${issue.line_start}`,
        highlightBoxes: boxes,
      })
    } catch {
      onJumpToPdf(null, { openPane: true, label: `${issue.file}:${issue.line_start}` })
    } finally {
      setLocatingId(null)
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

  const toggleCheckItem = (id: string) => {
    setExpandedCheckIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderIssueCard = (issue: Issue) => {
    const isBusy = busyId === issue.id
    const isLocating = locatingId === issue.id
    return (
      <div
        key={issue.id}
        data-check-issue-id={issue.id}
        className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] p-4 transition hover:border-[var(--po-border-strong)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge severity={issue.severity} />
              <span className="text-xs font-semibold text-[var(--po-text-primary)]">
                {issue.title}
              </span>
              <IssueStatusBadge status={issue.status} />
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--po-text-muted)]">
              <span>
                {issue.file}:{issue.line_start}
                {issue.line_end > issue.line_start ? `-${issue.line_end}` : ''}
              </span>
              {issue.rule_id && (
                <span className="text-[var(--po-text-faint)]">#{issue.rule_id}</span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isLocating}
              onClick={() => void handleLocatePdf(issue)}
              className="inline-flex items-center gap-1 rounded border border-purple-500/35 bg-purple-500/10 px-2 py-1 text-[11px] text-purple-200 hover:bg-purple-500/20 disabled:opacity-50"
            >
              {isLocating ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <FileSearch className="h-3 w-3 text-purple-300" />
              )}
              {t('overview.locatePdf')}
            </button>
            {issue.status !== 'dismissed' ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'dismissed')}
                className="inline-flex items-center gap-1 rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-1 text-[11px] text-[var(--po-text-muted)] hover:border-red-500/40 hover:text-red-300 disabled:opacity-50"
              >
                <XCircle className="h-3 w-3" />
                {t('checks.ignore')}
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'open')}
                className="inline-flex items-center gap-1 rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-1 text-[11px] text-[var(--po-text-muted)] hover:text-[var(--po-text-primary)] disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" />
                {t('checks.restore')}
              </button>
            )}
          </div>
        </div>

        <div className="mt-2.5">
          <MarkdownBody
            content={issue.rationale}
            repoId={repoId}
            compact
            className="text-[var(--po-text-secondary)]"
          />
        </div>

        {issue.snippet && (
          <pre className="mt-2.5 overflow-x-auto rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--po-text-secondary)]">
            {issue.snippet}
          </pre>
        )}
      </div>
    )
  }

  const renderFormatRow = (item: PdfFormatCheckItem) => {
    const statusIcon =
      item.status === 'pass' ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
      ) : item.status === 'warn' ? (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      ) : (
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
      )

    const actualText = lang === 'en' ? item.actual : item.actual_zh || item.actual
    const expectedText = lang === 'en' ? item.expected : item.expected_zh || item.expected
    const detailText = lang === 'en' ? item.detail : item.detail_zh

    return (
      <div
        key={item.id}
        data-format-check-id={item.id}
        data-format-check-status={item.status}
        className={`flex flex-col gap-2 px-4 py-3 transition ${
          item.status === 'fail'
            ? 'bg-rose-500/[0.04]'
            : item.status === 'warn'
              ? 'bg-amber-500/[0.04]'
              : ''
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            {statusIcon}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-[var(--po-text-primary)]">
                  {lang === 'en' ? item.label : item.label_zh}
                </span>
                <span
                  className={`rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] font-medium ${
                    item.status === 'pass'
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
                      : item.status === 'warn'
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                        : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
                  }`}
                >
                  {actualText}
                </span>
                <span className="font-mono text-[10.5px] text-[var(--po-text-faint)]">
                  {lang === 'en' ? `req: ${expectedText}` : `要求: ${expectedText}`}
                </span>
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--po-text-secondary)]">
                {detailText}
              </p>

              {item.culprit_files && item.culprit_files.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {item.culprit_files.map((f) => (
                    <code
                      key={f}
                      className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10.5px] text-rose-400"
                    >
                      {f}
                    </code>
                  ))}
                </div>
              )}
            </div>
          </div>

          {item.pages && item.pages.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1">
              {item.pages.slice(0, 5).map((pno) => (
                <button
                  key={pno}
                  type="button"
                  onClick={() =>
                    onJumpToPdf(pno, {
                      openPane: true,
                      label: `${lang === 'en' ? item.label : item.label_zh} · P.${pno}`,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--po-text-secondary)] transition hover:border-[var(--po-accent)] hover:text-[var(--po-accent-text)]"
                >
                  P.{pno}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    )
  }

  const tabs: Array<{
    id: ChecksSubTab
    label: string
    count: number
    allClear: boolean
  }> = [
    {
      id: 'format',
      label: lang === 'en' ? 'PDF Format (HotCRP)' : 'PDF 格式合规',
      count: formatIssueCount,
      allClear: Boolean(formatReport?.available && formatReport.summary?.passed),
    },
    {
      id: 'anon',
      label: t('checks.tabAnon'),
      count: openCounts.anon,
      allClear: openCounts.anon === 0,
    },
    {
      id: 'bib',
      label: t('checks.tabBib'),
      count: openCounts.bib,
      allClear: openCounts.bib === 0,
    },
    {
      id: 'style',
      label: t('checks.tabStyle'),
      count: openCounts.style,
      allClear: openCounts.style === 0,
    },
    {
      id: 'numbers',
      label: lang === 'en' ? 'Numbers & Data' : '数值与数据核对',
      count: 0,
      allClear: false,
    },
  ]

  return (
    <div data-checks-view="true" className="space-y-4 p-5">
      {/* Row 1: Calm Single-Line Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--po-text-primary)]">
            <ShieldCheck className="h-4 w-4 text-[var(--po-accent)]" />
            {t('checks.title')}
          </h2>

          {presetOptions.length > 0 && (
            <div className="flex items-center gap-1.5">
              <CustomSelect
                size="xs"
                value={formatPreset || formatReport?.preset?.id || 'generic'}
                onChange={handlePresetChange}
                options={presetOptions}
                dataTestId="checks-format-preset"
                menuMinWidth={260}
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenExport && (
            <button
              type="button"
              data-checks-export-btn="true"
              onClick={onOpenExport}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
            >
              <FileArchive className="h-3.5 w-3.5 text-emerald-500" />
              {t('topbar.exportZip')}
            </button>
          )}

          <button
            type="button"
            disabled={runningAudit || loadingFormat}
            onClick={() => void handleRunAllChecks()}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-60"
          >
            {runningAudit || loadingFormat ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ScanSearch className="h-3.5 w-3.5" />
            )}
            {runningAudit || loadingFormat ? t('checks.runningAudit') : t('checks.runAudit')}
          </button>
        </div>
      </div>

      {/* Row 2: Unified Calm Segmented Tabs + Contextual Right Action */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--po-border)] pb-3">
        <div
          role="tablist"
          className="po-select-segmented inline-flex flex-wrap items-center rounded-lg p-0.5 text-xs"
        >
          {tabs.map((tab) => {
            const active = activeSubTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-checks-tab={tab.id}
                onClick={() => setActiveSubTab(tab.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition ${
                  active ? 'po-select-seg-active' : 'po-select-seg-idle'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count > 0 ? (
                  <span
                    className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-semibold ${
                      active
                        ? 'bg-amber-500/20 text-amber-400'
                        : 'bg-[var(--po-bg-elevated)] text-[var(--po-text-muted)]'
                    }`}
                  >
                    {tab.count}
                  </span>
                ) : tab.allClear ? (
                  <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                ) : null}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2">
          {activeSubTab === 'format' && (
            <button
              type="button"
              disabled={compiling}
              onClick={() => void handleCompileAndRecheck()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--po-text-secondary)] transition hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)] disabled:opacity-50"
            >
              {compiling ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Hammer className="h-3 w-3 text-purple-400" />
              )}
              {lang === 'en' ? 'Recompile PDF' : '重新编译 PDF'}
            </button>
          )}

          {activeSubTab !== 'format' && (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--po-text-muted)]">
              <input
                type="checkbox"
                checked={showResolved}
                onChange={(e) => setShowResolved(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[var(--po-border-strong)] accent-sky-500"
              />
              {t('bib.showResolved')}
            </label>
          )}

          {activeSubTab === 'bib' && (
            <button
              type="button"
              disabled={runningDblp}
              onClick={() => void onRunDblpAudit()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)] disabled:opacity-60"
            >
              {runningDblp ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Globe className="h-3 w-3 text-cyan-500" />
              )}
              {runningDblp ? t('bib.runningDblp') : t('bib.runDblp')}
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Local HotCRP/banal PDF Format Compliance */}
      {activeSubTab === 'format' && (
        <div data-checks-format-panel="true" className="space-y-3">
          {loadingFormat && !formatReport ? (
            <div className="flex items-center gap-2 rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-4 py-6 text-xs text-[var(--po-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--po-accent)]" />
              {lang === 'en' ? 'Inspecting PDF format (HotCRP checks)...' : '正在检查 PDF 格式规范...'}
            </div>
          ) : !formatReport || !formatReport.available ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-6 py-10 text-center">
              <FileWarning className="h-6 w-6 text-amber-500" />
              <div className="text-xs font-medium text-[var(--po-text-primary)]">
                {formatReport?.error ||
                  (lang === 'en'
                    ? 'No compiled PDF found yet.'
                    : '尚未找到已编译的 PDF 文件。')}
              </div>
              <button
                type="button"
                disabled={compiling}
                onClick={() => void handleCompileAndRecheck()}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {compiling ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Hammer className="h-3.5 w-3.5" />
                )}
                {lang === 'en' ? 'Compile PDF & Check' : '编译 PDF 并检查'}
              </button>
            </div>
          ) : (
            <>
              {/* Crisp 1-Line Verdict & Metrics Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-4 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {formatReport.summary?.passed ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                  ) : (formatReport.summary?.fail_count ?? 0) > 0 ? (
                    <XCircle className="h-4 w-4 shrink-0 text-rose-500" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--po-text-primary)]">
                      {formatReport.summary?.passed
                        ? lang === 'en'
                          ? `All ${formatReport.summary.pass_count} format checks passed`
                          : `全部 ${formatReport.summary.pass_count} 项格式检查通过`
                        : lang === 'en'
                          ? `${formatReport.summary?.fail_count ?? 0} error(s), ${formatReport.summary?.warn_count ?? 0} warning(s)`
                          : `${formatReport.summary?.fail_count ?? 0} 项不合规 · ${formatReport.summary?.warn_count ?? 0} 项警告`}
                    </div>
                    {formatReport.preset && (
                      <div className="mt-0.5 text-[11px] text-[var(--po-text-muted)]">
                        {lang === 'en' ? formatReport.preset.notes : formatReport.preset.notes_zh}
                      </div>
                    )}
                  </div>
                </div>

                {formatReport.summary && (
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--po-text-secondary)]">
                    <span className="rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2 py-0.5">
                      {formatReport.summary.total_pages}p
                    </span>
                    {formatReport.summary.body_font_size != null && (
                      <span className="rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2 py-0.5">
                        {formatReport.summary.body_font_size.toFixed(1)}pt
                        {formatReport.summary.median_leading != null
                          ? ` / ${formatReport.summary.median_leading.toFixed(1)}pt`
                          : ''}
                      </span>
                    )}
                    <span className="rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2 py-0.5">
                      {formatReport.summary.file_mb.toFixed(2)} MB
                    </span>
                    {compile && (
                      <span
                        className={`rounded-md border px-2 py-0.5 ${
                          compile.overfull_count > 0
                            ? 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                            : 'border-[var(--po-border)] bg-[var(--po-bg-canvas)]'
                        }`}
                      >
                        {compile.overfull_count} ovf
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Clean Checklist */}
              <div className="divide-y divide-[var(--po-border)] overflow-hidden rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)]">
                {[...formatReport.checks]
                  .sort((a, b) => {
                    const rank = { fail: 0, warn: 1, pass: 2 }
                    return rank[a.status] - rank[b.status]
                  })
                  .map(renderFormatRow)}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 2: Double-Blind Anonymity */}
      {activeSubTab === 'anon' && (
        <div className="space-y-3">
          {anonChecks.length > 0 && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => onGeneratePRPrompt(anonChecks.map((i) => i.id))}
                className="text-[11px] font-medium text-[var(--po-accent-text)] hover:underline"
              >
                {t('issues.bulkPrBtn', { n: anonChecks.length })} →
              </button>
            </div>
          )}

          {anonChecks.length === 0 ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-4 py-4 text-xs text-[var(--po-text-secondary)]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
              <span>{t('bib.anonPass')}</span>
            </div>
          ) : (
            <div className="space-y-2.5">{anonChecks.map(renderIssueCard)}</div>
          )}
        </div>
      )}

      {/* Tab 3: BibTeX & DBLP */}
      {activeSubTab === 'bib' && (
        <div className="space-y-3">
          {(arxivUpgrades.length > 0 || bibChecks.length > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--po-text-muted)]">
              <div className="flex items-center gap-2">
                <BookMarked className="h-3.5 w-3.5 text-cyan-500" />
                <span>
                  {t('bib.bibIssues')}:{' '}
                  <strong className="text-[var(--po-text-primary)]">{bibChecks.length}</strong>
                </span>
                {arxivUpgrades.length > 0 && (
                  <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-400">
                    {t('bib.arxivUpgrades')}: {arxivUpgrades.length}
                  </span>
                )}
              </div>
              {bibChecks.length > 0 && (
                <button
                  type="button"
                  onClick={() => onGeneratePRPrompt(bibChecks.map((i) => i.id))}
                  className="text-[11px] font-medium text-[var(--po-accent-text)] hover:underline"
                >
                  {t('issues.bulkPrBtn', { n: bibChecks.length })} →
                </button>
              )}
            </div>
          )}

          {bibChecks.length === 0 ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-4 py-4 text-xs text-[var(--po-text-secondary)]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
              <span>{t('checks.passed')}</span>
            </div>
          ) : (
            <div className="space-y-2.5">{bibChecks.map(renderIssueCard)}</div>
          )}
        </div>
      )}

      {/* Tab 4: LaTeX & Style Rule Groups */}
      {activeSubTab === 'style' && (
        <div className="space-y-2.5">
          {ruleGroups.length === 0 ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-4 py-4 text-xs text-[var(--po-text-secondary)]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
              <span>{t('checks.styleEmpty')}</span>
            </div>
          ) : (
            ruleGroups.map((group) => {
              const isGroupOpen = expandedGroups.has(group.ruleId)
              const isMuting = mutingRuleId === group.ruleId
              return (
                <div
                  key={group.ruleId}
                  data-rule-group={group.ruleId}
                  className="overflow-hidden rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-surface)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 hover:bg-[var(--po-bg-hover)]">
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.ruleId)}
                      className="flex min-w-[220px] flex-1 items-start gap-2.5 text-left"
                    >
                      {isGroupOpen ? (
                        <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-[var(--po-accent)]" />
                      ) : (
                        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-[var(--po-text-muted)]" />
                      )}
                      <Package className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--po-text-muted)]" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code className="break-all rounded border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--po-text-primary)]">
                            {group.ruleId}
                          </code>
                          <span
                            data-rule-count-pill="true"
                            className="shrink-0 whitespace-nowrap rounded-full border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--po-text-primary)]"
                          >
                            {t('issues.itemsCount', { n: group.items.length })}
                          </span>
                          <SourceBadge source={group.source} />
                          <SeverityBadge severity={group.severity} />
                        </div>
                        {group.sampleTitle && (
                          <p className="truncate text-[11px] text-[var(--po-text-muted)]">
                            {group.sampleTitle}
                          </p>
                        )}
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.ruleId)}
                        className="shrink-0 whitespace-nowrap rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
                      >
                        {isGroupOpen ? t('issues.collapseGroup') : t('issues.expandGroup')}
                      </button>
                      <button
                        type="button"
                        data-mute-rule={group.ruleId}
                        disabled={isMuting}
                        onClick={() => void handleMuteRuleClick(group.ruleId)}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50"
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
                    <div className="divide-y divide-[var(--po-border)] border-t border-[var(--po-border)] bg-[var(--po-bg-canvas)]">
                      {group.items.map((item) => {
                        const expanded = expandedCheckIds.has(item.id)
                        const isBusy = busyId === item.id
                        const isLocating = locatingId === item.id
                        return (
                          <div key={item.id} className="px-4 py-2.5 hover:bg-[var(--po-bg-hover)]">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => toggleCheckItem(item.id)}
                                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                              >
                                {expanded ? (
                                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--po-text-muted)]" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--po-text-muted)]" />
                                )}
                                <span className="rounded border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--po-text-secondary)]">
                                  {item.file}:{item.line_start}
                                </span>
                                <span className="truncate text-xs text-[var(--po-text-primary)]">
                                  {item.title}
                                </span>
                                <IssueStatusBadge status={item.status} />
                              </button>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isLocating}
                                  onClick={() => void handleLocatePdf(item)}
                                  className="inline-flex items-center gap-1 rounded border border-purple-500/35 bg-purple-500/10 px-2 py-1 text-[11px] text-purple-200 hover:bg-purple-500/20 disabled:opacity-50"
                                >
                                  {isLocating ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <FileSearch className="h-3 w-3 text-purple-300" />
                                  )}
                                  {t('overview.locatePdf')}
                                </button>
                                {item.status !== 'dismissed' ? (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleStatus(item.id, 'dismissed')}
                                    className="inline-flex items-center gap-1 rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-1 text-[11px] text-[var(--po-text-muted)] hover:border-red-500/40 hover:text-red-400 disabled:opacity-50"
                                  >
                                    <XCircle className="h-3 w-3" />
                                    {t('checks.ignore')}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleStatus(item.id, 'open')}
                                    className="inline-flex items-center gap-1 rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-elevated)] px-2 py-1 text-[11px] text-[var(--po-text-muted)] hover:text-[var(--po-text-primary)] disabled:opacity-50"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    {t('checks.restore')}
                                  </button>
                                )}
                              </div>
                            </div>

                            {expanded && (
                              <div className="mt-2.5 space-y-2 border-t border-[var(--po-border)] pt-2.5 pl-6">
                                <MarkdownBody
                                  content={item.rationale}
                                  repoId={repoId}
                                  compact
                                  className="text-[var(--po-text-secondary)]"
                                />
                                {item.snippet && (
                                  <pre className="overflow-x-auto rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--po-text-secondary)]">
                                    {item.snippet}
                                  </pre>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}

      {/* ==================== TAB 5: NUMBERS & EXPERIMENTOPS ==================== */}
      {activeSubTab === 'numbers' && (
        <ExperimentOpsPanel
          repoId={repoId}
          onJumpToWrite={onJumpToWrite}
          onOpenPr={onOpenPr}
          onToast={onToast}
        />
      )}
    </div>
  )
}
