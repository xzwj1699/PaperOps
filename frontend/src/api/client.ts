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
  DismissByRuleResponse,
  DispatchPendingResponse,
  ExportPersonaResponse,
  FileContextResponse,
  ImportPersonaPayload,
  InverseSyncTexBoxResponse,
  InverseSyncTexResponse,
  Issue,
  IssueKind,
  IssueStatus,
  PaperRepo,
  PaperTemplate,
  PRProposal,
  RejectPRResponse,
  RepoFileContent,
  RepoFilesResponse,
  RepoOverview,
  RepoSearchResponse,
  RepoSymbolsResponse,
  ReviewComment,
  ReviewerPersona,
  ReviewRequest,
  ReviewRequestStatus,
  SaveFileResponse,
  SectionState,
  SectionStatus,
  StyleRule,
  TexStatus,
  UpdatePersonaPayload,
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })

  if (!res.ok) {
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

  compileRepo(repoId: string, engine?: string): Promise<CompileReport> {
    return request<CompileReport>(`/api/repos/${encodeURIComponent(repoId)}/compile`, {
      method: 'POST',
      body: engine ? JSON.stringify({ engine }) : undefined,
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

  applyPR(prId: string, option: string, force: boolean): Promise<{ pr: PRProposal }> {
    return request<{ pr: PRProposal }>(`/api/prs/${encodeURIComponent(prId)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ option, force }),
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
    radius = 10,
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
  ): Promise<InverseSyncTexResponse> {
    const params = new URLSearchParams({
      page: String(Math.max(1, Math.floor(page))),
      x: x.toFixed(2),
      y: y.toFixed(2),
    })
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
  ): Promise<InverseSyncTexBoxResponse> {
    const params = new URLSearchParams({
      page: String(Math.max(1, Math.floor(page))),
      x1: x1.toFixed(2),
      y1: y1.toFixed(2),
      x2: x2.toFixed(2),
      y2: y2.toFixed(2),
      radius: String(radius),
    })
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

  // Agent Status & Comment Threads
  getAgentStatus(repoId?: string | null): Promise<AgentStatus> {
    const qs = repoId ? `?repo_id=${encodeURIComponent(repoId)}` : ''
    return request<AgentStatus>(`/api/agent/status${qs}`)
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
}

export { ApiError }
