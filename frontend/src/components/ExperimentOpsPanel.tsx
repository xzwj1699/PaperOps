import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Database,
  FileCode2,
  GitPullRequest,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { DataBindingItem, ExperimentsOverviewResponse } from '../types'

interface ExperimentOpsPanelProps {
  repoId: string
  onJumpToWrite?: (file: string, line?: number) => void
  onOpenPr?: (prId: string, issueId?: string | null) => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

export function ExperimentOpsPanel({
  repoId,
  onJumpToWrite,
  onOpenPr,
  onToast,
}: ExperimentOpsPanelProps) {
  const { lang } = useI18n()
  const [data, setData] = useState<ExperimentsOverviewResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [showAddForm, setShowAddForm] = useState(false)
  const [showAllMentions, setShowAllMentions] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  // Add binding form fields
  const [label, setLabel] = useState('')
  const [dataFile, setDataFile] = useState('')
  const [selector, setSelector] = useState('')
  const [formatSpec, setFormatSpec] = useState('{value}')
  const [targetFile, setTargetFile] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!repoId) return
    setLoading(true)
    try {
      const res = await api.getExperimentsOverview(repoId)
      setData(res)
      if (!dataFile && res.data_files.length > 0) {
        setDataFile(res.data_files[0])
      }
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to load ExperimentOps' : '加载数据核对失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setLoading(false)
    }
  }, [dataFile, lang, onToast, repoId])

  useEffect(() => {
    void load()
  }, [repoId]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleCreateBinding = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!label.trim() || !dataFile.trim() || !selector.trim()) {
      setFormError(
        lang === 'en'
          ? 'Fill in metric label, raw data file, and key/column selector.'
          : '请填写指标名称、原始数据文件与键/列选择器。',
      )
      return
    }
    setSubmitting(true)
    setFormError(null)
    try {
      await api.createExperimentBinding(repoId, {
        label: label.trim(),
        data_file: dataFile.trim(),
        selector: selector.trim(),
        format_spec: formatSpec.trim() || '{value}',
        target_file: targetFile.trim() || undefined,
      })
      setLabel('')
      setSelector('')
      setFormatSpec('{value}')
      setTargetFile('')
      setShowAddForm(false)
      onToast?.(
        'success',
        lang === 'en' ? 'Data binding created & snapshot backed up' : '已建立数据绑定并备份快照',
      )
      await load()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleSyncPr = async (b: DataBindingItem) => {
    setBusyId(b.id)
    try {
      const res = await api.createBindingSyncPr(repoId, b.id)
      onToast?.(
        'success',
        lang === 'en'
          ? `Sync PR created (${res.updated_lines} line(s))`
          : `已生成数据同步 PR（涉及 ${res.updated_lines} 处）`,
      )
      await load()
      onOpenPr?.(res.pr.id, res.issue.id)
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to generate sync PR' : '生成同步 PR 失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyId(null)
    }
  }

  const handleAck = async (b: DataBindingItem) => {
    setBusyId(b.id)
    try {
      await api.acknowledgeBindingUpdate(repoId, b.id)
      onToast?.(
        'success',
        lang === 'en' ? 'Baseline snapshot updated' : '已确认更新基线快照',
      )
      await load()
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to acknowledge update' : '更新基线失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (b: DataBindingItem) => {
    setBusyId(b.id)
    try {
      await api.deleteExperimentBinding(repoId, b.id)
      await load()
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Delete failed' : '删除失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyId(null)
    }
  }

  const statusBadge = (status: DataBindingItem['status']) => {
    switch (status) {
      case 'synced':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-3 w-3" />
            {lang === 'en' ? 'Synced' : '已同步'}
          </span>
        )
      case 'paper_stale':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-3 w-3" />
            {lang === 'en' ? 'Paper Stale' : '论文数值过时'}
          </span>
        )
      case 'data_changed':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
            <History className="h-3 w-3" />
            {lang === 'en' ? 'Data Updated' : '原始数据已变'}
          </span>
        )
      case 'unmatched':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-500/15 px-2 py-0.5 text-[10px] font-medium text-[var(--po-text-muted)]">
            {lang === 'en' ? 'Not in TeX' : '未在正文匹配'}
          </span>
        )
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400">
            {lang === 'en' ? 'Source Error' : '数据源异常'}
          </span>
        )
    }
  }

  const alerts = data?.number_scan.inconsistency_alerts ?? []
  const bindings = data?.bindings ?? []
  const mentions = data?.number_scan.mentions ?? []

  return (
    <div data-experimentops-panel="true" className="space-y-4">
      {/* Section 1: Raw-Data Lineage Bindings */}
      <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--po-text-primary)]">
              <Database className="h-3.5 w-3.5 text-emerald-600" />
              {lang === 'en'
                ? 'Experiment Data Lineage & Drift Guard'
                : '实验数据血缘绑定与过时提醒'}
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--po-text-muted)]">
              {lang === 'en'
                ? 'Link JSON/CSV/TXT result files to paper claims. Raw files are automatically backed up on change, and stale LaTeX numbers can be updated via 1-click PR.'
                : '将仓库内的 JSON/CSV/TXT 原始实验结果与正文数值绑定；原始数据变动时自动留存快照，并支持一键生成 PR 修正论文中过时的数字。'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              {lang === 'en' ? 'Rescan' : '重新扫描'}
            </button>
            <button
              type="button"
              data-exp-add-binding-btn="true"
              onClick={() => setShowAddForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md bg-[#47A141] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#3d8d38]"
            >
              <Plus className="h-3 w-3" />
              {lang === 'en' ? 'Bind Data' : '绑定原始数据'}
            </button>
          </div>
        </div>

        {showAddForm && (
          <form
            onSubmit={handleCreateBinding}
            className="mt-3 grid grid-cols-1 gap-2.5 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3 text-xs sm:grid-cols-2"
          >
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Metric Label' : '指标名称'}
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={lang === 'en' ? 'e.g. Mixed-50K Strict Accuracy' : '例如：Mixed-50K 严格准确率'}
                className="w-full rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Raw Data File (in repo)' : '原始数据文件（仓库内相对路径）'}
              </label>
              {data && data.data_files.length > 0 ? (
                <select
                  value={dataFile}
                  onChange={(e) => setDataFile(e.target.value)}
                  className="w-full rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
                >
                  {data.data_files.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={dataFile}
                  onChange={(e) => setDataFile(e.target.value)}
                  placeholder="results/summary.json"
                  className="w-full rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
                />
              )}
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en'
                  ? 'Selector (JSON path or CSV row:col)'
                  : '字段选择器（JSON 路径或 CSV 行:列）'}
              </label>
              <input
                type="text"
                value={selector}
                onChange={(e) => setSelector(e.target.value)}
                placeholder="mixed50k.ours.acc  /  Ours:accuracy"
                className="w-full rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'LaTeX Format Template' : 'LaTeX 显示格式模板'}
              </label>
              <input
                type="text"
                value={formatSpec}
                onChange={(e) => setFormatSpec(e.target.value)}
                placeholder="{value:.2f}\%  /  {value:.1f}x"
                className="w-full rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en'
                  ? 'Restrict to specific .tex file (optional — leave blank to track across entire paper)'
                  : '限定目标 .tex 文件（可选，留空则全篇追踪）'}
              </label>
              <input
                type="text"
                value={targetFile}
                onChange={(e) => setTargetFile(e.target.value)}
                placeholder="sections/04_eval.tex"
                className="w-full rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
              />
            </div>

            {formError && (
              <div className="sm:col-span-2 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-600 dark:text-red-300">
                {formError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 sm:col-span-2">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="rounded-md border border-[var(--po-border)] px-2.5 py-1 text-[11px] text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)]"
              >
                {lang === 'en' ? 'Cancel' : '取消'}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1 rounded-md bg-[#47A141] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
                {lang === 'en' ? 'Save & Snapshot' : '保存并备份快照'}
              </button>
            </div>
          </form>
        )}

        {bindings.length === 0 ? (
          <div className="mt-3 rounded-md border border-dashed border-[var(--po-border)] px-3 py-4 text-center text-[11px] text-[var(--po-text-muted)]">
            {data && data.data_files.length > 0
              ? lang === 'en'
                ? `Detected ${data.data_files.length} data file(s) (${data.data_files.slice(0, 3).join(', ')}). Click "Bind Data" to track key metrics with automatic snapshot backups.`
                : `已发现 ${data.data_files.length} 个原始数据文件（${data.data_files.slice(0, 3).join(', ')}）。点击「绑定原始数据」即可追踪核心指标并自动留存改动快照。`
              : lang === 'en'
                ? 'No JSON/CSV/TXT experiment result files in this repo yet. Add a results file (or keep using the automatic cross-section number checker below).'
                : '当前仓库暂无 JSON/CSV/TXT 原始实验文件；如需追踪数据源，可将结果文件放入仓库（如 results/metrics.json），或直接使用下方的跨章节数值核对。'}
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            {bindings.map((b) => {
              const isBusy = busyId === b.id
              return (
                <div
                  key={b.id}
                  data-exp-binding-id={b.id}
                  className="rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[var(--po-text-primary)]">
                          {b.label}
                        </span>
                        {statusBadge(b.status)}
                        <span className="rounded bg-[var(--po-bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--po-text-muted)]">
                          {b.history.length} {lang === 'en' ? 'snapshots' : '份快照'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--po-text-muted)]">
                        <span>
                          {b.data_file} → {b.selector}
                        </span>
                        <span>|</span>
                        {b.data_changed ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-300">
                            <span className="line-through opacity-70">{b.last_value}</span>
                            <ArrowRight className="h-3 w-3" />
                            <span>{b.current_value}</span>
                          </span>
                        ) : (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            {b.current_value ?? b.last_value}
                          </span>
                        )}
                      </div>
                      {b.error && (
                        <div className="text-[11px] text-red-500">{b.error}</div>
                      )}
                      {b.stale_occurrences.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-[10px] text-amber-600 dark:text-amber-300">
                            {lang === 'en' ? 'Stale in paper:' : '论文过时位置：'}
                          </span>
                          {b.stale_occurrences.slice(0, 6).map((occ, idx) => (
                            <button
                              key={`${occ.file}:${occ.line}:${idx}`}
                              type="button"
                              onClick={() => onJumpToWrite?.(occ.file, occ.line)}
                              className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                            >
                              {occ.file}:{occ.line}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {b.status === 'paper_stale' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleSyncPr(b)}
                          className="inline-flex items-center gap-1 rounded-md bg-[#47A141] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <GitPullRequest className="h-3 w-3" />
                          )}
                          {lang === 'en' ? 'Generate Sync PR' : '一键生成同步 PR'}
                        </button>
                      )}
                      {(b.status === 'data_changed' || b.status === 'paper_stale') && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAck(b)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2 py-1 text-[11px] text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)] disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          {lang === 'en' ? 'Ack' : '确认基线'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(b)}
                        title={lang === 'en' ? 'Remove binding' : '删除绑定'}
                        className="rounded-md border border-[var(--po-border)] p-1 text-[var(--po-text-muted)] hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Section 2: Automatic Cross-Section Number Consistency Scanner */}
      <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--po-text-primary)]">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
              {lang === 'en'
                ? 'Cross-Section Number Consistency Check'
                : '跨章节数值一致性核对'}
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--po-text-muted)]">
              {lang === 'en'
                ? `Scanned ${data?.number_scan.total_mentions ?? 0} quantitative claims across sections to catch stale Abstract/Intro vs. Evaluation mismatches.`
                : `已扫描全篇 ${data?.number_scan.total_mentions ?? 0} 处量化指标（倍数 / 百分比 / 成本 / 延迟），自动识别摘要、引言与实验表之间的数值偏差。`}
            </p>
          </div>
          {mentions.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAllMentions((v) => !v)}
              className="rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
            >
              {showAllMentions
                ? lang === 'en'
                  ? 'Hide all extracted numbers'
                  : '收起全篇数值清单'
                : lang === 'en'
                  ? `View all ${mentions.length} numbers`
                  : `查看全篇 ${mentions.length} 处数值`}
            </button>
          )}
        </div>

        {alerts.length === 0 ? (
          <div className="mt-3 flex items-center gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {lang === 'en'
              ? 'No cross-section numeric drift detected across Abstract, Intro, and Evaluation.'
              : '暂未发现跨章节同类指标存在明显数值偏差。'}
          </div>
        ) : (
          <div className="mt-3 space-y-2.5">
            {alerts.map((al) => (
              <div
                key={al.id}
                className="rounded-md border border-amber-500/35 bg-amber-500/5 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      Δ{al.relative_diff_pct}%
                    </span>
                    <span className="font-mono font-semibold text-[var(--po-text-primary)]">
                      {al.a.raw_match} ↔ {al.b.raw_match}
                    </span>
                    <span className="text-[11px] text-[var(--po-text-muted)]">
                      ({al.shared_keywords.join(', ')})
                    </span>
                  </div>
                </div>

                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {[al.a, al.b].map((side, i) => (
                    <div
                      key={i}
                      className="rounded border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--po-text-muted)]">
                          {side.section}
                        </span>
                        <button
                          type="button"
                          onClick={() => onJumpToWrite?.(side.file, side.line)}
                          className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--po-accent)] hover:underline"
                        >
                          <FileCode2 className="h-3 w-3" />
                          {side.file}:{side.line}
                        </button>
                      </div>
                      <div className="mt-1 line-clamp-2 font-mono text-[11px] text-[var(--po-text-secondary)]">
                        {side.snippet}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {showAllMentions && mentions.length > 0 && (
          <div className="mt-3 max-h-72 overflow-y-auto rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)]">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 border-b border-[var(--po-border)] bg-[var(--po-bg-surface)] text-[10px] uppercase text-[var(--po-text-muted)]">
                <tr>
                  <th className="px-2.5 py-1.5">{lang === 'en' ? 'Section' : '章节'}</th>
                  <th className="px-2.5 py-1.5">{lang === 'en' ? 'Value' : '数值'}</th>
                  <th className="px-2.5 py-1.5">{lang === 'en' ? 'Location' : '位置'}</th>
                  <th className="px-2.5 py-1.5">{lang === 'en' ? 'Context' : '上下文'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--po-border)]">
                {mentions.map((m, idx) => (
                  <tr key={`${m.file}:${m.line}:${idx}`} className="hover:bg-[var(--po-bg-hover)]">
                    <td className="whitespace-nowrap px-2.5 py-1.5 text-[var(--po-text-muted)]">
                      {m.section}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 font-mono font-semibold text-[var(--po-text-primary)]">
                      {m.raw_match}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5">
                      <button
                        type="button"
                        onClick={() => onJumpToWrite?.(m.file, m.line)}
                        className="font-mono text-[var(--po-accent)] hover:underline"
                      >
                        {m.file}:{m.line}
                      </button>
                    </td>
                    <td className="max-w-xs truncate px-2.5 py-1.5 font-mono text-[var(--po-text-secondary)]">
                      {m.snippet}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
