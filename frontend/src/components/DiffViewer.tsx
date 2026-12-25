import { useMemo, useState } from 'react'
import { Check, Columns2, Copy, Rows3, WrapText } from 'lucide-react'
import { useI18n } from '../i18n'
import { buildDiff, type DiffToken } from '../utils/diff'

const STORAGE_DIFF_VIEW_MODE_KEY = 'paperops.diff_view_mode'

function readStoredDiffViewMode(fallback: 'split' | 'unified'): 'split' | 'unified' {
  try {
    const saved = localStorage.getItem(STORAGE_DIFF_VIEW_MODE_KEY)
    if (saved === 'split' || saved === 'unified') return saved
  } catch {
    // ignore
  }
  return fallback
}

interface DiffViewerProps {
  file: string
  lineStart: number
  lineEnd: number
  originalText: string
  proposedText: string
  unifiedFallback?: string
  defaultViewMode?: 'split' | 'unified'
}

function TokenizedText({
  text,
  tokens,
  kind,
}: {
  text: string
  tokens?: DiffToken[]
  kind: 'del' | 'add' | 'context'
}) {
  if (!tokens || kind === 'context') {
    return <span>{text || '\u00A0'}</span>
  }
  const hlCls = kind === 'del' ? 'diff-del-word' : 'diff-add-word'
  return (
    <>
      {tokens.length === 0 ? '\u00A0' : null}
      {tokens.map((tok, i) =>
        tok.highlight ? (
          <span key={i} className={hlCls}>
            {tok.text}
          </span>
        ) : (
          <span key={i}>{tok.text}</span>
        ),
      )}
    </>
  )
}

export function DiffViewer({
  file,
  lineStart,
  lineEnd,
  originalText,
  proposedText,
  unifiedFallback,
  defaultViewMode = 'split',
}: DiffViewerProps) {
  const { lang } = useI18n()
  const [viewMode, setViewMode] = useState<'split' | 'unified'>(() =>
    readStoredDiffViewMode(defaultViewMode),
  )
  const [wrap, setWrap] = useState(true)
  const [copied, setCopied] = useState(false)

  const handleSetViewMode = (next: 'split' | 'unified') => {
    setViewMode(next)
    try {
      localStorage.setItem(STORAGE_DIFF_VIEW_MODE_KEY, next)
    } catch {
      // ignore
    }
  }

  const diff = useMemo(
    () => buildDiff(originalText, proposedText, lineStart, unifiedFallback),
    [originalText, proposedText, lineStart, unifiedFallback],
  )

  const handleCopyProposed = async () => {
    try {
      await navigator.clipboard.writeText(proposedText)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // ignore
    }
  }

  const wrapCls = wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'

  return (
    <div className="overflow-hidden rounded-lg border border-[#30363d] bg-[#0d1117]">
      {/* Diff Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262c36] bg-[#161b22] px-3 py-2">
        <div className="flex items-center gap-2.5 text-xs">
          <span className="font-mono font-medium text-[#e6edf3]">{file}</span>
          <span className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[11px] text-[#8b949e]">
            L{lineStart}–L{Math.max(lineStart, lineEnd)}
          </span>
          <span className="flex items-center gap-1.5 font-mono text-[11px]">
            <span className="text-emerald-400">+{diff.additions}</span>
            <span className="text-red-400">-{diff.deletions}</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            title={lang === 'en' ? 'Toggle line wrap' : '切换自动换行'}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition ${
              wrap
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <WrapText className="h-3 w-3" />
            {lang === 'en' ? (wrap ? 'Wrap' : 'No Wrap') : wrap ? '自动换行' : '不换行'}
          </button>

          <button
            type="button"
            onClick={() => void handleCopyProposed()}
            title={lang === 'en' ? 'Copy proposed text' : '复制修改后文本'}
            className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 text-[11px] text-[#8b949e] hover:text-[#e6edf3]"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {lang === 'en' ? (copied ? 'Copied' : 'Copy New') : copied ? '已复制' : '复制新版'}
          </button>

          <div className="ml-1 flex items-center rounded border border-[#30363d] bg-[#0d1117] p-0.5 text-[11px]">
            <button
              type="button"
              data-diff-mode="split"
              data-active={viewMode === 'split' ? 'true' : 'false'}
              onClick={() => handleSetViewMode('split')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition ${
                viewMode === 'split'
                  ? 'bg-[#262c36] text-[#e6edf3]'
                  : 'text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              <Columns2 className="h-3 w-3" />
              {lang === 'en' ? 'Side-by-Side' : '双栏对比'}
            </button>
            <button
              type="button"
              data-diff-mode="unified"
              data-active={viewMode === 'unified' ? 'true' : 'false'}
              onClick={() => handleSetViewMode('unified')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition ${
                viewMode === 'unified'
                  ? 'bg-[#262c36] text-[#e6edf3]'
                  : 'text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              <Rows3 className="h-3 w-3" />
              {lang === 'en' ? 'Unified' : '单栏对比'}
            </button>
          </div>
        </div>
      </div>

      {/* Diff Body */}
      <div className="overflow-x-auto font-mono text-[12px] leading-[1.6]">
        {viewMode === 'split' ? (
          <table className="w-full table-fixed border-collapse">
            <colgroup>
              <col className="w-11" />
              <col className="w-5" />
              <col className="w-[calc(50%-4rem)]" />
              <col className="w-11" />
              <col className="w-5" />
              <col className="w-[calc(50%-4rem)]" />
            </colgroup>
            <tbody>
              {diff.split.map((row, idx) => {
                const lBg =
                  row.left.type === 'del'
                    ? 'diff-del-bg'
                    : row.left.type === 'empty'
                      ? 'diff-empty-bg'
                      : ''
                const lGutter =
                  row.left.type === 'del'
                    ? 'diff-del-gutter'
                    : 'bg-[#0d1117] text-[#484f58]'
                const rBg =
                  row.right.type === 'add'
                    ? 'diff-add-bg'
                    : row.right.type === 'empty'
                      ? 'diff-empty-bg'
                      : ''
                const rGutter =
                  row.right.type === 'add'
                    ? 'diff-add-gutter'
                    : 'bg-[#0d1117] text-[#484f58]'

                return (
                  <tr key={idx} className="align-top hover:brightness-110">
                    {/* Left line number */}
                    <td
                      className={`select-none border-r border-[#21262d] px-2 py-0.5 text-right text-[11px] ${lGutter}`}
                    >
                      {row.left.lineNo ?? ''}
                    </td>
                    {/* Left sign */}
                    <td
                      className={`select-none px-1 py-0.5 text-center text-[11px] ${lBg} ${
                        row.left.type === 'del' ? 'text-red-400' : 'text-transparent'
                      }`}
                    >
                      {row.left.type === 'del' ? '-' : ''}
                    </td>
                    {/* Left content */}
                    <td
                      className={`border-r border-[#262c36] px-2 py-0.5 text-[#e6edf3] ${lBg} ${wrapCls}`}
                    >
                      {row.left.type === 'empty' ? (
                        '\u00A0'
                      ) : (
                        <TokenizedText
                          text={row.left.text}
                          tokens={row.left.tokens}
                          kind={row.left.type === 'del' ? 'del' : 'context'}
                        />
                      )}
                    </td>

                    {/* Right line number */}
                    <td
                      className={`select-none border-r border-[#21262d] px-2 py-0.5 text-right text-[11px] ${rGutter}`}
                    >
                      {row.right.lineNo ?? ''}
                    </td>
                    {/* Right sign */}
                    <td
                      className={`select-none px-1 py-0.5 text-center text-[11px] ${rBg} ${
                        row.right.type === 'add' ? 'text-emerald-400' : 'text-transparent'
                      }`}
                    >
                      {row.right.type === 'add' ? '+' : ''}
                    </td>
                    {/* Right content */}
                    <td className={`px-2 py-0.5 text-[#e6edf3] ${rBg} ${wrapCls}`}>
                      {row.right.type === 'empty' ? (
                        '\u00A0'
                      ) : (
                        <TokenizedText
                          text={row.right.text}
                          tokens={row.right.tokens}
                          kind={row.right.type === 'add' ? 'add' : 'context'}
                        />
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <table className="w-full border-collapse">
            <colgroup>
              <col className="w-11" />
              <col className="w-11" />
              <col className="w-6" />
              <col />
            </colgroup>
            <tbody>
              {diff.unified.map((line, idx) => {
                const rowBg =
                  line.type === 'del'
                    ? 'diff-del-bg'
                    : line.type === 'add'
                      ? 'diff-add-bg'
                      : ''
                const gutterCls =
                  line.type === 'del'
                    ? 'diff-del-gutter'
                    : line.type === 'add'
                      ? 'diff-add-gutter'
                      : 'bg-[#0d1117] text-[#484f58]'
                const sign = line.type === 'del' ? '-' : line.type === 'add' ? '+' : ' '
                const signCls =
                  line.type === 'del'
                    ? 'text-red-400'
                    : line.type === 'add'
                      ? 'text-emerald-400'
                      : 'text-transparent'

                return (
                  <tr key={idx} className="align-top hover:brightness-110">
                    <td
                      className={`select-none border-r border-[#21262d] px-2 py-0.5 text-right text-[11px] ${gutterCls}`}
                    >
                      {line.oldLineNo ?? ''}
                    </td>
                    <td
                      className={`select-none border-r border-[#21262d] px-2 py-0.5 text-right text-[11px] ${gutterCls}`}
                    >
                      {line.newLineNo ?? ''}
                    </td>
                    <td className={`select-none px-1.5 py-0.5 text-center text-[11px] ${rowBg} ${signCls}`}>
                      {sign}
                    </td>
                    <td className={`px-2 py-0.5 text-[#e6edf3] ${rowBg} ${wrapCls}`}>
                      <TokenizedText
                        text={line.text}
                        tokens={line.tokens}
                        kind={line.type}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
