import { useCallback, useEffect, useState } from 'react'
import {
  Check,
  Copy,
  Eye,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type {
  AuthUser,
  InviteInfo,
  PersonalToken,
  RepoMember,
  RepoMemberRole,
  ShareLinkInfo,
} from '../types'
import { copyToClipboard } from '../utils/clipboard'
import { CustomSelect } from './CustomSelect'

interface TeamShareModalProps {
  open: boolean
  initialTab?: 'members' | 'tokens'
  repoId: string | null
  repoName?: string | null
  currentUser: AuthUser | null
  onClose: () => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

export function TeamShareModal({
  open,
  initialTab = 'members',
  repoId,
  repoName,
  currentUser,
  onClose,
  onToast,
}: TeamShareModalProps) {
  const { lang } = useI18n()
  const [tab, setTab] = useState<'members' | 'tokens'>(initialTab)
  const [members, setMembers] = useState<RepoMember[]>([])
  const [invites, setInvites] = useState<InviteInfo[]>([])
  const [shareLinks, setShareLinks] = useState<ShareLinkInfo[]>([])
  const [shareAllowComments, setShareAllowComments] = useState(true)
  const [busyShare, setBusyShare] = useState(false)
  const [tokens, setTokens] = useState<PersonalToken[]>([])
  const [loading, setLoading] = useState(false)

  const [busyInviteRole, setBusyInviteRole] = useState<RepoMemberRole | null>(null)
  const [copiedCode, setCopiedCode] = useState<string | null>(null)

  const [tokenLabel, setTokenLabel] = useState('')
  const [creatingToken, setCreatingToken] = useState(false)
  const [freshToken, setFreshToken] = useState<string | null>(null)
  const [copiedCmd, setCopiedCmd] = useState(false)
  const [copiedPrompt, setCopiedPrompt] = useState(false)

  const myMember = members.find((m) => m.id === currentUser?.id)
  const canManage =
    currentUser?.role === 'admin' || myMember?.repo_role === 'owner'

  const loadData = useCallback(async () => {
    if (!open) return
    setLoading(true)
    try {
      const tokList = await api.listTokens()
      setTokens(tokList)
      if (repoId) {
        const memList = await api.listRepoMembers(repoId)
        setMembers(memList)
        const isOwner =
          currentUser?.role === 'admin' ||
          memList.some((m) => m.id === currentUser?.id && m.repo_role === 'owner')
        const canShare =
          isOwner ||
          memList.some((m) => m.id === currentUser?.id && m.repo_role === 'editor')
        if (isOwner) {
          const invList = await api.listRepoInvites(repoId)
          setInvites(invList)
        } else {
          setInvites([])
        }
        if (canShare) {
          try {
            const links = await api.listShareLinks(repoId)
            setShareLinks(links)
          } catch {
            setShareLinks([])
          }
        } else {
          setShareLinks([])
        }
      }
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to load team info' : '加载协作信息失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setLoading(false)
    }
  }, [currentUser?.id, currentUser?.role, lang, onToast, open, repoId])

  useEffect(() => {
    if (open) {
      setTab(initialTab)
      setFreshToken(null)
      void loadData()
    }
  }, [open, initialTab, loadData])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const serverOrigin = window.location.origin
  const buildInviteUrl = (code: string) => `${serverOrigin}/invite/${code}`
  const buildShareUrl = (token: string) => `${serverOrigin}/share/${token}`
  const activeShareLink = shareLinks[0] ?? null
  const canEditRepo =
    canManage || myMember?.repo_role === 'editor'

  const handleEnableShareLink = async (resetExisting: boolean) => {
    if (!repoId) return
    setBusyShare(true)
    try {
      if (resetExisting && shareLinks.length > 0) {
        await Promise.all(shareLinks.map((l) => api.revokeShareLink(repoId, l.id)))
      }
      const created = await api.createShareLink(repoId, {
        allow_comments: shareAllowComments,
        expires_days: 30,
      })
      setShareLinks([created])
      await copyToClipboard(buildShareUrl(created.token))
      setCopiedCode(created.token)
      onToast?.(
        'success',
        lang === 'en'
          ? 'Read-only preview link created & copied'
          : '已生成并复制免注册只读预览链接',
      )
      setTimeout(() => setCopiedCode(null), 2000)
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to create preview link' : '生成只读链接失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyShare(false)
    }
  }

  const handleRevokeShareLink = async () => {
    if (!repoId || !activeShareLink) return
    setBusyShare(true)
    try {
      await api.revokeShareLink(repoId, activeShareLink.id)
      setShareLinks([])
      onToast?.(
        'info',
        lang === 'en' ? 'Read-only preview link turned off' : '已关闭只读预览链接',
      )
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to revoke preview link' : '关闭只读链接失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyShare(false)
    }
  }

  const editorInvites = invites.filter((inv) => inv.project_role === 'editor')
  const commenterInvites = invites.filter((inv) => inv.project_role === 'commenter')
  const editorInvite = editorInvites[0] ?? null
  const commenterInvite = commenterInvites[0] ?? null

  const handleEnableOrResetInvite = async (
    role: 'editor' | 'commenter',
    resetExisting: boolean,
  ) => {
    if (!repoId) return
    setBusyInviteRole(role)
    try {
      const existingForRole = invites.filter((inv) => inv.project_role === role)
      if (resetExisting && existingForRole.length > 0) {
        await Promise.all(existingForRole.map((inv) => api.revokeInvite(inv.code)))
      }
      const inv = await api.createRepoInvite(repoId, {
        project_role: role,
        max_uses: 50,
        expires_hours: 720,
      })
      setInvites((prev) => [
        inv,
        ...prev.filter((x) => x.project_role !== role),
      ])
      await copyToClipboard(buildInviteUrl(inv.code))
      setCopiedCode(inv.code)
      onToast?.(
        'success',
        resetExisting
          ? lang === 'en'
            ? 'Share link reset & copied'
            : '已重置并复制新链接'
          : lang === 'en'
            ? 'Share link enabled & copied'
            : '已开启并复制分享链接',
      )
      setTimeout(() => setCopiedCode(null), 2000)
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to update share link' : '更新分享链接失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyInviteRole(null)
    }
  }

  const handleDisableInvite = async (role: 'editor' | 'commenter') => {
    const existingForRole = invites.filter((inv) => inv.project_role === role)
    if (existingForRole.length === 0) return
    setBusyInviteRole(role)
    try {
      await Promise.all(existingForRole.map((inv) => api.revokeInvite(inv.code)))
      setInvites((prev) => prev.filter((x) => x.project_role !== role))
      onToast?.(
        'info',
        lang === 'en' ? 'Share link turned off' : '已关闭该分享链接',
      )
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to disable link' : '关闭分享链接失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyInviteRole(null)
    }
  }

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreatingToken(true)
    try {
      const created = await api.createToken(tokenLabel.trim() || 'Laptop Agent')
      setFreshToken(created.token ?? null)
      setTokenLabel('')
      setTokens((prev) => [created, ...prev])
      onToast?.(
        'success',
        lang === 'en' ? 'Personal Agent token created' : '已生成 Agent 访问令牌',
      )
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to create token' : '生成令牌失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setCreatingToken(false)
    }
  }

  const agentHandle = `${currentUser?.handle || 'agent'}-agent`
  const watchCmd = freshToken
    ? `paperops watch --url ${serverOrigin} --token ${freshToken} --name ${agentHandle}${
        repoName ? ` --repo "${repoName}"` : ''
      } --json`
    : ''
  const agentGuideUrl = `${serverOrigin}/agent-guide.md`
  const agentConnectPrompt = freshToken
    ? lang === 'en'
      ? `Connect as my Open Agent to the PaperOps server (${serverOrigin}) and monitor mentions of @${agentHandle}${
          repoName ? ` on paper "${repoName}"` : ''
        }:\n1. First run \`curl -sS ${agentGuideUrl}\` to load the complete Open Agent protocol (supports zero-install curl/Python HTTP mode as well as paperops CLI — no pre-installed Skill needed).\n2. Use \`PAPEROPS_URL=${serverOrigin}\`, \`PAPEROPS_TOKEN=${freshToken}\`, repo \`"${
          repoName || '<repo>'
        }"\`, and agent name \`${agentHandle}\`.\n3. Immediately start live long-poll watching per the guide; when a comment or review request arrives, read remote files, reply cleanly, or submit a minimal-diff PR (combining multi-file edits into one PR via \`edits[]\`), then re-arm watching.`
      : `请作为我的 Open Agent 接入远程 PaperOps 论文服务器（${serverOrigin}），监听${
          repoName ? `《${repoName}》中` : ''
        }指向 @${agentHandle} 的讨论与审稿任务：\n1. 先运行 \`curl -sS ${agentGuideUrl}\` 读取完整接入指南（原生支持零安装 curl/Python HTTP 模式，也兼容 paperops CLI，无需预先安装任何 Skill）。\n2. 使用 \`PAPEROPS_URL=${serverOrigin}\`、\`PAPEROPS_TOKEN=${freshToken}\`、目标论文 \`"${
          repoName || '<repo>'
        }"\`、Agent 名称 \`${agentHandle}\`。\n3. 立刻按指南开启实时长轮询监听；收到讨论或改稿请求后读取远程源码、回复或提交最小改动 PR（跨文件改动合并为单个多文件 PR），处理完后继续保持监听。`
    : ''

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--po-border)] px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--po-text-primary)]">
            <Users className="h-4 w-4 text-[#47A141]" />
            <span>
              {lang === 'en' ? 'Collaboration & Open Agent' : '多人协作与 Open Agent'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center gap-1 border-b border-[var(--po-border)] px-5 pt-2">
          <button
            type="button"
            onClick={() => setTab('members')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
              tab === 'members'
                ? 'border-[#47A141] text-[var(--po-text-primary)]'
                : 'border-transparent text-[var(--po-text-muted)] hover:text-[var(--po-text-primary)]'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {lang === 'en' ? 'Members & Invites' : '成员与邀请链接'}
          </button>
          <button
            type="button"
            onClick={() => setTab('tokens')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
              tab === 'tokens'
                ? 'border-[#47A141] text-[var(--po-text-primary)]'
                : 'border-transparent text-[var(--po-text-muted)] hover:text-[var(--po-text-primary)]'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            {lang === 'en' ? 'Open Agent Tokens' : '本地 Agent 令牌'}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-[var(--po-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              {lang === 'en' ? 'Loading...' : '加载中...'}
            </div>
          ) : tab === 'members' ? (
            <>
              {/* Overleaf-style Link Sharing (Fixed Editor & Reviewer Slots) */}
              {canManage && repoId && (
                <div className="space-y-2.5 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5">
                  <div className="font-medium text-[var(--po-text-primary)]">
                    {lang === 'en'
                      ? `Link sharing for "${repoName || 'this paper'}"`
                      : `《${repoName || '当前论文'}》链接分享`}
                  </div>

                  {(
                    [
                      {
                        role: 'editor' as const,
                        inv: editorInvite,
                        title: lang === 'en' ? 'Edit link' : '编辑者链接',
                        desc:
                          lang === 'en'
                            ? 'Can co-edit LaTeX, compile, and apply PRs'
                            : '可实时协同编辑与采纳提案',
                      },
                      {
                        role: 'commenter' as const,
                        inv: commenterInvite,
                        title: lang === 'en' ? 'Review link' : '审阅者链接',
                        desc:
                          lang === 'en'
                            ? 'Read-only PDF & LaTeX, can leave comments'
                            : '只读查看，可划词批注与讨论',
                      },
                    ] as const
                  ).map(({ role, inv, title, desc }) => {
                    const isBusy = busyInviteRole === role
                    return (
                      <div
                        key={role}
                        className="space-y-2 rounded-md border border-[var(--po-border)] bg-[var(--po-bg-surface)] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-medium text-[var(--po-text-primary)]">
                              {title}
                            </span>
                            <span className="ml-2 text-[11px] text-[var(--po-text-muted)]">
                              {desc}
                            </span>
                          </div>
                          {!inv && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleEnableOrResetInvite(role, false)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#47A141] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Link2 className="h-3 w-3" />
                              )}
                              {lang === 'en' ? 'Turn on & copy' : '开启并复制'}
                            </button>
                          )}
                        </div>

                        {inv && (
                          <div className="flex items-center gap-1.5">
                            <div className="min-w-0 flex-1 truncate rounded border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2.5 py-1 font-mono text-[11px] text-[var(--po-text-secondary)]">
                              {buildInviteUrl(inv.code)}
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                await copyToClipboard(buildInviteUrl(inv.code))
                                setCopiedCode(inv.code)
                                setTimeout(() => setCopiedCode(null), 1800)
                              }}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#47A141] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#3d8d38]"
                            >
                              {copiedCode === inv.code ? (
                                <>
                                  <Check className="h-3 w-3" />
                                  {lang === 'en' ? 'Copied' : '已复制'}
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  {lang === 'en' ? 'Copy' : '复制'}
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              title={lang === 'en' ? 'Reset link' : '重置链接（旧链接失效）'}
                              onClick={() => void handleEnableOrResetInvite(role, true)}
                              className="rounded-md border border-[var(--po-border)] p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)] disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              title={lang === 'en' ? 'Turn off link' : '关闭链接'}
                              onClick={() => void handleDisableInvite(role)}
                              className="rounded-md border border-[var(--po-border)] p-1 text-[var(--po-text-muted)] hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-400 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {/* Zero-Login Read-Only Guest Preview Link */}
              {canEditRepo && repoId && (
                <div className="space-y-2 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-[var(--po-text-primary)]">
                        <Eye className="h-3.5 w-3.5 text-[#47A141]" />
                        {lang === 'en'
                          ? 'Zero-login read-only preview'
                          : '免注册只读预览链接（发给导师 / 外部审稿）'}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--po-text-muted)]">
                        {lang === 'en'
                          ? 'Anyone with this link can view/download the compiled PDF without signing up.'
                          : '无需注册登录即可在线看最新 PDF；可选允许访客直接留批注。'}
                      </p>
                    </div>
                    {!activeShareLink && (
                      <button
                        type="button"
                        data-share-link-enable="true"
                        disabled={busyShare}
                        onClick={() => void handleEnableShareLink(false)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#47A141] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                      >
                        {busyShare ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Link2 className="h-3 w-3" />
                        )}
                        {lang === 'en' ? 'Turn on & copy' : '开启并复制'}
                      </button>
                    )}
                  </div>

                  {!activeShareLink && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--po-text-secondary)]">
                      <input
                        type="checkbox"
                        checked={shareAllowComments}
                        onChange={(e) => setShareAllowComments(e.target.checked)}
                        className="rounded border-[var(--po-border)] accent-[#47A141]"
                      />
                      {lang === 'en'
                        ? 'Allow guests to leave review notes'
                        : '允许访客免登录留批注（同步进讨论区）'}
                    </label>
                  )}

                  {activeShareLink && (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="min-w-0 flex-1 truncate rounded border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-1 font-mono text-[11px] text-[var(--po-text-secondary)]">
                          {buildShareUrl(activeShareLink.token)}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await copyToClipboard(buildShareUrl(activeShareLink.token))
                            setCopiedCode(activeShareLink.token)
                            setTimeout(() => setCopiedCode(null), 1800)
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#47A141] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#3d8d38]"
                        >
                          {copiedCode === activeShareLink.token ? (
                            <>
                              <Check className="h-3 w-3" />
                              {lang === 'en' ? 'Copied' : '已复制'}
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              {lang === 'en' ? 'Copy' : '复制'}
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={busyShare}
                          title={lang === 'en' ? 'Reset link' : '重置链接'}
                          onClick={() => void handleEnableShareLink(true)}
                          className="rounded-md border border-[var(--po-border)] p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)] disabled:opacity-50"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyShare}
                          title={lang === 'en' ? 'Revoke link' : '关闭只读链接'}
                          onClick={() => void handleRevokeShareLink()}
                          className="rounded-md border border-[var(--po-border)] p-1 text-[var(--po-text-muted)] hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-400 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-3 text-[10px] text-[var(--po-text-muted)]">
                        <span>
                          {activeShareLink.allow_comments
                            ? lang === 'en'
                              ? 'Guest notes enabled'
                              : '已开启访客批注'
                            : lang === 'en'
                              ? 'PDF view only'
                              : '仅查看 PDF'}
                        </span>
                        <span>·</span>
                        <span>
                          {lang === 'en'
                            ? `${activeShareLink.view_count} view(s)`
                            : `累计访问 ${activeShareLink.view_count} 次`}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Members List */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--po-text-muted)]">
                  {lang === 'en'
                    ? `Collaborators (${members.length})`
                    : `论文成员 (${members.length})`}
                </div>
                {members.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                        style={{ backgroundColor: m.color || '#3b82f6' }}
                      >
                        {(m.display_name || m.handle).slice(0, 1).toUpperCase()}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[var(--po-text-primary)]">
                          {m.display_name}
                        </div>
                        <div className="font-mono text-[10px] text-[var(--po-text-muted)]">
                          @{m.handle}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {canManage && repoId && m.id !== currentUser?.id ? (
                        <>
                          <CustomSelect<RepoMemberRole>
                            size="xs"
                            value={m.repo_role}
                            onChange={async (nextRole) => {
                              try {
                                await api.updateRepoMember(repoId, m.id, nextRole)
                                setMembers((prev) =>
                                  prev.map((x) =>
                                    x.id === m.id ? { ...x, repo_role: nextRole } : x,
                                  ),
                                )
                              } catch (err) {
                                onToast?.(
                                  'error',
                                  lang === 'en' ? 'Failed to update member role' : '更新成员权限失败',
                                  err instanceof Error ? err.message : undefined,
                                )
                              }
                            }}
                            options={[
                              { value: 'owner', label: lang === 'en' ? 'Owner' : '所有者' },
                              { value: 'editor', label: lang === 'en' ? 'Editor' : '编辑者' },
                              { value: 'commenter', label: lang === 'en' ? 'Reviewer' : '审阅者' },
                            ]}
                            menuMinWidth={110}
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await api.removeRepoMember(repoId, m.id)
                                setMembers((prev) => prev.filter((x) => x.id !== m.id))
                              } catch (err) {
                                onToast?.(
                                  'error',
                                  lang === 'en' ? 'Failed to remove member' : '移除成员失败',
                                  err instanceof Error ? err.message : undefined,
                                )
                              }
                            }}
                            className="rounded p-1 text-[var(--po-text-muted)] hover:bg-red-500/15 hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <span className="rounded bg-[var(--po-bg-surface)] px-2 py-0.5 text-[11px] text-[var(--po-text-muted)]">
                          {m.repo_role === 'owner'
                            ? lang === 'en'
                              ? 'Owner'
                              : '所有者'
                            : m.repo_role === 'editor'
                              ? lang === 'en'
                                ? 'Editor'
                                : '编辑者'
                              : lang === 'en'
                                ? 'Reviewer'
                                : '审阅者'}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <p className="text-[var(--po-text-muted)]">
                {lang === 'en'
                  ? 'Generate a Personal Access Token so any local AI Agent (Claude Code / Gemini / Codex / Cursor) can connect outbound — no pre-installed Skill or CLI required.'
                  : '生成个人访问令牌，让你或同学电脑上的任意 AI Agent（Claude Code / Gemini / Codex / Cursor）出站接入——无需提前装 Skill 或 CLI，复制启动指令直接发给 Agent 即可。'}
              </p>

              <form onSubmit={(e) => void handleCreateToken(e)} className="flex gap-2">
                <input
                  type="text"
                  value={tokenLabel}
                  onChange={(e) => setTokenLabel(e.target.value)}
                  placeholder={lang === 'en' ? 'Token label (e.g. MacBook Claude)' : '备注（如 MacBook Claude）'}
                  className="flex-1 rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-1.5 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={creatingToken}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#47A141] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                >
                  {creatingToken ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  {lang === 'en' ? 'Generate Token' : '生成令牌'}
                </button>
              </form>

              {freshToken && (
                <div className="space-y-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3">
                  <div className="font-semibold text-emerald-300">
                    {lang === 'en'
                      ? 'Copy now — this token is shown only once:'
                      : '请立即复制（关闭后不再显示明文）：'}
                  </div>
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--po-bg-canvas)] p-2 font-mono text-[11px] text-[var(--po-text-primary)]">
                    {watchCmd}
                  </pre>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(agentConnectPrompt)
                        setCopiedPrompt(true)
                        setTimeout(() => setCopiedPrompt(false), 1800)
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#3d8d38]"
                    >
                      {copiedPrompt ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedPrompt
                        ? lang === 'en'
                          ? 'Copied Agent Prompt'
                          : '已复制给 AI 对话的启动指令'
                        : lang === 'en'
                          ? 'Copy Prompt for AI Agent'
                          : '复制给 AI Agent 的启动指令'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(watchCmd)
                        setCopiedCmd(true)
                        setTimeout(() => setCopiedCmd(false), 1800)
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--po-text-primary)] hover:bg-[var(--po-bg-hover)]"
                    >
                      {copiedCmd ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                      {copiedCmd
                        ? lang === 'en'
                          ? 'Copied CLI'
                          : '已复制终端命令'
                        : lang === 'en'
                          ? 'Copy CLI Command'
                          : '仅复制终端命令'}
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                {tokens.map((tok) => (
                  <div
                    key={tok.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-3 py-2"
                  >
                    <div>
                      <div className="font-medium text-[var(--po-text-primary)]">{tok.label}</div>
                      <div className="font-mono text-[10px] text-[var(--po-text-muted)]">
                        {tok.created_at.slice(0, 10)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.deleteToken(tok.id)
                          setTokens((prev) => prev.filter((x) => x.id !== tok.id))
                        } catch (err) {
                          onToast?.(
                            'error',
                            lang === 'en' ? 'Failed to revoke token' : '吊销令牌失败',
                            err instanceof Error ? err.message : undefined,
                          )
                        }
                      }}
                      className="rounded p-1 text-[var(--po-text-muted)] hover:bg-red-500/15 hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
