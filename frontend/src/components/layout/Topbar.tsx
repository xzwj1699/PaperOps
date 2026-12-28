import { useEffect, useRef, useState } from 'react'
import {
  Clock,
  Copy,
  Eye,
  ExternalLink,
  FileArchive,
  GitBranch,
  Hammer,
  History,
  Loader2,
  MoreHorizontal,
  Palette,
  PanelRight,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Settings2,
  Sparkles,
  Users,
} from 'lucide-react'
import { AppearancePopover } from '../AppearancePopover'
import { useI18n } from '../../i18n'
import type {
  AgentEditPolicy,
  AgentStatus,
  AuthStatusResponse,
  CompileReport,
  OnlineUser,
  PaperRepo,
  TexStatus,
} from '../../types'

interface TopbarProps {
  activeRepo: PaperRepo | null
  activeRepoId: string | null
  loadingRepoData: boolean
  agentStatus: AgentStatus | null
  pendingCommentCount: number
  dispatchingPending: boolean
  focusMode: boolean
  agentEditPolicy: AgentEditPolicy
  isServerMode: boolean
  authStatus: AuthStatusResponse | null
  onlineUsers: OnlineUser[]
  canCompile: boolean
  compiling: boolean
  compile: CompileReport | null
  showRightPdfPane: boolean
  texStatus: TexStatus | null
  runningAudit: boolean
  onRefresh: () => void
  onCopyWatchCommand: () => void
  onDispatchPending: () => void
  onChangeAgentEditPolicy: (next: AgentEditPolicy) => void
  onToggleFocusMode: () => void
  onSilentPeekCollaborator: (file: string, line: number) => void
  onOpenTeamModal: () => void
  onCompile: () => void
  onOpenPdf: () => void
  onOpenTexSetup: () => void
  onTogglePdfPane: () => void
  onRunAudit: () => void
  onOpenGitSync: () => void
  onOpenProjectSettings: () => void
  onCleanRecompile: () => void
  onOpenHistory: () => void
  onOpenExport: () => void
  onOpenSummonReview: () => void
}

export function Topbar({
  activeRepo,
  activeRepoId,
  loadingRepoData,
  agentStatus,
  pendingCommentCount,
  dispatchingPending,
  focusMode,
  agentEditPolicy,
  isServerMode,
  authStatus,
  onlineUsers,
  canCompile,
  compiling,
  compile,
  showRightPdfPane,
  texStatus,
  runningAudit,
  onRefresh,
  onCopyWatchCommand,
  onDispatchPending,
  onChangeAgentEditPolicy,
  onToggleFocusMode,
  onSilentPeekCollaborator,
  onOpenTeamModal,
  onCompile,
  onOpenPdf,
  onOpenTexSetup,
  onTogglePdfPane,
  onRunAudit,
  onOpenGitSync,
  onOpenProjectSettings,
  onCleanRecompile,
  onOpenHistory,
  onOpenExport,
  onOpenSummonReview,
}: TopbarProps) {
  const { lang, setLang, t } = useI18n()

  const [pendingMenuOpen, setPendingMenuOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [selectedOnlineUser, setSelectedOnlineUser] = useState<string | null>(null)
  const [appearanceOpen, setAppearanceOpen] = useState(false)

  const pendingMenuRef = useRef<HTMLDivElement | null>(null)
  const moreMenuRef = useRef<HTMLDivElement | null>(null)
  const onlineUsersMenuRef = useRef<HTMLDivElement | null>(null)
  const themeBtnRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!pendingMenuOpen && !moreMenuOpen && !selectedOnlineUser) return
    const handleClick = (e: MouseEvent) => {
      if (pendingMenuRef.current && !pendingMenuRef.current.contains(e.target as Node)) {
        setPendingMenuOpen(false)
      }
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false)
      }
      if (onlineUsersMenuRef.current && !onlineUsersMenuRef.current.contains(e.target as Node)) {
        setSelectedOnlineUser(null)
      }
    }
    window.addEventListener('mousedown', handleClick)
    return () => window.removeEventListener('mousedown', handleClick)
  }, [pendingMenuOpen, moreMenuOpen, selectedOnlineUser])

  return (
    <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#262c36] bg-[#161b22] px-5 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <h1 className="truncate text-sm font-semibold text-[#e6edf3]">
          {activeRepo ? activeRepo.name : t('topbar.noRepo')}
        </h1>
        {activeRepo && (
          <span className="rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 text-[11px] text-[#8b949e]">
            {activeRepo.venue}
          </span>
        )}
        <button
          type="button"
          disabled={!activeRepoId || loadingRepoData}
          onClick={onRefresh}
          title={t('topbar.refresh')}
          className="rounded-md p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3] disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingRepoData ? 'animate-spin' : ''}`} />
        </button>

        {/* Single-Conversation Live Watcher Status Pill */}
        {agentStatus?.watcher_connected ? (
          agentStatus.watcher_state === 'working' ? (
            <span
              title={t('topbar.watcherTooltipLive')}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/45 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.18)]"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
              {t('topbar.watcherWorking')}
            </span>
          ) : (
            <span
              title={t('topbar.watcherTooltipLive')}
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.2)]"
            >
              <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]" />
              {t('topbar.watcherListening')}
            </span>
          )
        ) : (
          <button
            type="button"
            onClick={() => {
              setPendingMenuOpen(false)
              onCopyWatchCommand()
            }}
            title={t('topbar.watcherTooltipOffline')}
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-[#0d1117] px-2.5 py-0.5 text-[11px] font-medium text-amber-200/90 transition hover:border-amber-400/60 hover:bg-amber-500/10"
          >
            <span className="h-2 w-2 rounded-full border border-zinc-400 bg-zinc-700" />
            {t('topbar.watcherOffline')}
            <Copy className="h-2.5 w-2.5 text-amber-300/80" />
          </button>
        )}

        {/* Pending Comments Pill (only shown when offline & pending > 0) */}
        {activeRepoId && pendingCommentCount > 0 && !agentStatus?.watcher_connected && (
          <div ref={pendingMenuRef} className="relative">
            <button
              type="button"
              disabled={dispatchingPending}
              onClick={() => setPendingMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
            >
              {dispatchingPending ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Clock className="h-3 w-3 animate-pulse" />
              )}
              {t('topbar.pendingComments', { n: pendingCommentCount })}
            </button>

            {pendingMenuOpen && (
              <div className="absolute top-full left-0 z-40 mt-1.5 w-64 overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22] p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setPendingMenuOpen(false)
                    onCopyWatchCommand()
                  }}
                  className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-xs transition hover:bg-[#21262d]"
                >
                  <Copy className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <div>
                    <div className="font-semibold text-[#e6edf3]">
                      {t('topbar.pendingCopyCmd')}
                    </div>
                    <div className="mt-0.5 text-[10px] text-[#8b949e]">
                      {t('topbar.pendingCopyCmdDesc')}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPendingMenuOpen(false)
                    onDispatchPending()
                  }}
                  className="mt-0.5 flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-xs transition hover:bg-[#21262d]"
                >
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <div>
                    <div className="font-medium text-[#c9d1d9]">
                      {t('topbar.pendingAutoArchive')}
                    </div>
                    <div className="mt-0.5 text-[10px] text-[#8b949e]">
                      {t('topbar.pendingAutoArchiveDesc')}
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Primary Top Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Theme & Appearance Popover Trigger */}
        <button
          ref={themeBtnRef}
          type="button"
          data-topbar-theme-btn="true"
          onClick={() => setAppearanceOpen((v) => !v)}
          title={t('topbar.appearance')}
          className={`inline-flex shrink-0 items-center justify-center rounded-md border p-1.5 transition ${
            appearanceOpen
              ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
              : 'border-[#30363d] bg-[#21262d] text-[#c9d1d9] hover:border-sky-500/45 hover:text-[#e6edf3]'
          }`}
          aria-label={t('topbar.appearance')}
        >
          <Palette className="h-3.5 w-3.5 text-sky-400" />
        </button>

        <AppearancePopover
          open={appearanceOpen}
          anchorRef={themeBtnRef}
          focusMode={focusMode}
          agentEditPolicy={agentEditPolicy}
          onChangeAgentEditPolicy={onChangeAgentEditPolicy}
          onToggleFocusMode={onToggleFocusMode}
          onClose={() => setAppearanceOpen(false)}
        />

        {/* Bilingual 中 / EN Switch Pill */}
        <div
          role="group"
          aria-label="Language switch"
          className="flex items-center rounded-md border border-[#30363d] bg-[#0d1117] p-0.5 text-[11px]"
        >
          <button
            type="button"
            onClick={() => setLang('zh')}
            className={`rounded px-2 py-1 font-semibold transition ${
              lang === 'zh'
                ? 'bg-sky-600/30 text-sky-200 ring-1 ring-sky-500/40'
                : 'text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            中
          </button>
          <button
            type="button"
            onClick={() => setLang('en')}
            className={`rounded px-2 py-1 font-semibold transition ${
              lang === 'en'
                ? 'bg-sky-600/30 text-sky-200 ring-1 ring-sky-500/40'
                : 'text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            EN
          </button>
        </div>

        {/* Multiplayer Online Collaborators + Share/Team Trigger */}
        {isServerMode && (
          <div className="flex items-center gap-1.5">
            {onlineUsers.length > 0 && (
              <div
                ref={onlineUsersMenuRef}
                className="relative flex items-center -space-x-1.5 pr-1"
              >
                {onlineUsers.slice(0, 5).map((u) => {
                  const isOpen = selectedOnlineUser === u.handle
                  const isSelf = authStatus?.user?.handle === u.handle
                  const tabLabel =
                    u.active_tab === 'write'
                      ? lang === 'en'
                        ? 'Writing'
                        : '写作页'
                      : u.active_tab === 'issues'
                        ? lang === 'en'
                          ? 'Discussions'
                          : '讨论区'
                        : u.active_tab === 'bib-anon'
                          ? lang === 'en'
                            ? 'Checks'
                            : '投稿检查'
                          : lang === 'en'
                            ? 'Overview'
                            : '总览'
                  return (
                    <div key={u.handle} className="relative">
                      <button
                        type="button"
                        data-online-user-avatar={u.handle}
                        onClick={() =>
                          setSelectedOnlineUser((prev) =>
                            prev === u.handle ? null : u.handle,
                          )
                        }
                        title={`${u.name} (@${u.handle})${u.active_file ? ` · ${u.active_file}${u.active_line ? `:L${u.active_line}` : ''}` : ''}`}
                        className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-white ring-2 transition hover:z-10 hover:scale-105 ${
                          isOpen ? 'z-10 ring-[#47A141]' : 'ring-[var(--po-bg-surface)]'
                        }`}
                        style={{ backgroundColor: u.color || '#3b82f6' }}
                      >
                        {(u.name || u.handle).slice(0, 1).toUpperCase()}
                      </button>

                      {isOpen && (
                        <div
                          role="dialog"
                          className="absolute top-full right-0 z-50 mt-2 w-64 rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] p-3 text-xs shadow-xl"
                        >
                          <div className="flex items-center gap-2.5">
                            <span
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                              style={{ backgroundColor: u.color || '#3b82f6' }}
                            >
                              {(u.name || u.handle).slice(0, 1).toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 font-semibold text-[var(--po-text-primary)]">
                                <span className="truncate">{u.name}</span>
                                {isSelf && (
                                  <span className="rounded bg-[var(--po-bg-canvas)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--po-text-muted)]">
                                    {lang === 'en' ? 'You' : '我'}
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[10px] text-[var(--po-text-muted)]">
                                @{u.handle}
                              </div>
                            </div>
                          </div>

                          <div className="mt-2.5 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-2.5 py-2 text-[11px] text-[var(--po-text-secondary)]">
                            {u.active_file ? (
                              <div className="truncate font-mono">
                                {u.active_file}
                                {u.active_line ? `:L${u.active_line}` : ''}
                              </div>
                            ) : (
                              <div>
                                {lang === 'en' ? `Viewing ${tabLabel}` : `正在查看${tabLabel}`}
                              </div>
                            )}
                          </div>

                          {u.active_file && (
                            <button
                              type="button"
                              data-silent-peek-btn={u.handle}
                              onClick={() => {
                                setSelectedOnlineUser(null)
                                onSilentPeekCollaborator(u.active_file!, u.active_line || 1)
                              }}
                              className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#47A141] px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-[#3d8d38]"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              {lang === 'en'
                                ? 'Peek quietly (keep my cursor)'
                                : '静默查看位置（不移动我的光标）'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            <button
              type="button"
              data-topbar-team-btn="true"
              onClick={onOpenTeamModal}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1.5 text-xs font-medium text-[#e6edf3] transition hover:border-emerald-500/50 hover:bg-[#2a313c]"
            >
              <Users className="h-3.5 w-3.5 text-[#47A141]" />
              {lang === 'en' ? 'Share' : '协作'}
            </button>
          </div>
        )}

        {/* Compile & PDF Status Group */}
        <div className="flex items-center overflow-hidden rounded-md border border-[#30363d] bg-[#21262d]">
          {canCompile && (
            <button
              type="button"
              disabled={!activeRepoId || compiling}
              onClick={onCompile}
              title={
                compile
                  ? lang === 'en'
                    ? `${compile.pages != null ? `${compile.pages} pages` : '? pages'} · ${compile.overfull_count} overfull${compile.ok ? '' : ' · Compile failed'}`
                    : `${compile.pages != null ? `${compile.pages} 页` : '? 页'} · ${compile.overfull_count} 处溢出${compile.ok ? '' : ' · 编译失败'}`
                  : undefined
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#e6edf3] hover:bg-[#2a313c] disabled:opacity-40"
            >
              {compiling ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-purple-400" />
              ) : (
                <Hammer className="h-3.5 w-3.5 text-purple-400" />
              )}
              {t('topbar.compile')}
              {compile && !compile.ok && (
                <span
                  aria-label="Compile failed"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-400"
                />
              )}
            </button>
          )}

          {!showRightPdfPane && compile?.pdf_path && (
            <button
              type="button"
              onClick={onOpenPdf}
              title={compile.pdf_path}
              className="inline-flex items-center gap-1 border-l border-[#30363d] bg-[#161b22] px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-[#2a313c]"
            >
              {t('topbar.openPdf')}
              <ExternalLink className="h-3 w-3" />
            </button>
          )}

          {texStatus && !texStatus.available && (
            <button
              type="button"
              onClick={onOpenTexSetup}
              title={t('tex.setupTooltip')}
              className="inline-flex items-center gap-1 border-l border-[#30363d] bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              {t('tex.setupBtn')}
            </button>
          )}
        </div>

        {/* Split-Pane Inline PDF Toggle */}
        <button
          type="button"
          disabled={!activeRepoId}
          onClick={onTogglePdfPane}
          className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
            showRightPdfPane
              ? 'border-purple-500/60 bg-purple-500/20 text-purple-200'
              : 'border-[#30363d] bg-[#21262d] text-[#c9d1d9] hover:border-purple-500/40 hover:text-purple-200'
          }`}
        >
          <PanelRight className="h-3.5 w-3.5 text-purple-300" />
          {t('topbar.splitPdf')}
        </button>

        {/* Secondary Tools Dropdown (Audit / Version History / Export Zip) */}
        <div ref={moreMenuRef} className="relative">
          <button
            type="button"
            data-topbar-more-btn="true"
            disabled={!activeRepoId}
            onClick={() => setMoreMenuOpen((v) => !v)}
            title={lang === 'en' ? 'More tools' : '更多工具'}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1.5 text-xs font-medium text-[#c9d1d9] transition hover:border-sky-500/45 hover:bg-[#2a313c] hover:text-[#e6edf3] disabled:opacity-40"
          >
            {runningAudit ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
            ) : (
              <MoreHorizontal className="h-3.5 w-3.5" />
            )}
            <span>{lang === 'en' ? 'More' : '更多'}</span>
          </button>

          {moreMenuOpen && (
            <div
              role="menu"
              className="absolute top-full right-0 z-50 mt-1.5 w-52 overflow-hidden rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] p-1 shadow-xl"
            >
              <button
                type="button"
                data-topbar-gitsync-btn="true"
                onClick={() => {
                  setMoreMenuOpen(false)
                  onOpenGitSync()
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
              >
                <GitBranch className="h-3.5 w-3.5 text-[#47A141]" />
                <span>{lang === 'en' ? 'Overleaf / Git Sync' : 'Overleaf / Git 同步'}</span>
              </button>
              <button
                type="button"
                data-topbar-project-settings-btn="true"
                onClick={() => {
                  setMoreMenuOpen(false)
                  onOpenProjectSettings()
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
              >
                <Settings2 className="h-3.5 w-3.5 text-amber-500" />
                <span>{lang === 'en' ? 'Project & Compiler Settings' : '项目编译设置'}</span>
              </button>
              {canCompile && (
                <button
                  type="button"
                  data-topbar-clean-recompile-btn="true"
                  disabled={compiling}
                  onClick={() => {
                    setMoreMenuOpen(false)
                    onCleanRecompile()
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)] disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-purple-500" />
                  <span>{lang === 'en' ? 'Recompile from Scratch' : '清缓存从头重编'}</span>
                </button>
              )}
              <button
                type="button"
                disabled={runningAudit}
                onClick={() => {
                  setMoreMenuOpen(false)
                  onRunAudit()
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)] disabled:opacity-50"
              >
                <ScanSearch className="h-3.5 w-3.5 text-sky-500" />
                <span>{lang === 'en' ? 'Run Submission Audit' : '运行投稿检查'}</span>
              </button>
              <button
                type="button"
                data-topbar-history-btn="true"
                onClick={() => {
                  setMoreMenuOpen(false)
                  onOpenHistory()
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
              >
                <History className="h-3.5 w-3.5 text-indigo-500" />
                <span>{t('topbar.history')}</span>
              </button>
              <button
                type="button"
                data-topbar-export-btn="true"
                onClick={() => {
                  setMoreMenuOpen(false)
                  onOpenExport()
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[var(--po-text-primary)] transition hover:bg-[var(--po-bg-hover)]"
              >
                <FileArchive className="h-3.5 w-3.5 text-emerald-500" />
                <span>{t('topbar.exportZip')}</span>
              </button>
            </div>
          )}
        </div>

        {/* Summon AI Deep Review CTA */}
        <button
          type="button"
          data-summon-review-btn="true"
          disabled={!activeRepoId}
          onClick={onOpenSummonReview}
          className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-40"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {t('topbar.summonReview')}
        </button>
      </div>
    </header>
  )
}
