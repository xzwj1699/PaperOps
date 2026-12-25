import { useEffect, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  AlertCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  ExternalLink,
  FileText,
  GitPullRequest,
  Hammer,
  Layers,
  Loader2,
  PanelRightClose,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type {
  CommentKind,
  CreateIssuePayload,
  HighlightBox,
  InverseSyncTexResponse,
} from '../types'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

type ZoomSetting = 'fit' | '0.75' | '1' | '1.25' | '1.5'

interface PdfSplitPaneProps {
  repoId: string
  pdfAvailable: boolean
  pdfPage: number
  totalPages: number | null
  pdfNonce: number
  focusLabel?: string | null
  highlightBoxes?: HighlightBox[]
  isDragging?: boolean
  compiling?: boolean
  onPageChange: (page: number) => void
  onTotalPagesDetected?: (pages: number) => void
  onRefresh: () => void
  onClose: () => void
  onCompile: () => void
  onCreateIssueFromPdf?: (payload: CreateIssuePayload) => Promise<void>
}

export function PdfSplitPane({
  repoId,
  pdfAvailable,
  pdfPage,
  totalPages,
  pdfNonce,
  focusLabel,
  highlightBoxes = [],
  isDragging = false,
  compiling = false,
  onPageChange,
  onTotalPagesDetected,
  onRefresh,
  onClose,
  onCompile,
  onCreateIssueFromPdf,
}: PdfSplitPaneProps) {
  const { t } = useI18n()

  const [renderMode, setRenderMode] = useState<'pdfjs' | 'iframe'>('pdfjs')
  const [zoom, setZoom] = useState<ZoomSetting>('fit')
  const [annotateMode, setAnnotateMode] = useState(false)
  const [pageInput, setPageInput] = useState(String(pdfPage))

  // PDF.js document & rendering state
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null)
  const [docPages, setDocPages] = useState<number | null>(null)
  const [docLoading, setDocLoading] = useState(false)
  const [pageRendering, setPageRendering] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [containerWidth, setContainerWidth] = useState<number>(520)
  const [renderScale, setRenderScale] = useState<number>(1)
  const [canvasDims, setCanvasDims] = useState<{ width: number; height: number } | null>(null)

  // Inverse SyncTeX click-to-annotate state
  const [inverseLoading, setInverseLoading] = useState(false)
  const [inverseResult, setInverseResult] = useState<InverseSyncTexResponse | null>(null)
  const [inverseError, setInverseError] = useState<string | null>(null)
  const [clickPt, setClickPt] = useState<{ x: number; y: number } | null>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [noteTitle, setNoteTitle] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [creatingAction, setCreatingAction] = useState<'issue' | 'discuss' | 'pr' | null>(null)

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const firstHighlightRef = useRef<HTMLDivElement | null>(null)
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null)

  const effectiveTotalPages = docPages ?? totalPages

  useEffect(() => {
    setPageInput(String(pdfPage))
  }, [pdfPage])

  // Close annotate popover when switching repo or page
  useEffect(() => {
    setPopoverOpen(false)
    setInverseResult(null)
    setInverseError(null)
    setClickPt(null)
  }, [repoId, pdfPage])

  // Track scroll container width for Fit Width scaling
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const updateWidth = () => {
      const w = el.clientWidth
      if (w > 120) setContainerWidth(w)
    }
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [renderMode, pdfAvailable])

  // Load PDF document via pdfjs-dist when in pdfjs mode
  useEffect(() => {
    if (!pdfAvailable || renderMode !== 'pdfjs') {
      setPdfDoc(null)
      return
    }
    let cancelled = false
    setDocLoading(true)
    setPdfError(null)

    const loadingTask = pdfjsLib.getDocument({
      url: api.pdfRawUrl(repoId, pdfNonce),
    })

    loadingTask.promise
      .then((doc) => {
        if (cancelled) return
        setPdfDoc(doc)
        setDocPages(doc.numPages)
        onTotalPagesDetected?.(doc.numPages)
      })
      .catch((err) => {
        if (cancelled) return
        setPdfError(err instanceof Error ? err.message : 'PDF load failed')
      })
      .finally(() => {
        if (!cancelled) setDocLoading(false)
      })

    return () => {
      cancelled = true
      void loadingTask.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId, pdfNonce, pdfAvailable, renderMode])

  // Render active PDF page onto Retina-scaled canvas
  useEffect(() => {
    if (!pdfDoc || renderMode !== 'pdfjs') return
    const canvas = canvasRef.current
    if (!canvas) return

    let cancelled = false
    const safePage = Math.min(Math.max(1, pdfPage), pdfDoc.numPages)
    setPageRendering(true)

    const doRender = async () => {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel()
          } catch {
            // ignore cancellation errors
          }
          renderTaskRef.current = null
        }

        const page = await pdfDoc.getPage(safePage)
        if (cancelled) return

        const baseViewport = page.getViewport({ scale: 1 })
        const scale =
          zoom === 'fit'
            ? Math.max(0.45, (containerWidth - 28) / baseViewport.width)
            : parseFloat(zoom)
        const viewport = page.getViewport({ scale })
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5)

        const ctx = canvas.getContext('2d')
        if (!ctx) return

        canvas.width = Math.max(1, Math.floor(viewport.width * dpr))
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr))
        canvas.style.width = `${viewport.width}px`
        canvas.style.height = `${viewport.height}px`

        setRenderScale(scale)
        setCanvasDims({ width: viewport.width, height: viewport.height })

        const task = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        })
        renderTaskRef.current = task
        await task.promise
      } catch (err: unknown) {
        const name = (err as { name?: string })?.name
        if (!cancelled && name !== 'RenderingCancelledException') {
          setPdfError(err instanceof Error ? err.message : 'PDF render failed')
        }
      } finally {
        if (!cancelled) setPageRendering(false)
      }
    }

    void doRender()

    return () => {
      cancelled = true
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel()
        } catch {
          // ignore
        }
        renderTaskRef.current = null
      }
    }
  }, [pdfDoc, pdfPage, zoom, containerWidth, renderMode])

  const pageHighlightBoxes = highlightBoxes.filter((b) => b.page === pdfPage)

  // Auto-scroll first SyncTeX highlight box smoothly into vertical center
  useEffect(() => {
    if (renderMode !== 'pdfjs' || pageHighlightBoxes.length === 0 || pageRendering) return
    const timer = window.setTimeout(() => {
      const target = firstHighlightRef.current
      const scroller = scrollContainerRef.current
      if (!target || !scroller) return
      const targetRect = target.getBoundingClientRect()
      const scrollerRect = scroller.getBoundingClientRect()
      const targetTopInScroller = targetRect.top - scrollerRect.top + scroller.scrollTop
      const desiredScrollTop = Math.max(
        0,
        targetTopInScroller - scroller.clientHeight / 2 + targetRect.height / 2,
      )
      scroller.scrollTo({ top: desiredScrollTop, behavior: 'smooth' })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [pageHighlightBoxes.length, pdfPage, renderScale, pageRendering, renderMode, highlightBoxes])

  const clampPage = (val: number) => {
    const minClamped = Math.max(1, Math.floor(val))
    if (effectiveTotalPages && effectiveTotalPages > 0) {
      return Math.min(effectiveTotalPages, minClamped)
    }
    return minClamped
  }

  const commitPageInput = () => {
    const parsed = parseInt(pageInput, 10)
    if (!Number.isNaN(parsed)) {
      const clamped = clampPage(parsed)
      setPageInput(String(clamped))
      if (clamped !== pdfPage) {
        onPageChange(clamped)
      }
    } else {
      setPageInput(String(pdfPage))
    }
  }

  const handleCanvasClick = async (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!annotateMode && !e.altKey) return
    const canvas = canvasRef.current
    if (!canvas || renderScale <= 0) return

    const rect = canvas.getBoundingClientRect()
    const xPt = (e.clientX - rect.left) / renderScale
    const yPt = (e.clientY - rect.top) / renderScale

    setClickPt({ x: xPt, y: yPt })
    setPopoverOpen(true)
    setInverseLoading(true)
    setInverseError(null)
    setInverseResult(null)
    setNoteTitle('')
    setNoteBody('')

    try {
      const res = await api.inverseSyncTex(repoId, pdfPage, xPt, yPt)
      setInverseResult(res)
    } catch (err) {
      setInverseError(err instanceof Error ? err.message : 'Inverse SyncTeX failed')
    } finally {
      setInverseLoading(false)
    }
  }

  const handleSubmitAnnotation = async (mode: 'issue' | 'discuss' | 'pr') => {
    if (!onCreateIssueFromPdf || !inverseResult?.found || !inverseResult.file || !inverseResult.line) {
      return
    }
    const bodyText = noteBody.trim()
    if (!bodyText) return

    const autoTitle =
      noteTitle.trim() ||
      (bodyText.length > 52 ? `${bodyText.slice(0, 52)}...` : bodyText)

    const commentKind: CommentKind = mode === 'pr' ? 'request_pr' : 'comment'
    const triggerAgent = mode === 'discuss' || mode === 'pr'

    setCreatingAction(mode)
    try {
      await onCreateIssueFromPdf({
        file: inverseResult.file,
        file_path: inverseResult.file,
        line_start: inverseResult.line,
        line_end: inverseResult.line,
        source: 'user',
        severity: 'major',
        title: autoTitle,
        rationale: bodyText,
        snippet: inverseResult.snippet ?? '',
        initial_comment: triggerAgent ? bodyText : undefined,
        comment_kind: triggerAgent ? commentKind : undefined,
        trigger_agent: triggerAgent,
      })
      setPopoverOpen(false)
      setNoteTitle('')
      setNoteBody('')
    } finally {
      setCreatingAction(null)
    }
  }

  const pdfSrc = api.pdfUrl(repoId, pdfNonce, pdfPage)
  const pageBadgeText = effectiveTotalPages
    ? t('pdf.pageBadgeTotal', { page: pdfPage, total: effectiveTotalPages })
    : t('pdf.pageBadge', { page: pdfPage })

  return (
    <div className="flex h-full min-w-0 flex-col border-l border-[#262c36] bg-[#0b0f15]">
      {/* PDF Toolbar Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#262c36] bg-[#161b22] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-purple-500/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-semibold text-purple-200">
            <FileText className="h-3 w-3 text-purple-300" />
            {pageBadgeText}
          </span>
          {focusLabel && (
            <span
              className="max-w-[140px] truncate rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#8b949e]"
              title={focusLabel}
            >
              {focusLabel}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {/* Prev / Input / Next */}
          <div className="flex items-center rounded-md border border-[#30363d] bg-[#0d1117] p-0.5">
            <button
              type="button"
              disabled={pdfPage <= 1}
              onClick={() => onPageChange(clampPage(pdfPage - 1))}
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
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={commitPageInput}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitPageInput()
              }}
              aria-label="Page number"
              className="w-10 bg-transparent text-center font-mono text-[11px] text-[#e6edf3] focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <button
              type="button"
              disabled={effectiveTotalPages != null && pdfPage >= effectiveTotalPages}
              onClick={() => onPageChange(clampPage(pdfPage + 1))}
              title={t('pdf.next')}
              className="rounded p-1 text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Zoom selector (PDF.js mode) */}
          {renderMode === 'pdfjs' && (
            <select
              value={zoom}
              onChange={(e) => setZoom(e.target.value as ZoomSetting)}
              aria-label="PDF Zoom"
              className="rounded-md border border-[#30363d] bg-[#0d1117] px-1.5 py-1 text-[11px] text-[#c9d1d9] focus:border-sky-500 focus:outline-none"
            >
              <option value="fit">{t('pdf.fitWidth')}</option>
              <option value="0.75">75%</option>
              <option value="1">100%</option>
              <option value="1.25">125%</option>
              <option value="1.5">150%</option>
            </select>
          )}

          {/* Click-to-Annotate Toggle */}
          {renderMode === 'pdfjs' && pdfAvailable && (
            <button
              type="button"
              onClick={() => setAnnotateMode((v) => !v)}
              title={t('pdf.annotateHint')}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                annotateMode
                  ? 'border-sky-400/70 bg-sky-500/20 text-sky-200 shadow-[0_0_10px_rgba(56,189,248,0.22)]'
                  : 'border-[#30363d] bg-[#21262d] text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-200'
              }`}
            >
              <Crosshair className="h-3 w-3" />
              {t('pdf.annotate')}
            </button>
          )}

          {/* Mode Toggle: PDF.js vs Native iframe */}
          {pdfAvailable && (
            <button
              type="button"
              onClick={() => setRenderMode((m) => (m === 'pdfjs' ? 'iframe' : 'pdfjs'))}
              title="Toggle PDF.js Canvas / Native iframe"
              className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#c9d1d9] hover:bg-[#2a313c]"
            >
              <Layers className="h-3 w-3 text-purple-300" />
              {renderMode === 'pdfjs' ? t('pdf.modePdfjs') : t('pdf.modeIframe')}
            </button>
          )}

          <button
            type="button"
            onClick={onRefresh}
            title={t('pdf.refresh')}
            className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#c9d1d9] hover:bg-[#2a313c]"
          >
            <RefreshCw className="h-3 w-3" />
            {t('pdf.refresh')}
          </button>

          {pdfAvailable && (
            <a
              href={pdfSrc}
              target="_blank"
              rel="noreferrer"
              title={t('pdf.openTab')}
              className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-sky-300 hover:bg-[#2a313c]"
            >
              {t('pdf.openTab')}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}

          <button
            type="button"
            onClick={onClose}
            title={t('pdf.collapse')}
            className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2 py-1 text-[11px] text-[#8b949e] hover:bg-[#2a313c] hover:text-[#e6edf3]"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
            {t('pdf.collapse')}
          </button>
        </div>
      </div>

      {/* Annotate Mode Tip Bar */}
      {renderMode === 'pdfjs' && annotateMode && pdfAvailable && (
        <div className="flex items-center justify-between border-b border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-[11px] text-sky-200">
          <span className="flex items-center gap-1.5">
            <Crosshair className="h-3.5 w-3.5 text-sky-300" />
            {t('pdf.annotateHint')}
          </span>
          <button
            type="button"
            onClick={() => setAnnotateMode(false)}
            className="rounded p-0.5 text-sky-300 hover:bg-sky-500/20"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* PDF Body */}
      <div className="relative min-h-0 flex-1 bg-slate-950">
        {!pdfAvailable ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <FileText className="h-9 w-9 text-[#30363d]" />
            <div className="space-y-1">
              <p className="text-xs font-semibold text-[#c9d1d9]">{t('pdf.emptyTitle')}</p>
              <p className="max-w-xs text-[11px] text-[#8b949e]">{t('pdf.emptyDesc')}</p>
            </div>
            <button
              type="button"
              disabled={compiling}
              onClick={onCompile}
              className="inline-flex items-center gap-1.5 rounded-md bg-purple-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
            >
              <Hammer className="h-3.5 w-3.5" />
              {t('topbar.compile')}
            </button>
          </div>
        ) : renderMode === 'iframe' ? (
          <>
            <iframe
              key={`${repoId}-${pdfNonce}-${pdfPage}`}
              src={pdfSrc}
              title="PaperOps PDF Preview"
              className="h-full w-full border-0 bg-slate-950"
            />
            {isDragging && <div className="absolute inset-0 z-10 cursor-col-resize bg-transparent" />}
          </>
        ) : (
          <div
            ref={scrollContainerRef}
            className="relative h-full w-full overflow-auto bg-[#0b0f15] p-3.5"
          >
            {pdfError && (
              <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                  {pdfError}
                </span>
                <button
                  type="button"
                  onClick={() => setRenderMode('iframe')}
                  className="rounded border border-red-400/40 px-2 py-0.5 text-[11px] hover:bg-red-500/20"
                >
                  {t('pdf.modeIframe')}
                </button>
              </div>
            )}

            {(docLoading || pageRendering) && (
              <div className="pointer-events-none absolute top-3 right-4 z-20 inline-flex items-center gap-1.5 rounded-full border border-[#30363d] bg-[#161b22]/90 px-2.5 py-1 text-[11px] text-[#c9d1d9] shadow-lg backdrop-blur">
                <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                {t('pdf.rendering')}
              </div>
            )}

            {/* Centered Canvas + Overlay Wrapper */}
            <div className="flex min-h-full justify-center">
              <div
                className="relative inline-block self-start rounded shadow-2xl ring-1 ring-[#262c36]"
                style={
                  canvasDims
                    ? { width: `${canvasDims.width}px`, height: `${canvasDims.height}px` }
                    : undefined
                }
              >
                <canvas
                  ref={canvasRef}
                  onClick={(e) => void handleCanvasClick(e)}
                  className={`block bg-white ${annotateMode ? 'cursor-crosshair' : 'cursor-default'}`}
                />

                {/* Forward SyncTeX Amber Highlight Overlays */}
                {pageHighlightBoxes.map((box, idx) => (
                  <div
                    key={`${box.page}-${idx}-${box.x}-${box.y}`}
                    ref={idx === 0 ? firstHighlightRef : undefined}
                    data-synctex-highlight="true"
                    style={{
                      left: `${box.x * renderScale}px`,
                      top: `${box.y * renderScale}px`,
                      width: `${Math.max(14, box.width * renderScale)}px`,
                      height: `${Math.max(11, box.height * renderScale)}px`,
                    }}
                    className="pointer-events-none absolute rounded-sm border border-amber-400/80 bg-amber-400/25 shadow-[0_0_12px_rgba(251,191,36,0.35)] transition-all duration-200"
                  />
                ))}

                {/* Inverse SyncTeX Clicked Box Overlay (Sky Blue) */}
                {popoverOpen && inverseResult?.box && inverseResult.box.page === pdfPage && (
                  <div
                    data-synctex-inverse-box="true"
                    style={{
                      left: `${inverseResult.box.x * renderScale}px`,
                      top: `${inverseResult.box.y * renderScale}px`,
                      width: `${Math.max(14, inverseResult.box.width * renderScale)}px`,
                      height: `${Math.max(11, inverseResult.box.height * renderScale)}px`,
                    }}
                    className="pointer-events-none absolute rounded-sm border-2 border-sky-400 bg-sky-400/20 shadow-[0_0_14px_rgba(56,189,248,0.4)]"
                  />
                )}

                {/* Click Dot Indicator */}
                {popoverOpen && clickPt && (
                  <div
                    style={{
                      left: `${clickPt.x * renderScale - 4}px`,
                      top: `${clickPt.y * renderScale - 4}px`,
                    }}
                    className="pointer-events-none absolute h-2 w-2 rounded-full bg-sky-400 ring-4 ring-sky-400/35"
                  />
                )}
              </div>
            </div>

            {/* Inverse SyncTeX Floating Dark Popover (Anchored cleanly inside PDF pane) */}
            {popoverOpen && (
              <div
                data-synctex-popover="true"
                className="sticky bottom-3 left-3 z-30 mx-auto mt-3 w-full max-w-md rounded-xl border border-sky-500/45 bg-[#161b22]/96 p-3.5 shadow-2xl backdrop-blur"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[#262c36] pb-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-200">
                    <Crosshair className="h-3.5 w-3.5 text-sky-400" />
                    {t('pdf.popoverTitle')}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPopoverOpen(false)}
                    className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {inverseLoading ? (
                  <div className="flex items-center gap-2 py-4 text-xs text-[#8b949e]">
                    <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                    {t('pdf.locating')}
                  </div>
                ) : inverseError ? (
                  <div className="mt-2.5 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                    {inverseError}
                  </div>
                ) : !inverseResult?.found || !inverseResult.file ? (
                  <div className="mt-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    {t('pdf.notFound')}
                  </div>
                ) : (
                  <div className="mt-2.5 space-y-2.5">
                    {/* Resolved File:Line + Section Badge */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-mono font-semibold text-sky-200">
                        {inverseResult.file}:{inverseResult.line}
                      </span>
                      {inverseResult.section_title && (
                        <span className="inline-flex items-center gap-1 rounded bg-[#0d1117] px-2 py-0.5 text-[10px] text-[#8b949e]">
                          <BookOpen className="h-2.5 w-2.5 text-sky-400" />
                          {inverseResult.section_title}
                        </span>
                      )}
                    </div>

                    {/* Exact LaTeX Snippet Preview */}
                    {inverseResult.snippet && (
                      <pre className="max-h-24 overflow-auto rounded-md border border-[#262c36] bg-[#0d1117] px-2.5 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[#c9d1d9]">
                        {inverseResult.snippet}
                      </pre>
                    )}

                    {/* Title (optional) + Note Textarea */}
                    <input
                      type="text"
                      value={noteTitle}
                      onChange={(e) => setNoteTitle(e.target.value)}
                      placeholder={t('pdf.titlePlaceholder')}
                      className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    />
                    <textarea
                      rows={2}
                      value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)}
                      placeholder={t('pdf.bodyPlaceholder')}
                      className="w-full resize-y rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    />

                    {/* 3 Action Buttons */}
                    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={!noteBody.trim() || creatingAction !== null}
                        onClick={() => void handleSubmitAnnotation('issue')}
                        className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] hover:bg-[#2a313c] disabled:opacity-40"
                      >
                        {creatingAction === 'issue' ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Plus className="h-3 w-3 text-[#8b949e]" />
                        )}
                        {t('pdf.createIssue')}
                      </button>

                      <button
                        type="button"
                        disabled={!noteBody.trim() || creatingAction !== null}
                        onClick={() => void handleSubmitAnnotation('discuss')}
                        className="inline-flex items-center gap-1 rounded-md border border-sky-500/45 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                      >
                        {creatingAction === 'discuss' ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3 text-sky-300" />
                        )}
                        {t('pdf.createAndDiscuss')}
                      </button>

                      <button
                        type="button"
                        disabled={!noteBody.trim() || creatingAction !== null}
                        onClick={() => void handleSubmitAnnotation('pr')}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                      >
                        {creatingAction === 'pr' ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <GitPullRequest className="h-3 w-3" />
                        )}
                        {t('pdf.createAndPr')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
