import { useEffect, useState } from 'react'
import { BookOpen, FileText, FoldVertical, Loader2, UnfoldVertical } from 'lucide-react'
import { useI18n } from '../i18n'
import type { FileContextResponse } from '../types'

interface ContextSnippetBoxProps {
  context?: FileContextResponse | null
  loading?: boolean
  error?: string | null
  fallbackFile: string
  fallbackLineStart: number
  fallbackSnippet?: string
  metaRight?: string
  onJumpToPdf?: (page: number) => void
}

export function ContextSnippetBox({
  context,
  loading = false,
  error = null,
  fallbackFile,
  fallbackLineStart,
  fallbackSnippet,
  metaRight,
  onJumpToPdf,
}: ContextSnippetBoxProps) {
  const { lang } = useI18n()
  const [showSurrounding, setShowSurrounding] = useState(false)
  const fileLabel = context?.file ?? fallbackFile
  const lineStart = context?.line_start ?? fallbackLineStart
  const lineEnd = context?.line_end ?? fallbackLineStart

  useEffect(() => {
    setShowSurrounding(false)
  }, [fileLabel, lineStart, lineEnd])

  const allLines = context?.lines ?? []
  const highlightedLines = allLines.filter((l) => l.highlight)
  const hasSurrounding =
    allLines.length > highlightedLines.length && highlightedLines.length > 0
  const visibleLines =
    showSurrounding || highlightedLines.length === 0 ? allLines : highlightedLines

  return (
    <div
      data-context-snippet-box="true"
      className="overflow-hidden rounded-lg border border-[#30363d] bg-[#0d1117]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#21262d] bg-[#161b22] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono font-medium text-[#c9d1d9]">
            {fileLabel}:{lineStart}
            {lineEnd > lineStart ? `-${lineEnd}` : ''}
          </span>
          {context?.section_title && (
            <span className="inline-flex items-center gap-1 truncate rounded bg-[#21262d] px-1.5 py-0.5 text-[10px] text-[#8b949e]">
              <BookOpen className="h-2.5 w-2.5 text-sky-400" />
              {context.section_title}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {hasSurrounding && (
            <button
              type="button"
              data-snippet-toggle-context="true"
              data-expanded={showSurrounding ? 'true' : 'false'}
              onClick={() => setShowSurrounding((v) => !v)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[#30363d] bg-[#21262d] px-2 py-0.5 text-[10px] font-medium text-[#8b949e] transition hover:bg-[#2a313c] hover:text-[#e6edf3]"
            >
              {showSurrounding ? (
                <FoldVertical className="h-2.5 w-2.5" />
              ) : (
                <UnfoldVertical className="h-2.5 w-2.5" />
              )}
              {showSurrounding
                ? lang === 'en'
                  ? 'Hide context'
                  : '收起上下文'
                : lang === 'en'
                  ? 'Show context'
                  : '展开上下文'}
            </button>
          )}
          {context?.estimated_page != null && onJumpToPdf && (
            <button
              type="button"
              onClick={() => onJumpToPdf(context.estimated_page!)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-purple-500/35 bg-purple-500/15 px-2 py-0.5 text-[10px] font-medium text-purple-200 hover:bg-purple-500/25"
            >
              <FileText className="h-2.5 w-2.5" />
              {lang === 'en'
                ? `Locate PDF P.${context.estimated_page}`
                : `定位 PDF 第 ${context.estimated_page} 页`}
            </button>
          )}
          {metaRight && <span className="font-mono text-[10px] text-[#6e7681]">{metaRight}</span>}
        </div>
      </div>

      {/* Body */}
      {loading && !context ? (
        <div className="flex items-center gap-2 px-3 py-4 text-xs text-[#8b949e]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
          {lang === 'en' ? 'Loading source...' : '正在加载源码...'}
        </div>
      ) : visibleLines.length > 0 ? (
        <div
          data-snippet-body="true"
          className="overflow-x-auto font-mono text-[12px] leading-[1.55]"
        >
          <table className="w-full border-collapse">
            <colgroup>
              <col className="w-12" />
              <col />
            </colgroup>
            <tbody>
              {visibleLines.map((line) => (
                <tr
                  key={line.num}
                  data-snippet-line={line.num}
                  className={
                    line.highlight
                      ? 'bg-amber-500/[0.14] text-[#f0f6fc]'
                      : 'text-[#8b949e] hover:bg-[#161b22]/60'
                  }
                >
                  <td
                    className={`select-none border-r border-[#21262d] px-2.5 py-0.5 text-right text-[11px] ${
                      line.highlight
                        ? 'border-l-2 border-l-amber-400 bg-amber-500/20 font-semibold text-amber-200'
                        : 'text-[#484f58]'
                    }`}
                  >
                    {line.num}
                  </td>
                  <td className="whitespace-pre-wrap break-words px-3 py-0.5">
                    {line.text || '\u00A0'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : fallbackSnippet ? (
        <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-[#e6edf3]">
          {fallbackSnippet}
        </pre>
      ) : (
        <div className="px-3 py-3 text-[11px] italic text-[#6e7681]">
          {error
            ? lang === 'en'
              ? `Failed to read source context: ${error}`
              : `无法读取源码上下文: ${error}`
            : lang === 'en'
              ? '(No source snippet attached)'
              : '(无附带源码片段)'}
        </div>
      )}
    </div>
  )
}
