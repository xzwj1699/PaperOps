import { memo, useEffect, useMemo, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import { Loader2 } from 'lucide-react'
import type { PdfEyeCareMode } from '../../utils/themeManager'
import type { HighlightBox } from '../../types'

export interface DraftBox {
  page: number
  x1: number
  y1: number
  x2: number
  y2: number
}

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy
  pageNum: number
  displayScale: number
  committedRenderScale: number
  baseWidth: number
  baseHeight: number
  shouldRender: boolean
  annotateMode: boolean
  eyeCareMode: PdfEyeCareMode
  highlights: HighlightBox[]
  highlightFading: boolean
  draftBox: DraftBox | null
  pinnedBox: HighlightBox | null
  clickPt: { page: number; x: number; y: number } | null
  registerPageEl: (pageNum: number, el: HTMLDivElement | null) => void
  registerCanvasEl: (pageNum: number, el: HTMLCanvasElement | null) => void
  onMouseDownPage: (pageNum: number, e: React.MouseEvent<HTMLDivElement>) => void
  onDoubleClickPage: (pageNum: number, e: React.MouseEvent<HTMLDivElement>) => void
}

export const PdfPageCanvas = memo(function PdfPageCanvas({
  pdfDoc,
  pageNum,
  displayScale,
  committedRenderScale,
  baseWidth,
  baseHeight,
  shouldRender,
  annotateMode,
  eyeCareMode,
  highlights,
  highlightFading,
  draftBox,
  pinnedBox,
  clickPt,
  registerPageEl,
  registerCanvasEl,
  onMouseDownPage,
  onDoubleClickPage,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const textLayerRef = useRef<HTMLDivElement | null>(null)
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null)
  const textLayerTaskRef = useRef<pdfjsLib.TextLayer | null>(null)
  const lastRenderedKeyRef = useRef<string>('')
  const [pageBaseDims, setPageBaseDims] = useState<{ width: number; height: number } | null>(null)
  const [hasPainted, setHasPainted] = useState(false)
  const [renderedTextScale, setRenderedTextScale] = useState<number>(committedRenderScale)

  const effBaseW = pageBaseDims?.width ?? baseWidth
  const effBaseH = pageBaseDims?.height ?? baseHeight
  const displayWidth = Math.max(120, Math.round(effBaseW * displayScale))
  const displayHeight = Math.max(160, Math.round(effBaseH * displayScale))

  // Only reset painted flag when the underlying PDF document itself changes
  useEffect(() => {
    setPageBaseDims(null)
    setHasPainted(false)
    lastRenderedKeyRef.current = ''
    if (textLayerRef.current) {
      textLayerRef.current.replaceChildren()
    }
  }, [pdfDoc])

  // Double-buffered offscreen Retina rasterization + selectable PDF.js TextLayer
  useEffect(() => {
    if (!shouldRender) return
    if (!canvasRef.current) return

    const key = `${pdfDoc.fingerprints?.[0] ?? 'doc'}:${pageNum}:${committedRenderScale.toFixed(4)}`
    if (lastRenderedKeyRef.current === key) return

    let cancelled = false

    const run = async () => {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel()
          } catch {
            // ignore
          }
          renderTaskRef.current = null
        }
        if (textLayerTaskRef.current) {
          try {
            textLayerTaskRef.current.cancel()
          } catch {
            // ignore
          }
          textLayerTaskRef.current = null
        }

        const page = await pdfDoc.getPage(pageNum)
        if (cancelled) return

        const baseVp = page.getViewport({ scale: 1 })
        setPageBaseDims((prev) =>
          prev &&
          Math.abs(prev.width - baseVp.width) < 0.5 &&
          Math.abs(prev.height - baseVp.height) < 0.5
            ? prev
            : { width: baseVp.width, height: baseVp.height },
        )

        const viewport = page.getViewport({ scale: committedRenderScale })
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
        const targetW = Math.max(1, Math.floor(viewport.width * dpr))
        const targetH = Math.max(1, Math.floor(viewport.height * dpr))

        // Render completely into an offscreen buffer so the visible canvas NEVER blanks white
        const offscreen = document.createElement('canvas')
        offscreen.width = targetW
        offscreen.height = targetH
        const offCtx = offscreen.getContext('2d')
        if (!offCtx) return
        offCtx.fillStyle = '#ffffff'
        offCtx.fillRect(0, 0, targetW, targetH)

        const task = page.render({
          canvas: offscreen,
          canvasContext: offCtx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        })
        renderTaskRef.current = task
        await task.promise
        if (cancelled) return

        // Atomic synchronous swap: resize visible canvas and immediately blit completed bitmap
        const visibleCanvas = canvasRef.current
        if (visibleCanvas) {
          visibleCanvas.width = targetW
          visibleCanvas.height = targetH
          const visCtx = visibleCanvas.getContext('2d')
          if (visCtx) {
            visCtx.drawImage(offscreen, 0, 0)
          }
        }
        setHasPainted(true)

        // Render native selectable PDF.js TextLayer over the rasterized page
        const textLayerEl = textLayerRef.current
        if (textLayerEl && !cancelled) {
          const textContent = await page.getTextContent()
          if (cancelled) return
          textLayerEl.replaceChildren()
          textLayerEl.style.setProperty('--total-scale-factor', String(committedRenderScale))
          const textLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textLayerEl,
            viewport,
          })
          textLayerTaskRef.current = textLayer
          await textLayer.render()
          if (!cancelled) {
            setRenderedTextScale(committedRenderScale)
          }
        }

        if (!cancelled) {
          lastRenderedKeyRef.current = key
        }
      } catch (err: unknown) {
        const name = (err as { name?: string })?.name
        if (!cancelled && name !== 'RenderingCancelledException' && name !== 'AbortException') {
          // keep previously painted bitmap gracefully
        }
      }
    }

    void run()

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
      if (textLayerTaskRef.current) {
        try {
          textLayerTaskRef.current.cancel()
        } catch {
          // ignore
        }
        textLayerTaskRef.current = null
      }
    }
  }, [pdfDoc, pageNum, committedRenderScale, shouldRender])

  const draftRect = useMemo(() => {
    if (!draftBox || draftBox.page !== pageNum) return null
    const x = Math.min(draftBox.x1, draftBox.x2)
    const y = Math.min(draftBox.y1, draftBox.y2)
    const w = Math.abs(draftBox.x2 - draftBox.x1)
    const h = Math.abs(draftBox.y2 - draftBox.y1)
    return { x, y, w, h }
  }, [draftBox, pageNum])

  const textInteractive = !annotateMode && !draftBox
  const textScaleRatio =
    renderedTextScale > 0 && Math.abs(displayScale - renderedTextScale) > 0.001
      ? displayScale / renderedTextScale
      : null

  return (
    <div
      ref={(el) => registerPageEl(pageNum, el)}
      data-pdf-page={pageNum}
      onMouseDownCapture={(e) => {
        if (e.altKey) onMouseDownPage(pageNum, e)
      }}
      onMouseDown={(e) => {
        if (!e.altKey) onMouseDownPage(pageNum, e)
      }}
      onDoubleClick={(e) => onDoubleClickPage(pageNum, e)}
      style={{ width: `${displayWidth}px`, height: `${displayHeight}px` }}
      className={`relative mx-auto shrink-0 overflow-hidden rounded bg-white shadow-xl ring-1 ring-[#262c36] ${
        annotateMode ? 'cursor-crosshair select-none' : 'cursor-default'
      }`}
    >
      <canvas
        ref={(el) => {
          canvasRef.current = el
          registerCanvasEl(pageNum, el)
        }}
        data-pdf-canvas={pageNum}
        data-pdf-eyecare={eyeCareMode}
        className={`block h-full w-full transition-[filter] duration-200 ${
          eyeCareMode === 'sepia'
            ? 'paperops-pdf-eyecare-sepia'
            : eyeCareMode === 'dark'
              ? 'paperops-pdf-eyecare-dark'
              : ''
        }`}
      />

      {/* Native PDF.js Selectable TextLayer (GPU-scaled smoothly during divider drag) */}
      <div
        ref={textLayerRef}
        data-pdf-text-layer={pageNum}
        style={{
          ['--total-scale-factor' as string]: renderedTextScale,
          transform: textScaleRatio !== null ? `scale(${textScaleRatio})` : undefined,
        }}
        className={`paperops-text-layer z-10 ${
          textInteractive ? 'pointer-events-auto select-text' : 'pointer-events-none select-none'
        }`}
      />

      {/* Subtle page number watermark ONLY before first paint (never flickers on resize) */}
      {!hasPainted && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[#11161f] text-xs text-[#6e7681]">
          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin text-sky-400" />
          P.{pageNum}
        </div>
      )}

      {/* Forward SyncTeX Amber Highlight Overlays (auto-fades smoothly like Overleaf) */}
      {highlights.map((box, idx) => (
        <div
          key={`${box.page}-${idx}-${box.x}-${box.y}`}
          data-synctex-highlight="true"
          data-synctex-page={pageNum}
          style={{
            left: `${box.x * displayScale}px`,
            top: `${box.y * displayScale}px`,
            width: `${Math.max(14, box.width * displayScale)}px`,
            height: `${Math.max(11, box.height * displayScale)}px`,
          }}
          className={`pointer-events-none absolute z-20 rounded-sm border border-amber-400/80 bg-amber-400/25 shadow-[0_0_12px_rgba(251,191,36,0.35)] transition-opacity duration-700 ease-out ${
            highlightFading ? 'opacity-0' : 'opacity-100'
          }`}
        />
      ))}

      {/* Live Dragging Dashed Sky-Blue Box */}
      {draftRect && (
        <div
          data-synctex-draft-box="true"
          style={{
            left: `${draftRect.x * displayScale}px`,
            top: `${draftRect.y * displayScale}px`,
            width: `${Math.max(2, draftRect.w * displayScale)}px`,
            height: `${Math.max(2, draftRect.h * displayScale)}px`,
          }}
          className="pointer-events-none absolute z-20 rounded-sm border-2 border-dashed border-sky-400 bg-sky-400/15"
        />
      )}

      {/* Pinned Sky-Blue Box while Popover is Open */}
      {pinnedBox && pinnedBox.page === pageNum && (
        <div
          data-synctex-inverse-box="true"
          style={{
            left: `${pinnedBox.x * displayScale}px`,
            top: `${pinnedBox.y * displayScale}px`,
            width: `${Math.max(14, pinnedBox.width * displayScale)}px`,
            height: `${Math.max(11, pinnedBox.height * displayScale)}px`,
          }}
          className="pointer-events-none absolute z-20 rounded-sm border-2 border-sky-400 bg-sky-400/18 shadow-[0_0_14px_rgba(56,189,248,0.4)]"
        />
      )}

      {/* Single-Click Marker Dot */}
      {clickPt && clickPt.page === pageNum && (
        <div
          style={{
            left: `${clickPt.x * displayScale - 4}px`,
            top: `${clickPt.y * displayScale - 4}px`,
          }}
          className="pointer-events-none absolute z-20 h-2 w-2 rounded-full bg-sky-400 ring-4 ring-sky-400/35"
        />
      )}
    </div>
  )
})

