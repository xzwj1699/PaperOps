export interface DiffToken {
  text: string
  highlight: boolean
}

export interface UnifiedDiffLine {
  type: 'context' | 'del' | 'add'
  oldLineNo: number | null
  newLineNo: number | null
  text: string
  tokens?: DiffToken[]
}

export interface SplitDiffRow {
  left: {
    type: 'context' | 'del' | 'empty'
    lineNo: number | null
    text: string
    tokens?: DiffToken[]
  }
  right: {
    type: 'context' | 'add' | 'empty'
    lineNo: number | null
    text: string
    tokens?: DiffToken[]
  }
}

export interface DiffResult {
  unified: UnifiedDiffLine[]
  split: SplitDiffRow[]
  additions: number
  deletions: number
}

function splitLines(text: string): string[] {
  if (!text) return []
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

/**
 * Longest common subsequence on arrays of strings (bounded for crisp UI latency).
 */
function computeLCS(a: string[], b: string[]): Array<{ op: 'eq' | 'del' | 'add'; text: string }> {
  const n = a.length
  const m = b.length

  if (n * m > 250000) {
    // Fallback for huge snippets
    const out: Array<{ op: 'eq' | 'del' | 'add'; text: string }> = []
    for (const line of a) out.push({ op: 'del', text: line })
    for (const line of b) out.push({ op: 'add', text: line })
    return out
  }

  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]
      }
    }
  }

  const ops: Array<{ op: 'eq' | 'del' | 'add'; text: string }> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ op: 'eq', text: a[i] })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ op: 'del', text: a[i] })
      i++
    } else {
      ops.push({ op: 'add', text: b[j] })
      j++
    }
  }
  while (i < n) {
    ops.push({ op: 'del', text: a[i++] })
  }
  while (j < m) {
    ops.push({ op: 'add', text: b[j++] })
  }

  return ops
}

function tokenizeInline(line: string): string[] {
  return line.split(/(\s+|\\[A-Za-z]+|[{}()[\],.;:!?])/).filter((t) => t.length > 0)
}

function computeWordDiff(
  oldLine: string,
  newLine: string,
): { oldTokens: DiffToken[]; newTokens: DiffToken[] } {
  const a = tokenizeInline(oldLine)
  const b = tokenizeInline(newLine)
  if (a.length * b.length > 60000) {
    return {
      oldTokens: [{ text: oldLine, highlight: true }],
      newTokens: [{ text: newLine, highlight: true }],
    }
  }

  const ops = computeLCS(a, b)
  const oldTokens: DiffToken[] = []
  const newTokens: DiffToken[] = []

  const pushToken = (arr: DiffToken[], text: string, highlight: boolean) => {
    const last = arr[arr.length - 1]
    if (last && last.highlight === highlight) {
      last.text += text
    } else {
      arr.push({ text, highlight })
    }
  }

  for (const item of ops) {
    if (item.op === 'eq') {
      pushToken(oldTokens, item.text, false)
      pushToken(newTokens, item.text, false)
    } else if (item.op === 'del') {
      pushToken(oldTokens, item.text, true)
    } else {
      pushToken(newTokens, item.text, true)
    }
  }

  return { oldTokens, newTokens }
}

/**
 * Builds crisp GitHub-style side-by-side and unified diff rows from original & proposed text.
 */
export function buildDiff(
  originalText: string,
  proposedText: string,
  lineStart = 1,
  unifiedFallback?: string,
): DiffResult {
  const baseLine = Math.max(1, lineStart || 1)

  // If both texts are empty but unifiedFallback exists, parse unified diff lines
  if (!originalText && !proposedText && unifiedFallback) {
    return parseUnifiedDiffFallback(unifiedFallback, baseLine)
  }

  const oldLines = splitLines(originalText)
  const newLines = splitLines(proposedText)
  const ops = computeLCS(oldLines, newLines)

  const unified: UnifiedDiffLine[] = []
  const split: SplitDiffRow[] = []

  let oldNo = baseLine
  let newNo = baseLine
  let additions = 0
  let deletions = 0

  let idx = 0
  while (idx < ops.length) {
    if (ops[idx].op === 'eq') {
      const text = ops[idx].text
      unified.push({ type: 'context', oldLineNo: oldNo, newLineNo: newNo, text })
      split.push({
        left: { type: 'context', lineNo: oldNo, text },
        right: { type: 'context', lineNo: newNo, text },
      })
      oldNo++
      newNo++
      idx++
      continue
    }

    // Collect contiguous block of del / add to pair them side-by-side & compute word diffs
    const dels: Array<{ lineNo: number; text: string }> = []
    const adds: Array<{ lineNo: number; text: string }> = []

    while (idx < ops.length && ops[idx].op !== 'eq') {
      if (ops[idx].op === 'del') {
        dels.push({ lineNo: oldNo++, text: ops[idx].text })
        deletions++
      } else {
        adds.push({ lineNo: newNo++, text: ops[idx].text })
        additions++
      }
      idx++
    }

    const pairCount = Math.min(dels.length, adds.length)
    const delTokensMap = new Map<number, DiffToken[]>()
    const addTokensMap = new Map<number, DiffToken[]>()

    for (let k = 0; k < pairCount; k++) {
      const { oldTokens, newTokens } = computeWordDiff(dels[k].text, adds[k].text)
      delTokensMap.set(k, oldTokens)
      addTokensMap.set(k, newTokens)
    }

    for (let k = 0; k < dels.length; k++) {
      unified.push({
        type: 'del',
        oldLineNo: dels[k].lineNo,
        newLineNo: null,
        text: dels[k].text,
        tokens: delTokensMap.get(k),
      })
    }
    for (let k = 0; k < adds.length; k++) {
      unified.push({
        type: 'add',
        oldLineNo: null,
        newLineNo: adds[k].lineNo,
        text: adds[k].text,
        tokens: addTokensMap.get(k),
      })
    }

    const maxLen = Math.max(dels.length, adds.length)
    for (let k = 0; k < maxLen; k++) {
      const d = dels[k]
      const a = adds[k]
      split.push({
        left: d
          ? { type: 'del', lineNo: d.lineNo, text: d.text, tokens: delTokensMap.get(k) }
          : { type: 'empty', lineNo: null, text: '' },
        right: a
          ? { type: 'add', lineNo: a.lineNo, text: a.text, tokens: addTokensMap.get(k) }
          : { type: 'empty', lineNo: null, text: '' },
      })
    }
  }

  return { unified, split, additions, deletions }
}

function parseUnifiedDiffFallback(diffText: string, baseLine: number): DiffResult {
  const lines = splitLines(diffText)
  const unified: UnifiedDiffLine[] = []
  const split: SplitDiffRow[] = []
  let oldNo = baseLine
  let newNo = baseLine
  let additions = 0
  let deletions = 0

  for (const raw of lines) {
    if (raw.startsWith('---') || raw.startsWith('+++')) continue
    if (raw.startsWith('@@')) {
      const match = raw.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      if (match) {
        oldNo = parseInt(match[1], 10)
        newNo = parseInt(match[2], 10)
      }
      continue
    }
    if (raw.startsWith('-')) {
      const text = raw.slice(1)
      unified.push({ type: 'del', oldLineNo: oldNo, newLineNo: null, text })
      split.push({
        left: { type: 'del', lineNo: oldNo, text },
        right: { type: 'empty', lineNo: null, text: '' },
      })
      oldNo++
      deletions++
    } else if (raw.startsWith('+')) {
      const text = raw.slice(1)
      unified.push({ type: 'add', oldLineNo: null, newLineNo: newNo, text })
      split.push({
        left: { type: 'empty', lineNo: null, text: '' },
        right: { type: 'add', lineNo: newNo, text },
      })
      newNo++
      additions++
    } else {
      const text = raw.startsWith(' ') ? raw.slice(1) : raw
      unified.push({ type: 'context', oldLineNo: oldNo, newLineNo: newNo, text })
      split.push({
        left: { type: 'context', lineNo: oldNo, text },
        right: { type: 'context', lineNo: newNo, text },
      })
      oldNo++
      newNo++
    }
  }

  return { unified, split, additions, deletions }
}
