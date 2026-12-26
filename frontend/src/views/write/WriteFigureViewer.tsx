import { useEffect, useMemo, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  FileImage,
  Loader2,
  PanelLeftOpen,
} from 'lucide-react'
import { useI18n } from '../../i18n'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

function FigurePdfCanvas({
  url,
  loadingLabel,
  errorLabel,
}: {
  url: string
  loadingLabel: string
  errorLabel: string
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let renderTask: pdfjsLib.RenderTask | null = null
    setLoading(true)
    setError(null)

    const loadingTask = pdfjsLib.getDocument({ url })

    const run = async () => {
      try {
        const doc = await loadingTask.promise
        if (cancelled) return
        const page = await doc.getPage(1)
        if (cancelled) return

        const baseVp = page.getViewport({ scale: 1 })
        const maxDim = Math.max(baseVp.width, baseVp.height, 1)
        const cssScale = Math.min(2.4, Math.max(1.2, 860 / maxDim))
        const viewport = page.getViewport({ scale: cssScale })
        const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 2.5)

        const targetW = Math.max(1, Math.floor(viewport.width * dpr))
        const targetH = Math.max(1, Math.floor(viewport.height * dpr))

        const canvas = canvasRef.current
        if (!canvas || cancelled) return
        canvas.width = targetW
        canvas.height = targetH
        const ctx = canvas.getContext('2d')
        if (!ctx) return

        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, targetW, targetH)

        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        })
        await renderTask.promise
        if (!cancelled) setLoading(false)
      } catch (err: unknown) {
        const name = (err as { name?: string })?.name
        if (!cancelled && name !== 'RenderingCancelledException') {
          setError(err instanceof Error ? err.message : errorLabel)
          setLoading(false)
        }
      }
    }

    void run()

    return () => {
      cancelled = true
      if (renderTask) {
        try {
          renderTask.cancel()
        } catch {
          // ignore
        }
      }
      void loadingTask.destroy()
    }
  }, [url, errorLabel])

  if (error) {
    return (
      <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
        {errorLabel}: {error}
      </div>
    )
  }

  return (
    <div className="relative flex max-h-full max-w-full items-center justify-center">
      {loading && (
        <div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-[#0d1117]/75 px-4 py-3 text-xs text-[#c9d1d9] backdrop-blur-xs">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
          {loadingLabel}
        </div>
      )}
      <canvas
        ref={canvasRef}
        data-figure-pdf-canvas="true"
        style={{ width: 'auto', height: 'auto', maxWidth: '100%', maxHeight: '100%' }}
        className="max-h-full max-w-full rounded-lg bg-white object-contain p-3 shadow-xl ring-1 ring-[#30363d]"
      />
    </div>
  )
}

interface WriteFigureViewerProps {
  repoId: string
  figurePath: string
  treeCollapsed: boolean
  copiedFigure: string | null
  onExpandTree: () => void
  onBackToSource: () => void
  onCopyInclude: (figPath: string) => void
}

export function WriteFigureViewer({
  repoId,
  figurePath,
  treeCollapsed,
  copiedFigure,
  onExpandTree,
  onBackToSource,
  onCopyInclude,
}: WriteFigureViewerProps) {
  const { t } = useI18n()

  const isPdfFigure = useMemo(() => /\.pdf$/i.test(figurePath), [figurePath])
  const isPreviewableImage = useMemo(
    () => /\.(png|jpe?g|webp|gif|svg)$/i.test(figurePath),
    [figurePath],
  )
  const assetUrl = useMemo(
    () => `/api/repos/${encodeURIComponent(repoId)}/asset?path=${encodeURIComponent(figurePath)}`,
    [repoId, figurePath],
  )

  return (
    <div
      data-write-figure-viewer="true"
      className="flex min-h-0 flex-1 flex-col bg-[#0d1117]"
    >
      {/* Figure Viewer Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262c36] bg-[#161b22] px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {treeCollapsed && (
            <button
              type="button"
              onClick={onExpandTree}
              title={t('write.expandTree')}
              className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            data-write-back-to-source="true"
            onClick={onBackToSource}
            className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] transition hover:border-sky-500/50 hover:text-sky-200"
          >
            <ArrowLeft className="h-3 w-3" />
            {t('write.backToSource')}
          </button>

          <span className="truncate rounded border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 font-mono text-xs font-medium text-purple-200">
            {figurePath}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onCopyInclude(figurePath)}
            className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-[#2a313c]"
          >
            {copiedFigure === figurePath ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {copiedFigure === figurePath ? t('write.copiedInclude') : t('write.copyInclude')}
          </button>

          <a
            href={assetUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#c9d1d9] hover:border-sky-500/40 hover:text-[#e6edf3]"
          >
            <ExternalLink className="h-3 w-3" />
            {t('write.openNewTab')}
          </a>
        </div>
      </div>

      {/* Centered Figure Canvas / Image Stage */}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#0b0f15] p-6">
        {isPdfFigure ? (
          <FigurePdfCanvas
            url={assetUrl}
            loadingLabel={t('write.renderingFigure')}
            errorLabel={t('write.figureLoadError')}
          />
        ) : isPreviewableImage ? (
          <img
            src={assetUrl}
            alt={figurePath}
            data-figure-img="true"
            className="max-h-full max-w-full rounded-lg bg-white object-contain p-3 shadow-xl ring-1 ring-[#30363d]"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-[#262c36] bg-[#161b22] px-6 py-8 text-center">
            <FileImage className="h-8 w-8 text-purple-400" />
            <p className="font-mono text-xs text-[#e6edf3]">{figurePath}</p>
            <p className="text-[11px] text-[#8b949e]">{t('write.figureLoadError')}</p>
          </div>
        )}
      </div>
    </div>
  )
}
