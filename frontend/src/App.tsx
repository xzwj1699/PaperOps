import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, FolderGit2, Loader2, Plus } from 'lucide-react'
import { api, setUnauthorizedHandler } from './api/client'
import { copyToClipboard, WATCH_TRIGGER_CMD } from './utils/clipboard'
import { getIssueKind } from './utils/issueKind'
import { AddRepoModal } from './components/AddRepoModal'
import { AdminOpsModal } from './components/AdminOpsModal'
import { AgentPromptModal } from './components/AgentPromptModal'
import { AuthGate } from './components/AuthGate'
import { ExportModal } from './components/ExportModal'
import { GitSyncModal } from './components/GitSyncModal'
import { HistoryModal } from './components/HistoryModal'
import { PdfSplitPane } from './components/PdfSplitPane'
import { ProjectSettingsModal } from './components/ProjectSettingsModal'
import { SharePreviewView } from './components/SharePreviewView'
import { SummonReviewModal } from './components/SummonReviewModal'
import { TeamShareModal } from './components/TeamShareModal'
import { TexSetupModal } from './components/TexSetupModal'
import { ToastContainer, type ToastAction, type ToastItem } from './components/Toast'
import { Sidebar } from './components/layout/Sidebar'
import { Topbar } from './components/layout/Topbar'
import { useWorkspaceSocket } from './hooks/useWorkspaceSocket'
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

export default function App() {
  const publicShareToken = useMemo(() => {
    const m = window.location.pathname.match(/^\/share\/([^/?#]+)/)
    if (m?.[1]) return decodeURIComponent(m[1])
    const qs = new URLSearchParams(window.location.search).get('share')
    return qs?.trim() || null
  }, [])

  if (publicShareToken) {
    return <SharePreviewView token={publicShareToken} />
  }

  return <WorkspaceApp />
}

function WorkspaceApp() {
  const { lang, t } = useI18n()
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
  const [focusPrId, setFocusPrId] = useState<string | null>(null)
  const [focusIssueId, setFocusIssueId] = useState<string | null>(null)
  const [requestedDiscussionFilter, setRequestedDiscussionFilter] = useState<{
    filter: DiscussionStatusFilter
    nonce: number
  } | null>(null)
  const [writeJumpTarget, setWriteJumpTarget] = useState<WriteJumpTarget | null>(null)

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
  const [teamModalOpen, setTeamModalOpen] = useState(false)
  const [teamModalTab, setTeamModalTab] = useState<'members' | 'tokens'>('members')
  const [adminModalOpen, setAdminModalOpen] = useState(false)
  const [gitSyncModalOpen, setGitSyncModalOpen] = useState(false)
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false)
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
        setToasts((prev) => prev.filter((item) => item.id !== id))
      }, action ? 8000 : 4500)
    },
    [],
  )

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id))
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
  const { sendPresence } = useWorkspaceSocket({
    isServerMode,
    isAuthenticated,
    activeRepoId,
    activeTab,
    activeTabRef,
    activeWriteFileRef,
    activeWriteLineRef,
    onPresenceUsers: setOnlineUsers,
    onWorkspaceMutated: (repoId) => {
      setWorkspaceMutatedNonce((n) => n + 1)
      void loadRepoWorkspace(repoId, { silent: true })
    },
    onCompileFinished: (repoId, ok) => {
      void loadRepoWorkspace(repoId, { silent: true })
      if (ok) {
        setPdfNonce((n) => n + 1)
      }
    },
    onUnauthorized: handleUnauthorized,
    onAccessLost: () => {
      void loadRepos()
    },
  })

  // Poll live watcher / agent status lightly every 5s (plus on mount & repo switch)
  useEffect(() => {
    if (!authChecked || !isAuthenticated) return
    void loadAgentStatus(activeRepoId)
    const timer = window.setInterval(() => {
      void loadAgentStatus(activeRepoId)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [authChecked, isAuthenticated, activeRepoId, loadAgentStatus])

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

  const canEditActiveRepo =
    !isServerMode ||
    authStatus?.user?.role === 'admin' ||
    (activeRepo?.repo_role ?? overview?.repo?.repo_role ?? 'editor') !== 'commenter'

  const canDeleteActiveRepo =
    !isServerMode ||
    authStatus?.user?.role === 'admin' ||
    (activeRepo?.repo_role ?? overview?.repo?.repo_role) === 'owner'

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
      sendPresence('write', file, line ?? null)
    },
    [sendPresence],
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

  const handleCompile = async (opts?: { silent?: boolean; clean?: boolean }) => {
    if (!activeRepoId) return
    const silent = Boolean(opts?.silent)
    const clean = Boolean(opts?.clean)
    setCompiling(true)
    try {
      const rep = await api.compileRepo(activeRepoId, clean ? { clean: true } : undefined)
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
      pushToast(
        'info',
        lang === 'en' ? `Issue marked as ${status}` : `Issue 状态已更新为 ${status}`,
      )
    } catch (err) {
      pushToast(
        'error',
        lang === 'en' ? 'Failed to update issue' : '更新 Issue 状态失败',
        err instanceof Error ? err.message : undefined,
      )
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
      lang === 'en'
        ? `Saved persona "${created.name}"`
        : `已保存审稿角色「${created.name_zh || created.name}」`,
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
      setTeamModalTab('tokens')
      setTeamModalOpen(true)
      return
    }
    await copyToClipboard(WATCH_TRIGGER_CMD)
    pushToast('success', '已复制监听命令，粘贴到当前 AI 对话即可开启实时监听。')
  }, [isServerMode, pushToast])

  const handleDispatchPending = async () => {
    if (!activeRepoId) return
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
      pushToast('info', lang === 'en' ? 'Review request cancelled' : '已取消该审稿任务')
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
      <Sidebar
        repos={repos}
        activeRepo={activeRepo}
        activeRepoId={activeRepoId}
        activeTab={activeTab}
        sidebarWidth={sidebarWidth}
        sidebarCollapsed={sidebarCollapsed}
        isDraggingSidebar={isDraggingSidebar}
        activeDiscussionCount={activeDiscussionCount}
        openCheckCount={openCheckCount}
        rulesCount={personas.length}
        isServerMode={isServerMode}
        authStatus={authStatus}
        canDeleteActiveRepo={canDeleteActiveRepo}
        onSelectRepo={(repoId) => setActiveRepoId(repoId)}
        onSelectTab={(tab) => setActiveTab(tab)}
        onToggleCollapse={(collapsed) => setSidebarCollapsed(collapsed)}
        onStartDragResize={() => setIsDraggingSidebar(true)}
        onResetWidth={() => setSidebarWidth(DEFAULT_SIDEBAR_W)}
        onOpenAddRepo={() => setAddRepoOpen(true)}
        onDeleteRepo={() => void handleDeleteRepo()}
        onOpenTeamModal={() => {
          setTeamModalTab('members')
          setTeamModalOpen(true)
        }}
        onOpenAdminPanel={
          isServerMode && authStatus?.user?.role === 'admin'
            ? () => setAdminModalOpen(true)
            : undefined
        }
        onSignOut={async () => {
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
      />

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          activeRepo={activeRepo}
          activeRepoId={activeRepoId}
          loadingRepoData={loadingRepoData}
          agentStatus={agentStatus}
          pendingCommentCount={pendingCommentCount}
          dispatchingPending={dispatchingPending}
          focusMode={sidebarCollapsed && activeTab === 'write'}
          agentEditPolicy={agentEditPolicy}
          isServerMode={isServerMode}
          authStatus={authStatus}
          onlineUsers={onlineUsers}
          canCompile={canEditActiveRepo}
          compiling={compiling}
          compile={compile}
          showRightPdfPane={showRightPdfPane}
          texStatus={texStatus}
          runningAudit={runningAudit}
          onRefresh={() => {
            if (activeRepoId) void loadRepoWorkspace(activeRepoId)
            void loadRules()
            void loadAgentStatus(activeRepoId)
          }}
          onCopyWatchCommand={() => void handleCopyWatchCommand()}
          onDispatchPending={() => void handleDispatchPending()}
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
          onSilentPeekCollaborator={(file, line) => {
            setActiveTab('write')
            setWriteJumpTarget({
              file,
              line,
              nonce: Date.now(),
              silent: true,
            })
          }}
          onOpenTeamModal={() => {
            setTeamModalTab('members')
            setTeamModalOpen(true)
          }}
          onCompile={() => void handleCompile()}
          onOpenPdf={() => void handleOpenPdf()}
          onOpenTexSetup={() => setTexSetupOpen(true)}
          onTogglePdfPane={handleTogglePdfPane}
          onRunAudit={() => void handleRunAudit(false)}
          onOpenGitSync={() => setGitSyncModalOpen(true)}
          onOpenProjectSettings={() => setProjectSettingsOpen(true)}
          onCleanRecompile={() => void handleCompile({ clean: true })}
          onOpenHistory={() => setHistoryModalOpen(true)}
          onOpenExport={() => setExportModalOpen(true)}
          onOpenSummonReview={() => setSummonModalState({ open: true })}
        />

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
                bibFile={activeRepo?.bib_file}
                compile={compile}
                pdfPaneOpen={showRightPdfPane}
                serverMode={isServerMode}
                canEdit={canEditActiveRepo}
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
                canEdit={canEditActiveRepo}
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
                onJumpToWrite={(file, line) => {
                  setWriteJumpTarget({ file, line: line ?? 1, nonce: Date.now() })
                  setActiveTab('write')
                }}
                onOpenPr={(prId, issueId) => {
                  if (activeRepoId) void loadRepoWorkspace(activeRepoId)
                  setFocusPrId(prId)
                  setFocusIssueId(issueId ?? null)
                  setActiveTab('issues')
                }}
                onToast={pushToast}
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
                title={
                  lang === 'en'
                    ? 'Drag to resize (double-click to reset to 48%)'
                    : '拖动调整分屏比例（双击重置为 48%）'
                }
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

      {isServerMode && authStatus?.user?.role === 'admin' && (
        <AdminOpsModal
          open={adminModalOpen}
          currentUser={authStatus.user}
          onClose={() => setAdminModalOpen(false)}
          onSelectRepo={(rid) => {
            setActiveRepoId(rid)
            setActiveTab('overview')
          }}
          onReposChanged={() => void loadRepos()}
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
          <GitSyncModal
            open={gitSyncModalOpen}
            repoId={activeRepoId}
            repoName={activeRepo?.name}
            canEdit={canEditActiveRepo}
            canManageRemote={canDeleteActiveRepo}
            onClose={() => setGitSyncModalOpen(false)}
            onSynced={() => {
              setWorkspaceMutatedNonce((n) => n + 1)
              void loadRepoWorkspace(activeRepoId)
              setPdfNonce((n) => n + 1)
            }}
            onToast={pushToast}
          />

          <ProjectSettingsModal
            open={projectSettingsOpen}
            repo={activeRepo}
            canEdit={canEditActiveRepo}
            compiling={compiling}
            onClose={() => setProjectSettingsOpen(false)}
            onUpdated={(updated) => {
              setRepos((prev) => prev.map((r) => (r.id === updated.id ? updated : r)))
              if (activeRepoId) void loadRepoWorkspace(activeRepoId, { silent: true })
            }}
            onCleanRecompile={() => void handleCompile({ clean: true })}
            onToast={pushToast}
          />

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
