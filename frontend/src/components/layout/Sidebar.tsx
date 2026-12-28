import {
  FolderGit2,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Plus,
  Shield,
  ShieldCheck,
  Sliders,
  Trash2,
} from 'lucide-react'
import { CustomSelect } from '../CustomSelect'
import { PaperOpsLogo } from '../PaperOpsLogo'
import { useI18n } from '../../i18n'
import type { AuthStatusResponse, NavTab, PaperRepo } from '../../types'

const NAV_ITEMS: Array<{
  id: NavTab
  labelKey: string
  icon: typeof LayoutDashboard
}> = [
  { id: 'overview', labelKey: 'nav.overview', icon: LayoutDashboard },
  { id: 'write', labelKey: 'nav.write', icon: PenLine },
  { id: 'issues', labelKey: 'nav.issues', icon: MessageSquare },
  { id: 'bib-anon', labelKey: 'nav.bibAnon', icon: ShieldCheck },
  { id: 'rules', labelKey: 'nav.rules', icon: Sliders },
]

interface SidebarProps {
  repos: PaperRepo[]
  activeRepo: PaperRepo | null
  activeRepoId: string | null
  activeTab: NavTab
  sidebarWidth: number
  sidebarCollapsed: boolean
  isDraggingSidebar: boolean
  activeDiscussionCount: number
  openCheckCount: number
  rulesCount: number
  isServerMode: boolean
  authStatus: AuthStatusResponse | null
  canDeleteActiveRepo: boolean
  onSelectRepo: (repoId: string | null) => void
  onSelectTab: (tab: NavTab) => void
  onToggleCollapse: (collapsed: boolean) => void
  onStartDragResize: () => void
  onResetWidth: () => void
  onOpenAddRepo: () => void
  onDeleteRepo: () => void
  onOpenTeamModal: () => void
  onOpenAdminPanel?: () => void
  onSignOut: () => void
}

export function Sidebar({
  repos,
  activeRepo,
  activeRepoId,
  activeTab,
  sidebarWidth,
  sidebarCollapsed,
  isDraggingSidebar,
  activeDiscussionCount,
  openCheckCount,
  rulesCount,
  isServerMode,
  authStatus,
  canDeleteActiveRepo,
  onSelectRepo,
  onSelectTab,
  onToggleCollapse,
  onStartDragResize,
  onResetWidth,
  onOpenAddRepo,
  onDeleteRepo,
  onOpenTeamModal,
  onOpenAdminPanel,
  onSignOut,
}: SidebarProps) {
  const { lang, t } = useI18n()

  return (
    <>
      <aside
        data-sidebar="true"
        data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
        style={{ width: sidebarCollapsed ? '52px' : `${sidebarWidth}px` }}
        className="flex shrink-0 flex-col border-r border-[#262c36] bg-[#0b0f15]"
      >
        {sidebarCollapsed ? (
          /* Sleek 52px Collapsed Icon-Only Rail */
          <>
            <div className="flex flex-col items-center gap-2 border-b border-[#262c36] py-3">
              <div title="PaperOps" className="flex h-8 w-8 items-center justify-center">
                <PaperOpsLogo className="h-8 w-8 drop-shadow-sm" />
              </div>
              <button
                type="button"
                data-sidebar-toggle="true"
                onClick={() => onToggleCollapse(false)}
                title={lang === 'en' ? 'Expand Sidebar' : '展开侧边栏'}
                className="rounded-md p-1.5 text-[#8b949e] transition hover:bg-[#161b22] hover:text-[#e6edf3]"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            </div>

            <nav className="flex flex-1 flex-col items-center gap-1.5 overflow-y-auto py-3">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon
                const active = activeTab === item.id
                let badge: number | null = null
                let dotCls = 'bg-zinc-500'

                if (item.id === 'issues' && activeDiscussionCount > 0) {
                  badge = activeDiscussionCount
                  dotCls = 'bg-amber-400'
                } else if (item.id === 'bib-anon' && openCheckCount > 0) {
                  badge = openCheckCount
                  dotCls = 'bg-rose-400'
                }

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectTab(item.id)}
                    title={badge != null ? `${t(item.labelKey)} (${badge})` : t(item.labelKey)}
                    className={`relative flex h-9 w-9 items-center justify-center rounded-lg transition ${
                      active
                        ? 'bg-[#1c2330] text-sky-400 ring-1 ring-[#30363d]'
                        : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {badge !== null && (
                      <span
                        className={`absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full ${dotCls}`}
                      />
                    )}
                  </button>
                )
              })}
            </nav>

            <div className="flex flex-col items-center gap-1 border-t border-[#262c36] py-2.5">
              {isServerMode && authStatus?.user?.role === 'admin' && onOpenAdminPanel && (
                <button
                  type="button"
                  data-sidebar-admin-btn="true"
                  onClick={onOpenAdminPanel}
                  title={lang === 'en' ? 'Server Admin Panel' : '服务端运维面板'}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-[#8b949e] transition hover:bg-[#161b22] hover:text-[#47A141]"
                >
                  <Shield className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onOpenAddRepo}
                title={t('sidebar.addRepo')}
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#8b949e] transition hover:bg-[#161b22] hover:text-sky-300"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </>
        ) : (
          /* Full Resizable Sidebar */
          <>
            {/* Brand Header */}
            <div className="flex items-center justify-between gap-2 border-b border-[#262c36] px-3.5 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <PaperOpsLogo className="h-7 w-7 shrink-0 drop-shadow-sm" />
                <span className="truncate text-[15px] font-bold tracking-tight whitespace-nowrap text-[#e6edf3]">
                  Paper<span className="font-semibold text-[#47A141]">Ops</span>
                </span>
              </div>

              <button
                type="button"
                data-sidebar-toggle="true"
                onClick={() => onToggleCollapse(true)}
                title={lang === 'en' ? 'Collapse to Icon Rail' : '收起为图标栏'}
                className="shrink-0 rounded-md p-1 text-[#8b949e] transition hover:bg-[#161b22] hover:text-[#e6edf3]"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            </div>

            {/* Repo Switcher */}
            <div className="space-y-2 border-b border-[#262c36] p-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-[#8b949e]">
                <span className="flex items-center gap-1.5">
                  <FolderGit2 className="h-3.5 w-3.5" />
                  {t('sidebar.repos')}
                </span>
                {activeRepo && canDeleteActiveRepo && (
                  <button
                    type="button"
                    onClick={onDeleteRepo}
                    title={t('sidebar.deleteRepoTitle')}
                    className="rounded p-0.5 text-[#6e7681] hover:bg-red-500/15 hover:text-red-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>

              <CustomSelect
                value={activeRepoId ?? ''}
                onChange={(val) => onSelectRepo(val || null)}
                options={repos.map((r) => ({
                  value: r.id,
                  label: r.name,
                  sublabel: r.venue || undefined,
                  icon: <FolderGit2 className="h-3.5 w-3.5 shrink-0 opacity-75" />,
                }))}
                placeholder={t('sidebar.noRepos')}
                disabled={repos.length === 0}
                size="sm"
                className="w-full"
                menuMinWidth={210}
                dataTestId="repo-switcher"
                ariaLabel={t('sidebar.repos')}
              />

              <button
                type="button"
                onClick={onOpenAddRepo}
                className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-[#30363d] bg-[#161b22]/50 py-1.5 text-xs font-medium text-[#8b949e] transition hover:border-sky-500/50 hover:bg-[#161b22] hover:text-sky-300"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('sidebar.addRepo')}
              </button>
            </div>

            {/* Navigation Tabs */}
            <nav className="flex-1 space-y-1 overflow-y-auto p-2.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon
                const active = activeTab === item.id
                let badge: number | null = null
                let badgeCls = 'bg-[#21262d] text-[#8b949e]'

                if (item.id === 'issues' && activeDiscussionCount > 0) {
                  badge = activeDiscussionCount
                  badgeCls = 'bg-sky-500/20 text-sky-300'
                } else if (item.id === 'bib-anon' && openCheckCount > 0) {
                  badge = openCheckCount
                  badgeCls = 'bg-amber-500/20 text-amber-300'
                } else if (item.id === 'rules') {
                  badge = rulesCount
                }

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectTab(item.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                      active
                        ? 'bg-[#1c2330] text-[#e6edf3] ring-1 ring-[#30363d]'
                        : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${active ? 'text-sky-400' : 'text-[#6e7681]'}`}
                      />
                      <span className="truncate">{t(item.labelKey)}</span>
                    </span>
                    {badge !== null && (
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badgeCls}`}
                      >
                        {badge}
                      </span>
                    )}
                  </button>
                )
              })}
            </nav>

            {isServerMode && authStatus?.user && (
              <div className="flex items-center justify-between gap-2 border-t border-[#262c36] px-3 py-2.5">
                <button
                  type="button"
                  onClick={onOpenTeamModal}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left hover:bg-[#161b22]"
                >
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                    style={{ backgroundColor: authStatus.user.color || '#3b82f6' }}
                  >
                    {(authStatus.user.display_name || authStatus.user.handle)
                      .slice(0, 1)
                      .toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-[#e6edf3]">
                      {authStatus.user.display_name}
                    </div>
                    <div className="truncate font-mono text-[10px] text-[#8b949e]">
                      @{authStatus.user.handle}
                    </div>
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-0.5">
                  {authStatus.user.role === 'admin' && onOpenAdminPanel && (
                    <button
                      type="button"
                      data-sidebar-admin-btn="true"
                      title={lang === 'en' ? 'Server Admin Panel' : '服务端运维面板'}
                      onClick={onOpenAdminPanel}
                      className="rounded-md p-1.5 text-[#8b949e] hover:bg-[#161b22] hover:text-[#47A141]"
                    >
                      <Shield className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    title={lang === 'en' ? 'Sign out' : '退出登录'}
                    onClick={onSignOut}
                    className="rounded-md p-1.5 text-[#8b949e] hover:bg-[#161b22] hover:text-red-300"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </aside>

      {/* Left Sidebar Right-Edge Drag Handle */}
      {!sidebarCollapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          data-resize-handle="sidebar"
          title={lang === 'en' ? 'Drag to resize (double-click to reset)' : '拖动调整宽度（双击重置）'}
          onMouseDown={(e) => {
            e.preventDefault()
            onStartDragResize()
          }}
          onDoubleClick={onResetWidth}
          className={`group relative w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-sky-500/50 ${
            isDraggingSidebar ? 'bg-sky-500' : ''
          }`}
        >
          <div className="pointer-events-none absolute top-1/2 left-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent transition-colors group-hover:bg-sky-300/80" />
        </div>
      )}
    </>
  )
}
