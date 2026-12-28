import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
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
import { stex } from '@codemirror/legacy-modes/mode/stex'
import {
  Bold,
  ChevronDown,
  Code2,
  FolderOpen,
  Hammer,
  Italic,
  ListTree,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Save,
  Search,
  Sigma,
  Sparkles,
  Table2,
  Upload,
  WrapText,
  X,
} from 'lucide-react'
import { api, ApiError } from '../api/client'
import { LiveMathBar } from '../components/LiveMathBar'
import { MathSymbolPopover } from '../components/MathSymbolPopover'
import { TableBuilderModal } from '../components/TableBuilderModal'
import {
  WriteInlineAiModal,
  type WriteInlineAiSelection,
} from '../components/WriteInlineAiModal'
import type { ToastAction } from '../components/Toast'
import { useI18n } from '../i18n'
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next'
import { createYjsFileSession, type YjsFileSession } from '../utils/yjsClient'
import type {
  AuthUser,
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
  getCmSearchPhrases,
  getCmThemeExtension,
  getCmTypographyExtension,
  getCmVimExtension,
} from '../utils/cmThemes'
import {
  buildFileTree,
  collectAllDirPaths,
  computeDefaultExpandedDirs,
  filterFileTree,
  getAncestorDirs,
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
import { useAppearance } from '../utils/themeManager'
import { WriteDiagnosticsDrawer } from './write/WriteDiagnosticsDrawer'
import { WriteFigureViewer } from './write/WriteFigureViewer'
import { WriteFileTreePane } from './write/WriteFileTreePane'
import { WriteOutlinePane } from './write/WriteOutlinePane'
import { WriteSearchPane } from './write/WriteSearchPane'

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

interface WriteViewProps {
  repoId: string
  mainTex?: string
  compile?: CompileReport | null
  pdfPaneOpen?: boolean
  serverMode?: boolean
  canEdit?: boolean
  workspaceMutatedNonce?: number
  currentUser?: AuthUser | null
  jumpTarget?: WriteJumpTarget | null
  externalReloadSignal?: { file: string; nonce: number } | null
  locatePdfSignal?: number
  onLocatingPdfChange?: (locating: boolean) => void
  onActiveFileChange?: (file: string | null, line?: number | null) => void
  onUnauthorized?: () => void
  onClearJumpTarget?: () => void
  onCompiled: (report: CompileReport | null) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
  onCreateIssueFromError?: (payload: CreateIssuePayload) => Promise<void>
  onOpenThread?: (issueId: string) => void
  onWorkspaceMutated?: () => void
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
  serverMode = false,
  canEdit = true,
  workspaceMutatedNonce = 0,
  currentUser = null,
  jumpTarget,
  externalReloadSignal,
  locatePdfSignal = 0,
  onLocatingPdfChange,
  onActiveFileChange,
  onUnauthorized,
  onClearJumpTarget,
  onCompiled,
  onJumpToPdf,
  onCreateIssueFromError,
  onOpenThread,
  onWorkspaceMutated,
  onToast,
}: WriteViewProps) {
  const { lang, t } = useI18n()
  const { settings: appearance, resolvedTheme } = useAppearance()

  // Files & directory tree state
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
  const [hasSelection, setHasSelection] = useState(false)
  const [inlineAiSelection, setInlineAiSelection] = useState<WriteInlineAiSelection | null>(null)
  const [selectionBubble, setSelectionBubble] = useState<{ top: number; left: number } | null>(null)
  const [saving, setSaving] = useState<'save' | 'compile' | null>(null)
  const [softWrap, setSoftWrap] = useState(true)

  // Left pane tabs: Files | Outline | Search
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

  // Left sidebar resize/collapse (140px - 380px)
  const [treeWidth, setTreeWidth] = useState<number>(() =>
    readNum(STORAGE_TREE_W_KEY, DEFAULT_TREE_W, 140, 380),
  )
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() =>
    readBool(STORAGE_TREE_COLLAPSED_KEY, false),
  )
  const [draggingTree, setDraggingTree] = useState(false)

  // Asset management forms & modals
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

  const [deleteTarget, setDeleteTarget] = useState<{
    path: string
    isDir?: boolean
    fileCount?: number
  } | null>(null)
  const [submittingDelete, setSubmittingDelete] = useState(false)

  // Math Symbols, Live KaTeX Preview, Templates & Table Builder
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

  // Refs & CodeMirror 6 Compartments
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
  const themeCompartmentRef = useRef<Compartment>(new Compartment())
  const typographyCompartmentRef = useRef<Compartment>(new Compartment())
  const vimCompartmentRef = useRef<Compartment>(new Compartment())
  const phrasesCompartmentRef = useRef<Compartment>(new Compartment())
  const historyCompartmentRef = useRef<Compartment>(new Compartment())
  const readOnlyCompartmentRef = useRef<Compartment>(new Compartment())
  const collabCompartmentRef = useRef<Compartment>(new Compartment())
  const yjsSessionRef = useRef<YjsFileSession | null>(null)
  const yjsBoundFileRef = useRef<string | null>(null)
  const [yjsStatus, setYjsStatus] = useState<'off' | 'connecting' | 'connected' | 'disconnected'>('off')
  const loadFileSeqRef = useRef<number>(0)
  const treeSeqRef = useRef<number>(0)
  const canEditRef = useRef<boolean>(canEdit)
  canEditRef.current = canEdit
  const serverModeRef = useRef<boolean>(serverMode)
  serverModeRef.current = serverMode
  const onActiveFileChangeRef = useRef(onActiveFileChange)
  onActiveFileChangeRef.current = onActiveFileChange
  const onUnauthorizedRef = useRef(onUnauthorized)
  onUnauthorizedRef.current = onUnauthorized

  const savedContentRef = useRef<string>('')
  const pendingJumpLineRef = useRef<{ line: number; flash: boolean; silent?: boolean } | null>(null)
  const pendingSilentPeekRef = useRef<{ file: string; line: number } | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const symbolsRef = useRef<RepoSymbolsResponse>(EMPTY_SYMBOLS)
  const figureFilesRef = useRef<string[]>([])
  const activeFileRef = useRef<string | null>(null)
  activeFileRef.current = activeFile
  const cursorLineRef = useRef<number>(1)
  cursorLineRef.current = cursorLine
  figureFilesRef.current = files.figure_files ?? []

  const saveHandlerRef = useRef<(compileAfter: boolean) => Promise<void>>(async () => {})
  const locateLineHandlerRef = useRef<(targetLine?: number) => Promise<void>>(async () => {})
  const openInlineAiRef = useRef<() => void>(() => {})
  const mouseDownInEditorRef = useRef(false)
  const selectionBubbleTimerRef = useRef<number | null>(null)
  const inlineAiOpenRef = useRef(false)
  inlineAiOpenRef.current = inlineAiSelection !== null
  const previewFigureRef = useRef<string | null>(null)
  previewFigureRef.current = previewFigure

  // Persist local layout preferences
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

  // Drag resize file tree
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

  const scrollEditorToLine = useCallback(
    (lineNumber: number, flash = false, silent = false) => {
      const view = editorViewRef.current
      if (!view) return
      const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines)
      const lineInfo = view.state.doc.line(clamped)
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
        flashTimerRef.current = null
      }
      if (flash) {
        view.dispatch({ effects: flashLineEffect.of(null) })
      }
      if (silent) {
        // Silent peek: scroll viewport & highlight line WITHOUT moving editor cursor or Yjs awareness cursor
        view.dispatch({
          effects: [
            EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
            ...(flash ? [flashLineEffect.of(clamped)] : []),
          ],
        })
        try {
          yjsSessionRef.current?.awareness.setLocalStateField('cursor', null)
        } catch {
          // ignore
        }
      } else {
        view.dispatch({
          selection: { anchor: lineInfo.from },
          effects: [
            EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
            ...(flash ? [flashLineEffect.of(clamped)] : []),
          ],
        })
        view.focus()
        setCursorLine(clamped)
      }
      if (flash) {
        flashTimerRef.current = window.setTimeout(() => {
          editorViewRef.current?.dispatch({ effects: flashLineEffect.of(null) })
          flashTimerRef.current = null
        }, silent ? 1800 : 1250)
      }
    },
    [],
  )

  // Fetch LaTeX semantic symbols + custom KaTeX macros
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
      for (const m of macrosList) {
        const key = m.name.startsWith('\\') ? m.name : `\\${m.name}`
        if (!merged[key]) {
          merged[key] = `\\text{${key.slice(1)}}`
        }
      }
      setRepoMacros(merged)
    } catch {
      // keep existing symbol index silently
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

  // Fetch Document Outline
  const loadOutline = useCallback(async () => {
    setLoadingOutline(true)
    try {
      const res = await api.getRepoOutline(repoId)
      setOutlineData(res)
    } catch {
      // keep existing outline silently
    } finally {
      setLoadingOutline(false)
    }
  }, [repoId])

  useEffect(() => {
    setOutlineData(null)
    setOutlineFilter('')
    void loadOutline()
  }, [loadOutline])

  // Escape closes Rename / Delete / Conflict dialogs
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

  // Global Cmd+Shift+F / Ctrl+Shift+F -> Cross-File Global Search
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

  // Debounced cross-file search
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

  // Mount / destroy CodeMirror 6 instance once (reconfigured live via Compartments!)
  useEffect(() => {
    const host = editorHostRef.current
    if (!host) return

    const latexCompletionSource = (ctx: CompletionContext): CompletionResult | null => {
      const line = ctx.state.doc.lineAt(ctx.pos)
      const before = line.text.slice(0, ctx.pos - line.from)
      const syms = symbolsRef.current

      // 1. \cite*{}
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

      // 2. \*ref{}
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

      // 3. \includegraphics{}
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

      // 4. Custom \macro commands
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
        vimCompartmentRef.current.of(getCmVimExtension(appearance.vimMode)),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        historyCompartmentRef.current.of([history(), keymap.of(historyKeymap)]),
        readOnlyCompartmentRef.current.of(
          canEditRef.current
            ? []
            : [EditorState.readOnly.of(true), EditorView.editable.of(false)],
        ),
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
        themeCompartmentRef.current.of(getCmThemeExtension(resolvedTheme)),
        typographyCompartmentRef.current.of(
          getCmTypographyExtension(
            appearance.editorFont,
            appearance.editorFontSize,
            appearance.editorLineHeight,
          ),
        ),
        wrapCompartmentRef.current.of(EditorView.lineWrapping),
        phrasesCompartmentRef.current.of(getCmSearchPhrases(lang)),
        collabCompartmentRef.current.of([]),
        ...createLatexEditingExtensions(),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              if (canEditRef.current) {
                void saveHandlerRef.current(true)
              }
              return true
            },
          },
          {
            key: 'Mod-k',
            preventDefault: true,
            run: () => {
              openInlineAiRef.current()
              return true
            },
          },
          ...defaultKeymap,
          ...searchKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.domEventHandlers({
          mousedown(event, view) {
            if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
            if (pos === null) return false
            event.preventDefault()
            const lineNo = view.state.doc.lineAt(pos).number
            view.dispatch({ selection: { anchor: pos } })
            void locateLineHandlerRef.current(lineNo)
            return true
          },
          dblclick(event, view) {
            const target = event.target as HTMLElement | null
            const gutterEl = target?.closest('.cm-lineNumbers .cm-gutterElement')
            if (!gutterEl) return false
            const parsed = parseInt((gutterEl.textContent || '').trim(), 10)
            if (!Number.isFinite(parsed) || parsed < 1 || parsed > view.state.doc.lines) {
              return false
            }
            event.preventDefault()
            const lineInfo = view.state.doc.line(parsed)
            view.dispatch({ selection: { anchor: lineInfo.from } })
            void locateLineHandlerRef.current(parsed)
            return true
          },
        }),
        EditorView.updateListener.of((update) => {
          const docStr = update.state.doc.toString()
          if (update.docChanged) {
            const isRemoteYjs =
              update.transactions.length > 0 &&
              update.transactions.every((tr) => Boolean(tr.annotation(ySyncAnnotation)))
            if (isRemoteYjs) {
              savedContentRef.current = docStr
            } else if (!serverModeRef.current || !yjsBoundFileRef.current) {
              setDirty(docStr !== savedContentRef.current)
            }
            if (selectionBubbleTimerRef.current !== null) {
              window.clearTimeout(selectionBubbleTimerRef.current)
              selectionBubbleTimerRef.current = null
            }
            setSelectionBubble(null)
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
              setHasSelection(true)
              const selCount = countLatexWords(update.state.sliceDoc(sel.from, sel.to))
              setWordCounts((prev) =>
                prev.selected === selCount ? prev : { ...prev, selected: selCount },
              )
              if (!update.docChanged && !mouseDownInEditorRef.current) {
                if (selectionBubbleTimerRef.current !== null) {
                  window.clearTimeout(selectionBubbleTimerRef.current)
                }
                selectionBubbleTimerRef.current = window.setTimeout(() => {
                  selectionBubbleTimerRef.current = null
                  setSelectionBubble(computeBubbleCoords(update.view))
                }, 150)
              }
            } else {
              setHasSelection(false)
              setWordCounts((prev) => (prev.selected === 0 ? prev : { ...prev, selected: 0 }))
              if (selectionBubbleTimerRef.current !== null) {
                window.clearTimeout(selectionBubbleTimerRef.current)
                selectionBubbleTimerRef.current = null
              }
              setSelectionBubble(null)
            }
          }
        }),
      ],
    })

    const computeBubbleCoords = (cmView: EditorView): { top: number; left: number } | null => {
      if (!activeFileRef.current || inlineAiOpenRef.current || previewFigureRef.current) {
        return null
      }
      const sel = cmView.state.selection.main
      if (sel.from === sel.to) return null
      const trimmed = cmView.state.sliceDoc(sel.from, sel.to).trim()
      if (trimmed.length < 3) return null
      const startCoords = cmView.coordsAtPos(sel.from) ?? cmView.coordsAtPos(sel.to)
      const endCoords = cmView.coordsAtPos(sel.to) ?? startCoords
      if (!startCoords || !endCoords) return null

      const editorRect = cmView.dom.getBoundingClientRect()
      const pillW = 114
      const pillH = 30
      const gap = 8

      let top = startCoords.top - pillH - gap
      if (top < Math.max(8, editorRect.top + 4)) {
        top = Math.min(window.innerHeight - pillH - 8, endCoords.bottom + gap)
      }
      const minLeft = Math.max(8, editorRect.left + 8)
      const maxLeft = Math.max(minLeft, Math.min(window.innerWidth - pillW - 8, editorRect.right - pillW - 8))
      const left = Math.min(maxLeft, Math.max(minLeft, startCoords.left))
      return { top: Math.round(top), left: Math.round(left) }
    }

    const view = new EditorView({
      state,
      parent: host,
    })
    editorViewRef.current = view

    const handleEditorMouseDown = () => {
      mouseDownInEditorRef.current = true
      if (selectionBubbleTimerRef.current !== null) {
        window.clearTimeout(selectionBubbleTimerRef.current)
        selectionBubbleTimerRef.current = null
      }
      setSelectionBubble(null)
    }
    const handleWindowMouseUp = () => {
      if (!mouseDownInEditorRef.current) return
      mouseDownInEditorRef.current = false
      requestAnimationFrame(() => {
        if (editorViewRef.current) {
          setSelectionBubble(computeBubbleCoords(editorViewRef.current))
        }
      })
    }
    const handleEditorScroll = () => {
      if (selectionBubbleTimerRef.current !== null) {
        window.clearTimeout(selectionBubbleTimerRef.current)
        selectionBubbleTimerRef.current = null
      }
      setSelectionBubble(null)
    }

    view.dom.addEventListener('mousedown', handleEditorMouseDown)
    window.addEventListener('mouseup', handleWindowMouseUp)
    view.scrollDOM.addEventListener('scroll', handleEditorScroll, { passive: true })

    return () => {
      view.dom.removeEventListener('mousedown', handleEditorMouseDown)
      window.removeEventListener('mouseup', handleWindowMouseUp)
      view.scrollDOM.removeEventListener('scroll', handleEditorScroll)
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
        flashTimerRef.current = null
      }
      if (wordCountTimerRef.current !== null) {
        window.clearTimeout(wordCountTimerRef.current)
        wordCountTimerRef.current = null
      }
      if (selectionBubbleTimerRef.current !== null) {
        window.clearTimeout(selectionBubbleTimerRef.current)
        selectionBubbleTimerRef.current = null
      }
      view.destroy()
      editorViewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Live Compartment reconfigurations (zero cursor or edit loss!)
  useEffect(() => {
    const view = editorViewRef.current
    if (!view) return
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(
        softWrap ? EditorView.lineWrapping : [],
      ),
    })
  }, [softWrap])

  useEffect(() => {
    const view = editorViewRef.current
    if (!view) return
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(getCmThemeExtension(resolvedTheme)),
    })
  }, [resolvedTheme])

  useEffect(() => {
    const view = editorViewRef.current
    if (!view) return
    view.dispatch({
      effects: typographyCompartmentRef.current.reconfigure(
        getCmTypographyExtension(
          appearance.editorFont,
          appearance.editorFontSize,
          appearance.editorLineHeight,
        ),
      ),
    })
  }, [appearance.editorFont, appearance.editorFontSize, appearance.editorLineHeight])

  useEffect(() => {
    const view = editorViewRef.current
    if (!view) return
    view.dispatch({
      effects: vimCompartmentRef.current.reconfigure(getCmVimExtension(appearance.vimMode)),
    })
  }, [appearance.vimMode])

  useEffect(() => {
    const view = editorViewRef.current
    if (!view) return
    view.dispatch({
      effects: phrasesCompartmentRef.current.reconfigure(getCmSearchPhrases(lang)),
    })
  }, [lang])

  useEffect(() => {
    const view = editorViewRef.current
    if (!view) return
    const locked = !canEdit || (serverMode && Boolean(activeFile) && yjsStatus === 'connecting')
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(
        locked ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
      ),
    })
  }, [canEdit, serverMode, activeFile, yjsStatus])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      onActiveFileChangeRef.current?.(activeFile, activeFile ? cursorLine : null)
    }, 350)
    return () => window.clearTimeout(timer)
  }, [activeFile, cursorLine])

  // Real-time Yjs CRDT co-editing room binding in multiplayer server mode
  const currentUserId = currentUser?.id ?? null
  const currentUserName = currentUser?.display_name || currentUser?.handle || 'Me'
  const currentUserColor = currentUser?.color || '#3b82f6'

  useEffect(() => {
    const view = editorViewRef.current
    yjsBoundFileRef.current = null
    if (!serverMode || !activeFile || !currentUserId || previewFigure || !view) {
      if (yjsSessionRef.current) {
        yjsSessionRef.current.destroy()
        yjsSessionRef.current = null
      }
      if (view) {
        view.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure([]),
            historyCompartmentRef.current.reconfigure([history(), keymap.of(historyKeymap)]),
          ],
        })
      }
      setYjsStatus('off')
      return
    }

    view.dispatch({
      effects: [
        collabCompartmentRef.current.reconfigure([]),
        historyCompartmentRef.current.reconfigure([history(), keymap.of(historyKeymap)]),
      ],
    })
    if (yjsSessionRef.current) {
      yjsSessionRef.current.destroy()
      yjsSessionRef.current = null
    }

    let cancelled = false
    const session = createYjsFileSession({
      repoId,
      filePath: activeFile,
      user: {
        name: currentUserName,
        color: currentUserColor,
      },
      onStatusChange: (st) => {
        if (!cancelled) setYjsStatus(st)
      },
      onFatalClose: (code, reason) => {
        if (cancelled) return
        if (code === 4401) {
          onUnauthorizedRef.current?.()
        } else if (code === 4404) {
          onToast(
            'info',
            lang === 'en' ? 'File removed or moved' : '文件已被删除或重命名',
            reason || activeFile,
          )
        } else if (code === 4403) {
          onToast(
            'error',
            lang === 'en' ? 'Access restricted' : '编辑权限受限或已变更',
            reason || undefined,
          )
        }
      },
      onSynced: (initialText, binding) => {
        if (cancelled) return
        const curView = editorViewRef.current
        if (!curView) return
        savedContentRef.current = initialText
        setDirty(false)
        setWordCounts({ total: countLatexWords(initialText), selected: 0 })
        // CRITICAL: Never combine document replacement (`changes`) and `yCollab` attachment
        // in the same CodeMirror dispatch! Doing so causes y-codemirror.next's ViewPlugin to
        // observe the synthetic insert and push a duplicate copy of the file into Y.Text.
        curView.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure([]),
            historyCompartmentRef.current.reconfigure([]),
          ],
        })
        curView.dispatch({
          changes: { from: 0, to: curView.state.doc.length, insert: initialText },
        })
        curView.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure(
              yCollab(binding.text, binding.awareness, { undoManager: binding.undoManager }),
            ),
            historyCompartmentRef.current.reconfigure(
              canEditRef.current ? [keymap.of(yUndoManagerKeymap)] : [],
            ),
            readOnlyCompartmentRef.current.reconfigure(
              canEditRef.current
                ? []
                : [EditorState.readOnly.of(true), EditorView.editable.of(false)],
            ),
          ],
        })
        yjsBoundFileRef.current = activeFile

        const peek = pendingSilentPeekRef.current
        if (peek && peek.file === activeFile) {
          pendingSilentPeekRef.current = null
          window.requestAnimationFrame(() => {
            scrollEditorToLine(peek.line, true, true)
          })
        }
      },
    })
    yjsSessionRef.current = session

    return () => {
      cancelled = true
      yjsBoundFileRef.current = null
      if (editorViewRef.current) {
        editorViewRef.current.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure([]),
            historyCompartmentRef.current.reconfigure([history(), keymap.of(historyKeymap)]),
          ],
        })
      }
      session.destroy()
      if (yjsSessionRef.current === session) {
        yjsSessionRef.current = null
      }
    }
  }, [serverMode, repoId, activeFile, currentUserId, currentUserName, currentUserColor, previewFigure])

  // Load file into CodeMirror
  const loadFile = useCallback(
    async (path: string, targetLine?: number | null, flash = false, silent = false) => {
      const seq = ++loadFileSeqRef.current
      setLoadingFile(true)
      setFileError(null)
      setActiveFile(path)
      setPreviewFigure(null)
      try {
        const res = await api.getRepoFile(repoId, path)
        // Guard against stale async HTTP response after switching files
        if (loadFileSeqRef.current !== seq || activeFileRef.current !== path) return
        savedContentRef.current = res.content
        setDirty(false)
        setWordCounts({ total: countLatexWords(res.content), selected: 0 })
        setActiveDocMacros(extractZeroArgMacrosFromText(res.content))
        setActiveMath(null)
        const view = editorViewRef.current
        if (view) {
          // If Yjs CRDT has already synced & bound this exact file, do NOT overwrite the
          // live collaborative editor via HTTP — that would emit a full-file Yjs mutation!
          if (!(serverModeRef.current && yjsBoundFileRef.current === path)) {
            view.dispatch({
              changes: { from: 0, to: view.state.doc.length, insert: res.content },
              ...(silent ? {} : { selection: { anchor: 0 } }),
            })
          }
          const pending = pendingJumpLineRef.current
          pendingJumpLineRef.current = null
          const lineToGo = targetLine ?? pending?.line ?? null
          const shouldFlash = flash || (pending?.flash ?? false)
          const isSilent = silent || (pending?.silent ?? false)
          if (lineToGo && lineToGo > 0) {
            scrollEditorToLine(lineToGo, shouldFlash, isSilent)
          } else if (!isSilent) {
            setCursorLine(1)
          }
        }
      } catch (err) {
        if (loadFileSeqRef.current !== seq) return
        setFileError(err instanceof Error ? err.message : 'Failed to load file')
      } finally {
        if (loadFileSeqRef.current === seq) {
          setLoadingFile(false)
        }
      }
    },
    [repoId, scrollEditorToLine],
  )

  const refreshFileTree = useCallback(
    async (selectInitial = false) => {
      const seq = ++treeSeqRef.current
      setLoadingTree(true)
      try {
        const res = await api.listRepoFiles(repoId)
        if (treeSeqRef.current !== seq) return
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
        if (treeSeqRef.current !== seq) return
        onToast(
          'error',
          lang === 'en' ? 'Failed to list files' : '读取仓库文件列表失败',
          err instanceof Error ? err.message : undefined,
        )
      } finally {
        if (treeSeqRef.current === seq) {
          setLoadingTree(false)
        }
      }
    },
    [jumpTarget, lang, loadFile, mainTex, onClearJumpTarget, onToast, repoId],
  )

  // Refresh file tree when teammates upload/rename/delete files over workspace WebSocket
  useEffect(() => {
    if (workspaceMutatedNonce <= 0) return
    void refreshFileTree(false)
  }, [workspaceMutatedNonce, refreshFileTree])

  const handleOpenInlineAi = useCallback(() => {
    const view = editorViewRef.current
    const file = activeFileRef.current
    if (!view || !file) return
    const { state } = view
    const sel = state.selection.main
    const startLineObj = state.doc.lineAt(sel.from)
    const endPos = sel.to > sel.from ? Math.max(sel.from, sel.to - 1) : sel.to
    const endLineObj = state.doc.lineAt(endPos)
    const selectedText =
      sel.to > sel.from
        ? state.sliceDoc(sel.from, sel.to)
        : startLineObj.text
    setSymbolPopoverOpen(false)
    setEnvMenuOpen(false)
    setSelectionBubble(null)
    setInlineAiSelection({
      file,
      lineStart: startLineObj.number,
      lineEnd: endLineObj.number,
      text: selectedText,
    })
  }, [])
  openInlineAiRef.current = handleOpenInlineAi

  // Hide floating selection pill when modal opens, file switches, figure previews, or Esc pressed
  useEffect(() => {
    setSelectionBubble(null)
  }, [activeFile, previewFigure, inlineAiSelection])

  useEffect(() => {
    if (!selectionBubble) return
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectionBubble(null)
      }
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [selectionBubble])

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

  // Handle external PDF -> Editor or Silent Collaborator Peek jump target
  useEffect(() => {
    if (!jumpTarget) return
    const isSilent = Boolean(jumpTarget.silent)
    if (jumpTarget.file === activeFileRef.current && editorViewRef.current && !loadingFile) {
      setPreviewFigure(null)
      scrollEditorToLine(jumpTarget.line, true, isSilent)
      onClearJumpTarget?.()
      return
    }
    if (isSilent) {
      pendingSilentPeekRef.current = { file: jumpTarget.file, line: jumpTarget.line }
    }
    pendingJumpLineRef.current = { line: jumpTarget.line, flash: true, silent: isSilent }
    void loadFile(jumpTarget.file, jumpTarget.line, true, isSilent).then(() => {
      onClearJumpTarget?.()
    })
  }, [jumpTarget, loadFile, loadingFile, onClearJumpTarget, scrollEditorToLine])

  // Reload active file when restored externally (HistoryModal)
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
      if (!canEditRef.current) return
      const file = activeFileRef.current
      const view = editorViewRef.current
      if (!file || !view) return
      const content = view.state.doc.toString()
      setSaving(compileAfter ? 'compile' : 'save')
      try {
        const res = await api.saveRepoFile(repoId, file, content, compileAfter)
        if (activeFileRef.current === file) {
          savedContentRef.current = content
          setDirty(false)
        }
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
            onToast('success', lang === 'en' ? `Saved ${file}` : `已保存 ${file}`)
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

  const handleLocateLineInPdf = useCallback(
    async (targetLine?: number) => {
      const file = activeFileRef.current
      if (!file) return
      const line = targetLine ?? cursorLineRef.current
      onLocatingPdfChange?.(true)
      try {
        const ctx = await api.getFileContext(repoId, file, line, line, 4)
        const boxes = ctx.highlight_boxes ?? []
        onJumpToPdf(boxes[0]?.page ?? ctx.estimated_page ?? null, {
          openPane: true,
          label: `${file}:${line}`,
          highlightBoxes: boxes,
        })
      } catch (err) {
        onToast(
          'error',
          lang === 'en' ? 'Could not locate line in PDF' : '无法在 PDF 中定位该行',
          err instanceof Error ? err.message : undefined,
        )
      } finally {
        onLocatingPdfChange?.(false)
      }
    },
    [lang, onJumpToPdf, onLocatingPdfChange, onToast, repoId],
  )

  locateLineHandlerRef.current = handleLocateLineInPdf

  useEffect(() => {
    if (locatePdfSignal > 0) {
      void locateLineHandlerRef.current()
    }
  }, [locatePdfSignal])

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
      onToast('success', lang === 'en' ? `Created ${path}` : `已新建文件 ${path}`)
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

  // Directory tree derived state & helpers
  const preferredFiguresDir = useMemo(() => {
    const first = files.figure_files?.[0]
    if (first && first.includes('/')) {
      return first.split('/')[0]
    }
    return 'figures'
  }, [files.figure_files])

  const fullFileTree = useMemo(() => buildFileTree(files), [files])
  const allDirPaths = useMemo(() => collectAllDirPaths(fullFileTree), [fullFileTree])
  const { nodes: visibleFileTree, expandedDirs: filterExpandedDirs } = useMemo(
    () => filterFileTree(fullFileTree, fileFilter),
    [fullFileTree, fileFilter],
  )
  const allDirsExpanded =
    allDirPaths.length > 0 && allDirPaths.every((p) => expandedDirs.has(p))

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
          setUploadConflict({ files: fileList, directory, detail: err.detail })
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

      if (previewFigure === res.old_path) setPreviewFigure(res.new_path)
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
        lang === 'en' ? `Renamed to ${res.new_path}` : `已重命名为 ${res.new_path}`,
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
    const targetPath = target.path
    const isDir = Boolean(target.isDir)
    setSubmittingDelete(true)
    try {
      await api.deleteRepoFile(repoId, targetPath, isDir)
      setDeleteTarget(null)
      const matchesDeleted = (p: string | null) =>
        Boolean(p && (p === targetPath || (isDir && p.startsWith(`${targetPath}/`))))
      if (matchesDeleted(previewFigure)) setPreviewFigure(null)
      if (matchesDeleted(activeFileRef.current)) {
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
        isDir
          ? lang === 'en'
            ? `Deleted folder ${targetPath}/`
            : `已删除文件夹 ${targetPath}/`
          : lang === 'en'
            ? `Deleted ${targetPath}`
            : `已删除文件 ${targetPath}`,
      )
    } catch (err) {
      onToast(
        'error',
        lang === 'en' ? 'Delete failed' : '删除失败',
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

  // Normalize compile diagnostics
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
      {/* Left Sidebar (Files | Outline | Search) */}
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
              <WriteOutlinePane
                outlineData={outlineData}
                filteredItems={filteredOutlineItems}
                activeOutlineId={activeOutlineId}
                loadingOutline={loadingOutline}
                outlineFilter={outlineFilter}
                includeFloats={outlineIncludeFloats}
                onFilterChange={setOutlineFilter}
                onToggleIncludeFloats={() => setOutlineIncludeFloats((v) => !v)}
                onRefresh={() => void loadOutline()}
                onClickItem={handleOutlineItemClick}
                onLocateInPdf={(file, line) => void handleLocateFileLineInPdf(file, line)}
              />
            ) : leftTab === 'search' ? (
              <WriteSearchPane
                searchInputRef={searchInputRef}
                searchQuery={searchQuery}
                caseSensitive={searchCaseSensitive}
                regex={searchRegex}
                loading={searchLoading}
                error={searchError}
                result={searchResult}
                collapsedFiles={collapsedSearchFiles}
                onQueryChange={setSearchQuery}
                onToggleCaseSensitive={() => setSearchCaseSensitive((v) => !v)}
                onToggleRegex={() => setSearchRegex((v) => !v)}
                onToggleFileCollapsed={(file) =>
                  setCollapsedSearchFiles((prev) => ({ ...prev, [file]: !prev[file] }))
                }
                onJumpToMatch={jumpToFileAndLine}
              />
            ) : (
              <WriteFileTreePane
                canEdit={canEdit}
                visibleFileTree={visibleFileTree}
                allDirPaths={allDirPaths}
                allDirsExpanded={allDirsExpanded}
                expandedDirs={expandedDirs}
                filterExpandedDirs={filterExpandedDirs}
                fileFilter={fileFilter}
                activeFile={activeFile}
                previewFigure={previewFigure}
                mainTex={mainTex}
                copiedFigure={copiedFigure}
                loadingTree={loadingTree}
                uploading={uploading}
                isDragOverTree={isDragOverTree}
                dropTargetDir={dropTargetDir}
                creatingFile={creatingFile}
                newFilePath={newFilePath}
                submittingCreate={submittingCreate}
                creatingFolder={creatingFolder}
                newFolderPath={newFolderPath}
                submittingFolder={submittingFolder}
                onFileFilterChange={setFileFilter}
                onToggleDir={toggleDirExpanded}
                onToggleAllDirs={handleToggleAllDirs}
                onRefreshTree={() => void refreshFileTree(false)}
                onTriggerUploadInto={triggerUploadInto}
                onToggleCreateFile={() => {
                  setCreatingFile((v) => !v)
                  setCreatingFolder(false)
                  if (!creatingFile) setNewFilePath('')
                }}
                onNewFilePathChange={setNewFilePath}
                onCancelCreateFile={() => {
                  setCreatingFile(false)
                  setNewFilePath('')
                }}
                onSubmitCreateFile={handleCreateFile}
                onToggleCreateFolder={() => {
                  setCreatingFolder((v) => !v)
                  setCreatingFile(false)
                  if (!creatingFolder) setNewFolderPath('')
                }}
                onNewFolderPathChange={setNewFolderPath}
                onCancelCreateFolder={() => {
                  setCreatingFolder(false)
                  setNewFolderPath('')
                }}
                onSubmitCreateFolder={handleCreateFolder}
                onOpenNewFileInDir={openNewFileInDir}
                onOpenNewSubfolderInDir={openNewSubfolderInDir}
                onSetDropTargetDir={setDropTargetDir}
                onSelectFile={handleSelectFile}
                onSelectFigure={setPreviewFigure}
                onInsertFigure={handleInsertIncludeGraphics}
                onCopyFigure={(fig) => void handleCopyIncludeGraphics(fig)}
                onOpenRename={openRenameDialog}
                onOpenDelete={(path) => setDeleteTarget({ path, isDir: false })}
                onOpenDeleteFolder={(path, fileCount) =>
                  setDeleteTarget({ path, isDir: true, fileCount })
                }
              />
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

      {/* Right Column: Full Figure Viewer OR CodeMirror 6 Editor */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {previewFigure && (
          <WriteFigureViewer
            repoId={repoId}
            figurePath={previewFigure}
            treeCollapsed={treeCollapsed}
            copiedFigure={copiedFigure}
            onExpandTree={() => setTreeCollapsed(false)}
            onBackToSource={() => setPreviewFigure(null)}
            onCopyInclude={(fig) => void handleCopyIncludeGraphics(fig)}
          />
        )}

        {/* Compact Editor Header Toolbar */}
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
                {!canEdit && (
                  <span
                    data-write-readonly="true"
                    className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 text-[10px] font-semibold text-sky-300"
                  >
                    {lang === 'en' ? 'Read-only reviewer' : '只读审阅'}
                  </span>
                )}
                {serverMode && yjsStatus !== 'off' && (
                  <span
                    data-yjs-status={yjsStatus}
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      yjsStatus === 'connected'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : yjsStatus === 'disconnected'
                          ? 'bg-red-500/15 text-red-300'
                          : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        yjsStatus === 'connected'
                          ? 'bg-emerald-400'
                          : yjsStatus === 'disconnected'
                            ? 'bg-red-400'
                            : 'animate-pulse bg-amber-400'
                      }`}
                    />
                    {yjsStatus === 'connected'
                      ? lang === 'en'
                        ? 'Live Sync'
                        : '实时协同'
                      : yjsStatus === 'disconnected'
                        ? lang === 'en'
                          ? 'Disconnected · Reconnecting'
                          : '已断开 · 重连中'
                        : lang === 'en'
                          ? 'Syncing...'
                          : '连接中...'}
                  </span>
                )}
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

            {canEdit && (
              <>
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
              </>
            )}
          </div>
        </div>

        {/* Compact Formatting Micro-Bar */}
        <div
          data-write-format-bar="true"
          className={
            previewFigure || !canEdit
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
                  className="z-[400] w-44 overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22] p-1 shadow-xl"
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

            <span className="mx-1 h-4 w-px shrink-0 bg-[#262c36]" />

            <button
              type="button"
              data-write-ask-ai-btn="true"
              disabled={!activeFile || !hasSelection}
              onClick={handleOpenInlineAi}
              title={t('write.fmtAskAiTip')}
              className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-sky-500/35 bg-sky-500/12 px-2 font-medium text-sky-200 transition enabled:hover:bg-sky-500/22 disabled:cursor-not-allowed disabled:border-transparent disabled:bg-transparent disabled:text-[#6e7681] disabled:opacity-55"
            >
              <Sparkles className="h-3 w-3 text-sky-400" />
              <span>{t('write.fmtAskAi')}</span>
              <span className="font-mono text-[9.5px] opacity-75">⌘K</span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 border-l border-[#262c36] pl-2">
            {appearance.vimMode && (
              <span
                data-write-vim-badge="true"
                className="shrink-0 whitespace-nowrap rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-amber-300"
              >
                VIM
              </span>
            )}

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

        {/* CodeMirror 6 Host (kept mounted while previewing figures to preserve edits & cursor) */}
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

        {/* Live KaTeX Math Preview Bar */}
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
          <WriteDiagnosticsDrawer
            compile={compile}
            diagnostics={diagnostics}
            errorCount={diagErrorCount}
            warningCount={diagWarningCount}
            expanded={diagExpanded}
            canAskAgent={Boolean(onCreateIssueFromError)}
            sendingKey={sendingDiagKey}
            sentKeys={sentDiagKeys}
            onToggleExpanded={() => setDiagExpanded((v) => !v)}
            onJumpToLine={jumpToFileAndLine}
            onAskAgentFix={(diag, key) => void handleAskAgentFixDiagnostic(diag, key)}
          />
        )}
      </div>

      {/* Rename / Move File Modal */}
      {renameTarget && (
        <div
          data-write-rename-modal="true"
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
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
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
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
              <p>
                {deleteTarget.isDir
                  ? deleteTarget.fileCount && deleteTarget.fileCount > 0
                    ? lang === 'en'
                      ? `Delete this folder and all ${deleteTarget.fileCount} file(s) inside? This cannot be undone.`
                      : `确认删除该文件夹及其中的 ${deleteTarget.fileCount} 个文件？此操作不可撤销。`
                    : lang === 'en'
                      ? 'Delete this empty folder?'
                      : '确认删除这个空文件夹？'
                  : t('write.deleteConfirmDesc')}
              </p>
              <div className="rounded border border-red-500/30 bg-[#0d1117] px-3 py-2 font-mono text-red-200">
                {deleteTarget.path}
                {deleteTarget.isDir ? '/' : ''}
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
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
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
      {/* Cursor/Notion-style Floating Selection Pill (✨ 问 AI ⌘K) */}
      {selectionBubble &&
        !inlineAiSelection &&
        !previewFigure &&
        typeof document !== 'undefined' &&
        createPortal(
          <button
            type="button"
            data-write-selection-bubble="true"
            style={{
              position: 'fixed',
              top: `${selectionBubble.top}px`,
              left: `${selectionBubble.left}px`,
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setSelectionBubble(null)
              handleOpenInlineAi()
            }}
            className="z-[380] inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-primary)] shadow-lg transition hover:border-sky-500/55 hover:bg-[var(--po-bg-hover)]"
          >
            <Sparkles className="h-3 w-3 shrink-0 text-sky-400" />
            <span>{t('write.fmtAskAi')}</span>
            <kbd className="rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-1 py-0.2 font-mono text-[9.5px] font-normal text-[var(--po-text-muted)]">
              ⌘K
            </kbd>
          </button>,
          document.body,
        )}

      {/* Inline ⌘K Quick AI Prompt Modal */}
      <WriteInlineAiModal
        open={inlineAiSelection !== null}
        repoId={repoId}
        selection={inlineAiSelection}
        onClose={() => setInlineAiSelection(null)}
        onOpenThread={onOpenThread}
        onWorkspaceMutated={onWorkspaceMutated}
        onToast={onToast}
      />
    </div>
  )
}
