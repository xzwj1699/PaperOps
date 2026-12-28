import type { RefObject } from 'react'
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileCode2,
  GitPullRequest,
  Hammer,
  Loader2,
  Plus,
  Send,
  SquareDashedMousePointer,
  X,
} from 'lucide-react'
import { useI18n } from '../../i18n'
import type { InverseSyncTexBoxResponse } from '../../types'

interface PdfAnnotatePopoverProps {
  popoverCoords: { top?: number; bottom?: number; left: number } | null
  resolvedRangeLabel: string | null
  inverseLoading: boolean
  inverseError: string | null
  inverseResult: InverseSyncTexBoxResponse | null
  cropDataUrl: string | null
  showSnippet: boolean
  noteBody: string
  creatingAction: 'agent' | 'pr' | 'issue' | null
  compiling: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
  onToggleSnippet: () => void
  onNoteBodyChange: (val: string) => void
  onSubmit: (action: 'agent' | 'pr' | 'issue') => Promise<void>
  onClose: () => void
  onCompile: () => void
  onEditSource?: (file: string, line: number) => void
}

export function PdfAnnotatePopover({
  popoverCoords,
  resolvedRangeLabel,
  inverseLoading,
  inverseError,
  inverseResult,
  cropDataUrl,
  showSnippet,
  noteBody,
  creatingAction,
  compiling,
  textareaRef,
  onToggleSnippet,
  onNoteBodyChange,
  onSubmit,
  onClose,
  onCompile,
  onEditSource,
}: PdfAnnotatePopoverProps) {
  const { t } = useI18n()

  return (
    <div
      data-synctex-popover="true"
      style={
        popoverCoords
          ? {
              ...(popoverCoords.top !== undefined ? { top: `${popoverCoords.top}px` } : {}),
              ...(popoverCoords.bottom !== undefined ? { bottom: `${popoverCoords.bottom}px` } : {}),
              left: `${popoverCoords.left}px`,
            }
          : { bottom: '12px', left: '12px', right: '12px' }
      }
      className="absolute z-30 max-h-[calc(100%-24px)] w-[min(390px,calc(100%-24px))] overflow-y-auto rounded-xl border border-sky-500/50 bg-[#161b22]/98 p-3 shadow-2xl backdrop-blur"
    >
      {/* Compact Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#262c36] pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {resolvedRangeLabel ? (
            <span className="truncate rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-sky-200">
              {resolvedRangeLabel}
            </span>
          ) : (
            <span className="flex items-center gap-1 text-xs font-semibold text-sky-200">
              <SquareDashedMousePointer className="h-3.5 w-3.5 text-sky-400" />
              {t('pdf.popoverTitle')}
            </span>
          )}
          {inverseResult?.matched_by === 'text_fallback' && (
            <span
              data-synctex-matched-by="text_fallback"
              className="shrink-0 whitespace-nowrap rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
            >
              {t('pdf.textMatchBadge')}
            </span>
          )}
          {inverseResult?.section_title && (
            <span className="inline-flex items-center gap-1 truncate rounded bg-[#0d1117] px-1.5 py-0.5 text-[10px] text-[#8b949e]">
              <BookOpen className="h-2.5 w-2.5 text-sky-400" />
              {inverseResult.section_title}
            </span>
          )}
          {inverseResult?.found && inverseResult.file && onEditSource && (
            <button
              type="button"
              data-synctex-edit-source="true"
              onClick={() => {
                const targetFile = inverseResult.file!
                const targetLine = inverseResult.line_start ?? 1
                onClose()
                onEditSource(targetFile, targetLine)
              }}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
            >
              <FileCode2 className="h-2.5 w-2.5 text-emerald-300" />
              {t('pdf.editSource')}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {inverseLoading ? (
        <div className="flex items-center gap-2 py-3.5 text-xs text-[#8b949e]">
          <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
          {t('pdf.locating')}
        </div>
      ) : inverseError ? (
        <div className="mt-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {inverseError}
        </div>
      ) : !inverseResult?.found || !inverseResult.file ? (
        <div
          data-synctex-reason={inverseResult?.reason ?? 'outside_repo'}
          className="mt-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <p className="leading-relaxed">
            {inverseResult?.reason === 'no_synctex' ? t('pdf.noSynctexHint') : t('pdf.notFound')}
          </p>
          {inverseResult?.reason === 'no_synctex' && (
            <button
              type="button"
              disabled={compiling}
              onClick={() => {
                onClose()
                onCompile()
              }}
              className="mt-2 inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
            >
              <Hammer className="h-3 w-3" />
              {t('topbar.compile')}
            </button>
          )}
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          {cropDataUrl && (
            <div className="overflow-hidden rounded-md border border-[#262c36] bg-white p-1">
              <img
                src={cropDataUrl}
                alt="Selected PDF region"
                data-synctex-crop-preview="true"
                className="mx-auto max-h-20 w-auto object-contain"
              />
            </div>
          )}

          {inverseResult.snippet && (
            <div>
              <button
                type="button"
                onClick={onToggleSnippet}
                className="inline-flex items-center gap-1 text-[10px] text-[#8b949e] hover:text-[#c9d1d9]"
              >
                {showSnippet ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                {t('pdf.snippetToggle')}
              </button>
              {showSnippet && (
                <pre className="mt-1 line-clamp-2 overflow-hidden rounded border border-[#262c36] bg-[#0d1117] px-2 py-1 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-[#c9d1d9]">
                  {inverseResult.snippet}
                </pre>
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={2}
            value={noteBody}
            onChange={(e) => onNoteBodyChange(e.target.value)}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'Enter' &&
                noteBody.trim() &&
                creatingAction === null
              ) {
                e.preventDefault()
                void onSubmit('agent')
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              }
            }}
            placeholder={t('pdf.boxPlaceholder')}
            className="w-full resize-none rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3] placeholder-[#6e7681] focus:border-sky-500 focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={!noteBody.trim() || creatingAction !== null}
              onClick={() => void onSubmit('issue')}
              className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] font-medium text-[#c9d1d9] hover:bg-[#2a313c] disabled:opacity-40"
            >
              {creatingAction === 'issue' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Plus className="h-3 w-3 text-[#8b949e]" />
              )}
              {t('pdf.saveIssueOnly')}
            </button>

            <button
              type="button"
              disabled={!noteBody.trim() || creatingAction !== null}
              onClick={() => void onSubmit('pr')}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
            >
              {creatingAction === 'pr' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <GitPullRequest className="h-3 w-3 text-emerald-300" />
              )}
              {t('pdf.requestPr')}
            </button>

            <button
              type="button"
              disabled={!noteBody.trim() || creatingAction !== null}
              onClick={() => void onSubmit('agent')}
              className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-40"
            >
              {creatingAction === 'agent' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Send className="h-3 w-3" />
              )}
              {t('pdf.sendToAgent')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
