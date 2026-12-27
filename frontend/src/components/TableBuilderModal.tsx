import { useEffect, useMemo, useState } from 'react'
import {
  Check,
  ClipboardPaste,
  Copy,
  Plus,
  Table2,
  Trash2,
  X,
} from 'lucide-react'
import { useI18n } from '../i18n'
import { copyToClipboard } from '../utils/clipboard'
import {
  generateBooktabsLatex,
  parseTableText,
  type ColumnAlign,
} from '../utils/latexEditorUtils'

interface TableBuilderModalProps {
  open: boolean
  onClose: () => void
  onInsertLatex: (latex: string) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const DEFAULT_ROWS: string[][] = [
  ['Method', 'Recall@10', 'QPS', 'Latency (ms)'],
  ['Baseline-A', '95.2%', '8,200', '1.45'],
  ['Ours', '98.6%', '14,500', '0.82'],
]

const DEFAULT_ALIGNMENTS: ColumnAlign[] = ['l', 'r', 'r', 'r']

export function TableBuilderModal({
  open,
  onClose,
  onInsertLatex,
  onToast,
}: TableBuilderModalProps) {
  const { lang, t } = useI18n()

  const [pasteText, setPasteText] = useState('')
  const [parseError, setParseError] = useState<string | null>(null)
  const [rows, setRows] = useState<string[][]>(() => DEFAULT_ROWS.map((r) => [...r]))
  const [alignments, setAlignments] = useState<ColumnAlign[]>(() => [...DEFAULT_ALIGNMENTS])
  const [hasHeader, setHasHeader] = useState(true)
  const [twoColumn, setTwoColumn] = useState(false)
  const [escapeSpecialChars, setEscapeSpecialChars] = useState(true)
  const [caption, setCaption] = useState('')
  const [label, setLabel] = useState('tab:results')
  const [copied, setCopied] = useState(false)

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

  const colCount = rows[0]?.length ?? 0

  const generatedLatex = useMemo(
    () =>
      generateBooktabsLatex(rows, alignments, {
        hasHeader,
        twoColumn,
        escapeSpecialChars,
        caption,
        label,
      }),
    [rows, alignments, hasHeader, twoColumn, escapeSpecialChars, caption, label],
  )

  if (!open) return null

  const handleParsePaste = () => {
    const parsed = parseTableText(pasteText)
    if (parsed.length === 0 || parsed[0].length === 0) {
      setParseError(t('table.parseError'))
      return
    }
    setParseError(null)
    setRows(parsed)
    const cols = parsed[0].length
    setAlignments(
      Array.from({ length: cols }, (_, c) => (c === 0 ? 'l' : 'r')),
    )
  }

  const updateCell = (rIdx: number, cIdx: number, value: string) => {
    setRows((prev) =>
      prev.map((row, r) =>
        r === rIdx ? row.map((cell, c) => (c === cIdx ? value : cell)) : row,
      ),
    )
  }

  const addRow = () => {
    setRows((prev) => [...prev, Array.from({ length: Math.max(1, colCount) }, () => '')])
  }

  const removeRow = (rIdx: number) => {
    if (rows.length <= 1) return
    setRows((prev) => prev.filter((_, idx) => idx !== rIdx))
  }

  const addCol = () => {
    setRows((prev) => prev.map((row) => [...row, '']))
    setAlignments((prev) => [...prev, 'r'])
  }

  const removeCol = (cIdx: number) => {
    if (colCount <= 1) return
    setRows((prev) => prev.map((row) => row.filter((_, idx) => idx !== cIdx)))
    setAlignments((prev) => prev.filter((_, idx) => idx !== cIdx))
  }

  const setColAlign = (cIdx: number, align: ColumnAlign) => {
    setAlignments((prev) => {
      const next = [...prev]
      while (next.length < colCount) next.push('l')
      next[cIdx] = align
      return next
    })
  }

  const handleCopy = async () => {
    await copyToClipboard(generatedLatex)
    setCopied(true)
    onToast(
      'success',
      lang === 'en' ? 'Copied booktabs LaTeX' : '已复制三线表 LaTeX 代码',
    )
    window.setTimeout(() => setCopied(false), 1800)
  }

  const handleInsert = () => {
    onInsertLatex(generatedLatex)
    onClose()
  }

  return (
    <div
      data-table-builder-modal="true"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#262c36] bg-[#161b22] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <Table2 className="h-4 w-4 text-sky-400" />
              <h2 className="text-sm font-semibold text-[#e6edf3]">{t('table.title')}</h2>
            </div>
            <p className="mt-0.5 text-xs text-[#8b949e]">{t('table.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close table builder"
            className="rounded-md p-1.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* Quick Paste Area */}
          <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-3.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#e6edf3]">
                <ClipboardPaste className="h-3.5 w-3.5 text-sky-400" />
                {t('table.pasteLabel')}
              </label>
              <button
                type="button"
                data-table-parse-btn="true"
                disabled={!pasteText.trim()}
                onClick={handleParsePaste}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-sky-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-sky-500 disabled:opacity-40"
              >
                {t('table.parseBtn')}
              </button>
            </div>
            <textarea
              data-table-paste-input="true"
              rows={3}
              value={pasteText}
              onChange={(e) => {
                setPasteText(e.target.value)
                if (parseError) setParseError(null)
              }}
              placeholder={t('table.pastePlaceholder')}
              className="w-full rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
            />
            {parseError && (
              <div className="mt-1.5 text-[11px] text-amber-300">{parseError}</div>
            )}
          </div>

          {/* Interactive Editable Grid */}
          <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-3.5">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#e6edf3]">
                {t('table.gridTitle')} ({rows.length} × {colCount})
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={addRow}
                  className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] hover:border-sky-500/45"
                >
                  <Plus className="h-3 w-3 text-sky-400" />
                  {t('table.addRow')}
                </button>
                <button
                  type="button"
                  onClick={addCol}
                  className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] hover:border-sky-500/45"
                >
                  <Plus className="h-3 w-3 text-sky-400" />
                  {t('table.addCol')}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    {Array.from({ length: colCount }, (_, cIdx) => {
                      const align = alignments[cIdx] ?? 'l'
                      return (
                        <th key={cIdx} className="p-1 text-left">
                          <div className="flex items-center justify-between gap-1 rounded border border-[#262c36] bg-[#0d1117] px-1.5 py-1">
                            <div className="flex items-center gap-0.5">
                              {(
                                [
                                  { id: 'l', label: t('table.alignLeft') },
                                  { id: 'c', label: t('table.alignCenter') },
                                  { id: 'r', label: t('table.alignRight') },
                                ] as const
                              ).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => setColAlign(cIdx, opt.id)}
                                  className={`rounded px-1.5 py-0.2 text-[10px] font-semibold transition ${
                                    align === opt.id
                                      ? 'bg-sky-500/25 text-sky-200'
                                      : 'text-[#6e7681] hover:text-[#e6edf3]'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              disabled={colCount <= 1}
                              onClick={() => removeCol(cIdx)}
                              className="rounded p-0.5 text-[#6e7681] hover:text-red-300 disabled:opacity-30"
                              aria-label="Remove column"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </th>
                      )
                    })}
                    <th className="w-7" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="p-1">
                          <input
                            type="text"
                            value={cell}
                            onChange={(e) => updateCell(rIdx, cIdx, e.target.value)}
                            className={`w-full min-w-[96px] rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 font-mono text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none ${
                              hasHeader && rIdx === 0 ? 'font-semibold text-sky-200' : ''
                            }`}
                          />
                        </td>
                      ))}
                      <td className="p-1 text-center">
                        <button
                          type="button"
                          disabled={rows.length <= 1}
                          onClick={() => removeRow(rIdx)}
                          className="rounded p-1 text-[#6e7681] hover:bg-[#21262d] hover:text-red-300 disabled:opacity-30"
                          aria-label="Remove row"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Options + Caption/Label */}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2 rounded-xl border border-[#262c36] bg-[#161b22] p-3.5 text-xs">
              <label className="flex cursor-pointer items-center gap-2 text-[#e6edf3]">
                <input
                  type="checkbox"
                  checked={hasHeader}
                  onChange={(e) => setHasHeader(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-sky-500"
                />
                {t('table.optHeader')}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-[#e6edf3]">
                <input
                  type="checkbox"
                  checked={twoColumn}
                  onChange={(e) => setTwoColumn(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-sky-500"
                />
                {t('table.optTwoCol')}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-[#e6edf3]">
                <input
                  type="checkbox"
                  checked={escapeSpecialChars}
                  onChange={(e) => setEscapeSpecialChars(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-sky-500"
                />
                {t('table.optEscape')}
              </label>
            </div>

            <div className="space-y-2.5 rounded-xl border border-[#262c36] bg-[#161b22] p-3.5 text-xs">
              <div>
                <label className="mb-1 block text-[11px] text-[#8b949e]">
                  {t('table.captionLabel')}
                </label>
                <input
                  type="text"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder={t('table.captionPlaceholder')}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8b949e]">
                  {t('table.labelLabel')}
                </label>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder={t('table.labelPlaceholder')}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Live Booktabs LaTeX Preview */}
          <div className="rounded-xl border border-[#262c36] bg-[#161b22] p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-[#e6edf3]">
                {t('table.previewTitle')}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] text-[#c9d1d9] hover:text-[#e6edf3]"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {t('table.copyBtn')}
              </button>
            </div>
            <pre
              data-table-latex-preview="true"
              className="max-h-48 overflow-auto rounded-lg border border-[#262c36] bg-[#0d1117] p-3 font-mono text-[11.5px] leading-relaxed text-emerald-200"
            >
              {generatedLatex}
            </pre>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[#262c36] bg-[#161b22] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs text-[#c9d1d9] hover:text-[#e6edf3]"
          >
            {t('repoModal.cancel')}
          </button>
          <button
            type="button"
            data-table-insert-btn="true"
            onClick={handleInsert}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500"
          >
            <Table2 className="h-3.5 w-3.5" />
            {t('table.insertBtn')}
          </button>
        </div>
      </div>
    </div>
  )
}
