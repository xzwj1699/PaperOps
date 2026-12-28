import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle,
  Download,
  Eye,
  FileText,
  Loader2,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Send,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { PublicShareInfoResponse } from '../types'
import { PaperOpsLogo } from './PaperOpsLogo'

interface SharePreviewViewProps {
  token: string
}

export function SharePreviewView({ token }: SharePreviewViewProps) {
  const { lang, setLang } = useI18n()
  const [info, setInfo] = useState<PublicShareInfoResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notesOpen, setNotesOpen] = useState(true)

  // Guest comment form state
  const [guestName, setGuestName] = useState(() => {
    try {
      return localStorage.getItem('paperops.guestName') || ''
    } catch {
      return ''
    }
  })
  const [pageNum, setPageNum] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState<string | null>(null)

  const loadShare = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.getPublicShareInfo(token)
      setInfo(res)
      if (!res.allow_comments) setNotesOpen(false)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Share link not found or expired.'
            : '该只读分享链接不存在或已失效。',
      )
    } finally {
      setLoading(false)
    }
  }, [lang, token])

  useEffect(() => {
    void loadShare()
  }, [loadShare])

  const handleSubmitNote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!guestName.trim() || !noteBody.trim()) {
      setPostError(
        lang === 'en'
          ? 'Please enter your name and comment.'
          : '请填写你的署名和批注内容。',
      )
      return
    }
    setPosting(true)
    setPostError(null)
    try {
      try {
        localStorage.setItem('paperops.guestName', guestName.trim())
      } catch {
        // ignore
      }
      const parsedPage = pageNum.trim() ? parseInt(pageNum.trim(), 10) : null
      await api.postPublicShareComment(token, {
        guest_name: guestName.trim(),
        body: noteBody.trim(),
        page: parsedPage && Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : null,
      })
      setNoteBody('')
      setPageNum('')
      await loadShare()
    } catch (err) {
      setPostError(err instanceof Error ? err.message : String(err))
    } finally {
      setPosting(false)
    }
  }

  const pdfUrl = `/api/share/${encodeURIComponent(token)}/pdf`

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[var(--po-bg-canvas)] text-[var(--po-text-muted)]">
        <Loader2 className="h-6 w-6 animate-spin text-[#47A141]" />
      </div>
    )
  }

  if (error || !info) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-[var(--po-bg-canvas)] p-6 text-center">
        <AlertCircle className="h-10 w-10 text-red-500" />
        <h1 className="text-base font-semibold text-[var(--po-text-primary)]">
          {lang === 'en' ? 'Read-Only Preview Unavailable' : '只读预览链接不可用'}
        </h1>
        <p className="max-w-md text-xs text-[var(--po-text-muted)]">{error}</p>
      </div>
    )
  }

  return (
    <div
      data-share-preview="true"
      className="flex h-screen flex-col bg-[var(--po-bg-canvas)] text-[var(--po-text-primary)]"
    >
      {/* Topbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--po-border)] bg-[var(--po-bg-surface)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <PaperOpsLogo className="h-6 w-6 shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold text-[var(--po-text-primary)]">
                {info.paper_name}
              </h1>
              {info.venue && info.venue !== 'generic' && (
                <span className="rounded bg-[var(--po-bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--po-text-muted)]">
                  {info.venue}
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                <Eye className="h-3 w-3" />
                {lang === 'en' ? 'Read-Only Preview' : '免注册只读预览'}
              </span>
            </div>
            {info.label && (
              <div className="text-[11px] text-[var(--po-text-muted)]">{info.label}</div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            className="rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
          >
            {lang === 'zh' ? 'EN' : '中文'}
          </button>

          {info.pdf_available && (
            <a
              href={pdfUrl}
              download={`${info.paper_name}.pdf`}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--po-text-primary)] hover:bg-[var(--po-bg-hover)]"
            >
              <Download className="h-3.5 w-3.5 text-[#47A141]" />
              {lang === 'en' ? 'Download PDF' : '下载 PDF'}
            </a>
          )}

          {info.allow_comments && (
            <button
              type="button"
              onClick={() => setNotesOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#3d8d38]"
            >
              {notesOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
              {lang === 'en'
                ? `Feedback (${info.guest_notes.length})`
                : `访客批注 (${info.guest_notes.length})`}
            </button>
          )}
        </div>
      </header>

      {/* Main split body */}
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 bg-slate-100 dark:bg-[#0d1117]">
          {info.pdf_available ? (
            <iframe
              title={info.paper_name}
              src={pdfUrl}
              className="h-full w-full border-0"
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-[var(--po-text-muted)]">
              <FileText className="h-10 w-10 opacity-40" />
              <div className="text-sm font-medium text-[var(--po-text-primary)]">
                {lang === 'en'
                  ? 'No compiled PDF available yet'
                  : '该论文尚未生成最新 PDF'}
              </div>
              <p className="text-xs">
                {lang === 'en'
                  ? 'Ask the author to compile the manuscript once in PaperOps.'
                  : '请联系作者在 PaperOps 中点击一次「编译 PDF」。'}
              </p>
            </div>
          )}
        </div>

        {info.allow_comments && notesOpen && (
          <aside className="flex w-80 shrink-0 flex-col border-l border-[var(--po-border)] bg-[var(--po-bg-surface)] sm:w-96">
            <div className="border-b border-[var(--po-border)] px-4 py-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--po-text-primary)]">
                <MessageSquare className="h-3.5 w-3.5 text-[#47A141]" />
                {lang === 'en' ? 'Reviewer / Advisor Notes' : '导师 / 合作者批注'}
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--po-text-muted)]">
                {lang === 'en'
                  ? 'Leave feedback without creating an account. Notes appear directly in the authors’ Discussions.'
                  : '无需注册账号即可直接留批注，会同步进入作者工作台的讨论区。'}
              </p>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
              {info.guest_notes.length === 0 ? (
                <div className="rounded-md border border-dashed border-[var(--po-border)] px-3 py-6 text-center text-[11px] text-[var(--po-text-muted)]">
                  {lang === 'en'
                    ? 'No guest notes yet. Add the first comment below.'
                    : '暂无访客批注，可在下方输入你的建议。'}
                </div>
              ) : (
                info.guest_notes.map((note) => (
                  <div
                    key={note.id}
                    className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--po-text-primary)]">
                        {note.author_name}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--po-text-muted)]">
                        {note.created_at.slice(0, 10)}
                      </span>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap text-[var(--po-text-secondary)]">
                      {note.body}
                    </p>
                    {note.replies.length > 0 && (
                      <div className="mt-2 space-y-1.5 border-l-2 border-[#47A141]/40 pl-2.5">
                        {note.replies.map((rep) => (
                          <div key={rep.id} className="text-[11px]">
                            <span className="font-semibold text-[var(--po-text-primary)]">
                              {rep.author_name}:{' '}
                            </span>
                            <span className="text-[var(--po-text-secondary)]">{rep.body}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={handleSubmitNote}
              className="space-y-2 border-t border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3 text-xs"
            >
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder={lang === 'en' ? 'Your name *' : '你的署名 *'}
                  className="col-span-2 rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
                />
                <input
                  type="number"
                  min={1}
                  value={pageNum}
                  onChange={(e) => setPageNum(e.target.value)}
                  placeholder={lang === 'en' ? 'Page #' : '页码'}
                  className="rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2 py-1.5 text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
                />
              </div>
              <textarea
                rows={3}
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder={
                  lang === 'en'
                    ? 'Write your feedback or question for the authors...'
                    : '输入批注或修改建议（例如：第 4 页表 1 的 baseline 对比建议补充说明）...'
                }
                className="w-full resize-none rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--po-text-primary)] outline-none focus:border-[var(--po-accent)]"
              />
              {postError && <div className="text-[11px] text-red-500">{postError}</div>}
              <button
                type="submit"
                disabled={posting}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#47A141] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
              >
                {posting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                {lang === 'en' ? 'Post Feedback' : '提交批注'}
              </button>
            </form>
          </aside>
        )}
      </div>
    </div>
  )
}
