import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  Trash2,
  User,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import { CustomSelect, type CustomSelectOption } from './CustomSelect'
import { MarkdownBody } from './MarkdownBody'
import type {
  AgentStatus,
  CommentAuthor,
  CommentKind,
  CommentTargetType,
  ParticipantInfo,
  ReviewComment,
} from '../types'
import { copyToClipboard, WATCH_TRIGGER_CMD } from '../utils/clipboard'

interface CommentThreadProps {
  repoId: string
  targetType: CommentTargetType
  targetId: string
  agentStatus: AgentStatus | null
  workspaceMutatedNonce?: number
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

const MENTION_EXTRACT_RE = /(?:^|[^A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9._-]{0,31})/g

function extractMentionsFromText(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  MENTION_EXTRACT_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = MENTION_EXTRACT_RE.exec(text)) !== null) {
    const handle = m[1].toLowerCase()
    if (handle && !seen.has(handle)) {
      seen.add(handle)
      out.push(handle)
    }
  }
  return out
}

function findActiveMentionQuery(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const match = before.match(/(?:^|[\s(\[（，：:])@([A-Za-z0-9._-]{0,32})$/)
  if (!match) return null
  const query = match[1]
  const start = caret - query.length - 1
  return { start, query }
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
  workspaceMutatedNonce = 0,
  onOpenPR,
  onCommentsMutated,
  onAgentAnswered,
  onLinkedPrSeen,
  onToast,
}: CommentThreadProps) {
  const { lang, t } = useI18n()
  const [comments, setComments] = useState<ReviewComment[]>([])
  const [loading, setLoading] = useState(true)
  const fetchSeqRef = useRef<number>(0)
  const seenAgentIdsRef = useRef<Set<string>>(new Set())
  const langRef = useRef(lang)
  langRef.current = lang
  const [body, setBody] = useState('')
  const [requestProposal, setRequestProposal] = useState(false)
  const [recipient, setRecipient] = useState<string>('none')
  const [submitting, setSubmitting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [copiedWatchCmd, setCopiedWatchCmd] = useState(false)
  const [lastDispatched, setLastDispatched] = useState(false)
  const [mentionQuery, setMentionQuery] = useState<{ start: number; query: string } | null>(
    null,
  )
  const [mentionIdx, setMentionIdx] = useState(0)
  const [humanMembers, setHumanMembers] = useState<ParticipantInfo[]>([])

  useEffect(() => {
    let cancelled = false
    api
      .listParticipants(repoId)
      .then((list) => {
        if (!cancelled) {
          setHumanMembers(
            list.filter((p) => p.kind === 'human' && p.handle !== 'me'),
          )
        }
      })
      .catch(() => {
        // ignore in offline/local mode
      })
    return () => {
      cancelled = true
    }
  }, [repoId])

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const userPickedRecipientRef = useRef(false)
  const hadPendingRef = useRef(false)
  const prevCountRef = useRef(0)
  const onLinkedPrSeenRef = useRef(onLinkedPrSeen)
  onLinkedPrSeenRef.current = onLinkedPrSeen

  const isWatcherLive = Boolean(agentStatus?.watcher_connected || lastDispatched)

  const onlineAgents: ParticipantInfo[] = useMemo(() => {
    const listed = (agentStatus?.active_agents ?? []).filter((a) => a.state !== 'offline')
    if (listed.length > 0) return listed
    if (isWatcherLive) {
      return [
        {
          id: 'agent',
          handle: 'agent',
          name: 'PaperOps Agent',
          kind: 'agent',
          role: '',
          state: agentStatus?.watcher_state === 'working' ? 'working' : 'listening',
        },
      ]
    }
    return []
  }, [agentStatus?.active_agents, agentStatus?.watcher_state, isWatcherLive])

  const defaultRecipient = useMemo(() => {
    if (onlineAgents.length === 0) return 'none'
    const onlineSet = new Set(onlineAgents.map((a) => a.handle))
    for (let i = comments.length - 1; i >= 0; i -= 1) {
      const c = comments[i]
      if (c.author === 'agent' && c.author_id && onlineSet.has(c.author_id.toLowerCase())) {
        return c.author_id.toLowerCase()
      }
    }
    return onlineAgents[0].handle
  }, [comments, onlineAgents])

  useEffect(() => {
    if (!userPickedRecipientRef.current) {
      setRecipient(defaultRecipient)
      return
    }
    // If the user previously picked a named agent that went offline, fall back gracefully
    if (
      recipient !== 'none' &&
      recipient !== 'all' &&
      recipient !== 'agent' &&
      !onlineAgents.some((a) => a.handle === recipient)
    ) {
      setRecipient(defaultRecipient)
      userPickedRecipientRef.current = false
    }
  }, [defaultRecipient, onlineAgents, recipient])

  const recipientOptions: Array<CustomSelectOption<string>> = useMemo(() => {
    const opts: Array<CustomSelectOption<string>> = []
    if (onlineAgents.length > 0) {
      for (const a of onlineAgents) {
        const subParts: string[] = []
        if (a.name && a.name.toLowerCase() !== a.handle.toLowerCase()) subParts.push(a.name)
        if (a.role) subParts.push(a.role)
        opts.push({
          value: a.handle,
          label: `@${a.handle}`,
          sublabel: subParts.length > 0 ? subParts.join(' · ') : undefined,
          icon: (
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                a.state === 'working' ? 'animate-pulse bg-amber-400' : 'bg-emerald-400'
              }`}
            />
          ),
        })
      }
      if (onlineAgents.length >= 2) {
        opts.push({
          value: 'all',
          label: '@all',
          sublabel: t('comment.notifyAll'),
          icon: <span className="inline-block h-1.5 w-1.5 rounded-full bg-sky-400" />,
        })
      }
    } else {
      opts.push({
        value: 'agent',
        label: '@agent',
        sublabel: lang === 'en' ? 'Offline' : '离线',
        icon: <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-400/70" />,
      })
    }
    for (const h of humanMembers) {
      opts.push({
        value: h.handle,
        label: `@${h.handle}`,
        sublabel: `${h.name}${h.role ? ' · ' + h.role : ''}`,
        icon: (
          <span
            className={`inline-block h-1.5 w-1.5 rounded-full ${
              h.state === 'listening' ? 'bg-sky-400' : 'bg-[#6e7681]'
            }`}
          />
        ),
      })
    }
    opts.push({
      value: 'none',
      label: t('comment.notifyNone'),
      icon: <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#6e7681]" />,
    })
    return opts
  }, [humanMembers, lang, onlineAgents, t])

  const mentionCandidates = useMemo(() => {
    const list: Array<{
      handle: string
      name: string
      role: string
      state: 'listening' | 'working' | 'offline'
    }> =
      onlineAgents.length > 0
        ? onlineAgents.map((a) => ({
            handle: a.handle,
            name: a.name,
            role: a.role ?? '',
            state: a.state,
          }))
        : [
            {
              handle: 'agent',
              name: 'PaperOps Agent',
              role: lang === 'en' ? 'Offline' : '离线',
              state: 'offline',
            },
          ]

    if (onlineAgents.length >= 2) {
      list.push({
        handle: 'all',
        name: t('comment.notifyAll'),
        role: t('comment.mentionAllDesc'),
        state: 'listening',
      })
    }

    for (const h of humanMembers) {
      if (!list.some((x) => x.handle === h.handle)) {
        list.push({
          handle: h.handle,
          name: h.name,
          role: h.role ?? '',
          state: h.state,
        })
      }
    }

    if (!mentionQuery) return []
    const q = mentionQuery.query.toLowerCase()
    if (!q) return list
    return list.filter(
      (item) =>
        item.handle.toLowerCase().includes(q) || item.name.toLowerCase().includes(q),
    )
  }, [humanMembers, lang, mentionQuery, onlineAgents, t])

  const fetchComments = useCallback(
    async (silent = false) => {
      const seq = ++fetchSeqRef.current
      if (!silent) setLoading(true)
      try {
        const list = await api.listComments(repoId, {
          target_type: targetType,
          target_id: targetId,
        })
        if (fetchSeqRef.current !== seq) return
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
        const agentIds = list.filter((c) => c.author === 'agent').map((c) => c.id)
        const hasNewAgentReply = agentIds.some((id) => !seenAgentIdsRef.current.has(id))
        if (hadPendingRef.current && (!hasPendingNow || hasNewAgentReply)) {
          const hasLinkedPr = list.some((c) => Boolean(c.linked_pr_id))
          onAgentAnswered?.(hasLinkedPr)
          onCommentsMutated?.()
        }
        seenAgentIdsRef.current = new Set(agentIds)
        hadPendingRef.current = hasPendingNow
        prevCountRef.current = list.length
      } catch (err) {
        if (fetchSeqRef.current !== seq) return
        if (!silent) {
          onToast?.(
            'error',
            langRef.current === 'en' ? 'Failed to load comments' : '加载评论线程失败',
            err instanceof Error ? err.message : undefined,
          )
        }
      } finally {
        if (!silent && fetchSeqRef.current === seq) setLoading(false)
      }
    },
    [onAgentAnswered, onCommentsMutated, onToast, repoId, targetId, targetType],
  )

  useEffect(() => {
    hadPendingRef.current = false
    prevCountRef.current = 0
    seenAgentIdsRef.current = new Set()
    userPickedRecipientRef.current = false
    setLastDispatched(false)
    setRequestProposal(false)
    setMentionQuery(null)
    void fetchComments(false)
  }, [fetchComments])

  // Refresh open comment thread immediately when teammates mutate comments/PRs over workspace WS
  useEffect(() => {
    if (workspaceMutatedNonce <= 0) return
    void fetchComments(true)
  }, [workspaceMutatedNonce, fetchComments])

  const pendingComments = comments.filter((c) => c.status === 'pending')
  const hasPending = pendingComments.length > 0

  useEffect(() => {
    if (!hasPending) return
    const timer = window.setInterval(() => {
      void fetchComments(true)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [fetchComments, hasPending])

  const insertMention = (handle: string) => {
    if (!mentionQuery) return
    const el = textareaRef.current
    const caret = el ? el.selectionStart : body.length
    const before = body.slice(0, mentionQuery.start)
    const after = body.slice(caret)
    const inserted = `@${handle} `
    const next = `${before}${inserted}${after}`
    setBody(next)
    setMentionQuery(null)
    setMentionIdx(0)
    requestAnimationFrame(() => {
      if (el) {
        const pos = before.length + inserted.length
        el.focus()
        el.setSelectionRange(pos, pos)
      }
    })
  }

  const handleToggleProposal = () => {
    setRequestProposal((prev) => {
      const next = !prev
      if (next && recipient === 'none' && onlineAgents.length > 0) {
        setRecipient(defaultRecipient)
      }
      return next
    })
  }

  const handleSubmit = async () => {
    const trimmed = body.trim()
    const kind: CommentKind = requestProposal
      ? targetType === 'issue'
        ? 'request_pr'
        : 'request_changes'
      : 'comment'
    const effectiveBody =
      trimmed ||
      (kind === 'request_pr'
        ? t('comment.defaultPrPrompt')
        : kind === 'request_changes'
          ? t('comment.defaultPrChangesPrompt')
          : '')
    if (!effectiveBody || submitting) return

    const inlineMentions = extractMentionsFromText(effectiveBody)
    const mergedMentions = Array.from(
      new Set([
        ...(recipient !== 'none' ? [recipient] : []),
        ...inlineMentions,
      ]),
    )
    const humanSet = new Set(humanMembers.map((h) => h.handle.toLowerCase()))
    const targetsAnyAgent = mergedMentions.some((m) => !humanSet.has(m.toLowerCase()))
    const triggerAgent = targetsAnyAgent || requestProposal

    setSubmitting(true)
    try {
      const res = await api.createComment(repoId, {
        target_type: targetType,
        target_id: targetId,
        body: effectiveBody,
        kind,
        author: 'user',
        mentions: mergedMentions,
        trigger_agent: triggerAgent,
      })
      setBody('')
      setRequestProposal(false)
      setMentionQuery(null)
      setComments((prev) => [...prev, res.comment])
      prevCountRef.current += 1
      if (res.comment.status === 'pending') {
        hadPendingRef.current = true
      }
      const wokeWatcher = Boolean(res.dispatched || res.watcher_connected)
      setLastDispatched(wokeWatcher)
      onCommentsMutated?.()

      if (triggerAgent) {
        const targetLabel =
          mergedMentions.length > 0
            ? mergedMentions.map((m) => `@${m}`).join(' ')
            : '@agent'
        if (wokeWatcher) {
          onToast?.(
            'success',
            requestProposal
              ? lang === 'en'
                ? `Requested proposal from ${targetLabel}`
                : `已向 ${targetLabel} 发送提案请求`
              : lang === 'en'
                ? `Notified ${targetLabel}`
                : `已通知 ${targetLabel}`,
            lang === 'en'
              ? 'Reply and linked PR will appear automatically.'
              : '回复与关联 PR 将自动显示。',
          )
        } else {
          onToast?.(
            'info',
            lang === 'en' ? 'Saved — waiting for Agent' : '已保存，等待 Agent 处理',
            lang === 'en'
              ? 'Start live watch in your AI chat for automatic replies.'
              : '在 AI 对话中开启实时监听后将自动回复。',
          )
        }
      } else {
        onToast?.('info', lang === 'en' ? 'Note saved' : '已记录')
      }
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to post comment' : '发送评论失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSubmitting(false)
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

  const canSend = (Boolean(body.trim()) || requestProposal) && !submitting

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
              const authorLabel = c.author_name?.trim() || t(meta.labelKey)
              const showHandleTag =
                Boolean(c.author_id) &&
                c.author_id !== 'agent' &&
                c.author_id !== 'me' &&
                authorLabel.toLowerCase() !== c.author_id!.toLowerCase() &&
                authorLabel.toLowerCase() !== `@${c.author_id!.toLowerCase()}`
              const visibleMentions = (c.mentions ?? []).filter(Boolean)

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
                          {authorLabel}
                        </span>
                        {showHandleTag && (
                          <span className="font-mono text-[10px] text-[#6e7681]">
                            @{c.author_id}
                          </span>
                        )}
                        {visibleMentions.map((handle) => (
                          <span
                            key={handle}
                            data-comment-mention-pill={handle}
                            className="inline-flex items-center rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300"
                          >
                            @{handle}
                          </span>
                        ))}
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

        {/* Live Watcher Status Banner */}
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
                  <p className="font-medium leading-relaxed">{t('comment.liveBanner')}</p>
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

        {/* Unified Single-Send Comment Composer with @mention Autocomplete */}
        <div className="relative rounded-lg border border-[#30363d] bg-[#0d1117] focus-within:border-sky-500/70">
          {/* Inline @mention Autocomplete Popover */}
          {mentionQuery && mentionCandidates.length > 0 && (
            <div
              data-mention-popover="true"
              className="absolute bottom-full left-2 z-[450] mb-1.5 w-64 overflow-hidden rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] py-1 shadow-xl"
            >
              {mentionCandidates.map((cand, idx) => {
                const active = idx === mentionIdx % mentionCandidates.length
                return (
                  <button
                    key={cand.handle}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      insertMention(cand.handle)
                    }}
                    onMouseEnter={() => setMentionIdx(idx)}
                    className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition ${
                      active
                        ? 'bg-[var(--po-accent-soft)] text-[var(--po-accent-text)]'
                        : 'text-[var(--po-text-primary)] hover:bg-[var(--po-bg-hover)]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          cand.state === 'listening'
                            ? 'bg-emerald-400'
                            : cand.state === 'working'
                              ? 'animate-pulse bg-amber-400'
                              : 'bg-amber-400/60'
                        }`}
                      />
                      <span className="truncate font-mono font-medium">@{cand.handle}</span>
                    </div>
                    <span className="truncate text-[10px] text-[var(--po-text-muted)]">
                      {cand.role || (cand.name !== cand.handle ? cand.name : '')}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={2}
            value={body}
            onChange={(e) => {
              const val = e.target.value
              setBody(val)
              const q = findActiveMentionQuery(val, e.target.selectionStart ?? val.length)
              setMentionQuery(q)
              setMentionIdx(0)
            }}
            onClick={(e) => {
              const el = e.currentTarget
              const q = findActiveMentionQuery(el.value, el.selectionStart ?? el.value.length)
              setMentionQuery(q)
            }}
            onKeyDown={(e) => {
              if (mentionQuery && mentionCandidates.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setMentionIdx((i) => (i + 1) % mentionCandidates.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setMentionIdx(
                    (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length,
                  )
                  return
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  const chosen = mentionCandidates[mentionIdx % mentionCandidates.length]
                  if (chosen) insertMention(chosen.handle)
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setMentionQuery(null)
                  return
                }
              }

              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSend) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
            placeholder={t('comment.placeholder')}
            className="w-full resize-y bg-transparent px-3 py-2 text-xs text-[#e6edf3] placeholder-[#484f58] focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#21262d] bg-[#161b22]/70 px-3 py-2">
            {/* Bottom-Left: Recipient Selector + Offline Watch Copy Link */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[#8b949e]">{t('comment.notifyLabel')}:</span>
                <CustomSelect
                  size="xs"
                  value={recipient}
                  onChange={(val) => {
                    userPickedRecipientRef.current = true
                    setRecipient(val)
                  }}
                  options={recipientOptions}
                  menuMinWidth={180}
                  dataTestId="comment-recipient-select"
                  ariaLabel={t('comment.notifyLabel')}
                />
              </div>

              {!isWatcherLive && (
                <button
                  type="button"
                  data-comment-offline-watch="true"
                  onClick={() => void handleCopyWatchCmd()}
                  title={t('comment.needWatcher')}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#8b949e] transition hover:bg-[#21262d] hover:text-[#c9d1d9]"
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
              )}
            </div>

            {/* Bottom-Right: Optional Propose PR Toggle + Single Send Button */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                role="checkbox"
                aria-checked={requestProposal}
                data-comment-propose-toggle="true"
                onClick={handleToggleProposal}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                  requestProposal
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                    : 'border-[#30363d] bg-transparent text-[#8b949e] hover:border-[#484f58] hover:text-[#c9d1d9]'
                }`}
              >
                <span
                  className={`flex h-3.5 w-3.5 items-center justify-center rounded border ${
                    requestProposal
                      ? 'border-emerald-400 bg-emerald-500 text-white'
                      : 'border-[#484f58]'
                  }`}
                >
                  {requestProposal && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                </span>
                <GitPullRequest className="h-3 w-3" />
                <span>
                  {targetType === 'issue' ? t('comment.proposeToggle') : t('comment.reviseToggle')}
                </span>
              </button>

              <button
                type="button"
                data-comment-send-btn="true"
                disabled={!canSend}
                onClick={() => void handleSubmit()}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white transition enabled:hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Send className="h-3 w-3" />
                )}
                <span>{t('comment.send')}</span>
                <span className="font-mono text-[10px] opacity-75">⌘↵</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
