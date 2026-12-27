import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import katex from 'katex'
import { Search, X } from 'lucide-react'
import { useI18n } from '../i18n'
import {
  LATEX_MATH_SYMBOLS,
  loadRecentSymbolIds,
  MATH_SYMBOL_CATEGORIES,
  recordRecentSymbol,
  type LatexSymbolItem,
  type MathSymbolCategory,
} from '../utils/latexSymbols'

interface MathSymbolPopoverProps {
  open: boolean
  anchorRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onSelectSymbol: (sym: LatexSymbolItem) => void
}

const SYMBOL_BY_ID = new Map(LATEX_MATH_SYMBOLS.map((s) => [s.id, s]))

// Pre-render KaTeX HTML cache once in memory (100% offline, instant tab switches)
const KATEX_TILE_CACHE = new Map<string, string>()
function renderSymbolTileHtml(latex: string): string {
  const cached = KATEX_TILE_CACHE.get(latex)
  if (cached !== undefined) return cached
  let html = ''
  try {
    html = katex.renderToString(latex, {
      displayMode: false,
      throwOnError: false,
      strict: 'ignore',
    })
  } catch {
    html = latex
  }
  KATEX_TILE_CACHE.set(latex, html)
  return html
}

export function MathSymbolPopover({
  open,
  anchorRef,
  onClose,
  onSelectSymbol,
}: MathSymbolPopoverProps) {
  const { lang, t } = useI18n()
  const [query, setQuery] = useState('')
  const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentSymbolIds())
  const [category, setCategory] = useState<MathSymbolCategory>(() =>
    loadRecentSymbolIds().length > 0 ? 'recent' : 'greek',
  )
  const [hovered, setHovered] = useState<LatexSymbolItem | null>(null)
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 120,
    left: 260,
    width: 440,
  })
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    const updatePosition = () => {
      const anchor = anchorRef.current
      const vw = window.innerWidth
      const vh = window.innerHeight
      const popW = Math.min(440, vw - 24)
      const popH = 380
      if (!anchor) {
        setCoords({ top: 120, left: Math.max(12, (vw - popW) / 2), width: popW })
        return
      }
      const rect = anchor.getBoundingClientRect()
      let left = rect.left
      if (left + popW > vw - 12) {
        left = vw - popW - 12
      }
      left = Math.max(12, left)

      let top = rect.bottom + 6
      if (top + popH > vh - 12) {
        top = Math.max(12, rect.top - popH - 6)
      }
      setCoords({ top, left, width: popW })
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, anchorRef])

  useEffect(() => {
    if (!open) return
    const latestRecent = loadRecentSymbolIds()
    setRecentIds(latestRecent)
    setQuery('')
    setHovered(null)
    if (category === 'recent' && latestRecent.length === 0) {
      setCategory('greek')
    }
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 20)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Escape & outside click close
  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-write-symbols-btn="true"]')) return
      if (popoverRef.current && !popoverRef.current.contains(target)) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    window.addEventListener('mousedown', handleClickOutside)
    return () => {
      window.removeEventListener('keydown', handleKey, true)
      window.removeEventListener('mousedown', handleClickOutside)
    }
  }, [open, onClose])

  const visibleSymbols = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q) {
      return LATEX_MATH_SYMBOLS.filter(
        (s) =>
          s.cmd.toLowerCase().includes(q) ||
          s.keywords.toLowerCase().includes(q) ||
          s.id.toLowerCase().includes(q),
      )
    }
    if (category === 'recent') {
      return recentIds
        .map((id) => SYMBOL_BY_ID.get(id))
        .filter((s): s is LatexSymbolItem => Boolean(s))
    }
    return LATEX_MATH_SYMBOLS.filter((s) => s.category === category)
  }, [category, query, recentIds])

  if (!open) return null

  const handlePick = (sym: LatexSymbolItem) => {
    const updated = recordRecentSymbol(sym.id)
    setRecentIds(updated)
    onSelectSymbol(sym)
  }

  return createPortal(
    <div
      ref={popoverRef}
      data-math-symbol-popover="true"
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${coords.width}px`,
      }}
      className="z-[400] overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
    >
      {/* Search Header */}
      <div className="flex items-center gap-2 border-b border-[#262c36] bg-[#11161f] px-3 py-2">
        <div className="relative flex flex-1 items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#6e7681]" />
          <input
            ref={searchInputRef}
            type="text"
            data-math-symbol-search="true"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('math.searchPlaceholder')}
            className="w-full rounded-md border border-[#30363d] bg-[#0d1117] py-1 pr-7 pl-8 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-1.5 rounded p-0.5 text-[#6e7681] hover:text-[#e6edf3]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close math symbols"
          className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Category Tabs (hidden while actively searching across all categories) */}
      {!query.trim() && (
        <div className="flex flex-wrap items-center gap-1 border-b border-[#262c36] bg-[#0f141c] px-2.5 py-1.5">
          {MATH_SYMBOL_CATEGORIES.map((cat) => {
            const active = category === cat.id
            return (
              <button
                key={cat.id}
                type="button"
                data-math-category={cat.id}
                onClick={() => setCategory(cat.id)}
                className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[10.5px] font-medium transition ${
                  active
                    ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40'
                    : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                }`}
              >
                {lang === 'en' ? cat.labelEn : cat.labelZh}
              </button>
            )
          })}
        </div>
      )}

      {/* Symbol Grid */}
      <div className="max-h-64 overflow-y-auto p-2.5">
        {visibleSymbols.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#6e7681]">
            {query.trim() ? t('math.noMatch') : t('math.emptyRecent')}
          </div>
        ) : (
          <div
            className={`grid gap-1.5 ${
              category === 'formats' && !query.trim()
                ? 'grid-cols-4'
                : 'grid-cols-6'
            }`}
          >
            {visibleSymbols.map((sym) => {
              const isWide =
                sym.category === 'formats' &&
                (sym.id === 'pmatrix' ||
                  sym.id === 'bmatrix' ||
                  sym.id === 'cases' ||
                  sym.id === 'aligned')
              return (
                <button
                  key={sym.id}
                  type="button"
                  data-math-symbol-id={sym.id}
                  onMouseEnter={() => setHovered(sym)}
                  onFocus={() => setHovered(sym)}
                  onClick={() => handlePick(sym)}
                  title={`${sym.cmd}${sym.pkg ? ` (${sym.pkg})` : ''}`}
                  className={`paperops-katex-tile flex items-center justify-center rounded-lg border border-[#262c36] bg-[#0d1117] px-1.5 py-2 text-[#e6edf3] transition hover:border-sky-500/60 hover:bg-sky-500/12 ${
                    isWide ? 'col-span-2 min-h-[46px]' : 'min-h-[38px]'
                  }`}
                >
                  <span
                    className="pointer-events-none overflow-hidden"
                    dangerouslySetInnerHTML={{
                      __html: renderSymbolTileHtml(sym.previewLatex),
                    }}
                  />
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Footer Info Bar */}
      <div className="flex items-center justify-between gap-2 border-t border-[#262c36] bg-[#11161f] px-3 py-1.5 text-[11px]">
        {hovered ? (
          <>
            <code className="truncate font-mono text-sky-300">
              {hovered.cmd.replace(/\n/g, ' ')}
            </code>
            {hovered.pkg && (
              <span className="shrink-0 whitespace-nowrap rounded-full border border-purple-500/40 bg-purple-500/15 px-2 py-0.2 font-mono text-[10px] text-purple-200">
                {t('math.pkgHint', { pkg: hovered.pkg })}
              </span>
            )}
          </>
        ) : (
          <span className="text-[#6e7681]">
            {lang === 'en'
              ? 'Click any symbol to insert at cursor (wraps selection when applicable)'
              : '点击任意符号即可插入到光标处（选中文本时自动包裹）'}
          </span>
        )}
      </div>
    </div>,
    document.body,
  )
}
