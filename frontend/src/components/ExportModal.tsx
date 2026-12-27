import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FileArchive,
  Loader2,
  PackageCheck,
  RefreshCw,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { ExportPreviewResponse } from '../types'

interface ExportModalProps {
  open: boolean
  repoId: string
  repoName?: string
  onClose: () => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function ExportModal({
  open,
  repoId,
  repoName,
  onClose,
  onToast,
}: ExportModalProps) {
  const { lang, t } = useI18n()

  const [stripComments, setStripComments] = useState(false)
  const [includeBbl, setIncludeBbl] = useState(true)
  const [activeTab, setActiveTab] = useState<'included' | 'excluded'>('included')

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<ExportPreviewResponse | null>(null)

  const [excludePaths, setExcludePaths] = useState<Set<string>>(() => new Set())
  const [extraIncludePaths, setExtraIncludePaths] = useState<Set<string>>(() => new Set())
  const [downloading, setDownloading] = useState(false)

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

  // Reset manual overrides when switching repo or re-opening modal
  useEffect(() => {
    if (open) {
      setExcludePaths(new Set())
      setExtraIncludePaths(new Set())
      setActiveTab('included')
    }
  }, [open, repoId])

  const loadPreview = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.getExportPreview(repoId, { stripComments, includeBbl })
      setPreview(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load export preview')
    } finally {
      setLoading(false)
    }
  }, [repoId, stripComments, includeBbl])

  useEffect(() => {
    if (!open) return
    void loadPreview()
  }, [open, loadPreview])

  const summary = useMemo(() => {
    if (!preview) {
      return {
        includedCount: 0,
        excludedCount: 0,
        totalBytes: 0,
        limitBytes: 52428800,
        pct: 0,
      }
    }
    let bytes = 0
    let includedCount = 0
    let excludedCount = 0

    for (const f of preview.included_files) {
      if (excludePaths.has(f.path)) {
        excludedCount += 1
      } else {
        includedCount += 1
        bytes += f.size
      }
    }
    for (const f of preview.excluded_files) {
      if (extraIncludePaths.has(f.path)) {
        includedCount += 1
        bytes += f.size
      } else {
        excludedCount += 1
      }
    }
    const limit = preview.arxiv_limit_bytes || 52428800
    const pct = Math.min(100, (bytes / limit) * 100)
    return {
      includedCount,
      excludedCount,
      totalBytes: bytes,
      limitBytes: limit,
      pct,
    }
  }, [preview, excludePaths, extraIncludePaths])

  if (!open) return null

  const toggleIncludedFile = (path: string) => {
    setExcludePaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const toggleExcludedFile = (path: string) => {
    setExtraIncludePaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const categoryLabel = (cat: string) => {
    switch (cat) {
      case 'tex':
        return t('export.catTex')
      case 'bib':
        return t('export.catBib')
      case 'bbl':
        return t('export.catBbl')
      case 'style':
        return t('export.catStyle')
      case 'figure':
        return t('export.catFigure')
      default:
        return t('export.catOther')
    }
  }

  const reasonLabel = (reason: string) => {
    switch (reason) {
      case 'build_artifact':
        return t('export.reasonBuild')
      case 'unreferenced_asset':
        return t('export.reasonUnreferenced')
      case 'vcs_or_meta':
        return t('export.reasonVcs')
      case 'output_pdf':
        return t('export.reasonPdf')
      default:
        return reason
    }
  }

  const handleDownload = async () => {
    if (downloading || summary.includedCount === 0) return
    setDownloading(true)
    try {
      const { blob, filename } = await api.downloadExportZip(repoId, {
        strip_comments: stripComments,
        include_bbl: includeBbl,
        exclude_paths: Array.from(excludePaths),
        extra_include_paths: Array.from(extraIncludePaths),
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)

      onToast(
        'success',
        lang === 'en' ? `Exported ${filename}` : `已导出投稿压缩包 ${filename}`,
        `${summary.includedCount} ${lang === 'en' ? 'files' : '个文件'} · ${formatBytes(blob.size)}`,
      )
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Export failed' : '导出投稿包失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setDownloading(false)
    }
  }

  const barColor =
    summary.pct >= 95
      ? 'bg-red-500'
      : summary.pct >= 70
        ? 'bg-amber-400'
        : 'bg-emerald-500'

  return (
    <div
      data-export-modal="true"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#262c36] bg-[#161b22] px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileArchive className="h-4 w-4 shrink-0 text-emerald-400" />
              <h2 className="text-sm font-semibold text-[#e6edf3]">{t('export.title')}</h2>
              {repoName && (
                <span className="shrink-0 whitespace-nowrap rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[11px] text-[#8b949e]">
                  {repoName}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-[#8b949e]">{t('export.subtitle')}</p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadPreview()}
              title={t('topbar.refresh')}
              className="rounded-md border border-[#30363d] bg-[#21262d] p-1.5 text-[#8b949e] hover:text-[#e6edf3] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close export modal"
              className="rounded-md p-1.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* Options */}
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#262c36] bg-[#161b22] p-3 transition hover:border-[#3c4452]">
              <input
                type="checkbox"
                data-export-strip-comments="true"
                checked={stripComments}
                onChange={(e) => setStripComments(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#e6edf3]">
                  {t('export.stripComments')}
                </div>
                <div className="mt-0.5 text-[11px] leading-relaxed text-[#8b949e]">
                  {t('export.stripCommentsHint')}
                </div>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#262c36] bg-[#161b22] p-3 transition hover:border-[#3c4452]">
              <input
                type="checkbox"
                data-export-include-bbl="true"
                checked={includeBbl}
                onChange={(e) => setIncludeBbl(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#e6edf3]">
                  {t('export.includeBbl')}
                </div>
                <div className="mt-0.5 text-[11px] leading-relaxed text-[#8b949e]">
                  {t('export.includeBblHint')}
                </div>
              </div>
            </label>
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
              {error}
            </div>
          )}

          {loading && !preview ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#8b949e]">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              {t('export.loading')}
            </div>
          ) : preview ? (
            <>
              {/* Summary Bar + arXiv 50 MB Meter */}
              <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-4">
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <div className="text-[11px] text-[#8b949e]">{t('export.includedCount')}</div>
                    <div className="mt-1 flex items-center gap-1.5 text-lg font-bold text-emerald-400">
                      <PackageCheck className="h-4 w-4" />
                      {summary.includedCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#8b949e]">{t('export.excludedCount')}</div>
                    <div className="mt-1 flex items-center gap-1.5 text-lg font-bold text-[#c9d1d9]">
                      <Archive className="h-4 w-4 text-[#8b949e]" />
                      {summary.excludedCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#8b949e]">{t('export.estSize')}</div>
                    <div className="mt-1 font-mono text-lg font-bold text-sky-300">
                      {formatBytes(summary.totalBytes)}
                    </div>
                  </div>
                </div>

                {/* arXiv 50 MB Limit Bar */}
                <div className="mt-3 space-y-1">
                  <div className="flex items-center justify-between text-[10.5px] text-[#8b949e]">
                    <span>{t('export.arxivLimit')}</span>
                    <span className="font-mono">
                      {formatBytes(summary.totalBytes)} / {formatBytes(summary.limitBytes)} (
                      {summary.pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0d1117]">
                    <div
                      className={`h-full rounded-full transition-all ${barColor}`}
                      style={{ width: `${Math.max(1.5, summary.pct)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Warnings */}
              {preview.warnings.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3">
                  {preview.warnings.map((w, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-2 text-xs text-amber-200"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Included / Excluded Tabs */}
              <div className="overflow-hidden rounded-xl border border-[#262c36] bg-[#11161f]">
                <div className="flex items-center gap-1 border-b border-[#262c36] bg-[#161b22] px-3 py-2">
                  <button
                    type="button"
                    data-export-tab="included"
                    onClick={() => setActiveTab('included')}
                    className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1 text-xs font-semibold transition ${
                      activeTab === 'included'
                        ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/35'
                        : 'text-[#8b949e] hover:text-[#e6edf3]'
                    }`}
                  >
                    {t('export.tabIncluded', { n: preview.included_files.length })}
                  </button>
                  <button
                    type="button"
                    data-export-tab="excluded"
                    onClick={() => setActiveTab('excluded')}
                    className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1 text-xs font-semibold transition ${
                      activeTab === 'excluded'
                        ? 'bg-[#21262d] text-[#e6edf3] ring-1 ring-[#30363d]'
                        : 'text-[#8b949e] hover:text-[#e6edf3]'
                    }`}
                  >
                    {t('export.tabExcluded', { n: preview.excluded_files.length })}
                  </button>
                </div>

                <div className="max-h-64 divide-y divide-[#21262d] overflow-y-auto text-xs">
                  {activeTab === 'included' ? (
                    preview.included_files.length === 0 ? (
                      <div className="px-4 py-8 text-center text-[#6e7681]">
                        {t('export.emptyIncluded')}
                      </div>
                    ) : (
                      preview.included_files.map((f) => {
                        const checked = !excludePaths.has(f.path)
                        return (
                          <label
                            key={f.path}
                            className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 transition hover:bg-[#161b22] ${
                              checked ? '' : 'opacity-50'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleIncludedFile(f.path)}
                                className="h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-emerald-500"
                              />
                              <span className="shrink-0 whitespace-nowrap rounded border border-[#30363d] bg-[#161b22] px-1.5 py-0.2 text-[10px] font-medium text-sky-300">
                                {categoryLabel(f.category)}
                              </span>
                              <span className="truncate font-mono text-[11.5px] text-[#e6edf3]">
                                {f.path}
                              </span>
                            </div>
                            <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-[#8b949e]">
                              {formatBytes(f.size)}
                            </span>
                          </label>
                        )
                      })
                    )
                  ) : preview.excluded_files.length === 0 ? (
                    <div className="px-4 py-8 text-center text-[#6e7681]">
                      {t('export.emptyExcluded')}
                    </div>
                  ) : (
                    preview.excluded_files.map((f) => {
                      const pulledIn = extraIncludePaths.has(f.path)
                      return (
                        <label
                          key={f.path}
                          className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 transition hover:bg-[#161b22]"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={pulledIn}
                              onChange={() => toggleExcludedFile(f.path)}
                              className="h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
                            />
                            <span
                              className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.2 text-[10px] font-medium ${
                                pulledIn
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                                  : 'border-[#30363d] bg-[#161b22] text-[#8b949e]'
                              }`}
                            >
                              {pulledIn ? t('export.manualInclude') : reasonLabel(f.reason)}
                            </span>
                            <span className="truncate font-mono text-[11.5px] text-[#c9d1d9]">
                              {f.path}
                            </span>
                          </div>
                          <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-[#8b949e]">
                            {formatBytes(f.size)}
                          </span>
                        </label>
                      )
                    })
                  )}
                </div>
              </div>
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#262c36] bg-[#161b22] px-5 py-3">
          <div className="flex items-center gap-1.5 text-[11px] text-[#8b949e]">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            <span>
              {preview?.main_tex
                ? `${lang === 'en' ? 'Entry:' : '入口主文件:'} ${preview.main_tex}`
                : ''}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9] hover:text-[#e6edf3]"
            >
              {t('repoModal.cancel')}
            </button>
            <button
              type="button"
              data-export-download="true"
              disabled={downloading || loading || summary.includedCount === 0}
              onClick={() => void handleDownload()}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-50"
            >
              {downloading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {downloading ? t('export.downloading') : t('export.downloadBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
