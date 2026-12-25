import { useMemo, useState } from 'react'
import {
  BookMarked,
  CheckCircle2,
  EyeOff,
  FileSearch,
  Globe,
  Loader2,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react'
import { api } from '../api/client'
import { IssueStatusBadge, SeverityBadge } from '../components/Badge'
import { MarkdownBody } from '../components/MarkdownBody'
import { useI18n } from '../i18n'
import type { HighlightBox, Issue, IssueStatus } from '../types'

interface BibAnonViewProps {
  repoId: string
  issues: Issue[]
  runningDblp: boolean
  onRunDblpAudit: () => Promise<void>
  onUpdateStatus: (issueId: string, status: IssueStatus) => Promise<void>
  onGeneratePRPrompt: (issueIds: string[]) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
}

export function BibAnonView({
  repoId,
  issues,
  runningDblp,
  onRunDblpAudit,
  onUpdateStatus,
  onGeneratePRPrompt,
  onJumpToPdf,
}: BibAnonViewProps) {
  const { t } = useI18n()
  const [showResolved, setShowResolved] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [locatingId, setLocatingId] = useState<string | null>(null)

  const { anonIssues, bibIssues, arxivUpgrades } = useMemo(() => {
    const visible = showResolved
      ? issues
      : issues.filter((i) => i.status === 'open' || i.status === 'pr_ready')
    const anon = visible.filter((i) => i.source === 'anon')
    const bib = visible.filter((i) => i.source === 'bib')
    const arxiv = bib.filter((i) =>
      `${i.title} ${i.rationale} ${i.rule_id}`.toLowerCase().includes('arxiv') ||
      `${i.title} ${i.rationale} ${i.rule_id}`.toLowerCase().includes('dblp'),
    )
    return { anonIssues: anon, bibIssues: bib, arxivUpgrades: arxiv }
  }, [issues, showResolved])

  const handleStatus = async (id: string, status: IssueStatus) => {
    setBusyId(id)
    try {
      await onUpdateStatus(id, status)
    } finally {
      setBusyId(null)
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

  const renderIssueCard = (issue: Issue) => {
    const isBusy = busyId === issue.id
    const isLocating = locatingId === issue.id
    return (
      <div
        key={issue.id}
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
              定位 PDF
            </button>
            <button
              type="button"
              onClick={() => onGeneratePRPrompt([issue.id])}
              className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-300"
            >
              <Sparkles className="h-3 w-3 text-sky-400" />
              生成修复 PR 指令
            </button>
            {issue.status !== 'resolved' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleStatus(issue.id, 'resolved')}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
              >
                <CheckCircle2 className="h-3 w-3" />
                Resolve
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
          <MarkdownBody content={issue.rationale} compact className="text-[#c9d1d9]" />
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
    <div className="space-y-5 p-6">
      {/* Top Hero Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#262c36] bg-gradient-to-r from-[#161b22] via-[#161b22] to-cyan-950/30 p-5">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
            <BookMarked className="h-4 w-4 text-cyan-400" />
            {t('bib.title')}
          </h2>
          <p className="mt-1 text-xs text-[#8b949e]">{t('bib.desc')}</p>
        </div>

        <div className="flex items-center gap-2.5">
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
            disabled={runningDblp}
            onClick={() => void onRunDblpAudit()}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-cyan-500 disabled:opacity-60"
          >
            {runningDblp ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Globe className="h-3.5 w-3.5" />
            )}
            {runningDblp ? t('bib.runningDblp') : t('bib.runDblp')}
          </button>
        </div>
      </div>

      {/* Summary Metrics */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-4">
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>双盲匿名风险 (Anon)</span>
            <EyeOff className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold ${
                anonIssues.length > 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {anonIssues.length}
            </span>
            <span className="text-[11px] text-[#8b949e]">
              {anonIssues.length === 0 ? '双盲检查通过' : '投稿前务必清零'}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-4">
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>BibTeX 规范问题</span>
            <BookMarked className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-[#e6edf3]">{bibIssues.length}</span>
            <span className="text-[11px] text-[#8b949e]">条待整理条目</span>
          </div>
        </div>

        <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-4">
          <div className="flex items-center justify-between text-xs text-[#8b949e]">
            <span>arXiv / DBLP 升级建议</span>
            <Globe className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-sky-300">{arxivUpgrades.length}</span>
            <span className="text-[11px] text-[#8b949e]">可升级为正式出版版本</span>
          </div>
        </div>
      </div>

      {/* Section 1: Double-Blind Anonymity */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-300">
            <EyeOff className="h-3.5 w-3.5" />
            双盲匿名泄露排查 ({anonIssues.length})
          </h3>
          {anonIssues.length > 0 && (
            <button
              type="button"
              onClick={() => onGeneratePRPrompt(anonIssues.map((i) => i.id))}
              className="text-[11px] font-medium text-sky-400 hover:text-sky-300"
            >
              一键生成全部双盲修复 PR 指令 →
            </button>
          )}
        </div>

        {anonIssues.length === 0 ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3.5 text-xs text-emerald-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="leading-relaxed">
              未检测到未处理的双盲泄露风险（机构名、GitHub 实名链接、资助致谢或 PDF 作者元信息）。
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">{anonIssues.map(renderIssueCard)}</div>
        )}
      </div>

      {/* Section 2: BibTeX & DBLP */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-cyan-300">
            <BookMarked className="h-3.5 w-3.5" />
            BibTeX 体检 &amp; DBLP 正式版升级建议 ({bibIssues.length})
          </h3>
          {bibIssues.length > 0 && (
            <button
              type="button"
              onClick={() => onGeneratePRPrompt(bibIssues.map((i) => i.id))}
              className="text-[11px] font-medium text-sky-400 hover:text-sky-300"
            >
              一键生成全部 BibTeX 修复 PR 指令 →
            </button>
          )}
        </div>

        {bibIssues.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 px-4 py-8 text-center text-xs text-[#8b949e]">
            当前无未处理的 BibTeX 问题。点击右上角「运行 DBLP 联网查正式版」检测 arXiv 条目是否已正式发表。
          </div>
        ) : (
          <div className="space-y-2.5">{bibIssues.map(renderIssueCard)}</div>
        )}
      </div>
    </div>
  )
}
