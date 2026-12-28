import type { MutableRefObject } from 'react'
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
import { ySyncAnnotation } from 'y-codemirror.next'
import type { RepoSymbolsResponse } from '../../types'
import {
  getCmSearchPhrases,
  getCmThemeExtension,
  getCmTypographyExtension,
  getCmVimExtension,
} from '../../utils/cmThemes'
import { createLatexEditingExtensions } from '../../utils/latexCmExtensions'
import {
  countLatexWords,
  extractMathAtCursor,
  extractZeroArgMacrosFromText,
  type ExtractedMath,
} from '../../utils/latexEditorUtils'
import type { AppearanceSettings, ThemeId } from '../../utils/themeManager'

export const EMPTY_SYMBOLS: RepoSymbolsResponse = {
  citations: [],
  labels: [],
  figures: [],
  macros: [],
}

export const flashLineEffect = StateEffect.define<number | null>()

export const flashLineField = StateField.define<DecorationSet>({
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

export function createLatexCompletionSource(
  symbolsRef: MutableRefObject<RepoSymbolsResponse>,
  figureFilesRef: MutableRefObject<string[]>,
) {
  return (ctx: CompletionContext): CompletionResult | null => {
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
}

export function computeSelectionBubbleCoords(
  cmView: EditorView,
  activeFileRef: MutableRefObject<string | null>,
  inlineAiOpenRef: MutableRefObject<boolean>,
  previewFigureRef: MutableRefObject<string | null>,
): { top: number; left: number } | null {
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
  const maxLeft = Math.max(
    minLeft,
    Math.min(window.innerWidth - pillW - 8, editorRect.right - pillW - 8),
  )
  const left = Math.min(maxLeft, Math.max(minLeft, startCoords.left))
  return { top: Math.round(top), left: Math.round(left) }
}

export interface WriteEditorCompartments {
  wrap: Compartment
  theme: Compartment
  typography: Compartment
  vim: Compartment
  phrases: Compartment
  history: Compartment
  readOnly: Compartment
  collab: Compartment
}

export interface CreateWriteEditorStateParams {
  appearance: AppearanceSettings
  resolvedTheme: ThemeId
  lang: 'zh' | 'en'
  compartments: WriteEditorCompartments
  symbolsRef: MutableRefObject<RepoSymbolsResponse>
  figureFilesRef: MutableRefObject<string[]>
  canEditRef: MutableRefObject<boolean>
  serverModeRef: MutableRefObject<boolean>
  yjsBoundFileRef: MutableRefObject<string | null>
  savedContentRef: MutableRefObject<string>
  saveHandlerRef: MutableRefObject<(compileAfter: boolean) => Promise<void>>
  locateLineHandlerRef: MutableRefObject<(targetLine?: number) => Promise<void>>
  openInlineAiRef: MutableRefObject<() => void>
  pasteImageHandlerRef: MutableRefObject<(file: File) => Promise<void>>
  mouseDownInEditorRef: MutableRefObject<boolean>
  selectionBubbleTimerRef: MutableRefObject<number | null>
  wordCountTimerRef: MutableRefObject<number | null>
  activeFileRef: MutableRefObject<string | null>
  inlineAiOpenRef: MutableRefObject<boolean>
  previewFigureRef: MutableRefObject<string | null>
  setDirty: (v: boolean) => void
  setCursorLine: (line: number) => void
  setHasSelection: (v: boolean) => void
  setActiveMath: (m: ExtractedMath | null) => void
  setWordCounts: (
    updater: (prev: { total: number; selected: number }) => { total: number; selected: number },
  ) => void
  setActiveDocMacros: (macros: Record<string, string>) => void
  setSelectionBubble: (pos: { top: number; left: number } | null) => void
}

export function createWriteEditorState(params: CreateWriteEditorStateParams): EditorState {
  const {
    appearance,
    resolvedTheme,
    lang,
    compartments,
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
  } = params

  const latexCompletionSource = createLatexCompletionSource(symbolsRef, figureFilesRef)

  return EditorState.create({
    doc: '',
    extensions: [
      compartments.vim.of(getCmVimExtension(appearance.vimMode)),
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      compartments.history.of([history(), keymap.of(historyKeymap)]),
      compartments.readOnly.of(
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
      compartments.theme.of(getCmThemeExtension(resolvedTheme)),
      compartments.typography.of(
        getCmTypographyExtension(
          appearance.editorFont,
          appearance.editorFontSize,
          appearance.editorLineHeight,
        ),
      ),
      compartments.wrap.of(EditorView.lineWrapping),
      compartments.phrases.of(getCmSearchPhrases(lang)),
      compartments.collab.of([]),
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
        paste(event) {
          if (!canEditRef.current) return false
          const items = event.clipboardData?.items
          if (!items || items.length === 0) return false
          for (let i = 0; i < items.length; i += 1) {
            const item = items[i]
            if (item.kind === 'file' && item.type.startsWith('image/')) {
              const file = item.getAsFile()
              if (file) {
                event.preventDefault()
                void pasteImageHandlerRef.current(file)
                return true
              }
            }
          }
          return false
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
                setSelectionBubble(
                  computeSelectionBubbleCoords(
                    update.view,
                    activeFileRef,
                    inlineAiOpenRef,
                    previewFigureRef,
                  ),
                )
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
}
