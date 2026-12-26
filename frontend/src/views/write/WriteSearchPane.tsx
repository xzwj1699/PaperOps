import type { RefObject } from 'react'
import { ChevronDown, ChevronRight, Loader2, Search, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { RepoSearchResponse } from '../../types'

function buildSearchHighlightParts(
  text: string,
  column: number,
  length: number,
  query: string,
  caseSensitive: boolean,
  isRegex: boolean,
): { before: string; match: string; after: string } | null {
  if (!text || length <= 0) return null
  let start = Math.max(0, column - 1)
  if (!isRegex && query) {
    const q = caseSensitive ? query : query.toLowerCase()
    const sub1 = text.slice(start, start + length)
    const sub0 = text.slice(Math.max(0, column), Math.max(0, column) + length)
    const cmp1 = caseSensitive ? sub1 : sub1.toLowerCase()
    const cmp0 = caseSensitive ? sub0 : sub0.toLowerCase()
    if (cmp1 !== q && cmp0 === q) {
      start = Math.max(0, column)
    }
  } else if (column === 0) {
    start = 0
  }
  if (start >= text.length) return null
  const end = Math.min(text.length, start + length)
  const ctxBefore = 12
  const sliceStart = Math.max(0, start - ctxBefore)
  const prefix = sliceStart > 0 ? '…' : ''
  return {
    before: prefix + text.slice(sliceStart, start),
    match: text.slice(start, end),
    after: text.slice(end, Math.min(text.length, end + 60)),
  }
}

interface WriteSearchPaneProps {
  searchInputRef: RefObject<HTMLInputElement | null>
  searchQuery: string
  caseSensitive: boolean
  regex: boolean
  loading: boolean
  error: string | null
  result: RepoSearchResponse | null
  collapsedFiles: Record<string, boolean>
  onQueryChange: (value: string) => void
  onToggleCaseSensitive: () => void
  onToggleRegex: () => void
  onToggleFileCollapsed: (file: string) => void
  onJumpToMatch: (file: string, line: number) => void
}

export function WriteSearchPane({
  searchInputRef,
  searchQuery,
  caseSensitive,
  regex,
  loading,
  error,
  result,
  collapsedFiles,
  onQueryChange,
  onToggleCaseSensitive,
  onToggleRegex,
  onToggleFileCollapsed,
  onJumpToMatch,
}: WriteSearchPaneProps) {
  const { t } = useI18n()

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Search Input + Aa / .* Toggles */}
      <div className="space-y-1.5 border-b border-[#262c36] bg-[#161b22]/60 p-2">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[#6e7681]" />
          <input
            ref={searchInputRef}
            type="text"
            data-write-search-input="true"
            value={searchQuery}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={t('write.searchPlaceholder')}
            className="w-full rounded border border-[#30363d] bg-[#0d1117] py-1 pr-6 pl-6 font-mono text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              className="absolute right-1.5 rounded p-0.5 text-[#6e7681] hover:text-[#e6edf3]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-search-case="true"
              onClick={onToggleCaseSensitive}
              title={t('write.searchCaseSensitive')}
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                caseSensitive
                  ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                  : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              Aa
            </button>
            <button
              type="button"
              data-search-regex="true"
              onClick={onToggleRegex}
              title={t('write.searchRegex')}
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                regex
                  ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                  : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              .*
            </button>
          </div>
          {loading && <Loader2 className="h-3 w-3 animate-spin text-sky-400" />}
          {!loading && result && (
            <span className="truncate text-[10px] text-[#8b949e]">
              {t('write.searchSummary', {
                n: result.total_matches,
                files: result.files.length,
              })}
            </span>
          )}
        </div>

        {error && (
          <div className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-[10px] text-red-200">
            {error}
          </div>
        )}

        {result?.truncated && (
          <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
            {t('write.searchTruncated', { n: result.total_matches })}
          </div>
        )}
      </div>

      {/* Grouped Search Results */}
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]">
        {!searchQuery.trim() ? (
          <div className="px-2 py-6 text-center text-[11px] text-[#6e7681]">
            {t('write.searchEmpty')}
          </div>
        ) : !loading && !error && result && result.files.length === 0 ? (
          <div className="px-2 py-6 text-center text-[11px] text-[#6e7681]">
            {t('write.searchNoResults')}
          </div>
        ) : (
          <div className="space-y-1.5">
            {(result?.files ?? []).map((group) => {
              const isCollapsed = Boolean(collapsedFiles[group.file])
              return (
                <div key={group.file} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => onToggleFileCollapsed(group.file)}
                    className="flex w-full items-center justify-between gap-1 rounded px-1.5 py-1 text-left font-mono text-[10px] font-semibold text-[#c9d1d9] hover:bg-[#161b22]"
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      {isCollapsed ? (
                        <ChevronRight className="h-3 w-3 shrink-0 text-[#6e7681]" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0 text-[#6e7681]" />
                      )}
                      <span className="truncate">{group.file}</span>
                    </span>
                    <span className="shrink-0 rounded-full bg-[#21262d] px-1.5 py-0.2 text-[9px] text-[#8b949e]">
                      {group.matches.length}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="space-y-0.5 pl-2">
                      {group.matches.map((m, idx) => {
                        const parts = buildSearchHighlightParts(
                          m.text,
                          m.column,
                          m.length,
                          searchQuery.trim(),
                          caseSensitive,
                          regex,
                        )
                        return (
                          <button
                            key={`${group.file}-${m.line}-${m.column}-${idx}`}
                            type="button"
                            data-write-search-match={`${group.file}:${m.line}`}
                            onClick={() => onJumpToMatch(group.file, m.line)}
                            className="flex w-full items-start gap-1.5 rounded px-1.5 py-1 text-left font-mono text-[10.5px] leading-snug text-[#8b949e] transition hover:bg-sky-500/15 hover:text-[#e6edf3]"
                          >
                            <span className="shrink-0 text-[10px] text-sky-400/80">
                              L{m.line}
                            </span>
                            <span className="min-w-0 truncate">
                              {parts ? (
                                <>
                                  {parts.before}
                                  <mark className="rounded-xs bg-amber-400/30 px-0.5 text-amber-200">
                                    {parts.match}
                                  </mark>
                                  {parts.after}
                                </>
                              ) : (
                                m.text
                              )}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
