import {
  FileSearch,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Table2,
  X,
} from 'lucide-react'
import { useI18n } from '../../i18n'
import type { OutlineItem, RepoOutlineResponse } from '../../types'

interface WriteOutlinePaneProps {
  outlineData: RepoOutlineResponse | null
  filteredItems: OutlineItem[]
  activeOutlineId: string | null
  loadingOutline: boolean
  outlineFilter: string
  includeFloats: boolean
  onFilterChange: (value: string) => void
  onToggleIncludeFloats: () => void
  onRefresh: () => void
  onClickItem: (item: OutlineItem) => void
  onLocateInPdf: (file: string, line: number) => void
}

export function WriteOutlinePane({
  outlineData,
  filteredItems,
  activeOutlineId,
  loadingOutline,
  outlineFilter,
  includeFloats,
  onFilterChange,
  onToggleIncludeFloats,
  onRefresh,
  onClickItem,
  onLocateInPdf,
}: WriteOutlinePaneProps) {
  const { t } = useI18n()

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-write-outline-panel="true">
      {/* Outline Filter + Figures/Tables Toggle */}
      <div className="space-y-1.5 border-b border-[#262c36] bg-[#161b22]/60 p-2">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[#6e7681]" />
          <input
            type="text"
            data-write-outline-filter="true"
            value={outlineFilter}
            onChange={(e) => onFilterChange(e.target.value)}
            placeholder={t('write.outlineFilter')}
            className="w-full rounded border border-[#30363d] bg-[#0d1117] py-1 pr-6 pl-6 text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
          />
          {outlineFilter && (
            <button
              type="button"
              onClick={() => onFilterChange('')}
              className="absolute right-1.5 rounded p-0.5 text-[#6e7681] hover:text-[#e6edf3]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            data-write-outline-floats="true"
            onClick={onToggleIncludeFloats}
            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
              includeFloats
                ? 'border-purple-500/50 bg-purple-500/20 text-purple-200'
                : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <ImageIcon className="h-2.5 w-2.5" />
            {t('write.outlineIncludeFloats')}
          </button>

          <div className="flex min-w-0 items-center gap-1">
            {outlineData && (
              <span className="truncate text-[10px] text-[#6e7681]">
                {t('write.outlineSummary', {
                  sections: outlineData.stats.sections,
                  figures: outlineData.stats.figures,
                  tables: outlineData.stats.tables,
                })}
              </span>
            )}
            <button
              type="button"
              disabled={loadingOutline}
              onClick={onRefresh}
              title={t('topbar.refresh')}
              className="shrink-0 rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            >
              <RefreshCw
                className={`h-3 w-3 ${loadingOutline ? 'animate-spin' : ''}`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Hierarchical Outline List */}
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]">
        {loadingOutline && !outlineData ? (
          <div className="flex items-center justify-center gap-1.5 py-8 text-[11px] text-[#8b949e]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
            {t('write.outlineLoading')}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="px-2 py-8 text-center text-[11px] text-[#6e7681]">
            {outlineFilter.trim() ? t('write.outlineNoMatch') : t('write.outlineEmpty')}
          </div>
        ) : (
          <div className="space-y-0.5">
            {filteredItems.map((item) => {
              const isActive = item.id === activeOutlineId
              const isFloat = item.kind === 'figure' || item.kind === 'table'
              const indentPx = isFloat
                ? 14
                : Math.min(4, Math.max(0, (item.level || 1) - 1)) * 10
              return (
                <div
                  key={item.id}
                  data-write-outline-item={item.id}
                  style={{ paddingLeft: `${indentPx + 6}px` }}
                  onClick={() => onClickItem(item)}
                  title={`${item.title} (${item.file}:${item.line})`}
                  className={`group flex cursor-pointer items-center justify-between gap-1 rounded-md py-1.5 pr-1.5 transition ${
                    isActive
                      ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-500/35'
                      : 'text-[#c9d1d9] hover:bg-[#161b22]'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    {item.kind === 'figure' ? (
                      <ImageIcon className="h-3 w-3 shrink-0 text-purple-400" />
                    ) : item.kind === 'table' ? (
                      <Table2 className="h-3 w-3 shrink-0 text-cyan-400" />
                    ) : item.number ? (
                      <span
                        className={`shrink-0 font-mono text-[10px] font-semibold ${
                          isActive ? 'text-sky-300' : 'text-[#6e7681]'
                        }`}
                      >
                        {item.number}
                      </span>
                    ) : null}
                    <span
                      className={`truncate ${
                        item.kind === 'section' && item.level <= 1
                          ? 'font-semibold text-[#e6edf3]'
                          : ''
                      }`}
                    >
                      {item.title || item.raw_title}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <span className="hidden font-mono text-[9.5px] text-[#6e7681] group-hover:inline">
                      L{item.line}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onLocateInPdf(item.file, item.line)
                      }}
                      title={t('write.outlineLocatePdf')}
                      className="rounded p-0.5 text-[#6e7681] opacity-0 transition hover:bg-[#21262d] hover:text-purple-300 group-hover:opacity-100"
                    >
                      <FileSearch className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
