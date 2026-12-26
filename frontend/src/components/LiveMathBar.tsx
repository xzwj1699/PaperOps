import { useMemo } from 'react'
import katex from 'katex'
import { AlertCircle, Sigma, X } from 'lucide-react'
import { useI18n } from '../i18n'
import type { ExtractedMath } from '../utils/latexEditorUtils'

interface LiveMathBarProps {
  math: ExtractedMath | null
  enabled: boolean
  macros: Record<string, string>
  onDisable: () => void
}

export function LiveMathBar({
  math,
  enabled,
  macros,
  onDisable,
}: LiveMathBarProps) {
  const { t } = useI18n()

  const rendered = useMemo(() => {
    if (!enabled || !math) return null
    if (!math.latex.trim()) {
      return { empty: true as const, html: '', error: null }
    }
    try {
      // Clone macros because KaTeX may mutate the passed object during render
      const macroCopy: Record<string, string> = { ...macros }
      const html = katex.renderToString(math.latex, {
        displayMode: math.displayMode,
        throwOnError: true,
        strict: 'ignore',
        trust: false,
        macros: macroCopy,
      })
      return { empty: false as const, html, error: null }
    } catch (err) {
      const msg = err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/i, '') : ''
      return { empty: false as const, html: '', error: msg }
    }
  }, [enabled, math, macros])

  if (!enabled || !math || !rendered) return null

  const badgeLabel =
    math.kind === '$...$' || math.kind === '\\(...\\)' || math.kind === '$$...$$' || math.kind === '\\[...\\]'
      ? t('math.liveTitle')
      : math.kind

  return (
    <div
      data-live-math-bar="true"
      className="flex shrink-0 items-center justify-between gap-2.5 border-t border-indigo-500/30 bg-[#111622] px-3 py-2"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          title={t('math.liveTitle')}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-200"
        >
          <Sigma className="h-3 w-3 text-indigo-300" />
          {badgeLabel}
        </span>

        <div className="min-w-0 flex-1 overflow-x-auto py-0.5">
          {rendered.empty ? (
            <span className="text-xs text-[#6e7681]">{t('math.emptyMath')}</span>
          ) : rendered.error ? (
            <div className="flex items-center gap-1.5 text-xs text-amber-200">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="shrink-0 font-medium">{t('math.syntaxHint')}</span>
              <span className="truncate font-mono text-[11px] text-amber-300/80">
                {rendered.error}
              </span>
            </div>
          ) : (
            <div
              data-live-math-rendered="true"
              className="paperops-katex flex items-center"
              dangerouslySetInnerHTML={{ __html: rendered.html }}
            />
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={onDisable}
        aria-label="Hide live math preview"
        className="shrink-0 rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
