import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileText,
  Moon,
  RefreshCw,
  SquareDashedMousePointer,
  Sun,
} from 'lucide-react'
import { CustomSelect } from '../CustomSelect'
import { useI18n } from '../../i18n'
import type { PdfEyeCareMode } from '../../utils/themeManager'

export type ZoomSetting = 'fit' | number
export const ZOOM_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const

interface PdfToolbarProps {
  pdfAvailable: boolean
  pdfPage: number
  effectiveTotalPages: number | null
  pageBadgeText: string
  pageInput: string
  zoom: ZoomSetting
  eyeCareMode: PdfEyeCareMode
  annotateMode: boolean
  pdfSrc: string
  onPageInputChange: (val: string) => void
  onCommitPageInput: () => void
  onJumpPage: (page: number) => void
  onSelectZoom: (rawValue: string) => void
  onCycleEyeCare: () => void
  onToggleAnnotate: () => void
  onRefresh: () => void
}

export function PdfToolbar({
  pdfAvailable,
  pdfPage,
  effectiveTotalPages,
  pageBadgeText,
  pageInput,
  zoom,
  eyeCareMode,
  annotateMode,
  pdfSrc,
  onPageInputChange,
  onCommitPageInput,
  onJumpPage,
  onSelectZoom,
  onCycleEyeCare,
  onToggleAnnotate,
  onRefresh,
}: PdfToolbarProps) {
  const { lang, t } = useI18n()

  const matchedPreset =
    zoom !== 'fit' ? ZOOM_PRESETS.find((p) => Math.abs(p - zoom) < 0.005) : undefined
  const selectValue =
    zoom === 'fit' ? 'fit' : matchedPreset !== undefined ? String(matchedPreset) : String(zoom)
  const isCustomZoom = zoom !== 'fit' && matchedPreset === undefined
  const zoomOptions = [
    { value: 'fit', label: t('pdf.fitWidth') },
    ...(isCustomZoom ? [{ value: String(zoom), label: `${Math.round(zoom * 100)}%` }] : []),
    ...ZOOM_PRESETS.map((preset) => ({
      value: String(preset),
      label: `${Math.round(preset * 100)}%`,
    })),
  ]

  return (
    <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#262c36] bg-[#161b22] px-3 py-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          data-pdf-page-badge="true"
          className="inline-flex items-center gap-1.5 rounded-md border border-purple-500/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-semibold text-purple-200"
        >
          <FileText className="h-3 w-3 text-purple-300" />
          {pageBadgeText}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {/* Prev / Input / Next */}
        <div className="flex items-center rounded-md border border-[#30363d] bg-[#0d1117] p-0.5">
          <button
            type="button"
            disabled={pdfPage <= 1}
            onClick={() => onJumpPage(pdfPage - 1)}
            title={t('pdf.prev')}
            className="rounded p-1 text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-35"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <input
            type="number"
            min={1}
            max={effectiveTotalPages ?? undefined}
            value={pageInput}
            onChange={(e) => onPageInputChange(e.target.value)}
            onBlur={onCommitPageInput}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onCommitPageInput()
            }}
            aria-label="Page number"
            className="w-10 bg-transparent text-center font-mono text-[11px] text-[#e6edf3] focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <button
            type="button"
            disabled={effectiveTotalPages != null && pdfPage >= effectiveTotalPages}
            onClick={() => onJumpPage(pdfPage + 1)}
            title={t('pdf.next')}
            className="rounded p-1 text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-35"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <CustomSelect
          value={selectValue}
          onChange={onSelectZoom}
          options={zoomOptions}
          size="xs"
          className="w-[88px] shrink-0"
          menuMinWidth={106}
          dataTestId="pdf-zoom-select"
          ariaLabel="PDF Zoom"
          triggerDataAttrs={{
            'data-pdf-zoom-select': 'true',
            'data-pdf-zoom': zoom === 'fit' ? 'fit' : String(Math.round(zoom * 100)),
          }}
        />

        {/* PDF Eye-Care Reading Mode Cycle */}
        <button
          type="button"
          data-pdf-eyecare-btn="true"
          data-pdf-eyecare-mode={eyeCareMode}
          onClick={onCycleEyeCare}
          title={t('appearance.pdfEyeCare')}
          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium transition ${
            eyeCareMode === 'sepia'
              ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
              : eyeCareMode === 'dark'
                ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200'
                : 'border-[#30363d] bg-[#0d1117] text-[#c9d1d9] hover:border-sky-500/40'
          }`}
        >
          {eyeCareMode === 'sepia' ? (
            <Eye className="h-3 w-3 text-amber-400" />
          ) : eyeCareMode === 'dark' ? (
            <Moon className="h-3 w-3 text-indigo-400" />
          ) : (
            <Sun className="h-3 w-3 text-[#8b949e]" />
          )}
          <span>
            {eyeCareMode === 'sepia'
              ? t('appearance.pdfSepia')
              : eyeCareMode === 'dark'
                ? t('appearance.pdfDark')
                : t('appearance.pdfPaper')}
          </span>
        </button>

        {/* Drag-to-Draw-Box Commenting Toggle */}
        {pdfAvailable && (
          <button
            type="button"
            data-pdf-annotate-btn="true"
            data-annotate-active={annotateMode ? 'true' : 'false'}
            onClick={onToggleAnnotate}
            title={t('pdf.annotateHint')}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
              annotateMode
                ? 'border-sky-400/70 bg-sky-500/20 text-sky-200 shadow-[0_0_10px_rgba(56,189,248,0.22)]'
                : 'border-[#30363d] bg-[#21262d] text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-200'
            }`}
          >
            <SquareDashedMousePointer className="h-3 w-3" />
            {t('pdf.annotate')}
          </button>
        )}

        <button
          type="button"
          onClick={onRefresh}
          title={t('pdf.refresh')}
          aria-label={t('pdf.refresh')}
          className="inline-flex items-center justify-center rounded-md border border-[#30363d] bg-[#21262d] p-1.5 text-[#c9d1d9] hover:bg-[#2a313c]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>

        {pdfAvailable && (
          <a
            href={pdfSrc}
            download="paper.pdf"
            data-pdf-download-btn="true"
            title={lang === 'en' ? 'Download PDF' : '下载 PDF'}
            aria-label={lang === 'en' ? 'Download PDF' : '下载 PDF'}
            className="inline-flex items-center justify-center rounded-md border border-[#30363d] bg-[#21262d] p-1.5 text-[#c9d1d9] hover:border-emerald-500/50 hover:bg-[#2a313c] hover:text-emerald-300"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    </div>
  )
}
