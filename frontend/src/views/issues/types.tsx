import { CheckCircle2, CircleDot, GitPullRequest, XCircle } from 'lucide-react'
import type { ChangeReceipt, Issue, IssueStatus, PRProposal } from '../../types'

export type ThreadSourceFilter = 'all' | 'user' | 'ai' | 'external'
export type DiscussionStatusFilter = 'active' | 'pr_ready' | 'applied' | 'closed' | 'all'

export type DiscussionItem =
  | {
      kind: 'issue'
      key: string
      issue: Issue
      chronologicalPrs: PRProposal[]
      openPr: PRProposal | null
      appliedPr: PRProposal | null
      linkedChanges: ChangeReceipt[]
    }
  | {
      kind: 'standalone_pr'
      key: string
      pr: PRProposal
      linkedChanges: ChangeReceipt[]
    }

export const NON_AI_SOURCES = new Set(['user', 'external', 'audit', 'bib', 'anon'])

export const PR_STATUS_ORDER: Record<PRProposal['status'], number> = {
  rejected: 0,
  reverted: 1,
  applied: 2,
  open: 3,
}

export function ThreadStatusIcon({ status }: { status: IssueStatus }) {
  if (status === 'pr_ready') {
    return <GitPullRequest className="h-4 w-4 shrink-0 text-indigo-400" />
  }
  if (status === 'resolved') {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
  }
  if (status === 'dismissed') {
    return <XCircle className="h-4 w-4 shrink-0 text-[#6e7681]" />
  }
  return <CircleDot className="h-4 w-4 shrink-0 text-emerald-400" />
}

export function StandalonePrStatusIcon({ status }: { status: PRProposal['status'] }) {
  if (status === 'open') {
    return <GitPullRequest className="h-4 w-4 shrink-0 text-emerald-400" />
  }
  if (status === 'applied') {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-purple-400" />
  }
  return <XCircle className="h-4 w-4 shrink-0 text-[#6e7681]" />
}

export function getStandalonePrTitle(pr: PRProposal, lang: 'zh' | 'en'): string {
  const raw = (pr.options[0]?.title ?? '').trim()
  if (raw) {
    return raw.replace(/^Plan\s+[A-Z]\s*[:：\-—–]\s*/i, '').trim() || raw
  }
  return lang === 'en' ? `Proposal for ${pr.file}` : `修改提案 · ${pr.file}`
}
