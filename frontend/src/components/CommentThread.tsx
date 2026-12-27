import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
  Check,
  Clock,
  Copy,
  GitPullRequest,
  Loader2,
  MessageSquare,
  Send,
  Shield,
  Sparkles,
  Trash2,
  User,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import { MarkdownBody } from './MarkdownBody'
import type {
  AgentStatus,
  CommentAuthor,
  CommentKind,
  CommentTargetType,
  ReviewComment,
} from '../types'
import { copyToClipboard, WATCH_TRIGGER_CMD } from '../utils/clipboard'

interface CommentThreadProps {
  repoId: string
  targetType: CommentTargetType
  targetId: string
  agentStatus: AgentStatus | null
  onOpenPR?: (prId: string) => void
  onCommentsMutated?: () => void
  onAgentAnswered?: (hasLinkedPr: boolean) => void
  onLinkedPrSeen?: (linkedPrIds: string[]) => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const AUTHOR_META: Record<
  CommentAuthor,
  { labelKey: string; badgeCls: string; avatarCls: string; icon: typeof User }
> = {
  user: {
    labelKey: 'comment.authorUser',
    badgeCls: 'bg-sky-500/15 text-sky-200 border-sky-500/35',
    avatarCls: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    icon: User,
  },
  agent: {
    labelKey: 'comment.authorAgent',
    badgeCls: 'bg-emerald-500/15 text-emerald-200 border-emerald-500/35',
    avatarCls:
      'bg-gradient-to-br from-emerald-500/30 to-cyan-500/30 text-emerald-200 border-emerald-500/45',
    icon: Bot,
  },
  advisor: {
    labelKey: 'comment.authorAdvisor',
    badgeCls: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
    avatarCls: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
    icon: Shield,
  },
}

const KIND_BADGE: Partial<Record<CommentKind, { labelKey: string; cls: string }>> = {
  request_pr: {
    labelKey: 'comment.kindRequestPr',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  request_changes: {
    labelKey: 'comment.kindRequestChanges',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  reply: {
    labelKey: 'comment.kindReply',
    cls: 'border-sky-500/35 bg-sky-500/10 text-sky-300',
  },
  decision: {
    labelKey: 'comment.kindDecision',
    cls: 'border-purple-500/40 bg-purple-500/15 text-purple-300',
  },
}

function formatTime(iso: string): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso.slice(0, 16)
    const now = new Date()
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    if (sameDay) return `${hh}:${mm}`
    const mo = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    return `${mo}-${dd} ${hh}:${mm}`
  } catch {
    return iso
  }
}

export function CommentThread({
  repoId,
  targetType,
  targetId,
  agentStatus,
  onOpenPR,
  onCommentsMutated,
  onAgentAnswered,
  onLinkedPrSeen,
  onToast,
}: CommentThreadProps) {
  const { lang, t } = useI18n()
  const [comments, setComments] = useState<ReviewComment[]>([])
  const [loading, setLoading] = useState(true)
  const [body, setBody] = useState('')
  const [submittingAction, setSubmittingAction] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [copiedWatchCmd, setCopiedWatchCmd] = useState(false)
  const [lastDispatched, setLastDispatched] = useState(false)

  const hadPendingRef = useRef(false)
  const prevCountRef = useRef(0)
  const onLinkedPrSeenRef = useRef(onLinkedPrSeen)
  onLinkedPrSeenRef.current = onLinkedPrSeen

  const fetchComments = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      try {
        const list = await api.listComments(repoId, {
          target_type: targetType,
          target_id: targetId,
        })
        setComments(list)

        const linkedPrIds = Array.from(
          new Set(
            list
              .map((c) => c.linked_pr_id)
              .filter((id): id is string => Boolean(id)),
          ),
        )
        if (linkedPrIds.length > 0) {
          onLinkedPrSeenRef.current?.(linkedPrIds)
        }

        const hasPendingNow = list.some((c) => c.status === 'pending')
        const hasNewReply =
          list.length > prevCountRef.current && list.some((c) => c.author === 'agent')
        if (hadPendingRef.current && (!hasPendingNow || hasNewReply)) {
          const hasLinkedPr = list.some((c) => Boolean(c.linked_pr_id))
          onAgentAnswered?.(hasLinkedPr)
          onCommentsMutated?.()
        }
        hadPendingRef.current = hasPendingNow
        prevCountRef.current = list.length
      } catch (err) {
        if (!silent) {
          onToast?.(
            'error',
            lang === 'en' ? 'Failed to load comments' : '加载评论线程失败',
            err instanceof Error ? err.message : undefined,
          )
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [onAgentAnswered, onCommentsMutated, onToast, repoId, targetId, targetType],
  )

  useEffect(() => {
    hadPendingRef.current = false
    prevCountRef.current = 0
    setLastDispatched(false)
    void fetchComments(false)
  }, [fetchComments])

  const pendingComments = comments.filter((c) => c.status === 'pending')
  const hasPending = pendingComments.length > 0

  // Poll every 2s while any comment in this thread is pending
  useEffect(() => {
    if (!hasPending) return
    const timer = window.setInterval(() => {
      void fetchComments(true)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [fetchComments, hasPending])

  const submitComment = async (
    kind: CommentKind,
    triggerAgent: boolean,
    actionKey: string,
  ) => {
    const trimmed = body.trim()
    const effectiveBody =
      trimmed ||
      (kind === 'request_pr'
        ? t('comment.defaultPrPrompt')
        : kind === 'request_changes'
          ? t('comment.defaultPrChangesPrompt')
          : '')
    if (!effectiveBody) return
    setSubmittingAction(actionKey)
    try {
      const res = await api.createComment(repoId, {
        target_type: targetType,
        target_id: targetId,
        body: effectiveBody,
        kind,
        author: 'user',
        trigger_agent: triggerAgent,
      })
      setBody('')
      setComments((prev) => [...prev, res.comment])
      prevCountRef.current += 1
      if (res.comment.status === 'pending') {
        hadPendingRef.current = true
      }
      const wokeWatcher = Boolean(res.dispatched || res.watcher_connected)
      setLastDispatched(wokeWatcher)
      onCommentsMutated?.()

      if (triggerAgent) {
        if (wokeWatcher) {
          onToast?.(
            'success',
            kind === 'request_pr' || kind === 'request_changes'
              ? lang === 'en'
                ? 'Sent PR request to active AI chat'
                : '已发送生成/修改 PR 请求'
              : lang === 'en'
                ? 'Sent reply request to active AI chat'
                : '已发送回复请求',
            lang === 'en'
              ? 'Reply and linked PR will appear automatically.'
              : '回复与关联 PR 将自动显示。',
          )
        } else {
          onToast?.(
            'info',
            lang === 'en' ? 'Comment queued (live watch offline)' : '评论已入队（尚未开启实时监听）',
            lang === 'en'
              ? 'Copy the watch command to your AI chat to enable live replies.'
              : '复制启动命令发给 AI 对话即可开启实时回复。',
          )
        }
      } else {
        onToast?.('info', lang === 'en' ? 'Comment added' : '留言已添加')
      }
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to post comment' : '发送评论失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSubmittingAction(null)
    }
  }

  const handleDelete = async (commentId: string) => {
    setDeletingId(commentId)
    try {
      await api.deleteComment(repoId, commentId)
      setComments((prev) => prev.filter((c) => c.id !== commentId))
      onCommentsMutated?.()
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to delete comment' : '删除评论失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setDeletingId(null)
    }
  }

  const handleCopyWatchCmd = async () => {
    await copyToClipboard(WATCH_TRIGGER_CMD)
    setCopiedWatchCmd(true)
    onToast?.(
      'success',
      lang === 'en'
        ? 'Watch command copied — paste into your active AI chat to start live watch.'
        : '已复制监听命令，粘贴到当前 AI 对话即可开启实时监听。',
    )
    setTimeout(() => setCopiedWatchCmd(false), 2000)
  }

  const isWatcherLive = Boolean(agentStatus?.watcher_connected || lastDispatched)

  return (
    <div className="rounded-lg border border-[#262c36] bg-[#11161f]">
      {/* Thread Header */}
      <div className="flex items-center justify-between border-b border-[#21262d] bg-[#161b22]/80 px-3.5 py-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#e6edf3]">
          <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
          <span>{t('comment.header')}</span>
          <span className="rounded-full bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#8b949e]">
            {comments.length}
          </span>
        </div>

        {hasPending && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
            <Clock className="h-3 w-3 animate-pulse" />
            {t('comment.pendingBadge', { n: pendingComments.length })}
          </span>
        )}
      </div>

      {/* Comments Timeline */}
      <div className="space-y-3 p-3.5">
        {loading && comments.length === 0 ? (
          <div className="flex items-center gap-2 py-2 text-[11px] text-[#8b949e]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
            {t('comment.loading')}
          </div>
        ) : comments.length === 0 ? (
          <div className="rounded-md border border-dashed border-[#262c36] bg-[#0d1117]/50 px-3 py-2.5 text-[11px] text-[#8b949e]">
            {t('comment.empty')}
          </div>
        ) : (
          <div
            data-comment-timeline="true"
            data-has-connector={comments.length > 1 ? 'true' : 'false'}
            className={`relative space-y-3 ${
              comments.length > 1
                ? 'before:absolute before:top-4 before:bottom-4 before:left-[13.5px] before:w-px before:bg-[var(--po-border-strong)]'
                : ''
            }`}
          >
            {comments.map((c) => {
              const meta = AUTHOR_META[c.author] ?? AUTHOR_META.user
              const AuthorIcon = meta.icon
              const kindBadge = KIND_BADGE[c.kind]
              const isAgent = c.author === 'agent'

              return (
                <div key={c.id} className="relative flex gap-2.5">
                  {/* Avatar dot (opaque theme backing prevents connector bleed-through) */}
                  <div
                    data-comment-avatar="true"
                    className="relative z-10 mt-0.5 h-7 w-7 shrink-0 rounded-full bg-[var(--po-bg-subtle)] ring-2 ring-[var(--po-bg-subtle)]"
                  >
                    <div
                      className={`flex h-full w-full items-center justify-center rounded-full border ${meta.avatarCls}`}
                    >
                      <AuthorIcon className="h-3.5 w-3.5" />
                    </div>
                  </div>

                  {/* Bubble */}
                  <div
                    className={`min-w-0 flex-1 overflow-hidden rounded-lg border ${
                      isAgent
                        ? 'border-emerald-500/30 bg-[#0f1716]'
                        : 'border-[#2b323d] bg-[#161b22]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#21262d] px-3 py-1.5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.badgeCls}`}
                        >
                          {t(meta.labelKey)}
                        </span>
                        {kindBadge && (
                          <span
                            className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${kindBadge.cls}`}
                          >
                            {t(kindBadge.labelKey)}
                          </span>
                        )}
                        {c.status === 'pending' && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                            <Clock className="h-2.5 w-2.5" />
                            {t('comment.waiting')}
                          </span>
                        )}
                        {c.status === 'answered' && c.author === 'user' && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-400">
                            <Check className="h-2.5 w-2.5" />
                            {t('comment.answered')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-[10px] text-[#6e7681]">
                        <span>{formatTime(c.created_at)}</span>
                        <button
                          type="button"
                          disabled={deletingId === c.id}
                          onClick={() => void handleDelete(c.id)}
                          title="Delete comment"
                          className="rounded p-0.5 text-[#6e7681] hover:bg-red-500/15 hover:text-red-300 disabled:opacity-40"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <div className="px-3.5 py-2.5">
                      <MarkdownBody content={c.body} repoId={repoId} />
                    </div>

                    {c.linked_pr_id && (
                      <div className="flex items-center justify-between border-t border-[#21262d] bg-[#0d1117]/60 px-3 py-1.5">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-emerald-300">
                          <GitPullRequest className="h-3.5 w-3.5" />
                          {t('comment.linkedPr', { id: c.linked_pr_id })}
                        </span>
                        {onOpenPR && (
                          <button
                            type="button"
                            onClick={() => onOpenPR(c.linked_pr_id!)}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                          >
                            {t('comment.viewLinkedPr')}
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Live Single-Conversation Watcher Status Banner */}
        {hasPending && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              isWatcherLive
                ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-100'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
            }`}
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {isWatcherLive ? (
                <>
                  <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" />
                  <p className="leading-relaxed">
                    <span className="font-medium">{t('comment.liveBanner')}</span>{' '}
                    <span className="text-[10px] text-cyan-200/75">{t('comment.livePolling')}</span>
                  </p>
                </>
              ) : (
                <>
                  <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
                  <p className="leading-relaxed">
                    <span className="font-medium">{t('comment.offlineBanner')}</span>{' '}
                    <span className="text-[11px] text-amber-200/80">{t('comment.offlineHint')}</span>
                  </p>
                </>
              )}
            </div>

            {!isWatcherLive && (
              <button
                type="button"
                onClick={() => void handleCopyWatchCmd()}
                className="inline-flex items-center gap-1 rounded border border-amber-500/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
              >
                {copiedWatchCmd ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-300" />
                    {t('comment.copiedWatchCmd')}
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    {t('comment.copyWatchCmd')}
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {/* Comment Composer */}
        <div className="rounded-lg border border-[#30363d] bg-[#0d1117] focus-within:border-sky-500/70">
          <textarea
            rows={2}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'Enter' &&
                body.trim() &&
                !submittingAction
              ) {
                e.preventDefault()
                void submitComment('comment', isWatcherLive, 'quick')
              }
            }}
            placeholder={t('comment.placeholder')}
            className="w-full resize-y bg-transparent px-3 py-2 text-xs text-[#e6edf3] placeholder-[#484f58] focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#21262d] bg-[#161b22]/70 px-3 py-2">
            {!isWatcherLive ? (
              <button
                type="button"
                data-comment-offline-watch="true"
                onClick={() => void handleCopyWatchCmd()}
                title={t('comment.needWatcher')}
                className="inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] text-[#8b949e] transition hover:bg-[#21262d] hover:text-[#c9d1d9]"
              >
                {copiedWatchCmd ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span className="text-emerald-300">{t('comment.offlineFooterCopied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3 text-[#6e7681]" />
                    <span>{t('comment.offlineFooterBtn')}</span>
                  </>
                )}
              </button>
            ) : (
              <span className="font-mono text-[10px] text-[#6e7681]">⌘↵</span>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              {/* Plain Comment */}
              <button
                type="button"
                data-comment-action="plain"
                disabled={!body.trim() || submittingAction !== null}
                onClick={() => void submitComment('comment', false, 'plain')}
                className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#c9d1d9] enabled:hover:bg-[var(--po-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submittingAction === 'plain' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Send className="h-3 w-3 text-[#8b949e]" />
                )}
                {t('comment.onlyComment')}
              </button>

              {/* Comment & @Agent Reply */}
              <button
                type="button"
                data-comment-action="reply"
                disabled={!isWatcherLive || !body.trim() || submittingAction !== null}
                title={!isWatcherLive ? t('comment.needWatcher') : undefined}
                onClick={() => void submitComment('comment', true, 'reply')}
                className="inline-flex items-center gap-1 rounded-md border border-sky-500/45 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 enabled:hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submittingAction === 'reply' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3 text-sky-300" />
                )}
                {targetType === 'issue' ? t('comment.issueReply') : t('comment.prReply')}
              </button>

              {/* Request PR / Request Changes (clickable even with empty textarea when watcher is live) */}
              <button
                type="button"
                data-comment-action="pr_action"
                disabled={!isWatcherLive || submittingAction !== null}
                title={!isWatcherLive ? t('comment.needWatcher') : undefined}
                onClick={() =>
                  void submitComment(
                    targetType === 'issue' ? 'request_pr' : 'request_changes',
                    true,
                    'pr_action',
                  )
                }
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white enabled:hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submittingAction === 'pr_action' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <GitPullRequest className="h-3 w-3" />
                )}
                {targetType === 'issue' ? t('comment.issuePr') : t('comment.prChanges')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
