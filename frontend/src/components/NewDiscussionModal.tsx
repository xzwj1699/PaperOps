import { useEffect, useState } from 'react'
import { Bot, GitPullRequest, Loader2, MessageSquarePlus, User, X } from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { CreateIssuePayload, IssueSeverity, ParticipantInfo } from '../types'
import { CustomSelect } from './CustomSelect'

interface NewDiscussionModalProps {
  open: boolean
  repoId: string
  sectionFiles: string[]
  onClose: () => void
  onSubmit: (payload: CreateIssuePayload) => Promise<void>
}

export function NewDiscussionModal({
  open,
  repoId,
  sectionFiles,
  onClose,
  onSubmit,
}: NewDiscussionModalProps) {
  const { lang } = useI18n()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [selectedFile, setSelectedFile] = useState('')
  const [severity, setSeverity] = useState<IssueSeverity>('major')
  const [requestPr, setRequestPr] = useState(false)
  const [participants, setParticipants] = useState<ParticipantInfo[]>([])
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle('')
    setBody('')
    setSelectedFile('')
    setSeverity('major')
    setRequestPr(false)
    let cancelled = false
    api
      .listParticipants(repoId)
      .then((list) => {
        if (!cancelled) setParticipants(list)
      })
      .catch(() => {
        if (!cancelled) setParticipants([])
      })
    return () => {
      cancelled = true
    }
  }, [open, repoId])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, submitting, onClose])

  if (!open) return null

  const insertMention = (handle: string) => {
    const tag = `@${handle} `
    setBody((prev) => {
      if (prev.includes(`@${handle}`)) return prev
      return prev ? `${prev.trimEnd()} ${tag}` : tag
    })
  }

  const canSubmit = Boolean((title.trim() || body.trim()) && !submitting)

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const cleanBody = body.trim()
      const cleanTitle = title.trim()
      await onSubmit({
        file: selectedFile || undefined,
        line_start: selectedFile ? 1 : 0,
        line_end: selectedFile ? 1 : 0,
        source: 'user',
        severity,
        title: cleanTitle || undefined,
        rationale: cleanBody || cleanTitle,
        initial_comment: cleanBody || cleanTitle,
        comment_kind: requestPr ? 'request_pr' : 'comment',
        trigger_agent: requestPr,
      })
      onClose()
    } finally {
      setSubmitting(false)
    }
  }

  const mentionCandidates = participants.filter((p) => p.handle !== 'me')

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-new-discussion-modal="true"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--po-border)] px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--po-text-primary)]">
            <MessageSquarePlus className="h-4 w-4 text-[#47A141]" />
            <span>{lang === 'en' ? 'New Discussion' : '新建讨论'}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-5 text-xs">
          <div>
            <label className="mb-1 block font-medium text-[var(--po-text-secondary)]">
              {lang === 'en' ? 'Title (optional)' : '标题（选填）'}
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                lang === 'en' ? 'Title' : '输入标题'
              }
              className="w-full rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 text-xs text-[var(--po-text-primary)] placeholder-[var(--po-text-faint)] focus:border-[#47A141] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block font-medium text-[var(--po-text-secondary)]">
              {lang === 'en' ? 'Description' : '讨论内容'}
            </label>
            <textarea
              rows={5}
              autoFocus
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
              placeholder={
                lang === 'en'
                  ? 'Write a comment, type @ to mention...'
                  : '输入内容，@ 提及协作者或 Agent...'
              }
              className="w-full resize-y rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 text-xs leading-relaxed text-[var(--po-text-primary)] placeholder-[var(--po-text-faint)] focus:border-[#47A141] focus:outline-none"
            />

            {mentionCandidates.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[var(--po-text-muted)]">
                  {lang === 'en' ? 'Mention:' : '快捷 @：'}
                </span>
                {mentionCandidates.map((p) => (
                  <button
                    key={`${p.kind}:${p.handle}`}
                    type="button"
                    onClick={() => insertMention(p.handle)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--po-text-secondary)] transition hover:border-[#47A141]/60 hover:text-[var(--po-text-primary)]"
                  >
                    {p.kind === 'agent' ? (
                      <Bot className="h-3 w-3 text-[#47A141]" />
                    ) : (
                      <User className="h-3 w-3 text-sky-500" />
                    )}
                    <span>@{p.handle}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Scope (optional)' : '关联范围（可选）'}
              </label>
              <CustomSelect<string>
                size="xs"
                value={selectedFile}
                onChange={setSelectedFile}
                options={[
                  {
                    value: '',
                    label: lang === 'en' ? 'Whole Paper (General)' : '整篇论文（通用讨论）',
                  },
                  ...sectionFiles.map((f) => ({ value: f, label: f })),
                ]}
                menuMinWidth={200}
              />
            </div>

            <div>
              <label className="mb-1 block font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Priority' : '级别'}
              </label>
              <CustomSelect<IssueSeverity>
                size="xs"
                value={severity}
                onChange={setSeverity}
                options={[
                  { value: 'major', label: 'Major' },
                  { value: 'minor', label: 'Minor' },
                  { value: 'critical', label: 'Critical' },
                ]}
                menuMinWidth={120}
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-5 py-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--po-text-secondary)]">
            <input
              type="checkbox"
              checked={requestPr}
              onChange={(e) => setRequestPr(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[var(--po-border-strong)] accent-[#47A141]"
            />
            <GitPullRequest className="h-3.5 w-3.5 text-[#47A141]" />
            <span>{lang === 'en' ? 'Request PR proposal' : '要求 Agent 提提案'}</span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
            >
              {lang === 'en' ? 'Cancel' : '取消'}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              data-new-discussion-submit="true"
              className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#3d8d38] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {lang === 'en' ? 'Create Discussion' : '发起讨论'}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
