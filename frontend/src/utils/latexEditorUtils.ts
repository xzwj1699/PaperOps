export interface ExtractedMath {
  latex: string
  displayMode: boolean
  kind: string
  from: number
  to: number
}

const MATH_ENV_NAMES = new Set([
  'equation',
  'equation*',
  'align',
  'align*',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'flalign',
  'flalign*',
  'alignat',
  'alignat*',
])

function isEscaped(text: string, idx: number): boolean {
  let backslashes = 0
  let i = idx - 1
  while (i >= 0 && text[i] === '\\') {
    backslashes += 1
    i -= 1
  }
  return backslashes % 2 === 1
}

function stripPercentComments(src: string): string {
  return src
    .split('\n')
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '%' && !isEscaped(line, i)) {
          return line.slice(0, i)
        }
      }
      return line
    })
    .join('\n')
}

function cleanMathBodyForKatex(raw: string, envName?: string): string {
  let body = stripPercentComments(raw)
  body = body.replace(/\\label\{[^{}]*\}/g, '')
  body = body.replace(/\\tag\*?\{[^{}]*\}/g, '')
  body = body.replace(/\\(?:nonumber|notag)\b/g, '')
  body = body.trim()
  if (!body) return ''

  if (envName) {
    const base = envName.replace(/\*$/, '')
    if (base === 'align' || base === 'flalign' || base === 'alignat') {
      return `\\begin{aligned}\n${body}\n\\end{aligned}`
    }
    if (base === 'gather' || base === 'multline') {
      return `\\begin{gathered}\n${body}\n\\end{gathered}`
    }
  }
  return body
}

function isPosInsideComment(doc: string, pos: number): boolean {
  const lineStart = doc.lastIndexOf('\n', Math.max(0, pos - 1)) + 1
  for (let i = lineStart; i < pos; i++) {
    if (doc[i] === '%' && !isEscaped(doc, i)) return true
  }
  return false
}

/**
 * Extract the LaTeX math expression surrounding `pos` in `doc`.
 * Supports $...$, $$...$$, \[...\], \(...\), and multi-line equation/align/gather/multline blocks.
 */
export function extractMathAtCursor(doc: string, pos: number): ExtractedMath | null {
  if (!doc || pos < 0 || pos > doc.length) return null
  if (isPosInsideComment(doc, pos)) return null

  // 1. Check multi-line math environments (\begin{equation|align|gather|multline...})
  const envWindowStart = Math.max(0, pos - 8000)
  const envWindowEnd = Math.min(doc.length, pos + 8000)
  const slice = doc.slice(envWindowStart, envWindowEnd)
  const envRegex = /\\begin\{([a-zA-Z]+\*?)\}([\s\S]*?)\\end\{\1\}/g
  let m: RegExpExecArray | null
  while ((m = envRegex.exec(slice)) !== null) {
    const envName = m[1]
    if (!MATH_ENV_NAMES.has(envName)) continue
    const absFrom = envWindowStart + m.index
    const absTo = absFrom + m[0].length
    if (pos >= absFrom && pos <= absTo) {
      const cleaned = cleanMathBodyForKatex(m[2], envName)
      return {
        latex: cleaned,
        displayMode: true,
        kind: envName,
        from: absFrom,
        to: absTo,
      }
    }
  }

  // 2. Scan delimited math tokens (\[...\], \(...\), $$...$$, $...$) in a generous local window
  // Start at a paragraph boundary or up to 4000 chars back so inline $ parity stays exact
  let scanStart = Math.max(0, pos - 4000)
  if (scanStart > 0) {
    const paraBreak = doc.lastIndexOf('\n\n', pos)
    if (paraBreak > scanStart) scanStart = paraBreak + 2
  }
  const scanEnd = Math.min(doc.length, pos + 4000)

  let i = scanStart
  while (i < scanEnd) {
    const ch = doc[i]

    // Skip % line comments
    if (ch === '%' && !isEscaped(doc, i)) {
      const nl = doc.indexOf('\n', i)
      i = nl === -1 ? scanEnd : nl + 1
      continue
    }

    // \[ ... \]
    if (ch === '\\' && !isEscaped(doc, i) && doc[i + 1] === '[') {
      let j = i + 2
      let closed = -1
      while (j < scanEnd) {
        if (doc[j] === '%' && !isEscaped(doc, j)) {
          const nl = doc.indexOf('\n', j)
          j = nl === -1 ? scanEnd : nl + 1
          continue
        }
        if (doc[j] === '\\' && !isEscaped(doc, j) && doc[j + 1] === ']') {
          closed = j + 2
          break
        }
        j += 1
      }
      if (closed !== -1) {
        if (pos >= i && pos <= closed) {
          return {
            latex: cleanMathBodyForKatex(doc.slice(i + 2, closed - 2)),
            displayMode: true,
            kind: '\\[...\\]',
            from: i,
            to: closed,
          }
        }
        i = closed
        continue
      }
    }

    // \( ... \)
    if (ch === '\\' && !isEscaped(doc, i) && doc[i + 1] === '(') {
      let j = i + 2
      let closed = -1
      while (j < scanEnd) {
        if (doc[j] === '%' && !isEscaped(doc, j)) {
          const nl = doc.indexOf('\n', j)
          j = nl === -1 ? scanEnd : nl + 1
          continue
        }
        if (doc[j] === '\\' && !isEscaped(doc, j) && doc[j + 1] === ')') {
          closed = j + 2
          break
        }
        j += 1
      }
      if (closed !== -1) {
        if (pos >= i && pos <= closed) {
          return {
            latex: cleanMathBodyForKatex(doc.slice(i + 2, closed - 2)),
            displayMode: false,
            kind: '\\(...\\)',
            from: i,
            to: closed,
          }
        }
        i = closed
        continue
      }
    }

    // $$ ... $$
    if (ch === '$' && !isEscaped(doc, i) && doc[i + 1] === '$') {
      let j = i + 2
      let closed = -1
      while (j < scanEnd) {
        if (doc[j] === '%' && !isEscaped(doc, j)) {
          const nl = doc.indexOf('\n', j)
          j = nl === -1 ? scanEnd : nl + 1
          continue
        }
        if (doc[j] === '$' && !isEscaped(doc, j) && doc[j + 1] === '$') {
          closed = j + 2
          break
        }
        j += 1
      }
      if (closed !== -1) {
        if (pos >= i && pos <= closed) {
          return {
            latex: cleanMathBodyForKatex(doc.slice(i + 2, closed - 2)),
            displayMode: true,
            kind: '$$...$$',
            from: i,
            to: closed,
          }
        }
        i = closed
        continue
      }
      i += 2
      continue
    }

    // $ ... $
    if (ch === '$' && !isEscaped(doc, i) && doc[i + 1] !== '$') {
      let j = i + 1
      let closed = -1
      while (j < scanEnd) {
        if (doc[j] === '\n' && doc[j + 1] === '\n') {
          // Unclosed single $ shouldn't span blank-line paragraphs
          break
        }
        if (doc[j] === '%' && !isEscaped(doc, j)) {
          const nl = doc.indexOf('\n', j)
          j = nl === -1 ? scanEnd : nl + 1
          continue
        }
        if (doc[j] === '$' && !isEscaped(doc, j)) {
          if (doc[j + 1] === '$') break
          closed = j + 1
          break
        }
        j += 1
      }
      if (closed !== -1) {
        if (pos >= i && pos <= closed) {
          return {
            latex: cleanMathBodyForKatex(doc.slice(i + 1, closed - 1)),
            displayMode: false,
            kind: '$...$',
            from: i,
            to: closed,
          }
        }
        i = closed
        continue
      }
    }

    i += 1
  }

  return null
}

/**
 * Count prose words (English/alphanumeric words + CJK characters) in LaTeX source,
 * stripping % comments and non-prose commands while keeping text inside \textbf{}, \emph{}, \section{}, \caption{}, etc.
 */
export function countLatexWords(text: string): number {
  if (!text) return 0

  let body = text
  const beginDocIdx = body.indexOf('\\begin{document}')
  if (beginDocIdx !== -1) {
    body = body.slice(beginDocIdx + '\\begin{document}'.length)
  }
  const endDocIdx = body.indexOf('\\end{document}')
  if (endDocIdx !== -1) {
    body = body.slice(0, endDocIdx)
  }

  // Strip % comments (preserving \%)
  body = stripPercentComments(body)

  // Remove common non-prose commands together with their arguments
  const dropWithArgs = [
    /\\(?:documentclass|usepackage|bibliographystyle|bibliography|addbibresource|graphicspath|input|include|subfile|includegraphics|includepdf)\*?(?:\[[^\]]*\])?\{[^{}]*\}/g,
    /\\(?:label|ref|eqref|cref|Cref|autoref|pageref|vref|nameref|cite[a-zA-Z]*|nocite)\*?(?:\[[^\]]*\])*\{[^{}]*\}/g,
    /\\(?:begin|end)\{[^{}]*\}(?:\[[^\]]*\])?/g,
    /\\(?:vspace|hspace|vskip|hskip|setlength|addtolength|setcounter|color|textcolor|definecolor|newcommand|renewcommand|providecommand)\*?(?:\[[^\]]*\])*\{[^{}]*\}(?:\{[^{}]*\})?/g,
    /\\url\{[^{}]*\}/g,
  ]
  for (const rx of dropWithArgs) {
    body = body.replace(rx, ' ')
  }

  // Strip remaining command names (keeping text inside their {braces})
  body = body.replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, ' ')
  // Strip escaped punctuation & braces/math markers
  body = body.replace(/\\[^a-zA-Z\s]/g, ' ')
  body = body.replace(/[{}[\]$~^_&]/g, ' ')

  const cjkMatches = body.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g)
  const cjkCount = cjkMatches ? cjkMatches.length : 0

  const withoutCjk = body.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ')
  const latinMatches = withoutCjk.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)
  const latinCount = latinMatches ? latinMatches.length : 0

  return cjkCount + latinCount
}

/**
 * Parse pasted Excel/Google Sheets TSV, quoted CSV, or Markdown pipe tables into a rectangular 2D string grid.
 */
export function parseTableText(raw: string): string[][] {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)

  if (lines.length === 0) return []

  const first = lines[0].trim()
  let rows: string[][]

  if (lines.some((l) => l.includes('\t'))) {
    // Tab-separated (Excel / Google Sheets copy-paste)
    rows = lines.map((l) => l.split('\t').map((c) => c.trim()))
  } else if (first.startsWith('|') || (lines.length >= 2 && /^\|?[\s:-]+\|[\s|:-]+$/.test(lines[1].trim()))) {
    // Markdown pipe table
    rows = []
    for (const line of lines) {
      const trimmed = line.trim()
      if (/^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(trimmed)) {
        // Separator row |---|---|
        continue
      }
      const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '')
      rows.push(stripped.split('|').map((c) => c.trim()))
    }
  } else {
    // Quoted CSV
    rows = lines.map((line) => parseCsvLine(line))
  }

  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  if (maxCols === 0) return []
  return rows.map((r) => {
    const padded = [...r]
    while (padded.length < maxCols) padded.push('')
    return padded
  })
}

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out
}

export type ColumnAlign = 'l' | 'c' | 'r'

export interface BooktabsOptions {
  hasHeader: boolean
  twoColumn: boolean
  escapeSpecialChars: boolean
  caption: string
  label: string
}

/**
 * Safely escape %, _, &, # in prose segments while keeping inline $...$ math untouched.
 */
function escapeLatexCell(cell: string): string {
  const segments = cell.split(/(\$[^$]*\$)/g)
  return segments
    .map((seg) => {
      if (seg.startsWith('$') && seg.endsWith('$') && seg.length >= 2) {
        return seg
      }
      return seg
        .replace(/(?<!\\)%/g, '\\%')
        .replace(/(?<!\\)_/g, '\\_')
        .replace(/(?<!\\)&/g, '\\&')
        .replace(/(?<!\\)#/g, '\\#')
    })
    .join('')
}

/**
 * Generate publication-grade LaTeX booktabs table code.
 */
export function generateBooktabsLatex(
  rows: string[][],
  alignments: ColumnAlign[],
  opts: BooktabsOptions,
): string {
  if (rows.length === 0) return ''
  const colCount = rows[0].length
  const colSpec = Array.from({ length: colCount }, (_, i) => alignments[i] ?? 'l').join('')
  const env = opts.twoColumn ? 'table*' : 'table'

  const formatCell = (cell: string) =>
    opts.escapeSpecialChars ? escapeLatexCell(cell.trim()) : cell.trim()

  const lines: string[] = [
    `\\begin{${env}}[t]`,
    '  \\centering',
  ]

  if (opts.caption.trim()) {
    lines.push(`  \\caption{${opts.caption.trim()}}`)
  }
  if (opts.label.trim()) {
    lines.push(`  \\label{${opts.label.trim()}}`)
  }

  lines.push(`  \\begin{tabular}{${colSpec}}`)
  lines.push('    \\toprule')

  rows.forEach((row, idx) => {
    const formatted = row.map((cell) => {
      const text = formatCell(cell)
      return opts.hasHeader && idx === 0 && text ? `\\textbf{${text}}` : text
    })
    lines.push(`    ${formatted.join(' & ')} \\\\`)
    if (opts.hasHeader && idx === 0 && rows.length > 1) {
      lines.push('    \\midrule')
    }
  })

  lines.push('    \\bottomrule')
  lines.push('  \\end{tabular}')
  lines.push(`\\end{${env}}`)

  return lines.join('\n')
}

/**
 * Extract simple 0-argument \newcommand / \renewcommand / \providecommand macros from TeX text
 * so KaTeX can render paper-specific notation (e.g. \sysname, \codec) cleanly offline.
 */
export function extractZeroArgMacrosFromText(tex: string): Record<string, string> {
  const macros: Record<string, string> = {}
  if (!tex) return macros
  const rx = /\\(?:re|provide)?newcommand\*?\{\s*(\\[a-zA-Z]+)\s*\}(?:\[0\])?\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g
  let m: RegExpExecArray | null
  while ((m = rx.exec(tex)) !== null) {
    const name = m[1]
    const expansion = m[2].trim()
    if (name && expansion && !expansion.includes('#')) {
      macros[name] = expansion
    }
  }
  return macros
}
