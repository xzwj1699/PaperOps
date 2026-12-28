import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  GitBranch,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Settings2,
  Trash2,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { GitSyncStatusResponse } from '../types'

interface GitSyncModalProps {
  open: boolean
  repoId: string | null
  repoName?: string | null
  canEdit?: boolean
  canManageRemote?: boolean
  onClose: () => void
  onSynced?: () => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const PROVIDER_META: Record<string, { label: string; colorCls: string }> = {
  overleaf: {
    label: 'Overleaf Git',
    colorCls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  github: {
    label: 'GitHub',
    colorCls: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  },
  gitlab: {
    label: 'GitLab',
    colorCls: 'border-orange-500/40 bg-orange-500/15 text-orange-300',
  },
  git: {
    label: 'Git Remote',
    colorCls: 'border-purple-500/40 bg-purple-500/15 text-purple-300',
  },
}

export function GitSyncModal({
  open,
  repoId,
  repoName,
  canEdit = true,
  canManageRemote = true,
  onClose,
  onSynced,
  onToast,
}: GitSyncModalProps) {
  const { lang } = useI18n()
  const [status, setStatus] = useState<GitSyncStatusResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [pulling, setPulling] = useState(false)
  const [pushing, setPushing] = useState(false)
  const [savingRemote, setSavingRemote] = useState(false)

  const [showConfig, setShowConfig] = useState(false)
  const [remoteUrl, setRemoteUrl] = useState('')
  const [branch, setBranch] = useState('')
  const [gitToken, setGitToken] = useState('')
  const [commitMessage, setCommitMessage] = useState('')
  const [conflictFiles, setConflictFiles] = useState<string[]>([])
  const [actionBanner, setActionBanner] = useState<{
    type: 'success' | 'warn' | 'error'
    text: string
  } | null>(null)

  const loadStatus = useCallback(
    async (doFetch = false) => {
      if (!repoId) return
      if (doFetch) setFetching(true)
      else setLoading(true)
      try {
        const res = await api.getGitSyncStatus(repoId, doFetch)
        setStatus(res)
        if (res.remote_url) {
          setRemoteUrl((prev) => prev || res.remote_url)
        }
        if (res.remote_branch || res.branch) {
          setBranch((prev) => prev || res.remote_branch || res.branch)
        }
        if (!res.configured) {
          setShowConfig(true)
        }
      } catch (err) {
        onToast?.(
          'error',
          lang === 'en' ? 'Failed to inspect Git sync status' : '获取同步状态失败',
          err instanceof Error ? err.message : undefined,
        )
      } finally {
        setLoading(false)
        setFetching(false)
      }
    },
    [lang, onToast, repoId],
  )

  useEffect(() => {
    if (!open || !repoId) return
    setConflictFiles([])
    setActionBanner(null)
    setGitToken('')
    setShowConfig(false)
    setRemoteUrl('')
    setBranch('')
    void loadStatus(false)
  }, [open, repoId, loadStatus])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open || !repoId) return null

  const handleSaveRemote = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!remoteUrl.trim()) return
    setSavingRemote(true)
    setActionBanner(null)
    try {
      const payload: { remote_url: string; branch?: string; git_token?: string } = {
        remote_url: remoteUrl.trim(),
        branch: branch.trim(),
      }
      if (gitToken.trim()) {
        payload.git_token = gitToken.trim()
      }
      const next = await api.configureGitSyncRemote(repoId, payload)
      setStatus(next)
      setRemoteUrl(next.remote_url)
      setBranch(next.remote_branch || next.branch || '')
      setGitToken('')
      setShowConfig(false)
      setActionBanner({
        type: 'success',
        text:
          lang === 'en'
            ? 'Remote saved securely. Checking remote status...'
            : '远程同步配置已加密保存，正在检查远程状态...',
      })
      void loadStatus(true)
    } catch (err) {
      setActionBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save remote',
      })
    } finally {
      setSavingRemote(false)
    }
  }

  const handleClearRemote = async () => {
    if (
      !window.confirm(
        lang === 'en'
          ? 'Clear stored Overleaf / Git sync token for this paper?'
          : '确定清除此论文保存的 Overleaf / Git 同步凭证吗？',
      )
    ) {
      return
    }
    try {
      await api.clearGitSyncRemote(repoId)
      setGitToken('')
      setActionBanner({
        type: 'success',
        text: lang === 'en' ? 'Cleared stored remote credentials.' : '已清除已保存的远程同步凭证。',
      })
      void loadStatus(false)
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to clear credentials' : '清除凭证失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handlePull = async () => {
    setPulling(true)
    setConflictFiles([])
    setActionBanner(null)
    try {
      const res = await api.pullGitSync(repoId)
      if (res.status === 'conflict') {
        setConflictFiles(res.conflict_files)
        setActionBanner({ type: 'warn', text: res.message })
      } else if (res.status === 'up_to_date') {
        setActionBanner({
          type: 'success',
          text: lang === 'en' ? 'Already up to date with remote.' : '本地已是最新版本，无需拉取。',
        })
      } else {
        setActionBanner({
          type: 'success',
          text:
            lang === 'en'
              ? `Pulled ${res.incoming_commits} commit(s), updated ${res.changed_files.length} file(s).`
              : `已拉取 ${res.incoming_commits} 条远程更新，同步了 ${res.changed_files.length} 个文件。`,
        })
        onToast?.(
          'success',
          lang === 'en' ? 'Pulled from remote' : '已从远程拉取最新修改',
          res.message,
        )
        onSynced?.()
      }
      await loadStatus(false)
    } catch (err) {
      setActionBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Pull failed',
      })
    } finally {
      setPulling(false)
    }
  }

  const handlePush = async () => {
    setPushing(true)
    setActionBanner(null)
    try {
      const res = await api.pushGitSync(repoId, commitMessage.trim())
      if (res.status === 'remote_ahead') {
        setActionBanner({
          type: 'warn',
          text:
            lang === 'en'
              ? 'Remote has newer edits (e.g. from Overleaf). Click Pull first, then Push again.'
              : '远程有更新的修改（例如合作者在 Overleaf 上的改动），请先点「拉取 Pull」合并后再推送。',
        })
      } else {
        setCommitMessage('')
        setActionBanner({
          type: 'success',
          text:
            lang === 'en'
              ? `Pushed to ${res.pushed_branch}${res.commit_hash ? ` (${res.commit_hash})` : ''}.`
              : `已成功推送到远程分支 ${res.pushed_branch}${res.commit_hash ? ` (${res.commit_hash})` : ''}。`,
        })
        onToast?.(
          'success',
          lang === 'en' ? 'Pushed to remote' : '已推送到远程',
          res.message,
        )
        onSynced?.()
      }
      await loadStatus(false)
    } catch (err) {
      setActionBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Push failed',
      })
    } finally {
      setPushing(false)
    }
  }

  const providerBadge = status?.provider
    ? PROVIDER_META[status.provider] ?? PROVIDER_META.git
    : null

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-git-sync-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--po-border)] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <GitBranch className="h-4 w-4 shrink-0 text-[#47A141]" />
            <h2 className="truncate text-sm font-semibold text-[var(--po-text-primary)]">
              {lang === 'en' ? 'Overleaf & Git Sync' : 'Overleaf / Git 双向同步'}
              {repoName ? ` · ${repoName}` : ''}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {loading && !status ? (
            <div className="flex items-center justify-center py-10 text-[var(--po-text-muted)]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#47A141]" />
              {lang === 'en' ? 'Checking sync status...' : '正在检查同步状态...'}
            </div>
          ) : (
            <>
              {/* Connection Status Card */}
              <div className="rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {providerBadge ? (
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${providerBadge.colorCls}`}
                      >
                        {providerBadge.label}
                      </span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center rounded-full border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--po-text-muted)]">
                        {lang === 'en' ? 'Not linked' : '未绑定远程'}
                      </span>
                    )}
                    {status?.has_token && (
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-emerald-400">
                        <KeyRound className="h-3 w-3" />
                        {lang === 'en' ? 'Token encrypted' : '凭证已加密保存'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {status?.configured && (
                      <button
                        type="button"
                        disabled={fetching || pulling || pushing}
                        onClick={() => void loadStatus(true)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)] disabled:opacity-45"
                      >
                        <RefreshCw className={`h-3 w-3 ${fetching ? 'animate-spin' : ''}`} />
                        {lang === 'en' ? 'Check Remote' : '检查远程更新'}
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => setShowConfig((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
                      >
                        <Settings2 className="h-3 w-3" />
                        {status?.configured
                          ? lang === 'en'
                            ? 'Settings'
                            : '配置'
                          : lang === 'en'
                            ? 'Connect Remote'
                            : '绑定远程'}
                      </button>
                    )}
                  </div>
                </div>

                {status?.remote_url && (
                  <div className="mt-2 truncate font-mono text-[11px] text-[var(--po-text-muted)]">
                    {status.remote_url}
                    {status.remote_branch ? ` (${status.remote_branch})` : ''}
                  </div>
                )}

                {status?.configured && (
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-2 text-center">
                      <div className="font-mono text-base font-bold text-sky-400">
                        ↓ {status.behind}
                      </div>
                      <div className="text-[10.5px] text-[var(--po-text-muted)]">
                        {lang === 'en' ? 'Remote updates' : '远程待拉取'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-2 text-center">
                      <div className="font-mono text-base font-bold text-emerald-400">
                        ↑ {status.ahead}
                      </div>
                      <div className="text-[10.5px] text-[var(--po-text-muted)]">
                        {lang === 'en' ? 'Commits to push' : '本地待推送'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-surface)] px-2.5 py-2 text-center">
                      <div className="font-mono text-base font-bold text-amber-400">
                        {status.dirty_count ?? status.dirty_files.length}
                      </div>
                      <div className="text-[10.5px] text-[var(--po-text-muted)]">
                        {lang === 'en' ? 'Modified files' : '未提交改动'}
                      </div>
                    </div>
                  </div>
                )}

                {status?.fetch_error && (
                  <div className="mt-2.5 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
                    {status.fetch_error}
                  </div>
                )}
              </div>

              {/* Action Feedback Banner */}
              {actionBanner && (
                <div
                  className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11.5px] ${
                    actionBanner.type === 'success'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : actionBanner.type === 'warn'
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                        : 'border-red-500/40 bg-red-500/10 text-red-200'
                  }`}
                >
                  {actionBanner.type === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="leading-relaxed">{actionBanner.text}</span>
                </div>
              )}

              {/* Conflict File List (safe abort preserved manuscript) */}
              {conflictFiles.length > 0 && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/8 p-3">
                  <div className="font-semibold text-amber-200">
                    {lang === 'en'
                      ? 'Conflicting files detected (local edits safely preserved):'
                      : '检测到以下文件存在并发修改冲突（已自动中止合并，保护本地稿件未被破坏）：'}
                  </div>
                  <ul className="mt-1.5 list-inside list-disc space-y-0.5 font-mono text-[11px] text-amber-100">
                    {conflictFiles.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 1-Click Pull & Push Controls */}
              {status?.configured && canEdit && (
                <div className="space-y-3 rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                      {lang === 'en'
                        ? 'Commit message for Push (optional)'
                        : '推送说明 Commit Message（可选）'}
                    </label>
                    <input
                      type="text"
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                      placeholder={
                        lang === 'en'
                          ? 'e.g. Polish intro & address reviewer comments'
                          : '如：润色 Introduction 并合入审稿 PR'
                      }
                      className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-3 py-1.5 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      data-git-sync-pull-btn="true"
                      disabled={pulling || pushing}
                      onClick={() => void handlePull()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/45 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-45"
                    >
                      {pulling ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                      )}
                      {pulling
                        ? lang === 'en'
                          ? 'Pulling...'
                          : '拉取中...'
                        : lang === 'en'
                          ? 'Pull from Remote'
                          : '拉取远程更新 (Pull)'}
                    </button>

                    <button
                      type="button"
                      data-git-sync-push-btn="true"
                      disabled={pulling || pushing}
                      onClick={() => void handlePush()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#47A141] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#3d8d38] disabled:opacity-45"
                    >
                      {pushing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowUpFromLine className="h-3.5 w-3.5" />
                      )}
                      {pushing
                        ? lang === 'en'
                          ? 'Pushing...'
                          : '推送中...'
                        : lang === 'en'
                          ? 'Commit & Push'
                          : '提交并推送 (Push)'}
                    </button>
                  </div>
                </div>
              )}

              {/* Remote URL & Token Configuration Form */}
              {showConfig && canEdit && (
                <form
                  onSubmit={(e) => void handleSaveRemote(e)}
                  className="space-y-3 rounded-xl border border-[var(--po-border)] bg-[var(--po-bg-canvas)] p-3.5"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--po-text-primary)]">
                      <Link2 className="h-3.5 w-3.5 text-[#47A141]" />
                      {lang === 'en'
                        ? 'Connect Overleaf or GitHub Repository'
                        : '绑定 Overleaf 或 GitHub 远程仓库'}
                    </div>
                    {status?.has_token && canManageRemote && (
                      <button
                        type="button"
                        onClick={() => void handleClearRemote()}
                        className="inline-flex items-center gap-1 text-[11px] text-red-400 hover:underline"
                      >
                        <Trash2 className="h-3 w-3" />
                        {lang === 'en' ? 'Clear Token' : '清除凭证'}
                      </button>
                    )}
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                      {lang === 'en'
                        ? 'Overleaf Project URL or Git HTTPS URL'
                        : 'Overleaf 项目链接 或 Git HTTPS 地址'}
                    </label>
                    <input
                      type="text"
                      required
                      value={remoteUrl}
                      onChange={(e) => setRemoteUrl(e.target.value)}
                      placeholder="https://www.overleaf.com/project/... or https://github.com/org/paper.git"
                      className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-3 py-1.5 font-mono text-[11.5px] text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
                    />
                    <p className="mt-1 text-[10.5px] text-[var(--po-text-muted)]">
                      {lang === 'en'
                        ? 'Overleaf web URLs are automatically converted to git.overleaf.com.'
                        : '直接粘贴 Overleaf 浏览器地址栏链接即可，会自动转换为 git.overleaf.com 地址。'}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                        {lang === 'en'
                          ? 'Git / Overleaf Token'
                          : 'Overleaf Git Token / GitHub PAT'}
                      </label>
                      <input
                        type="password"
                        value={gitToken}
                        onChange={(e) => setGitToken(e.target.value)}
                        placeholder={
                          status?.has_token
                            ? lang === 'en'
                              ? 'Leave blank to keep saved token'
                              : '留空则保留当前已加密保存的 Token'
                            : 'olp_... / ghp_...'
                        }
                        className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-3 py-1.5 font-mono text-[11.5px] text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                        {lang === 'en' ? 'Branch (optional)' : '同步分支（选填）'}
                      </label>
                      <input
                        type="text"
                        value={branch}
                        onChange={(e) => setBranch(e.target.value)}
                        placeholder="master / main"
                        className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-3 py-1.5 font-mono text-[11.5px] text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    {status?.configured && (
                      <button
                        type="button"
                        onClick={() => setShowConfig(false)}
                        className="rounded-md border border-[var(--po-border-strong)] px-3 py-1.5 text-[11px] text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
                      >
                        {lang === 'en' ? 'Cancel' : '取消'}
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={savingRemote || !remoteUrl.trim()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-3.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-45"
                    >
                      {savingRemote && <Loader2 className="h-3 w-3 animate-spin" />}
                      {lang === 'en' ? 'Save Remote' : '保存远程配置'}
                    </button>
                  </div>
                </form>
              )}

              {status?.last_sync_at && (
                <div className="flex items-center justify-between text-[10.5px] text-[var(--po-text-muted)]">
                  <span>
                    {lang === 'en' ? 'Last sync:' : '上次同步：'}{' '}
                    {new Date(status.last_sync_at).toLocaleString()}
                  </span>
                  {status.last_sync_message && (
                    <span className="max-w-[60%] truncate">{status.last_sync_message}</span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
