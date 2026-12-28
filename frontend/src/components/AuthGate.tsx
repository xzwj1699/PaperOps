import { useEffect, useState } from 'react'
import { KeyRound, Loader2, LogIn, ShieldCheck, UserPlus } from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { AuthUser, InviteInfo } from '../types'
import { PaperOpsLogo } from './PaperOpsLogo'

interface AuthGateProps {
  needsSetup: boolean
  initialInviteCode?: string | null
  onAuthenticated: (user: AuthUser, joinedRepoId?: string | null) => void
}

export function AuthGate({
  needsSetup,
  initialInviteCode,
  onAuthenticated,
}: AuthGateProps) {
  const { lang } = useI18n()
  const [mode, setMode] = useState<'setup' | 'login' | 'register'>(() =>
    needsSetup ? 'setup' : initialInviteCode ? 'register' : 'login',
  )
  const [inviteCode, setInviteCode] = useState(initialInviteCode ?? '')
  const [inviteInfo, setInviteInfo] = useState<InviteInfo | null>(null)
  const [inviteErr, setInviteErr] = useState<string | null>(null)
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (needsSetup) setMode('setup')
  }, [needsSetup])

  useEffect(() => {
    const code = inviteCode.trim()
    if (mode !== 'register' || !code) {
      setInviteInfo(null)
      setInviteErr(null)
      return
    }
    let cancelled = false
    api
      .inspectInvite(code)
      .then((info) => {
        if (!cancelled) {
          setInviteInfo(info)
          setInviteErr(null)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setInviteInfo(null)
          setInviteErr(err instanceof Error ? err.message : 'Invalid invite')
        }
      })
    return () => {
      cancelled = true
    }
  }, [inviteCode, mode])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      if (mode === 'setup') {
        const res = await api.setupAdmin({
          handle: handle.trim(),
          display_name: displayName.trim() || handle.trim(),
          password,
        })
        onAuthenticated(res.user)
      } else if (mode === 'register') {
        const res = await api.registerWithInvite({
          invite_code: inviteCode.trim(),
          handle: handle.trim(),
          display_name: displayName.trim() || handle.trim(),
          password,
        })
        onAuthenticated(res.user, res.joined_repo_id)
      } else {
        const res = await api.login({ handle: handle.trim(), password })
        let joined: string | null = null
        if (inviteCode.trim()) {
          try {
            const acc = await api.acceptInvite(inviteCode.trim())
            joined = acc.repo_id ?? null
          } catch (invErr) {
            setError(
              invErr instanceof Error
                ? invErr.message
                : lang === 'en'
                  ? 'Invite link is invalid or expired.'
                  : '邀请链接无效或已过期，已直接登录你的账号。',
            )
          }
        }
        onAuthenticated(res.user, joined)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-[var(--po-bg-canvas)] px-4 py-8 text-[var(--po-text-primary)]">
      <div className="w-full max-w-md rounded-2xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] p-7 shadow-2xl">
        {/* Brand Header */}
        <div className="mb-6 flex flex-col items-center text-center">
          <PaperOpsLogo className="mb-3 h-12 w-12 drop-shadow-sm" />
          <h1 className="text-xl font-bold tracking-tight">
            Paper<span className="font-semibold text-[#47A141]">Ops</span>
          </h1>
          <p className="mt-1 text-xs text-[var(--po-text-muted)]">
            {mode === 'setup'
              ? lang === 'en'
                ? 'Initialize lab server admin account'
                : '初始化实验室协作服务器管理员账号'
              : mode === 'register'
                ? lang === 'en'
                  ? 'Join your lab workspace via invite'
                  : '通过邀请链接加入实验室论文协作'
                : lang === 'en'
                  ? 'Sign in to your lab paper workspace'
                  : '登录实验室论文协作工作台'}
          </p>
        </div>

        {/* Invite Preview Banner */}
        {inviteInfo && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              {inviteInfo.repo_name
                ? lang === 'en'
                  ? `Invited to "${inviteInfo.repo_name}" as ${inviteInfo.project_role}`
                  : `受邀加入《${inviteInfo.repo_name}》（${
                      inviteInfo.project_role === 'editor' ? '编辑者' : '审阅批注者'
                    }）`
                : lang === 'en'
                  ? 'Valid workspace invite'
                  : '有效的工作区邀请码'}
            </span>
          </div>
        )}
        {inviteErr && mode === 'register' && (
          <div className="mb-4 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {inviteErr}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          {mode === 'register' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Invite Code' : '邀请码'}
              </label>
              <input
                type="text"
                required
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder={lang === 'en' ? 'Paste invite code' : '粘贴邀请码'}
                className="w-full rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--po-text-secondary)]">
              {lang === 'en' ? 'Handle (@username)' : '用户名（用于 @提及，如 alice）'}
            </label>
            <input
              type="text"
              required
              autoFocus
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="alice"
              className="w-full rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
            />
          </div>

          {(mode === 'setup' || mode === 'register') && (
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Display Name' : '显示姓名'}
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={lang === 'en' ? 'Alice Zhang' : '张同学 / 陈老师'}
                className="w-full rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--po-text-secondary)]">
              {lang === 'en' ? 'Password (min 6 chars)' : '密码（至少 6 位）'}
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••"
              className="w-full rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-2 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#47A141] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#3d8d38] disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : mode === 'setup' ? (
              <KeyRound className="h-3.5 w-3.5" />
            ) : mode === 'register' ? (
              <UserPlus className="h-3.5 w-3.5" />
            ) : (
              <LogIn className="h-3.5 w-3.5" />
            )}
            {mode === 'setup'
              ? lang === 'en'
                ? 'Create Admin & Enter'
                : '创建管理员并进入'
              : mode === 'register'
                ? lang === 'en'
                  ? 'Join Workspace'
                  : '注册并加入'
                : lang === 'en'
                  ? 'Sign In'
                  : '登录'}
          </button>
        </form>

        {!needsSetup && (
          <div className="mt-4 flex justify-center border-t border-[var(--po-border)] pt-4 text-xs text-[var(--po-text-muted)]">
            {mode === 'login' ? (
              <button
                type="button"
                onClick={() => {
                  setError(null)
                  setMode('register')
                }}
                className="hover:text-[var(--po-accent-text)]"
              >
                {lang === 'en' ? 'Have an invite link? Register' : '有邀请码？点击注册加入'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setError(null)
                  setMode('login')
                }}
                className="hover:text-[var(--po-accent-text)]"
              >
                {lang === 'en' ? 'Already have an account? Sign in' : '已有账号？直接登录'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
