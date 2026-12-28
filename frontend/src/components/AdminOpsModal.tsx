import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  Bot,
  Check,
  Copy,
  FolderGit2,
  HardDrive,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { AdminOverviewResponse, AuthUser } from '../types'
import { copyToClipboard } from '../utils/clipboard'

interface AdminOpsModalProps {
  open: boolean
  currentUser: AuthUser | null
  onClose: () => void
  onSelectRepo?: (repoId: string) => void
  onReposChanged?: () => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

function formatUptime(sec: number, lang: 'zh' | 'en'): string {
  const days = Math.floor(sec / 86400)
  const hrs = Math.floor((sec % 86400) / 3600)
  const mins = Math.floor((sec % 3600) / 60)
  if (days > 0) return lang === 'en' ? `${days}d ${hrs}h` : `${days}天 ${hrs}小时`
  if (hrs > 0) return lang === 'en' ? `${hrs}h ${mins}m` : `${hrs}小时 ${mins}分`
  return lang === 'en' ? `${mins}m` : `${mins}分钟`
}

export function AdminOpsModal({
  open,
  currentUser,
  onClose,
  onSelectRepo,
  onReposChanged,
  onToast,
}: AdminOpsModalProps) {
  const { lang } = useI18n()
  const [tab, setTab] = useState<'users' | 'repos' | 'runtime'>('users')
  const [data, setData] = useState<AdminOverviewResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [busyUserId, setBusyUserId] = useState<string | null>(null)
  const [resetTarget, setResetTarget] = useState<{ id: string; handle: string } | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [creatingInvite, setCreatingInvite] = useState(false)
  const [copiedCode, setCopiedCode] = useState<string | null>(null)

  const loadOverview = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.getAdminOverview()
      setData(res)
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to load server ops overview' : '加载服务端运维信息失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setLoading(false)
    }
  }, [lang, onToast])

  useEffect(() => {
    if (!open) return
    setResetTarget(null)
    setNewPassword('')
    void loadOverview()
  }, [open, loadOverview])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const handleToggleRole = async (userId: string, nextRole: 'admin' | 'member') => {
    setBusyUserId(userId)
    try {
      await api.adminUpdateUser(userId, { role: nextRole })
      await loadOverview()
      onToast?.(
        'success',
        lang === 'en' ? 'Updated user role' : '已更新用户角色',
      )
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to update role' : '更新角色失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyUserId(null)
    }
  }

  const handleSubmitResetPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!resetTarget || newPassword.length < 6) return
    setBusyUserId(resetTarget.id)
    try {
      await api.adminUpdateUser(resetTarget.id, { reset_password: newPassword })
      onToast?.(
        'success',
        lang === 'en'
          ? `Password reset for @${resetTarget.handle}`
          : `已重置 @${resetTarget.handle} 的密码并刷新其登录会话`,
      )
      setResetTarget(null)
      setNewPassword('')
      await loadOverview()
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Password reset failed' : '重置密码失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyUserId(null)
    }
  }

  const handleDeleteUser = async (userId: string, handle: string) => {
    if (
      !window.confirm(
        lang === 'en'
          ? `Delete user @${handle}? Their sessions and PATs will be revoked immediately.`
          : `确定删除用户 @${handle} 吗？其登录态与 Token 将立即失效。`,
      )
    ) {
      return
    }
    setBusyUserId(userId)
    try {
      await api.adminDeleteUser(userId)
      await loadOverview()
      onToast?.('info', lang === 'en' ? `Deleted @${handle}` : `已删除用户 @${handle}`)
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Delete user failed' : '删除用户失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setBusyUserId(null)
    }
  }

  const handleCreateServerInvite = async () => {
    setCreatingInvite(true)
    try {
      const inv = await api.adminCreateServerInvite({ max_uses: 10, expires_hours: 168 })
      const url = `${window.location.origin}/invite/${inv.code}`
      await copyToClipboard(url)
      setCopiedCode(inv.code)
      setTimeout(() => setCopiedCode((c) => (c === inv.code ? null : c)), 2000)
      await loadOverview()
      onToast?.(
        'success',
        lang === 'en' ? 'Registration invite copied' : '已生成服务器注册邀请链接并复制',
        url,
      )
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to create invite' : '生成邀请链接失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setCreatingInvite(false)
    }
  }

  const handleRevokeInvite = async (code: string) => {
    try {
      await api.revokeInvite(code)
      await loadOverview()
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to revoke invite' : '撤销邀请链接失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleDeleteRepo = async (repoId: string, repoName: string) => {
    if (
      !window.confirm(
        lang === 'en'
          ? `Remove "${repoName}" from PaperOps server registry? (Files on disk remain untouched.)`
          : `确定从服务端移除论文「${repoName}」吗？（不会删除磁盘上的原始目录）`,
      )
    ) {
      return
    }
    try {
      await api.deleteRepo(repoId)
      await loadOverview()
      onReposChanged?.()
      onToast?.('info', lang === 'en' ? `Removed ${repoName}` : `已移除论文 ${repoName}`)
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to remove paper' : '移除论文失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-admin-ops-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--po-border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-[#47A141]" />
            <h2 className="text-sm font-semibold text-[var(--po-text-primary)]">
              {lang === 'en' ? 'Server Admin & Ops Panel' : '服务端管理员运维面板'}
            </h2>
            {data && (
              <span className="rounded-full border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2 py-0.5 font-mono text-[10px] text-[var(--po-text-muted)]">
                v{data.server.version}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--po-border-strong)] px-2.5 py-1 text-[11px] text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              {lang === 'en' ? 'Refresh' : '刷新'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        {data && (
          <div className="grid grid-cols-2 gap-2.5 border-b border-[var(--po-border)] bg-[var(--po-bg-canvas)]/70 px-5 py-3 sm:grid-cols-5">
            <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-3 py-2">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--po-text-muted)]">
                <Users className="h-3 w-3 text-sky-400" />
                {lang === 'en' ? 'Users / Online' : '注册 / 在线'}
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--po-text-primary)]">
                {data.users.length}{' '}
                <span className="text-[11px] font-medium text-emerald-400">
                  / {data.runtime.online_users_count}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-3 py-2">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--po-text-muted)]">
                <FolderGit2 className="h-3 w-3 text-purple-400" />
                {lang === 'en' ? 'Papers' : '论文仓库'}
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--po-text-primary)]">
                {data.repos.length}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-3 py-2">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--po-text-muted)]">
                <Activity className="h-3 w-3 text-emerald-400" />
                {lang === 'en' ? 'Yjs Rooms / WS' : '协同房间 / WS'}
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--po-text-primary)]">
                {data.runtime.active_yjs_rooms}{' '}
                <span className="text-[11px] font-medium text-[var(--po-text-muted)]">
                  / {data.runtime.workspace_ws_connections + data.runtime.yjs_connections}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-3 py-2">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--po-text-muted)]">
                <HardDrive className="h-3 w-3 text-amber-400" />
                {lang === 'en' ? 'Disk Free' : '磁盘剩余'}
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--po-text-primary)]">
                {data.server.disk_free_gb} GB
              </div>
            </div>

            <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-3 py-2">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--po-text-muted)]">
                <Server className="h-3 w-3 text-cyan-400" />
                {lang === 'en' ? 'Uptime' : '运行时长'}
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold text-[var(--po-text-primary)]">
                {formatUptime(data.server.uptime_seconds, lang)}
              </div>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div className="flex items-center gap-2 border-b border-[var(--po-border)] px-5 py-2 text-xs">
          <button
            type="button"
            onClick={() => setTab('users')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
              tab === 'users'
                ? 'bg-[#47A141]/15 text-[#47A141] ring-1 ring-[#47A141]/40'
                : 'text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {lang === 'en' ? `Users (${data?.users.length ?? 0})` : `用户管理 (${data?.users.length ?? 0})`}
          </button>
          <button
            type="button"
            onClick={() => setTab('repos')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
              tab === 'repos'
                ? 'bg-[#47A141]/15 text-[#47A141] ring-1 ring-[#47A141]/40'
                : 'text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]'
            }`}
          >
            <FolderGit2 className="h-3.5 w-3.5" />
            {lang === 'en' ? `Papers (${data?.repos.length ?? 0})` : `论文仓库 (${data?.repos.length ?? 0})`}
          </button>
          <button
            type="button"
            onClick={() => setTab('runtime')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition ${
              tab === 'runtime'
                ? 'bg-[#47A141]/15 text-[#47A141] ring-1 ring-[#47A141]/40'
                : 'text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]'
            }`}
          >
            <Bot className="h-3.5 w-3.5" />
            {lang === 'en' ? 'Runtime & Watchers' : '运行状态 & Agent'}
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {loading && !data ? (
            <div className="flex items-center justify-center py-12 text-[var(--po-text-muted)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#47A141]" />
              Loading...
            </div>
          ) : !data ? null : tab === 'users' ? (
            <>
              {/* Server-Wide Registration Invite Strip */}
              <div className="rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[var(--po-text-primary)]">
                      {lang === 'en' ? 'Server Registration Invites' : '全站新成员注册邀请链接'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--po-text-muted)]">
                      {lang === 'en'
                        ? 'Allow labmates to register an account without pre-binding a specific paper.'
                        : '生成通用注册链接，同学注册后可自行导入论文或被拉入任意论文项目。'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={creatingInvite}
                    onClick={() => void handleCreateServerInvite()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#47A141] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                  >
                    {creatingInvite ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Link2 className="h-3.5 w-3.5" />
                    )}
                    {lang === 'en' ? 'New Invite Link' : '生成注册链接'}
                  </button>
                </div>

                {data.server_invites.length > 0 && (
                  <div className="mt-3 space-y-1.5">
                    {data.server_invites.map((inv) => {
                      const url = `${window.location.origin}/invite/${inv.code}`
                      return (
                        <div
                          key={inv.code}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-3 py-1.5"
                        >
                          <span className="truncate font-mono text-[11px] text-[var(--po-text-secondary)]">
                            {url}
                          </span>
                          <div className="flex items-center gap-2 text-[10.5px] text-[var(--po-text-muted)]">
                            <span>
                              {inv.uses_count ?? 0}/{inv.max_uses === 0 ? '∞' : inv.max_uses}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                void copyToClipboard(url)
                                setCopiedCode(inv.code)
                                setTimeout(
                                  () => setCopiedCode((c) => (c === inv.code ? null : c)),
                                  1800,
                                )
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[var(--po-border-strong)] px-2 py-0.5 text-[var(--po-text-primary)] hover:bg-[var(--po-bg-hover)]"
                            >
                              {copiedCode === inv.code ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              {lang === 'en' ? 'Copy' : '复制'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRevokeInvite(inv.code)}
                              className="rounded p-1 text-[var(--po-text-muted)] hover:bg-red-500/15 hover:text-red-400"
                              title={lang === 'en' ? 'Revoke' : '撤销'}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Password Reset Inline Form */}
              {resetTarget && (
                <form
                  onSubmit={(e) => void handleSubmitResetPassword(e)}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3"
                >
                  <KeyRound className="h-4 w-4 shrink-0 text-amber-300" />
                  <span className="font-semibold text-amber-200">
                    {lang === 'en'
                      ? `Reset password for @${resetTarget.handle}:`
                      : `重置 @${resetTarget.handle} 的新密码：`}
                  </span>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoFocus
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={lang === 'en' ? 'New password (min 6 chars)' : '新密码（至少 6 位）'}
                    className="min-w-[180px] flex-1 rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2.5 py-1 text-xs text-[var(--po-text-primary)] focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={newPassword.length < 6 || busyUserId === resetTarget.id}
                    className="rounded-md bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-500 disabled:opacity-45"
                  >
                    {lang === 'en' ? 'Confirm' : '确认重置'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetTarget(null)
                      setNewPassword('')
                    }}
                    className="rounded-md border border-[var(--po-border-strong)] px-2.5 py-1 text-[var(--po-text-secondary)]"
                  >
                    {lang === 'en' ? 'Cancel' : '取消'}
                  </button>
                </form>
              )}

              {/* Users Table */}
              <div className="overflow-hidden rounded-xl border border-[var(--po-border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-[var(--po-border)] bg-[var(--po-bg-canvas)] text-[11px] text-[var(--po-text-muted)]">
                    <tr>
                      <th className="px-3.5 py-2.5 font-medium">
                        {lang === 'en' ? 'User' : '用户'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Role' : '全局角色'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Papers' : '论文数'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Sessions / PATs' : '会话 / PAT'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Joined' : '注册时间'}
                      </th>
                      <th className="px-3.5 py-2.5 text-right font-medium">
                        {lang === 'en' ? 'Actions' : '操作'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--po-border)]">
                    {data.users.map((u) => {
                      const isSelf = currentUser?.id === u.id
                      const isOnline = data.runtime.online_handles.includes(u.handle)
                      const busy = busyUserId === u.id
                      return (
                        <tr key={u.id} className="hover:bg-[var(--po-bg-hover)]/40">
                          <td className="px-3.5 py-2.5">
                            <div className="flex items-center gap-2">
                              <span
                                className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                                style={{ backgroundColor: u.color || '#3b82f6' }}
                              >
                                {(u.display_name || u.handle).slice(0, 1).toUpperCase()}
                                {isOnline && (
                                  <span className="absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-[var(--po-bg-surface)]" />
                                )}
                              </span>
                              <div>
                                <div className="font-semibold text-[var(--po-text-primary)]">
                                  {u.display_name}
                                  {isSelf && (
                                    <span className="ml-1.5 rounded bg-[var(--po-bg-canvas)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--po-text-muted)]">
                                      {lang === 'en' ? 'You' : '我'}
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono text-[10.5px] text-[var(--po-text-muted)]">
                                  @{u.handle}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <select
                              disabled={isSelf || busy}
                              value={u.role}
                              onChange={(e) =>
                                void handleToggleRole(u.id, e.target.value as 'admin' | 'member')
                              }
                              className="rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--po-text-primary)] disabled:opacity-50"
                            >
                              <option value="admin">admin</option>
                              <option value="member">member</option>
                            </select>
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[var(--po-text-secondary)]">
                            {u.repo_count}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[var(--po-text-secondary)]">
                            {u.session_count} / {u.pat_count}
                          </td>
                          <td className="px-3 py-2.5 text-[11px] text-[var(--po-text-muted)]">
                            {new Date(u.created_at).toLocaleDateString()}
                          </td>
                          <td className="px-3.5 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setResetTarget({ id: u.id, handle: u.handle })
                                  setNewPassword('')
                                }}
                                title={lang === 'en' ? 'Reset password' : '重置密码'}
                                className="rounded border border-[var(--po-border-strong)] px-2 py-0.5 text-[11px] text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
                              >
                                <KeyRound className="h-3 w-3" />
                              </button>
                              {!isSelf && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleDeleteUser(u.id, u.handle)}
                                  title={lang === 'en' ? 'Delete user' : '删除用户'}
                                  className="rounded border border-red-500/35 px-2 py-0.5 text-[11px] text-red-400 hover:bg-red-500/15"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : tab === 'repos' ? (
            data.repos.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--po-border-strong)] py-10 text-center text-[var(--po-text-muted)]">
                {lang === 'en' ? 'No papers registered on this server yet.' : '当前服务端暂无已登记论文。'}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-[var(--po-border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-[var(--po-border)] bg-[var(--po-bg-canvas)] text-[11px] text-[var(--po-text-muted)]">
                    <tr>
                      <th className="px-3.5 py-2.5 font-medium">
                        {lang === 'en' ? 'Paper' : '论文'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Members' : '成员'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Sync' : '远程同步'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Open Issues / PRs' : '待处理 / PR'}
                      </th>
                      <th className="px-3 py-2.5 font-medium">
                        {lang === 'en' ? 'Disk' : '占用'}
                      </th>
                      <th className="px-3.5 py-2.5 text-right font-medium">
                        {lang === 'en' ? 'Actions' : '操作'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--po-border)]">
                    {data.repos.map((r) => (
                      <tr key={r.id} className="hover:bg-[var(--po-bg-hover)]/40">
                        <td className="px-3.5 py-2.5">
                          <div className="font-semibold text-[var(--po-text-primary)]">{r.name}</div>
                          <div className="font-mono text-[10.5px] text-[var(--po-text-muted)]">
                            {r.venue} · {r.id}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {r.members.slice(0, 4).map((m) => (
                              <span
                                key={m.handle}
                                className="rounded bg-[var(--po-bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--po-text-secondary)]"
                              >
                                @{m.handle}
                              </span>
                            ))}
                            {r.members.length > 4 && (
                              <span className="text-[10px] text-[var(--po-text-muted)]">
                                +{r.members.length - 4}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-[11px]">
                          {r.remote_provider ? (
                            <span className="rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                              {r.remote_provider}
                            </span>
                          ) : (
                            <span className="text-[var(--po-text-muted)]">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[var(--po-text-secondary)]">
                          {r.open_issues} / {r.open_prs}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[var(--po-text-secondary)]">
                          {r.disk_mb.toFixed(1)} MB
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {onSelectRepo && (
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectRepo(r.id)
                                  onClose()
                                }}
                                className="rounded border border-[var(--po-border-strong)] px-2 py-0.5 text-[11px] text-[var(--po-text-primary)] hover:bg-[var(--po-bg-hover)]"
                              >
                                {lang === 'en' ? 'Open' : '打开'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDeleteRepo(r.id, r.name)}
                              className="rounded border border-red-500/35 px-2 py-0.5 text-[11px] text-red-400 hover:bg-red-500/15"
                              title={lang === 'en' ? 'Remove paper' : '移除论文'}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5">
                <div className="font-semibold text-[var(--po-text-primary)]">
                  {lang === 'en' ? 'Server Configuration' : '服务器运行配置'}
                </div>
                <dl className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <dt className="text-[10.5px] text-[var(--po-text-muted)]">Workspace Root</dt>
                    <dd className="truncate font-mono text-[11px] text-[var(--po-text-secondary)]">
                      {data.server.workspace_root || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10.5px] text-[var(--po-text-muted)]">Makefile Compile</dt>
                    <dd className="font-mono text-[11px] text-[var(--po-text-secondary)]">
                      {data.server.allow_makefile ? 'enabled (--allow-makefile)' : 'disabled (sandboxed)'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10.5px] text-[var(--po-text-muted)]">Disk Usage</dt>
                    <dd className="font-mono text-[11px] text-[var(--po-text-secondary)]">
                      {data.server.disk_used_gb} / {data.server.disk_total_gb} GB ({data.server.disk_free_gb} GB free)
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[10.5px] text-[var(--po-text-muted)]">Online Handles</dt>
                    <dd className="font-mono text-[11px] text-[var(--po-text-secondary)]">
                      {data.runtime.online_handles.length > 0
                        ? data.runtime.online_handles.map((h) => `@${h}`).join(', ')
                        : '—'}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5">
                <div className="font-semibold text-[var(--po-text-primary)]">
                  {lang === 'en'
                    ? `Active Open Agent Watchers (${data.runtime.active_watchers.length})`
                    : `在线 Open Agent 监听 (${data.runtime.active_watchers.length})`}
                </div>
                {data.runtime.active_watchers.length === 0 ? (
                  <div className="mt-2 text-[11px] text-[var(--po-text-muted)]">
                    {lang === 'en' ? 'No active agents connected right now.' : '当前暂无在线监听中的 Agent。'}
                  </div>
                ) : (
                  <div className="mt-2 space-y-1.5">
                    {data.runtime.active_watchers.map((w, idx) => (
                      <div
                        key={`${w.repo_id}-${w.handle}-${idx}`}
                        className="flex items-center justify-between rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-3 py-1.5"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              w.state === 'working' ? 'animate-pulse bg-cyan-400' : 'bg-emerald-400'
                            }`}
                          />
                          <span className="font-semibold text-[var(--po-text-primary)]">
                            {w.display_name}
                          </span>
                          <span className="font-mono text-[10.5px] text-[var(--po-text-muted)]">
                            @{w.handle}
                          </span>
                        </div>
                        <span className="font-mono text-[10.5px] text-[var(--po-text-muted)]">
                          {w.repo_id} · {w.state}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
