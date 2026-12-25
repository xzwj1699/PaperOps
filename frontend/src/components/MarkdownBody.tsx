import { isValidElement, useMemo, useState, type ReactNode } from 'react'
import { Check, Copy, WrapText } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useI18n } from '../i18n'
import { copyToClipboard } from '../utils/clipboard'

interface MarkdownBodyProps {
  content: string
  className?: string
  compact?: boolean
}

const PUNCT_RE = /[\p{P}\p{S}]/u

/**
 * CommonMark flanking-delimiter rules break `**...**` when CJK punctuation
 * or inline code touches `**` adjacent to non-space CJK characters (e.g.
 * `**最小改动（推荐）**可以` or `建议**「保留」**此处`).
 * This pre-pass preserves fenced code blocks and inline code spans untouched
 * while padding only broken CJK boundary delimiters so `<strong>` renders cleanly.
 */
export function normalizeCjkEmphasis(markdown: string): string {
  if (!markdown || !markdown.includes('**')) return markdown

  const lines = markdown.split('\n')
  let inFence = false

  return lines
    .map((line) => {
      if (/^\s*(`{3,}|~{3,})/.test(line)) {
        inFence = !inFence
        return line
      }
      if (inFence || !line.includes('**')) return line

      // Mask inline code spans so bold spans wrapping `code` remain intact
      const codeTokens: string[] = []
      let masked = ''
      let i = 0
      while (i < line.length) {
        if (line[i] === '`') {
          let ticks = 0
          while (i + ticks < line.length && line[i + ticks] === '`') ticks++
          const closeIdx = line.indexOf('`'.repeat(ticks), i + ticks)
          if (closeIdx !== -1) {
            const idx = codeTokens.length
            codeTokens.push(line.slice(i, closeIdx + ticks))
            masked += `\uE000C${idx}\uE001`
            i = closeIdx + ticks
            continue
          }
        }
        masked += line[i++]
      }

      const isPunct = (ch: string) => Boolean(ch) && PUNCT_RE.test(ch)
      const isSpace = (ch: string) => !ch || /\s/.test(ch)

      const fixed = masked.replace(
        /\*\*([^\n]+?)\*\*/g,
        (match, inner: string, offset: number, full: string) => {
          if (!inner || inner.startsWith(' ') || inner.endsWith(' ') || /^\*+$/.test(inner)) {
            return match
          }
          const before = offset > 0 ? full[offset - 1] : ''
          const after = offset + match.length < full.length ? full[offset + match.length] : ''
          if (before === '*' || after === '*') return match

          const firstChar = inner[0] === '\uE000' ? '`' : inner[0]
          const lastChar = inner[inner.length - 1] === '\uE001' ? '`' : inner[inner.length - 1]

          const needLeading = !isSpace(before) && !isPunct(before) && isPunct(firstChar)
          const needTrailing = !isSpace(after) && !isPunct(after) && isPunct(lastChar)

          return `${needLeading ? ' ' : ''}**${inner}**${needTrailing ? ' ' : ''}`
        },
      )

      return fixed.replace(/\uE000C(\d+)\uE001/g, (_, idx) => codeTokens[Number(idx)])
    })
    .join('\n')
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children)
  }
  return ''
}

function extractLang(node: ReactNode): string | null {
  if (isValidElement<{ className?: string }>(node) && typeof node.props.className === 'string') {
    const match = node.props.className.match(/language-([A-Za-z0-9_-]+)/)
    if (match) return match[1]
  }
  return null
}

function FencedCodeBlock({ children }: { children?: ReactNode }) {
  const { lang } = useI18n()
  const [wrap, setWrap] = useState(true)
  const [copied, setCopied] = useState(false)

  const codeLang = extractLang(children)

  const handleCopy = async () => {
    const raw = extractText(children).replace(/\n$/, '')
    if (!raw) return
    await copyToClipboard(raw)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="overflow-hidden rounded-lg border border-[#30363d] bg-[#0d1117]">
      <div className="flex items-center justify-between gap-2 border-b border-[#21262d] bg-[#161b22]/90 px-2.5 py-1 text-[10px] text-[#8b949e]">
        <span className="font-mono uppercase tracking-wide text-[#8b949e]">
          {codeLang || 'code'}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 transition ${
              wrap
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <WrapText className="h-2.5 w-2.5" />
            {lang === 'en' ? (wrap ? 'Wrap' : 'No Wrap') : wrap ? '折行' : '不折行'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-1.5 py-0.5 text-[#c9d1d9] hover:border-sky-500/40 hover:text-sky-200"
          >
            {copied ? (
              <>
                <Check className="h-2.5 w-2.5 text-emerald-400" />
                {lang === 'en' ? 'Copied' : '已复制'}
              </>
            ) : (
              <>
                <Copy className="h-2.5 w-2.5" />
                {lang === 'en' ? 'Copy' : '复制'}
              </>
            )}
          </button>
        </div>
      </div>
      <pre
        className={`px-3 py-2.5 font-mono text-[12px] leading-relaxed text-[#e6edf3] [&>code]:block [&>code]:border-0 [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[#e6edf3] ${
          wrap
            ? 'whitespace-pre-wrap break-words [&>code]:whitespace-pre-wrap [&>code]:break-words'
            : 'overflow-x-auto whitespace-pre [&>code]:whitespace-pre'
        }`}
      >
        {children}
      </pre>
    </div>
  )
}

export function MarkdownBody({ content, className = '', compact = false }: MarkdownBodyProps) {
  const normalized = useMemo(() => normalizeCjkEmphasis(content), [content])

  if (!normalized.trim()) return null

  return (
    <div
      className={`text-xs leading-relaxed text-[#e6edf3] ${
        compact ? 'space-y-1.5' : 'space-y-2'
      } ${className}`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="leading-relaxed break-words">{children}</p>,
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-100">{children}</strong>
          ),
          em: ({ children }) => <em className="italic text-slate-200">{children}</em>,
          del: ({ children }) => <del className="text-slate-400 line-through">{children}</del>,
          h1: ({ children }) => (
            <h1 className="mt-2 text-sm font-bold text-slate-100">{children}</h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-2 text-[13px] font-semibold text-slate-100">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-1.5 text-xs font-semibold text-slate-100">{children}</h3>
          ),
          ul: ({ children }) => (
            <ul className="list-disc space-y-1 pl-5 marker:text-slate-500">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1 pl-5 marker:text-slate-400">{children}</ol>
          ),
          li: ({ children }) => (
            <li className="leading-relaxed [&>ol]:mt-1 [&>p]:inline [&>ul]:mt-1">{children}</li>
          ),
          blockquote: ({ children }) => (
            <blockquote className="rounded-r border-l-2 border-indigo-500/60 bg-indigo-500/[0.06] py-1 pr-2.5 pl-3 text-slate-300">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-2 border-[#262c36]" />,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-sky-400 underline underline-offset-2 hover:text-sky-300"
            >
              {children}
            </a>
          ),
          pre: ({ children }) => <FencedCodeBlock>{children}</FencedCodeBlock>,
          code: ({ children }) => (
            <code className="rounded border border-slate-700/70 bg-slate-800/90 px-1.5 py-0.5 font-mono text-[12px] break-words text-emerald-300">
              {children}
            </code>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto rounded-md border border-[#30363d]">
              <table className="w-full border-collapse text-left text-[11px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-[#30363d] bg-[#161b22] text-slate-200">
              {children}
            </thead>
          ),
          tbody: ({ children }) => <tbody className="divide-y divide-[#21262d]">{children}</tbody>,
          th: ({ children }) => <th className="px-2.5 py-1.5 font-semibold">{children}</th>,
          td: ({ children }) => <td className="px-2.5 py-1.5 text-slate-300">{children}</td>,
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  )
}
