import { useI18n } from '../i18n'
import type {
  IssueSeverity,
  IssueSource,
  IssueStatus,
  PRStatus,
  RuleCategory,
  RuleScope,
  SectionStatus,
} from '../types'

const SEVERITY_STYLES: Record<IssueSeverity, { label: string; cls: string; dot: string }> = {
  critical: {
    label: 'Critical',
    cls: 'bg-red-500/15 text-red-300 border-red-500/35',
    dot: 'bg-red-400',
  },
  major: {
    label: 'Major',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
    dot: 'bg-amber-400',
  },
  minor: {
    label: 'Minor',
    cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
    dot: 'bg-sky-400',
  },
  style: {
    label: 'Style',
    cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
    dot: 'bg-purple-400',
  },
}

const SOURCE_STYLES: Record<string, { labelKey: string; fallback: string; cls: string }> = {
  audit: {
    labelKey: 'source.audit',
    fallback: '格式审计',
    cls: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
  },
  advisor: {
    labelKey: 'source.advisor',
    fallback: '导师视角',
    cls: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
  },
  pc: {
    labelKey: 'source.pc',
    fallback: 'PC 审稿人',
    cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35',
  },
  de_ai: {
    labelKey: 'source.de_ai',
    fallback: '去 AI 味',
    cls: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/35',
  },
  bib: {
    labelKey: 'source.bib',
    fallback: 'BibTeX',
    cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
  },
  anon: {
    labelKey: 'source.anon',
    fallback: '双盲匿名',
    cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
  },
  user: {
    labelKey: 'source.user',
    fallback: 'PDF 批注',
    cls: 'bg-sky-500/15 text-sky-200 border-sky-500/40',
  },
  external: {
    labelKey: 'source.external',
    fallback: '外部导入',
    cls: 'bg-teal-500/15 text-teal-200 border-teal-500/35',
  },
}

const ISSUE_STATUS_STYLES: Record<IssueStatus, { label: string; cls: string }> = {
  open: { label: 'Open', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
  pr_ready: { label: 'PR Ready', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
  resolved: { label: 'Resolved', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' },
  rejected: { label: 'Rejected', cls: 'bg-red-500/15 text-red-300 border-red-500/35' },
  dismissed: { label: 'Dismissed', cls: 'bg-zinc-500/15 text-zinc-400 border-zinc-600/40' },
}

const PR_STATUS_STYLES: Record<PRStatus, { label: string; cls: string }> = {
  open: { label: 'Open', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
  applied: { label: 'Applied', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/40' },
  rejected: { label: 'Rejected', cls: 'bg-red-500/15 text-red-300 border-red-500/40' },
  reverted: { label: 'Reverted', cls: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/40' },
}

const SECTION_STATUS_STYLES: Record<SectionStatus, { labelKey: string; cls: string }> = {
  unreviewed: { labelKey: 'overview.unreviewed', cls: 'bg-zinc-800 text-zinc-400 border-zinc-700' },
  in_progress: {
    labelKey: 'overview.inProgress',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  },
  verified: {
    labelKey: 'overview.verified',
    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  },
}

const RULE_SCOPE_STYLES: Record<RuleScope, { labelKey: string; cls: string }> = {
  builtin: {
    labelKey: 'rules.scopeBuiltin',
    cls: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
  },
  personal: {
    labelKey: 'rules.scopePersonal',
    cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
  },
  advisor: {
    labelKey: 'rules.scopeAdvisor',
    cls: 'bg-amber-500/15 text-amber-200 border-amber-500/35',
  },
}

const RULE_CATEGORY_LABEL_KEYS: Record<RuleCategory, string> = {
  banned_term: 'rules.catBannedTerm',
  punctuation: 'rules.catPunctuation',
  structure: 'rules.catStructure',
  claim: 'rules.catClaim',
  figure: 'rules.catFigure',
  custom: 'rules.catCustom',
}

export function SeverityBadge({ severity }: { severity: IssueSeverity }) {
  const s = SEVERITY_STYLES[severity] ?? SEVERITY_STYLES.minor
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${s.cls}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  )
}

export function SourceBadge({ source }: { source: IssueSource | string }) {
  const { t } = useI18n()
  const s = SOURCE_STYLES[source]
  const label = s ? t(s.labelKey) : source
  const cls = s?.cls ?? 'bg-slate-500/15 text-slate-300 border-slate-500/35'
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {label}
    </span>
  )
}

export function IssueStatusBadge({ status }: { status: IssueStatus }) {
  const s = ISSUE_STATUS_STYLES[status] ?? ISSUE_STATUS_STYLES.open
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${s.cls}`}
    >
      {s.label}
    </span>
  )
}

export function PRStatusBadge({ status }: { status: PRStatus }) {
  const s = PR_STATUS_STYLES[status] ?? PR_STATUS_STYLES.open
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${s.cls}`}
    >
      {s.label}
    </span>
  )
}

export function SectionStatusBadge({ status }: { status: SectionStatus }) {
  const { t } = useI18n()
  const s = SECTION_STATUS_STYLES[status] ?? SECTION_STATUS_STYLES.unreviewed
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${s.cls}`}
    >
      {t(s.labelKey)}
    </span>
  )
}

export function RuleScopeBadge({ scope }: { scope: RuleScope | 'team' }) {
  const { t } = useI18n()
  const normalized: RuleScope = scope === 'team' ? 'advisor' : scope
  const s = RULE_SCOPE_STYLES[normalized] ?? RULE_SCOPE_STYLES.builtin
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium ${s.cls}`}
    >
      {t(s.labelKey)}
    </span>
  )
}

export function RuleCategoryBadge({ category }: { category: RuleCategory }) {
  const { t } = useI18n()
  const key = RULE_CATEGORY_LABEL_KEYS[category]
  return (
    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded bg-[#21262d] px-2 py-0.5 text-[11px] text-[#8b949e]">
      {key ? t(key) : category}
    </span>
  )
}
