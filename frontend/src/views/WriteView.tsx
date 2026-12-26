import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  StreamLanguage,
} from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { oneDark } from '@codemirror/theme-one-dark'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import {
  AlertTriangle,
  ArrowLeft,
  Bold,
  BookMarked,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Copy,
  ExternalLink,
  FileCode2,
  FileImage,
  FilePlus,
  FileSearch,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Hammer,
  Image as ImageIcon,
  Italic,
  ListTree,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Sigma,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  WrapText,
  X,
  XCircle,
} from 'lucide-react'
import { api, ApiError } from '../api/client'
import { LiveMathBar } from '../components/LiveMathBar'
import { MathSymbolPopover } from '../components/MathSymbolPopover'
import { TableBuilderModal } from '../components/TableBuilderModal'
import type { ToastAction } from '../components/Toast'
import { useI18n } from '../i18n'
import type {
  CompileDiagnostic,
  CompileReport,
  CreateIssuePayload,
  HighlightBox,
  OutlineItem,
  RepoFilesResponse,
  RepoOutlineResponse,
  RepoSearchResponse,
  RepoSymbolsResponse,
  WriteJumpTarget,
} from '../types'
import { copyToClipboard } from '../utils/clipboard'
import {
  buildFileTree,
  collectAllDirPaths,
  computeDefaultExpandedDirs,
  filterFileTree,
  getAncestorDirs,
  type FileTreeNode,
} from '../utils/fileTree'
import {
  createLatexEditingExtensions,
  insertLatexEnvironment,
  toggleLatexComment,
  wrapSelection,
  type LatexTemplateEnv,
} from '../utils/latexCmExtensions'
import {
  countLatexWords,
  extractMathAtCursor,
  extractZeroArgMacrosFromText,
  type ExtractedMath,
} from '../utils/latexEditorUtils'
import type { LatexSymbolItem } from '../utils/latexSymbols'

const STORAGE_TREE_W_KEY = 'paperops_write_tree_w'
const STORAGE_TREE_COLLAPSED_KEY = 'paperops_write_tree_collapsed'
const STORAGE_MATH_PREVIEW_KEY = 'paperops.live_math_preview'
const DEFAULT_TREE_W = 248

function readNum(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const val = parseFloat(raw)
    if (Number.isFinite(val)) return Math.min(max, Math.max(min, val))
  } catch {
    // ignore
  }
  return fallback
}

function readBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  } catch {
    // ignore
  }
  return fallback
}

function pickInitialFile(files: RepoFilesResponse, mainTex?: string): string | null {
  const tex = files.tex_files ?? []
  if (tex.length === 0) return files.bib_files?.[0] ?? files.other_files?.[0] ?? null
  const introMatch = tex.find((f) => /intro/i.test(f))
  if (introMatch) return introMatch
  if (mainTex && tex.includes(mainTex)) return mainTex
  return tex[0]
}

const flashLineEffect = StateEffect.define<number | null>()

const flashLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none
  },
  update(decos, tr) {
    for (const effect of tr.effects) {
      if (effect.is(flashLineEffect)) {
        const lineNo = effect.value
        if (lineNo == null || lineNo < 1 || lineNo > tr.state.doc.lines) {
          return Decoration.none
        }
        const info = tr.state.doc.line(lineNo)
        return Decoration.set([
          Decoration.line({ class: 'cm-paperops-flash' }).range(info.from),
        ])
      }
    }
    return decos.map(tr.changes)
  },
  provide: (field) => EditorView.decorations.from(field),
})

const EMPTY_SYMBOLS: RepoSymbolsResponse = {
  citations: [],
  labels: [],
  figures: [],
  macros: [],
}

function buildSearchHighlightParts(
  text: string,
  column: number,
  length: number,
  query: string,
  caseSensitive: boolean,
  isRegex: boolean,
): { before: string; match: string; after: string } | null {
  if (!text || length <= 0) return null
  // Support both 1-based and 0-based column indexing cleanly
  let start = Math.max(0, column - 1)
  if (!isRegex && query) {
    const q = caseSensitive ? query : query.toLowerCase()
    const sub1 = text.slice(start, start + length)
    const sub0 = text.slice(Math.max(0, column), Math.max(0, column) + length)
    const cmp1 = caseSensitive ? sub1 : sub1.toLowerCase()
    const cmp0 = caseSensitive ? sub0 : sub0.toLowerCase()
    if (cmp1 !== q && cmp0 === q) {
      start = Math.max(0, column)
    }
  } else if (column === 0) {
    start = 0
  }
  if (start >= text.length) return null
  const end = Math.min(text.length, start + length)
  const ctxBefore = 12
  const sliceStart = Math.max(0, start - ctxBefore)
  const prefix = sliceStart > 0 ? '…' : ''
  return {
    before: prefix + text.slice(sliceStart, start),
    match: text.slice(start, end),
    after: text.slice(end, Math.min(text.length, end + 60)),
  }
}

const GITHUB_DARK_CM_THEME = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: '#0d1117',
    color: '#e6edf3',
    fontSize: '13px',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily:
      'ui-monospace, SFMono-Regular, SF Mono, Menlo, Monaco, Consolas, Liberation Mono, monospace',
    lineHeight: '1.6',
  },
  '.cm-content': {
    padding: '12px 0',
  },
  '.cm-gutters': {
    backgroundColor: '#0b0f15',
    borderRight: '1px solid #21262d',
    color: '#6e7681',
    userSelect: 'none',
  },
  '.cm-activeLineGutter': {
    backgroundColor: '#161b22',
    color: '#e6edf3',
  },
  '.cm-activeLine': {
    backgroundColor: 'rgba(56, 189, 248, 0.07)',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'rgba(56, 189, 248, 0.24) !important',
  },
  '.cm-panels': {
    backgroundColor: '#161b22',
    color: '#e6edf3',
    borderBottom: '1px solid #262c36',
  },
  '.cm-search input, .cm-search button': {
    borderRadius: '4px',
  },
})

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

interface WriteViewProps {
  repoId: string
  mainTex?: string
  compile?: CompileReport | null
  pdfPaneOpen?: boolean
  jumpTarget?: WriteJumpTarget | null
  externalReloadSignal?: { file: string; nonce: number } | null
  onClearJumpTarget?: () => void
  onCompiled: (report: CompileReport | null) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
  onCreateIssueFromError?: (payload: CreateIssuePayload) => Promise<void>
  onToast: (
    type: 'success' | 'error' | 'info',
    title: string,
    detail?: string,
    action?: ToastAction,
  ) => void
}

export function WriteView({
  repoId,
  mainTex,
  compile,
  pdfPaneOpen = false,
  jumpTarget,
  externalReloadSignal,
  onClearJumpTarget,
  onCompiled,
  onJumpToPdf,
  onCreateIssueFromError,
  onToast,
}: WriteViewProps) {
  const { lang, t } = useI18n()

  const [files, setFiles] = useState<RepoFilesResponse>({
    tex_files: [],
    bib_files: [],
    other_files: [],
    figure_files: [],
    dirs: [],
  })
  const [fileFilter, setFileFilter] = useState('')
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set())
  const [loadingTree, setLoadingTree] = useState(false)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [loadingFile, setLoadingFile] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [cursorLine, setCursorLine] = useState(1)
  const [saving, setSaving] = useState<'save' | 'compile' | null>(null)
  const [locatingPdf, setLocatingPdf] = useState(false)
  const [softWrap, setSoftWrap] = useState(true)

  // Left pane tabs: Files | Outline | Search (Cmd+Shift+F)
  const [leftTab, setLeftTab] = useState<'files' | 'outline' | 'search'>('files')
  const [outlineData, setOutlineData] = useState<RepoOutlineResponse | null>(null)
  const [loadingOutline, setLoadingOutline] = useState(false)
  const [outlineFilter, setOutlineFilter] = useState('')
  const [outlineIncludeFloats, setOutlineIncludeFloats] = useState(false)

  const [searchQuery, setSearchQuery] = useState('')
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false)
  const [searchRegex, setSearchRegex] = useState(false)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchResult, setSearchResult] = useState<RepoSearchResponse | null>(null)
  const [collapsedSearchFiles, setCollapsedSearchFiles] = useState<Record<string, boolean>>({})

  // Compile Diagnostics Drawer
  const [diagExpanded, setDiagExpanded] = useState(false)
  const [sendingDiagKey, setSendingDiagKey] = useState<string | null>(null)
  const [sentDiagKeys, setSentDiagKeys] = useState<Record<string, boolean>>({})

  // File tree resize/collapse (140px - 380px)
  const [treeWidth, setTreeWidth] = useState<number>(() =>
    readNum(STORAGE_TREE_W_KEY, DEFAULT_TREE_W, 140, 380),
  )
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() =>
    readBool(STORAGE_TREE_COLLAPSED_KEY, false),
  )
  const [draggingTree, setDraggingTree] = useState(false)

  // Inline create file / folder + upload + rename / delete modals
  const [creatingFile, setCreatingFile] = useState(false)
  const [newFilePath, setNewFilePath] = useState('')
  const [submittingCreate, setSubmittingCreate] = useState(false)

  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderPath, setNewFolderPath] = useState('')
  const [submittingFolder, setSubmittingFolder] = useState(false)

  const [uploading, setUploading] = useState(false)
  const [isDragOverTree, setIsDragOverTree] = useState(false)
  const [dropTargetDir, setDropTargetDir] = useState('')
  const [uploadConflict, setUploadConflict] = useState<{
    files: File[]
    directory: string
    detail: string
  } | null>(null)

  const [renameTarget, setRenameTarget] = useState<string | null>(null)
  const [renameNewPath, setRenameNewPath] = useState('')
  const [renameUpdateRefs, setRenameUpdateRefs] = useState(true)
  const [submittingRename, setSubmittingRename] = useState(false)

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [submittingDelete, setSubmittingDelete] = useState(false)

  // Overleaf-grade Math Symbols, Live KaTeX Preview, Templates & Table Builder
  const [symbolPopoverOpen, setSymbolPopoverOpen] = useState(false)
  const [envMenuOpen, setEnvMenuOpen] = useState(false)
  const [envMenuCoords, setEnvMenuCoords] = useState<{ top: number; left: number }>({
    top: 120,
    left: 300,
  })
  const [tableModalOpen, setTableModalOpen] = useState(false)
  const [mathPreviewEnabled, setMathPreviewEnabled] = useState<boolean>(() =>
    readBool(STORAGE_MATH_PREVIEW_KEY, true),
  )
  const [activeMath, setActiveMath] = useState<ExtractedMath | null>(null)
  const [wordCounts, setWordCounts] = useState<{ total: number; selected: number }>({
    total: 0,
    selected: 0,
  })
  const [repoMacros, setRepoMacros] = useState<Record<string, string>>({})
  const [activeDocMacros, setActiveDocMacros] = useState<Record<string, string>>({})

  // Read-only figure preview
  const [previewFigure, setPreviewFigure] = useState<string | null>(null)
  const [copiedFigure, setCopiedFigure] = useState<string | null>(null)

  // Layout & CodeMirror refs
  const writeContainerRef = useRef<HTMLDivElement | null>(null)
  const editorHostRef = useRef<HTMLDivElement | null>(null)
  const editorViewRef = useRef<EditorView | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const uploadTargetDirRef = useRef<string | null>(null)
  const treeInitializedForRepoRef = useRef<string | null>(null)
  const symbolsBtnRef = useRef<HTMLButtonElement | null>(null)
  const envBtnRef = useRef<HTMLButtonElement | null>(null)
  const envMenuRef = useRef<HTMLDivElement | null>(null)
  const wordCountTimerRef = useRef<number | null>(null)
  const dragDepthRef = useRef<number>(0)
  const wrapCompartmentRef = useRef<Compartment>(new Compartment())
  const savedContentRef = useRef<string>('')
  const pendingJumpLineRef = useRef<{ line: number; flash: boolean } | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const symbolsRef = useRef<RepoSymbolsResponse>(EMPTY_SYMBOLS)
  const figureFilesRef = useRef<string[]>([])
  const activeFileRef = useRef<string | null>(null)
  activeFileRef.current = activeFile
  figureFilesRef.current = files.figure_files ?? []

  const saveHandlerRef = useRef<(compileAfter: boolean) => Promise<void>>(async () => {})

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_TREE_W_KEY, String(Math.round(treeWidth)))
    } catch {
      // ignore
    }
  }, [treeWidth])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_TREE_COLLAPSED_KEY, treeCollapsed ? '1' : '0')
    } catch {
      // ignore
    }
  }, [treeCollapsed])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_MATH_PREVIEW_KEY, mathPreviewEnabled ? '1' : '0')
    } catch {
      // ignore
    }
  }, [mathPreviewEnabled])

  // Close environment templates dropdown on outside click or Escape & clamp fixed position
  useEffect(() => {
    if (!envMenuOpen) return
    const updatePos = () => {
      const btn = envBtnRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      const menuW = 180
      const left = Math.max(12, Math.min(window.innerWidth - menuW - 12, rect.left))
      setEnvMenuCoords({ top: rect.bottom + 4, left })
    }
    updatePos()
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (envBtnRef.current && target && envBtnRef.current.contains(target)) return
      if (envMenuRef.current && target && !envMenuRef.current.contains(target)) {
        setEnvMenuOpen(false)
      }
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEnvMenuOpen(false)
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('mousedown', handleClick)
    window.addEventListener('keydown', handleKey)
    return () => {
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('mousedown', handleClick)
      window.removeEventListener('keydown', handleKey)
    }
  }, [envMenuOpen])

  // Guard browser refresh / tab close when there are unsaved LaTeX edits
  useEffect(() => {
    if (!dirty) return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [dirty])

  useEffect(() => {
    if (!draggingTree) return
    const prevCursor = document.body.style.cursor
    document.body.style.cursor = 'col-resize'
    document.body.classList.add('select-none')
    const handleMove = (e: MouseEvent) => {
      const host = writeContainerRef.current
      if (!host) return
      const rect = host.getBoundingClientRect()
      const next = Math.min(380, Math.max(140, e.clientX - rect.left))
      setTreeWidth(next)
    }
    const handleUp = () => setDraggingTree(false)
    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
    return () => {
      document.body.style.cursor = prevCursor
      document.body.classList.remove('select-none')
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
  }, [draggingTree])

  const scrollEditorToLine = useCallback((lineNumber: number, flash = false) => {
    const view = editorViewRef.current
    if (!view) return
    const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines)
    const lineInfo = view.state.doc.line(clamped)
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current)
      flashTimerRef.current = null
    }
    if (flash) {
      // Clear any previous flash before re-applying so repeated jumps to the same line re-animate
      view.dispatch({ effects: flashLineEffect.of(null) })
    }
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: [
        EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
        ...(flash ? [flashLineEffect.of(clamped)] : []),
      ],
    })
    view.focus()
    setCursorLine(clamped)
    if (flash) {
      flashTimerRef.current = window.setTimeout(() => {
        editorViewRef.current?.dispatch({ effects: flashLineEffect.of(null) })
        flashTimerRef.current = null
      }, 1250)
    }
  }, [])

  // Fetch LaTeX semantic symbols for CodeMirror autocomplete (\cite, \ref, \includegraphics, \macros)
  const loadSymbols = useCallback(async () => {
    try {
      const res = await api.getRepoSymbols(repoId)
      const macrosList = res.macros ?? []
      symbolsRef.current = {
        citations: res.citations ?? [],
        labels: res.labels ?? [],
        figures: res.figures ?? [],
        macros: macrosList,
      }
      // Build KaTeX macro map from repo's custom 0-arg macros (read-only lookup of up to 3 macro definition files)
      const merged: Record<string, string> = {}
      const macroFiles = Array.from(new Set(macrosList.map((m) => m.file).filter(Boolean))).slice(
        0,
        3,
      )
      await Promise.all(
        macroFiles.map(async (mf) => {
          try {
            const fileRes = await api.getRepoFile(repoId, mf)
            Object.assign(merged, extractZeroArgMacrosFromText(fileRes.content))
          } catch {
            // ignore unreadable macro file
          }
        }),
      )
      // Fallback placeholder for any 0-arg macro whose definition used \def or couldn't be parsed
      for (const m of macrosList) {
        const key = m.name.startsWith('\\') ? m.name : `\\${m.name}`
        if (!merged[key]) {
          merged[key] = `\\text{${key.slice(1)}}`
        }
      }
      setRepoMacros(merged)
    } catch {
      // keep existing symbol index silently if backend endpoint is unavailable
    }
  }, [repoId])

  const katexMacros = useMemo(
    () => ({ ...repoMacros, ...activeDocMacros }),
    [repoMacros, activeDocMacros],
  )

  useEffect(() => {
    symbolsRef.current = EMPTY_SYMBOLS
    void loadSymbols()
  }, [loadSymbols])

  // Fetch Document Outline (GET /api/repos/{id}/outline)
  const loadOutline = useCallback(async () => {
    setLoadingOutline(true)
    try {
      const res = await api.getRepoOutline(repoId)
      setOutlineData(res)
    } catch {
      // keep existing outline silently if unavailable
    } finally {
      setLoadingOutline(false)
    }
  }, [repoId])

  useEffect(() => {
    setOutlineData(null)
    setOutlineFilter('')
    void loadOutline()
  }, [loadOutline])

  // Escape key closes Rename / Delete / Upload-Conflict dialogs cleanly
  useEffect(() => {
    if (!renameTarget && !deleteTarget && !uploadConflict) return
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRenameTarget(null)
        setDeleteTarget(null)
        setUploadConflict(null)
      }
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [renameTarget, deleteTarget, uploadConflict])

  // Global Cmd+Shift+F / Ctrl+Shift+F shortcut -> Cross-File Global Search
  useEffect(() => {
    const handleGlobalSearchShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setTreeCollapsed(false)
        setLeftTab('search')
        window.setTimeout(() => {
          searchInputRef.current?.focus()
          searchInputRef.current?.select()
        }, 20)
      }
    }
    window.addEventListener('keydown', handleGlobalSearchShortcut)
    return () => window.removeEventListener('keydown', handleGlobalSearchShortcut)
  }, [])

  // Debounced cross-file search against GET /api/repos/{id}/search
  useEffect(() => {
    const q = searchQuery.trim()
    if (!q) {
      setSearchResult(null)
      setSearchError(null)
      setSearchLoading(false)
      return
    }
    let cancelled = false
    setSearchLoading(true)
    setSearchError(null)
    const timer = window.setTimeout(() => {
      void api
        .searchRepo(repoId, q, {
          caseSensitive: searchCaseSensitive,
          regex: searchRegex,
          limit: 200,
        })
        .then((res) => {
          if (!cancelled) {
            setSearchResult(res)
            setSearchError(null)
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setSearchResult(null)
            setSearchError(err instanceof Error ? err.message : 'Search failed')
          }
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false)
        })
    }, 200)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [repoId, searchQuery, searchCaseSensitive, searchRegex])

  // Mount / destroy CodeMirror 6 instance once
  useEffect(() => {
    const host = editorHostRef.current
    if (!host) return

    const latexCompletionSource = (ctx: CompletionContext): CompletionResult | null => {
      const line = ctx.state.doc.lineAt(ctx.pos)
      const before = line.text.slice(0, ctx.pos - line.from)
      const syms = symbolsRef.current

      // 1. \cite{...}, \citep{...}, \citet[p. 4]{key1, key2...}
      const citeMatch = before.match(
        /\\(?:[a-zA-Z]*cite[a-zA-Z*]*)\s*(?:\[[^\]]*\]\s*)*\{([^}]*)$/,
      )
      if (citeMatch) {
        const inside = citeMatch[1]
        const lastComma = inside.lastIndexOf(',')
        const rawPart = lastComma >= 0 ? inside.slice(lastComma + 1) : inside
        const trimmedPart = rawPart.trimStart()
        const from = ctx.pos - trimmedPart.length
        const options: Completion[] = syms.citations.map((c) => {
          const meta = [c.year, c.title].filter(Boolean).join(' · ')
          return {
            label: c.key,
            detail: meta || c.author || undefined,
            info: c.author
              ? `${c.author}${c.year ? ` (${c.year})` : ''}${c.title ? ` — ${c.title}` : ''}`
              : c.title || undefined,
            type: 'constant',
          }
        })
        if (options.length === 0) return null
        return { from, options, validFor: /^[^,}\s]*$/ }
      }

      // 2. \ref{...}, \eqref{...}, \cref{...}, \Cref{...}, \autoref{...}, \pageref{...}
      const refMatch = before.match(/\\(?:eq|c|C|auto|page|v|name)?ref\*?\s*\{([^}]*)$/)
      if (refMatch) {
        const inside = refMatch[1]
        const lastComma = inside.lastIndexOf(',')
        const rawPart = lastComma >= 0 ? inside.slice(lastComma + 1) : inside
        const trimmedPart = rawPart.trimStart()
        const from = ctx.pos - trimmedPart.length
        const options: Completion[] = syms.labels.map((l) => ({
          label: l.key,
          detail: [l.kind, `${l.file}:${l.line}`].filter(Boolean).join(' · '),
          info: l.context || undefined,
          type: 'variable',
        }))
        if (options.length === 0) return null
        return { from, options, validFor: /^[^,}\s]*$/ }
      }

      // 3. \includegraphics[...]{...}
      const figMatch = before.match(/\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]*)$/)
      if (figMatch) {
        const inside = figMatch[1]
        const from = ctx.pos - inside.length
        const figList = syms.figures.length > 0 ? syms.figures : figureFilesRef.current
        const options: Completion[] = figList.map((f) => ({
          label: f,
          type: 'text',
        }))
        if (options.length === 0) return null
        return { from, options, validFor: /^[^}]*$/ }
      }

      // 4. Custom \macro commands defined in repo
      const macroMatch = before.match(/(\\[a-zA-Z@]*)$/)
      if (macroMatch && (ctx.explicit || macroMatch[1].length >= 2)) {
        const from = ctx.pos - macroMatch[1].length
        const options: Completion[] = syms.macros.map((m) => ({
          label: m.name.startsWith('\\') ? m.name : `\\${m.name}`,
          detail: `${m.file}:${m.line}`,
          type: 'keyword',
        }))
        if (options.length === 0) return null
        return { from, options, validFor: /^\\[a-zA-Z@]*$/ }
      }

      return null
    }

    const state = EditorState.create({
      doc: '',
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        autocompletion({
          override: [latexCompletionSource],
          activateOnTyping: true,
          maxRenderedOptions: 40,
        }),
        flashLineField,
        StreamLanguage.define(stex),
        oneDark,
        GITHUB_DARK_CM_THEME,
        wrapCompartmentRef.current.of(EditorView.lineWrapping),
        ...createLatexEditingExtensions(),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              void saveHandlerRef.current(true)
              return true
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          const docStr = update.state.doc.toString()
          if (update.docChanged) {
            setDirty(docStr !== savedContentRef.current)
            if (wordCountTimerRef.current !== null) {
              window.clearTimeout(wordCountTimerRef.current)
            }
            wordCountTimerRef.current = window.setTimeout(() => {
              const total = countLatexWords(docStr)
              setWordCounts((prev) => (prev.total === total ? prev : { ...prev, total }))
              if (docStr.includes('newcommand')) {
                setActiveDocMacros(extractZeroArgMacrosFromText(docStr))
              }
              wordCountTimerRef.current = null
            }, 180)
          }
          if (update.selectionSet || update.docChanged) {
            const sel = update.state.selection.main
            const ln = update.state.doc.lineAt(sel.head).number
            setCursorLine(ln)
            setActiveMath(extractMathAtCursor(docStr, sel.head))
            if (sel.from !== sel.to) {
              const selCount = countLatexWords(update.state.sliceDoc(sel.from, sel.to))
              setWordCounts((prev) =>
                prev.selected === selCount ? prev : { ...prev, selected: selCount },
              )
            } else {
              setWordCounts((prev) => (prev.selected === 0 ? prev : { ...prev, selected: 0 }))
            }
          }
        }),
      ],
    })

    const view = new EditorView({
      state,
      parent: host,
    })
    editorViewRef.current = view

    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
        flashTimerRef.current = null
      }
      if (wordCountTimerRef.current !== null) {
        window.clearTimeout(wordCountTimerRef.current)
        wordCountTimerRef.current = null
      }
      view.destroy()
      editorViewRef.current = null
    }
  }, [])

  // Dynamic soft-wrap toggle
  useEffect(() => {
    const view = editorViewRef.current
    if (!view) return
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(
        softWrap ? EditorView.lineWrapping : [],
      ),
    })
  }, [softWrap])

  // Load file content into CodeMirror
  const loadFile = useCallback(
    async (path: string, targetLine?: number | null, flash = false) => {
      setLoadingFile(true)
      setFileError(null)
      setActiveFile(path)
      setPreviewFigure(null)
      try {
        const res = await api.getRepoFile(repoId, path)
        savedContentRef.current = res.content
        setDirty(false)
        setWordCounts({ total: countLatexWords(res.content), selected: 0 })
        setActiveDocMacros(extractZeroArgMacrosFromText(res.content))
        setActiveMath(null)
        const view = editorViewRef.current
        if (view) {
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: res.content },
            selection: { anchor: 0 },
          })
          const pending = pendingJumpLineRef.current
          pendingJumpLineRef.current = null
          const lineToGo = targetLine ?? pending?.line ?? null
          const shouldFlash = flash || (pending?.flash ?? false)
          if (lineToGo && lineToGo > 0) {
            scrollEditorToLine(lineToGo, shouldFlash)
          } else {
            setCursorLine(1)
          }
        }
      } catch (err) {
        setFileError(err instanceof Error ? err.message : 'Failed to load file')
      } finally {
        setLoadingFile(false)
      }
    },
    [repoId, scrollEditorToLine],
  )

  const refreshFileTree = useCallback(
    async (selectInitial = false) => {
      setLoadingTree(true)
      try {
        const res = await api.listRepoFiles(repoId)
        const nextFiles: RepoFilesResponse = {
          tex_files: res.tex_files ?? [],
          bib_files: res.bib_files ?? [],
          other_files: res.other_files ?? [],
          figure_files: res.figure_files ?? [],
          dirs: res.dirs ?? [],
        }
        setFiles(nextFiles)
        if (treeInitializedForRepoRef.current !== repoId) {
          treeInitializedForRepoRef.current = repoId
          const built = buildFileTree(nextFiles)
          setExpandedDirs(computeDefaultExpandedDirs(built))
        }
        if (selectInitial) {
          const initial = jumpTarget?.file ?? pickInitialFile(res, mainTex)
          if (initial) {
            await loadFile(initial, jumpTarget?.line ?? null, Boolean(jumpTarget))
            if (jumpTarget) onClearJumpTarget?.()
          }
        }
      } catch (err) {
        onToast(
          'error',
          lang === 'en' ? 'Failed to list files' : '读取仓库文件列表失败',
          err instanceof Error ? err.message : undefined,
        )
      } finally {
        setLoadingTree(false)
      }
    },
    [jumpTarget, lang, loadFile, mainTex, onClearJumpTarget, onToast, repoId],
  )

  // Reload tree & reset search on repo change
  useEffect(() => {
    treeInitializedForRepoRef.current = null
    setActiveFile(null)
    setDirty(false)
    setFileError(null)
    setPreviewFigure(null)
    setFileFilter('')
    setExpandedDirs(new Set())
    setSearchQuery('')
    setSearchResult(null)
    setSearchError(null)
    setSentDiagKeys({})
    savedContentRef.current = ''
    if (editorViewRef.current) {
      editorViewRef.current.dispatch({
        changes: { from: 0, to: editorViewRef.current.state.doc.length, insert: '' },
      })
    }
    void refreshFileTree(!jumpTarget)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId])

  // Handle external PDF -> Editor jump target (always flashes target line 1.2s)
  useEffect(() => {
    if (!jumpTarget) return
    if (jumpTarget.file === activeFileRef.current && editorViewRef.current && !loadingFile) {
      setPreviewFigure(null)
      scrollEditorToLine(jumpTarget.line, true)
      onClearJumpTarget?.()
      return
    }
    pendingJumpLineRef.current = { line: jumpTarget.line, flash: true }
    void loadFile(jumpTarget.file, jumpTarget.line, true).then(() => {
      onClearJumpTarget?.()
    })
  }, [jumpTarget, loadFile, loadingFile, onClearJumpTarget, scrollEditorToLine])

  const jumpToFileAndLine = useCallback(
    (file: string, line: number) => {
      setPreviewFigure(null)
      if (file === activeFileRef.current && editorViewRef.current && !loadingFile) {
        scrollEditorToLine(line, true)
        return
      }
      if (dirty && !window.confirm(t('write.discardConfirm'))) return
      pendingJumpLineRef.current = { line, flash: true }
      void loadFile(file, line, true)
    },
    [dirty, loadFile, loadingFile, scrollEditorToLine, t],
  )

  const handleSelectFile = (path: string) => {
    if (path === activeFile) {
      setPreviewFigure(null)
      return
    }
    if (dirty && !window.confirm(t('write.discardConfirm'))) return
    void loadFile(path, null)
  }

  // Reload active file when restored externally (e.g. from HistoryModal)
  useEffect(() => {
    if (!externalReloadSignal) return
    void refreshFileTree(false)
    void loadSymbols()
    void loadOutline()
    if (externalReloadSignal.file === activeFileRef.current) {
      void loadFile(externalReloadSignal.file, cursorLine, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalReloadSignal?.nonce])

  const insertTextAtCursor = useCallback((snippet: string) => {
    const view = editorViewRef.current
    if (!view) return
    setPreviewFigure(null)
    const { from, to } = view.state.selection.main
    view.dispatch({
      changes: { from, to, insert: snippet },
      selection: { anchor: from + snippet.length },
      effects: EditorView.scrollIntoView(from + snippet.length, { y: 'center' }),
    })
    view.focus()
  }, [])

  const handleInsertMathSymbol = useCallback(
    (sym: LatexSymbolItem) => {
      const view = editorViewRef.current
      if (!view) return
      if (sym.wrap) {
        wrapSelection(view, sym.wrap[0], sym.wrap[1])
      } else {
        insertTextAtCursor(sym.cmd)
      }
    },
    [insertTextAtCursor],
  )

  const handleInsertEnvTemplate = useCallback((env: LatexTemplateEnv) => {
    const view = editorViewRef.current
    if (!view) return
    setEnvMenuOpen(false)
    insertLatexEnvironment(view, env)
  }, [])

  const handleSave = useCallback(
    async (compileAfter: boolean) => {
      const file = activeFileRef.current
      const view = editorViewRef.current
      if (!file || !view) return
      const content = view.state.doc.toString()
      setSaving(compileAfter ? 'compile' : 'save')
      try {
        const res = await api.saveRepoFile(repoId, file, content, compileAfter)
        savedContentRef.current = content
        setDirty(false)
        void loadSymbols()
        if (/\.tex$/i.test(file)) {
          void loadOutline()
        }
        if (compileAfter) {
          onCompiled(res.compile_report ?? null)
          if (res.compile_report) {
            onToast(
              res.compile_report.ok ? 'success' : 'error',
              res.compile_report.ok
                ? lang === 'en'
                  ? `Saved ${file} & compiled PDF`
                  : `已保存 ${file} 并更新 PDF`
                : lang === 'en'
                  ? `Saved ${file} (compile reported errors)`
                  : `已保存 ${file}（编译检测到错误）`,
              `${res.compile_report.pages != null ? `${res.compile_report.pages}p` : '?p'} · ${res.compile_report.overfull_count} ovf`,
            )
          } else {
            onToast(
              'success',
              lang === 'en' ? `Saved ${file}` : `已保存 ${file}`,
            )
          }
        } else {
          onToast(
            'success',
            lang === 'en' ? `Saved ${file}` : `已保存 ${file}`,
            `${res.line_count} lines`,
          )
        }
      } catch (err) {
        onToast(
          'error',
          lang === 'en' ? 'Save failed' : '保存文件失败',
          err instanceof Error ? err.message : undefined,
        )
      } finally {
        setSaving(null)
      }
    },
    [lang, loadOutline, loadSymbols, onCompiled, onToast, repoId],
  )

  saveHandlerRef.current = handleSave

  const handleLocateCursorInPdf = async () => {
    if (!activeFile) return
    setLocatingPdf(true)
    try {
      const ctx = await api.getFileContext(repoId, activeFile, cursorLine, cursorLine, 4)
      const boxes = ctx.highlight_boxes ?? []
      onJumpToPdf(boxes[0]?.page ?? ctx.estimated_page ?? null, {
        openPane: true,
        label: `${activeFile}:${cursorLine}`,
        highlightBoxes: boxes,
      })
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Could not locate line in PDF' : '无法通过 SyncTeX 定位该行',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setLocatingPdf(false)
    }
  }

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault()
    const path = newFilePath.trim()
    if (!path || submittingCreate) return
    setSubmittingCreate(true)
    try {
      await api.createRepoFile(repoId, path, '')
      setNewFilePath('')
      setCreatingFile(false)
      await refreshFileTree(false)
      await loadFile(path, 1)
      onToast(
        'success',
        lang === 'en' ? `Created ${path}` : `已新建文件 ${path}`,
      )
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Failed to create file' : '新建文件失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSubmittingCreate(false)
    }
  }

  const handleCopyIncludeGraphics = async (figPath: string) => {
    const snippet = `\\includegraphics[width=\\linewidth]{${figPath}}`
    await copyToClipboard(snippet)
    setCopiedFigure(figPath)
    onToast('success', t('write.copiedInclude'), snippet)
    setTimeout(() => setCopiedFigure((cur) => (cur === figPath ? null : cur)), 1800)
  }

  const handleInsertIncludeGraphics = (figPath: string) => {
    const snippet = `\\includegraphics[width=\\linewidth]{${figPath}}`
    insertTextAtCursor(snippet)
    onToast(
      'success',
      lang === 'en' ? 'Inserted \\includegraphics at cursor' : '已插入 \\includegraphics 到光标处',
      figPath,
    )
  }

  // Primary figures folder heuristic (e.g. "figures" or "figs" if repo already uses one)
  const preferredFiguresDir = useMemo(() => {
    const first = files.figure_files?.[0]
    if (first && first.includes('/')) {
      return first.split('/')[0]
    }
    return 'figures'
  }, [files.figure_files])

  // Build hierarchical collapsible file tree + filtered view
  const fullFileTree = useMemo(() => buildFileTree(files), [files])
  const allDirPaths = useMemo(() => collectAllDirPaths(fullFileTree), [fullFileTree])
  const { nodes: visibleFileTree, expandedDirs: filterExpandedDirs } = useMemo(
    () => filterFileTree(fullFileTree, fileFilter),
    [fullFileTree, fileFilter],
  )
  const allDirsExpanded =
    allDirPaths.length > 0 && allDirPaths.every((p) => expandedDirs.has(p))

  // Auto-expand ancestor folders whenever activeFile or previewFigure opens inside a subfolder
  useEffect(() => {
    const targetPath = previewFigure || activeFile
    if (!targetPath) return
    const ancestors = getAncestorDirs(targetPath)
    if (ancestors.length === 0) return
    setExpandedDirs((prev) => {
      if (ancestors.every((d) => prev.has(d))) return prev
      const next = new Set(prev)
      for (const d of ancestors) next.add(d)
      return next
    })
  }, [activeFile, previewFigure])

  const toggleDirExpanded = useCallback((dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }, [])

  const handleToggleAllDirs = useCallback(() => {
    if (allDirsExpanded) {
      setExpandedDirs(new Set())
    } else {
      setExpandedDirs(new Set(allDirPaths))
    }
  }, [allDirPaths, allDirsExpanded])

  const triggerUploadInto = useCallback((dir: string | null) => {
    uploadTargetDirRef.current = dir
    fileInputRef.current?.click()
  }, [])

  const openNewFileInDir = useCallback((dir: string) => {
    setCreatingFolder(false)
    setCreatingFile(true)
    setNewFilePath(dir ? `${dir}/` : '')
    if (dir) {
      setExpandedDirs((prev) => {
        const next = new Set(prev)
        for (const a of getAncestorDirs(`${dir}/x`)) next.add(a)
        return next
      })
    }
  }, [])

  const openNewSubfolderInDir = useCallback((dir: string) => {
    setCreatingFile(false)
    setCreatingFolder(true)
    setNewFolderPath(dir ? `${dir}/` : '')
    if (dir) {
      setExpandedDirs((prev) => {
        const next = new Set(prev)
        for (const a of getAncestorDirs(`${dir}/x`)) next.add(a)
        return next
      })
    }
  }, [])

  const performUpload = useCallback(
    async (fileList: File[], directory: string, overwrite = false) => {
      if (fileList.length === 0) return
      setUploading(true)
      try {
        const res = await api.uploadRepoFiles(repoId, fileList, directory, overwrite)
        setUploadConflict(null)
        await refreshFileTree(false)
        void loadSymbols()
        void loadOutline()

        const uploaded = res.uploaded ?? []
        const firstVisual = uploaded.find(
          (u) => u.is_image || /\.(pdf|eps|svg|png|jpe?g|webp|gif)$/i.test(u.path),
        )
        const names = uploaded.map((u) => u.path).join(', ')
        onToast(
          'success',
          lang === 'en'
            ? `Uploaded ${uploaded.length} file(s)`
            : `已上传 ${uploaded.length} 个文件`,
          names,
          firstVisual
            ? {
                label: t('write.insertInclude'),
                onClick: () =>
                  insertTextAtCursor(
                    firstVisual.snippet ||
                      `\\includegraphics[width=\\linewidth]{${firstVisual.path}}`,
                  ),
              }
            : undefined,
        )
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && !overwrite) {
          setUploadConflict({
            files: fileList,
            directory,
            detail: err.detail,
          })
        } else {
          onToast(
            'error',
            lang === 'en' ? 'Upload failed' : '上传文件失败',
            err instanceof Error ? err.message : undefined,
          )
        }
      } finally {
        setUploading(false)
      }
    },
    [insertTextAtCursor, lang, loadOutline, loadSymbols, onToast, refreshFileTree, repoId, t],
  )

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault()
    const dir = newFolderPath.trim()
    if (!dir || submittingFolder) return
    setSubmittingFolder(true)
    try {
      await api.mkdirRepo(repoId, dir)
      setNewFolderPath('')
      setCreatingFolder(false)
      setExpandedDirs((prev) => {
        const next = new Set(prev)
        const parts = dir.replace(/^\/+|\/+$/g, '').split('/')
        let acc = ''
        for (const p of parts) {
          if (!p) continue
          acc = acc ? `${acc}/${p}` : p
          next.add(acc)
        }
        return next
      })
      await refreshFileTree(false)
      onToast(
        'success',
        lang === 'en' ? `Created folder ${dir}/` : `已新建文件夹 ${dir}/`,
      )
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Failed to create folder' : '新建文件夹失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSubmittingFolder(false)
    }
  }

  const openRenameDialog = (path: string) => {
    setRenameTarget(path)
    setRenameNewPath(path)
    setRenameUpdateRefs(true)
  }

  const handleSubmitRename = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!renameTarget || submittingRename) return
    const nextPath = renameNewPath.trim()
    if (!nextPath || nextPath === renameTarget) {
      setRenameTarget(null)
      return
    }
    setSubmittingRename(true)
    try {
      const res = await api.renameRepoFile(repoId, renameTarget, nextPath, renameUpdateRefs)
      setRenameTarget(null)
      await refreshFileTree(false)
      void loadSymbols()
      void loadOutline()

      if (previewFigure === res.old_path) {
        setPreviewFigure(res.new_path)
      }
      if (activeFileRef.current === res.old_path) {
        await loadFile(res.new_path, cursorLine, false)
      } else if (
        activeFileRef.current &&
        res.updated_files.some((u) => u.file === activeFileRef.current)
      ) {
        await loadFile(activeFileRef.current, cursorLine, false)
      }

      const refCount = res.updated_files.length
      const totalRepl = res.updated_files.reduce((acc, u) => acc + u.replacements, 0)
      onToast(
        'success',
        lang === 'en'
          ? `Renamed to ${res.new_path}`
          : `已重命名为 ${res.new_path}`,
        refCount > 0
          ? lang === 'en'
            ? `Updated ${totalRepl} reference(s) across ${refCount} .tex file(s)`
            : `已同步更新 ${refCount} 个 .tex 文件中的 ${totalRepl} 处引用`
          : undefined,
      )
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Rename failed' : '重命名文件失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSubmittingRename(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget || submittingDelete) return
    const target = deleteTarget
    setSubmittingDelete(true)
    try {
      await api.deleteRepoFile(repoId, target)
      setDeleteTarget(null)
      if (previewFigure === target) setPreviewFigure(null)
      if (activeFileRef.current === target) {
        setActiveFile(null)
        setDirty(false)
        savedContentRef.current = ''
        if (editorViewRef.current) {
          editorViewRef.current.dispatch({
            changes: { from: 0, to: editorViewRef.current.state.doc.length, insert: '' },
          })
        }
      }
      await refreshFileTree(false)
      void loadSymbols()
      void loadOutline()
      onToast(
        'info',
        lang === 'en' ? `Deleted ${target}` : `已删除文件 ${target}`,
      )
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Delete failed' : '删除文件失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSubmittingDelete(false)
    }
  }

  const handleLocateFileLineInPdf = useCallback(
    async (file: string, line: number) => {
      try {
        const ctx = await api.getFileContext(repoId, file, line, line, 4)
        const boxes = ctx.highlight_boxes ?? []
        onJumpToPdf(boxes[0]?.page ?? ctx.estimated_page ?? null, {
          openPane: true,
          label: `${file}:${line}`,
          highlightBoxes: boxes,
        })
      } catch {
        // ignore if synctex unavailable
      }
    },
    [onJumpToPdf, repoId],
  )

  const handleOutlineItemClick = (item: OutlineItem) => {
    jumpToFileAndLine(item.file, item.line)
    if (pdfPaneOpen) {
      void handleLocateFileLineInPdf(item.file, item.line)
    }
  }

  const filteredOutlineItems = useMemo(() => {
    const items = outlineData?.items ?? []
    const q = outlineFilter.trim().toLowerCase()
    return items.filter((item) => {
      if (!outlineIncludeFloats && item.kind !== 'section') return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.number.toLowerCase().includes(q) ||
        item.file.toLowerCase().includes(q) ||
        (item.label ?? '').toLowerCase().includes(q)
      )
    })
  }, [outlineData, outlineFilter, outlineIncludeFloats])

  // Determine active outline item matching current file + cursorLine
  const activeOutlineId = useMemo(() => {
    if (!activeFile) return null
    let best: OutlineItem | null = null
    for (const item of filteredOutlineItems) {
      if (item.file === activeFile && item.line <= cursorLine) {
        best = item
      }
    }
    return best?.id ?? null
  }, [activeFile, cursorLine, filteredOutlineItems])

  const isPdfFigure = useMemo(() => {
    if (!previewFigure) return false
    return /\.pdf$/i.test(previewFigure)
  }, [previewFigure])

  const isPreviewableImage = useMemo(() => {
    if (!previewFigure) return false
    return /\.(png|jpe?g|webp|gif|svg)$/i.test(previewFigure)
  }, [previewFigure])

  const previewAssetUrl = useMemo(() => {
    if (!previewFigure) return ''
    return `/api/repos/${encodeURIComponent(repoId)}/asset?path=${encodeURIComponent(previewFigure)}`
  }, [repoId, previewFigure])

  // Normalize structured compile diagnostics (with graceful fallback to overfull_lines)
  const diagnostics: CompileDiagnostic[] = useMemo(() => {
    if (!compile) return []
    if (compile.diagnostics && compile.diagnostics.length > 0) {
      return compile.diagnostics
    }
    if (compile.overfull_lines && compile.overfull_lines.length > 0) {
      return compile.overfull_lines.map((msg) => {
        const lineMatch = msg.match(/lines?\s+(\d+)/i)
        return {
          severity: 'warning' as const,
          kind: 'overfull' as const,
          file: mainTex ?? null,
          line: lineMatch ? parseInt(lineMatch[1], 10) : null,
          message: msg,
        }
      })
    }
    return []
  }, [compile, mainTex])

  const diagErrorCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'error').length,
    [diagnostics],
  )
  const diagWarningCount = useMemo(
    () => diagnostics.filter((d) => d.severity !== 'error').length,
    [diagnostics],
  )

  // Auto-open diagnostics drawer when a new compile fails with errors
  useEffect(() => {
    if (compile && (!compile.ok || diagErrorCount > 0)) {
      setDiagExpanded(true)
    }
  }, [compile, diagErrorCount])

  const handleAskAgentFixDiagnostic = async (diag: CompileDiagnostic, key: string) => {
    if (!onCreateIssueFromError) return
    const targetFile = diag.file || activeFile || mainTex || 'main.tex'
    const targetLine = diag.line && diag.line > 0 ? diag.line : 1
    setSendingDiagKey(key)
    try {
      const prompt =
        lang === 'en'
          ? `LaTeX compilation failed (${diag.kind}) at ${targetFile}:${targetLine}: ${diag.message}\nPlease inspect this LaTeX error and propose a minimal fix PR.`
          : `LaTeX 编译报错（${diag.kind}），位置 ${targetFile}:${targetLine}：${diag.message}\n请排查原因并提交最小改动 PR 修复该编译错误。`
      await onCreateIssueFromError({
        file: targetFile,
        file_path: targetFile,
        line_start: targetLine,
        line_end: targetLine,
        source: 'audit',
        severity: 'critical',
        title:
          lang === 'en'
            ? `Compile error: ${diag.message.slice(0, 72)}`
            : `编译报错：${diag.message.slice(0, 64)}`,
        rationale: diag.message,
        snippet: '',
        initial_comment: prompt,
        comment_kind: 'request_pr',
        trigger_agent: true,
      })
      setSentDiagKeys((prev) => ({ ...prev, [key]: true }))
    } finally {
      setSendingDiagKey(null)
    }
  }

  return (
    <div
      ref={writeContainerRef}
      data-write-view="true"
      className={`flex h-full min-h-0 overflow-hidden bg-[#0d1117] ${
        draggingTree ? 'cursor-col-resize select-none' : ''
      }`}
    >
      {/* Left File Tree */}
      {!treeCollapsed && (
        <>
          <aside
            data-write-tree="true"
            style={{ width: `${treeWidth}px` }}
            onDragEnter={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return
              e.preventDefault()
              dragDepthRef.current += 1
              setIsDragOverTree(true)
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
            }}
            onDragLeave={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
              if (dragDepthRef.current === 0) {
                setIsDragOverTree(false)
                setDropTargetDir('')
              }
            }}
            onDrop={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return
              e.preventDefault()
              dragDepthRef.current = 0
              const dropped = Array.from(e.dataTransfer.files ?? [])
              const targetDir = dropTargetDir
              setIsDragOverTree(false)
              setDropTargetDir('')
              if (dropped.length > 0) {
                setLeftTab('files')
                void performUpload(dropped, targetDir, false)
              }
            }}
            className="relative flex shrink-0 flex-col border-r border-[#262c36] bg-[#0f141c]"
          >
            {/* Hidden Multi-File Upload Input */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const selected = Array.from(e.target.files ?? [])
                e.target.value = ''
                const explicitDir = uploadTargetDirRef.current
                uploadTargetDirRef.current = null
                if (selected.length > 0) {
                  let targetDir = ''
                  if (explicitDir !== null) {
                    targetDir = explicitDir
                  } else {
                    const allImages = selected.every((f) =>
                      /\.(png|jpe?g|gif|webp|svg|eps|pdf)$/i.test(f.name),
                    )
                    targetDir = allImages ? preferredFiguresDir : ''
                  }
                  void performUpload(selected, targetDir, false)
                }
              }}
            />

            {/* Drag-and-Drop Overlay */}
            {isDragOverTree && (
              <div
                data-write-drop-overlay="true"
                className="pointer-events-none absolute inset-1.5 z-30 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-sky-400 bg-sky-950/85 px-3 text-center backdrop-blur-xs"
              >
                <Upload className="h-6 w-6 text-sky-300" />
                <span className="text-xs font-semibold text-sky-100">
                  {dropTargetDir
                    ? t('write.dropHintDir', { dir: dropTargetDir })
                    : t('write.dropHint')}
                </span>
              </div>
            )}

            {/* Top 3-Tab Switcher: Files | Outline | Search */}
            <div className="flex items-center justify-between gap-1 border-b border-[#262c36] px-2 py-2">
              <div className="flex min-w-0 items-center rounded-md border border-[#262c36] bg-[#0b0f15] p-0.5 text-[11px]">
                <button
                  type="button"
                  data-write-left-tab="files"
                  onClick={() => setLeftTab('files')}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition ${
                    leftTab === 'files'
                      ? 'bg-[#21262d] text-[#e6edf3] shadow-xs'
                      : 'text-[#8b949e] hover:text-[#e6edf3]'
                  }`}
                >
                  <FolderOpen className="h-3 w-3 text-sky-400" />
                  <span>{t('write.tabFiles')}</span>
                </button>
                <button
                  type="button"
                  data-write-left-tab="outline"
                  onClick={() => {
                    setLeftTab('outline')
                    if (!outlineData) void loadOutline()
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition ${
                    leftTab === 'outline'
                      ? 'bg-[#21262d] text-[#e6edf3] shadow-xs'
                      : 'text-[#8b949e] hover:text-[#e6edf3]'
                  }`}
                >
                  <ListTree className="h-3 w-3 text-sky-400" />
                  <span>{t('write.tabOutline')}</span>
                </button>
                <button
                  type="button"
                  data-write-left-tab="search"
                  onClick={() => {
                    setLeftTab('search')
                    window.setTimeout(() => searchInputRef.current?.focus(), 20)
                  }}
                  title={`${t('write.tabSearch')} (⌘⇧F)`}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition ${
                    leftTab === 'search'
                      ? 'bg-[#21262d] text-[#e6edf3] shadow-xs'
                      : 'text-[#8b949e] hover:text-[#e6edf3]'
                  }`}
                >
                  <Search className="h-3 w-3 text-sky-400" />
                  <span>{t('write.tabSearch')}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setTreeCollapsed(true)}
                title={t('write.collapseTree')}
                className="shrink-0 rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            </div>

            {leftTab === 'outline' ? (
              <div className="flex min-h-0 flex-1 flex-col" data-write-outline-panel="true">
                {/* Outline Filter + Figures/Tables Toggle */}
                <div className="space-y-1.5 border-b border-[#262c36] bg-[#161b22]/60 p-2">
                  <div className="relative flex items-center">
                    <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[#6e7681]" />
                    <input
                      type="text"
                      data-write-outline-filter="true"
                      value={outlineFilter}
                      onChange={(e) => setOutlineFilter(e.target.value)}
                      placeholder={t('write.outlineFilter')}
                      className="w-full rounded border border-[#30363d] bg-[#0d1117] py-1 pr-6 pl-6 text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    />
                    {outlineFilter && (
                      <button
                        type="button"
                        onClick={() => setOutlineFilter('')}
                        className="absolute right-1.5 rounded p-0.5 text-[#6e7681] hover:text-[#e6edf3]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      data-write-outline-floats="true"
                      onClick={() => setOutlineIncludeFloats((v) => !v)}
                      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                        outlineIncludeFloats
                          ? 'border-purple-500/50 bg-purple-500/20 text-purple-200'
                          : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
                      }`}
                    >
                      <ImageIcon className="h-2.5 w-2.5" />
                      {t('write.outlineIncludeFloats')}
                    </button>

                    <div className="flex min-w-0 items-center gap-1">
                      {outlineData && (
                        <span className="truncate text-[10px] text-[#6e7681]">
                          {t('write.outlineSummary', {
                            sections: outlineData.stats.sections,
                            figures: outlineData.stats.figures,
                            tables: outlineData.stats.tables,
                          })}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={loadingOutline}
                        onClick={() => void loadOutline()}
                        title={t('topbar.refresh')}
                        className="shrink-0 rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${loadingOutline ? 'animate-spin' : ''}`}
                        />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Hierarchical Outline List */}
                <div className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]">
                  {loadingOutline && !outlineData ? (
                    <div className="flex items-center justify-center gap-1.5 py-8 text-[11px] text-[#8b949e]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      {t('write.outlineLoading')}
                    </div>
                  ) : filteredOutlineItems.length === 0 ? (
                    <div className="px-2 py-8 text-center text-[11px] text-[#6e7681]">
                      {outlineFilter.trim()
                        ? t('write.outlineNoMatch')
                        : t('write.outlineEmpty')}
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {filteredOutlineItems.map((item) => {
                        const isActive = item.id === activeOutlineId
                        const isFloat = item.kind === 'figure' || item.kind === 'table'
                        const indentPx = isFloat
                          ? 14
                          : Math.min(4, Math.max(0, (item.level || 1) - 1)) * 10
                        return (
                          <div
                            key={item.id}
                            data-write-outline-item={item.id}
                            style={{ paddingLeft: `${indentPx + 6}px` }}
                            onClick={() => handleOutlineItemClick(item)}
                            title={`${item.title} (${item.file}:${item.line})`}
                            className={`group flex cursor-pointer items-center justify-between gap-1 rounded-md py-1.5 pr-1.5 transition ${
                              isActive
                                ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-500/35'
                                : 'text-[#c9d1d9] hover:bg-[#161b22]'
                            }`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              {item.kind === 'figure' ? (
                                <ImageIcon className="h-3 w-3 shrink-0 text-purple-400" />
                              ) : item.kind === 'table' ? (
                                <Table2 className="h-3 w-3 shrink-0 text-cyan-400" />
                              ) : item.number ? (
                                <span
                                  className={`shrink-0 font-mono text-[10px] font-semibold ${
                                    isActive ? 'text-sky-300' : 'text-[#6e7681]'
                                  }`}
                                >
                                  {item.number}
                                </span>
                              ) : null}
                              <span
                                className={`truncate ${
                                  item.kind === 'section' && item.level <= 1
                                    ? 'font-semibold text-[#e6edf3]'
                                    : ''
                                }`}
                              >
                                {item.title || item.raw_title}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-0.5">
                              <span className="hidden font-mono text-[9.5px] text-[#6e7681] group-hover:inline">
                                L{item.line}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleLocateFileLineInPdf(item.file, item.line)
                                }}
                                title={t('write.outlineLocatePdf')}
                                className="rounded p-0.5 text-[#6e7681] opacity-0 transition hover:bg-[#21262d] hover:text-purple-300 group-hover:opacity-100"
                              >
                                <FileSearch className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : leftTab === 'search' ? (
              <div className="flex min-h-0 flex-1 flex-col">
                {/* Search Input + Aa / .* Toggles */}
                <div className="space-y-1.5 border-b border-[#262c36] bg-[#161b22]/60 p-2">
                  <div className="relative flex items-center">
                    <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[#6e7681]" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      data-write-search-input="true"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t('write.searchPlaceholder')}
                      className="w-full rounded border border-[#30363d] bg-[#0d1117] py-1 pr-6 pl-6 font-mono text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-1.5 rounded p-0.5 text-[#6e7681] hover:text-[#e6edf3]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-search-case="true"
                        onClick={() => setSearchCaseSensitive((v) => !v)}
                        title={t('write.searchCaseSensitive')}
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                          searchCaseSensitive
                            ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                            : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
                        }`}
                      >
                        Aa
                      </button>
                      <button
                        type="button"
                        data-search-regex="true"
                        onClick={() => setSearchRegex((v) => !v)}
                        title={t('write.searchRegex')}
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                          searchRegex
                            ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                            : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
                        }`}
                      >
                        .*
                      </button>
                    </div>
                    {searchLoading && (
                      <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
                    )}
                    {!searchLoading && searchResult && (
                      <span className="truncate text-[10px] text-[#8b949e]">
                        {t('write.searchSummary', {
                          n: searchResult.total_matches,
                          files: searchResult.files.length,
                        })}
                      </span>
                    )}
                  </div>

                  {searchError && (
                    <div className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-[10px] text-red-200">
                      {searchError}
                    </div>
                  )}

                  {searchResult?.truncated && (
                    <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                      {t('write.searchTruncated', { n: searchResult.total_matches })}
                    </div>
                  )}
                </div>

                {/* Grouped Search Results */}
                <div className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]">
                  {!searchQuery.trim() ? (
                    <div className="px-2 py-6 text-center text-[11px] text-[#6e7681]">
                      {t('write.searchEmpty')}
                    </div>
                  ) : !searchLoading && !searchError && searchResult && searchResult.files.length === 0 ? (
                    <div className="px-2 py-6 text-center text-[11px] text-[#6e7681]">
                      {t('write.searchNoResults')}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {(searchResult?.files ?? []).map((group) => {
                        const isCollapsed = Boolean(collapsedSearchFiles[group.file])
                        return (
                          <div key={group.file} className="space-y-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                setCollapsedSearchFiles((prev) => ({
                                  ...prev,
                                  [group.file]: !prev[group.file],
                                }))
                              }
                              className="flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left font-mono text-[10px] font-semibold text-[#c9d1d9] hover:bg-[#161b22]"
                            >
                              <span className="flex min-w-0 items-center gap-1">
                                {isCollapsed ? (
                                  <ChevronRight className="h-3 w-3 shrink-0 text-[#6e7681]" />
                                ) : (
                                  <ChevronDown className="h-3 w-3 shrink-0 text-[#6e7681]" />
                                )}
                                <span className="truncate">{group.file}</span>
                              </span>
                              <span className="shrink-0 rounded-full bg-[#21262d] px-1.5 py-0.2 text-[9px] text-[#8b949e]">
                                {group.matches.length}
                              </span>
                            </button>

                            {!isCollapsed && (
                              <div className="space-y-0.5 pl-2">
                                {group.matches.map((m, idx) => {
                                  const parts = buildSearchHighlightParts(
                                    m.text,
                                    m.column,
                                    m.length,
                                    searchQuery.trim(),
                                    searchCaseSensitive,
                                    searchRegex,
                                  )
                                  return (
                                    <button
                                      key={`${group.file}-${m.line}-${m.column}-${idx}`}
                                      type="button"
                                      data-write-search-match={`${group.file}:${m.line}`}
                                      onClick={() => jumpToFileAndLine(group.file, m.line)}
                                      className="flex w-full items-start gap-1.5 rounded px-1.5 py-1 text-left font-mono text-[10.5px] leading-snug text-[#8b949e] transition hover:bg-sky-500/15 hover:text-[#e6edf3]"
                                    >
                                      <span className="shrink-0 text-[10px] text-sky-400/80">
                                        L{m.line}
                                      </span>
                                      <span className="min-w-0 truncate">
                                        {parts ? (
                                          <>
                                            {parts.before}
                                            <mark className="rounded-xs bg-amber-400/30 px-0.5 text-amber-200">
                                              {parts.match}
                                            </mark>
                                            {parts.after}
                                          </>
                                        ) : (
                                          m.text
                                        )}
                                      </span>
                                    </button>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
            {/* Compact File Actions Bar */}
            <div className="flex items-center justify-between border-b border-[#262c36] bg-[#11161f] px-2 py-1.5">
              <span className="truncate text-[10.5px] font-medium text-[#8b949e]">
                {t('write.filesTitle')}
              </span>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  data-write-upload-btn="true"
                  disabled={uploading}
                  onClick={() => triggerUploadInto(null)}
                  title={t('write.uploadFiles')}
                  className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-emerald-300 disabled:opacity-50"
                >
                  {uploading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingFile((v) => !v)
                    setCreatingFolder(false)
                    if (!creatingFile) setNewFilePath('')
                  }}
                  title={t('write.newFile')}
                  className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                >
                  <FilePlus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-write-mkdir-btn="true"
                  onClick={() => {
                    setCreatingFolder((v) => !v)
                    setCreatingFile(false)
                    if (!creatingFolder) setNewFolderPath('')
                  }}
                  title={t('write.newFolder')}
                  className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
                {allDirPaths.length > 0 && (
                  <button
                    type="button"
                    data-write-tree-toggle-all="true"
                    onClick={handleToggleAllDirs}
                    title={
                      allDirsExpanded ? t('write.collapseAllDirs') : t('write.expandAllDirs')
                    }
                    className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                  >
                    {allDirsExpanded ? (
                      <ChevronsDownUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronsUpDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={loadingTree}
                  onClick={() => void refreshFileTree(false)}
                  title={t('topbar.refresh')}
                  className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingTree ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Compact Filename Filter Input */}
            <div className="border-b border-[#262c36] bg-[#161b22]/50 px-2 py-1.5">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[#6e7681]" />
                <input
                  type="text"
                  data-write-file-filter="true"
                  value={fileFilter}
                  onChange={(e) => setFileFilter(e.target.value)}
                  placeholder={t('write.fileFilterPlaceholder')}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] py-1 pr-6 pl-6 text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
                {fileFilter && (
                  <button
                    type="button"
                    onClick={() => setFileFilter('')}
                    className="absolute right-1.5 rounded p-0.5 text-[#6e7681] hover:text-[#e6edf3]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Inline + New Folder Input */}
            {creatingFolder && (
              <form
                onSubmit={handleCreateFolder}
                className="space-y-1.5 border-b border-[#262c36] bg-[#161b22] p-2.5"
              >
                <input
                  type="text"
                  autoFocus
                  value={newFolderPath}
                  onChange={(e) => setNewFolderPath(e.target.value)}
                  placeholder={t('write.newFolderPlaceholder')}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 font-mono text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingFolder(false)
                      setNewFolderPath('')
                    }}
                    className="rounded px-2 py-0.5 text-[10px] text-[#8b949e] hover:text-[#e6edf3]"
                  >
                    {t('repoModal.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={!newFolderPath.trim() || submittingFolder}
                    className="rounded bg-sky-600 px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {t('write.createBtn')}
                  </button>
                </div>
              </form>
            )}

            {/* Inline + New File Input */}
            {creatingFile && (
              <form
                onSubmit={handleCreateFile}
                className="space-y-1.5 border-b border-[#262c36] bg-[#161b22] p-2.5"
              >
                <input
                  type="text"
                  autoFocus
                  value={newFilePath}
                  onChange={(e) => setNewFilePath(e.target.value)}
                  placeholder={t('write.newFilePlaceholder')}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 font-mono text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingFile(false)
                      setNewFilePath('')
                    }}
                    className="rounded px-2 py-0.5 text-[10px] text-[#8b949e] hover:text-[#e6edf3]"
                  >
                    {t('repoModal.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={!newFilePath.trim() || submittingCreate}
                    className="rounded bg-sky-600 px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {t('write.createBtn')}
                  </button>
                </div>
              </form>
            )}

            {/* Collapsible Hierarchical Directory Tree */}
            <div
              data-write-file-tree="true"
              onDragOver={(e) => {
                if (e.target === e.currentTarget) {
                  setDropTargetDir('')
                }
              }}
              className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]"
            >
              {visibleFileTree.length === 0 ? (
                <div className="px-2 py-8 text-center text-[11px] text-[#6e7681]">
                  {fileFilter.trim() ? t('write.fileFilterEmpty') : t('write.selectFileHint')}
                </div>
              ) : (
                (() => {
                  const isFiltering = fileFilter.trim().length > 0
                  const renderNodes = (nodes: FileTreeNode[], depth: number): React.ReactNode =>
                    nodes.map((node) => {
                      const padLeft = depth * 14 + 6
                      if (node.kind === 'dir') {
                        const isOpen = isFiltering
                          ? filterExpandedDirs.has(node.path) || expandedDirs.has(node.path)
                          : expandedDirs.has(node.path)
                        const isDropTarget = isDragOverTree && dropTargetDir === node.path
                        return (
                          <div key={`dir:${node.path}`}>
                            <div
                              data-tree-dir={node.path}
                              data-tree-expanded={isOpen ? 'true' : 'false'}
                              onDragEnter={(e) => {
                                if (!e.dataTransfer.types.includes('Files')) return
                                e.stopPropagation()
                                setDropTargetDir(node.path)
                              }}
                              onDragOver={(e) => {
                                if (!e.dataTransfer.types.includes('Files')) return
                                e.preventDefault()
                                e.stopPropagation()
                                setDropTargetDir(node.path)
                              }}
                              style={{ paddingLeft: `${padLeft}px` }}
                              className={`group relative flex items-center justify-between gap-1 rounded-md py-1 pr-1.5 transition ${
                                isDropTarget
                                  ? 'bg-sky-500/25 text-sky-100 ring-1 ring-sky-400'
                                  : 'text-[#c9d1d9] hover:bg-[#161b22]'
                              }`}
                            >
                              {depth > 0 && (
                                <span
                                  aria-hidden="true"
                                  style={{ left: `${depth * 14 - 2}px` }}
                                  className="pointer-events-none absolute top-0 bottom-0 w-px bg-[#21262d]"
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => toggleDirExpanded(node.path)}
                                title={node.path}
                                className="flex min-w-0 flex-1 items-center gap-1 text-left font-medium"
                              >
                                {isOpen ? (
                                  <ChevronDown className="h-3 w-3 shrink-0 text-[#6e7681]" />
                                ) : (
                                  <ChevronRight className="h-3 w-3 shrink-0 text-[#6e7681]" />
                                )}
                                {isOpen ? (
                                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/85" />
                                ) : (
                                  <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/75" />
                                )}
                                <span className="truncate font-mono text-[11px]">{node.name}</span>
                                <span className="shrink-0 whitespace-nowrap rounded-full bg-[#21262d] px-1.5 py-0.2 font-mono text-[9.5px] text-[#8b949e]">
                                  {node.fileCount}
                                </span>
                              </button>

                              {/* Folder Quick Actions on Hover */}
                              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                                <button
                                  type="button"
                                  data-tree-dir-upload={node.path}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    triggerUploadInto(node.path)
                                  }}
                                  title={t('write.uploadIntoDir')}
                                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-emerald-300"
                                >
                                  <Upload className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  data-tree-dir-newfile={node.path}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openNewFileInDir(node.path)
                                  }}
                                  title={t('write.newFileInDir')}
                                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                                >
                                  <FilePlus className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  data-tree-dir-mkdir={node.path}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openNewSubfolderInDir(node.path)
                                  }}
                                  title={t('write.newSubfolderInDir')}
                                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                                >
                                  <FolderPlus className="h-3 w-3" />
                                </button>
                              </div>
                            </div>

                            {isOpen && (
                              <div className="space-y-0.5">
                                {node.children.length > 0 ? (
                                  renderNodes(node.children, depth + 1)
                                ) : (
                                  <div
                                    style={{ paddingLeft: `${(depth + 1) * 14 + 18}px` }}
                                    className="py-1 text-[10px] italic text-[#484f58]"
                                  >
                                    {t('write.emptyFolder')}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      }

                      // File Node
                      const isFigure = node.category === 'figure'
                      const isActive = isFigure
                        ? previewFigure === node.path
                        : activeFile === node.path && !previewFigure
                      const isMain = mainTex === node.path
                      const parentDir = node.path.includes('/')
                        ? node.path.slice(0, node.path.lastIndexOf('/'))
                        : ''

                      const fileIcon =
                        node.category === 'tex' ? (
                          <FileCode2
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isActive ? 'text-sky-300' : 'text-sky-400/80'
                            }`}
                          />
                        ) : node.category === 'bib' ? (
                          <BookMarked
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isActive ? 'text-amber-300' : 'text-amber-400/80'
                            }`}
                          />
                        ) : isFigure ? (
                          <FileImage
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isActive ? 'text-purple-300' : 'text-purple-400/80'
                            }`}
                          />
                        ) : (
                          <FileText className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />
                        )

                      return (
                        <div
                          key={`file:${node.path}`}
                          onDragEnter={(e) => {
                            if (!e.dataTransfer.types.includes('Files')) return
                            e.stopPropagation()
                            setDropTargetDir(parentDir)
                          }}
                          style={{ paddingLeft: `${padLeft + 12}px` }}
                          className={`group relative flex items-center justify-between gap-1 rounded-md py-1 pr-1.5 transition ${
                            isActive
                              ? isFigure
                                ? 'bg-purple-500/20 font-semibold text-purple-200 ring-1 ring-purple-500/35'
                                : 'bg-sky-500/20 font-semibold text-sky-200 ring-1 ring-sky-500/35'
                              : isFigure
                                ? 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                                : 'text-[#c9d1d9] hover:bg-[#161b22]'
                          }`}
                        >
                          {depth > 0 && (
                            <span
                              aria-hidden="true"
                              style={{ left: `${depth * 14 - 2}px` }}
                              className="pointer-events-none absolute top-0 bottom-0 w-px bg-[#21262d]"
                            />
                          )}

                          <button
                            type="button"
                            data-write-file={!isFigure ? node.path : undefined}
                            data-write-figure={isFigure ? node.path : undefined}
                            onClick={() =>
                              isFigure
                                ? setPreviewFigure(node.path)
                                : handleSelectFile(node.path)
                            }
                            title={node.path}
                            className="flex min-w-0 flex-1 items-center gap-1.5 py-0.2 text-left font-mono"
                          >
                            {fileIcon}
                            <span className="truncate">{node.name}</span>
                            {isMain && (
                              <span className="shrink-0 whitespace-nowrap rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0 text-[9px] font-semibold text-sky-300">
                                {t('write.mainFileBadge')}
                              </span>
                            )}
                          </button>

                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                            {isFigure && (
                              <>
                                <button
                                  type="button"
                                  data-write-insert-fig={node.path}
                                  onClick={() => handleInsertIncludeGraphics(node.path)}
                                  title={t('write.insertInclude')}
                                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-emerald-300"
                                >
                                  <Code2 className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyIncludeGraphics(node.path)}
                                  title={t('write.copyInclude')}
                                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                                >
                                  {copiedFigure === node.path ? (
                                    <Check className="h-3 w-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              data-write-rename={node.path}
                              onClick={() => openRenameDialog(node.path)}
                              title={t('write.renameFile')}
                              className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              data-write-delete={node.path}
                              disabled={isMain}
                              onClick={() => {
                                if (!isMain) setDeleteTarget(node.path)
                              }}
                              title={
                                isMain
                                  ? t('write.deleteProtectedMain')
                                  : t('write.deleteFile')
                              }
                              className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-30"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      )
                    })

                  return <div className="space-y-0.5">{renderNodes(visibleFileTree, 0)}</div>
                })()
              )}
            </div>
              </>
            )}
          </aside>

          {/* Draggable Tree Divider */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize file tree"
            data-resize-handle="write-tree"
            onMouseDown={(e) => {
              e.preventDefault()
              setDraggingTree(true)
            }}
            onDoubleClick={() => setTreeWidth(DEFAULT_TREE_W)}
            className={`w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-sky-500/50 ${
              draggingTree ? 'bg-sky-500' : ''
            }`}
          />
        </>
      )}

      {/* Right Column: Full Center Figure Viewer OR CodeMirror 6 Editor */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Full Center Figure Viewer (Overleaf / VS-Code style; preserves mounted CodeMirror state!) */}
        {previewFigure && (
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
                    onClick={() => setTreeCollapsed(false)}
                    title={t('write.expandTree')}
                    className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                  </button>
                )}

                <button
                  type="button"
                  data-write-back-to-source="true"
                  onClick={() => setPreviewFigure(null)}
                  className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] transition hover:border-sky-500/50 hover:text-sky-200"
                >
                  <ArrowLeft className="h-3 w-3" />
                  {t('write.backToSource')}
                </button>

                <span className="truncate rounded border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 font-mono text-xs font-medium text-purple-200">
                  {previewFigure}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyIncludeGraphics(previewFigure)}
                  className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-[#2a313c]"
                >
                  {copiedFigure === previewFigure ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedFigure === previewFigure
                    ? t('write.copiedInclude')
                    : t('write.copyInclude')}
                </button>

                <a
                  href={previewAssetUrl}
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
                  url={previewAssetUrl}
                  loadingLabel={t('write.renderingFigure')}
                  errorLabel={t('write.figureLoadError')}
                />
              ) : isPreviewableImage ? (
                <img
                  src={previewAssetUrl}
                  alt={previewFigure}
                  data-figure-img="true"
                  className="max-h-full max-w-full rounded-lg bg-white object-contain p-3 shadow-xl ring-1 ring-[#30363d]"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-[#262c36] bg-[#161b22] px-6 py-8 text-center">
                  <FileImage className="h-8 w-8 text-purple-400" />
                  <p className="font-mono text-xs text-[#e6edf3]">{previewFigure}</p>
                  <p className="text-[11px] text-[#8b949e]">{t('write.figureLoadError')}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Compact Editor Toolbar (hidden while viewing a figure) */}
        <div
          className={
            previewFigure
              ? 'hidden'
              : 'flex flex-wrap items-center justify-between gap-2 border-b border-[#262c36] bg-[#161b22] px-3 py-2'
          }
        >
          <div className="flex min-w-0 items-center gap-2">
            {treeCollapsed && (
              <button
                type="button"
                onClick={() => setTreeCollapsed(false)}
                title={t('write.expandTree')}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}

            {activeFile ? (
              <div className="flex min-w-0 items-center gap-2">
                <span
                  data-write-active-file={activeFile}
                  className="truncate rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-xs font-medium text-[#e6edf3]"
                >
                  {activeFile}
                </span>
                <span className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-[#8b949e]">
                  L{cursorLine}
                </span>
                {dirty && (
                  <span
                    data-write-dirty="true"
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    {t('write.unsaved')}
                  </span>
                )}
              </div>
            ) : (
              <span className="text-xs text-[#8b949e]">{t('write.selectFileHint')}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Soft-Wrap Toggle */}
            <button
              type="button"
              onClick={() => setSoftWrap((w) => !w)}
              title={t('write.wrap')}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition ${
                softWrap
                  ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                  : 'border-[#30363d] bg-[#21262d] text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              <WrapText className="h-3 w-3" />
              {t('write.wrap')}
            </button>

            {/* Cursor -> PDF Forward SyncTeX Jump */}
            <button
              type="button"
              data-write-locate-pdf="true"
              disabled={!activeFile || locatingPdf}
              onClick={() => void handleLocateCursorInPdf()}
              className="inline-flex items-center gap-1 rounded border border-purple-500/40 bg-purple-500/15 px-2.5 py-1 text-[11px] font-medium text-purple-200 hover:bg-purple-500/25 disabled:opacity-40"
            >
              {locatingPdf ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <FileSearch className="h-3 w-3 text-purple-300" />
              )}
              {t('write.locatePdf')}
            </button>

            {/* Save Only */}
            <button
              type="button"
              data-write-save="true"
              disabled={!activeFile || saving !== null}
              onClick={() => void handleSave(false)}
              className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] hover:bg-[#2a313c] disabled:opacity-40"
            >
              {saving === 'save' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Save className="h-3 w-3 text-[#8b949e]" />
              )}
              {saving === 'save' ? t('write.saving') : t('write.save')}
            </button>

            {/* Save & Compile (Cmd+S) */}
            <button
              type="button"
              data-write-save-compile="true"
              disabled={!activeFile || saving !== null}
              onClick={() => void handleSave(true)}
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-40"
            >
              {saving === 'compile' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Hammer className="h-3 w-3" />
              )}
              {saving === 'compile' ? t('write.compiling') : t('write.saveCompile')}
            </button>
          </div>
        </div>

        {/* Compact Formatting Micro-Bar (single h-8 row; scrollable left tools + non-overlapping right cluster) */}
        <div
          data-write-format-bar="true"
          className={
            previewFigure
              ? 'hidden'
              : 'flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[#262c36] bg-[#11161f] px-2.5 text-[11px]'
          }
        >
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <button
              type="button"
              data-fmt-bold="true"
              disabled={!activeFile}
              onClick={() => {
                if (editorViewRef.current) wrapSelection(editorViewRef.current, '\\textbf{', '}')
              }}
              title={t('write.fmtBold')}
              className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-sky-300 disabled:opacity-40"
            >
              <Bold className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-fmt-italic="true"
              disabled={!activeFile}
              onClick={() => {
                if (editorViewRef.current) wrapSelection(editorViewRef.current, '\\textit{', '}')
              }}
              title={t('write.fmtItalic')}
              className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-sky-300 disabled:opacity-40"
            >
              <Italic className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-fmt-code="true"
              disabled={!activeFile}
              onClick={() => {
                if (editorViewRef.current) wrapSelection(editorViewRef.current, '\\texttt{', '}')
              }}
              title={t('write.fmtCode')}
              className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-sky-300 disabled:opacity-40"
            >
              <Code2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-fmt-math="true"
              disabled={!activeFile}
              onClick={() => {
                if (editorViewRef.current) wrapSelection(editorViewRef.current, '$', '$')
              }}
              title={t('write.fmtMath')}
              className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded font-mono text-xs font-bold text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-indigo-300 disabled:opacity-40"
            >
              $
            </button>
            <button
              type="button"
              data-fmt-comment="true"
              disabled={!activeFile}
              onClick={() => {
                if (editorViewRef.current) toggleLatexComment(editorViewRef.current)
              }}
              title={t('write.fmtComment')}
              className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded font-mono text-xs font-bold text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-amber-300 disabled:opacity-40"
            >
              %
            </button>

            <span className="mx-1 h-4 w-px shrink-0 bg-[#262c36]" />

            {/* ∑ Symbols Popover Trigger */}
            <button
              ref={symbolsBtnRef}
              type="button"
              data-write-symbols-btn="true"
              disabled={!activeFile}
              onClick={() => {
                setSymbolPopoverOpen((v) => !v)
                setEnvMenuOpen(false)
              }}
              className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 font-medium transition disabled:opacity-40 ${
                symbolPopoverOpen
                  ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-500/45'
                  : 'text-[#c9d1d9] hover:bg-[#21262d] hover:text-indigo-200'
              }`}
            >
              <Sigma className="h-3.5 w-3.5 text-indigo-400" />
              <span>{t('write.fmtSymbols')}</span>
            </button>

            <MathSymbolPopover
              open={symbolPopoverOpen}
              anchorRef={symbolsBtnRef}
              onClose={() => setSymbolPopoverOpen(false)}
              onSelectSymbol={handleInsertMathSymbol}
            />

            {/* Environment Templates Dropdown */}
            <button
              ref={envBtnRef}
              type="button"
              data-write-env-btn="true"
              disabled={!activeFile}
              onClick={() => {
                setEnvMenuOpen((v) => !v)
                setSymbolPopoverOpen(false)
              }}
              className={`inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1.5 font-medium transition disabled:opacity-40 ${
                envMenuOpen
                  ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40'
                  : 'text-[#c9d1d9] hover:bg-[#21262d] hover:text-[#e6edf3]'
              }`}
            >
              <span>{t('write.fmtEnv')}</span>
              <ChevronDown className="h-3 w-3 text-[#8b949e]" />
            </button>

            {envMenuOpen &&
              createPortal(
                <div
                  ref={envMenuRef}
                  data-write-env-menu="true"
                  style={{
                    position: 'fixed',
                    top: `${envMenuCoords.top}px`,
                    left: `${envMenuCoords.left}px`,
                  }}
                  className="z-50 w-44 overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22] p-1 shadow-xl"
                >
                  {(
                    [
                      { id: 'equation', desc: '单行编号公式' },
                      { id: 'align', desc: '多行对齐公式' },
                      { id: 'itemize', desc: '无序列表' },
                      { id: 'enumerate', desc: '有序列表' },
                      { id: 'figure', desc: '单栏图片' },
                      { id: 'figure*', desc: '双栏通栏图片' },
                    ] as Array<{ id: LatexTemplateEnv; desc: string }>
                  ).map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      data-write-env-option={tpl.id}
                      onClick={() => handleInsertEnvTemplate(tpl.id)}
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition hover:bg-[#21262d]"
                    >
                      <span className="font-mono text-[11px] font-semibold text-sky-300">
                        {tpl.id}
                      </span>
                      <span className="text-[10px] text-[#8b949e]">
                        {lang === 'en' ? `\\begin{${tpl.id}}` : tpl.desc}
                      </span>
                    </button>
                  ))}
                </div>,
                document.body,
              )}

            {/* Booktabs Table Builder Trigger */}
            <button
              type="button"
              data-write-table-btn="true"
              disabled={!activeFile}
              onClick={() => {
                setSymbolPopoverOpen(false)
                setEnvMenuOpen(false)
                setTableModalOpen(true)
              }}
              className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 font-medium text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-emerald-300 disabled:opacity-40"
            >
              <Table2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>{t('write.fmtTable')}</span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 border-l border-[#262c36] pl-2">
            {activeFile && (
              <span
                data-write-word-count="true"
                className="shrink-0 whitespace-nowrap font-mono text-[10.5px] text-[#8b949e]"
              >
                {wordCounts.selected > 0
                  ? t('write.wordCountSelected', {
                      sel: wordCounts.selected,
                      total: wordCounts.total,
                    })
                  : t('write.wordCount', { n: wordCounts.total })}
              </span>
            )}

            <button
              type="button"
              data-write-math-preview-toggle="true"
              onClick={() => setMathPreviewEnabled((v) => !v)}
              className={`inline-flex h-5.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[10px] font-medium transition ${
                mathPreviewEnabled
                  ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200'
                  : 'border-[#30363d] bg-[#161b22] text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              <Sigma className="h-2.5 w-2.5" />
              {t('write.fmtMathPreview')}
            </button>
          </div>
        </div>

        {/* CodeMirror 6 Mount Area (kept mounted when previewFigure is active to preserve unsaved edits & cursor) */}
        <div
          className={
            previewFigure ? 'hidden' : 'relative min-h-0 flex-1 overflow-hidden'
          }
        >
          {loadingFile && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0d1117]/80 text-xs text-[#8b949e] backdrop-blur-xs">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
              {t('write.loadingFile')}
            </div>
          )}

          {fileError && (
            <div className="m-4 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
              {fileError}
            </div>
          )}

          <div
            ref={editorHostRef}
            data-codemirror-host="true"
            className={`h-full w-full ${fileError ? 'hidden' : ''}`}
          />
        </div>

        {/* Live KaTeX Math Preview Strip (docked cleanly above Diagnostics Drawer) */}
        {!previewFigure && (
          <LiveMathBar
            math={activeMath}
            enabled={mathPreviewEnabled}
            macros={katexMacros}
            onDisable={() => setMathPreviewEnabled(false)}
          />
        )}

        {/* Clickable Compile Diagnostics Drawer */}
        {!previewFigure && (
          <div
            data-write-diagnostics="true"
            className="shrink-0 border-t border-[#262c36] bg-[#11161f]"
          >
            <button
              type="button"
              data-write-diagnostics-toggle="true"
              onClick={() => setDiagExpanded((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11px] transition hover:bg-[#161b22]"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-semibold text-[#c9d1d9]">{t('write.diagTitle')}</span>
                {!compile ? (
                  <span className="text-[#6e7681]">{t('write.diagNoData')}</span>
                ) : compile.ok && diagErrorCount === 0 && diagWarningCount === 0 ? (
                  <span className="inline-flex items-center gap-1 text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    {t('write.diagOk')} · {compile.pages ?? '?'}p · {compile.overfull_count} ovf
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {diagErrorCount > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.2 text-[10px] font-semibold text-red-200">
                        <XCircle className="h-3 w-3 text-red-400" />
                        {t('write.diagErrors', { n: diagErrorCount })}
                      </span>
                    )}
                    {diagWarningCount > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.2 text-[10px] font-semibold text-amber-200">
                        <AlertTriangle className="h-3 w-3 text-amber-400" />
                        {t('write.diagWarnings', { n: diagWarningCount })}
                      </span>
                    )}
                    {compile.ok && diagErrorCount === 0 && (
                      <span className="text-[10px] text-[#8b949e]">
                        {compile.pages != null ? `${compile.pages}p` : ''} · {compile.overfull_count} ovf
                      </span>
                    )}
                  </div>
                )}
              </div>
              <span className="shrink-0 text-[#6e7681]">
                {diagExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5" />
                )}
              </span>
            </button>

            {diagExpanded && (
              <div className="max-h-44 overflow-y-auto border-t border-[#21262d] bg-[#0d1117] px-2 py-1.5">
                {diagnostics.length === 0 ? (
                  <div className="px-2 py-2 text-[11px] text-[#6e7681]">
                    {compile ? t('write.diagEmpty') : t('write.diagNoData')}
                  </div>
                ) : (
                  <div className="space-y-1">
                    {diagnostics.map((diag, idx) => {
                      const diagKey = `${diag.severity}-${diag.kind}-${diag.file ?? ''}-${diag.line ?? ''}-${idx}`
                      const canJump = Boolean(diag.file && diag.line && diag.line > 0)
                      const isError = diag.severity === 'error'
                      const alreadySent = Boolean(sentDiagKeys[diagKey])
                      const isSending = sendingDiagKey === diagKey
                      return (
                        <div
                          key={diagKey}
                          data-write-diagnostic-row="true"
                          data-diag-severity={diag.severity}
                          className={`flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-[11px] transition ${
                            isError
                              ? 'border-red-500/25 bg-red-500/5 hover:border-red-500/45'
                              : 'border-amber-500/20 bg-amber-500/5 hover:border-amber-500/40'
                          }`}
                        >
                          <button
                            type="button"
                            disabled={!canJump}
                            onClick={() => {
                              if (diag.file && diag.line) {
                                jumpToFileAndLine(diag.file, diag.line)
                              }
                            }}
                            className={`flex min-w-0 flex-1 items-start gap-2 text-left ${
                              canJump ? 'cursor-pointer' : 'cursor-default'
                            }`}
                          >
                            {isError ? (
                              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                            ) : (
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {diag.file && (
                                  <span className="shrink-0 rounded bg-[#21262d] px-1.5 py-0.2 font-mono text-[10px] text-sky-300">
                                    {diag.file}
                                    {diag.line ? `:${diag.line}` : ''}
                                  </span>
                                )}
                                <span className="rounded bg-[#161b22] px-1 py-0.2 font-mono text-[9.5px] uppercase text-[#8b949e]">
                                  {diag.kind}
                                </span>
                              </div>
                              <p className="mt-0.5 break-words font-mono text-[10.5px] leading-snug text-[#c9d1d9]">
                                {diag.message}
                              </p>
                            </div>
                          </button>

                          {isError && onCreateIssueFromError && (
                            <button
                              type="button"
                              data-diag-ask-agent="true"
                              disabled={isSending || alreadySent}
                              onClick={() => void handleAskAgentFixDiagnostic(diag, diagKey)}
                              className={`inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[10px] font-semibold whitespace-nowrap transition ${
                                alreadySent
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                                  : 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 disabled:opacity-50'
                              }`}
                            >
                              {isSending ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : alreadySent ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Sparkles className="h-3 w-3 text-sky-300" />
                              )}
                              {alreadySent ? t('write.diagSentAgent') : t('write.diagAskAgent')}
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Rename / Move File Modal */}
      {renameTarget && (
        <div
          data-write-rename-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRenameTarget(null)
          }}
        >
          <form
            onSubmit={handleSubmitRename}
            className="w-full max-w-md space-y-4 rounded-xl border border-[#30363d] bg-[#161b22] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#e6edf3]">
                {t('write.renameModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="mb-1 text-[11px] text-[#8b949e]">{t('write.renameOldPath')}</div>
                <div className="rounded border border-[#262c36] bg-[#0d1117] px-2.5 py-1.5 font-mono text-[#8b949e]">
                  {renameTarget}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#c9d1d9]">
                  {t('write.renameNewPath')}
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={renameNewPath}
                  onChange={(e) => setRenameNewPath(e.target.value)}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#262c36] bg-[#0d1117] p-2.5">
                <input
                  type="checkbox"
                  checked={renameUpdateRefs}
                  onChange={(e) => setRenameUpdateRefs(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-[#30363d] accent-sky-500"
                />
                <div>
                  <div className="font-medium text-[#e6edf3]">{t('write.renameUpdateRefs')}</div>
                  <div className="mt-0.5 text-[10.5px] text-[#8b949e]">
                    {t('write.renameUpdateRefsHint')}
                  </div>
                </div>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs text-[#c9d1d9] hover:text-[#e6edf3]"
              >
                {t('repoModal.cancel')}
              </button>
              <button
                type="submit"
                disabled={!renameNewPath.trim() || submittingRename}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {submittingRename && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submittingRename ? t('write.renaming') : t('write.renameSubmit')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete File Confirmation Modal */}
      {deleteTarget && (
        <div
          data-write-delete-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteTarget(null)
          }}
        >
          <div className="w-full max-w-md space-y-4 rounded-xl border border-red-500/35 bg-[#161b22] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-red-200">
                {t('write.deleteModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs text-[#c9d1d9]">
              <p>{t('write.deleteConfirmDesc')}</p>
              <div className="rounded border border-red-500/30 bg-[#0d1117] px-3 py-2 font-mono text-red-200">
                {deleteTarget}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs text-[#c9d1d9] hover:text-[#e6edf3]"
              >
                {t('repoModal.cancel')}
              </button>
              <button
                type="button"
                disabled={submittingDelete}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {submittingDelete && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submittingDelete ? t('write.deleting') : t('write.deleteSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Booktabs Table Builder Modal */}
      <TableBuilderModal
        open={tableModalOpen}
        onClose={() => setTableModalOpen(false)}
        onInsertLatex={(latex) => {
          insertTextAtCursor(latex)
          onToast(
            'success',
            lang === 'en' ? 'Inserted booktabs table at cursor' : '已将三线表插入到光标处',
          )
        }}
        onToast={onToast}
      />

      {/* Upload 409 Conflict Overwrite Modal */}
      {uploadConflict && (
        <div
          data-write-conflict-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setUploadConflict(null)
          }}
        >
          <div className="w-full max-w-md space-y-4 rounded-xl border border-amber-500/40 bg-[#161b22] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-amber-200">
                {t('write.conflictTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setUploadConflict(null)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs text-[#c9d1d9]">
              <p>{t('write.conflictDesc')}</p>
              <div className="rounded border border-amber-500/30 bg-[#0d1117] px-3 py-2 font-mono text-[11px] text-amber-200">
                {uploadConflict.detail}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setUploadConflict(null)}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs text-[#c9d1d9] hover:text-[#e6edf3]"
              >
                {t('repoModal.cancel')}
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() =>
                  void performUpload(uploadConflict.files, uploadConflict.directory, true)
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('write.conflictOverwrite')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
