import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Clock,
  Copy,
  Eye,
  ExternalLink,
  FileArchive,
  FolderGit2,
  Hammer,
  History,
  LayoutDashboard,
  Loader2,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PenLine,
  Plus,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react'
import { api, setUnauthorizedHandler } from './api/client'
import { copyToClipboard, WATCH_TRIGGER_CMD } from './utils/clipboard'
import { getIssueKind } from './utils/issueKind'
import { AddRepoModal } from './components/AddRepoModal'
import { AgentPromptModal } from './components/AgentPromptModal'
import { AppearancePopover } from './components/AppearancePopover'
import { AuthGate } from './components/AuthGate'
import { CustomSelect } from './components/CustomSelect'
import { ExportModal } from './components/ExportModal'
import { HistoryModal } from './components/HistoryModal'
import { PaperOpsLogo } from './components/PaperOpsLogo'
import { PdfSplitPane } from './components/PdfSplitPane'
import { SummonReviewModal } from './components/SummonReviewModal'
import { TeamShareModal } from './components/TeamShareModal'
import { TexSetupModal } from './components/TexSetupModal'
import { ToastContainer, type ToastAction, type ToastItem } from './components/Toast'
import { useI18n } from './i18n'
import { useAppearance } from './utils/themeManager'
import type {
  AgentEditPolicy,
  AgentStatus,
  AuthStatusResponse,
  ChangeReceipt,
  CommentCountSummary,
  CompileReport,
  CreateFromTemplatePayload,
  CreateIssuePayload,
  CreatePersonaPayload,
  CreateRepoPayload,
  CreateReviewRequestResponse,
  CreateRulePayload,
  HighlightBox,
  ImportPersonaPayload,
  Issue,
  IssueStatus,
  NavTab,
  OnlineUser,
  PaperRepo,
  PRProposal,
  RepoOverview,
  ReviewComment,
  ReviewerPersona,
  ReviewRequest,
  SectionStatus,
  StyleRule,
  TexStatus,
  UpdatePersonaPayload,
  WriteJumpTarget,
} from './types'
import { BibAnonView } from './views/BibAnonView'
import { IssuesView, type DiscussionStatusFilter } from './views/IssuesView'
import { OverviewView } from './views/OverviewView'
import { RulesStudioView } from './views/RulesStudioView'
import { WriteView } from './views/WriteView'

const STORAGE_REPO_KEY = 'paperops.activeRepoId'
const STORAGE_SIDEBAR_W_KEY = 'paperops_sidebar_w'
const STORAGE_SIDEBAR_COLLAPSED_KEY = 'paperops_sidebar_collapsed'
const STORAGE_PDF_W_PCT_KEY = 'paperops_pdf_w_pct'
const DEFAULT_SIDEBAR_W = 224
const DEFAULT_PDF_W_PCT = 48

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const val = parseFloat(raw)
    if (Number.isFinite(val)) return Math.min(max, Math.max(min, val))
  } catch {
    // ignore
  }
  return fallback
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  } catch {
    // ignore
  }
  return fallback
}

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

export default function App() {
  const { lang, setLang, t } = useI18n()
  const { settings: appearance } = useAppearance()
  const autoCompileRef = useRef(appearance.autoCompileOnApply)
  autoCompileRef.current = appearance.autoCompileOnApply
  const [agentEditPolicy, setAgentEditPolicy] = useState<AgentEditPolicy>('review_first')

  const [repos, setRepos] = useState<PaperRepo[]>([])
  const [activeRepoId, setActiveRepoId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_REPO_KEY)
    } catch {
      return null
    }
  })
  const [activeTab, setActiveTab] = useState<NavTab>('overview')

  const [overview, setOverview] = useState<RepoOverview | null>(null)
  const [issues, setIssues] = useState<Issue[]>([])
  const [prs, setPrs] = useState<PRProposal[]>([])
  const prsRef = useRef<PRProposal[]>(prs)
  prsRef.current = prs
  const lastFingerprintRef = useRef<{ repoId: string | null; fp: string }>({
    repoId: null,
    fp: '',
  })
  const [changes, setChanges] = useState<ChangeReceipt[]>([])
  const [reviewRequests, setReviewRequests] = useState<ReviewRequest[]>([])
  const [rules, setRules] = useState<StyleRule[]>([])
  const [personas, setPersonas] = useState<ReviewerPersona[]>([])
  const [loadingPersonas, setLoadingPersonas] = useState(false)
  const [rulesSubTab, setRulesSubTab] = useState<'personas' | 'rules'>('personas')
  const [repoComments, setRepoComments] = useState<ReviewComment[]>([])
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null)
  const [dispatchingPending, setDispatchingPending] = useState(false)
  const [pendingMenuOpen, setPendingMenuOpen] = useState(false)
  const [focusPrId, setFocusPrId] = useState<string | null>(null)
  const [focusIssueId, setFocusIssueId] = useState<string | null>(null)
  const [requestedDiscussionFilter, setRequestedDiscussionFilter] = useState<{
    filter: DiscussionStatusFilter
    nonce: number
  } | null>(null)
  const [writeJumpTarget, setWriteJumpTarget] = useState<WriteJumpTarget | null>(null)
  const pendingMenuRef = useRef<HTMLDivElement | null>(null)

  const [loadingRepoData, setLoadingRepoData] = useState(false)
  const [loadingRules, setLoadingRules] = useState(false)
  const [runningAudit, setRunningAudit] = useState(false)
  const [runningDblp, setRunningDblp] = useState(false)
  const [compiling, setCompiling] = useState(false)

  // Resizable & collapsible Left Sidebar state
  const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
    readStoredNumber(STORAGE_SIDEBAR_W_KEY, DEFAULT_SIDEBAR_W, 180, 320),
  )
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readStoredBool(STORAGE_SIDEBAR_COLLAPSED_KEY, false),
  )
  const [isDraggingSidebar, setIsDraggingSidebar] = useState(false)

  // Split-Pane PDF Viewer state
  const [pdfPaneOpen, setPdfPaneOpen] = useState(false)
  const [pdfUserToggled, setPdfUserToggled] = useState(false)
  const [pdfPage, setPdfPage] = useState(1)
  const [pdfDetectedTotalPages, setPdfDetectedTotalPages] = useState<number | null>(null)
  const [pdfNonce, setPdfNonce] = useState(1)
  const [boxAnnotateSignal, setBoxAnnotateSignal] = useState(0)
  const [locatePdfSignal, setLocatePdfSignal] = useState(0)
  const [locatingPdf, setLocatingPdf] = useState(false)
  const [pdfFocusLabel, setPdfFocusLabel] = useState<string | null>(null)
  const [highlightBoxes, setHighlightBoxes] = useState<HighlightBox[]>([])
  const [pdfWidthPct, setPdfWidthPct] = useState<number>(() =>
    readStoredNumber(STORAGE_PDF_W_PCT_KEY, DEFAULT_PDF_W_PCT, 25, 72),
  )
  const [isDraggingSplit, setIsDraggingSplit] = useState(false)
  const workspaceSplitRef = useRef<HTMLDivElement | null>(null)

  // Modals & Multiplayer Auth/Presence State
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [onlineUsers, setOnlineUsers] = useState<OnlineUser[]>([])
  const [selectedOnlineUser, setSelectedOnlineUser] = useState<string | null>(null)
  const onlineUsersMenuRef = useRef<HTMLDivElement | null>(null)
  const [teamModalOpen, setTeamModalOpen] = useState(false)
  const [teamModalTab, setTeamModalTab] = useState<'members' | 'tokens'>('members')
  const workspaceWsRef = useRef<WebSocket | null>(null)
  const activeWriteFileRef = useRef<string | null>(null)
  const activeWriteLineRef = useRef<number | null>(null)
  const activeTabRef = useRef<NavTab>(activeTab)
  activeTabRef.current = activeTab
  const activeRepoIdRef = useRef<string | null>(activeRepoId)
  activeRepoIdRef.current = activeRepoId
  const [workspaceMutatedNonce, setWorkspaceMutatedNonce] = useState(0)
  const initialInviteCode = useMemo(() => {
    const m = window.location.pathname.match(/^\/invite\/([A-Za-z0-9_-]+)/)
    return m ? m[1] : null
  }, [])
  const [addRepoOpen, setAddRepoOpen] = useState(false)
  const [texStatus, setTexStatus] = useState<TexStatus | null>(null)
  const [texSetupOpen, setTexSetupOpen] = useState(false)
  const [historyModalOpen, setHistoryModalOpen] = useState(false)
  const [exportModalOpen, setExportModalOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuRef = useRef<HTMLDivElement | null>(null)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const themeBtnRef = useRef<HTMLButtonElement | null>(null)
  const [writeReloadSignal, setWriteReloadSignal] = useState<{
    file: string
    nonce: number
  } | null>(null)
  const [summonModalState, setSummonModalState] = useState<{
    open: boolean
    initialScope?: string
  }>({ open: false })
  const [promptModalState, setPromptModalState] = useState<{
    open: boolean
    mode: 'review' | 'pr'
    sectionFile?: string
    issueIds?: string[]
  }>({ open: false, mode: 'review' })

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const pushToast = useCallback(
    (type: ToastItem['type'], title: string, detail?: string, action?: ToastAction) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setToasts((prev) => [...prev.slice(-3), { id, type, title, detail, action }])
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id))
      }, action ? 8000 : 4500)
    },
    [],
  )

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const loadRules = useCallback(async () => {
    setLoadingRules(true)
    try {
      const list = await api.listRules()
      setRules(list)
    } catch (err) {
      pushToast('error', '加载规则库失败', err instanceof Error ? err.message : undefined)
    } finally {
      setLoadingRules(false)
    }
  }, [pushToast])

  const loadPersonas = useCallback(async (repoId?: string | null) => {
    setLoadingPersonas(true)
    try {
      const list = await api.listPersonas(repoId)
      setPersonas(list)
    } catch {
      // Keep existing list on transient error
    } finally {
      setLoadingPersonas(false)
    }
  }, [])

  const loadRepos = useCallback(async () => {
    try {
      const list = await api.listRepos()
      setRepos(list)
      setActiveRepoId((prev) => {
        if (prev && list.some((r) => r.id === prev)) return prev
        return list[0]?.id ?? null
      })
    } catch (err) {
      pushToast('error', '无法连接 PaperOps 后端', err instanceof Error ? err.message : undefined)
    }
  }, [pushToast])

  const clearSessionWorkspaceState = useCallback(() => {
    setRepos([])
    setActiveRepoId(null)
    setOverview(null)
    setIssues([])
    setPrs([])
    setRepoComments([])
    setChanges([])
    setReviewRequests([])
    setOnlineUsers([])
    try {
      localStorage.removeItem(STORAGE_REPO_KEY)
    } catch {
      // ignore
    }
  }, [])

  const handleUnauthorized = useCallback(() => {
    setAuthStatus((prev) =>
      prev && prev.server_mode ? { ...prev, authenticated: false, user: null } : prev,
    )
    clearSessionWorkspaceState()
  }, [clearSessionWorkspaceState])

  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized)
    return () => setUnauthorizedHandler(null)
  }, [handleUnauthorized])

  const loadRepoComments = useCallback(async (repoId: string) => {
    try {
      const list = await api.listComments(repoId)
      if (activeRepoIdRef.current !== repoId) return
      setRepoComments(list)
    } catch {
      // Keep UI resilient if comments endpoint is not yet ready
    }
  }, [])

  const loadRepoWorkspace = useCallback(
    async (repoId: string, opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent)
      if (!silent) setLoadingRepoData(true)
      try {
        const [ov, iss, prList, cmts, chgList, revReqs] = await Promise.all([
          api.getOverview(repoId),
          api.listIssues(repoId),
          api.listPRs(repoId),
          api.listComments(repoId).catch(() => [] as ReviewComment[]),
          api.listChanges(repoId).catch(() => [] as ChangeReceipt[]),
          api.listReviewRequests(repoId).catch(() => [] as ReviewRequest[]),
        ])
        if (activeRepoIdRef.current !== repoId) return
        setOverview(ov)
        setIssues(iss)
        setPrs(prList)
        setRepoComments(cmts)
        setChanges(chgList)
        setReviewRequests(revReqs)
      } catch (err) {
        if (activeRepoIdRef.current !== repoId) return
        if (!silent) {
          pushToast('error', '加载仓库数据失败', err instanceof Error ? err.message : undefined)
        }
      } finally {
        if (!silent && activeRepoIdRef.current === repoId) setLoadingRepoData(false)
      }
    },
    [pushToast],
  )

  const loadAgentStatus = useCallback(
    async (repoId?: string | null) => {
      try {
        const status = await api.getAgentStatus(repoId)
        setAgentStatus((prev) => {
          if (
            prev &&
            prev.watcher_connected === status.watcher_connected &&
            prev.watcher_state === status.watcher_state &&
            prev.mode === status.mode &&
            prev.antigravity_connected === status.antigravity_connected &&
            prev.llm_configured === status.llm_configured &&
            prev.review_language === status.review_language &&
            prev.agent_edit_policy === status.agent_edit_policy &&
            prev.workspace_fingerprint === status.workspace_fingerprint
          ) {
            return prev
          }
          return status
        })

        if (
          status.agent_edit_policy === 'review_first' ||
          status.agent_edit_policy === 'assisted_auto'
        ) {
          setAgentEditPolicy(status.agent_edit_policy)
        }

        const fp = status.workspace_fingerprint ?? ''
        if (repoId && fp) {
          const prevFp = lastFingerprintRef.current
          if (prevFp.repoId === repoId && prevFp.fp && prevFp.fp !== fp) {
            lastFingerprintRef.current = { repoId, fp }
            void loadRepoWorkspace(repoId, { silent: true })
          } else {
            lastFingerprintRef.current = { repoId, fp }
          }
        } else if (lastFingerprintRef.current.repoId !== (repoId ?? null)) {
          lastFingerprintRef.current = { repoId: repoId ?? null, fp: '' }
        }
      } catch {
        setAgentStatus((prev) => (prev === null ? prev : null))
      }
    },
    [loadRepoWorkspace],
  )

  const loadTexStatus = useCallback(async () => {
    try {
      const status = await api.getTexStatus()
      setTexStatus(status)
      return status
    } catch {
      return null
    }
  }, [])

  const isServerMode = Boolean(authStatus?.server_mode)
  const isAuthenticated = !isServerMode || Boolean(authStatus?.authenticated)

  // Check server-mode auth status on boot
  useEffect(() => {
    let cancelled = false
    api
      .getAuthStatus()
      .then(async (st) => {
        if (cancelled) return
        setAuthStatus(st)
        if (st.server_mode && st.authenticated && initialInviteCode) {
          try {
            const acc = await api.acceptInvite(initialInviteCode)
            window.history.replaceState({}, '', '/')
            if (acc.repo_id) setActiveRepoId(acc.repo_id)
          } catch {
            window.history.replaceState({}, '', '/')
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAuthStatus({
            server_mode: false,
            needs_setup: false,
            authenticated: true,
            user: null,
            workspace_root_locked: false,
          })
        }
      })
      .finally(() => {
        if (!cancelled) setAuthChecked(true)
      })
    return () => {
      cancelled = true
    }
  }, [initialInviteCode])

  // Initial load (runs once authenticated or in single-player local mode)
  useEffect(() => {
    if (!authChecked || !isAuthenticated) return
    void loadRepos()
    void loadRules()
    void loadPersonas(activeRepoId)
    void loadTexStatus()
    void api
      .getSettings()
      .then((s) => {
        if (
          s.agent_edit_policy === 'review_first' ||
          s.agent_edit_policy === 'assisted_auto'
        ) {
          setAgentEditPolicy(s.agent_edit_policy)
        }
      })
      .catch(() => {
        // ignore
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authChecked, isAuthenticated, loadRepos, loadRules, loadPersonas, loadTexStatus])

  // Real-time workspace WebSocket (live presence + instant comment/PR/compile sync in server mode)
  useEffect(() => {
    if (!isServerMode || !isAuthenticated || !activeRepoId) {
      setOnlineUsers([])
      return
    }
    let closed = false
    let reconnectTimer: number | null = null
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${proto}//${window.location.host}/ws/workspace/${encodeURIComponent(activeRepoId)}`

    const connect = () => {
      if (closed) return
      const ws = new WebSocket(wsUrl)
      workspaceWsRef.current = ws
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'presence_update',
            active_tab: activeTabRef.current,
            active_file: activeWriteFileRef.current,
            active_line: activeWriteLineRef.current,
          }),
        )
      }
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data))
          if (msg.type === 'presence' && Array.isArray(msg.users)) {
            setOnlineUsers(msg.users)
          } else if (msg.type === 'workspace_mutated') {
            setWorkspaceMutatedNonce((n) => n + 1)
            void loadRepoWorkspace(activeRepoId, { silent: true })
          } else if (msg.type === 'compile_finished') {
            void loadRepoWorkspace(activeRepoId, { silent: true })
            if (msg.ok !== false) {
              setPdfNonce((n) => n + 1)
            }
          }
        } catch {
          // ignore
        }
      }
      ws.onclose = (ev) => {
        if (closed) return
        if (ev.code === 4401) {
          handleUnauthorized()
          return
        }
        if (ev.code === 4403 || ev.code === 4404) {
          void loadRepos()
          return
        }
        reconnectTimer = window.setTimeout(connect, 2500)
      }
    }
    connect()

    return () => {
      closed = true
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
      if (workspaceWsRef.current) {
        try {
          workspaceWsRef.current.close()
        } catch {
          // ignore
        }
        workspaceWsRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isServerMode, isAuthenticated, activeRepoId, loadRepoWorkspace])

  // Poll live watcher / agent status lightly every 5s (plus on mount & repo switch)
  useEffect(() => {
    if (!authChecked || !isAuthenticated) return
    void loadAgentStatus(activeRepoId)
    const timer = window.setInterval(() => {
      void loadAgentStatus(activeRepoId)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [authChecked, isAuthenticated, activeRepoId, loadAgentStatus])

  // Broadcast active tab changes over workspace presence WebSocket
  useEffect(() => {
    const ws = workspaceWsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(
      JSON.stringify({
        type: 'presence_update',
        active_tab: activeTab,
        active_file: activeTab === 'write' ? activeWriteFileRef.current : null,
        active_line: activeTab === 'write' ? activeWriteLineRef.current : null,
      }),
    )
  }, [activeTab])

  // Close pending / topbar more / online-user menus on outside click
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

  // Persist active repo & reset per-repo PDF viewport state when switching repos
  useEffect(() => {
    try {
      if (activeRepoId) localStorage.setItem(STORAGE_REPO_KEY, activeRepoId)
      else localStorage.removeItem(STORAGE_REPO_KEY)
    } catch {
      // ignore
    }
    setPdfPage(1)
    setPdfDetectedTotalPages(null)
    setPdfFocusLabel(null)
    setHighlightBoxes([])
    setPdfNonce((n) => n + 1)
  }, [activeRepoId])

  // Load workspace data whenever auth finishes or activeRepoId changes
  useEffect(() => {
    if (!authChecked || !isAuthenticated) return
    if (activeRepoId) {
      void loadRepoWorkspace(activeRepoId)
      void loadPersonas(activeRepoId)
    } else {
      setOverview(null)
      setIssues([])
      setPrs([])
      setChanges([])
      setReviewRequests([])
      setRepoComments([])
      void loadPersonas(null)
    }
  }, [authChecked, isAuthenticated, activeRepoId, loadRepoWorkspace, loadPersonas])

  // Poll pending AI review requests every 3s and refresh Issues the instant one completes
  const pendingReviewIdsKey = useMemo(
    () =>
      reviewRequests
        .filter((r) => r.status === 'pending')
        .map((r) => r.id)
        .sort()
        .join(','),
    [reviewRequests],
  )

  useEffect(() => {
    if (!activeRepoId || !pendingReviewIdsKey) return
    const watchedPending = new Set(pendingReviewIdsKey.split(',').filter(Boolean))
    const timer = window.setInterval(() => {
      void api
        .listReviewRequests(activeRepoId)
        .then((latest) => {
          setReviewRequests(latest)
          const newlyCompleted = latest.find(
            (r) => watchedPending.has(r.id) && r.status === 'completed',
          )
          if (newlyCompleted) {
            void loadRepoWorkspace(activeRepoId)
            pushToast(
              'success',
              lang === 'en' ? 'AI deep review completed' : 'AI 深度审稿已完成',
              lang === 'en'
                ? `Filed ${newlyCompleted.issues_created} review thread(s).`
                : `已新增 ${newlyCompleted.issues_created} 条审阅线索。`,
            )
          }
        })
        .catch(() => {
          // ignore transient poll errors
        })
    }, 3000)
    return () => window.clearInterval(timer)
  }, [activeRepoId, pendingReviewIdsKey, loadRepoWorkspace, pushToast, lang])

  const compile = overview?.last_compile ?? null
  const pdfAvailable = Boolean(compile?.pdf_path)

  // Default split-pane PDF ON on wide screens (>=1280px) when PDF is available
  useEffect(() => {
    if (pdfUserToggled) return
    if (pdfAvailable && typeof window !== 'undefined' && window.innerWidth >= 1280) {
      setPdfPaneOpen(true)
    }
  }, [pdfAvailable, pdfUserToggled])

  // Persist sidebar & PDF widths
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SIDEBAR_W_KEY, String(Math.round(sidebarWidth)))
    } catch {
      // ignore
    }
  }, [sidebarWidth])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? '1' : '0')
    } catch {
      // ignore
    }
  }, [sidebarCollapsed])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PDF_W_PCT_KEY, pdfWidthPct.toFixed(1))
    } catch {
      // ignore
    }
  }, [pdfWidthPct])

  // Global Cmd+B / Ctrl+B shortcut to toggle sidebar collapse (when not editing text)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      if (e.key.toLowerCase() !== 'b') return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('.cm-editor')))
      ) {
        return
      }
      e.preventDefault()
      setSidebarCollapsed((prev) => !prev)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // Draggable left sidebar resize handler (180px - 320px)
  useEffect(() => {
    if (!isDraggingSidebar) return
    const handleMouseMove = (e: MouseEvent) => {
      const next = Math.min(320, Math.max(180, e.clientX))
      setSidebarWidth(next)
    }
    const handleMouseUp = () => {
      setIsDraggingSidebar(false)
    }
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [isDraggingSidebar])

  // Draggable split PDF divider handler (25% - 72%)
  useEffect(() => {
    if (!isDraggingSplit) return
    const handleMouseMove = (e: MouseEvent) => {
      const container = workspaceSplitRef.current
      if (!container) return
      const rect = container.getBoundingClientRect()
      if (rect.width <= 0) return
      const rightPx = rect.right - e.clientX
      const pct = Math.min(72, Math.max(25, (rightPx / rect.width) * 100))
      setPdfWidthPct(pct)
    }
    const handleMouseUp = () => {
      setIsDraggingSplit(false)
    }
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [isDraggingSplit])

  const handleTogglePdfPane = () => {
    setPdfUserToggled(true)
    setPdfPaneOpen((v) => !v)
  }

  const handleJumpToPdf = useCallback(
    (
      page: number | null | undefined,
      opts?: { openPane?: boolean; label?: string; highlightBoxes?: HighlightBox[] },
    ) => {
      if (page != null && page >= 1) {
        const total = compile?.pages ?? pdfDetectedTotalPages
        const clamped = total && total > 0 ? Math.min(total, Math.floor(page)) : Math.floor(page)
        setPdfPage(clamped)
      }
      if (opts?.label !== undefined) {
        setPdfFocusLabel(opts.label)
      }
      if (opts?.highlightBoxes !== undefined) {
        setHighlightBoxes([...opts.highlightBoxes])
      }
      if (opts?.openPane) {
        setPdfUserToggled(true)
        setPdfPaneOpen(true)
      }
    },
    [compile?.pages, pdfDetectedTotalPages],
  )

  const activeRepo = repos.find((r) => r.id === activeRepoId) ?? null

  // Actions
  const handleAddRepo = async (payload: CreateRepoPayload) => {
    const created = await api.createRepo(payload)
    setRepos((prev) => [...prev, created])
    setActiveRepoId(created.id)
    pushToast('success', `已添加论文仓库: ${created.name}`, created.path)
  }

  const handleCreateRepoFromTemplate = async (payload: CreateFromTemplatePayload) => {
    const res = await api.createRepoFromTemplate(payload)
    setRepos((prev) => [...prev, res.repo])
    setActiveRepoId(res.repo.id)
    setActiveTab('write')
    setPdfNonce((n) => n + 1)
    if (res.compile_report?.pdf_path) {
      setPdfUserToggled(true)
      setPdfPaneOpen(true)
    }
    pushToast(
      'success',
      lang === 'en' ? `Created paper "${res.repo.name}"` : `已从模板创建论文「${res.repo.name}」`,
      lang === 'en'
        ? `${res.files_created.length} files${res.git_initialized ? ' · git initialized' : ''}`
        : `生成 ${res.files_created.length} 个文件${res.git_initialized ? ' · 已初始化 Git' : ''}`,
    )
  }

  const handleWriteCompiled = useCallback(
    (report: CompileReport | null) => {
      if (report) {
        setOverview((prev) => (prev ? { ...prev, last_compile: report } : prev))
        if (report.pdf_path) {
          setPdfNonce((n) => n + 1)
        }
      } else if (activeRepoId) {
        void loadRepoWorkspace(activeRepoId)
      }
    },
    [activeRepoId, loadRepoWorkspace],
  )

  const handleWriteActiveFileChange = useCallback(
    (file: string | null, line?: number | null) => {
      activeWriteFileRef.current = file
      activeWriteLineRef.current = line ?? null
      const ws = workspaceWsRef.current
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'presence_update',
            active_tab: 'write',
            active_file: file,
            active_line: line ?? null,
          }),
        )
      }
    },
    [],
  )

  const handleEditSourceFromPdf = useCallback((file: string, line: number) => {
    setWriteJumpTarget({ file, line, nonce: Date.now() })
    setActiveTab('write')
  }, [])

  const handleDeleteRepo = async () => {
    if (!activeRepo) return
    const ok = window.confirm(
      `确定从 PaperOps 中移除「${activeRepo.name}」吗？（不会删除本地文件）`,
    )
    if (!ok) return
    try {
      await api.deleteRepo(activeRepo.id)
      const next = repos.filter((r) => r.id !== activeRepo.id)
      setRepos(next)
      setActiveRepoId(next[0]?.id ?? null)
      pushToast('info', `已移除仓库: ${activeRepo.name}`)
    } catch (err) {
      pushToast('error', '移除仓库失败', err instanceof Error ? err.message : undefined)
    }
  }

  const handleRunAudit = async (checkDblp = false) => {
    if (!activeRepoId) return
    if (checkDblp) setRunningDblp(true)
    else setRunningAudit(true)
    try {
      const res = await api.runAudit(activeRepoId, checkDblp)
      await loadRepoWorkspace(activeRepoId)
      pushToast(
        'success',
        checkDblp ? 'DBLP 联网检查完成' : '静态检查完成',
        `新增 ${res.created} 条，当前共 ${res.total_open} 条待处理线索`,
      )
    } catch (err) {
      pushToast('error', '运行审计失败', err instanceof Error ? err.message : undefined)
    } finally {
      setRunningAudit(false)
      setRunningDblp(false)
    }
  }

  const handleCompile = async (opts?: { silent?: boolean }) => {
    if (!activeRepoId) return
    const silent = Boolean(opts?.silent)
    setCompiling(true)
    try {
      const rep = await api.compileRepo(activeRepoId)
      if (rep.tex_status) {
        setTexStatus(rep.tex_status)
      }
      await loadRepoWorkspace(activeRepoId, { silent })
      setPdfNonce((n) => n + 1)
      if (rep.missing_compiler || rep.error_code === 'NO_TEX_COMPILER') {
        if (!silent) {
          setTexSetupOpen(true)
          pushToast(
            'info',
            lang === 'en' ? 'No local LaTeX compiler found' : '未检测到本地 LaTeX 编译器',
            lang === 'en'
              ? 'See 30 MB Tectonic, TinyTeX, or zero-install external PDF options.'
              : '已打开轻量配置引导（30 MB Tectonic / TinyTeX / 零安装外置 PDF）。',
          )
        }
      } else if (!silent || !rep.ok) {
        pushToast(
          rep.ok ? 'success' : 'error',
          rep.ok
            ? lang === 'en'
              ? 'PDF compile & layout check completed'
              : 'PDF 编译与排版检查完成'
            : lang === 'en'
              ? 'Compilation reported errors'
              : '编译检测到错误',
          `${rep.pages != null ? `${rep.pages}p` : '?p'} · ${rep.overfull_count} Overfull · ${rep.warnings_count} Warnings`,
        )
      }
    } catch (err) {
      if (!silent) {
        pushToast(
          'error',
          lang === 'en' ? 'Compile check failed' : '编译检查失败',
          err instanceof Error ? err.message : undefined,
        )
      }
    } finally {
      setCompiling(false)
    }
  }

  const handleOpenPdf = async () => {
    if (!activeRepoId) return
    try {
      const res = await api.openPdf(activeRepoId)
      if (res.opened) {
        pushToast('info', '已调用系统预览打开 PDF', res.pdf_path ?? undefined)
      } else {
        pushToast('error', '未能打开 PDF', '请先确认本地已生成 PDF 文件')
      }
    } catch (err) {
      pushToast('error', '打开 PDF 失败', err instanceof Error ? err.message : undefined)
    }
  }

  const handleUpdateSection = async (file: string, status: SectionStatus) => {
    if (!activeRepoId) return
    try {
      await api.updateSectionStatus(activeRepoId, file, status)
      await loadRepoWorkspace(activeRepoId)
    } catch (err) {
      pushToast('error', '更新章节状态失败', err instanceof Error ? err.message : undefined)
      throw err
    }
  }

  const handleUpdateIssueStatus = async (issueId: string, status: IssueStatus) => {
    if (!activeRepoId) return
    try {
      await api.updateIssueStatus(issueId, status)
      await loadRepoWorkspace(activeRepoId)
      pushToast('info', lang === 'en' ? `Issue marked as ${status}` : `Issue 状态已更新为 ${status}`)
    } catch (err) {
      pushToast('error', lang === 'en' ? 'Failed to update issue' : '更新 Issue 状态失败', err instanceof Error ? err.message : undefined)
    }
  }

  const handleMuteRule = async (ruleId: string) => {
    if (!activeRepoId) return
    try {
      const res = await api.dismissIssuesByRule(activeRepoId, ruleId, true)
      await Promise.all([loadRepoWorkspace(activeRepoId), loadRules()])
      pushToast(
        'success',
        lang === 'en' ? `Disabled rule ${ruleId}` : `已禁用规则 ${ruleId}`,
        lang === 'en'
          ? `Ignored ${res.dismissed_count} open item(s)${res.rule_disabled ? ' and disabled rule' : ''}.`
          : `已忽略 ${res.dismissed_count} 条检查项${res.rule_disabled ? '，并在规则库中禁用该规则' : ''}。`,
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to disable rule' : '禁用规则失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleCreateIssueFromPdf = async (payload: CreateIssuePayload) => {
    if (!activeRepoId) return
    try {
      const res = await api.createIssue(activeRepoId, payload)
      await loadRepoWorkspace(activeRepoId)
      setActiveTab('issues')
      setFocusIssueId(res.issue.id)
      const isGeneral = !res.issue.file
      pushToast(
        'success',
        isGeneral
          ? lang === 'en'
            ? 'Created discussion'
            : '已发起新讨论'
          : lang === 'en'
            ? 'Created PDF note issue'
            : '已新建讨论线索',
        payload.trigger_agent
          ? res.watcher_connected
            ? lang === 'en'
              ? 'Sent to Agent — reply will appear automatically.'
              : '已发送给 Agent，回复将自动同步。'
            : lang === 'en'
              ? 'Saved — start live watch for automatic replies.'
              : '已保存，开启实时监听后将自动回复。'
          : isGeneral
            ? res.issue.title
            : `${res.issue.file}:${res.issue.line_start}`,
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to create issue' : '创建 PDF 批注 Issue 失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleApplyPR = async (
    prId: string,
    option: string,
    force: boolean,
    overrideText?: string,
    overrideEdits?: string[],
  ) => {
    if (!activeRepoId) return
    try {
      await api.applyPR(prId, option, force, overrideText, overrideEdits)
      await loadRepoWorkspace(activeRepoId, { silent: true })
      setPdfNonce((n) => n + 1)
      const wasEdited = overrideText !== undefined || overrideEdits !== undefined
      pushToast(
        'success',
        wasEdited
          ? lang === 'en'
            ? `Applied edited PR #${prId} (Plan ${option})`
            : `已应用微调后的 PR #${prId} (Plan ${option})`
          : `已应用 PR #${prId} (Plan ${option})`,
        lang === 'en'
          ? 'Use Undo to cleanly revert this hunk without touching other edits'
          : '支持随时精确 Undo 撤销本次改动（不影响同文件其他手改）',
      )
      if (autoCompileRef.current) {
        void handleCompile({ silent: true })
      }
    } catch (err) {
      pushToast('error', '应用 PR 失败', err instanceof Error ? err.message : undefined)
    }
  }

  const handleRejectPR = async (prId: string, reason: string, distillRule: boolean) => {
    if (!activeRepoId) return null
    try {
      const res = await api.rejectPR(prId, reason, distillRule)
      await loadRepoWorkspace(activeRepoId)
      pushToast(
        'info',
        `已拒绝 PR #${prId}`,
        res.proposed_rule ? '已提炼新规则草稿，请在右侧确认沉淀' : undefined,
      )
      return res.proposed_rule ?? null
    } catch (err) {
      pushToast('error', '拒绝 PR 失败', err instanceof Error ? err.message : undefined)
      return null
    }
  }

  const handleRevertPR = async (prId: string) => {
    if (!activeRepoId) return
    try {
      await api.revertPR(prId)
      await loadRepoWorkspace(activeRepoId)
      setPdfNonce((n) => n + 1)
      pushToast('success', `已回滚 PR #${prId}`, '源文件已恢复到应用前状态')
    } catch (err) {
      pushToast('error', '回滚 PR 失败', err instanceof Error ? err.message : undefined)
    }
  }

  const handleBatchApplyPRs = async (prIds: string[], option: 'plan_a' | 'plan_b' = 'plan_a') => {
    if (!activeRepoId || prIds.length === 0) return
    try {
      const res = await api.batchApplyPRs(activeRepoId, prIds, option, false)
      await loadRepoWorkspace(activeRepoId)
      if (res.applied.length > 0) {
        setPdfNonce((n) => n + 1)
        if (autoCompileRef.current) {
          void handleCompile({ silent: true })
        }
      }
      const errCount = res.errors.length + res.skipped.length
      pushToast(
        res.applied.length > 0 ? 'success' : 'error',
        lang === 'en'
          ? `Batch applied ${res.applied.length} proposal(s)`
          : `已批量应用 ${res.applied.length} 条修改提案`,
        errCount > 0
          ? lang === 'en'
            ? `${res.skipped.length} skipped, ${res.errors.length} failed`
            : `${res.skipped.length} 条跳过，${res.errors.length} 条失败`
          : undefined,
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Batch apply failed' : '批量采用提案失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleBatchDismissPRs = async (prIds: string[]) => {
    if (!activeRepoId || prIds.length === 0) return
    try {
      const res = await api.batchDismissPRs(
        activeRepoId,
        prIds,
        lang === 'en' ? 'Batch closed' : '批量关闭',
      )
      await loadRepoWorkspace(activeRepoId)
      pushToast(
        'info',
        lang === 'en'
          ? `Closed ${res.dismissed.length} proposal(s)`
          : `已关闭 ${res.dismissed.length} 条修改提案`,
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to close proposals' : '批量关闭提案失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleRevertChange = async (changeId: string) => {
    if (!activeRepoId) return
    try {
      await api.revertChange(activeRepoId, changeId)
      await loadRepoWorkspace(activeRepoId)
      setPdfNonce((n) => n + 1)
      pushToast(
        'success',
        lang === 'en' ? `Reverted change ${changeId}` : `已回滚变更 ${changeId}`,
        lang === 'en'
          ? 'Files restored to pre-change state.'
          : '文件已恢复到修改前状态。',
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to revert change' : '回滚变更失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleToggleRule = async (ruleId: string, enabled: boolean) => {
    try {
      const updated = await api.updateRule(ruleId, { enabled })
      setRules((prev) => prev.map((r) => (r.id === ruleId ? updated : r)))
    } catch (err) {
      pushToast('error', '切换规则状态失败', err instanceof Error ? err.message : undefined)
    }
  }

  const handleCreateRule = async (payload: CreateRulePayload) => {
    const created = await api.createRule(payload)
    setRules((prev) => [created, ...prev])
    pushToast(
      'success',
      lang === 'en' ? 'Style rule saved' : '新规则已保存',
      created.description,
    )
  }

  const handleDeleteRule = async (ruleId: string) => {
    try {
      await api.deleteRule(ruleId)
      setRules((prev) => prev.filter((r) => r.id !== ruleId))
      pushToast('info', lang === 'en' ? 'Rule deleted' : '已删除规则')
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to delete rule' : '删除规则失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleCreatePersona = async (payload: CreatePersonaPayload) => {
    const created = await api.createPersona(payload)
    setPersonas((prev) => [...prev.filter((p) => p.id !== created.id), created])
    pushToast(
      'success',
      lang === 'en' ? `Saved persona "${created.name}"` : `已保存审稿角色「${created.name_zh || created.name}」`,
    )
  }

  const handleImportPersona = async (payload: ImportPersonaPayload) => {
    const imported = await api.importPersona(payload)
    setPersonas((prev) => [...prev.filter((p) => p.id !== imported.id), imported])
    pushToast(
      'success',
      lang === 'en'
        ? `Imported persona "${imported.name}"`
        : `已导入审稿角色「${imported.name_zh || imported.name}」`,
    )
  }

  const handleUpdatePersona = async (personaId: string, patch: UpdatePersonaPayload) => {
    const updated = await api.updatePersona(personaId, patch)
    setPersonas((prev) => prev.map((p) => (p.id === personaId ? updated : p)))
  }

  const handleDeletePersona = async (personaId: string) => {
    try {
      await api.deletePersona(personaId)
      setPersonas((prev) => prev.filter((p) => p.id !== personaId))
      pushToast('info', lang === 'en' ? 'Persona deleted' : '已删除审稿角色')
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to delete persona' : '删除审稿角色失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleExportPersona = async (personaId: string) => {
    try {
      const res = await api.exportPersona(personaId)
      const blob = new Blob([res.content], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = res.filename || `${personaId}.md`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      await copyToClipboard(res.content)
      pushToast(
        'success',
        lang === 'en' ? `Exported ${res.filename}` : `已导出 ${res.filename}`,
        lang === 'en' ? 'Markdown also copied to clipboard' : '同时已复制 Markdown 到剪贴板',
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to export persona' : '导出角色失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const openPromptModal = (
    mode: 'review' | 'pr',
    opts?: { sectionFile?: string; issueIds?: string[] },
  ) => {
    setPromptModalState({
      open: true,
      mode,
      sectionFile: opts?.sectionFile,
      issueIds: opts?.issueIds,
    })
  }

  const commentsByTarget = useMemo(() => {
    const map: Record<string, CommentCountSummary> = {}
    for (const c of repoComments) {
      if (!map[c.target_id]) {
        map[c.target_id] = { total: 0, pending: 0 }
      }
      map[c.target_id].total += 1
      if (c.status === 'pending') {
        map[c.target_id].pending += 1
      }
    }
    return map
  }, [repoComments])

  const pendingCommentCount = useMemo(
    () => repoComments.filter((c) => c.status === 'pending').length,
    [repoComments],
  )

  const handleOpenPR = useCallback(
    (prId: string) => {
      setActiveTab('issues')
      const pr = prsRef.current.find((p) => p.id === prId)
      if (pr?.issue_id) {
        setFocusIssueId(pr.issue_id)
      } else {
        setFocusPrId(prId)
      }
      if (activeRepoId && !pr) {
        void loadRepoWorkspace(activeRepoId, { silent: true })
      }
    },
    [activeRepoId, loadRepoWorkspace],
  )

  const handleLinkedPrSeen = useCallback(
    (linkedPrIds: string[]) => {
      if (!activeRepoId || linkedPrIds.length === 0) return
      const missing = linkedPrIds.some((id) => !prsRef.current.some((p) => p.id === id))
      if (missing) {
        void loadRepoWorkspace(activeRepoId, { silent: true })
      }
    },
    [activeRepoId, loadRepoWorkspace],
  )

  const handleCommentsMutated = useCallback(() => {
    if (activeRepoId) {
      void loadRepoComments(activeRepoId)
    }
  }, [activeRepoId, loadRepoComments])

  const handleAgentAnswered = useCallback(
    (hasLinkedPr: boolean) => {
      if (activeRepoId) {
        void loadRepoWorkspace(activeRepoId, { silent: true })
      }
      pushToast(
        'success',
        'PaperOps Agent 已回复评论',
        hasLinkedPr ? '已生成关联 PR，点击评论内「查看关联 PR」即可审阅 Diff。' : undefined,
      )
    },
    [activeRepoId, loadRepoWorkspace, pushToast],
  )

  const handleChangeAgentEditPolicy = useCallback(
    async (next: AgentEditPolicy) => {
      const prev = agentEditPolicy
      setAgentEditPolicy(next)
      try {
        await api.updateSettings({ agent_edit_policy: next })
        setAgentStatus((cur) => (cur ? { ...cur, agent_edit_policy: next } : cur))
        pushToast(
          'success',
          next === 'assisted_auto'
            ? lang === 'en'
              ? 'Switched Agent policy to Assisted Auto'
              : '已切换 Agent 模式为「机械活自动修」'
            : lang === 'en'
              ? 'Switched Agent policy to Review First'
              : '已切换 Agent 模式为「先审后改」',
        )
      } catch (err) {
        setAgentEditPolicy(prev)
        pushToast(
          'error',
          lang === 'en' ? 'Failed to update Agent edit policy' : '更新 Agent 协作模式失败',
          err instanceof Error ? err.message : undefined,
        )
      }
    },
    [agentEditPolicy, lang, pushToast],
  )

  const handleCopyWatchCommand = useCallback(async () => {
    if (isServerMode) {
      setPendingMenuOpen(false)
      setTeamModalTab('tokens')
      setTeamModalOpen(true)
      return
    }
    await copyToClipboard(WATCH_TRIGGER_CMD)
    setPendingMenuOpen(false)
    pushToast(
      'success',
      '已复制监听命令，粘贴到当前 AI 对话即可开启实时监听。',
    )
  }, [isServerMode, pushToast])

  const handleDispatchPending = async () => {
    if (!activeRepoId) return
    setPendingMenuOpen(false)
    setDispatchingPending(true)
    try {
      const res = await api.dispatchPendingComments(activeRepoId)
      const count = res.dispatched_count ?? res.count ?? pendingCommentCount
      if (res.dispatched) {
        pushToast(
          'success',
          `已启动临时自动归档会话处理 ${count} 条评论`,
          '回复完成后该临时会话将自动归档，不会污染侧边栏。',
        )
      } else if (res.fallback_prompt) {
        await copyToClipboard(res.fallback_prompt)
        pushToast(
          'info',
          `已复制 ${count} 条待处理评论的批量指令`,
          '请粘贴到 AI Agent 会话处理。',
        )
      } else {
        pushToast('info', '当前没有待派发的评论')
      }
      await loadRepoComments(activeRepoId)
    } catch (err) {
      pushToast('error', '批量派发评论失败', err instanceof Error ? err.message : undefined)
    } finally {
      setDispatchingPending(false)
    }
  }

  const handleCancelReviewRequest = async (reqId: string) => {
    if (!activeRepoId) return
    try {
      const updated = await api.updateReviewRequest(activeRepoId, reqId, {
        status: 'cancelled',
      })
      setReviewRequests((prev) => prev.map((r) => (r.id === reqId ? updated : r)))
      pushToast(
        'info',
        lang === 'en' ? 'Review request cancelled' : '已取消该审稿任务',
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to cancel review request' : '取消审稿任务失败',
        err instanceof Error ? err.message : undefined,
      )
    }
  }

  const handleReviewRequestSubmitted = (res: CreateReviewRequestResponse) => {
    setReviewRequests((prev) => [
      res.request,
      ...prev.filter((r) => r.id !== res.request.id),
    ])
    if (res.watcher_connected) {
      setActiveTab('issues')
      pushToast(
        'success',
        lang === 'en' ? 'AI review started' : '已开始 AI 审稿',
        lang === 'en'
          ? 'Review threads will appear automatically when finished.'
          : '审稿完成后将自动同步到讨论区。',
      )
    }
  }

  // Live nav counters (strict Discussions vs Checks separation)
  const activeDiscussionCount = useMemo(() => {
    const threadIds = new Set<string>()
    let openThreads = 0
    for (const i of issues) {
      if (getIssueKind(i) !== 'thread') continue
      threadIds.add(i.id)
      if (i.status === 'open' || i.status === 'pr_ready') openThreads += 1
    }
    const standaloneOpenPrs = prs.filter(
      (p) => p.status === 'open' && (!p.issue_id || !threadIds.has(p.issue_id)),
    ).length
    return openThreads + standaloneOpenPrs
  }, [issues, prs])
  const openCheckCount = useMemo(
    () =>
      issues.filter(
        (i) =>
          getIssueKind(i) === 'check' &&
          (i.status === 'open' || i.status === 'pr_ready'),
      ).length,
    [issues],
  )

  const overviewSectionFiles = useMemo(
    () => (overview?.sections ?? []).map((s) => s.file),
    [overview?.sections],
  )

  const showRightPdfPane = Boolean(activeRepoId && pdfPaneOpen && activeTab !== 'rules')
  const isAnyDragActive = isDraggingSidebar || isDraggingSplit

  if (!authChecked) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--po-bg-canvas)] text-xs text-[var(--po-text-muted)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#47A141]" />
        PaperOps...
      </div>
    )
  }

  if (isServerMode && !isAuthenticated) {
    return (
      <AuthGate
        needsSetup={Boolean(authStatus?.needs_setup)}
        initialInviteCode={initialInviteCode}
        onAuthenticated={(user, joinedRepoId) => {
          setAuthStatus((prev) => ({
            server_mode: true,
            needs_setup: false,
            authenticated: true,
            user,
            workspace_root_locked: Boolean(prev?.workspace_root_locked),
          }))
          if (initialInviteCode) {
            window.history.replaceState({}, '', '/')
          }
          if (joinedRepoId) {
            setActiveRepoId(joinedRepoId)
          }
        }}
      />
    )
  }

  return (
    <div
      className={`flex h-screen w-screen overflow-hidden bg-[#0d1117] text-[#e6edf3] ${
        isAnyDragActive ? 'cursor-col-resize select-none' : ''
      }`}
    >
      {/* Left Sidebar (Resizable 180-320px or Collapsed 52px Icon Rail) */}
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
                onClick={() => setSidebarCollapsed(false)}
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
                    onClick={() => setActiveTab(item.id)}
                    title={
                      badge != null ? `${t(item.labelKey)} (${badge})` : t(item.labelKey)
                    }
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

            <div className="flex flex-col items-center border-t border-[#262c36] py-2.5">
              <button
                type="button"
                onClick={() => setAddRepoOpen(true)}
                title={t('sidebar.addRepo')}
                className="flex h-8 w-8 items-center justify-center rounded-md text-[#8b949e] transition hover:bg-[#161b22] hover:text-sky-300"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </>
        ) : (
          /* Full Resizable Sidebar (Clean bottom — no raw filesystem path footer!) */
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
                onClick={() => setSidebarCollapsed(true)}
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
                {activeRepo &&
                  (!isServerMode ||
                    authStatus?.user?.role === 'admin' ||
                    (activeRepo.repo_role ?? overview?.repo?.repo_role) === 'owner') && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteRepo()}
                    title={t('sidebar.deleteRepoTitle')}
                    className="rounded p-0.5 text-[#6e7681] hover:bg-red-500/15 hover:text-red-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>

              <CustomSelect
                value={activeRepoId ?? ''}
                onChange={(val) => setActiveRepoId(val || null)}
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
                onClick={() => setAddRepoOpen(true)}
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
                  badge = rules.length
                }

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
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
                  onClick={() => {
                    setTeamModalTab('members')
                    setTeamModalOpen(true)
                  }}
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
                <button
                  type="button"
                  title={lang === 'en' ? 'Sign out' : '退出登录'}
                  onClick={async () => {
                    try {
                      await api.logout()
                    } catch {
                      // ignore
                    }
                    setAuthStatus((prev) =>
                      prev ? { ...prev, authenticated: false, user: null } : null,
                    )
                    clearSessionWorkspaceState()
                  }}
                  className="rounded-md p-1.5 text-[#8b949e] hover:bg-[#161b22] hover:text-red-300"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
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
            setIsDraggingSidebar(true)
          }}
          onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_W)}
          className={`group relative w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-sky-500/50 ${
            isDraggingSidebar ? 'bg-sky-500' : ''
          }`}
        >
          <div className="pointer-events-none absolute top-1/2 left-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent transition-colors group-hover:bg-sky-300/80" />
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Action Bar */}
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
              onClick={() => {
                if (activeRepoId) void loadRepoWorkspace(activeRepoId)
                void loadRules()
                void loadAgentStatus(activeRepoId)
              }}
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
                onClick={() => void handleCopyWatchCommand()}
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
                      onClick={() => void handleCopyWatchCommand()}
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
                      onClick={() => void handleDispatchPending()}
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
              focusMode={sidebarCollapsed && activeTab === 'write'}
              agentEditPolicy={agentEditPolicy}
              onChangeAgentEditPolicy={(next) => void handleChangeAgentEditPolicy(next)}
              onToggleFocusMode={() => {
                if (sidebarCollapsed && activeTab === 'write') {
                  setSidebarCollapsed(false)
                } else {
                  setActiveTab('write')
                  setSidebarCollapsed(true)
                  if (pdfAvailable) {
                    setPdfUserToggled(true)
                    setPdfPaneOpen(true)
                  }
                }
              }}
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
                  <div ref={onlineUsersMenuRef} className="relative flex items-center -space-x-1.5 pr-1">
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
                              isOpen
                                ? 'z-10 ring-[#47A141]'
                                : 'ring-[var(--po-bg-surface)]'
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
                                    setActiveTab('write')
                                    setWriteJumpTarget({
                                      file: u.active_file!,
                                      line: u.active_line || 1,
                                      nonce: Date.now(),
                                      silent: true,
                                    })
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
                  onClick={() => {
                    setTeamModalTab('members')
                    setTeamModalOpen(true)
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#30363d] bg-[#21262d] px-2.5 py-1.5 text-xs font-medium text-[#e6edf3] transition hover:border-emerald-500/50 hover:bg-[#2a313c]"
                >
                  <Users className="h-3.5 w-3.5 text-[#47A141]" />
                  {lang === 'en' ? 'Share' : '协作'}
                </button>
              </div>
            )}

            {/* Compile & PDF Status Group */}
            <div className="flex items-center overflow-hidden rounded-md border border-[#30363d] bg-[#21262d]">
              {(!isServerMode ||
                authStatus?.user?.role === 'admin' ||
                (activeRepo?.repo_role ?? overview?.repo?.repo_role ?? 'editor') !== 'commenter') && (
                <button
                  type="button"
                  disabled={!activeRepoId || compiling}
                  onClick={() => void handleCompile()}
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
                  onClick={() => void handleOpenPdf()}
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
                  onClick={() => setTexSetupOpen(true)}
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
              onClick={handleTogglePdfPane}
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
                  className="absolute top-full right-0 z-50 mt-1.5 w-48 overflow-hidden rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] p-1 shadow-xl"
                >
                  <button
                    type="button"
                    disabled={runningAudit}
                    onClick={() => {
                      setMoreMenuOpen(false)
                      void handleRunAudit(false)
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
                      setHistoryModalOpen(true)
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
                      setExportModalOpen(true)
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
              onClick={() => setSummonModalState({ open: true })}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t('topbar.summonReview')}
            </button>
          </div>
        </header>

        {/* Split Workspace Container (Left Active View + Right Resizable PDF Pane) */}
        <div ref={workspaceSplitRef} className="flex min-h-0 flex-1 overflow-hidden">
          {/* Active View Area */}
          <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            {!activeRepo && activeTab !== 'rules' ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#30363d] bg-[#161b22] text-sky-400">
                  <FolderGit2 className="h-6 w-6" />
                </div>
                <h2 className="text-base font-semibold text-[#e6edf3]">{t('empty.welcome')}</h2>
                <p className="max-w-md text-xs leading-relaxed text-[#8b949e]">{t('empty.desc')}</p>
                <button
                  type="button"
                  onClick={() => setAddRepoOpen(true)}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <Plus className="h-4 w-4" />
                  {t('empty.addFirst')}
                </button>
              </div>
            ) : activeTab === 'overview' && activeRepoId ? (
              <OverviewView
                repoId={activeRepoId}
                overview={overview}
                issues={issues}
                prs={prs}
                changes={changes}
                loading={loadingRepoData}
                onUpdateSection={handleUpdateSection}
                onOpenPdf={handleOpenPdf}
                onNavigate={(tab, opts) => {
                  setActiveTab(tab)
                  if (tab === 'issues' && opts?.discussionFilter) {
                    setRequestedDiscussionFilter({
                      filter: opts.discussionFilter,
                      nonce: Date.now(),
                    })
                  }
                }}
                onGenerateSectionPrompt={(sectionFile) =>
                  setSummonModalState({ open: true, initialScope: sectionFile })
                }
                onJumpToPdf={handleJumpToPdf}
              />
            ) : activeTab === 'write' && activeRepoId ? (
              <WriteView
                repoId={activeRepoId}
                mainTex={activeRepo?.main_tex}
                compile={compile}
                pdfPaneOpen={showRightPdfPane}
                serverMode={isServerMode}
                canEdit={
                  !isServerMode ||
                  authStatus?.user?.role === 'admin' ||
                  (activeRepo?.repo_role ?? overview?.repo?.repo_role ?? 'editor') !== 'commenter'
                }
                workspaceMutatedNonce={workspaceMutatedNonce}
                currentUser={authStatus?.user ?? null}
                jumpTarget={writeJumpTarget}
                externalReloadSignal={writeReloadSignal}
                locatePdfSignal={locatePdfSignal}
                onLocatingPdfChange={setLocatingPdf}
                onActiveFileChange={handleWriteActiveFileChange}
                onUnauthorized={handleUnauthorized}
                onClearJumpTarget={() => setWriteJumpTarget(null)}
                onCompiled={handleWriteCompiled}
                onJumpToPdf={handleJumpToPdf}
                onCreateIssueFromError={handleCreateIssueFromPdf}
                onOpenThread={(issueId) => {
                  setActiveTab('issues')
                  setFocusIssueId(issueId)
                }}
                onWorkspaceMutated={() => {
                  if (activeRepoId) void loadRepoWorkspace(activeRepoId, { silent: true })
                }}
                onToast={pushToast}
              />
            ) : activeTab === 'issues' && activeRepoId ? (
              <IssuesView
                repoId={activeRepoId}
                issues={issues}
                prs={prs}
                changes={changes}
                reviewRequests={reviewRequests}
                personas={personas}
                sectionFiles={overviewSectionFiles}
                loading={loadingRepoData}
                pdfPaneOpen={showRightPdfPane}
                canEdit={
                  !isServerMode ||
                  authStatus?.user?.role === 'admin' ||
                  (activeRepo?.repo_role ?? overview?.repo?.repo_role ?? 'editor') !== 'commenter'
                }
                workspaceMutatedNonce={workspaceMutatedNonce}
                agentStatus={agentStatus}
                commentsByTarget={commentsByTarget}
                focusIssueId={focusIssueId}
                focusPrId={focusPrId}
                requestedFilter={requestedDiscussionFilter}
                onClearFocusIssue={() => setFocusIssueId(null)}
                onClearFocusPr={() => setFocusPrId(null)}
                onClearRequestedFilter={() => setRequestedDiscussionFilter(null)}
                onCreateIssue={handleCreateIssueFromPdf}
                onUpdateStatus={handleUpdateIssueStatus}
                onCancelReviewRequest={handleCancelReviewRequest}
                onOpenSummonReview={() => setSummonModalState({ open: true })}
                onOpenPdfAnnotate={() => {
                  setPdfUserToggled(true)
                  setPdfPaneOpen(true)
                  setBoxAnnotateSignal((n) => n + 1)
                }}
                onGeneratePRPrompt={(issueIds) => openPromptModal('pr', { issueIds })}
                onOpenPR={handleOpenPR}
                onApplyPR={handleApplyPR}
                onRejectPR={handleRejectPR}
                onRevertPR={handleRevertPR}
                onBatchApplyPRs={handleBatchApplyPRs}
                onBatchDismissPRs={handleBatchDismissPRs}
                onRevertChange={handleRevertChange}
                onSaveDistilledRule={handleCreateRule}
                onCommentsMutated={handleCommentsMutated}
                onAgentAnswered={handleAgentAnswered}
                onLinkedPrSeen={handleLinkedPrSeen}
                onToast={pushToast}
                onJumpToPdf={handleJumpToPdf}
              />
            ) : activeTab === 'bib-anon' && activeRepoId ? (
              <BibAnonView
                repoId={activeRepoId}
                issues={issues}
                compile={compile}
                runningAudit={runningAudit}
                runningDblp={runningDblp}
                compiling={compiling}
                onRunAudit={() => handleRunAudit(false)}
                onRunDblpAudit={() => handleRunAudit(true)}
                onCompile={handleCompile}
                onUpdateStatus={handleUpdateIssueStatus}
                onMuteRule={handleMuteRule}
                onGeneratePRPrompt={(issueIds) => openPromptModal('pr', { issueIds })}
                onOpenExport={() => setExportModalOpen(true)}
                onJumpToPdf={handleJumpToPdf}
              />
            ) : (
              <RulesStudioView
                repoId={activeRepoId}
                rules={rules}
                personas={personas}
                loading={loadingRules}
                loadingPersonas={loadingPersonas}
                initialSubTab={rulesSubTab}
                onToggleRule={handleToggleRule}
                onCreateRule={handleCreateRule}
                onDeleteRule={handleDeleteRule}
                onRefreshRules={loadRules}
                onToast={pushToast}
                onCreatePersona={handleCreatePersona}
                onImportPersona={handleImportPersona}
                onUpdatePersona={handleUpdatePersona}
                onDeletePersona={handleDeletePersona}
                onExportPersona={handleExportPersona}
              />
            )}
          </main>

          {/* Draggable Split Divider + Right-Hand Inline PDF.js / iframe Viewer */}
          {showRightPdfPane && activeRepoId && (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize PDF split pane"
                data-resize-handle="pdf"
                title={lang === 'en' ? 'Drag to resize (double-click to reset to 48%)' : '拖动调整分屏比例（双击重置为 48%）'}
                onMouseDown={(e) => {
                  e.preventDefault()
                  setIsDraggingSplit(true)
                }}
                onDoubleClick={() => setPdfWidthPct(DEFAULT_PDF_W_PCT)}
                className={`group relative w-1.5 shrink-0 cursor-col-resize bg-[#161b22] transition-colors hover:bg-sky-500/60 ${
                  isDraggingSplit ? 'bg-sky-500' : ''
                }`}
              >
                {activeTab === 'write' && (
                  <button
                    type="button"
                    data-divider-locate-pdf="true"
                    disabled={locatingPdf}
                    title={
                      lang === 'en'
                        ? 'Go to code location in PDF (or ⌘+Click / double-click line number)'
                        : '定位到 PDF（或 ⌘+单击正文 / 双击行号）'
                    }
                    onMouseDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      setLocatePdfSignal((n) => n + 1)
                    }}
                    className="absolute top-[calc(50%-48px)] left-1/2 z-20 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] text-[var(--po-text-secondary)] shadow-md transition hover:scale-105 hover:border-emerald-500/60 hover:bg-emerald-500/15 hover:text-emerald-400 disabled:opacity-50"
                  >
                    {locatingPdf ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                    ) : (
                      <ArrowRight className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
                <div className="pointer-events-none absolute top-1/2 left-1/2 h-12 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#30363d] transition-colors group-hover:bg-sky-200" />
              </div>

              <div
                data-pdf-pane-wrapper="true"
                style={{ width: `${pdfWidthPct}%` }}
                className="min-w-[280px] shrink-0 overflow-hidden"
              >
                <PdfSplitPane
                  repoId={activeRepoId}
                  pdfAvailable={pdfAvailable}
                  pdfPage={pdfPage}
                  totalPages={compile?.pages ?? pdfDetectedTotalPages}
                  pdfNonce={pdfNonce}
                  boxAnnotateSignal={boxAnnotateSignal}
                  focusLabel={pdfFocusLabel}
                  highlightBoxes={highlightBoxes}
                  isDragging={isAnyDragActive}
                  compiling={compiling}
                  onPageChange={(p) => setPdfPage(p)}
                  onTotalPagesDetected={(n) => setPdfDetectedTotalPages(n)}
                  onRefresh={() => setPdfNonce((n) => n + 1)}
                  onClose={() => {
                    setPdfUserToggled(true)
                    setPdfPaneOpen(false)
                  }}
                  onCompile={() => void handleCompile()}
                  onCreateIssueFromPdf={handleCreateIssueFromPdf}
                  onEditSource={handleEditSourceFromPdf}
                  onToast={pushToast}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {/* Modals & Toasts */}
      <AddRepoModal
        open={addRepoOpen}
        workspaceRootLocked={Boolean(authStatus?.workspace_root_locked)}
        onClose={() => setAddRepoOpen(false)}
        onSubmit={handleAddRepo}
        onCreateFromTemplate={handleCreateRepoFromTemplate}
        onRepoImported={(repo) => {
          setRepos((prev) => [repo, ...prev.filter((r) => r.id !== repo.id)])
          setActiveRepoId(repo.id)
          setActiveTab('write')
          pushToast(
            'success',
            lang === 'en' ? `Imported ${repo.name}` : `已导入论文 ${repo.name}`,
          )
        }}
      />

      {isServerMode && (
        <TeamShareModal
          open={teamModalOpen}
          initialTab={teamModalTab}
          repoId={activeRepoId}
          repoName={activeRepo?.name}
          currentUser={authStatus?.user ?? null}
          onClose={() => setTeamModalOpen(false)}
          onToast={pushToast}
        />
      )}

      <SummonReviewModal
        open={summonModalState.open}
        repoId={activeRepoId}
        repoName={activeRepo?.name}
        initialScope={summonModalState.initialScope}
        fallbackSections={overviewSectionFiles}
        personas={personas}
        watcherConnected={Boolean(agentStatus?.watcher_connected)}
        onClose={() => setSummonModalState({ open: false })}
        onManagePersonas={() => {
          setRulesSubTab('personas')
          setActiveTab('rules')
        }}
        onSubmitted={handleReviewRequestSubmitted}
        onToast={pushToast}
      />

      <AgentPromptModal
        open={promptModalState.open}
        repoId={activeRepoId}
        repoName={activeRepo?.name}
        sections={overview?.sections ?? []}
        initialMode={promptModalState.mode}
        initialSectionFile={promptModalState.sectionFile}
        initialIssueIds={promptModalState.issueIds}
        onClose={() => setPromptModalState((s) => ({ ...s, open: false }))}
        onCopied={() =>
          pushToast(
            'success',
            lang === 'en' ? 'Agent prompt copied to clipboard' : '已复制 Agent 指令到剪贴板',
            lang === 'en'
              ? 'Paste directly into your active AI Agent chat'
              : '可直接粘贴到当前 AI Agent 会话运行',
          )
        }
      />

      <TexSetupModal
        open={texSetupOpen}
        texStatus={texStatus}
        onClose={() => setTexSetupOpen(false)}
        onRecheck={async () => {
          const next = await loadTexStatus()
          if (next?.available) {
            pushToast(
              'success',
              lang === 'en'
                ? `Detected LaTeX engine: ${next.preferred_engine}`
                : `已检测到本地编译器：${next.preferred_engine}`,
            )
          } else {
            pushToast(
              'info',
              lang === 'en' ? 'Still no local LaTeX compiler found' : '暂未检测到本地编译器',
            )
          }
          return next
        }}
      />

      {activeRepoId && (
        <>
          <HistoryModal
            open={historyModalOpen}
            repoId={activeRepoId}
            repoName={activeRepo?.name}
            onClose={() => setHistoryModalOpen(false)}
            onRestored={(filePath) => {
              setWriteReloadSignal({ file: filePath, nonce: Date.now() })
              void loadRepoWorkspace(activeRepoId)
            }}
            onToast={pushToast}
          />

          <ExportModal
            open={exportModalOpen}
            repoId={activeRepoId}
            repoName={activeRepo?.name}
            onClose={() => setExportModalOpen(false)}
            onToast={pushToast}
          />
        </>
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}
