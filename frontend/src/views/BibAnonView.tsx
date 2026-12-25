import { useMemo, useState } from 'react'
import {
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  EyeOff,
  FileSearch,
  FileText,
  Globe,
  Hammer,
  Loader2,
  Package,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  VolumeX,
  XCircle,
} from 'lucide-react'
import { api } from '../api/client'
import { IssueStatusBadge, SeverityBadge, SourceBadge } from '../components/Badge'
import { MarkdownBody } from '../components/MarkdownBody'
import { useI18n } from '../i18n'
import type { CompileReport, HighlightBox, Issue, IssueStatus } from '../types'
import { getIssueKind } from '../utils/issueKind'

type ChecksSubTab = 'style' | 'bib' | 'anon'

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
  onJumpToPdf,
}: BibAnonViewProps) {
  const { t } = useI18n()
  const [activeSubTab, setActiveSubTab] = useState<ChecksSubTab>('style')
  const [showResolved, setShowResolved] = useState(false)
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [expandedCheckIds, setExpandedCheckIds] = useState<Set<string>>(new Set())
  const [busyId, setBusyId] = useState<string | null>(null)
  const [mutingRuleId, setMutingRuleId] = useState<string | null>(null)
  const [locatingId, setLocatingId] = useState<string | null>(null)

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

  const { styleChecks, bibChecks, anonChecks, arxivUpgrades, ruleGroups } = useMemo(() => {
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
      styleChecks: style,
      bibChecks: bib,
      anonChecks: anon,
      arxivUpgrades: arxiv,
      ruleGroups: groups,
    }
  }, [checkIssues, showResolved])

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
        6,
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
        className="rounded-lg border border-[#262c36] bg-[#161b22] p-4 transition hover:border-[#3c4452]"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge severity={issue.severity} />
              <span className="text-xs font-semibold text-[#e6edf3]">{issue.title}</span>
              <IssueStatusBadge status={issue.status} />
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] text-[#8b949e]">
              <span>
                {issue.file}:{issue.line_start}
                {issue.line_end > issue.line_start ? `-${issue.line_end}` : ''}
              </span>
              {issue.rule_id && <span className="text-[#6e7681]">#{issue.rule_id}</span>}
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
            <button
              type="button"
              onClick={() => onGeneratePRPrompt([issue.id])}
              className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-300"
            >
              <Sparkles className="h-3 w-3 text-sky-400" />
              {t('issues.prPrompt')}
            </button>
            {issue.status !== 'resolved' ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'resolved')}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
              >
                <CheckCircle2 className="h-3 w-3" />
                Resolve
              </button>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'open')}
                className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#8b949e] hover:text-[#e6edf3]"
              >
                <RotateCcw className="h-3 w-3" />
                Reopen
              </button>
            )}
            {issue.status !== 'dismissed' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'dismissed')}
                className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#8b949e] hover:text-red-300"
              >
                <XCircle className="h-3 w-3" />
                Dismiss
              </button>
            )}
          </div>
        </div>

        <div className="mt-2.5">
          <MarkdownBody content={issue.rationale} repoId={repoId} compact className="text-[#c9d1d9]" />
        </div>

        {issue.snippet && (
          <pre className="mt-2.5 overflow-x-auto rounded-md border border-[#262c36] bg-[#0d1117] p-2.5 font-mono text-[11px] leading-relaxed text-[#c9d1d9]">
            {issue.snippet}
          </pre>
        )}
      </div>
    )
  }

  return (
    <div data-checks-view="true" className="space-y-5 p-6">
      {/* Top Hero Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#262c36] bg-gradient-to-r from-[#161b22] via-[#161b22] to-emerald-950/25 p-5">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            {t('checks.title')}
          </h2>
          <p className="mt-1 text-xs text-[#8b949e]">{t('checks.desc')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#8b949e]">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => setShowResolved(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
            />
            {t('bib.showResolved')}
          </label>

          <button
            type="button"
            disabled={runningAudit}
            onClick={() => void onRunAudit()}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-500 disabled:opacity-60"
          >
            {runningAudit ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ScanSearch className="h-3.5 w-3.5" />
            )}
            {runningAudit ? t('checks.runningAudit') : t('checks.runAudit')}
          </button>
        </div>
      </div>

      {/* 4 Crisp CI Status Chips */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* Chip 1: LaTeX & Style */}
        <button
          type="button"
          data-checks-chip="style"
          onClick={() => setActiveSubTab('style')}
          className={`rounded-xl border p-3.5 text-left transition ${
            activeSubTab === 'style'
              ? 'border-sky-500/50 bg-[#18202c] ring-1 ring-sky-500/30'
              : 'border-[#262c36] bg-[#161b22] hover:border-[#3c4452]'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('checks.chipStyle')}</span>
            <Package className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold ${
                openCounts.style > 0 ? 'text-amber-300' : 'text-emerald-400'
              }`}
            >
              {openCounts.style}
            </span>
            <span className="text-[11px] text-[#8b949e]">
              {openCounts.style === 0
                ? t('checks.passed')
                : t('checks.openItems', { n: openCounts.style })}
            </span>
          </div>
        </button>

        {/* Chip 2: BibTeX */}
        <button
          type="button"
          data-checks-chip="bib"
          onClick={() => setActiveSubTab('bib')}
          className={`rounded-xl border p-3.5 text-left transition ${
            activeSubTab === 'bib'
              ? 'border-cyan-500/50 bg-[#142029] ring-1 ring-cyan-500/30'
              : 'border-[#262c36] bg-[#161b22] hover:border-[#3c4452]'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('checks.chipBib')}</span>
            <BookMarked className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold ${
                openCounts.bib > 0 ? 'text-cyan-300' : 'text-emerald-400'
              }`}
            >
              {openCounts.bib}
            </span>
            <span className="text-[11px] text-[#8b949e]">
              {openCounts.bib === 0
                ? t('checks.passed')
                : t('checks.openItems', { n: openCounts.bib })}
            </span>
          </div>
        </button>

        {/* Chip 3: Double-Blind Anonymity */}
        <button
          type="button"
          data-checks-chip="anon"
          onClick={() => setActiveSubTab('anon')}
          className={`rounded-xl border p-3.5 text-left transition ${
            activeSubTab === 'anon'
              ? 'border-rose-500/50 bg-[#24161c] ring-1 ring-rose-500/30'
              : 'border-[#262c36] bg-[#161b22] hover:border-[#3c4452]'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('checks.chipAnon')}</span>
            <EyeOff className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold ${
                openCounts.anon > 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {openCounts.anon}
            </span>
            <span className="text-[11px] text-[#8b949e]">
              {openCounts.anon === 0 ? t('bib.anonPass') : t('bib.anonWarn')}
            </span>
          </div>
        </button>

        {/* Chip 4: PDF Layout */}
        <div
          data-checks-chip="pdf"
          className="rounded-xl border border-[#262c36] bg-[#161b22] p-3.5"
        >
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>{t('checks.chipPdf')}</span>
            <FileText className="h-4 w-4 text-purple-400" />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-[#e6edf3]">
                {compile?.pages != null ? `${compile.pages}p` : '—'}
              </span>
              {compile ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                    compile.overfull_count > 0
                      ? 'bg-amber-500/15 text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-300'
                  }`}
                >
                  {compile.overfull_count} ovf
                </span>
              ) : (
                <span className="text-[11px] text-[#8b949e]">{t('checks.pdfNotCompiled')}</span>
              )}
            </div>

            <button
              type="button"
              disabled={compiling}
              onClick={() => void onCompile()}
              className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[10px] font-medium text-[#c9d1d9] hover:border-purple-500/50 hover:text-purple-200 disabled:opacity-50"
            >
              {compiling ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Hammer className="h-3 w-3 text-purple-300" />
              )}
              {t('checks.pdfCompileNow')}
            </button>
          </div>
        </div>
      </div>

      {/* 3 Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262c36] pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'style', label: t('checks.tabStyle'), count: styleChecks.length },
              { id: 'bib', label: t('checks.tabBib'), count: bibChecks.length },
              { id: 'anon', label: t('checks.tabAnon'), count: anonChecks.length },
            ] as const
          ).map((tab) => {
            const active = activeSubTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                data-checks-tab={tab.id}
                onClick={() => setActiveSubTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-[#1c2330] text-[#e6edf3] ring-1 ring-sky-500/45'
                    : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                    active ? 'bg-sky-500/20 text-sky-200' : 'bg-[#21262d] text-[#8b949e]'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            )
          })}
        </div>

        {activeSubTab === 'bib' && (
          <button
            type="button"
            disabled={runningDblp}
            onClick={() => void onRunDblpAudit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-cyan-500 disabled:opacity-60"
          >
            {runningDblp ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Globe className="h-3.5 w-3.5" />
            )}
            {runningDblp ? t('bib.runningDblp') : t('bib.runDblp')}
          </button>
        )}
      </div>

      {/* Sub-Tab 1: LaTeX & Style Rule Groups */}
      {activeSubTab === 'style' && (
        <div className="space-y-2.5">
          {ruleGroups.length === 0 ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-4 text-xs text-emerald-300">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{t('checks.styleEmpty')}</p>
            </div>
          ) : (
            ruleGroups.map((group) => {
              const isGroupOpen = expandedGroups.has(group.ruleId)
              const isMuting = mutingRuleId === group.ruleId
              return (
                <div
                  key={group.ruleId}
                  data-rule-group={group.ruleId}
                  className="overflow-hidden rounded-xl border border-[#262c36] bg-[#131820]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 hover:bg-[#1a202c]/70">
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.ruleId)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      {isGroupOpen ? (
                        <ChevronDown className="h-4 w-4 shrink-0 text-sky-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 text-[#8b949e]" />
                      )}
                      <Package className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="text-xs font-semibold text-[#c9d1d9]">
                        {t('issues.ruleGroupLabel')} ·{' '}
                        <code className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[11px] text-amber-200/90">
                          {group.ruleId}
                        </code>
                      </span>
                      <span className="rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#e6edf3]">
                        {t('issues.itemsCount', { n: group.items.length })}
                      </span>
                      <SourceBadge source={group.source} />
                      <SeverityBadge severity={group.severity} />
                      <span className="hidden truncate text-[11px] text-[#8b949e] lg:inline">
                        {group.sampleTitle}
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.ruleId)}
                        className="rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
                      >
                        {isGroupOpen ? t('issues.collapseGroup') : t('issues.expandGroup')}
                      </button>
                      <button
                        type="button"
                        data-mute-rule={group.ruleId}
                        disabled={isMuting}
                        onClick={() => void handleMuteRuleClick(group.ruleId)}
                        className="inline-flex items-center gap-1 rounded-md border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50"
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
                    <div className="divide-y divide-[#21262d] border-t border-[#262c36] bg-[#161b22]">
                      {group.items.map((item) => {
                        const expanded = expandedCheckIds.has(item.id)
                        const isBusy = busyId === item.id
                        const isLocating = locatingId === item.id
                        return (
                          <div key={item.id} className="px-4 py-2.5 hover:bg-[#1c222d]/40">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => toggleCheckItem(item.id)}
                                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                              >
                                {expanded ? (
                                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />
                                )}
                                <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[11px] text-[#c9d1d9]">
                                  {item.file}:{item.line_start}
                                </span>
                                <span className="truncate text-xs text-[#e6edf3]">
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
                                {item.status !== 'resolved' ? (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleStatus(item.id, 'resolved')}
                                    className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                                  >
                                    <CheckCircle2 className="h-3 w-3" />
                                    Resolve
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleStatus(item.id, 'open')}
                                    className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#8b949e] hover:text-[#e6edf3]"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Reopen
                                  </button>
                                )}
                                {item.status !== 'dismissed' && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleStatus(item.id, 'dismissed')}
                                    className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#8b949e] hover:text-red-300"
                                  >
                                    <XCircle className="h-3 w-3" />
                                    Dismiss
                                  </button>
                                )}
                              </div>
                            </div>

                            {expanded && (
                              <div className="mt-2.5 space-y-2 border-t border-[#21262d] pt-2.5 pl-6">
                                <MarkdownBody
                                  content={item.rationale}
                                  repoId={repoId}
                                  compact
                                  className="text-[#c9d1d9]"
                                />
                                {item.snippet && (
                                  <pre className="overflow-x-auto rounded-md border border-[#262c36] bg-[#0d1117] p-2.5 font-mono text-[11px] leading-relaxed text-[#c9d1d9]">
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

      {/* Sub-Tab 2: BibTeX & DBLP */}
      {activeSubTab === 'bib' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-[#8b949e]">
              <BookMarked className="h-3.5 w-3.5 text-cyan-400" />
              <span>
                {t('bib.bibIssues')}: <strong className="text-[#e6edf3]">{bibChecks.length}</strong>
              </span>
              {arxivUpgrades.length > 0 && (
                <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                  {t('bib.arxivUpgrades')}: {arxivUpgrades.length}
                </span>
              )}
            </div>
            {bibChecks.length > 0 && (
              <button
                type="button"
                onClick={() => onGeneratePRPrompt(bibChecks.map((i) => i.id))}
                className="text-[11px] font-medium text-sky-400 hover:text-sky-300"
              >
                {t('issues.bulkPrBtn', { n: bibChecks.length })} →
              </button>
            )}
          </div>

          {bibChecks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 px-4 py-8 text-center text-xs text-[#8b949e]">
              {t('checks.passed')} — {t('bib.runDblp')}
            </div>
          ) : (
            <div className="space-y-2.5">{bibChecks.map(renderIssueCard)}</div>
          )}
        </div>
      )}

      {/* Sub-Tab 3: Double-Blind Anonymity */}
      {activeSubTab === 'anon' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-300">
              <EyeOff className="h-3.5 w-3.5" />
              {t('bib.anonRisk')} ({anonChecks.length})
            </h3>
            {anonChecks.length > 0 && (
              <button
                type="button"
                onClick={() => onGeneratePRPrompt(anonChecks.map((i) => i.id))}
                className="text-[11px] font-medium text-sky-400 hover:text-sky-300"
              >
                {t('issues.bulkPrBtn', { n: anonChecks.length })} →
              </button>
            )}
          </div>

          {anonChecks.length === 0 ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3.5 text-xs text-emerald-300">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="leading-relaxed">{t('bib.anonPass')}</p>
            </div>
          ) : (
            <div className="space-y-2.5">{anonChecks.map(renderIssueCard)}</div>
          )}
        </div>
      )}
    </div>
  )
}
