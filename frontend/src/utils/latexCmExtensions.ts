import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { foldService } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view'

/**
 * Wrap the current selection with `before` and `after`, or insert `before + placeholder + after`
 * placing cursor neatly inside when selection is empty.
 */
export function wrapSelection(
  view: EditorView,
  before: string,
  after: string,
  placeholder = '',
): boolean {
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)
  const inner = selected || placeholder
  const insert = `${before}${inner}${after}`
  const anchor = selected ? from + insert.length : from + before.length
  const head = selected ? from + insert.length : from + before.length + placeholder.length

  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor, head },
    effects: EditorView.scrollIntoView(head, { y: 'nearest' }),
  })
  view.focus()
  return true
}

/**
 * Toggle `% ` LaTeX line comments on the active line or all lines spanned by selection.
 */
export function toggleLatexComment(view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  const startLine = view.state.doc.lineAt(from)
  const endPos = to > from && view.state.doc.lineAt(to).from === to ? to - 1 : to
  const endLine = view.state.doc.lineAt(Math.max(from, endPos))

  const lines: Array<{ from: number; text: string }> = []
  for (let ln = startLine.number; ln <= endLine.number; ln++) {
    const info = view.state.doc.line(ln)
    lines.push({ from: info.from, text: info.text })
  }

  const nonEmpty = lines.filter((l) => l.text.trim().length > 0)
  const allCommented =
    nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*%/.test(l.text))

  const changes = lines.map((l) => {
    if (allCommented) {
      const m = l.text.match(/^(\s*)% ?/)
      if (m) {
        return {
          from: l.from + m[1].length,
          to: l.from + m[0].length,
          insert: '',
        }
      }
      return { from: l.from, to: l.from, insert: '' }
    }
    const indent = l.text.match(/^(\s*)/)?.[1] ?? ''
    return {
      from: l.from + indent.length,
      to: l.from + indent.length,
      insert: '% ',
    }
  })

  view.dispatch({ changes })
  view.focus()
  return true
}

export type LatexTemplateEnv =
  | 'equation'
  | 'align'
  | 'itemize'
  | 'enumerate'
  | 'figure'
  | 'figure*'

export function insertLatexEnvironment(view: EditorView, env: LatexTemplateEnv): boolean {
  const { from, to } = view.state.selection.main
  const line = view.state.doc.lineAt(from)
  const indent = line.text.match(/^(\s*)/)?.[1] ?? ''

  let snippet = ''
  let cursorOffset = 0

  switch (env) {
    case 'equation':
      snippet = `\\begin{equation}\n${indent}  \n${indent}  \\label{eq:}\n${indent}\\end{equation}`
      cursorOffset = `\\begin{equation}\n${indent}  `.length
      break
    case 'align':
      snippet = `\\begin{align}\n${indent}  a &= b \\\\\n${indent}    &= c\n${indent}\\end{align}`
      cursorOffset = `\\begin{align}\n${indent}  `.length
      break
    case 'itemize':
      snippet = `\\begin{itemize}\n${indent}  \\item \n${indent}\\end{itemize}`
      cursorOffset = `\\begin{itemize}\n${indent}  \\item `.length
      break
    case 'enumerate':
      snippet = `\\begin{enumerate}\n${indent}  \\item \n${indent}\\end{enumerate}`
      cursorOffset = `\\begin{enumerate}\n${indent}  \\item `.length
      break
    case 'figure':
      snippet =
        `\\begin{figure}[t]\n` +
        `${indent}  \\centering\n` +
        `${indent}  \\includegraphics[width=\\linewidth]{figures/}\n` +
        `${indent}  \\caption{}\n` +
        `${indent}  \\label{fig:}\n` +
        `${indent}\\end{figure}`
      cursorOffset =
        `\\begin{figure}[t]\n${indent}  \\centering\n${indent}  \\includegraphics[width=\\linewidth]{figures/`.length
      break
    case 'figure*':
      snippet =
        `\\begin{figure*}[t]\n` +
        `${indent}  \\centering\n` +
        `${indent}  \\includegraphics[width=\\textwidth]{figures/}\n` +
        `${indent}  \\caption{}\n` +
        `${indent}  \\label{fig:}\n` +
        `${indent}\\end{figure*}`
      cursorOffset =
        `\\begin{figure*}[t]\n${indent}  \\centering\n${indent}  \\includegraphics[width=\\textwidth]{figures/`.length
      break
  }

  view.dispatch({
    changes: { from, to, insert: snippet },
    selection: { anchor: from + cursorOffset },
    effects: EditorView.scrollIntoView(from + cursorOffset, { y: 'center' }),
  })
  view.focus()
  return true
}

/**
 * Smart Enter: when pressing Enter immediately after an unmatched `\begin{env}` (with optional `[opts]`),
 * auto-insert an indented blank line and matching `\end{env}`.
 */
function handleSmartBeginEnter(view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  if (from !== to) return false

  const line = view.state.doc.lineAt(from)
  const beforeCursor = line.text.slice(0, from - line.from)
  const afterCursor = line.text.slice(from - line.from)
  if (afterCursor.trim().length > 0) return false

  const match = beforeCursor.match(/^(\s*)\\begin\{([a-zA-Z0-9*]+)\}(?:\[[^\]]*\])?\s*$/)
  if (!match) return false

  const indent = match[1]
  const envName = match[2]
  if (envName === 'document') return false

  // Check whether this \begin{envName} is already balanced below cursor
  const restDoc = view.state.doc.sliceString(from, Math.min(view.state.doc.length, from + 12000))
  const tokenRx = new RegExp(
    `\\\\(begin|end)\\{${envName.replace('*', '\\*')}\\}`,
    'g',
  )
  let depth = 1
  let tok: RegExpExecArray | null
  while ((tok = tokenRx.exec(restDoc)) !== null) {
    if (tok[1] === 'begin') depth += 1
    else depth -= 1
    if (depth === 0) {
      // Already matched -> let normal Enter run
      return false
    }
  }

  const insert = `\n${indent}  \n${indent}\\end{${envName}}`
  const cursorPos = from + 1 + indent.length + 2
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: cursorPos },
    effects: EditorView.scrollIntoView(cursorPos, { y: 'nearest' }),
  })
  return true
}

/**
 * Smart `$` auto-pairing & skip-over handler.
 */
const smartDollarHandler = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== '$') return false

  // Escaped \$ -> don't auto-pair
  if (from > 0 && view.state.sliceDoc(from - 1, from) === '\\') {
    return false
  }

  // Wrap non-empty selection in $...$
  if (from !== to) {
    const selected = view.state.sliceDoc(from, to)
    view.dispatch({
      changes: { from, to, insert: `$${selected}$` },
      selection: { anchor: from + 1, head: from + 1 + selected.length },
    })
    return true
  }

  // Skip over an immediately following closing $
  const nextChar = view.state.sliceDoc(from, from + 1)
  const prevChar = from > 0 ? view.state.sliceDoc(from - 1, from) : ''
  if (nextChar === '$' && prevChar !== '$') {
    view.dispatch({
      selection: { anchor: from + 1 },
    })
    return true
  }

  // Don't auto-pair when upgrading `$` to `$$` (cursor inside empty `$$` or right after `$`)
  if (prevChar === '$' && nextChar === '$') {
    return false
  }

  // Auto-pair `$` -> `$|$`
  view.dispatch({
    changes: { from, to, insert: '$$' },
    selection: { anchor: from + 1 },
  })
  return true
})

interface EnvTag {
  kind: 'begin' | 'end'
  name: string
  from: number
  to: number
}

function findMatchingEnvTags(doc: string, cursorPos: number): [EnvTag, EnvTag] | null {
  const rx = /\\(begin|end)\{([a-zA-Z0-9*]+)\}/g
  const tags: EnvTag[] = []
  let m: RegExpExecArray | null
  while ((m = rx.exec(doc)) !== null) {
    tags.push({
      kind: m[1] as 'begin' | 'end',
      name: m[2],
      from: m.index,
      to: m.index + m[0].length,
    })
  }

  const idx = tags.findIndex((t) => cursorPos >= t.from && cursorPos <= t.to)
  if (idx === -1) return null

  const target = tags[idx]
  if (target.kind === 'begin') {
    let depth = 1
    for (let i = idx + 1; i < tags.length; i++) {
      if (tags[i].name !== target.name) continue
      if (tags[i].kind === 'begin') depth += 1
      else depth -= 1
      if (depth === 0) return [target, tags[i]]
    }
  } else {
    let depth = 1
    for (let i = idx - 1; i >= 0; i--) {
      if (tags[i].name !== target.name) continue
      if (tags[i].kind === 'end') depth += 1
      else depth -= 1
      if (depth === 0) return [tags[i], target]
    }
  }

  return null
}

const envMatchMark = Decoration.mark({ class: 'cm-latex-env-match' })

const matchingEnvPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = this.compute(view)
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) {
        this.decorations = this.compute(update.view)
      }
    }

    compute(view: EditorView): DecorationSet {
      // Avoid scanning giant documents (> 400 KB) on every cursor move
      if (view.state.doc.length > 400_000) return Decoration.none
      const pos = view.state.selection.main.head
      const pair = findMatchingEnvTags(view.state.doc.toString(), pos)
      if (!pair) return Decoration.none
      const [open, close] = pair
      return Decoration.set(
        [envMatchMark.range(open.from, open.to), envMatchMark.range(close.from, close.to)],
        true,
      )
    }
  },
  {
    decorations: (v) => v.decorations,
  },
)

const SECTION_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
}

/**
 * Custom LaTeX code folding service for `\begin{env}...\end{env}` and `\section`/`\subsection`/`\subsubsection`.
 */
const latexFoldService = foldService.of((state, lineStart, lineEnd) => {
  const lineText = state.sliceDoc(lineStart, lineEnd)

  // 1. \begin{env} ... \end{env}
  const beginMatch = lineText.match(/\\begin\{([a-zA-Z0-9*]+)\}/)
  if (beginMatch) {
    const envName = beginMatch[1]
    const escaped = envName.replace('*', '\\*')
    const tokenRx = new RegExp(`\\\\(begin|end)\\{${escaped}\\}`, 'g')
    let depth = 0
    const startLineNo = state.doc.lineAt(lineStart).number
    for (let ln = startLineNo; ln <= state.doc.lines; ln++) {
      const info = state.doc.line(ln)
      tokenRx.lastIndex = 0
      let tok: RegExpExecArray | null
      while ((tok = tokenRx.exec(info.text)) !== null) {
        if (tok[1] === 'begin') depth += 1
        else depth -= 1
        if (depth === 0 && ln > startLineNo) {
          return { from: lineEnd, to: info.to }
        }
      }
    }
  }

  // 2. \section / \subsection / \subsubsection ranges
  const secMatch = lineText.match(/^\s*\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\{/)
  if (secMatch) {
    const myLevel = SECTION_LEVELS[secMatch[1]] ?? 2
    const startLineNo = state.doc.lineAt(lineStart).number
    let lastNonEmptyTo = lineEnd
    for (let ln = startLineNo + 1; ln <= state.doc.lines; ln++) {
      const info = state.doc.line(ln)
      const trimmed = info.text.trim()
      if (/^\\end\{document\}/.test(trimmed)) {
        return lastNonEmptyTo > lineEnd ? { from: lineEnd, to: lastNonEmptyTo } : null
      }
      const nextSec = trimmed.match(/^\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\{/)
      if (nextSec) {
        const nextLevel = SECTION_LEVELS[nextSec[1]] ?? 2
        if (nextLevel <= myLevel) {
          return lastNonEmptyTo > lineEnd ? { from: lineEnd, to: lastNonEmptyTo } : null
        }
      }
      if (trimmed.length > 0) {
        lastNonEmptyTo = info.to
      }
    }
    if (lastNonEmptyTo > lineEnd) {
      return { from: lineEnd, to: lastNonEmptyTo }
    }
  }

  return null
})

export function createLatexEditingExtensions(): Extension[] {
  return [
    closeBrackets(),
    smartDollarHandler,
    matchingEnvPlugin,
    latexFoldService,
    keymap.of([
      {
        key: 'Enter',
        run: handleSmartBeginEnter,
      },
      {
        key: 'Mod-b',
        preventDefault: true,
        run: (view) => wrapSelection(view, '\\textbf{', '}'),
      },
      {
        key: 'Mod-i',
        preventDefault: true,
        run: (view) => wrapSelection(view, '\\textit{', '}'),
      },
      {
        key: 'Mod-Shift-m',
        preventDefault: true,
        run: (view) => wrapSelection(view, '$', '$'),
      },
      {
        key: 'Mod-/',
        preventDefault: true,
        run: (view) => toggleLatexComment(view),
      },
      ...closeBracketsKeymap,
    ]),
  ]
}
