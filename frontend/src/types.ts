export type IssueSource =
  | 'audit'
  | 'advisor'
  | 'pc'
  | 'de_ai'
  | 'bib'
  | 'anon'
  | 'user'
  | 'external'
export type IssueKind = 'thread' | 'check'
export type IssueSeverity = 'critical' | 'major' | 'minor' | 'style'
export type IssueStatus = 'open' | 'pr_ready' | 'resolved' | 'rejected' | 'dismissed'
export type PRStatus = 'open' | 'applied' | 'rejected' | 'reverted'
export type SectionStatus = 'unreviewed' | 'in_progress' | 'verified'
export type RuleScope = 'builtin' | 'personal' | 'advisor'
export type RuleCategory =
  | 'banned_term'
  | 'punctuation'
  | 'structure'
  | 'claim'
  | 'figure'
  | 'custom'

export type NavTab = 'overview' | 'write' | 'issues' | 'bib-anon' | 'rules'

export interface PaperRepo {
  id: string
  name: string
  path: string
  main_tex: string
  bib_file: string
  venue: string
  compile_engine?: string
  advisor_authors: string[]
  base_ref?: string | null
  repo_role?: 'owner' | 'editor' | 'commenter' | null
  created_at: string
}

export interface CreateRepoPayload {
  name: string
  path: string
  main_tex: string
  bib_file: string
  venue: string
  advisor_authors: string[]
  base_ref?: string | null
}

export interface Issue {
  id: string
  repo_id: string
  file: string
  line_start: number
  line_end: number
  source: IssueSource
  kind?: IssueKind
  severity: IssueSeverity
  rule_id: string
  title: string
  rationale: string
  snippet: string
  status: IssueStatus
  change_count?: number
  created_at: string
}

export type ChangeReceiptStatus = 'applied' | 'reverted'

export interface ChangeReceipt {
  id: string
  repo_id: string
  issue_id?: string | null
  pr_id?: string | null
  author: 'agent' | 'user' | string
  summary: string
  files_changed: string[]
  before_images: string[]
  after_images: string[]
  diff_text?: string | null
  status: ChangeReceiptStatus
  can_revert?: boolean
  created_at: string
}

export interface CreateIssuePayload {
  file?: string
  file_path?: string
  line_start?: number
  line_end?: number
  source?: IssueSource
  severity?: IssueSeverity
  rule_id?: string
  title?: string
  rationale?: string
  snippet?: string
  initial_comment?: string
  comment_kind?: CommentKind
  trigger_agent?: boolean
  mentions?: string[]
}

export interface CreateIssueResponse {
  issue: Issue
  comment?: ReviewComment | null
  watcher_connected?: boolean
}

export interface DismissByRuleResponse {
  dismissed_count: number
  rule_disabled: boolean
  rule_id: string
}

export type AgentEditPolicy = 'review_first' | 'assisted_auto'

export interface AppSettings {
  ui_language: 'zh' | 'en'
  review_language: 'zh' | 'en'
  agent_edit_policy?: AgentEditPolicy
}

export interface PREditHunk {
  file: string
  line_start: number
  line_end: number
  original_text: string
  proposed_text: string
  unified_diff: string
}

export interface PROption {
  label: 'A' | 'B' | string
  title: string
  summary: string
  original_text: string
  proposed_text: string
  unified_diff: string
  edits?: PREditHunk[]
}

export interface PRProposal {
  id: string
  repo_id: string
  issue_id?: string | null
  file: string
  line_start: number
  line_end: number
  author_persona: string
  options: PROption[]
  selected_option: 'A' | 'B' | string
  protected_lines_hit: number
  protected_ratio: number
  guard_blocked: boolean
  status: PRStatus
  reject_reason?: string | null
  backup_snapshot?: string | null
  overlapping_pr_ids?: string[]
  created_at: string
}

export interface BatchApplyPRsResponse {
  applied: string[]
  skipped: Array<{ pr_id: string; reason: string }>
  errors: Array<{ pr_id: string; detail: string }>
}

export interface BatchDismissPRsResponse {
  dismissed: string[]
}

export interface SectionState {
  repo_id: string
  file: string
  title: string
  status: SectionStatus
  open_issues: number
  updated_at?: string
}

export interface StyleRule {
  id: string
  scope: RuleScope
  category: RuleCategory
  pattern: string
  description: string
  severity: IssueSeverity
  enabled: boolean
  source_note?: string
}

export interface CreateRulePayload {
  id?: string
  scope: RuleScope
  category: RuleCategory
  pattern: string
  description: string
  severity: IssueSeverity
  enabled?: boolean
  source_note?: string
}

export interface RulePackRulePreview {
  id: string
  category: RuleCategory
  pattern: string
  description: string
  severity: IssueSeverity
  enabled?: boolean
}

export interface RulePresetPack {
  id: string
  name: string
  name_zh?: string
  description: string
  description_zh?: string
  rule_count: number
  rules: RulePackRulePreview[]
}

export interface ImportRulePackPayload {
  preset_id?: string
  yaml_text?: string
  scope?: 'personal' | 'advisor' | 'team'
}

export interface ImportRulePackResponse {
  imported: number
  skipped: number
  scope: string
  rules: StyleRule[]
}

export interface TexStatus {
  available: boolean
  preferred_engine: string
  tinytex_detected: boolean
  docker_available: boolean
  engines: Record<string, string | null>
  install_hints?: string[]
}

export interface CompileDiagnostic {
  severity: 'error' | 'warning'
  kind: 'latex_error' | 'overfull' | 'undef_ref' | 'undef_cite' | 'warning' | string
  file?: string | null
  line?: number | null
  message: string
}

export interface CompileReport {
  repo_id?: string
  ok: boolean
  engine: string
  pdf_path?: string | null
  pages?: number | null
  overfull_count: number
  overfull_lines: string[]
  warnings_count: number
  log_tail: string
  compiled_at: string
  missing_compiler?: boolean
  error_code?: string | null
  engine_used?: string | null
  tex_status?: TexStatus | null
  diagnostics?: CompileDiagnostic[]
}

export interface OverviewStats {
  open_issues: number
  critical_issues: number
  open_prs: number
  applied_prs: number
  verified_sections: number
  total_sections: number
  bib_issues?: number
  anon_issues?: number
}

export interface RepoOverview {
  repo: PaperRepo
  stats: OverviewStats
  sections: SectionState[]
  last_compile: CompileReport | null
  bib_issues_count?: number
  anon_issues_count?: number
}

export interface AuditResult {
  created: number
  total_open: number
}

export interface RejectPRResponse {
  pr: PRProposal
  proposed_rule?: StyleRule | null
}

export interface AgentPromptRequest {
  repo_id: string
  mode: 'review' | 'pr'
  personas: string[]
  section_file?: string
  issue_ids?: string[]
}

export interface AgentPromptResponse {
  prompt: string
}

export interface ContextLine {
  num: number
  text: string
  highlight: boolean
}

export interface HighlightBox {
  page: number
  x: number
  y: number
  width: number
  height: number
}

export interface FileContextResponse {
  file: string
  line_start: number
  line_end: number
  lines: ContextLine[]
  estimated_page: number | null
  section_title: string | null
  pdf_available: boolean
  highlight_boxes?: HighlightBox[]
}

export interface InverseSyncTexResponse {
  found: boolean
  file: string | null
  line: number | null
  snippet: string | null
  section_title: string | null
  context_lines: ContextLine[]
  box: HighlightBox | null
  synctex_available?: boolean
  matched_by?: 'synctex' | 'text_fallback' | null
  reason?: 'no_synctex' | 'outside_repo' | null
}

export interface InverseSyncTexBoxResponse {
  found: boolean
  file: string | null
  line_start: number | null
  line_end: number | null
  snippet: string | null
  section_title: string | null
  context_lines: ContextLine[]
  box: HighlightBox | null
  synctex_available?: boolean
  matched_by?: 'synctex' | 'text_fallback' | null
  reason?: 'no_synctex' | 'outside_repo' | null
}

export type CommentTargetType = 'issue' | 'pr'
export type CommentAuthor = 'user' | 'agent' | 'advisor'
export type CommentKind = 'comment' | 'reply' | 'request_pr' | 'request_changes' | 'decision'
export type CommentStatus = 'open' | 'pending' | 'answered'

export interface ParticipantInfo {
  id: string
  handle: string
  name: string
  kind: 'human' | 'agent'
  role?: string
  state: WatcherState
  repo_id?: string
}

export type RepoMemberRole = 'owner' | 'editor' | 'commenter'

export interface AuthUser {
  id: string
  handle: string
  display_name: string
  role: 'admin' | 'member'
  color: string
  created_at: string
}

export interface AuthStatusResponse {
  server_mode: boolean
  needs_setup: boolean
  authenticated: boolean
  user: AuthUser | null
  workspace_root_locked: boolean
}

export interface InviteInfo {
  valid?: boolean
  code: string
  repo_id?: string | null
  repo_name?: string | null
  project_role: RepoMemberRole
  max_uses?: number
  uses_count?: number
  expires_at?: string | null
  created_at?: string
}

export interface PersonalToken {
  id: string
  user_id: string
  kind: string
  label: string
  created_at: string
  expires_at?: string | null
  last_used_at?: string | null
  token?: string
}

export interface RepoMember {
  id: string
  handle: string
  display_name: string
  system_role: 'admin' | 'member'
  color: string
  repo_role: RepoMemberRole
  added_at: string
}

export interface OnlineUser {
  id: string
  handle: string
  name: string
  color: string
  active_file?: string | null
  active_tab?: string | null
  active_line?: number | null
}

export interface ReviewComment {
  id: string
  repo_id: string
  target_type: CommentTargetType
  target_id: string
  author: CommentAuthor
  author_id?: string | null
  author_name?: string | null
  mentions?: string[]
  kind: CommentKind
  body: string
  status: CommentStatus
  linked_pr_id?: string | null
  conversation_id?: string | null
  created_at: string
}

export type WatcherState = 'listening' | 'working' | 'offline'

export interface AgentStatus {
  watcher_connected: boolean
  watcher_state: WatcherState
  active_agents?: ParticipantInfo[]
  antigravity_connected: boolean
  llm_configured: boolean
  mode: 'watcher' | 'llm' | 'manual' | 'antigravity'
  review_language?: 'zh' | 'en'
  agent_edit_policy?: AgentEditPolicy
  workspace_fingerprint?: string | null
}

export interface CreateCommentPayload {
  target_type: CommentTargetType
  target_id: string
  body: string
  kind?: CommentKind
  author?: CommentAuthor
  author_id?: string | null
  author_name?: string | null
  mentions?: string[]
  trigger_agent?: boolean
  model?: string
}

export interface CreateCommentResponse {
  comment: ReviewComment
  dispatched: boolean
  mode: 'watcher' | 'antigravity' | 'llm' | 'manual' | string
  watcher_connected?: boolean
  conversation_id?: string | null
  fallback_prompt?: string | null
}

export interface DispatchPendingResponse {
  dispatched: boolean
  count?: number
  dispatched_count?: number
  mode?: string
  conversation_id?: string | null
  fallback_prompt?: string | null
}

export interface CommentCountSummary {
  total: number
  pending: number
}

export interface RepoFilesResponse {
  tex_files: string[]
  bib_files: string[]
  other_files?: string[]
  figure_files?: string[]
  dirs?: string[]
}

export interface RepoFileContent {
  path: string
  content: string
  size: number
  mtime: number
  line_count: number
  sha256: string
}

export interface SaveFileResponse {
  saved: boolean
  path: string
  line_count: number
  sha256: string
  compile_report?: CompileReport | null
}

export interface CreateFileResponse {
  created: boolean
  path: string
  line_count: number
  sha256: string
}

export interface PaperTemplate {
  id: string
  name: string
  name_zh: string
  venue: string
  description: string
  description_zh: string
  files: string[]
}

export interface CreateFromTemplatePayload {
  name: string
  directory: string
  template: string
  venue?: string
  title?: string
  init_git: boolean
  compile_initial: boolean
}

export interface CreateFromTemplateResponse {
  repo: PaperRepo
  files_created: string[]
  git_initialized: boolean
  compile_report?: CompileReport | null
}

export interface WriteJumpTarget {
  file: string
  line: number
  nonce: number
  silent?: boolean
}

export interface CitationSymbol {
  key: string
  title: string
  author: string
  year: string
  file: string
  line: number
}

export interface LabelSymbol {
  key: string
  kind: string
  file: string
  line: number
  context: string
}

export interface MacroSymbol {
  name: string
  file: string
  line: number
}

export interface RepoSymbolsResponse {
  citations: CitationSymbol[]
  labels: LabelSymbol[]
  figures: string[]
  macros: MacroSymbol[]
}

export interface SearchMatch {
  line: number
  column: number
  length: number
  text: string
}

export interface SearchFileResult {
  file: string
  matches: SearchMatch[]
}

export interface RepoSearchResponse {
  query: string
  total_matches: number
  truncated: boolean
  files: SearchFileResult[]
}

export type PersonaSourceTag = 'advisor' | 'pc' | 'de_ai' | 'external'
export type PersonaScope = 'builtin' | 'personal' | 'repo'

export interface ReviewerPersona {
  id: string
  name: string
  name_zh: string
  description: string
  description_zh: string
  source_tag: PersonaSourceTag
  color: string
  scope: PersonaScope
  enabled: boolean
  prompt: string
  origin: string
}

export interface CreatePersonaPayload {
  name: string
  name_zh?: string
  description?: string
  description_zh?: string
  source_tag?: PersonaSourceTag
  color?: string
  prompt: string
  scope?: PersonaScope
  repo_id?: string | null
  origin?: string
}

export interface UpdatePersonaPayload {
  name?: string
  name_zh?: string
  description?: string
  description_zh?: string
  source_tag?: PersonaSourceTag
  color?: string
  prompt?: string
  enabled?: boolean
}

export interface ImportPersonaPayload {
  content: string
  filename?: string
  scope?: PersonaScope
  repo_id?: string | null
}

export interface ExportPersonaResponse {
  filename: string
  content: string
}

export type ReviewRequestStatus = 'pending' | 'completed' | 'cancelled'

export interface ReviewRequest {
  id: string
  repo_id: string
  scope: string
  personas: string[]
  focus_note: string
  status: ReviewRequestStatus
  issues_created: number
  created_at: string
  completed_at?: string | null
}

export interface CreateReviewRequestPayload {
  scope: string
  personas: string[]
  focus_note?: string
}

export interface CreateReviewRequestResponse {
  request: ReviewRequest
  watcher_connected: boolean
  fallback_prompt: string
}

// Tier 2 Overleaf Superpowers: Outline, Asset Management, Git History, Clean Submission Export
export interface OutlineItem {
  id: string
  kind: 'section' | 'figure' | 'table' | string
  level: number
  number: string
  title: string
  raw_title: string
  file: string
  line: number
  label?: string | null
}

export interface OutlineStats {
  sections: number
  figures: number
  tables: number
}

export interface RepoOutlineResponse {
  main_tex: string
  items: OutlineItem[]
  stats: OutlineStats
  duration_ms?: number
}

export interface UploadedFileInfo {
  path: string
  size: number
  is_image: boolean
  snippet: string
}

export interface UploadFilesResponse {
  uploaded: UploadedFileInfo[]
}

export interface RenameUpdatedFile {
  file: string
  replacements: number
}

export interface RenameFileResponse {
  old_path: string
  new_path: string
  updated_files: RenameUpdatedFile[]
}

export interface DeleteFileResponse {
  deleted: string
}

export interface MkdirResponse {
  created: string
}

export interface GitDirtyFile {
  status: string
  path: string
}

export interface GitCommitSummary {
  hash: string
  short_hash: string
  author: string
  date: string
  subject: string
  refs: string[]
  files_changed: number
  insertions: number
  deletions: number
}

export interface GitHistoryResponse {
  is_git_repo: boolean
  branch: string
  dirty_files: GitDirtyFile[]
  commits: GitCommitSummary[]
}

export interface GitCommitFile {
  status: string
  path: string
  insertions: number
  deletions: number
}

export interface GitCommitDetailResponse {
  hash: string
  short_hash: string
  author: string
  date: string
  subject: string
  refs: string[]
  files: GitCommitFile[]
}

export interface GitDiffResponse {
  path: string
  old_content: string
  new_content: string
  old_label: string
  new_label: string
  is_binary: boolean
}

export interface GitRestoreResponse {
  restored: string
  from_commit: string
}

export interface GitMilestoneResponse {
  committed: boolean
  hash: string
  short_hash?: string
  tagged?: string | null
  message?: string
}

export interface GitInitResult {
  initialized: boolean
  branch: string
  hash: string
  short_hash: string
  gitignore_created: boolean
  files_committed: number
}

export interface ExportIncludedFile {
  path: string
  size: number
  category: 'tex' | 'bib' | 'bbl' | 'style' | 'figure' | 'other' | string
}

export interface ExportExcludedFile {
  path: string
  size: number
  reason: 'build_artifact' | 'unreferenced_asset' | 'vcs_or_meta' | 'output_pdf' | string
}

export interface ExportPreviewResponse {
  main_tex: string
  included_files: ExportIncludedFile[]
  excluded_files: ExportExcludedFile[]
  warnings: string[]
  total_bytes: number
  arxiv_limit_bytes: number
}

export interface ExportZipPayload {
  strip_comments: boolean
  include_bbl: boolean
  exclude_paths: string[]
  extra_include_paths: string[]
}

export interface VenueFormatPreset {
  id: string
  name: string
  name_zh: string
  paper_size: string
  body_page_limit: number | null
  columns: number | null
  min_font_size: number
  nominal_font_size: number
  min_leading: number
  min_margin_left: number
  min_margin_right: number
  min_margin_top: number
  min_margin_bottom: number
  max_mb: number
  notes: string
  notes_zh: string
}

export interface PdfFormatCheckItem {
  id: string
  status: 'pass' | 'warn' | 'fail'
  label: string
  label_zh: string
  actual: string
  actual_zh?: string
  expected: string
  expected_zh?: string
  detail: string
  detail_zh: string
  pages: number[]
  culprit_files?: string[]
}

export interface PdfFormatCheckSummary {
  total_pages: number
  body_pages: number
  references_page: number | null
  file_mb: number
  body_font_size: number | null
  median_leading: number | null
  detected_columns: number | null
  pass_count: number
  warn_count: number
  fail_count: number
  passed: boolean
}

export interface PdfFormatCheckResponse {
  available: boolean
  error?: string
  pdf_file?: string
  preset?: VenueFormatPreset
  presets?: VenueFormatPreset[]
  summary?: PdfFormatCheckSummary
  checks: PdfFormatCheckItem[]
}

export interface GitSyncStatusResponse {
  is_git_repo: boolean
  configured: boolean
  provider: 'overleaf' | 'github' | 'gitlab' | 'git' | null
  remote_url: string
  has_token: boolean
  branch: string
  remote_branch: string
  ahead: number
  behind: number
  dirty_files: string[]
  dirty_count?: number
  last_sync_at?: string | null
  last_sync_status?: string | null
  last_sync_message?: string | null
  fetch_error?: string | null
}

export interface GitSyncPullResponse {
  ok: boolean
  status: 'pulled' | 'up_to_date' | 'conflict'
  branch: string
  incoming_commits: number
  changed_files: string[]
  conflict_files: string[]
  auto_committed: boolean
  message: string
}

export interface GitSyncPushResponse {
  ok: boolean
  status: 'pushed' | 'remote_ahead'
  committed: boolean
  commit_hash?: string | null
  pushed_branch: string
  message: string
}

export interface AdminUserSummary {
  id: string
  handle: string
  display_name: string
  role: 'admin' | 'member'
  color: string
  created_at: string
  repo_count: number
  session_count: number
  pat_count: number
  last_active_at: string | null
}

export interface AdminRepoSummary {
  id: string
  name: string
  path: string
  venue: string
  created_at: string
  member_count: number
  members: Array<{ handle: string; role: string }>
  open_issues: number
  open_prs: number
  disk_mb: number
  remote_provider: string | null
  remote_url: string | null
  last_sync_at: string | null
  last_sync_status: string | null
}

export interface AdminOverviewResponse {
  server: {
    version: string
    server_mode: boolean
    allow_makefile: boolean
    workspace_root: string | null
    uptime_seconds: number
    disk_total_gb: number
    disk_used_gb: number
    disk_free_gb: number
  }
  runtime: {
    active_yjs_rooms: number
    yjs_connections: number
    workspace_ws_connections: number
    online_users_count: number
    online_handles: string[]
    active_watchers: Array<{
      repo_id: string
      handle: string
      display_name: string
      state: string
    }>
  }
  users: AdminUserSummary[]
  repos: AdminRepoSummary[]
  server_invites: InviteInfo[]
}

export interface CitationSearchItem {
  source: 'dblp' | 'arxiv' | 'crossref' | string
  key: string
  title: string
  authors: string[]
  venue: string
  year: string
  doi: string
  url: string
  is_preprint: boolean
  bibtex: string
}

export interface CitationSearchResponse {
  query: string
  detected_kind: 'arxiv' | 'doi' | 'dblp' | 'keyword'
  results: CitationSearchItem[]
  error?: string | null
}

export interface CitationInsertResponse {
  added: boolean
  duplicate: boolean
  key: string
  bib_file: string
  cite_snippet: string
}

export interface LatexdiffStatusResponse {
  available: boolean
  binary: string | null
}

export interface LatexdiffGenerateResponse {
  ok: boolean
  base_commit: string
  short_hash: string
  filename: string
  pdf_url: string
  pages: number | null
  compile_ok: boolean
  warnings_count: number
}

// ExperimentOps (Phase 1): Cross-section numbers & raw-data lineage
export interface NumberMentionItem {
  file: string
  line: number
  section: string
  raw_match: string
  value: number
  unit: string
  snippet: string
  keywords: string[]
}

export interface NumberInconsistencyAlert {
  id: string
  unit: string
  shared_keywords: string[]
  relative_diff_pct: number
  a: {
    file: string
    line: number
    section: string
    raw_match: string
    value: number
    snippet: string
  }
  b: {
    file: string
    line: number
    section: string
    raw_match: string
    value: number
    snippet: string
  }
}

export interface DataBindingHistoryEntry {
  value: string
  raw_value: string
  sha256: string
  snapshot_path: string
  recorded_at: string
}

export interface DataBindingOccurrence {
  file: string
  line: number
  line_text: string
}

export interface DataBindingItem {
  id: string
  repo_id: string
  label: string
  data_file: string
  selector: string
  format_spec: string
  target_file: string
  target_line: number
  last_value: string
  last_raw_value: string
  last_file_sha256: string
  snapshot_path: string
  history: DataBindingHistoryEntry[]
  status: 'synced' | 'paper_stale' | 'data_changed' | 'unmatched' | 'missing_source'
  current_value: string | null
  current_raw_value?: string | null
  current_file_sha256?: string | null
  data_changed?: boolean
  stale_occurrences: DataBindingOccurrence[]
  matched_occurrences: DataBindingOccurrence[]
  error?: string | null
  created_at: string
  updated_at: string
}

export interface ExperimentsOverviewResponse {
  repo_id: string
  data_files: string[]
  bindings: DataBindingItem[]
  stale_bindings_count: number
  number_scan: {
    total_mentions: number
    sections_summary: Record<string, number>
    inconsistency_alerts: NumberInconsistencyAlert[]
    mentions: NumberMentionItem[]
  }
}

// LaTeX-aware English prose & typo checker
export interface ProseCheckFinding {
  file: string
  line_start: number
  line_end: number
  source: string
  severity: string
  rule_id: string
  title: string
  rationale: string
  snippet: string
  suggestion?: string
}

export interface ProseCheckResponse {
  repo_id: string
  path: string | null
  count: number
  findings: ProseCheckFinding[]
}

// Zero-login read-only share links
export interface ShareLinkInfo {
  id: string
  repo_id: string
  token: string
  label: string
  allow_comments: boolean
  created_by: string
  expires_at: string | null
  revoked: boolean
  view_count: number
  created_at: string
}

export interface PublicShareNoteReply {
  id: string
  author: string
  author_name: string
  body: string
  created_at: string
}

export interface PublicShareNote {
  id: string
  title: string
  body: string
  author_name: string
  status: string
  created_at: string
  replies: PublicShareNoteReply[]
}

export interface PublicShareInfoResponse {
  paper_name: string
  venue: string
  label: string
  allow_comments: boolean
  expires_at: string | null
  view_count: number
  pdf_available: boolean
  pages: number | null
  compiled_at: string | null
  sections: Array<{ file: string; title: string; status: string }>
  guest_notes: PublicShareNote[]
}

