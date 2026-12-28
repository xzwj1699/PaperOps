import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  GitPullRequest,
  MessageSquare,
} from 'lucide-react'
import { IssueStatusBadge, PRStatusBadge, SeverityBadge, SourceBadge } from '../../components/Badge'
import { useI18n } from '../../i18n'
import type { CommentCountSummary, FileContextResponse } from '../../types'
import {
  type DiscussionItem,
  StandalonePrStatusIcon,
  ThreadStatusIcon,
  getStandalonePrTitle,
} from './types'

interface DiscussionRowProps {
  item: DiscussionItem
  selected: boolean
  context?: FileContextResponse
  commentMeta?: CommentCountSummary
  hasOverlap: boolean
  onOpenDetail: (item: DiscussionItem) => void
  onToggleSelect: (key: string) => void
}

export function DiscussionRow({
  item,
  selected,
  context,
  commentMeta,
  hasOverlap,
  onOpenDetail,
  onToggleSelect,
}: DiscussionRowProps) {
  const { lang, t } = useI18n()

  if (item.kind === 'issue') {
    const { issue, openPr, linkedChanges } = item
    const appliedChangeCount = linkedChanges.filter((c) => c.status === 'applied').length

    return (
      <div
        data-issue-row={issue.id}
        data-issue-id={issue.id}
        role="button"
        tabIndex={0}
        onClick={() => onOpenDetail(item)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onOpenDetail(item)
          }
        }}
        className={`group flex cursor-pointer items-center gap-3 px-4 py-3 transition ${
          selected ? 'bg-sky-500/[0.07]' : 'hover:bg-[#1c222d]/60'
        }`}
      >
        <input
          type="checkbox"
          checked={selected}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onToggleSelect(item.key)}
          aria-label={`Select discussion ${issue.title}`}
          className="h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
        />

        <ThreadStatusIcon status={issue.status} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-[#e6edf3] transition group-hover:text-sky-300">
              {issue.title}
            </span>
            {openPr && (
              <span
                data-issue-open-pr-badge="true"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200"
              >
                <GitPullRequest className="h-2.5 w-2.5 text-indigo-300" />
                {t('issues.prPending')}
              </span>
            )}
            {hasOverlap && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                <AlertTriangle className="h-2.5 w-2.5" />
                {t('pr.overlapTag')}
              </span>
            )}
            {appliedChangeCount > 0 && (
              <span
                data-issue-applied-badge="true"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-teal-500/40 bg-teal-500/15 px-2 py-0.5 text-[10px] font-semibold text-teal-200"
              >
                <CheckCircle2 className="h-2.5 w-2.5 text-teal-300" />
                {t('changes.appliedPill', { n: appliedChangeCount })}
              </span>
            )}
            {commentMeta && commentMeta.pending > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                <Clock className="h-2.5 w-2.5 animate-pulse" />
                {t('issues.pendingReply')}
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
            <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              {issue.file
                ? `${issue.file}${
                    issue.line_start > 0
                      ? `:${issue.line_start}${
                          issue.line_end > issue.line_start ? `-${issue.line_end}` : ''
                        }`
                      : ''
                  }`
                : lang === 'en'
                  ? 'Whole Paper'
                  : '整篇论文'}
            </span>
            {context?.estimated_page != null && (
              <span className="rounded bg-purple-500/15 px-1.5 py-0.5 font-mono text-[10px] text-purple-300">
                P.{context.estimated_page}
              </span>
            )}
            <SeverityBadge severity={issue.severity} />
            <SourceBadge source={issue.source} />
            {issue.status !== 'open' && <IssueStatusBadge status={issue.status} />}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {commentMeta && commentMeta.total > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              <MessageSquare className="h-2.5 w-2.5 text-sky-400" />
              {commentMeta.total}
            </span>
          )}
          <ChevronRight className="h-4 w-4 text-[#6e7681] transition group-hover:translate-x-0.5 group-hover:text-[#c9d1d9]" />
        </div>
      </div>
    )
  }

  // Standalone PR row
  const { pr } = item

  return (
    <div
      data-issue-row={item.key}
      data-standalone-pr-id={pr.id}
      role="button"
      tabIndex={0}
      onClick={() => onOpenDetail(item)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenDetail(item)
        }
      }}
      className={`group flex cursor-pointer items-center gap-3 px-4 py-3 transition ${
        selected ? 'bg-sky-500/[0.07]' : 'hover:bg-[#1c222d]/60'
      }`}
    >
      <input
        type="checkbox"
        checked={selected}
        onClick={(e) => e.stopPropagation()}
        onChange={() => onToggleSelect(item.key)}
        aria-label={`Select proposal ${pr.id}`}
        className="h-3.5 w-3.5 shrink-0 rounded border-[#30363d] bg-[#0d1117] accent-sky-500"
      />

      <StandalonePrStatusIcon status={pr.status} />

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-semibold text-[#e6edf3] transition group-hover:text-sky-300">
            {getStandalonePrTitle(pr, lang)}
          </span>
          <PRStatusBadge status={pr.status} />
          {hasOverlap && (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
              <AlertTriangle className="h-2.5 w-2.5" />
              {t('pr.overlapTag')}
            </span>
          )}
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
          <span className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
            {pr.file}:{pr.line_start}
            {pr.line_end > pr.line_start ? `-${pr.line_end}` : ''}
          </span>
          <SourceBadge source={pr.author_persona} />
          <span className="font-mono text-[10px] text-[#6e7681]">#{pr.id}</span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        {commentMeta && commentMeta.total > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
            <MessageSquare className="h-2.5 w-2.5 text-sky-400" />
            {commentMeta.total}
          </span>
        )}
        <ChevronRight className="h-4 w-4 text-[#6e7681] transition group-hover:translate-x-0.5 group-hover:text-[#c9d1d9]" />
      </div>
    </div>
  )
}
