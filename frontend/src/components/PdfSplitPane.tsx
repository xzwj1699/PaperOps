import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileCode2,
  FileText,
  GitPullRequest,
  Hammer,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Send,
  SquareDashedMousePointer,
  Sun,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { CustomSelect } from './CustomSelect'
import { useI18n } from '../i18n'
import { useAppearance, type PdfEyeCareMode } from '../utils/themeManager'
import type {
  CommentKind,
  CreateIssuePayload,
  HighlightBox,
  InverseSyncTexBoxResponse,
} from '../types'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

type ZoomSetting = 'fit' | number

const ZOOM_MIN = 0.5
const ZOOM_MAX = 3.0
const ZOOM_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const

interface DraftBox {
  page: number
  x1: number
  y1: number
  x2: number
  y2: number
}

interface PdfSplitPaneProps {
  repoId: string
  pdfAvailable: boolean
  pdfPage: number
  totalPages: number | null
  pdfNonce: number
  boxAnnotateSignal?: number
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
  onEditSource?: (file: string, line: number) => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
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

const PdfPageCanvas = memo(function PdfPageCanvas({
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

export function PdfSplitPane({
  repoId,
  pdfAvailable,
  pdfPage,
  totalPages,
  pdfNonce,
  boxAnnotateSignal = 0,
  focusLabel: _focusLabel,
  highlightBoxes = [],
  isDragging = false,
  compiling = false,
  onPageChange,
  onTotalPagesDetected,
  onRefresh,
  onClose: _onClose,
  onCompile,
  onCreateIssueFromPdf,
  onEditSource,
  onToast,
}: PdfSplitPaneProps) {
  const { lang, t } = useI18n()
  const { settings: appearance, cyclePdfEyeCare } = useAppearance()
  const eyeCareMode = appearance.pdfEyeCare

  const [zoom, setZoom] = useState<ZoomSetting>('fit')
  const [committedZoom, setCommittedZoom] = useState<ZoomSetting>('fit')
  const [annotateMode, setAnnotateMode] = useState(false)
  const [pageInput, setPageInput] = useState(String(pdfPage))
  const [highlightPhase, setHighlightPhase] = useState<'visible' | 'fading' | 'hidden'>('hidden')

  // Auto-fade forward SyncTeX amber highlight after ~2.6s (just like Overleaf)
  useEffect(() => {
    if (highlightBoxes.length === 0) {
      setHighlightPhase('hidden')
      return
    }
    setHighlightPhase('visible')
    const fadeTimer = window.setTimeout(() => {
      setHighlightPhase('fading')
    }, 2600)
    const hideTimer = window.setTimeout(() => {
      setHighlightPhase('hidden')
    }, 3350)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(hideTimer)
    }
  }, [highlightBoxes])

  useEffect(() => {
    if (boxAnnotateSignal > 0) {
      setAnnotateMode(true)
    }
  }, [boxAnnotateSignal])

  // PDF.js document & continuous multi-page geometry state
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null)
  const [docPages, setDocPages] = useState<number | null>(null)
  const [basePageSize, setBasePageSize] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  })
  const [docLoading, setDocLoading] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [containerWidth, setContainerWidth] = useState<number>(540)
  const [committedContainerWidth, setCommittedContainerWidth] = useState<number>(540)
  const hasInitialWidthRef = useRef(false)
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2]))

  // Drag-to-draw-box & inverse SyncTeX popover state
  const [draftBox, setDraftBox] = useState<DraftBox | null>(null)
  const [pinnedBox, setPinnedBox] = useState<HighlightBox | null>(null)
  const [clickPt, setClickPt] = useState<{ page: number; x: number; y: number } | null>(null)
  const [cropDataUrl, setCropDataUrl] = useState<string | null>(null)
  const [inverseLoading, setInverseLoading] = useState(false)
  const [inverseResult, setInverseResult] = useState<InverseSyncTexBoxResponse | null>(null)
  const [inverseError, setInverseError] = useState<string | null>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [popoverCoords, setPopoverCoords] = useState<{
    top?: number
    bottom?: number
    left: number
  } | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
    }
  }, [])
  const [showSnippet, setShowSnippet] = useState(false)
  const [noteBody, setNoteBody] = useState('')
  const [creatingAction, setCreatingAction] = useState<'agent' | 'pr' | 'issue' | null>(null)

  const paneBodyRef = useRef<HTMLDivElement | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const canvasElsRef = useRef<Map<number, HTMLCanvasElement>>(new Map())
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const lastScrollReportedPageRef = useRef<number>(pdfPage)
  const programmaticScrollUntilRef = useRef<number>(0)
  const scrollRafRef = useRef<number | null>(null)
  const renderScaleRef = useRef<number>(1)
  const pendingPinchScaleRef = useRef<number | null>(null)
  const pinchAnchorRef = useRef<{
    baseScale: number
    baseScrollLeft: number
    baseScrollTop: number
    ptrX: number
    ptrY: number
  } | null>(null)
  const gestureBaseScaleRef = useRef<number | null>(null)
  const highlightBoxesRef = useRef<HighlightBox[]>(highlightBoxes)
  highlightBoxesRef.current = highlightBoxes

  const effectiveTotalPages = docPages ?? totalPages

  // Live GPU scale (updates smoothly at 60fps during divider drag & trackpad pinch)
  const renderScale = useMemo(() => {
    if (zoom === 'fit') {
      return Math.max(0.45, (containerWidth - 32) / basePageSize.width)
    }
    return zoom
  }, [zoom, containerWidth, basePageSize.width])

  renderScaleRef.current = renderScale

  // Apply cursor-anchored scroll synchronously after React commits resized page geometry
  // so multi-event trackpad pinches never drift, flash, or clamp against stale scrollHeight.
  useLayoutEffect(() => {
    const anchor = pinchAnchorRef.current
    const scroller = scrollContainerRef.current
    if (anchor && scroller && anchor.baseScale > 0) {
      const ratio = renderScale / anchor.baseScale
      if (Math.abs(ratio - 1) > 0.0001) {
        programmaticScrollUntilRef.current = Date.now() + 120
        scroller.scrollLeft = Math.max(
          0,
          (anchor.baseScrollLeft + anchor.ptrX) * ratio - anchor.ptrX,
        )
        scroller.scrollTop = Math.max(
          0,
          (anchor.baseScrollTop + anchor.ptrY) * ratio - anchor.ptrY,
        )
      }
      pinchAnchorRef.current = null
    }
    pendingPinchScaleRef.current = null
  }, [renderScale])

  // Debounced rasterization scale (180ms after resize/pinch settles; instant on dropdown preset)
  const committedRenderScale = useMemo(() => {
    if (committedZoom === 'fit') {
      return Math.max(0.45, (committedContainerWidth - 32) / basePageSize.width)
    }
    return committedZoom
  }, [committedZoom, committedContainerWidth, basePageSize.width])

  useEffect(() => {
    if (!hasInitialWidthRef.current || isDragging) return
    const timer = window.setTimeout(() => {
      setCommittedContainerWidth(containerWidth)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [containerWidth, isDragging])

  useEffect(() => {
    if (zoom === committedZoom) return
    const timer = window.setTimeout(() => {
      setCommittedZoom(zoom)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [zoom, committedZoom])

  const handleSelectZoom = (rawValue: string) => {
    if (rawValue === 'fit') {
      pendingPinchScaleRef.current = null
      setZoom('fit')
      setCommittedZoom('fit')
      return
    }
    const parsed = parseFloat(rawValue)
    if (Number.isFinite(parsed)) {
      const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, parsed))
      pendingPinchScaleRef.current = null
      setZoom(clamped)
      setCommittedZoom(clamped)
    }
  }

  // Native MacBook Trackpad two-finger pinch-to-zoom (wheel + ctrlKey/metaKey, passive: false)
  // and Safari gesture events, cursor-anchored with 60fps GPU scaling + 180ms Retina sharpen
  useEffect(() => {
    const scroller = scrollContainerRef.current
    if (!scroller) return

    const applyAnchoredScale = (nextRaw: number, clientX: number, clientY: number) => {
      const prevScale = pendingPinchScaleRef.current ?? renderScaleRef.current
      const nextScale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(nextRaw.toFixed(4))))
      if (prevScale <= 0 || Math.abs(nextScale - prevScale) < 0.0005) return

      const rect = scroller.getBoundingClientRect()
      const ptrX = clientX - rect.left
      const ptrY = clientY - rect.top

      if (!pinchAnchorRef.current) {
        pinchAnchorRef.current = {
          baseScale: renderScaleRef.current,
          baseScrollLeft: scroller.scrollLeft,
          baseScrollTop: scroller.scrollTop,
          ptrX,
          ptrY,
        }
      } else {
        pinchAnchorRef.current.ptrX = ptrX
        pinchAnchorRef.current.ptrY = ptrY
      }

      pendingPinchScaleRef.current = nextScale
      setZoom(nextScale)
    }

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const prevScale = pendingPinchScaleRef.current ?? renderScaleRef.current
      const factor = Math.exp(-e.deltaY * 0.008)
      applyAnchoredScale(prevScale * factor, e.clientX, e.clientY)
    }

    const handleGestureStart = (e: Event) => {
      e.preventDefault()
      gestureBaseScaleRef.current = pendingPinchScaleRef.current ?? renderScaleRef.current
    }

    const handleGestureChange = (e: Event) => {
      e.preventDefault()
      const ge = e as Event & { scale?: number; clientX?: number; clientY?: number }
      const base = gestureBaseScaleRef.current ?? renderScaleRef.current
      if (typeof ge.scale === 'number' && Number.isFinite(ge.scale)) {
        const rect = scroller.getBoundingClientRect()
        const cx = typeof ge.clientX === 'number' ? ge.clientX : rect.left + rect.width / 2
        const cy = typeof ge.clientY === 'number' ? ge.clientY : rect.top + rect.height / 2
        applyAnchoredScale(base * ge.scale, cx, cy)
      }
    }

    const handleGestureEnd = (e: Event) => {
      e.preventDefault()
      gestureBaseScaleRef.current = null
    }

    scroller.addEventListener('wheel', handleWheel, { passive: false })
    scroller.addEventListener('gesturestart', handleGestureStart, { passive: false })
    scroller.addEventListener('gesturechange', handleGestureChange, { passive: false })
    scroller.addEventListener('gestureend', handleGestureEnd, { passive: false })

    return () => {
      scroller.removeEventListener('wheel', handleWheel)
      scroller.removeEventListener('gesturestart', handleGestureStart)
      scroller.removeEventListener('gesturechange', handleGestureChange)
      scroller.removeEventListener('gestureend', handleGestureEnd)
    }
  }, [pdfAvailable])

  useEffect(() => {
    setPageInput(String(pdfPage))
  }, [pdfPage])

  // Clear popover on repo switch
  useEffect(() => {
    setPopoverOpen(false)
    setPinnedBox(null)
    setDraftBox(null)
    setClickPt(null)
    setCropDataUrl(null)
    setInverseResult(null)
    setInverseError(null)
  }, [repoId])

  // Close popover on global Escape key
  useEffect(() => {
    if (!popoverOpen) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setPopoverOpen(false)
        setPinnedBox(null)
        setClickPt(null)
        setCropDataUrl(null)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [popoverOpen])

  // Track scroll container width for Fit Width scaling (instant on first measure, debounced on resize)
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const updateWidth = () => {
      const w = el.clientWidth
      if (w > 120) {
        setContainerWidth(w)
        if (!hasInitialWidthRef.current) {
          hasInitialWidthRef.current = true
          setCommittedContainerWidth(w)
        }
      }
    }
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [pdfAvailable])

  // Load PDF document via pdfjs-dist
  useEffect(() => {
    if (!pdfAvailable) {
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
      .then(async (doc) => {
        if (cancelled) return
        try {
          const p1 = await doc.getPage(1)
          if (!cancelled) {
            const vp = p1.getViewport({ scale: 1 })
            if (vp.width > 50 && vp.height > 50) {
              setBasePageSize({ width: vp.width, height: vp.height })
            }
          }
        } catch {
          // keep default US Letter fallback
        }
        if (cancelled) return
        setPdfDoc(doc)
        setDocPages(doc.numPages)
        onTotalPagesDetected?.(doc.numPages)
        setVisiblePages(new Set([1, Math.min(2, doc.numPages), Math.min(3, doc.numPages)]))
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
  }, [repoId, pdfNonce, pdfAvailable])

  const registerPageEl = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) pageElsRef.current.set(pageNum, el)
    else pageElsRef.current.delete(pageNum)
  }, [])

  const registerCanvasEl = useCallback((pageNum: number, el: HTMLCanvasElement | null) => {
    if (el) canvasElsRef.current.set(pageNum, el)
    else canvasElsRef.current.delete(pageNum)
  }, [])

  // IntersectionObserver for lazy rendering visible + nearby pages (rootMargin: 600px)
  useEffect(() => {
    const root = scrollContainerRef.current
    if (!root || !pdfDoc) return

    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          let changed = false
          const next = new Set(prev)
          for (const entry of entries) {
            const raw = (entry.target as HTMLElement).dataset.pdfPage
            const pNum = raw ? parseInt(raw, 10) : NaN
            if (Number.isNaN(pNum)) continue
            if (entry.isIntersecting) {
              if (!next.has(pNum)) {
                next.add(pNum)
                changed = true
              }
            }
          }
          return changed ? next : prev
        })
      },
      { root, rootMargin: '600px 0px', threshold: 0.01 },
    )

    pageElsRef.current.forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [pdfDoc, docPages])

  // Track currently most visible page on scroll and update top-bar page indicator live
  const handleScroll = useCallback(() => {
    const scroller = scrollContainerRef.current
    if (!scroller || !docPages) return
    if (Date.now() < programmaticScrollUntilRef.current) return

    if (scrollRafRef.current !== null) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null
      const viewTop = scroller.scrollTop
      const viewBottom = viewTop + scroller.clientHeight

      let bestPage = lastScrollReportedPageRef.current
      let bestOverlap = -1

      for (let p = 1; p <= docPages; p++) {
        const el = pageElsRef.current.get(p)
        if (!el) continue
        const top = el.offsetTop
        const bottom = top + el.offsetHeight
        const overlap = Math.max(0, Math.min(viewBottom, bottom) - Math.max(viewTop, top))
        if (overlap > bestOverlap) {
          bestOverlap = overlap
          bestPage = p
        }
      }

      if (bestOverlap > 0) {
        // Ensure nearby pages are marked for rendering immediately during fast scrolls
        setVisiblePages((prev) => {
          if (
            prev.has(bestPage) &&
            (bestPage <= 1 || prev.has(bestPage - 1)) &&
            (bestPage >= docPages || prev.has(bestPage + 1))
          ) {
            return prev
          }
          const next = new Set(prev)
          next.add(bestPage)
          if (bestPage > 1) next.add(bestPage - 1)
          if (bestPage < docPages) next.add(bestPage + 1)
          return next
        })

        if (bestPage !== lastScrollReportedPageRef.current) {
          lastScrollReportedPageRef.current = bestPage
          onPageChange(bestPage)
        }
      }
    })
  }, [docPages, onPageChange])

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current)
      }
    }
  }, [])

  const scrollToTargetPage = useCallback(
    (targetPage: number, boxes: HighlightBox[], behavior: ScrollBehavior = 'smooth') => {
      const scroller = scrollContainerRef.current
      if (!scroller) return
      const pageEl = pageElsRef.current.get(targetPage)
      if (!pageEl) return

      programmaticScrollUntilRef.current = Date.now() + 500
      lastScrollReportedPageRef.current = targetPage

      // Ensure target page + neighbors are queued for render
      setVisiblePages((prev) => {
        const next = new Set(prev)
        next.add(targetPage)
        if (targetPage > 1) next.add(targetPage - 1)
        if (docPages && targetPage < docPages) next.add(targetPage + 1)
        return next
      })

      const firstBox = boxes.find((b) => b.page === targetPage)
      if (firstBox) {
        const boxCenterInScroller =
          pageEl.offsetTop + (firstBox.y + firstBox.height / 2) * renderScaleRef.current
        const desiredTop = Math.max(0, boxCenterInScroller - scroller.clientHeight / 2)
        scroller.scrollTo({ top: desiredTop, behavior })
      } else {
        scroller.scrollTo({ top: Math.max(0, pageEl.offsetTop - 12), behavior })
      }
    },
    [docPages],
  )

  // Programmatic jump when parent changes pdfPage (button click, issue expand, PR select, etc.)
  useEffect(() => {
    if (!pdfDoc) return
    if (pdfPage !== lastScrollReportedPageRef.current) {
      scrollToTargetPage(pdfPage, highlightBoxesRef.current, 'smooth')
    }
  }, [pdfPage, pdfDoc, scrollToTargetPage])

  // Center highlight box ONLY when parent dispatches a new highlightBoxes jump (never during zoom/resize!)
  useEffect(() => {
    if (!pdfDoc || highlightBoxes.length === 0) return
    const targetPage = highlightBoxes[0].page
    const timer = window.setTimeout(() => {
      scrollToTargetPage(targetPage, highlightBoxes, 'smooth')
    }, 40)
    return () => window.clearTimeout(timer)
  }, [highlightBoxes, pdfDoc, scrollToTargetPage])

  // Autofocus comment textarea as soon as inverse SyncTeX resolves
  useEffect(() => {
    if (popoverOpen && !inverseLoading && inverseResult?.found) {
      const timer = window.setTimeout(() => {
        textareaRef.current?.focus()
      }, 30)
      return () => window.clearTimeout(timer)
    }
  }, [popoverOpen, inverseLoading, inverseResult])

  const clampPage = (val: number) => {
    const minClamped = Math.max(1, Math.floor(val))
    if (effectiveTotalPages && effectiveTotalPages > 0) {
      return Math.min(effectiveTotalPages, minClamped)
    }
    return minClamped
  }

  const jumpExplicitPage = (nextPage: number) => {
    const clamped = clampPage(nextPage)
    setPageInput(String(clamped))
    if (clamped !== pdfPage) {
      onPageChange(clamped)
    }
    if (pdfDoc) {
      scrollToTargetPage(clamped, highlightBoxes, 'smooth')
    }
  }

  const commitPageInput = () => {
    const parsed = parseInt(pageInput, 10)
    if (!Number.isNaN(parsed)) {
      jumpExplicitPage(parsed)
    } else {
      setPageInput(String(pdfPage))
    }
  }

  // Compute clamped popover coordinates inside paneBodyRef near the drawn box.
  // Anchors via `bottom` when near the bottom edge so action buttons never clip off-screen!
  const positionPopoverNearClientRect = useCallback(
    (boxBottomClientY: number, boxTopClientY: number, boxLeftClientX: number) => {
      const host = paneBodyRef.current
      if (!host) {
        setPopoverCoords(null)
        return
      }
      const hostRect = host.getBoundingClientRect()
      const popW = Math.min(390, Math.max(240, hostRect.width - 24))
      const estPopH = Math.min(380, Math.max(220, hostRect.height - 24))

      let left = boxLeftClientX - hostRect.left
      left = Math.max(12, Math.min(hostRect.width - popW - 12, left))

      const spaceBelow = hostRect.bottom - boxBottomClientY - 12
      const spaceAbove = boxTopClientY - hostRect.top - 12

      if (spaceBelow >= estPopH) {
        const top = Math.max(10, boxBottomClientY - hostRect.top + 10)
        setPopoverCoords({ top, left })
      } else if (spaceAbove >= estPopH) {
        const bottom = Math.max(12, hostRect.bottom - boxTopClientY + 10)
        setPopoverCoords({ bottom, left })
      } else {
        // Box spans most of the viewport: anchor cleanly to the bottom edge so buttons stay visible
        setPopoverCoords({ bottom: 12, left })
      }
    },
    [],
  )

  const captureBoxThumbnail = useCallback(
    (pageNum: number, x1: number, y1: number, x2: number, y2: number): string | null => {
      const canvas = canvasElsRef.current.get(pageNum)
      if (!canvas || canvas.width === 0 || canvas.height === 0) return null
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return null

      const pxW = Math.abs(x2 - x1) * renderScale
      const pxH = Math.abs(y2 - y1) * renderScale
      if (pxH < 36 && pxW < 60) return null

      const scaleX = canvas.width / rect.width
      const scaleY = canvas.height / rect.height
      const sx = Math.max(0, Math.floor(Math.min(x1, x2) * renderScale * scaleX))
      const sy = Math.max(0, Math.floor(Math.min(y1, y2) * renderScale * scaleY))
      const sw = Math.min(canvas.width - sx, Math.max(1, Math.ceil(pxW * scaleX)))
      const sh = Math.min(canvas.height - sy, Math.max(1, Math.ceil(pxH * scaleY)))
      if (sw < 10 || sh < 10) return null

      try {
        const off = document.createElement('canvas')
        const maxOutW = 360
        const ratio = sw > maxOutW ? maxOutW / sw : 1
        off.width = Math.max(1, Math.round(sw * ratio))
        off.height = Math.max(1, Math.round(sh * ratio))
        const ctx = off.getContext('2d')
        if (!ctx) return null
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, off.width, off.height)
        ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, off.width, off.height)
        return off.toDataURL('image/png')
      } catch {
        return null
      }
    },
    [renderScale],
  )

  // Drag-to-draw-box (or click) mouse lifecycle on any page
  const extractTextFromPdfRegion = useCallback(
    (
      pageNum: number,
      x1Pt: number,
      y1Pt: number,
      x2Pt: number,
      y2Pt: number,
      isPoint = false,
    ): string => {
      const pageEl = pageElsRef.current.get(pageNum)
      if (!pageEl || renderScale <= 0) return ''
      const textLayer = pageEl.querySelector('[data-pdf-text-layer]')
      if (!textLayer) return ''

      const curRect = pageEl.getBoundingClientRect()
      const leftPx = isPoint
        ? Math.max(curRect.left, curRect.left + x1Pt * renderScale - 160)
        : curRect.left + Math.min(x1Pt, x2Pt) * renderScale - 4
      const rightPx = isPoint
        ? Math.min(curRect.right, curRect.left + x1Pt * renderScale + 160)
        : curRect.left + Math.max(x1Pt, x2Pt) * renderScale + 4
      const topPx = isPoint
        ? curRect.top + y1Pt * renderScale - 10
        : curRect.top + Math.min(y1Pt, y2Pt) * renderScale - 3
      const bottomPx = isPoint
        ? curRect.top + y1Pt * renderScale + 10
        : curRect.top + Math.max(y1Pt, y2Pt) * renderScale + 3

      const hits: Array<{ top: number; left: number; text: string }> = []
      const spans = textLayer.querySelectorAll('span')
      for (const span of spans) {
        const raw = span.textContent?.trim()
        if (!raw) continue
        const r = span.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) continue
        if (r.right >= leftPx && r.left <= rightPx && r.bottom >= topPx && r.top <= bottomPx) {
          hits.push({ top: r.top, left: r.left, text: raw })
        }
      }
      if (hits.length === 0) return ''
      hits.sort((a, b) => {
        const rowDiff = Math.round(a.top / 6) - Math.round(b.top / 6)
        return rowDiff !== 0 ? rowDiff : a.left - b.left
      })
      return hits
        .map((h) => h.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 600)
    },
    [renderScale],
  )

  const handleMouseDownPage = useCallback(
    (pageNum: number, e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      if (!annotateMode && !e.altKey) return

      const pageEl = pageElsRef.current.get(pageNum)
      if (!pageEl || renderScale <= 0) return

      e.preventDefault()

      const rect = pageEl.getBoundingClientRect()
      const maxXPt = rect.width / renderScale
      const maxYPt = rect.height / renderScale
      const toPt = (clientX: number, clientY: number) => ({
        x: Math.max(0, Math.min(maxXPt, (clientX - rect.left) / renderScale)),
        y: Math.max(0, Math.min(maxYPt, (clientY - rect.top) / renderScale)),
      })

      const start = toPt(e.clientX, e.clientY)
      let current = start

      setPopoverOpen(false)
      setPinnedBox(null)
      setClickPt(null)
      setCropDataUrl(null)
      setInverseResult(null)
      setInverseError(null)
      setShowSnippet(false)
      setNoteBody('')
      setDraftBox({ page: pageNum, x1: start.x, y1: start.y, x2: start.x, y2: start.y })

      const handleMove = (mv: MouseEvent) => {
        const curRect = pageEl.getBoundingClientRect()
        const cx = Math.max(
          0,
          Math.min(curRect.width / renderScale, (mv.clientX - curRect.left) / renderScale),
        )
        const cy = Math.max(
          0,
          Math.min(curRect.height / renderScale, (mv.clientY - curRect.top) / renderScale),
        )
        current = { x: cx, y: cy }
        setDraftBox({ page: pageNum, x1: start.x, y1: start.y, x2: cx, y2: cy })
      }

      const cleanupDrag = () => {
        window.removeEventListener('mousemove', handleMove)
        window.removeEventListener('mouseup', handleUp)
        if (dragCleanupRef.current === cleanupDrag) {
          dragCleanupRef.current = null
        }
      }

      const handleUp = async (up: MouseEvent) => {
        cleanupDrag()

        const curRect = pageEl.getBoundingClientRect()
        const endX = Math.max(
          0,
          Math.min(curRect.width / renderScale, (up.clientX - curRect.left) / renderScale),
        )
        const endY = Math.max(
          0,
          Math.min(curRect.height / renderScale, (up.clientY - curRect.top) / renderScale),
        )
        current = { x: endX, y: endY }

        const x1 = Math.min(start.x, current.x)
        const y1 = Math.min(start.y, current.y)
        const x2 = Math.max(start.x, current.x)
        const y2 = Math.max(start.y, current.y)
        const dragW = (x2 - x1) * renderScale
        const dragH = (y2 - y1) * renderScale
        const isBoxDrag = dragW > 8 || dragH > 8

        setDraftBox(null)

        // Anchor floating comment card cleanly right below/near the box
        const boxLeftClientX = curRect.left + x1 * renderScale
        const boxTopClientY = curRect.top + y1 * renderScale
        const boxBottomClientY = curRect.top + y2 * renderScale
        positionPopoverNearClientRect(boxBottomClientY, boxTopClientY, boxLeftClientX)

        setPopoverOpen(true)
        setInverseLoading(true)
        setInverseError(null)
        setInverseResult(null)

        if (isBoxDrag) {
          const drawnBox: HighlightBox = {
            page: pageNum,
            x: x1,
            y: y1,
            width: x2 - x1,
            height: y2 - y1,
          }
          setPinnedBox(drawnBox)
          const thumb = captureBoxThumbnail(pageNum, x1, y1, x2, y2)
          setCropDataUrl(thumb)
          const selectedText = extractTextFromPdfRegion(pageNum, x1, y1, x2, y2, false)

          try {
            const res = await api.inverseSyncTexBox(
              repoId,
              pageNum,
              x1,
              y1,
              x2,
              y2,
              6,
              selectedText,
            )
            setInverseResult(res)
          } catch (err) {
            setInverseError(err instanceof Error ? err.message : 'Inverse SyncTeX box failed')
          } finally {
            setInverseLoading(false)
          }
        } else {
          setClickPt({ page: pageNum, x: x1, y: y1 })
          const selectedText = extractTextFromPdfRegion(pageNum, x1, y1, x1, y1, true)
          try {
            const res = await api.inverseSyncTex(repoId, pageNum, x1, y1, selectedText)
            setInverseResult({
              found: res.found,
              file: res.file,
              line_start: res.line,
              line_end: res.line,
              snippet: res.snippet,
              section_title: res.section_title,
              context_lines: res.context_lines,
              box: res.box,
              synctex_available: res.synctex_available,
              matched_by: res.matched_by,
              reason: res.reason,
            })
            if (res.box) {
              setPinnedBox(res.box)
            }
          } catch (err) {
            setInverseError(err instanceof Error ? err.message : 'Inverse SyncTeX failed')
          } finally {
            setInverseLoading(false)
          }
        }
      }

      dragCleanupRef.current?.()
      dragCleanupRef.current = cleanupDrag
      window.addEventListener('mousemove', handleMove)
      window.addEventListener('mouseup', handleUp)
    },
    [
      annotateMode,
      captureBoxThumbnail,
      extractTextFromPdfRegion,
      positionPopoverNearClientRect,
      renderScale,
      repoId,
    ],
  )

  // Overleaf-style Double-Click on PDF -> Instant Jump to Code in WriteView
  const handleDoubleClickPage = useCallback(
    async (pageNum: number, e: React.MouseEvent<HTMLDivElement>) => {
      if (annotateMode || e.altKey || !onEditSource) return
      const pageEl = pageElsRef.current.get(pageNum)
      if (!pageEl || renderScale <= 0) return

      const rect = pageEl.getBoundingClientRect()
      const xPt = Math.max(
        0,
        Math.min(rect.width / renderScale, (e.clientX - rect.left) / renderScale),
      )
      const yPt = Math.max(
        0,
        Math.min(rect.height / renderScale, (e.clientY - rect.top) / renderScale),
      )
      const selectedText = extractTextFromPdfRegion(pageNum, xPt, yPt, xPt, yPt, true)

      try {
        const res = await api.inverseSyncTex(repoId, pageNum, xPt, yPt, selectedText)
        if (res.found && res.file && res.line != null) {
          try {
            window.getSelection()?.removeAllRanges()
          } catch {
            // ignore
          }
          onEditSource(res.file, res.line)
        } else if (!res.found && res.reason === 'no_synctex') {
          onToast?.('info', t('pdf.noSynctexToast'))
        }
      } catch {
        // ignore when synctex cannot resolve double-click coordinate
      }
    },
    [annotateMode, extractTextFromPdfRegion, onEditSource, onToast, renderScale, repoId, t],
  )

  const closePopover = () => {
    setPopoverOpen(false)
    setPinnedBox(null)
    setClickPt(null)
    setCropDataUrl(null)
    setNoteBody('')
  }

  const handleSubmitAnnotation = async (mode: 'agent' | 'pr' | 'issue') => {
    if (
      !onCreateIssueFromPdf ||
      !inverseResult?.found ||
      !inverseResult.file ||
      !inverseResult.line_start
    ) {
      return
    }
    const bodyText = noteBody.trim()
    if (!bodyText) return

    const lineStart = inverseResult.line_start
    const lineEnd = inverseResult.line_end ?? lineStart
    const commentKind: CommentKind = mode === 'pr' ? 'request_pr' : 'comment'
    const triggerAgent = mode === 'agent' || mode === 'pr'

    setCreatingAction(mode)
    try {
      await onCreateIssueFromPdf({
        file: inverseResult.file,
        file_path: inverseResult.file,
        line_start: lineStart,
        line_end: lineEnd,
        source: 'user',
        severity: 'major',
        rationale: bodyText,
        snippet: inverseResult.snippet ?? '',
        initial_comment: triggerAgent ? bodyText : undefined,
        comment_kind: triggerAgent ? commentKind : undefined,
        trigger_agent: triggerAgent,
      })
      closePopover()
    } finally {
      setCreatingAction(null)
    }
  }

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, HighlightBox[]>()
    for (const box of highlightBoxes) {
      const arr = map.get(box.page) ?? []
      arr.push(box)
      map.set(box.page, arr)
    }
    return map
  }, [highlightBoxes])

  const pageNumbers = useMemo(() => {
    const count = docPages ?? 0
    return Array.from({ length: count }, (_, i) => i + 1)
  }, [docPages])

  const pdfSrc = api.pdfUrl(repoId, pdfNonce, pdfPage)
  const pageBadgeText = effectiveTotalPages
    ? t('pdf.pageBadgeTotal', { page: pdfPage, total: effectiveTotalPages })
    : t('pdf.pageBadge', { page: pdfPage })

  const resolvedRangeLabel =
    inverseResult?.file && inverseResult.line_start != null
      ? inverseResult.line_end && inverseResult.line_end > inverseResult.line_start
        ? `${inverseResult.file}:L${inverseResult.line_start}–L${inverseResult.line_end}`
        : `${inverseResult.file}:L${inverseResult.line_start}`
      : null

  return (
    <div className="flex h-full min-w-0 flex-col border-l border-[#262c36] bg-[#0b0f15]">
      {/* PDF Toolbar Header */}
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
              onClick={() => jumpExplicitPage(pdfPage - 1)}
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
              onClick={() => jumpExplicitPage(pdfPage + 1)}
              title={t('pdf.next')}
              className="rounded p-1 text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-35"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Zoom selector (presets + live custom pinch percentage) */}
          {(() => {
            const matchedPreset =
              zoom !== 'fit'
                ? ZOOM_PRESETS.find((p) => Math.abs(p - zoom) < 0.005)
                : undefined
            const selectValue =
              zoom === 'fit'
                ? 'fit'
                : matchedPreset !== undefined
                  ? String(matchedPreset)
                  : String(zoom)
            const isCustomZoom = zoom !== 'fit' && matchedPreset === undefined
            const zoomOptions = [
              { value: 'fit', label: t('pdf.fitWidth') },
              ...(isCustomZoom
                ? [{ value: String(zoom), label: `${Math.round(zoom * 100)}%` }]
                : []),
              ...ZOOM_PRESETS.map((preset) => ({
                value: String(preset),
                label: `${Math.round(preset * 100)}%`,
              })),
            ]
            return (
              <CustomSelect
                value={selectValue}
                onChange={handleSelectZoom}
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
            )
          })()}

          {/* PDF Eye-Care Reading Mode Cycle (原纸 -> 护眼 -> 暗色) */}
          <button
            type="button"
            data-pdf-eyecare-btn="true"
            data-pdf-eyecare-mode={eyeCareMode}
            onClick={cyclePdfEyeCare}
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
              onClick={() => setAnnotateMode((v) => !v)}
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

      {/* Box Comment Mode Tip Bar */}
      {annotateMode && pdfAvailable && (
        <div className="flex items-center justify-between border-b border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-[11px] text-sky-200">
          <span className="flex items-center gap-1.5">
            <SquareDashedMousePointer className="h-3.5 w-3.5 text-sky-300" />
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

      {/* PDF Body Wrapper (anchors floating popover cleanly inside viewport) */}
      <div ref={paneBodyRef} className="relative min-h-0 flex-1 bg-slate-950">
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
        ) : (
          <>
            <div
              ref={scrollContainerRef}
              tabIndex={0}
              onScroll={handleScroll}
              onKeyDown={(e) => {
                if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) {
                  return
                }
                if (e.key === 'PageDown') {
                  e.preventDefault()
                  jumpExplicitPage(pdfPage + 1)
                } else if (e.key === 'PageUp') {
                  e.preventDefault()
                  jumpExplicitPage(pdfPage - 1)
                }
              }}
              data-pdf-scroll-container="true"
              data-pdf-scale={renderScale.toFixed(3)}
              className="relative h-full w-full overflow-auto bg-[#0b0f15] px-3.5 py-3.5 focus:outline-none"
            >
              {pdfError && (
                <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                  <span className="flex items-center gap-1.5">
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                    {pdfError}
                  </span>
                  <a
                    href={pdfSrc}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded border border-red-400/40 px-2 py-0.5 text-[11px] hover:bg-red-500/20"
                  >
                    {t('pdf.openTab')}
                  </a>
                </div>
              )}

              {docLoading && (
                <div className="pointer-events-none sticky top-2 right-2 z-20 ml-auto mb-2 flex w-fit items-center gap-1.5 rounded-full border border-[#30363d] bg-[#161b22]/90 px-2.5 py-1 text-[11px] text-[#c9d1d9] shadow-lg backdrop-blur">
                  <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                  {t('pdf.rendering')}
                </div>
              )}

              {/* Continuous Multi-Page Vertical Stack (1..numPages; w-max + min-w-full allows full horizontal panning when zoomed in) */}
              {pdfDoc && (
                <div className="flex min-w-full w-max flex-col items-center gap-4 pb-10">
                  {pageNumbers.map((pNum) => (
                    <PdfPageCanvas
                      key={`${repoId}-${pdfNonce}-p${pNum}`}
                      pdfDoc={pdfDoc}
                      pageNum={pNum}
                      displayScale={renderScale}
                      committedRenderScale={committedRenderScale}
                      baseWidth={basePageSize.width}
                      baseHeight={basePageSize.height}
                      shouldRender={
                        visiblePages.has(pNum) || Math.abs(pNum - pdfPage) <= 1
                      }
                      annotateMode={annotateMode}
                      eyeCareMode={eyeCareMode}
                      highlights={
                        highlightPhase === 'hidden' ? [] : (highlightsByPage.get(pNum) ?? [])
                      }
                      highlightFading={highlightPhase === 'fading'}
                      draftBox={draftBox}
                      pinnedBox={popoverOpen ? pinnedBox : null}
                      clickPt={popoverOpen ? clickPt : null}
                      registerPageEl={registerPageEl}
                      registerCanvasEl={registerCanvasEl}
                      onMouseDownPage={handleMouseDownPage}
                      onDoubleClickPage={handleDoubleClickPage}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Antigravity-Style Compact Floating Comment Card (Clamped Inside Pane Viewport) */}
            {popoverOpen && (
              <div
                data-synctex-popover="true"
                style={
                  popoverCoords
                    ? {
                        ...(popoverCoords.top !== undefined
                          ? { top: `${popoverCoords.top}px` }
                          : {}),
                        ...(popoverCoords.bottom !== undefined
                          ? { bottom: `${popoverCoords.bottom}px` }
                          : {}),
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
                          closePopover()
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
                    onClick={closePopover}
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
                      {inverseResult?.reason === 'no_synctex'
                        ? t('pdf.noSynctexHint')
                        : t('pdf.notFound')}
                    </p>
                    {inverseResult?.reason === 'no_synctex' && (
                      <button
                        type="button"
                        disabled={compiling}
                        onClick={() => {
                          closePopover()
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
                    {/* Optional Cropped Region Thumbnail (when dragged > 36px tall) */}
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

                    {/* Collapsible 2-Line LaTeX Snippet */}
                    {inverseResult.snippet && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowSnippet((s) => !s)}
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

                    {/* Single Autofocused Textarea (Cmd/Ctrl+Enter -> Send to @Agent!) */}
                    <textarea
                      ref={textareaRef}
                      rows={2}
                      value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          (e.metaKey || e.ctrlKey) &&
                          e.key === 'Enter' &&
                          noteBody.trim() &&
                          creatingAction === null
                        ) {
                          e.preventDefault()
                          void handleSubmitAnnotation('agent')
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          closePopover()
                        }
                      }}
                      placeholder={t('pdf.boxPlaceholder')}
                      className="w-full resize-none rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3] placeholder-[#6e7681] focus:border-sky-500 focus:outline-none"
                    />

                    {/* 3 Crisp Compact Action Buttons */}
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={!noteBody.trim() || creatingAction !== null}
                        onClick={() => void handleSubmitAnnotation('issue')}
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
                        onClick={() => void handleSubmitAnnotation('pr')}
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
                        onClick={() => void handleSubmitAnnotation('agent')}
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
            )}
            {/* Drag shield overlay in PDF.js mode too so resize drags stay 60fps */}
            {isDragging && <div className="absolute inset-0 z-40 cursor-col-resize bg-transparent" />}
          </>
        )}
      </div>
    </div>
  )
}
