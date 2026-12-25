import { isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  Copy,
  ExternalLink,
  ImageOff,
  Maximize2,
  WrapText,
  X,
} from 'lucide-react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useI18n } from '../i18n'
import { copyToClipboard } from '../utils/clipboard'

interface MarkdownBodyProps {
  content: string
  repoId?: string
  className?: string
  compact?: boolean
}

const PUNCT_RE = /[\p{P}\p{S}]/u
const LOCAL_IMAGE_PATH_RE =
  /(?:file:\/\/)?((?:\/|~\/)[^\s`'")\]<>]+?\.(?:png|jpe?g|webp|gif|svg))(?=$|[\s`'")\]<>.,;:，。；：！？）】」』])/gi
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(([^)]+)\)/g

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

function getBasename(pathStr: string): string {
  const cleaned = pathStr.split('?')[0].replace(/\/+$/, '')
  const parts = cleaned.split('/')
  return parts[parts.length - 1] || cleaned
}

/**
 * Detects bare or backtick-wrapped local image paths (and file:/// image links)
 * outside fenced code blocks and injects clean Markdown image syntax underneath
 * so agent-generated plots render inline automatically without duplicating existing `![](...)`.
 */
export function expandLocalImagePaths(markdown: string): string {
  if (!markdown) return markdown

  const lines = markdown.split('\n')
  const out: string[] = []
  let inFence = false

  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      out.push(line)
      continue
    }
    if (inFence) {
      out.push(line)
      continue
    }

    // Collect paths already explicitly embedded as Markdown images on this line
    const alreadyEmbedded = new Set<string>()
    for (const m of line.matchAll(MARKDOWN_IMAGE_RE)) {
      const target = (m[1] || '').trim().replace(/^file:\/\//i, '')
      if (target) alreadyEmbedded.add(target)
    }

    // Find bare / backtick-wrapped / file:// local image paths on this line
    const discovered: string[] = []
    const seenOnLine = new Set<string>()
    for (const m of line.matchAll(LOCAL_IMAGE_PATH_RE)) {
      const candidate = (m[1] || '').trim()
      if (!candidate) continue
      if (candidate.startsWith('/api/attachments/') || candidate.startsWith('/api/local-image')) {
        continue
      }
      if (alreadyEmbedded.has(candidate) || seenOnLine.has(candidate)) continue
      seenOnLine.add(candidate)
      discovered.push(candidate)
    }

    out.push(line)

    if (discovered.length > 0) {
      // Preserve list item indentation so injecting preview cards never breaks numbered lists
      const listMatch = line.match(/^(\s*)(?:[-*+]|\d+\.)\s+/)
      const indent = listMatch ? `${listMatch[1]}  ` : ''
      for (const imgPath of discovered) {
        const label = getBasename(imgPath)
        out.push('')
        out.push(`${indent}![${label}](<${imgPath}>)`)
      }
    }
  }

  return out.join('\n')
}

export function resolveImageSrc(rawSrc: string | undefined, repoId?: string): string {
  if (!rawSrc) return ''
  const trimmed = rawSrc.trim()
  if (
    trimmed.startsWith('/api/attachments/') ||
    trimmed.startsWith('/api/local-image') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://')
  ) {
    return trimmed
  }

  let cleanPath = trimmed
  if (cleanPath.toLowerCase().startsWith('file://')) {
    cleanPath = cleanPath.replace(/^file:\/\//i, '')
    try {
      cleanPath = decodeURIComponent(cleanPath)
    } catch {
      // keep raw path if not URI-encoded
    }
  }

  if (
    cleanPath.startsWith('/') ||
    cleanPath.startsWith('~/') ||
    (repoId && /\.(?:png|jpe?g|webp|gif|svg)$/i.test(cleanPath))
  ) {
    const qs = new URLSearchParams({ path: cleanPath })
    if (repoId) qs.set('repo_id', repoId)
    return `/api/local-image?${qs.toString()}`
  }

  return trimmed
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

function FigurePreviewCard({
  src,
  alt,
  repoId,
}: {
  src?: string
  alt?: string
  repoId?: string
}) {
  const { t } = useI18n()
  const [failed, setFailed] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)

  const resolvedSrc = useMemo(() => resolveImageSrc(src, repoId), [src, repoId])
  const caption = alt?.trim() || getBasename(src || resolvedSrc || 'figure')

  useEffect(() => {
    setFailed(false)
  }, [resolvedSrc])

  useEffect(() => {
    if (!lightboxOpen) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false)
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [lightboxOpen])

  if (!resolvedSrc) return null

  if (failed) {
    return (
      <span className="my-1 inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#161b22] px-2.5 py-1 font-mono text-[11px] text-[#8b949e]">
        <ImageOff className="h-3.5 w-3.5 shrink-0 text-[#6e7681]" />
        <span className="truncate">{caption}</span>
        <span className="text-[10px] text-[#6e7681]">({t('img.unavailable')})</span>
      </span>
    )
  }

  return (
    <>
      <span
        data-figure-preview-card="true"
        className="my-2.5 block overflow-hidden rounded-lg border border-slate-700/80 bg-slate-950/70 p-2"
      >
        <span className="block overflow-hidden rounded bg-white p-1.5">
          <img
            src={resolvedSrc}
            alt={caption}
            loading="lazy"
            onClick={() => setLightboxOpen(true)}
            onError={() => setFailed(true)}
            className="mx-auto max-h-[380px] w-full cursor-zoom-in object-contain"
          />
        </span>

        <span className="mt-2 flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] text-[#8b949e]">
          <span className="min-w-0 truncate font-mono text-[11px] text-[#c9d1d9]" title={caption}>
            {caption}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#161b22] px-2 py-0.5 text-[10px] font-medium text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-200"
            >
              <Maximize2 className="h-2.5 w-2.5" />
              {t('img.zoom')}
            </button>
            <a
              href={resolvedSrc}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#161b22] px-2 py-0.5 text-[10px] font-medium text-sky-300 hover:border-sky-500/50 hover:text-sky-200"
            >
              {t('img.openTab')}
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          </span>
        </span>
      </span>

      {lightboxOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={caption}
            data-figure-lightbox="true"
            onClick={() => setLightboxOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-5 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[92vh] max-w-[94vw] flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
            >
              <div className="flex items-center justify-between gap-3 border-b border-[#262c36] px-4 py-2.5">
                <span className="truncate font-mono text-xs font-semibold text-[#e6edf3]">
                  {caption}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <a
                    href={resolvedSrc}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-[#2a313c]"
                  >
                    {t('img.openTab')}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setLightboxOpen(false)}
                    title={t('img.close')}
                    className="rounded-md border border-[#30363d] bg-[#21262d] p-1 text-[#c9d1d9] hover:bg-[#2a313c] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-auto bg-[#0d1117] p-4">
                <div className="inline-block rounded-lg bg-white p-2 shadow-xl">
                  <img
                    src={resolvedSrc}
                    alt={caption}
                    className="max-h-[78vh] max-w-[86vw] object-contain"
                  />
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}

export function MarkdownBody({
  content,
  repoId,
  className = '',
  compact = false,
}: MarkdownBodyProps) {
  const prepared = useMemo(
    () => normalizeCjkEmphasis(expandLocalImagePaths(content)),
    [content],
  )

  if (!prepared.trim()) return null

  return (
    <div
      className={`text-xs leading-relaxed text-[#e6edf3] ${
        compact ? 'space-y-1.5' : 'space-y-2'
      } ${className}`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url, key) => {
          const trimmed = url.trim()
          if (
            key === 'src' &&
            (trimmed.toLowerCase().startsWith('file://') ||
              trimmed.toLowerCase().startsWith('data:image/'))
          ) {
            return trimmed
          }
          return defaultUrlTransform(url)
        }}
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
          img: ({ src, alt }) => <FigurePreviewCard src={src} alt={alt} repoId={repoId} />,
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
        {prepared}
      </ReactMarkdown>
    </div>
  )
}
