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

interface DiffOp {
  op: 'eq' | 'del' | 'add'
  text: string
}

const MYERS_MAX_D = 1500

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
 * Shortest edit script via common prefix/suffix trimming (O(N)) followed by
 * Myers O((N+M)D) diff algorithm with a generous MAX_D = 1500 safeguard.
 * Handles long single-line LaTeX paragraphs (500–10,000+ tokens) in <1ms.
 */
export function computeDiffOps(a: string[], b: string[]): DiffOp[] {
  const n = a.length
  const m = b.length

  // 1. O(N) trim identical common prefix & suffix
  let prefix = 0
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    a[n - 1 - suffix] === b[m - 1 - suffix]
  ) {
    suffix++
  }

  const aMid = a.slice(prefix, n - suffix)
  const bMid = b.slice(prefix, m - suffix)

  const ops: DiffOp[] = []
  for (let i = 0; i < prefix; i++) {
    ops.push({ op: 'eq', text: a[i] })
  }

  const N = aMid.length
  const M = bMid.length

  if (N === 0) {
    for (let j = 0; j < M; j++) ops.push({ op: 'add', text: bMid[j] })
  } else if (M === 0) {
    for (let i = 0; i < N; i++) ops.push({ op: 'del', text: aMid[i] })
  } else {
    // 2. Myers O((N+M)D) diff on the trimmed middle slice
    const maxD = Math.min(N + M, MYERS_MAX_D)
    const offset = maxD
    const v = new Int32Array(2 * maxD + 1)
    const trace: Int32Array[] = []
    let foundD = -1

    for (let d = 0; d <= maxD; d++) {
      const snap = new Int32Array(2 * d + 1)
      for (let k = -d; k <= d; k += 2) {
        let x: number
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1]
        } else {
          x = v[offset + k - 1] + 1
        }
        let y = x - k
        while (x < N && y < M && aMid[x] === bMid[y]) {
          x++
          y++
        }
        v[offset + k] = x
        snap[k + d] = x
        if (x >= N && y >= M) {
          foundD = d
          break
        }
      }
      trace.push(snap)
      if (foundD !== -1) break
    }

    if (foundD === -1) {
      // Fallback only for completely rewritten huge middle blocks; prefix/suffix stay eq
      for (let i = 0; i < N; i++) ops.push({ op: 'del', text: aMid[i] })
      for (let j = 0; j < M; j++) ops.push({ op: 'add', text: bMid[j] })
    } else {
      const midOpsRev: DiffOp[] = []
      let x = N
      let y = M

      for (let d = foundD; d > 0; d--) {
        const prev = trace[d - 1]
        const k = x - y
        const prevK =
          k === -d || (k !== d && prev[k - 1 + (d - 1)] < prev[k + 1 + (d - 1)])
            ? k + 1
            : k - 1
        const prevX = prev[prevK + (d - 1)]
        const prevY = prevX - prevK

        while (x > prevX && y > prevY) {
          midOpsRev.push({ op: 'eq', text: aMid[x - 1] })
          x--
          y--
        }

        if (x === prevX) {
          midOpsRev.push({ op: 'add', text: bMid[y - 1] })
          y--
        } else {
          midOpsRev.push({ op: 'del', text: aMid[x - 1] })
          x--
        }
      }

      while (x > 0 && y > 0) {
        midOpsRev.push({ op: 'eq', text: aMid[x - 1] })
        x--
        y--
      }

      for (let i = midOpsRev.length - 1; i >= 0; i--) {
        ops.push(midOpsRev[i])
      }
    }
  }

  for (let i = n - suffix; i < n; i++) {
    ops.push({ op: 'eq', text: a[i] })
  }

  return ops
}

function tokenizeInline(line: string): string[] {
  return line.split(/(\s+|\\[A-Za-z]+|[{}()[\],.;:!?])/).filter((t) => t.length > 0)
}

export function computeWordDiff(
  oldLine: string,
  newLine: string,
): { oldTokens: DiffToken[]; newTokens: DiffToken[] } {
  if (oldLine === newLine) {
    return {
      oldTokens: oldLine ? [{ text: oldLine, highlight: false }] : [],
      newTokens: newLine ? [{ text: newLine, highlight: false }] : [],
    }
  }

  const a = tokenizeInline(oldLine)
  const b = tokenizeInline(newLine)
  const ops = computeDiffOps(a, b)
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
  const ops = computeDiffOps(oldLines, newLines)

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
