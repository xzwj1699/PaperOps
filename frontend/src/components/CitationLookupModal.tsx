import { useEffect, useState } from 'react'
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Plus,
  Search,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { CitationSearchItem } from '../types'

interface CitationLookupModalProps {
  open: boolean
  repoId: string
  bibFiles?: string[]
  defaultBibFile?: string
  onClose: () => void
  onInserted: (citeSnippet: string, key: string, bibFile: string, duplicate: boolean) => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

export function CitationLookupModal({
  open,
  repoId,
  bibFiles = [],
  defaultBibFile,
  onClose,
  onInserted,
  onToast,
}: CitationLookupModalProps) {
  const { lang } = useI18n()
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<CitationSearchItem[]>([])
  const [detectedKind, setDetectedKind] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null)
  const [editedBibByIdx, setEditedBibByIdx] = useState<Record<number, string>>({})
  const [targetBib, setTargetBib] = useState(defaultBibFile || bibFiles[0] || 'references.bib')
  const [insertingIdx, setInsertingIdx] = useState<number | null>(null)
  const [insertedKeys, setInsertedKeys] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (!open) return
    setTargetBib(defaultBibFile || bibFiles[0] || 'references.bib')
    setError(null)
    setInsertedKeys({})
  }, [open, defaultBibFile, bibFiles])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    const q = query.trim()
    if (!q || searching) return
    setSearching(true)
    setError(null)
    setExpandedIdx(null)
    setEditedBibByIdx({})
    try {
      const res = await api.searchCitations(repoId, q, 8)
      setDetectedKind(res.detected_kind)
      setResults(res.results)
      if (res.error) {
        setError(res.error)
      } else if (res.results.length === 0) {
        setError(
          lang === 'en'
            ? 'No matching publications found. Try an arXiv ID (e.g. 2401.12345), DOI, or shorter title.'
            : '未找到匹配文献，可尝试输入 arXiv 编号（如 2401.12345）、DOI 或精简标题关键词。',
        )
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Citation lookup failed')
    } finally {
      setSearching(false)
    }
  }

  const handleInsert = async (item: CitationSearchItem, idx: number) => {
    setInsertingIdx(idx)
    try {
      const bibtex = editedBibByIdx[idx] ?? item.bibtex
      const res = await api.insertCitation(repoId, {
        bibtex,
        key: editedBibByIdx[idx] ? undefined : item.key,
        bib_file: targetBib,
      })
      setInsertedKeys((prev) => ({ ...prev, [res.key]: true }))
      onInserted(res.cite_snippet, res.key, res.bib_file, res.duplicate)
      onClose()
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to insert BibTeX' : '写入 .bib 失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setInsertingIdx(null)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-citation-lookup-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--po-border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <BookMarked className="h-4 w-4 text-[#47A141]" />
            <h2 className="text-sm font-semibold text-[var(--po-text-primary)]">
              {lang === 'en'
                ? 'Quick Citation Lookup (arXiv / DOI / DBLP)'
                : '一键搜文献并写入 .bib（arXiv / DOI / DBLP）'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Search Bar */}
        <form
          onSubmit={(e) => void handleSearch(e)}
          className="space-y-2.5 border-b border-[var(--po-border)] bg-[var(--po-bg-canvas)]/70 px-5 py-3.5"
        >
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--po-text-muted)]" />
              <input
                type="text"
                autoFocus
                data-citation-search-input="true"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  lang === 'en'
                    ? 'Paste arXiv ID (2401.12345), DOI (10.1145/...), or paper title...'
                    : '粘贴 arXiv ID（如 2401.12345）、DOI（10.1145/...）或论文标题关键词...'
                }
                className="w-full rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] py-2 pr-3 pl-9 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={searching || !query.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#47A141] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-45"
            >
              {searching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              {lang === 'en' ? 'Search' : '搜索'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--po-text-muted)]">
            <span>
              {lang === 'en'
                ? 'Automatically prefers published DBLP venue entries over arXiv preprints when available.'
                : '优先匹配 DBLP 正式顶会/期刊版本，自动生成规范 BibTeX 并去重写入。'}
            </span>
            <div className="flex items-center gap-1.5">
              <span>{lang === 'en' ? 'Target .bib:' : '写入文件：'}</span>
              {bibFiles.length > 1 ? (
                <select
                  value={targetBib}
                  onChange={(e) => setTargetBib(e.target.value)}
                  className="rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--po-text-primary)]"
                >
                  {bibFiles.map((bf) => (
                    <option key={bf} value={bf}>
                      {bf}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="rounded bg-[var(--po-bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--po-text-secondary)]">
                  {targetBib}
                </span>
              )}
            </div>
          </div>
        </form>

        {/* Results */}
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-5 text-xs">
          {error && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-amber-200">
              {error}
            </div>
          )}

          {results.length === 0 && !error && !searching && (
            <div className="py-10 text-center text-[var(--po-text-muted)]">
              {lang === 'en'
                ? 'Enter an arXiv ID, DOI, or title above to fetch clean BibTeX and insert \\cite{} at your cursor.'
                : '在上方输入 arXiv 编号、DOI 或论文标题，一键抓取 BibTeX 写入 .bib 并在光标处插入 \\cite{}。'}
            </div>
          )}

          {results.map((item, idx) => {
            const isExpanded = expandedIdx === idx
            const isBusy = insertingIdx === idx
            const isDone = Boolean(insertedKeys[item.key])
            return (
              <div
                key={`${item.key}-${idx}`}
                className="rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold leading-snug text-[var(--po-text-primary)]">
                      {item.title}
                    </div>
                    <div className="mt-1 truncate text-[11px] text-[var(--po-text-muted)]">
                      {item.authors.slice(0, 6).join(', ')}
                      {item.authors.length > 6 ? ' et al.' : ''}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                      <span
                        className={`rounded-full border px-2 py-0.5 font-medium ${
                          item.is_preprint
                            ? 'border-amber-500/35 bg-amber-500/12 text-amber-300'
                            : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                        }`}
                      >
                        {item.venue || item.source.toUpperCase()} {item.year}
                      </span>
                      <span className="rounded bg-[var(--po-bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--po-text-secondary)]">
                        {item.key}
                      </span>
                      {detectedKind && (
                        <span className="text-[10px] uppercase text-[var(--po-text-faint)]">
                          {item.source}
                        </span>
                      )}
                      {item.url && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-sky-400 hover:underline"
                        >
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    data-citation-insert-btn={item.key}
                    disabled={isBusy}
                    onClick={() => void handleInsert(item, idx)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#47A141] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-45"
                  >
                    {isBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : isDone ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Plus className="h-3 w-3" />
                    )}
                    {lang === 'en' ? 'Add & \\cite{}' : '写入并插入 \\cite'}
                  </button>
                </div>

                <div className="mt-2 border-t border-[var(--po-border)]/70 pt-2">
                  <button
                    type="button"
                    onClick={() => setExpandedIdx(isExpanded ? null : idx)}
                    className="inline-flex items-center gap-1 text-[10.5px] text-[var(--po-text-muted)] hover:text-[var(--po-text-primary)]"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                    {lang === 'en' ? 'Preview / Edit BibTeX' : '查看 / 微调 BibTeX'}
                  </button>
                  {isExpanded && (
                    <textarea
                      rows={7}
                      value={editedBibByIdx[idx] ?? item.bibtex}
                      onChange={(e) =>
                        setEditedBibByIdx((prev) => ({ ...prev, [idx]: e.target.value }))
                      }
                      className="mt-1.5 w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] p-2 font-mono text-[11px] text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
