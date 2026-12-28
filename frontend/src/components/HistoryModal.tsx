import { useCallback, useEffect, useState } from 'react'
import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileCode2,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Tag,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type {
  GitCommitDetailResponse,
  GitCommitSummary,
  GitDiffResponse,
  GitHistoryResponse,
  LatexdiffGenerateResponse,
} from '../types'
import { DiffViewer } from './DiffViewer'

interface HistoryModalProps {
  open: boolean
  repoId: string
  repoName?: string
  onClose: () => void
  onRestored?: (filePath: string) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

function formatCommitTime(iso: string, lang: 'zh' | 'en'): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const diffMs = Date.now() - d.getTime()
  const diffMin = Math.floor(diffMs / 60000)
  if (diffMin >= 0 && diffMin < 60) {
    return lang === 'en' ? `${Math.max(1, diffMin)}m ago` : `${Math.max(1, diffMin)} 分钟前`
  }
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr >= 0 && diffHr < 24) {
    return lang === 'en' ? `${diffHr}h ago` : `${diffHr} 小时前`
  }
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay >= 0 && diffDay < 14) {
    return lang === 'en' ? `${diffDay}d ago` : `${diffDay} 天前`
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function statusPillClass(status: string): string {
  const s = (status || 'M').toUpperCase()[0]
  if (s === 'A') return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
  if (s === 'D') return 'border-red-500/40 bg-red-500/15 text-red-300'
  if (s === 'R') return 'border-purple-500/40 bg-purple-500/15 text-purple-300'
  return 'border-amber-500/40 bg-amber-500/15 text-amber-300'
}

export function HistoryModal({
  open,
  repoId,
  repoName,
  onClose,
  onRestored,
  onToast,
}: HistoryModalProps) {
  const { lang, t } = useI18n()

  const [loadingHistory, setLoadingHistory] = useState(false)
  const [history, setHistory] = useState<GitHistoryResponse | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)

  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null)
  const [commitDetail, setCommitDetail] = useState<GitCommitDetailResponse | null>(null)
  const [loadingCommit, setLoadingCommit] = useState(false)

  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [compareMode, setCompareMode] = useState<'parent' | 'working'>('parent')
  const [diffData, setDiffData] = useState<GitDiffResponse | null>(null)
  const [loadingDiff, setLoadingDiff] = useState(false)
  const [diffError, setDiffError] = useState<string | null>(null)

  const [restoring, setRestoring] = useState(false)
  const [generatingDiffPdf, setGeneratingDiffPdf] = useState(false)
  const [latexdiffResult, setLatexdiffResult] = useState<LatexdiffGenerateResponse | null>(null)

  // One-click Git initialization state
  const [writeGitignore, setWriteGitignore] = useState(true)
  const [initializingGit, setInitializingGit] = useState(false)

  // Save Milestone inline form
  const [milestoneOpen, setMilestoneOpen] = useState(false)
  const [milestoneMsg, setMilestoneMsg] = useState('')
  const [milestoneTag, setMilestoneTag] = useState('')
  const [savingMilestone, setSavingMilestone] = useState(false)

  // Escape closes modal
  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [open, onClose])

  const loadHistory = useCallback(
    async (preserveSelection = false) => {
      setLoadingHistory(true)
      setHistoryError(null)
      try {
        const res = await api.getGitHistory(repoId, 40)
        setHistory(res)
        if (res.is_git_repo && res.commits.length > 0) {
          setSelectedCommitHash((prev) => {
            if (preserveSelection && prev && res.commits.some((c) => c.hash === prev)) {
              return prev
            }
            return res.commits[0].hash
          })
        } else {
          setSelectedCommitHash(null)
          setCommitDetail(null)
          setSelectedFile(null)
          setDiffData(null)
        }
      } catch (err) {
        setHistoryError(err instanceof Error ? err.message : 'Failed to load Git history')
      } finally {
        setLoadingHistory(false)
      }
    },
    [repoId],
  )

  useEffect(() => {
    if (!open) return
    setMilestoneOpen(false)
    setMilestoneMsg('')
    setMilestoneTag('')
    setCompareMode('parent')
    setLatexdiffResult(null)
    void loadHistory(false)
  }, [open, repoId, loadHistory])

  // Load selected commit detail
  useEffect(() => {
    if (!open || !selectedCommitHash) return
    let cancelled = false
    setLoadingCommit(true)
    setCommitDetail(null)
    setSelectedFile(null)
    setDiffData(null)
    setDiffError(null)
    setLatexdiffResult(null)

    void api
      .getGitCommit(repoId, selectedCommitHash)
      .then((detail) => {
        if (cancelled) return
        setCommitDetail(detail)
        if (detail.files.length > 0) {
          // Prefer a .tex/.bib file as default preview if available
          const preferred =
            detail.files.find((f) => /\.(tex|bib|sty|cls)$/i.test(f.path)) ?? detail.files[0]
          setSelectedFile(preferred.path)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDiffError(err instanceof Error ? err.message : 'Failed to load commit details')
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingCommit(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, repoId, selectedCommitHash])

  // Load diff for selected file + compareMode
  useEffect(() => {
    if (!open || !selectedCommitHash || !selectedFile) return
    let cancelled = false
    setLoadingDiff(true)
    setDiffError(null)
    setDiffData(null)

    void api
      .getGitDiff(repoId, selectedCommitHash, selectedFile, compareMode)
      .then((res) => {
        if (!cancelled) setDiffData(res)
      })
      .catch((err) => {
        if (!cancelled) {
          setDiffError(err instanceof Error ? err.message : 'Failed to load diff')
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, repoId, selectedCommitHash, selectedFile, compareMode])

  if (!open) return null

  const selectedCommit: GitCommitSummary | null =
    history?.commits.find((c) => c.hash === selectedCommitHash) ?? null

  const handleInitGit = async () => {
    if (initializingGit) return
    setInitializingGit(true)
    try {
      const res = await api.initGitRepo(repoId, {
        initial_message:
          lang === 'en' ? 'Initial paper snapshot' : 'Initial paper snapshot',
        write_gitignore: writeGitignore,
      })
      onToast(
        'success',
        lang === 'en' ? 'Git version control enabled' : '已启用本地 Git 版本控制',
        lang === 'en'
          ? `Branch ${res.branch} · ${res.short_hash} (${res.files_committed} files committed)`
          : `分支 ${res.branch} · 初始快照 ${res.short_hash}（已纳入 ${res.files_committed} 个文件）`,
      )
      await loadHistory(false)
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Failed to initialize Git' : '启用 Git 版本控制失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setInitializingGit(false)
    }
  }

  const handleSaveMilestone = async (e: React.FormEvent) => {
    e.preventDefault()
    const msg = milestoneMsg.trim()
    if (!msg || savingMilestone) return
    setSavingMilestone(true)
    try {
      const res = await api.createGitMilestone(repoId, msg, milestoneTag.trim() || null)
      setMilestoneMsg('')
      setMilestoneTag('')
      setMilestoneOpen(false)
      onToast(
        'success',
        lang === 'en'
          ? res.committed
            ? 'Milestone snapshot saved'
            : `Tagged HEAD as ${res.tagged}`
          : res.committed
            ? '里程碑快照已保存'
            : `已为当前版本打上标签 ${res.tagged}`,
        res.tagged ? `${res.short_hash ?? res.hash.slice(0, 7)} · ${res.tagged}` : res.short_hash,
      )
      await loadHistory(false)
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Failed to save milestone' : '保存里程碑失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSavingMilestone(false)
    }
  }

  const handleRestoreFile = async () => {
    if (!selectedCommit || !selectedFile || restoring) return
    const confirmed = window.confirm(
      t('history.restoreConfirm', {
        path: selectedFile,
        hash: selectedCommit.short_hash,
      }),
    )
    if (!confirmed) return
    setRestoring(true)
    try {
      await api.restoreGitFile(repoId, selectedCommit.hash, selectedFile)
      onRestored?.(selectedFile)
      onToast(
        'success',
        lang === 'en' ? `Restored ${selectedFile}` : `已恢复 ${selectedFile}`,
        lang === 'en'
          ? `Restored to commit ${selectedCommit.short_hash}`
          : `已安全恢复至提交 ${selectedCommit.short_hash} 的版本`,
      )
      await loadHistory(true)
      // Reload diff against working tree to reflect restored state
      const freshDiff = await api.getGitDiff(repoId, selectedCommit.hash, selectedFile, compareMode)
      setDiffData(freshDiff)
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Restore failed' : '恢复文件失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setRestoring(false)
    }
  }

  const diffLineCount = diffData
    ? Math.max(
        diffData.old_content.split('\n').length,
        diffData.new_content.split('\n').length,
        1,
      )
    : 1

  return (
    <div
      data-history-modal="true"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex h-[84vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117] shadow-2xl">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262c36] bg-[#161b22] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <History className="h-4 w-4 shrink-0 text-sky-400" />
            <h2 className="text-sm font-semibold text-[#e6edf3]">{t('history.title')}</h2>
            {repoName && (
              <span className="shrink-0 whitespace-nowrap rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[11px] text-[#8b949e]">
                {repoName}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingHistory}
              onClick={() => void loadHistory(true)}
              title={t('topbar.refresh')}
              className="rounded-md border border-[#30363d] bg-[#21262d] p-1.5 text-[#8b949e] hover:text-[#e6edf3] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close history modal"
              className="rounded-md p-1.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {loadingHistory && !history ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[#8b949e]">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            {t('history.loading')}
          </div>
        ) : historyError ? (
          <div className="flex flex-1 items-center justify-center p-8">
            <div className="max-w-md rounded-xl border border-red-500/40 bg-red-500/10 px-5 py-4 text-xs text-red-200">
              {historyError}
            </div>
          </div>
        ) : history && !history.is_git_repo ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8">
            <div className="w-full max-w-md space-y-4 rounded-xl border border-[#30363d] bg-[#161b22] p-6 text-center shadow-xl">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-500/35 bg-sky-500/12 text-sky-400">
                <GitBranch className="h-6 w-6" />
              </div>

              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold text-[#e6edf3]">
                  {t('history.notGitTitle')}
                </h3>
                <p className="text-xs leading-relaxed text-[#8b949e]">
                  {t('history.notGitDesc')}
                </p>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#262c36] bg-[#0d1117] px-3 py-2.5 text-left text-xs text-[#c9d1d9] transition hover:border-[#3c4452]">
                <input
                  type="checkbox"
                  data-history-init-gitignore="true"
                  checked={writeGitignore}
                  onChange={(e) => setWriteGitignore(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-[#30363d] accent-sky-500"
                />
                <span className="leading-snug">{t('history.initGitignore')}</span>
              </label>

              <button
                type="button"
                data-history-init-git-btn="true"
                disabled={initializingGit}
                onClick={() => void handleInitGit()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-50"
              >
                {initializingGit ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitBranch className="h-3.5 w-3.5" />
                )}
                {initializingGit ? t('history.initializing') : t('history.initBtn')}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left Pane: Branch Status + Save Milestone + Commit Timeline */}
            <aside className="flex w-[340px] shrink-0 flex-col border-r border-[#262c36] bg-[#0f141c]">
              {/* Branch & Dirty Status Bar */}
              <div className="space-y-2.5 border-b border-[#262c36] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-sky-200">
                      <GitBranch className="h-3 w-3 text-sky-400" />
                      {history?.branch || 'HEAD'}
                    </span>
                    {(history?.dirty_files.length ?? 0) > 0 ? (
                      <span className="inline-flex shrink-0 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-200">
                        {t('history.dirtyCount', { n: history?.dirty_files.length ?? 0 })}
                      </span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        {t('history.cleanWorking')}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    data-history-milestone-toggle="true"
                    onClick={() => setMilestoneOpen((v) => !v)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    {t('history.saveMilestone')}
                  </button>
                </div>

                {/* Inline Expandable Save Milestone Form */}
                {milestoneOpen && (
                  <form
                    onSubmit={handleSaveMilestone}
                    data-history-milestone-form="true"
                    className="space-y-2 rounded-lg border border-[#30363d] bg-[#161b22] p-2.5"
                  >
                    <input
                      type="text"
                      required
                      autoFocus
                      value={milestoneMsg}
                      onChange={(e) => setMilestoneMsg(e.target.value)}
                      placeholder={t('history.milestoneMsgPlaceholder')}
                      className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={milestoneTag}
                      onChange={(e) => setMilestoneTag(e.target.value)}
                      placeholder={t('history.milestoneTagPlaceholder')}
                      className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 font-mono text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setMilestoneOpen(false)}
                        className="rounded px-2 py-1 text-[11px] text-[#8b949e] hover:text-[#e6edf3]"
                      >
                        {t('repoModal.cancel')}
                      </button>
                      <button
                        type="submit"
                        disabled={!milestoneMsg.trim() || savingMilestone}
                        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {savingMilestone && <Loader2 className="h-3 w-3 animate-spin" />}
                        {savingMilestone
                          ? t('history.milestoneSaving')
                          : t('history.milestoneSubmit')}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Scrollable Commit Timeline */}
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {!history?.commits.length ? (
                  <div className="px-3 py-8 text-center text-xs text-[#6e7681]">
                    {t('history.emptyCommits')}
                  </div>
                ) : (
                  <div className="space-y-1">
                    {history.commits.map((c) => {
                      const active = c.hash === selectedCommitHash
                      return (
                        <button
                          key={c.hash}
                          type="button"
                          data-history-commit={c.short_hash}
                          onClick={() => setSelectedCommitHash(c.hash)}
                          className={`w-full rounded-lg border p-2.5 text-left transition ${
                            active
                              ? 'border-sky-500/50 bg-sky-500/12 ring-1 ring-sky-500/25'
                              : 'border-transparent bg-transparent hover:border-[#262c36] hover:bg-[#161b22]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="line-clamp-2 text-xs font-medium text-[#e6edf3]">
                              {c.subject}
                            </span>
                            <span className="shrink-0 whitespace-nowrap rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                              {c.short_hash}
                            </span>
                          </div>

                          {c.refs.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {c.refs.map((ref) => (
                                <span
                                  key={ref}
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.2 font-mono text-[9.5px] font-semibold text-amber-200"
                                >
                                  <Tag className="h-2.5 w-2.5" />
                                  {ref}
                                </span>
                              ))}
                            </div>
                          )}

                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#8b949e]">
                            <span className="flex min-w-0 items-center gap-1 truncate">
                              <Clock className="h-3 w-3 shrink-0 text-[#6e7681]" />
                              <span className="truncate">{formatCommitTime(c.date, lang)}</span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
                              <span className="text-[#8b949e]">{c.files_changed}f</span>
                              <span className="text-emerald-400">+{c.insertions}</span>
                              <span className="text-red-400">-{c.deletions}</span>
                            </span>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </aside>

            {/* Right Pane: Changed Files + DiffViewer + Restore */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#0d1117]">
              {!selectedCommit ? (
                <div className="flex flex-1 items-center justify-center text-xs text-[#6e7681]">
                  {t('history.selectCommit')}
                </div>
              ) : (
                <>
                  {/* Commit Header + Compare Mode Switcher */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262c36] bg-[#161b22]/70 px-4 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <GitCommitHorizontal className="h-4 w-4 shrink-0 text-sky-400" />
                        <span className="truncate text-xs font-semibold text-[#e6edf3]">
                          {selectedCommit.subject}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
                        <span className="font-mono text-sky-300">{selectedCommit.short_hash}</span>
                        <span>·</span>
                        <span>{selectedCommit.author}</span>
                        <span>·</span>
                        <span>{formatCommitTime(selectedCommit.date, lang)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center rounded-md border border-[#30363d] bg-[#0d1117] p-0.5 text-[11px]">
                        <button
                          type="button"
                          data-history-compare="parent"
                          onClick={() => setCompareMode('parent')}
                          className={`shrink-0 whitespace-nowrap rounded px-2.5 py-1 font-medium transition ${
                            compareMode === 'parent'
                              ? 'bg-[#21262d] text-[#e6edf3]'
                              : 'text-[#8b949e] hover:text-[#e6edf3]'
                          }`}
                        >
                          {t('history.compareParent')}
                        </button>
                        <button
                          type="button"
                          data-history-compare="working"
                          onClick={() => setCompareMode('working')}
                          className={`shrink-0 whitespace-nowrap rounded px-2.5 py-1 font-medium transition ${
                            compareMode === 'working'
                              ? 'bg-[#21262d] text-[#e6edf3]'
                              : 'text-[#8b949e] hover:text-[#e6edf3]'
                          }`}
                        >
                          {t('history.compareWorking')}
                        </button>
                      </div>

                      <button
                        type="button"
                        data-history-latexdiff-btn="true"
                        disabled={generatingDiffPdf}
                        onClick={async () => {
                          if (!selectedCommit) return
                          setGeneratingDiffPdf(true)
                          setLatexdiffResult(null)
                          try {
                            const res = await api.generateLatexdiff(repoId, selectedCommit.hash)
                            setLatexdiffResult(res)
                            onToast(
                              'success',
                              lang === 'en'
                                ? `Generated revision diff PDF (${res.pages ?? '?'}p)`
                                : `已生成红蓝修订对比 PDF（${res.pages ?? '?'} 页）`,
                              `${selectedCommit.short_hash} → Working`,
                            )
                          } catch (err) {
                            onToast(
                              'error',
                              lang === 'en' ? 'latexdiff PDF failed' : '生成 latexdiff PDF 失败',
                              err instanceof Error ? err.message : undefined,
                            )
                          } finally {
                            setGeneratingDiffPdf(false)
                          }
                        }}
                        title={
                          lang === 'en'
                            ? 'Compile red/blue latexdiff PDF comparing this commit to current manuscript'
                            : '以该历史版本为基线，一键编译带红删蓝增标记的 latexdiff 修订版 PDF'
                        }
                        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-purple-500/45 bg-purple-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-purple-200 transition hover:bg-purple-500/25 disabled:opacity-50"
                      >
                        {generatingDiffPdf ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileDiff className="h-3.5 w-3.5" />
                        )}
                        {generatingDiffPdf
                          ? lang === 'en'
                            ? 'Compiling diff PDF...'
                            : '正在编译修订 PDF...'
                          : lang === 'en'
                            ? 'Diff PDF (latexdiff)'
                            : '修订版 PDF (latexdiff)'}
                      </button>

                      {selectedFile && (
                        <button
                          type="button"
                          data-history-restore="true"
                          disabled={restoring}
                          onClick={() => void handleRestoreFile()}
                          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-amber-500/45 bg-amber-500/15 px-3 py-1.5 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
                        >
                          {restoring ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5" />
                          )}
                          {restoring ? t('history.restoring') : t('history.restoreFile')}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* latexdiff Revision PDF Result Bar */}
                  {latexdiffResult && (
                    <div
                      data-history-latexdiff-result="true"
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-500/35 bg-purple-500/12 px-4 py-2 text-xs text-purple-100"
                    >
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                        <span className="font-medium">
                          {lang === 'en'
                            ? `Revision PDF ready (${latexdiffResult.short_hash} → Current · ${latexdiffResult.pages ?? '?'}p)`
                            : `修订对比 PDF 已生成（${latexdiffResult.short_hash} → 当前版本 · ${latexdiffResult.pages ?? '?'} 页）`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <a
                          href={latexdiffResult.pdf_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-purple-400/45 bg-purple-500/20 px-2.5 py-1 text-[11px] font-semibold text-purple-100 hover:bg-purple-500/30"
                        >
                          <ExternalLink className="h-3 w-3" />
                          {lang === 'en' ? 'Preview PDF' : '预览 PDF'}
                        </a>
                        <a
                          href={`${latexdiffResult.pdf_url}?download=true`}
                          download={latexdiffResult.filename}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                        >
                          <Download className="h-3 w-3" />
                          {lang === 'en' ? 'Download' : '下载 PDF'}
                        </a>
                      </div>
                    </div>
                  )}

                  {/* Changed Files Bar */}
                  <div className="border-b border-[#262c36] bg-[#11161f] px-4 py-2">
                    {loadingCommit ? (
                      <div className="flex items-center gap-2 py-1 text-[11px] text-[#8b949e]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                        {t('history.loading')}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#6e7681]">
                          {t('history.changedFiles', { n: commitDetail?.files.length ?? 0 })}
                        </div>
                        <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                          {(commitDetail?.files ?? []).map((f) => {
                            const active = selectedFile === f.path
                            return (
                              <button
                                key={f.path}
                                type="button"
                                data-history-file={f.path}
                                onClick={() => setSelectedFile(f.path)}
                                className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[11px] transition ${
                                  active
                                    ? 'border-sky-500/55 bg-sky-500/15 text-sky-200'
                                    : 'border-[#262c36] bg-[#161b22] text-[#c9d1d9] hover:border-[#3c4452]'
                                }`}
                              >
                                <span
                                  className={`shrink-0 whitespace-nowrap rounded border px-1 text-[9.5px] font-bold ${statusPillClass(
                                    f.status,
                                  )}`}
                                >
                                  {f.status}
                                </span>
                                <span className="truncate">{f.path}</span>
                                <span className="shrink-0 text-[10px] text-emerald-400">
                                  +{f.insertions}
                                </span>
                                <span className="shrink-0 text-[10px] text-red-400">
                                  -{f.deletions}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Diff Content Area */}
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    {loadingDiff ? (
                      <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#8b949e]">
                        <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                        {t('history.loadingDiff')}
                      </div>
                    ) : diffError ? (
                      <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
                        {diffError}
                      </div>
                    ) : diffData ? (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
                          <FileDiff className="h-3.5 w-3.5 text-sky-400" />
                          <span className="rounded bg-[#161b22] px-2 py-0.5 font-mono text-[#c9d1d9]">
                            {diffData.old_label}
                          </span>
                          <span>→</span>
                          <span className="rounded bg-[#161b22] px-2 py-0.5 font-mono text-[#c9d1d9]">
                            {diffData.new_label}
                          </span>
                        </div>

                        {diffData.is_binary ? (
                          <div className="flex items-center gap-3 rounded-xl border border-[#262c36] bg-[#161b22] p-5 text-xs text-[#c9d1d9]">
                            <FileCode2 className="h-5 w-5 shrink-0 text-purple-400" />
                            <span>{t('history.binaryNotice')}</span>
                          </div>
                        ) : diffData.old_content === diffData.new_content ? (
                          <div className="flex items-center gap-2 rounded-xl border border-[#262c36] bg-[#161b22] p-5 text-xs text-[#8b949e]">
                            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                            <span>{t('history.noDiff')}</span>
                          </div>
                        ) : (
                          <DiffViewer
                            file={diffData.path}
                            lineStart={1}
                            lineEnd={diffLineCount}
                            originalText={diffData.old_content}
                            proposedText={diffData.new_content}
                            defaultViewMode="split"
                          />
                        )}
                      </div>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
