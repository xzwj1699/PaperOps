import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  FolderOpen,
  ListTree,
  Loader2,
  PanelLeftClose,
  Search,
  Upload,
} from 'lucide-react'
import { api, ApiError } from '../api/client'
import { CitationLookupModal } from '../components/CitationLookupModal'
import { LiveMathBar } from '../components/LiveMathBar'
import { TableBuilderModal } from '../components/TableBuilderModal'
import {
  WriteInlineAiModal,
  type WriteInlineAiSelection,
} from '../components/WriteInlineAiModal'
import type { ToastAction } from '../components/Toast'
import { useI18n } from '../i18n'
import type { YjsFileSession } from '../utils/yjsClient'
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
  insertLatexEnvironment,
  toggleLatexComment,
  wrapSelection,
  type LatexTemplateEnv,
} from '../utils/latexCmExtensions'
import {
  countLatexWords,
  extractZeroArgMacrosFromText,
  type ExtractedMath,
} from '../utils/latexEditorUtils'
import type { LatexSymbolItem } from '../utils/latexSymbols'
import { useAppearance } from '../utils/themeManager'
import {
  EMPTY_SYMBOLS,
  computeSelectionBubbleCoords,
  createWriteEditorState,
  flashLineEffect,
} from './write/cmSetup'
import { useWriteYjsCollab } from './write/useWriteYjsCollab'
import { WriteDiagnosticsDrawer } from './write/WriteDiagnosticsDrawer'
import { WriteEditorToolbar } from './write/WriteEditorToolbar'
import { WriteFigureViewer } from './write/WriteFigureViewer'
import { WriteFileTreePane } from './write/WriteFileTreePane'
import { WriteModals } from './write/WriteModals'
import { WriteOutlinePane } from './write/WriteOutlinePane'
import { WriteSearchPane } from './write/WriteSearchPane'

const STORAGE_TREE_W_KEY = 'paperops_write_tree_w'
const STORAGE_TREE_COLLAPSED_KEY = 'paperops_write_tree_collapsed'
const STORAGE_MATH_PREVIEW_KEY = 'paperops.live_math_preview'
const STORAGE_AUTOCOMPILE_KEY = 'paperops.write_auto_compile'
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

interface WriteViewProps {
  repoId: string
  mainTex?: string
  bibFile?: string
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
  bibFile,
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
  const [autoCompile, setAutoCompile] = useState<boolean>(() =>
    readBool(STORAGE_AUTOCOMPILE_KEY, false),
  )
  const [citationModalOpen, setCitationModalOpen] = useState(false)
  const [proseChecking, setProseChecking] = useState(false)
  const [proseOpen, setProseOpen] = useState(false)
  const [proseFindings, setProseFindings] = useState<
    import('../types').ProseCheckFinding[] | null
  >(null)

  useEffect(() => {
    setProseFindings(null)
    setProseOpen(false)
  }, [repoId, activeFile])

  const handleRunProseCheck = async () => {
    if (!activeFile || !activeFile.toLowerCase().endsWith('.tex')) return
    setProseChecking(true)
    try {
      const res = await api.getProseCheck(repoId, activeFile)
      setProseFindings(res.findings)
      setProseOpen(true)
      if (res.count === 0) {
        onToast?.(
          'success',
          lang === 'en'
            ? `No prose/typo issues in ${activeFile}`
            : `${activeFile} 未发现英文拼写或重复词问题`,
        )
      }
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Prose check failed' : '英文纠错检查失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setProseChecking(false)
    }
  }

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
  const pasteImageHandlerRef = useRef<(file: File) => Promise<void>>(async () => {})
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

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_AUTOCOMPILE_KEY, autoCompile ? '1' : '0')
    } catch {
      // ignore
    }
  }, [autoCompile])

  // Auto-compile on 2.5s editing pause when enabled
  useEffect(() => {
    if (!autoCompile || !dirty || !canEdit || !activeFile || saving !== null) return
    const timer = window.setTimeout(() => {
      void saveHandlerRef.current(true)
    }, 2500)
    return () => window.clearTimeout(timer)
  }, [autoCompile, dirty, canEdit, activeFile, saving, cursorLine])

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

    const state = createWriteEditorState({
      appearance,
      resolvedTheme,
      lang,
      compartments: {
        wrap: wrapCompartmentRef.current,
        theme: themeCompartmentRef.current,
        typography: typographyCompartmentRef.current,
        vim: vimCompartmentRef.current,
        phrases: phrasesCompartmentRef.current,
        history: historyCompartmentRef.current,
        readOnly: readOnlyCompartmentRef.current,
        collab: collabCompartmentRef.current,
      },
      symbolsRef,
      figureFilesRef,
      canEditRef,
      serverModeRef,
      yjsBoundFileRef,
      savedContentRef,
      saveHandlerRef,
      locateLineHandlerRef,
      openInlineAiRef,
      pasteImageHandlerRef,
      mouseDownInEditorRef,
      selectionBubbleTimerRef,
      wordCountTimerRef,
      activeFileRef,
      inlineAiOpenRef,
      previewFigureRef,
      setDirty,
      setCursorLine,
      setHasSelection,
      setActiveMath,
      setWordCounts,
      setActiveDocMacros,
      setSelectionBubble,
    })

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
          setSelectionBubble(
            computeSelectionBubbleCoords(
              editorViewRef.current,
              activeFileRef,
              inlineAiOpenRef,
              previewFigureRef,
            ),
          )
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
  useWriteYjsCollab({
    serverMode,
    repoId,
    activeFile,
    currentUser,
    previewFigure,
    lang,
    editorViewRef,
    collabCompartmentRef,
    historyCompartmentRef,
    readOnlyCompartmentRef,
    yjsSessionRef,
    yjsBoundFileRef,
    savedContentRef,
    canEditRef,
    pendingSilentPeekRef,
    onUnauthorizedRef,
    setYjsStatus,
    setDirty,
    setWordCounts,
    scrollEditorToLine,
    onToast,
  })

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

  const handlePasteImage = useCallback(
    async (rawFile: File) => {
      if (!canEditRef.current) return
      const mimeExt = (rawFile.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase()
      const ext = mimeExt === 'jpeg' ? 'jpg' : mimeExt || 'png'
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      const renamed = new File([rawFile], `paste-${stamp}.${ext}`, {
        type: rawFile.type || 'image/png',
      })
      const firstFig = figureFilesRef.current[0]
      const targetDir = firstFig && firstFig.includes('/') ? firstFig.split('/')[0] : 'figures'
      try {
        const res = await api.uploadRepoFiles(repoId, [renamed], targetDir, false)
        const item = res.uploaded?.[0]
        if (item?.path) {
          const snippet =
            item.snippet || `\\includegraphics[width=\\linewidth]{${item.path}}`
          insertTextAtCursor(snippet)
          await refreshFileTree(false)
          void loadSymbols()
          onToast(
            'success',
            lang === 'en' ? `Pasted image -> ${item.path}` : `已自动保存截图并插入 ${item.path}`,
          )
        }
      } catch (err) {
        onToast(
          'error',
          lang === 'en' ? 'Failed to paste image' : '粘贴图片上传失败',
          err instanceof Error ? err.message : undefined,
        )
      }
    },
    [insertTextAtCursor, lang, loadSymbols, onToast, refreshFileTree, repoId],
  )
  pasteImageHandlerRef.current = handlePasteImage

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

        <WriteEditorToolbar
          hidden={Boolean(previewFigure)}
          treeCollapsed={treeCollapsed}
          activeFile={activeFile}
          cursorLine={cursorLine}
          canEdit={canEdit}
          serverMode={serverMode}
          yjsStatus={yjsStatus}
          dirty={dirty}
          softWrap={softWrap}
          autoCompile={autoCompile}
          saving={saving}
          hasSelection={hasSelection}
          vimMode={appearance.vimMode}
          wordCounts={wordCounts}
          mathPreviewEnabled={mathPreviewEnabled}
          symbolPopoverOpen={symbolPopoverOpen}
          envMenuOpen={envMenuOpen}
          envMenuCoords={envMenuCoords}
          symbolsBtnRef={symbolsBtnRef}
          envBtnRef={envBtnRef}
          envMenuRef={envMenuRef}
          onExpandTree={() => setTreeCollapsed(false)}
          onToggleSoftWrap={() => setSoftWrap((w) => !w)}
          onToggleAutoCompile={() => setAutoCompile((v) => !v)}
          onSave={(compileAfter) => void handleSave(compileAfter)}
          onWrapSelection={(prefix, suffix) => {
            if (editorViewRef.current) wrapSelection(editorViewRef.current, prefix, suffix)
          }}
          onToggleComment={() => {
            if (editorViewRef.current) toggleLatexComment(editorViewRef.current)
          }}
          onToggleSymbolPopover={() => {
            setSymbolPopoverOpen((v) => !v)
            setEnvMenuOpen(false)
          }}
          onCloseSymbolPopover={() => setSymbolPopoverOpen(false)}
          onSelectMathSymbol={handleInsertMathSymbol}
          onToggleEnvMenu={() => {
            setEnvMenuOpen((v) => !v)
            setSymbolPopoverOpen(false)
          }}
          onSelectEnvTemplate={handleInsertEnvTemplate}
          onOpenTableModal={() => {
            setSymbolPopoverOpen(false)
            setEnvMenuOpen(false)
            setTableModalOpen(true)
          }}
          onOpenCitationModal={() => {
            setSymbolPopoverOpen(false)
            setEnvMenuOpen(false)
            setCitationModalOpen(true)
          }}
          onRunProseCheck={() => void handleRunProseCheck()}
          proseChecking={proseChecking}
          proseCount={proseFindings ? proseFindings.length : null}
          onOpenInlineAi={handleOpenInlineAi}
          onToggleMathPreview={() => setMathPreviewEnabled((v) => !v)}
        />

        {/* Collapsible Live Prose / Typo Findings Strip */}
        {!previewFigure && proseOpen && proseFindings && proseFindings.length > 0 && (
          <div
            data-write-prose-strip="true"
            className="max-h-36 shrink-0 overflow-y-auto border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px]"
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-semibold text-amber-700 dark:text-amber-300">
                {lang === 'en'
                  ? `Prose Check (${proseFindings.length} item${proseFindings.length > 1 ? 's' : ''} in ${activeFile})`
                  : `英文纠错（${activeFile} 共发现 ${proseFindings.length} 处）`}
              </span>
              <button
                type="button"
                onClick={() => setProseOpen(false)}
                className="rounded px-1.5 py-0.5 text-[10px] text-[var(--po-text-muted)] hover:bg-black/10"
              >
                {lang === 'en' ? 'Dismiss' : '收起'}
              </button>
            </div>
            <div className="space-y-1">
              {proseFindings.slice(0, 20).map((f, idx) => (
                <button
                  key={`${f.file}:${f.line_start}:${idx}`}
                  type="button"
                  onClick={() => scrollEditorToLine(f.line_start, true)}
                  className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left transition hover:bg-amber-500/15"
                >
                  <span className="truncate text-[var(--po-text-primary)]">
                    <span className="mr-1.5 font-mono text-[10px] text-amber-700 dark:text-amber-300">
                      L{f.line_start}
                    </span>
                    {f.title}
                  </span>
                  {f.suggestion && (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
                      → {f.suggestion}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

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

      <WriteModals
        renameTarget={renameTarget}
        renameNewPath={renameNewPath}
        renameUpdateRefs={renameUpdateRefs}
        submittingRename={submittingRename}
        onRenamePathChange={setRenameNewPath}
        onRenameUpdateRefsChange={setRenameUpdateRefs}
        onCloseRename={() => setRenameTarget(null)}
        onSubmitRename={handleSubmitRename}
        deleteTarget={deleteTarget}
        submittingDelete={submittingDelete}
        onCloseDelete={() => setDeleteTarget(null)}
        onConfirmDelete={() => void handleConfirmDelete()}
        uploadConflict={uploadConflict}
        uploading={uploading}
        onCloseUploadConflict={() => setUploadConflict(null)}
        onConfirmUploadOverwrite={(conflictFiles, directory) =>
          void performUpload(conflictFiles, directory, true)
        }
        selectionBubble={selectionBubble}
        showSelectionBubble={!inlineAiSelection && !previewFigure}
        onClickSelectionBubble={() => {
          setSelectionBubble(null)
          handleOpenInlineAi()
        }}
      />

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

      {/* Quick arXiv / DOI / DBLP Citation Lookup Modal */}
      <CitationLookupModal
        open={citationModalOpen}
        repoId={repoId}
        bibFiles={files.bib_files}
        defaultBibFile={bibFile}
        onClose={() => setCitationModalOpen(false)}
        onInserted={(snippet, key, targetBib, duplicate) => {
          insertTextAtCursor(snippet)
          void refreshFileTree(false)
          void loadSymbols()
          onToast(
            'success',
            duplicate
              ? lang === 'en'
                ? `Inserted ${snippet} (already in ${targetBib})`
                : `已插入 ${snippet}（${key} 已存在于 ${targetBib}）`
              : lang === 'en'
                ? `Added ${key} to ${targetBib} & inserted ${snippet}`
                : `已写入 ${targetBib} 并插入 ${snippet}`,
          )
        }}
        onToast={onToast}
      />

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
