import type {
  AgentPromptRequest,
  AgentPromptResponse,
  AgentStatus,
  AppSettings,
  AuditResult,
  BatchApplyPRsResponse,
  BatchDismissPRsResponse,
  ChangeReceipt,
  CommentTargetType,
  CompileReport,
  CreateCommentPayload,
  CreateCommentResponse,
  CreateFileResponse,
  CreateFromTemplatePayload,
  CreateFromTemplateResponse,
  CreateIssuePayload,
  CreateIssueResponse,
  CreatePersonaPayload,
  CreateRepoPayload,
  CreateReviewRequestPayload,
  CreateReviewRequestResponse,
  CreateRulePayload,
  DeleteFileResponse,
  DismissByRuleResponse,
  DispatchPendingResponse,
  ExportPersonaResponse,
  ExportPreviewResponse,
  ExportZipPayload,
  PdfFormatCheckResponse,
  FileContextResponse,
  GitCommitDetailResponse,
  GitDiffResponse,
  GitHistoryResponse,
  GitInitResult,
  GitMilestoneResponse,
  GitRestoreResponse,
  ImportPersonaPayload,
  ImportRulePackPayload,
  ImportRulePackResponse,
  InverseSyncTexBoxResponse,
  InverseSyncTexResponse,
  Issue,
  IssueKind,
  IssueStatus,
  MkdirResponse,
  PaperRepo,
  PaperTemplate,
  PRProposal,
  RejectPRResponse,
  RenameFileResponse,
  RepoFileContent,
  RepoFilesResponse,
  RepoOutlineResponse,
  RepoOverview,
  RepoSearchResponse,
  RepoSymbolsResponse,
  ReviewComment,
  ReviewerPersona,
  ReviewRequest,
  ReviewRequestStatus,
  RulePresetPack,
  SaveFileResponse,
  SectionState,
  SectionStatus,
  StyleRule,
  TexStatus,
  UpdatePersonaPayload,
  UploadFilesResponse,
} from '../types'

class ApiError extends Error {
  status: number
  detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.status = status
    this.detail = detail
  }
}

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn
}

function notifyUnauthorizedIfNeeded(path: string, status: number): void {
  if (
    status === 401 &&
    unauthorizedHandler &&
    !path.startsWith('/api/auth/login') &&
    !path.startsWith('/api/auth/register') &&
    !path.startsWith('/api/auth/setup')
  ) {
    unauthorizedHandler()
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })

  if (!res.ok) {
    notifyUnauthorizedIfNeeded(path, res.status)
    let detail = `HTTP ${res.status}`
    try {
      const data = await res.json()
      if (typeof data?.detail === 'string') {
        detail = data.detail
      } else if (Array.isArray(data?.detail)) {
        detail = data.detail.map((d: { msg?: string }) => d.msg ?? JSON.stringify(d)).join('; ')
      } else if (data?.message) {
        detail = String(data.message)
      }
    } catch {
      const text = await res.text().catch(() => '')
      if (text) detail = text
    }
    throw new ApiError(res.status, detail)
  }

  if (res.status === 204) {
    return undefined as T
  }

  return res.json() as Promise<T>
}

export const api = {
  // Repos
  listRepos(): Promise<PaperRepo[]> {
    return request<PaperRepo[]>('/api/repos')
  },

  createRepo(payload: CreateRepoPayload): Promise<PaperRepo> {
    return request<PaperRepo>('/api/repos', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  updateRepoSettings(
    repoId: string,
    patch: {
      name?: string
      main_tex?: string
      bib_file?: string
      venue?: string
      compile_engine?: string
      advisor_authors?: string[]
    },
  ): Promise<PaperRepo> {
    return request<PaperRepo>(`/api/repos/${encodeURIComponent(repoId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deleteRepo(repoId: string): Promise<{ deleted?: boolean } | void> {
    return request(`/api/repos/${encodeURIComponent(repoId)}`, {
      method: 'DELETE',
    })
  },

  getOverview(repoId: string): Promise<RepoOverview> {
    return request<RepoOverview>(`/api/repos/${encodeURIComponent(repoId)}/overview`)
  },

  listRepoFiles(repoId: string): Promise<RepoFilesResponse> {
    return request<RepoFilesResponse>(`/api/repos/${encodeURIComponent(repoId)}/files`)
  },

  getRepoSymbols(repoId: string): Promise<RepoSymbolsResponse> {
    return request<RepoSymbolsResponse>(`/api/repos/${encodeURIComponent(repoId)}/symbols`)
  },

  searchRepo(
    repoId: string,
    q: string,
    opts?: { caseSensitive?: boolean; regex?: boolean; limit?: number },
  ): Promise<RepoSearchResponse> {
    const params = new URLSearchParams({ q })
    if (opts?.caseSensitive) params.set('case_sensitive', 'true')
    if (opts?.regex) params.set('regex', 'true')
    if (opts?.limit) params.set('limit', String(opts.limit))
    return request<RepoSearchResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/search?${params.toString()}`,
    )
  },

  getRepoFile(repoId: string, path: string): Promise<RepoFileContent> {
    const params = new URLSearchParams({ path })
    return request<RepoFileContent>(
      `/api/repos/${encodeURIComponent(repoId)}/file?${params.toString()}`,
    )
  },

  saveRepoFile(
    repoId: string,
    path: string,
    content: string,
    compileAfter = false,
  ): Promise<SaveFileResponse> {
    return request<SaveFileResponse>(`/api/repos/${encodeURIComponent(repoId)}/file`, {
      method: 'PUT',
      body: JSON.stringify({ path, content, compile_after: compileAfter }),
    })
  },

  createRepoFile(repoId: string, path: string, content = ''): Promise<CreateFileResponse> {
    return request<CreateFileResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/file/create`,
      {
        method: 'POST',
        body: JSON.stringify({ path, content }),
      },
    )
  },

  listTemplates(): Promise<PaperTemplate[]> {
    return request<PaperTemplate[]>('/api/templates')
  },

  createRepoFromTemplate(
    payload: CreateFromTemplatePayload,
  ): Promise<CreateFromTemplateResponse> {
    return request<CreateFromTemplateResponse>('/api/repos/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  // AI Deep Review Requests Queue
  createReviewRequest(
    repoId: string,
    payload: CreateReviewRequestPayload,
  ): Promise<CreateReviewRequestResponse> {
    return request<CreateReviewRequestResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/review-requests`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    )
  },

  listReviewRequests(repoId: string, status?: string): Promise<ReviewRequest[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : ''
    return request<ReviewRequest[]>(
      `/api/repos/${encodeURIComponent(repoId)}/review-requests${qs}`,
    )
  },

  updateReviewRequest(
    repoId: string,
    reqId: string,
    patch: { status?: ReviewRequestStatus; issues_created?: number },
  ): Promise<ReviewRequest> {
    return request<ReviewRequest>(
      `/api/repos/${encodeURIComponent(repoId)}/review-requests/${encodeURIComponent(reqId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    )
  },

  // Audit & Compile
  runAudit(repoId: string, checkDblp = false): Promise<AuditResult> {
    const qs = `?check_dblp=${checkDblp ? 'true' : 'false'}`
    return request<AuditResult>(`/api/repos/${encodeURIComponent(repoId)}/audit${qs}`, {
      method: 'POST',
    })
  },

  compileRepo(
    repoId: string,
    engineOrOpts?: string | { engine?: string; clean?: boolean; checkOnly?: boolean },
  ): Promise<CompileReport> {
    let bodyObj: Record<string, unknown> | undefined
    if (typeof engineOrOpts === 'string') {
      bodyObj = { engine: engineOrOpts }
    } else if (engineOrOpts) {
      bodyObj = {}
      if (engineOrOpts.engine) bodyObj.engine = engineOrOpts.engine
      if (engineOrOpts.clean) bodyObj.clean = true
      if (engineOrOpts.checkOnly) bodyObj.check_only = true
    }
    return request<CompileReport>(`/api/repos/${encodeURIComponent(repoId)}/compile`, {
      method: 'POST',
      body: bodyObj ? JSON.stringify(bodyObj) : undefined,
    })
  },

  // One-Click arXiv / DOI / DBLP Citation Lookup & BibTeX Insert
  searchCitations(
    repoId: string,
    q: string,
    limit = 8,
  ): Promise<import('../types').CitationSearchResponse> {
    const params = new URLSearchParams({ q, limit: String(limit) })
    return request(
      `/api/repos/${encodeURIComponent(repoId)}/citations/search?${params.toString()}`,
    )
  },

  insertCitation(
    repoId: string,
    payload: { bibtex: string; key?: string; bib_file?: string },
  ): Promise<import('../types').CitationInsertResponse> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/citations/insert`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  // One-Click Git latexdiff PDF
  getLatexdiffStatus(repoId: string): Promise<import('../types').LatexdiffStatusResponse> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/git/latexdiff/status`)
  },

  generateLatexdiff(
    repoId: string,
    baseCommit: string,
  ): Promise<import('../types').LatexdiffGenerateResponse> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/git/latexdiff`, {
      method: 'POST',
      body: JSON.stringify({ base_commit: baseCommit }),
    })
  },

  getTexStatus(): Promise<TexStatus> {
    return request<TexStatus>('/api/tex/status')
  },

  openPdf(repoId: string): Promise<{ opened: boolean; pdf_path?: string | null }> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/open-pdf`, {
      method: 'POST',
    })
  },

  // Issues
  listIssues(
    repoId: string,
    filters?: { source?: string; severity?: string; status?: string; kind?: IssueKind },
  ): Promise<Issue[]> {
    const params = new URLSearchParams()
    if (filters?.source && filters.source !== 'all') params.set('source', filters.source)
    if (filters?.severity && filters.severity !== 'all') params.set('severity', filters.severity)
    if (filters?.status && filters.status !== 'all') params.set('status', filters.status)
    if (filters?.kind) params.set('kind', filters.kind)
    const qs = params.toString() ? `?${params.toString()}` : ''
    return request<Issue[]>(`/api/repos/${encodeURIComponent(repoId)}/issues${qs}`)
  },

  async createIssue(repoId: string, payload: CreateIssuePayload): Promise<CreateIssueResponse> {
    const raw = await request<CreateIssueResponse | Issue>(
      `/api/repos/${encodeURIComponent(repoId)}/issues`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    )
    if (raw && typeof raw === 'object' && 'issue' in raw && raw.issue) {
      return raw as CreateIssueResponse
    }
    return { issue: raw as Issue, comment: null, watcher_connected: false }
  },

  dismissIssuesByRule(
    repoId: string,
    ruleId: string,
    disableRule = true,
  ): Promise<DismissByRuleResponse> {
    return request<DismissByRuleResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/issues/dismiss-by-rule`,
      {
        method: 'POST',
        body: JSON.stringify({ rule_id: ruleId, disable_rule: disableRule }),
      },
    )
  },

  updateIssueStatus(issueId: string, status: IssueStatus): Promise<Issue> {
    return request<Issue>(`/api/issues/${encodeURIComponent(issueId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    })
  },

  // PR Proposals
  listPRs(repoId: string): Promise<PRProposal[]> {
    return request<PRProposal[]>(`/api/repos/${encodeURIComponent(repoId)}/prs`)
  },

  applyPR(
    prId: string,
    option: string,
    force: boolean,
    overrideText?: string,
    overrideEdits?: string[],
  ): Promise<{ pr: PRProposal }> {
    const body: Record<string, unknown> = { option, force }
    if (overrideEdits !== undefined) {
      body.override_edits = overrideEdits
    } else if (overrideText !== undefined) {
      body.override_text = overrideText
    }
    return request<{ pr: PRProposal }>(`/api/prs/${encodeURIComponent(prId)}/apply`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  rejectPR(prId: string, reason: string, distillRule: boolean): Promise<RejectPRResponse> {
    return request<RejectPRResponse>(`/api/prs/${encodeURIComponent(prId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason, distill_rule: distillRule }),
    })
  },

  revertPR(prId: string): Promise<{ pr: PRProposal }> {
    return request<{ pr: PRProposal }>(`/api/prs/${encodeURIComponent(prId)}/revert`, {
      method: 'POST',
    })
  },

  batchApplyPRs(
    repoId: string,
    prIds: string[],
    option: 'plan_a' | 'plan_b' = 'plan_a',
    force = false,
  ): Promise<BatchApplyPRsResponse> {
    return request<BatchApplyPRsResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/prs/batch-apply`,
      {
        method: 'POST',
        body: JSON.stringify({ pr_ids: prIds, option, force }),
      },
    )
  },

  batchDismissPRs(
    repoId: string,
    prIds: string[],
    reason = '批量关闭',
  ): Promise<BatchDismissPRsResponse> {
    return request<BatchDismissPRsResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/prs/batch-dismiss`,
      {
        method: 'POST',
        body: JSON.stringify({ pr_ids: prIds, reason }),
      },
    )
  },

  // Change Receipts (Unified Applied History)
  listChanges(
    repoId: string,
    filters?: { issue_id?: string; status?: string },
  ): Promise<ChangeReceipt[]> {
    const params = new URLSearchParams()
    if (filters?.issue_id) params.set('issue_id', filters.issue_id)
    if (filters?.status) params.set('status', filters.status)
    const qs = params.toString() ? `?${params.toString()}` : ''
    return request<ChangeReceipt[]>(
      `/api/repos/${encodeURIComponent(repoId)}/changes${qs}`,
    )
  },

  revertChange(
    repoId: string,
    changeId: string,
  ): Promise<{ reverted: boolean; change: ChangeReceipt }> {
    return request<{ reverted: boolean; change: ChangeReceipt }>(
      `/api/repos/${encodeURIComponent(repoId)}/changes/${encodeURIComponent(changeId)}/revert`,
      {
        method: 'POST',
      },
    )
  },

  // Sections
  updateSectionStatus(repoId: string, file: string, status: SectionStatus): Promise<SectionState> {
    return request<SectionState>(`/api/repos/${encodeURIComponent(repoId)}/sections`, {
      method: 'PATCH',
      body: JSON.stringify({ file, status }),
    })
  },

  // Rules
  listRules(): Promise<StyleRule[]> {
    return request<StyleRule[]>('/api/rules')
  },

  createRule(payload: CreateRulePayload): Promise<StyleRule> {
    return request<StyleRule>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  updateRule(ruleId: string, patch: Partial<StyleRule>): Promise<StyleRule> {
    return request<StyleRule>(`/api/rules/${encodeURIComponent(ruleId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deleteRule(ruleId: string): Promise<void> {
    return request<void>(`/api/rules/${encodeURIComponent(ruleId)}`, {
      method: 'DELETE',
    })
  },

  async listRulePresets(): Promise<RulePresetPack[]> {
    const raw = await request<RulePresetPack[] | { presets?: RulePresetPack[] }>('/api/rules/presets')
    if (Array.isArray(raw)) return raw
    return Array.isArray(raw?.presets) ? raw.presets : []
  },

  importRulePack(payload: ImportRulePackPayload): Promise<ImportRulePackResponse> {
    return request<ImportRulePackResponse>('/api/rules/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  getRuleExportUrl(scope: 'all' | 'builtin' | 'personal' | 'advisor' | 'team' = 'all'): string {
    return `/api/rules/export?scope=${encodeURIComponent(scope)}`
  },

  // Reviewer Personas (Pluggable SKILL.md / Markdown)
  listPersonas(repoId?: string | null): Promise<ReviewerPersona[]> {
    const qs = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : ''
    return request<ReviewerPersona[]>(`/api/personas${qs}`)
  },

  createPersona(payload: CreatePersonaPayload): Promise<ReviewerPersona> {
    return request<ReviewerPersona>('/api/personas', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  importPersona(payload: ImportPersonaPayload): Promise<ReviewerPersona> {
    return request<ReviewerPersona>('/api/personas/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  updatePersona(personaId: string, patch: UpdatePersonaPayload): Promise<ReviewerPersona> {
    return request<ReviewerPersona>(`/api/personas/${encodeURIComponent(personaId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deletePersona(personaId: string): Promise<void> {
    return request<void>(`/api/personas/${encodeURIComponent(personaId)}`, {
      method: 'DELETE',
    })
  },

  exportPersona(personaId: string): Promise<ExportPersonaResponse> {
    return request<ExportPersonaResponse>(
      `/api/personas/${encodeURIComponent(personaId)}/export`,
    )
  },

  // Agent Prompt
  generateAgentPrompt(payload: AgentPromptRequest): Promise<AgentPromptResponse> {
    return request<AgentPromptResponse>('/api/agent/prompt', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  // File Context & PDF page estimate
  getFileContext(
    repoId: string,
    file: string,
    lineStart: number,
    lineEnd: number,
    radius = 4,
  ): Promise<FileContextResponse> {
    const params = new URLSearchParams({
      file,
      line_start: String(Math.max(1, lineStart)),
      line_end: String(Math.max(1, lineEnd)),
      radius: String(radius),
    })
    return request<FileContextResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/context?${params.toString()}`,
    )
  },

  pdfUrl(repoId: string, nonce: number, page: number): string {
    return `/api/repos/${encodeURIComponent(repoId)}/pdf?v=${nonce}#page=${Math.max(1, page)}&view=FitH&navpanes=0`
  },

  pdfRawUrl(repoId: string, nonce: number): string {
    return `/api/repos/${encodeURIComponent(repoId)}/pdf?v=${nonce}`
  },

  inverseSyncTex(
    repoId: string,
    page: number,
    x: number,
    y: number,
    selectedText?: string,
  ): Promise<InverseSyncTexResponse> {
    const params = new URLSearchParams({
      page: String(Math.max(1, Math.floor(page))),
      x: x.toFixed(2),
      y: y.toFixed(2),
    })
    const trimmed = selectedText?.trim()
    if (trimmed) {
      params.set('selected_text', trimmed.slice(0, 600))
    }
    return request<InverseSyncTexResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/synctex/inverse?${params.toString()}`,
    )
  },

  inverseSyncTexBox(
    repoId: string,
    page: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    radius = 6,
    selectedText?: string,
  ): Promise<InverseSyncTexBoxResponse> {
    const params = new URLSearchParams({
      page: String(Math.max(1, Math.floor(page))),
      x1: x1.toFixed(2),
      y1: y1.toFixed(2),
      x2: x2.toFixed(2),
      y2: y2.toFixed(2),
      radius: String(radius),
    })
    const trimmed = selectedText?.trim()
    if (trimmed) {
      params.set('selected_text', trimmed.slice(0, 600))
    }
    return request<InverseSyncTexBoxResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/synctex/inverse-box?${params.toString()}`,
    )
  },

  // Settings (Bilingual UI & Review Language)
  getSettings(): Promise<AppSettings> {
    return request<AppSettings>('/api/settings')
  },

  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    return request<AppSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  // Agent Status, Participants & Comment Threads
  getAgentStatus(repoId?: string | null): Promise<AgentStatus> {
    const qs = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : ''
    return request<AgentStatus>(`/api/agent/status${qs}`)
  },

  async listParticipants(repoId: string): Promise<import('../types').ParticipantInfo[]> {
    return request<import('../types').ParticipantInfo[]>(
      `/api/repos/${encodeURIComponent(repoId)}/participants`,
    )
  },

  // Multiplayer Server Mode Auth, Invites, Members, Tokens & Safe Repo Import
  getAuthStatus(): Promise<import('../types').AuthStatusResponse> {
    return request<import('../types').AuthStatusResponse>('/api/auth/status')
  },

  setupAdmin(payload: {
    handle: string
    display_name: string
    password: string
  }): Promise<{ user: import('../types').AuthUser; token: string }> {
    return request('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  login(payload: {
    handle: string
    password: string
  }): Promise<{ user: import('../types').AuthUser; token: string }> {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  logout(): Promise<{ ok: boolean }> {
    return request('/api/auth/logout', { method: 'POST' })
  },

  inspectInvite(code: string): Promise<import('../types').InviteInfo> {
    return request(`/api/auth/invites/${encodeURIComponent(code)}`)
  },

  registerWithInvite(payload: {
    invite_code: string
    handle: string
    display_name: string
    password: string
  }): Promise<{
    user: import('../types').AuthUser
    token: string
    joined_repo_id?: string | null
  }> {
    return request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  acceptInvite(code: string): Promise<{ ok: boolean; repo_id?: string | null; role: string }> {
    return request(`/api/auth/invites/${encodeURIComponent(code)}/accept`, {
      method: 'POST',
    })
  },

  listTokens(): Promise<import('../types').PersonalToken[]> {
    return request('/api/auth/tokens')
  },

  createToken(label: string): Promise<import('../types').PersonalToken> {
    return request('/api/auth/tokens', {
      method: 'POST',
      body: JSON.stringify({ label }),
    })
  },

  deleteToken(tokenId: string): Promise<{ deleted: boolean }> {
    return request(`/api/auth/tokens/${encodeURIComponent(tokenId)}`, {
      method: 'DELETE',
    })
  },

  listRepoMembers(repoId: string): Promise<import('../types').RepoMember[]> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/members`)
  },

  updateRepoMember(
    repoId: string,
    userId: string,
    role: import('../types').RepoMemberRole,
  ): Promise<{ ok: boolean }> {
    return request(
      `/api/repos/${encodeURIComponent(repoId)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      },
    )
  },

  removeRepoMember(repoId: string, userId: string): Promise<{ deleted: boolean }> {
    return request(
      `/api/repos/${encodeURIComponent(repoId)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
      },
    )
  },

  listRepoInvites(repoId: string): Promise<import('../types').InviteInfo[]> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/invites`)
  },

  createRepoInvite(
    repoId: string,
    payload: {
      project_role: import('../types').RepoMemberRole
      max_uses?: number
      expires_hours?: number
    },
  ): Promise<import('../types').InviteInfo> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/invites`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  revokeInvite(code: string): Promise<{ revoked: boolean }> {
    return request(`/api/auth/invites/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    })
  },

  async importRepoZip(
    file: File,
    name: string,
    venue: string,
  ): Promise<{ repo: PaperRepo; files_extracted: number }> {
    const form = new FormData()
    form.append('file', file)
    form.append('name', name)
    form.append('venue', venue)
    const res = await fetch('/api/repos/import-zip', {
      method: 'POST',
      body: form,
    })
    if (!res.ok) {
      notifyUnauthorizedIfNeeded('/api/repos/import-zip', res.status)
      let detail = `HTTP ${res.status}`
      try {
        const body = await res.json()
        if (body?.detail) detail = String(body.detail)
      } catch {
        // ignore
      }
      throw new ApiError(res.status, detail)
    }
    return res.json()
  },

  cloneRepo(payload: {
    name: string
    git_url: string
    venue: string
    branch?: string
    git_token?: string
    directory?: string
  }): Promise<{ repo: PaperRepo; provider?: string }> {
    return request('/api/repos/clone', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  // Overleaf / GitHub Bidirectional Git Sync
  getGitSyncStatus(
    repoId: string,
    fetch = false,
  ): Promise<import('../types').GitSyncStatusResponse> {
    const qs = fetch ? '?fetch=true' : ''
    return request(`/api/repos/${encodeURIComponent(repoId)}/git/sync/status${qs}`)
  },

  configureGitSyncRemote(
    repoId: string,
    payload: {
      remote_url: string
      branch?: string
      git_token?: string
      username?: string
    },
  ): Promise<import('../types').GitSyncStatusResponse> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/git/sync/remote`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
  },

  clearGitSyncRemote(repoId: string): Promise<{ deleted: boolean }> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/git/sync/remote`, {
      method: 'DELETE',
    })
  },

  pullGitSync(repoId: string): Promise<import('../types').GitSyncPullResponse> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/git/sync/pull`, {
      method: 'POST',
    })
  },

  pushGitSync(
    repoId: string,
    commitMessage = '',
  ): Promise<import('../types').GitSyncPushResponse> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/git/sync/push`, {
      method: 'POST',
      body: JSON.stringify({ commit_message: commitMessage }),
    })
  },

  // Server Admin Operations Panel
  getAdminOverview(): Promise<import('../types').AdminOverviewResponse> {
    return request('/api/admin/overview')
  },

  adminUpdateUser(
    userId: string,
    payload: { role?: 'admin' | 'member'; reset_password?: string },
  ): Promise<{ user: import('../types').AuthUser; password_reset: boolean }> {
    return request(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  },

  adminDeleteUser(userId: string): Promise<{ deleted: boolean; user_id: string }> {
    return request(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    })
  },

  adminCreateServerInvite(payload?: {
    max_uses?: number
    expires_hours?: number
  }): Promise<import('../types').InviteInfo> {
    return request('/api/admin/invites', {
      method: 'POST',
      body: JSON.stringify(payload ?? { max_uses: 10, expires_hours: 168 }),
    })
  },

  listComments(
    repoId: string,
    filters?: { target_type?: CommentTargetType; target_id?: string; status?: string },
  ): Promise<ReviewComment[]> {
    const params = new URLSearchParams()
    if (filters?.target_type) params.set('target_type', filters.target_type)
    if (filters?.target_id) params.set('target_id', filters.target_id)
    if (filters?.status) params.set('status', filters.status)
    const qs = params.toString() ? `?${params.toString()}` : ''
    return request<ReviewComment[]>(
      `/api/repos/${encodeURIComponent(repoId)}/comments${qs}`,
    )
  },

  createComment(
    repoId: string,
    payload: CreateCommentPayload,
  ): Promise<CreateCommentResponse> {
    return request<CreateCommentResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/comments`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    )
  },

  updateComment(
    repoId: string,
    commentId: string,
    patch: { status?: string; linked_pr_id?: string | null; body?: string },
  ): Promise<ReviewComment> {
    return request<ReviewComment>(
      `/api/repos/${encodeURIComponent(repoId)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    )
  },

  deleteComment(repoId: string, commentId: string): Promise<void> {
    return request<void>(
      `/api/repos/${encodeURIComponent(repoId)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: 'DELETE',
      },
    )
  },

  dispatchPendingComments(repoId: string, model = 'pro'): Promise<DispatchPendingResponse> {
    return request<DispatchPendingResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/comments/dispatch-pending`,
      {
        method: 'POST',
        body: JSON.stringify({ model }),
      },
    )
  },

  // Tier 2: Document Outline
  getRepoOutline(repoId: string): Promise<RepoOutlineResponse> {
    return request<RepoOutlineResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/outline`,
    )
  },

  // Tier 2: Image & Asset Management
  async uploadRepoFiles(
    repoId: string,
    files: File[],
    directory = '',
    overwrite = false,
  ): Promise<UploadFilesResponse> {
    const form = new FormData()
    for (const f of files) {
      form.append('files', f)
    }
    if (directory) form.append('directory', directory)
    form.append('overwrite', overwrite ? 'true' : 'false')

    const res = await fetch(
      `/api/repos/${encodeURIComponent(repoId)}/files/upload`,
      {
        method: 'POST',
        body: form,
      },
    )
    if (!res.ok) {
      notifyUnauthorizedIfNeeded(`/api/repos/${repoId}/files/upload`, res.status)
      let detail = `HTTP ${res.status}`
      try {
        const data = await res.json()
        if (typeof data?.detail === 'string') {
          detail = data.detail
        } else if (data?.detail) {
          detail = JSON.stringify(data.detail)
        }
      } catch {
        // fallback to status code
      }
      throw new ApiError(res.status, detail)
    }
    return (await res.json()) as UploadFilesResponse
  },

  renameRepoFile(
    repoId: string,
    oldPath: string,
    newPath: string,
    updateReferences = true,
  ): Promise<RenameFileResponse> {
    return request<RenameFileResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/files/rename`,
      {
        method: 'POST',
        body: JSON.stringify({
          old_path: oldPath,
          new_path: newPath,
          update_references: updateReferences,
        }),
      },
    )
  },

  deleteRepoFile(repoId: string, path: string, recursive = false): Promise<DeleteFileResponse> {
    const params = new URLSearchParams({ path })
    if (recursive) params.set('recursive', 'true')
    return request<DeleteFileResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/files?${params.toString()}`,
      { method: 'DELETE' },
    )
  },

  mkdirRepo(repoId: string, path: string): Promise<MkdirResponse> {
    return request<MkdirResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/files/mkdir`,
      {
        method: 'POST',
        body: JSON.stringify({ path }),
      },
    )
  },

  // Tier 2: Visual Git History Timeline & Milestones
  getGitHistory(repoId: string, limit = 40): Promise<GitHistoryResponse> {
    const qs = new URLSearchParams({ limit: String(limit) }).toString()
    return request<GitHistoryResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/git/history?${qs}`,
    )
  },

  getGitCommit(repoId: string, commitHash: string): Promise<GitCommitDetailResponse> {
    return request<GitCommitDetailResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/git/commit/${encodeURIComponent(commitHash)}`,
    )
  },

  getGitDiff(
    repoId: string,
    commitHash: string,
    path: string,
    compareTo: 'parent' | 'working' = 'parent',
  ): Promise<GitDiffResponse> {
    const qs = new URLSearchParams({
      commit: commitHash,
      path,
      compare_to: compareTo,
    }).toString()
    return request<GitDiffResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/git/diff?${qs}`,
    )
  },

  restoreGitFile(
    repoId: string,
    commit: string,
    path: string,
  ): Promise<GitRestoreResponse> {
    return request<GitRestoreResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/git/restore`,
      {
        method: 'POST',
        body: JSON.stringify({ commit, path }),
      },
    )
  },

  createGitMilestone(
    repoId: string,
    message: string,
    tag?: string | null,
  ): Promise<GitMilestoneResponse> {
    return request<GitMilestoneResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/git/milestone`,
      {
        method: 'POST',
        body: JSON.stringify({
          message,
          tag: tag && tag.trim() ? tag.trim() : null,
        }),
      },
    )
  },

  initGitRepo(
    repoId: string,
    opts?: { initial_message?: string; write_gitignore?: boolean },
  ): Promise<GitInitResult> {
    return request<GitInitResult>(
      `/api/repos/${encodeURIComponent(repoId)}/git/init`,
      {
        method: 'POST',
        body: JSON.stringify({
          initial_message: opts?.initial_message,
          write_gitignore: opts?.write_gitignore ?? true,
        }),
      },
    )
  },

  // Tier 2: Clean Submission / arXiv Zip Export
  getExportPreview(
    repoId: string,
    opts?: { stripComments?: boolean; includeBbl?: boolean },
  ): Promise<ExportPreviewResponse> {
    const qs = new URLSearchParams({
      strip_comments: opts?.stripComments ? 'true' : 'false',
      include_bbl: opts?.includeBbl === false ? 'false' : 'true',
    }).toString()
    return request<ExportPreviewResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/export/preview?${qs}`,
    )
  },

  async downloadExportZip(
    repoId: string,
    payload: ExportZipPayload,
  ): Promise<{ blob: Blob; filename: string }> {
    const res = await fetch(
      `/api/repos/${encodeURIComponent(repoId)}/export/zip`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    )
    if (!res.ok) {
      notifyUnauthorizedIfNeeded(`/api/repos/${repoId}/export/zip`, res.status)
      let detail = `HTTP ${res.status}`
      try {
        const data = await res.json()
        if (typeof data?.detail === 'string') {
          detail = data.detail
        } else if (data?.detail) {
          detail = JSON.stringify(data.detail)
        }
      } catch {
        // ignore
      }
      throw new ApiError(res.status, detail)
    }
    const cd = res.headers.get('content-disposition') ?? ''
    const match = cd.match(/filename="?([^";]+)"?/i)
    const filename = match?.[1] ?? 'paper-submission.zip'
    const blob = await res.blob()
    return { blob, filename }
  },

  // Local HotCRP/banal-grade PDF format checker
  getPdfFormatCheck(
    repoId: string,
    opts?: { preset?: string; bodyPageLimit?: number | null },
  ): Promise<PdfFormatCheckResponse> {
    const params = new URLSearchParams()
    if (opts?.preset) params.set('preset', opts.preset)
    if (opts?.bodyPageLimit != null && opts.bodyPageLimit > 0) {
      params.set('body_page_limit', String(opts.bodyPageLimit))
    }
    const qs = params.toString()
    return request<PdfFormatCheckResponse>(
      `/api/repos/${encodeURIComponent(repoId)}/format-check${qs ? `?${qs}` : ''}`,
    )
  },

  // ExperimentOps (Phase 1): Cross-section numbers & raw-data lineage
  getExperimentsOverview(
    repoId: string,
  ): Promise<import('../types').ExperimentsOverviewResponse> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/experiments/overview`)
  },

  createExperimentBinding(
    repoId: string,
    payload: {
      label: string
      data_file: string
      selector: string
      format_spec?: string
      target_file?: string
      target_line?: number
    },
  ): Promise<import('../types').DataBindingItem> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/experiments/bindings`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  deleteExperimentBinding(
    repoId: string,
    bindingId: string,
  ): Promise<{ deleted: boolean; binding_id: string }> {
    return request(
      `/api/repos/${encodeURIComponent(repoId)}/experiments/bindings/${encodeURIComponent(bindingId)}`,
      { method: 'DELETE' },
    )
  },

  createBindingSyncPr(
    repoId: string,
    bindingId: string,
  ): Promise<{ issue: Issue; pr: PRProposal; updated_lines: number }> {
    return request(
      `/api/repos/${encodeURIComponent(repoId)}/experiments/bindings/${encodeURIComponent(bindingId)}/sync-pr`,
      { method: 'POST' },
    )
  },

  acknowledgeBindingUpdate(
    repoId: string,
    bindingId: string,
  ): Promise<import('../types').DataBindingItem> {
    return request(
      `/api/repos/${encodeURIComponent(repoId)}/experiments/bindings/${encodeURIComponent(bindingId)}/ack`,
      { method: 'POST' },
    )
  },

  // Live LaTeX-aware English prose & typo check
  getProseCheck(
    repoId: string,
    path?: string,
  ): Promise<import('../types').ProseCheckResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : ''
    return request(`/api/repos/${encodeURIComponent(repoId)}/prose-check${qs}`)
  },

  // Zero-login read-only share links
  listShareLinks(repoId: string): Promise<import('../types').ShareLinkInfo[]> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/share-links`)
  },

  createShareLink(
    repoId: string,
    payload?: { label?: string; allow_comments?: boolean; expires_days?: number },
  ): Promise<import('../types').ShareLinkInfo> {
    return request(`/api/repos/${encodeURIComponent(repoId)}/share-links`, {
      method: 'POST',
      body: JSON.stringify(payload ?? { allow_comments: true, expires_days: 30 }),
    })
  },

  revokeShareLink(
    repoId: string,
    linkId: string,
  ): Promise<{ revoked: boolean; link_id: string }> {
    return request(
      `/api/repos/${encodeURIComponent(repoId)}/share-links/${encodeURIComponent(linkId)}`,
      { method: 'DELETE' },
    )
  },

  getPublicShareInfo(
    token: string,
  ): Promise<import('../types').PublicShareInfoResponse> {
    return request(`/api/share/${encodeURIComponent(token)}`)
  },

  postPublicShareComment(
    token: string,
    payload: { guest_name: string; body: string; page?: number | null; section?: string },
  ): Promise<{ id: string; comment_id: string; title: string; body: string; author_name: string; created_at: string }> {
    return request(`/api/share/${encodeURIComponent(token)}/comments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },
}

export { ApiError }
