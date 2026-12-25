import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FileSearch,
  GitPullRequest,
  Loader2,
  Maximize2,
  Undo2,
  User,
  X,
} from 'lucide-react'
import { useI18n } from '../i18n'
import type { ChangeReceipt } from '../types'
import { MarkdownBody, resolveImageSrc } from './MarkdownBody'

interface ChangeReceiptCardProps {
  change: ChangeReceipt
  repoId: string
  onRevert?: (changeId: string) => Promise<void>
  onOpenPR?: (prId: string) => void
  onLocateFile?: (file: string) => void
}

function formatTime(iso: string): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso.slice(0, 16)
    const mo = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    return `${mo}-${dd} ${hh}:${mm}`
  } catch {
    return iso
  }
}

export function ChangeReceiptCard({
  change,
  repoId,
  onRevert,
  onOpenPR,
  onLocateFile,
}: ChangeReceiptCardProps) {
  const { t } = useI18n()
  const [reverting, setReverting] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  const [lightbox, setLightbox] = useState<{ src: string; caption: string } | null>(null)

  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox])

  const isApplied = change.status === 'applied'
  const isAgent = change.author === 'agent'
  const hasImages = change.before_images.length > 0 || change.after_images.length > 0
  const firstTexFile = change.files_changed.find((f) => f.endsWith('.tex'))

  const handleRevert = async () => {
    if (!onRevert) return
    setReverting(true)
    try {
      await onRevert(change.id)
    } finally {
      setReverting(false)
    }
  }

  return (
    <>
      <div
        data-change-receipt-card="true"
        data-change-id={change.id}
        className={`overflow-hidden rounded-lg border ${
          isApplied
            ? 'border-teal-500/40 bg-gradient-to-br from-teal-950/35 via-[#131a21] to-[#11161f]'
            : 'border-[#30363d] bg-[#13171f]/80 opacity-80'
        }`}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#21262d] px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${
                isApplied
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                  : 'border-zinc-600/50 bg-zinc-700/30 text-zinc-300'
              }`}
            >
              {isApplied ? (
                <CheckCircle2 className="h-3 w-3 text-emerald-400" />
              ) : (
                <Undo2 className="h-3 w-3 text-zinc-400" />
              )}
              {isApplied ? t('changes.appliedBadge') : t('changes.revertedBadge')}
            </span>

            <span
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                isAgent
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
              }`}
            >
              {isAgent ? <Bot className="h-2.5 w-2.5" /> : <User className="h-2.5 w-2.5" />}
              {isAgent ? t('comment.authorAgent') : t('comment.authorUser')}
            </span>

            {change.pr_id && onOpenPR && (
              <button
                type="button"
                onClick={() => onOpenPR(change.pr_id!)}
                className="inline-flex items-center gap-1 rounded border border-indigo-500/35 bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200 hover:bg-indigo-500/20"
              >
                <GitPullRequest className="h-2.5 w-2.5" />
                {change.pr_id}
              </button>
            )}

            <span className="font-mono text-[10px] text-[#6e7681]">
              {formatTime(change.created_at)}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {firstTexFile && onLocateFile && (
              <button
                type="button"
                onClick={() => onLocateFile(firstTexFile)}
                className="inline-flex items-center gap-1 rounded border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-[10px] font-medium text-purple-200 hover:bg-purple-500/20"
              >
                <FileSearch className="h-3 w-3" />
                {t('overview.locatePdf')}
              </button>
            )}

            {isApplied && change.can_revert && onRevert && (
              <button
                type="button"
                disabled={reverting}
                onClick={() => void handleRevert()}
                className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
              >
                {reverting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Undo2 className="h-3 w-3" />
                )}
                {t('changes.undoBtn')}
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="space-y-2.5 p-3.5">
          <MarkdownBody content={change.summary} repoId={repoId} compact />

          {/* Modified Files Pills */}
          {change.files_changed.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {change.files_changed.map((f) => (
                <span
                  key={f}
                  className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[11px] text-[#c9d1d9]"
                >
                  <FileCode2 className="h-3 w-3 text-teal-400" />
                  {f}
                </span>
              ))}
            </div>
          )}

          {/* Side-by-Side Before / After Images */}
          {hasImages && (
            <div
              className={`grid gap-2.5 ${
                change.before_images.length > 0 && change.after_images.length > 0
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-1'
              }`}
            >
              {change.before_images.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-[#262c36] bg-[#0d1117]/80 p-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#8b949e]">
                    {t('changes.before')}
                  </div>
                  {change.before_images.map((raw, idx) => {
                    const src = resolveImageSrc(raw, repoId)
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setLightbox({ src, caption: `${t('changes.before')} — ${raw}` })}
                        className="group relative block w-full overflow-hidden rounded bg-white p-1.5 text-left"
                      >
                        <img
                          src={src}
                          alt={t('changes.before')}
                          loading="lazy"
                          className="mx-auto max-h-56 w-full object-contain"
                        />
                        <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition group-hover:opacity-100">
                          <Maximize2 className="h-2.5 w-2.5" />
                          {t('img.zoom')}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}

              {change.after_images.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-teal-500/35 bg-[#0d1117]/80 p-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-teal-300">
                    {t('changes.after')}
                  </div>
                  {change.after_images.map((raw, idx) => {
                    const src = resolveImageSrc(raw, repoId)
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setLightbox({ src, caption: `${t('changes.after')} — ${raw}` })}
                        className="group relative block w-full overflow-hidden rounded bg-white p-1.5 text-left"
                      >
                        <img
                          src={src}
                          alt={t('changes.after')}
                          loading="lazy"
                          className="mx-auto max-h-56 w-full object-contain"
                        />
                        <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition group-hover:opacity-100">
                          <Maximize2 className="h-2.5 w-2.5" />
                          {t('img.zoom')}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* Collapsible Unified Diff Preview */}
          {change.diff_text && change.diff_text.trim().length > 0 && (
            <div className="rounded-md border border-[#262c36] bg-[#0d1117]">
              <button
                type="button"
                onClick={() => setShowDiff((s) => !s)}
                className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-[#8b949e] hover:text-[#e6edf3]"
              >
                {showDiff ? (
                  <ChevronDown className="h-3.5 w-3.5 text-sky-400" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                {showDiff ? t('changes.hideDiff') : t('changes.viewDiff')}
              </button>
              {showDiff && (
                <pre className="max-h-64 overflow-auto border-t border-[#21262d] p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                  {change.diff_text.split('\n').map((line, i) => {
                    const cls =
                      line.startsWith('+') && !line.startsWith('+++')
                        ? 'text-emerald-300 bg-emerald-500/10'
                        : line.startsWith('-') && !line.startsWith('---')
                          ? 'text-red-300 bg-red-500/10'
                          : line.startsWith('@@')
                            ? 'text-sky-300'
                            : 'text-[#9da7b3]'
                    return (
                      <div key={i} className={`px-1 ${cls}`}>
                        {line || '\u00A0'}
                      </div>
                    )
                  })}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Fullscreen Lightbox for Before / After Figures */}
      {lightbox &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            data-figure-lightbox="true"
            onClick={() => setLightbox(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-5 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[92vh] max-w-[94vw] flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
            >
              <div className="flex items-center justify-between gap-3 border-b border-[#262c36] px-4 py-2.5">
                <span className="truncate font-mono text-xs font-semibold text-[#e6edf3]">
                  {lightbox.caption}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <a
                    href={lightbox.src}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-[#2a313c]"
                  >
                    {t('img.openTab')}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setLightbox(null)}
                    className="rounded-md border border-[#30363d] bg-[#21262d] p-1 text-[#c9d1d9] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-auto bg-[#0d1117] p-4">
                <div className="inline-block rounded-lg bg-white p-2 shadow-xl">
                  <img
                    src={lightbox.src}
                    alt={lightbox.caption}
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
