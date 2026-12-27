import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  FileCode2,
  GitPullRequest,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { ToastAction } from './Toast'

export interface WriteInlineAiSelection {
  file: string
  lineStart: number
  lineEnd: number
  text: string
}

interface WriteInlineAiModalProps {
  open: boolean
  repoId: string
  selection: WriteInlineAiSelection | null
  onClose: () => void
  onOpenThread?: (issueId: string) => void
  onWorkspaceMutated?: () => void
  onToast: (
    type: 'success' | 'error' | 'info',
    title: string,
    detail?: string,
    action?: ToastAction,
  ) => void
}

export function WriteInlineAiModal({
  open,
  repoId,
  selection,
  onClose,
  onOpenThread,
  onWorkspaceMutated,
  onToast,
}: WriteInlineAiModalProps) {
  const { lang, t } = useI18n()
  const [prompt, setPrompt] = useState('')
  const [mode, setMode] = useState<'discuss' | 'propose'>('propose')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setPrompt('')
    setMode('propose')
    setError(null)
    const raf = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(raf)
  }, [open, selection?.file, selection?.lineStart, selection?.lineEnd])

  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [open, onClose])

  if (!open || !selection || typeof document === 'undefined') return null

  const rangeLabel =
    selection.lineEnd > selection.lineStart
      ? `${selection.file}:L${selection.lineStart}–L${selection.lineEnd}`
      : `${selection.file}:L${selection.lineStart}`

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const trimmed = prompt.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const created = await api.createIssue(repoId, {
        title: trimmed.length > 90 ? `${trimmed.slice(0, 87)}...` : trimmed,
        rationale: trimmed,
        file: selection.file,
        line_start: selection.lineStart,
        line_end: selection.lineEnd,
        snippet: selection.text.slice(0, 1200),
        source: 'user',
        severity: 'minor',
        trigger_agent: false,
      })

      const cmt = await api.createComment(repoId, {
        target_type: 'issue',
        target_id: created.issue.id,
        body: trimmed,
        kind: mode === 'propose' ? 'request_pr' : 'comment',
        author: 'user',
        trigger_agent: true,
      })

      onWorkspaceMutated?.()
      onClose()

      const woke = Boolean(cmt.dispatched || cmt.watcher_connected)
      onToast(
        'success',
        mode === 'propose'
          ? lang === 'en'
            ? 'Sent proposal request to Agent'
            : '已发送生成提案请求给 Agent'
          : lang === 'en'
            ? 'Sent discussion prompt to Agent'
            : '已发送讨论问题给 Agent',
        woke
          ? rangeLabel
          : lang === 'en'
            ? `${rangeLabel} · Queued (start live watch for automatic replies)`
            : `${rangeLabel} · 已入队（开启实时监听后自动回复）`,
        onOpenThread
          ? {
              label: t('write.aiViewThread'),
              onClick: () => onOpenThread(created.issue.id),
            }
          : undefined,
      )
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to send request'
            : '发送请求失败',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return createPortal(
    <div
      data-write-inline-ai-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[500] flex items-start justify-center bg-black/60 px-4 pt-[15vh] backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--po-border)] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span className="text-xs font-semibold text-[var(--po-text-primary)]">
              {t('write.aiModalTitle')}
            </span>
            <span
              data-write-ai-range="true"
              className="inline-flex items-center gap-1 truncate rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--po-text-secondary)]"
            >
              <FileCode2 className="h-3 w-3 shrink-0 text-sky-400" />
              {rangeLabel}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {selection.text.trim() && (
            <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--po-text-muted)]">
              {selection.text.trim()}
            </pre>
          )}

          {error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
              {error}
            </div>
          )}

          <input
            ref={inputRef}
            type="text"
            data-write-ai-input="true"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && prompt.trim() && !submitting) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
            placeholder={t('write.aiModalPlaceholder')}
            className="w-full rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 text-xs text-[var(--po-text-primary)] placeholder-[var(--po-text-faint)] focus:border-sky-500 focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Dual-Intent Mode Toggle: 讨论 vs 生成提案 */}
            <div
              role="group"
              className="po-select-segmented inline-flex items-center rounded-lg p-0.5 text-[11px]"
            >
              <button
                type="button"
                data-write-ai-mode="discuss"
                onClick={() => setMode('discuss')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                  mode === 'discuss' ? 'po-select-seg-active' : 'po-select-seg-idle'
                }`}
              >
                <MessageSquare className="h-3 w-3" />
                {t('write.aiModeDiscuss')}
              </button>
              <button
                type="button"
                data-write-ai-mode="propose"
                onClick={() => setMode('propose')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                  mode === 'propose' ? 'po-select-seg-active' : 'po-select-seg-idle'
                }`}
              >
                <GitPullRequest className="h-3 w-3" />
                {t('write.aiModePropose')}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] text-[var(--po-text-faint)]">⌘↵</span>
              <button
                type="submit"
                data-write-ai-submit="true"
                disabled={!prompt.trim() || submitting}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                {t('write.aiSend')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
