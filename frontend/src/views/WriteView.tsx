import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { Compartment, EditorState } from '@codemirror/state'
import {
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
  ArrowLeft,
  BookMarked,
  Check,
  Copy,
  ExternalLink,
  FileCode2,
  FileImage,
  FilePlus,
  FileSearch,
  FileText,
  FolderOpen,
  Hammer,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Save,
  WrapText,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type {
  CompileReport,
  HighlightBox,
  RepoFilesResponse,
  WriteJumpTarget,
} from '../types'
import { copyToClipboard } from '../utils/clipboard'

const STORAGE_TREE_W_KEY = 'paperops_write_tree_w'
const STORAGE_TREE_COLLAPSED_KEY = 'paperops_write_tree_collapsed'
const DEFAULT_TREE_W = 220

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
  jumpTarget?: WriteJumpTarget | null
  onClearJumpTarget?: () => void
  onCompiled: (report: CompileReport | null) => void
  onJumpToPdf: (
    page: number | null | undefined,
    opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
  ) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

export function WriteView({
  repoId,
  mainTex,
  jumpTarget,
  onClearJumpTarget,
  onCompiled,
  onJumpToPdf,
  onToast,
}: WriteViewProps) {
  const { lang, t } = useI18n()

  const [files, setFiles] = useState<RepoFilesResponse>({
    tex_files: [],
    bib_files: [],
    other_files: [],
    figure_files: [],
  })
  const [loadingTree, setLoadingTree] = useState(false)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [loadingFile, setLoadingFile] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [cursorLine, setCursorLine] = useState(1)
  const [saving, setSaving] = useState<'save' | 'compile' | null>(null)
  const [locatingPdf, setLocatingPdf] = useState(false)
  const [softWrap, setSoftWrap] = useState(true)

  // File tree resize/collapse (140px - 380px)
  const [treeWidth, setTreeWidth] = useState<number>(() =>
    readNum(STORAGE_TREE_W_KEY, DEFAULT_TREE_W, 140, 380),
  )
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() =>
    readBool(STORAGE_TREE_COLLAPSED_KEY, false),
  )
  const [draggingTree, setDraggingTree] = useState(false)

  // Inline create file state
  const [creatingFile, setCreatingFile] = useState(false)
  const [newFilePath, setNewFilePath] = useState('')
  const [submittingCreate, setSubmittingCreate] = useState(false)

  // Read-only figure preview
  const [previewFigure, setPreviewFigure] = useState<string | null>(null)
  const [copiedFigure, setCopiedFigure] = useState<string | null>(null)

  // Layout & CodeMirror refs
  const writeContainerRef = useRef<HTMLDivElement | null>(null)
  const editorHostRef = useRef<HTMLDivElement | null>(null)
  const editorViewRef = useRef<EditorView | null>(null)
  const wrapCompartmentRef = useRef<Compartment>(new Compartment())
  const savedContentRef = useRef<string>('')
  const pendingJumpLineRef = useRef<number | null>(null)
  const activeFileRef = useRef<string | null>(null)
  activeFileRef.current = activeFile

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

  const scrollEditorToLine = useCallback((lineNumber: number) => {
    const view = editorViewRef.current
    if (!view) return
    const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines)
    const lineInfo = view.state.doc.line(clamped)
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    })
    view.focus()
    setCursorLine(clamped)
  }, [])

  // Mount / destroy CodeMirror 6 instance once
  useEffect(() => {
    const host = editorHostRef.current
    if (!host) return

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
        StreamLanguage.define(stex),
        oneDark,
        GITHUB_DARK_CM_THEME,
        wrapCompartmentRef.current.of(EditorView.lineWrapping),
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
          if (update.docChanged) {
            setDirty(update.state.doc.toString() !== savedContentRef.current)
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head
            const ln = update.state.doc.lineAt(head).number
            setCursorLine(ln)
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
    async (path: string, targetLine?: number | null) => {
      setLoadingFile(true)
      setFileError(null)
      setActiveFile(path)
      setPreviewFigure(null)
      try {
        const res = await api.getRepoFile(repoId, path)
        savedContentRef.current = res.content
        setDirty(false)
        const view = editorViewRef.current
        if (view) {
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: res.content },
            selection: { anchor: 0 },
          })
          const lineToGo = targetLine ?? pendingJumpLineRef.current
          pendingJumpLineRef.current = null
          if (lineToGo && lineToGo > 0) {
            scrollEditorToLine(lineToGo)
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
        setFiles({
          tex_files: res.tex_files ?? [],
          bib_files: res.bib_files ?? [],
          other_files: res.other_files ?? [],
          figure_files: res.figure_files ?? [],
        })
        if (selectInitial) {
          const initial = jumpTarget?.file ?? pickInitialFile(res, mainTex)
          if (initial) {
            await loadFile(initial, jumpTarget?.line ?? null)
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

  // Reload tree on repo change
  useEffect(() => {
    setActiveFile(null)
    setDirty(false)
    setFileError(null)
    setPreviewFigure(null)
    savedContentRef.current = ''
    if (editorViewRef.current) {
      editorViewRef.current.dispatch({
        changes: { from: 0, to: editorViewRef.current.state.doc.length, insert: '' },
      })
    }
    void refreshFileTree(!jumpTarget)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId])

  // Handle external PDF -> Editor jump target
  useEffect(() => {
    if (!jumpTarget) return
    if (jumpTarget.file === activeFileRef.current && editorViewRef.current && !loadingFile) {
      scrollEditorToLine(jumpTarget.line)
      onClearJumpTarget?.()
      return
    }
    pendingJumpLineRef.current = jumpTarget.line
    void loadFile(jumpTarget.file, jumpTarget.line).then(() => {
      onClearJumpTarget?.()
    })
  }, [jumpTarget, loadFile, loadingFile, onClearJumpTarget, scrollEditorToLine])

  const handleSelectFile = (path: string) => {
    if (path === activeFile) {
      setPreviewFigure(null)
      return
    }
    if (dirty && !window.confirm(t('write.discardConfirm'))) return
    void loadFile(path, null)
  }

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
    [lang, onCompiled, onToast, repoId],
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
            className="flex shrink-0 flex-col border-r border-[#262c36] bg-[#0f141c]"
          >
            <div className="flex items-center justify-between border-b border-[#262c36] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#e6edf3]">
                <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                <span>{t('write.filesTitle')}</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCreatingFile((v) => !v)}
                  title={t('write.newFile')}
                  className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                >
                  <FilePlus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={loadingTree}
                  onClick={() => void refreshFileTree(false)}
                  title={t('topbar.refresh')}
                  className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingTree ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setTreeCollapsed(true)}
                  title={t('write.collapseTree')}
                  className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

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

            {/* Grouped File Lists */}
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2 text-[11px]">
              {/* .tex files */}
              <div>
                <div className="mb-1 px-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6e7681]">
                  {t('write.groupTex')} ({files.tex_files.length})
                </div>
                <div className="space-y-0.5">
                  {files.tex_files.map((f) => {
                    const active = activeFile === f
                    return (
                      <button
                        key={f}
                        type="button"
                        data-write-file={f}
                        onClick={() => handleSelectFile(f)}
                        title={f}
                        className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left font-mono transition ${
                          active
                            ? 'bg-sky-500/20 font-semibold text-sky-200 ring-1 ring-sky-500/35'
                            : 'text-[#c9d1d9] hover:bg-[#161b22]'
                        }`}
                      >
                        <FileCode2
                          className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-sky-300' : 'text-[#6e7681]'}`}
                        />
                        <span className="truncate">{f}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* .bib files */}
              {files.bib_files.length > 0 && (
                <div>
                  <div className="mb-1 px-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6e7681]">
                    {t('write.groupBib')} ({files.bib_files.length})
                  </div>
                  <div className="space-y-0.5">
                    {files.bib_files.map((f) => {
                      const active = activeFile === f
                      return (
                        <button
                          key={f}
                          type="button"
                          data-write-file={f}
                          onClick={() => handleSelectFile(f)}
                          title={f}
                          className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left font-mono transition ${
                            active
                              ? 'bg-cyan-500/20 font-semibold text-cyan-200 ring-1 ring-cyan-500/35'
                              : 'text-[#c9d1d9] hover:bg-[#161b22]'
                          }`}
                        >
                          <BookMarked
                            className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-cyan-300' : 'text-[#6e7681]'}`}
                          />
                          <span className="truncate">{f}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Other source files */}
              {(files.other_files?.length ?? 0) > 0 && (
                <div>
                  <div className="mb-1 px-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6e7681]">
                    {t('write.groupOther')} ({files.other_files!.length})
                  </div>
                  <div className="space-y-0.5">
                    {files.other_files!.map((f) => {
                      const active = activeFile === f
                      return (
                        <button
                          key={f}
                          type="button"
                          data-write-file={f}
                          onClick={() => handleSelectFile(f)}
                          title={f}
                          className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left font-mono transition ${
                            active
                              ? 'bg-sky-500/20 font-semibold text-sky-200 ring-1 ring-sky-500/35'
                              : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                          }`}
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-[#6e7681]" />
                          <span className="truncate">{f}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Read-only Figures */}
              {(files.figure_files?.length ?? 0) > 0 && (
                <div>
                  <div className="mb-1 px-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6e7681]">
                    {t('write.groupFigures')} ({files.figure_files!.length})
                  </div>
                  <div className="space-y-0.5">
                    {files.figure_files!.map((fig) => (
                      <div
                        key={fig}
                        className={`group flex items-center justify-between gap-1 rounded-md px-2 py-1 transition ${
                          previewFigure === fig
                            ? 'bg-purple-500/15 text-purple-200'
                            : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                        }`}
                      >
                        <button
                          type="button"
                          data-write-figure={fig}
                          onClick={() => setPreviewFigure(fig)}
                          title={fig}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono"
                        >
                          <FileImage className="h-3.5 w-3.5 shrink-0 text-purple-400/80" />
                          <span className="truncate">{fig}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyIncludeGraphics(fig)}
                          title={t('write.copyInclude')}
                          className="shrink-0 rounded p-0.5 text-[#6e7681] opacity-70 hover:bg-[#21262d] hover:text-sky-300 group-hover:opacity-100"
                        >
                          {copiedFigure === fig ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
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
      </div>
    </div>
  )
}
