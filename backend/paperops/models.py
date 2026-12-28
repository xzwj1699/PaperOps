"""Pydantic v2 domain models and API request/response schemas for PaperOps."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal
import uuid

from pydantic import BaseModel, Field, computed_field


def utc_now_iso() -> str:
    """Return an ISO-8601 UTC timestamp string."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def new_id(prefix: str) -> str:
    """Generate a short, readable prefixed unique identifier."""
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


IssueSource = Literal["audit", "advisor", "pc", "de_ai", "bib", "anon", "user", "external"]
IssueKind = Literal["thread", "check"]
IssueSeverity = Literal["critical", "major", "minor", "style"]
IssueStatus = Literal["open", "pr_ready", "resolved", "rejected", "dismissed"]
PROptionLabel = Literal["A", "B"]
PRStatus = Literal["open", "applied", "rejected", "reverted"]
SectionStatus = Literal["unreviewed", "in_progress", "verified"]
RuleScope = Literal["builtin", "personal", "advisor", "team"]
RuleCategory = Literal[
    "banned_term", "punctuation", "structure", "claim", "figure", "custom"
]
CommentTargetType = Literal["issue", "pr"]
CommentAuthor = Literal["user", "agent", "advisor"]
CommentKind = Literal["comment", "reply", "request_pr", "request_changes", "decision"]
CommentStatus = Literal["open", "pending", "answered"]
ChangeAuthor = Literal["agent", "user"]
ChangeStatus = Literal["applied", "reverted"]
ReviewRequestStatus = Literal["pending", "completed", "cancelled"]
PersonaSourceTag = Literal["advisor", "pc", "de_ai", "external"]
PersonaScope = Literal["builtin", "personal", "repo"]
AgentMode = Literal["watcher", "antigravity", "llm", "manual"]
AgentEditPolicy = Literal["review_first", "assisted_auto"]
WatcherState = Literal["listening", "working", "offline"]
LanguageCode = Literal["zh", "en"]

_CHECK_RULE_PREFIXES: tuple[str, ...] = (
    "builtin-",
    "builtin_",
    "personal-",
    "personal_",
    "advisor-",
    "advisor_",
    "team-",
    "team_",
    "pack-",
    "pack_",
    "latex_",
    "bib_",
    "anon_",
)


def classify_issue_kind(source: str, severity: str, rule_id: str = "") -> IssueKind:
    """Classify an issue into a high-signal discussion 'thread' vs a mechanical 'check'."""
    if source in ("audit", "bib", "anon"):
        return "check"
    if (
        source == "de_ai"
        and severity in ("minor", "style")
        and (rule_id or "").startswith(_CHECK_RULE_PREFIXES)
    ):
        return "check"
    return "thread"


class PaperRepo(BaseModel):
    id: str = Field(default_factory=lambda: new_id("repo"))
    name: str
    path: str
    main_tex: str = "main.tex"
    bib_file: str = "references.bib"
    venue: str = "generic"
    compile_engine: str = "auto"
    advisor_authors: list[str] = Field(default_factory=list)
    base_ref: str | None = None
    repo_role: str | None = None
    created_at: str = Field(default_factory=utc_now_iso)


class Issue(BaseModel):
    id: str = Field(default_factory=lambda: new_id("iss"))
    repo_id: str
    file: str
    line_start: int = 1
    line_end: int = 1
    source: IssueSource = "audit"
    severity: IssueSeverity = "minor"
    rule_id: str = ""
    title: str
    rationale: str = ""
    snippet: str = ""
    status: IssueStatus = "open"
    comment_count: int = 0
    pending_comment_count: int = 0
    change_count: int = 0
    created_at: str = Field(default_factory=utc_now_iso)

    @computed_field
    @property
    def kind(self) -> IssueKind:
        return classify_issue_kind(self.source, self.severity, self.rule_id)


class PREditHunk(BaseModel):
    file: str
    line_start: int = 1
    line_end: int = 1
    original_text: str = ""
    proposed_text: str = ""
    unified_diff: str = ""


class PROption(BaseModel):
    label: PROptionLabel = "A"
    title: str
    summary: str = ""
    original_text: str = ""
    proposed_text: str = ""
    unified_diff: str = ""
    edits: list[PREditHunk] = Field(default_factory=list)


class PRProposal(BaseModel):
    id: str = Field(default_factory=lambda: new_id("pr"))
    repo_id: str
    issue_id: str | None = None
    file: str
    line_start: int = 1
    line_end: int = 1
    author_persona: str = "agent"
    options: list[PROption] = Field(default_factory=list)
    selected_option: PROptionLabel = "A"
    protected_lines_hit: int = 0
    protected_ratio: float = 0.0
    guard_blocked: bool = False
    status: PRStatus = "open"
    reject_reason: str | None = None
    backup_snapshot: str | None = None
    snapshot_path: str | None = None
    applied_text: str | None = None
    comment_count: int = 0
    pending_comment_count: int = 0
    overlapping_pr_ids: list[str] = Field(default_factory=list)
    created_at: str = Field(default_factory=utc_now_iso)


class SectionState(BaseModel):
    repo_id: str
    file: str
    title: str
    status: SectionStatus = "unreviewed"
    open_issues: int = 0
    open_threads: int = 0
    open_checks: int = 0
    updated_at: str = Field(default_factory=utc_now_iso)


class StyleRule(BaseModel):
    id: str = Field(default_factory=lambda: new_id("rule"))
    scope: RuleScope = "personal"
    category: RuleCategory = "custom"
    pattern: str
    description: str = ""
    severity: IssueSeverity = "minor"
    enabled: bool = True
    source_note: str = ""


CompileDiagnosticSeverity = Literal["error", "warning"]
CompileDiagnosticKind = Literal[
    "latex_error", "overfull", "undef_ref", "undef_cite", "warning"
]


class CompileDiagnostic(BaseModel):
    severity: CompileDiagnosticSeverity = "warning"
    kind: CompileDiagnosticKind = "warning"
    file: str | None = None
    line: int | None = None
    message: str


class CompileReport(BaseModel):
    repo_id: str
    ok: bool
    engine: str = "none"
    engine_used: str | None = None
    pdf_path: str | None = None
    pages: int | None = None
    overfull_count: int = 0
    overfull_lines: list[str] = Field(default_factory=list)
    warnings_count: int = 0
    diagnostics: list[CompileDiagnostic] = Field(default_factory=list)
    log_tail: str = ""
    missing_compiler: bool = False
    error_code: str | None = None
    tex_status: dict[str, Any] | None = None
    compiled_at: str = Field(default_factory=utc_now_iso)


CompileEngineChoice = Literal[
    "auto", "makefile", "latexmk", "tectonic", "pdflatex", "xelatex", "lualatex", "docker"
]


class CompileRequest(BaseModel):
    engine: CompileEngineChoice | None = None
    check_only: bool | None = None
    clean: bool = False


class RepoPatchRequest(BaseModel):
    name: str | None = None
    main_tex: str | None = None
    bib_file: str | None = None
    venue: str | None = None
    compile_engine: CompileEngineChoice | None = None
    advisor_authors: list[str] | None = None


# --- API Request / Response Schemas ---


class RepoCreateRequest(BaseModel):
    name: str
    path: str
    main_tex: str = "main.tex"
    bib_file: str = "references.bib"
    venue: str = "generic"
    advisor_authors: list[str] = Field(default_factory=list)
    base_ref: str | None = None


class RepoScaffoldRequest(BaseModel):
    name: str
    directory: str
    template: str = "systems-two-col"
    venue: str | None = None
    title: str | None = None
    init_git: bool = True
    compile_initial: bool = True


class FileSaveRequest(BaseModel):
    path: str
    content: str
    compile_after: bool = False


class FileCreateRequest(BaseModel):
    path: str
    content: str = ""


class FileRenameRequest(BaseModel):
    old_path: str
    new_path: str
    update_references: bool = True


class FileMkdirRequest(BaseModel):
    path: str


class GitRestoreRequest(BaseModel):
    commit: str
    path: str


class GitMilestoneRequest(BaseModel):
    message: str = ""
    tag: str | None = None


class GitInitRequest(BaseModel):
    initial_message: str = "Initial paper snapshot"
    write_gitignore: bool = True


class ExportZipRequest(BaseModel):
    strip_comments: bool = False
    include_bbl: bool = True
    exclude_paths: list[str] = Field(default_factory=list)
    extra_include_paths: list[str] = Field(default_factory=list)


class IssueCreateRequest(BaseModel):
    file: str | None = None
    file_path: str | None = None
    line_start: int = 0
    line_end: int | None = None
    source: IssueSource = "user"
    severity: IssueSeverity = "major"
    rule_id: str = ""
    title: str = ""
    rationale: str = ""
    snippet: str = ""
    status: IssueStatus = "open"
    initial_comment: str | None = None
    trigger_agent: bool = False
    comment_kind: CommentKind | None = None
    mentions: list[str] = Field(default_factory=list)


class IssuePatchRequest(BaseModel):
    status: IssueStatus | None = None
    severity: IssueSeverity | None = None
    title: str | None = None
    rationale: str | None = None


class PROptionInput(BaseModel):
    label: PROptionLabel = "A"
    title: str
    summary: str = ""
    original_text: str = ""
    proposed_text: str = ""
    unified_diff: str = ""
    edits: list[PREditHunk] = Field(default_factory=list)


class PRCreateRequest(BaseModel):
    issue_id: str | None = None
    file: str = ""
    line_start: int = 1
    line_end: int = 1
    author_persona: str = "agent"
    options: list[PROptionInput]
    selected_option: PROptionLabel = "A"
    supersedes: list[str] = Field(default_factory=list)


class PRBatchApplyRequest(BaseModel):
    pr_ids: list[str] = Field(default_factory=list)
    option: Literal["plan_a", "plan_b", "A", "B"] = "plan_a"
    force: bool = False


class PRBatchDismissRequest(BaseModel):
    pr_ids: list[str] = Field(default_factory=list)
    reason: str = "批量关闭"


class PRApplyRequest(BaseModel):
    option: PROptionLabel | None = None
    force: bool = False
    override_text: str | None = None
    override_edits: list[str] | None = None


ApplyPRRequest = PRApplyRequest


class PRRejectRequest(BaseModel):
    reason: str = ""
    distill_rule: bool = False
    scope: RuleScope = "personal"


class SectionUpdateRequest(BaseModel):
    file: str
    status: SectionStatus
    title: str | None = None


class RuleCreateRequest(BaseModel):
    id: str | None = None
    scope: RuleScope = "personal"
    category: RuleCategory = "custom"
    pattern: str
    description: str = ""
    severity: IssueSeverity = "minor"
    enabled: bool = True
    source_note: str = ""


class RulePatchRequest(BaseModel):
    scope: RuleScope | None = None
    category: RuleCategory | None = None
    pattern: str | None = None
    description: str | None = None
    severity: IssueSeverity | None = None
    enabled: bool | None = None
    source_note: str | None = None


class RulePackImportRequest(BaseModel):
    preset_id: str | None = None
    yaml_text: str | None = None
    scope: Literal["personal", "advisor", "team"] = "personal"


class DistillRejectionRequest(BaseModel):
    reason: str
    snippet: str = ""
    scope: RuleScope = "personal"


class AgentPromptRequest(BaseModel):
    repo_id: str
    mode: Literal["review", "pr"] = "review"
    personas: list[str] = Field(default_factory=lambda: ["advisor", "pc", "de_ai"])
    section_file: str | None = None
    issue_ids: list[str] = Field(default_factory=list)


class OverviewStats(BaseModel):
    open_issues: int = 0
    open_threads: int = 0
    open_checks: int = 0
    critical_issues: int = 0
    open_prs: int = 0
    applied_prs: int = 0
    verified_sections: int = 0
    total_sections: int = 0
    bib_issues: int = 0
    anon_issues: int = 0


class RepoOverviewResponse(BaseModel):
    repo: PaperRepo
    stats: OverviewStats
    sections: list[SectionState]
    last_compile: CompileReport | None = None
    bib_issues_count: int = 0
    anon_issues_count: int = 0


class ContextLine(BaseModel):
    num: int
    text: str
    highlight: bool = False


class HighlightBox(BaseModel):
    page: int
    x: float
    y: float
    width: float
    height: float


class FileContextResponse(BaseModel):
    file: str
    line_start: int
    line_end: int
    lines: list[ContextLine] = Field(default_factory=list)
    estimated_page: int | None = None
    section_title: str | None = None
    pdf_available: bool = False
    highlight_boxes: list[HighlightBox] = Field(default_factory=list)


class InverseSyncTexResponse(BaseModel):
    found: bool = False
    file: str | None = None
    line: int | None = None
    snippet: str | None = None
    section_title: str | None = None
    context_lines: list[ContextLine] = Field(default_factory=list)
    box: HighlightBox | None = None
    synctex_available: bool = False
    matched_by: Literal["synctex", "text_fallback"] | None = None
    reason: Literal["no_synctex", "outside_repo"] | None = None


class InverseSyncTexBoxResponse(BaseModel):
    found: bool = False
    file: str | None = None
    line_start: int | None = None
    line_end: int | None = None
    snippet: str | None = None
    section_title: str | None = None
    context_lines: list[ContextLine] = Field(default_factory=list)
    box: HighlightBox | None = None
    synctex_available: bool = False
    matched_by: Literal["synctex", "text_fallback"] | None = None
    reason: Literal["no_synctex", "outside_repo"] | None = None


class DismissByRuleRequest(BaseModel):
    rule_id: str
    disable_rule: bool = True


class DismissByRuleResponse(BaseModel):
    dismissed_count: int
    rule_disabled: bool
    rule_id: str


class PaperOpsSettings(BaseModel):
    ui_language: LanguageCode = "zh"
    review_language: LanguageCode = "zh"
    agent_edit_policy: AgentEditPolicy = "review_first"


class SettingsPatchRequest(BaseModel):
    ui_language: LanguageCode | None = None
    review_language: LanguageCode | None = None
    agent_edit_policy: AgentEditPolicy | None = None


class ReviewComment(BaseModel):
    id: str = Field(default_factory=lambda: new_id("cmt"))
    repo_id: str
    target_type: CommentTargetType
    target_id: str
    author: CommentAuthor = "user"
    author_id: str | None = None
    author_name: str | None = None
    mentions: list[str] = Field(default_factory=list)
    kind: CommentKind = "comment"
    body: str
    status: CommentStatus = "open"
    linked_pr_id: str | None = None
    conversation_id: str | None = None
    created_at: str = Field(default_factory=utc_now_iso)


class ChangeReceipt(BaseModel):
    id: str = Field(default_factory=lambda: new_id("chg"))
    repo_id: str
    issue_id: str | None = None
    pr_id: str | None = None
    author: ChangeAuthor = "agent"
    summary: str
    files_changed: list[str] = Field(default_factory=list)
    before_images: list[str] = Field(default_factory=list)
    after_images: list[str] = Field(default_factory=list)
    diff_text: str | None = None
    status: ChangeStatus = "applied"
    can_revert: bool = False
    created_at: str = Field(default_factory=utc_now_iso)


class ChangeCreateRequest(BaseModel):
    issue_id: str | None = None
    pr_id: str | None = None
    author: ChangeAuthor = "agent"
    summary: str
    files_changed: list[str] = Field(default_factory=list)
    before_images: list[str] = Field(default_factory=list)
    after_images: list[str] = Field(default_factory=list)
    diff_text: str | None = None
    resolve_issue: bool = True


class ReviewRequest(BaseModel):
    id: str = Field(default_factory=lambda: new_id("rev"))
    repo_id: str
    scope: str = "full"
    personas: list[str] = Field(default_factory=lambda: ["advisor", "pc"])
    focus_note: str = ""
    status: ReviewRequestStatus = "pending"
    issues_created: int = 0
    created_at: str = Field(default_factory=utc_now_iso)
    completed_at: str | None = None


class ReviewRequestCreate(BaseModel):
    scope: str = "full"
    personas: list[str] = Field(default_factory=list)
    focus_note: str = ""


class ReviewRequestPatch(BaseModel):
    status: ReviewRequestStatus | None = None
    issues_created: int | None = None


class ReviewerPersona(BaseModel):
    id: str
    name: str
    name_zh: str = ""
    description: str = ""
    description_zh: str = ""
    source_tag: PersonaSourceTag = "pc"
    color: str = "indigo"
    scope: PersonaScope = "personal"
    enabled: bool = True
    prompt: str
    origin: str = "custom"


class PersonaCreateRequest(BaseModel):
    id: str | None = None
    name: str
    name_zh: str = ""
    description: str = ""
    description_zh: str = ""
    source_tag: PersonaSourceTag = "pc"
    color: str = "indigo"
    scope: Literal["personal", "repo"] = "personal"
    repo_id: str | None = None
    enabled: bool = True
    prompt: str
    origin: str = "custom"


class PersonaImportRequest(BaseModel):
    content: str
    filename: str = ""
    scope: Literal["personal", "repo"] = "personal"
    repo_id: str | None = None


class PersonaPatchRequest(BaseModel):
    name: str | None = None
    name_zh: str | None = None
    description: str | None = None
    description_zh: str | None = None
    source_tag: PersonaSourceTag | None = None
    color: str | None = None
    prompt: str | None = None
    enabled: bool | None = None
    repo_id: str | None = None


class ParticipantInfo(BaseModel):
    id: str
    handle: str
    name: str
    kind: Literal["human", "agent"] = "agent"
    role: str = ""
    state: WatcherState = "listening"
    repo_id: str = "*"


class CommentCreateRequest(BaseModel):
    target_type: CommentTargetType
    target_id: str
    body: str
    kind: CommentKind = "comment"
    author: CommentAuthor = "user"
    author_id: str | None = None
    author_name: str | None = None
    mentions: list[str] = Field(default_factory=list)
    trigger_agent: bool = False
    model: str = "pro"
    linked_pr_id: str | None = None
    resolve_comment_id: str | None = None


class CommentPatchRequest(BaseModel):
    status: CommentStatus | None = None
    linked_pr_id: str | None = None
    conversation_id: str | None = None
    body: str | None = None


class CommentCreateResponse(BaseModel):
    comment: ReviewComment
    dispatched: bool = False
    mode: AgentMode = "manual"
    watcher_connected: bool = False
    conversation_id: str | None = None
    fallback_prompt: str | None = None


class CommentSummaryEntry(BaseModel):
    total: int = 0
    pending: int = 0


class DispatchPendingRequest(BaseModel):
    model: str = "pro"


class WatcherHeartbeatRequest(BaseModel):
    repo_id: str = "*"
    state: WatcherState = "listening"
    agent_name: str = "agent"
    display_name: str | None = None
    role: str = ""


class AgentStatusResponse(BaseModel):
    watcher_connected: bool = False
    watcher_state: WatcherState = "offline"
    active_agents: list[ParticipantInfo] = Field(default_factory=list)
    antigravity_connected: bool
    llm_configured: bool
    mode: AgentMode
    review_language: LanguageCode = "zh"
    agent_edit_policy: AgentEditPolicy = "review_first"
    workspace_fingerprint: str | None = None
