import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Sparkles,
  XCircle,
} from 'lucide-react'
import { useI18n } from '../../i18n'
import type { CompileDiagnostic, CompileReport } from '../../types'

interface WriteDiagnosticsDrawerProps {
  compile?: CompileReport | null
  diagnostics: CompileDiagnostic[]
  errorCount: number
  warningCount: number
  expanded: boolean
  canAskAgent: boolean
  sendingKey: string | null
  sentKeys: Record<string, boolean>
  onToggleExpanded: () => void
  onJumpToLine: (file: string, line: number) => void
  onAskAgentFix: (diag: CompileDiagnostic, key: string) => void
}

export function WriteDiagnosticsDrawer({
  compile,
  diagnostics,
  errorCount,
  warningCount,
  expanded,
  canAskAgent,
  sendingKey,
  sentKeys,
  onToggleExpanded,
  onJumpToLine,
  onAskAgentFix,
}: WriteDiagnosticsDrawerProps) {
  const { t } = useI18n()

  return (
    <div
      data-write-diagnostics="true"
      className="shrink-0 border-t border-[#262c36] bg-[#11161f]"
    >
      <button
        type="button"
        data-write-diagnostics-toggle="true"
        onClick={onToggleExpanded}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11px] transition hover:bg-[#161b22]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-semibold text-[#c9d1d9]">{t('write.diagTitle')}</span>
          {!compile ? (
            <span className="text-[#6e7681]">{t('write.diagNoData')}</span>
          ) : compile.ok && errorCount === 0 && warningCount === 0 ? (
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              {t('write.diagOk')} · {compile.pages ?? '?'}p · {compile.overfull_count} ovf
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {errorCount > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.2 text-[10px] font-semibold text-red-200">
                  <XCircle className="h-3 w-3 text-red-400" />
                  {t('write.diagErrors', { n: errorCount })}
                </span>
              )}
              {warningCount > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.2 text-[10px] font-semibold text-amber-200">
                  <AlertTriangle className="h-3 w-3 text-amber-400" />
                  {t('write.diagWarnings', { n: warningCount })}
                </span>
              )}
              {compile.ok && errorCount === 0 && (
                <span className="text-[10px] text-[#8b949e]">
                  {compile.pages != null ? `${compile.pages}p` : ''} · {compile.overfull_count} ovf
                </span>
              )}
            </div>
          )}
        </div>
        <span className="shrink-0 text-[#6e7681]">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5" />
          )}
        </span>
      </button>

      {expanded && (
        <div className="max-h-44 overflow-y-auto border-t border-[#21262d] bg-[#0d1117] px-2 py-1.5">
          {diagnostics.length === 0 ? (
            <div className="px-2 py-2 text-[11px] text-[#6e7681]">
              {compile ? t('write.diagEmpty') : t('write.diagNoData')}
            </div>
          ) : (
            <div className="space-y-1">
              {diagnostics.map((diag, idx) => {
                const diagKey = `${diag.severity}-${diag.kind}-${diag.file ?? ''}-${diag.line ?? ''}-${idx}`
                const canJump = Boolean(diag.file && diag.line && diag.line > 0)
                const isError = diag.severity === 'error'
                const alreadySent = Boolean(sentKeys[diagKey])
                const isSending = sendingKey === diagKey
                return (
                  <div
                    key={diagKey}
                    data-write-diagnostic-row="true"
                    data-diag-severity={diag.severity}
                    className={`flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-[11px] transition ${
                      isError
                        ? 'border-red-500/25 bg-red-500/5 hover:border-red-500/45'
                        : 'border-amber-500/20 bg-amber-500/5 hover:border-amber-500/40'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={!canJump}
                      onClick={() => {
                        if (diag.file && diag.line) {
                          onJumpToLine(diag.file, diag.line)
                        }
                      }}
                      className={`flex min-w-0 flex-1 items-start gap-2 text-left ${
                        canJump ? 'cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      {isError ? (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {diag.file && (
                            <span className="shrink-0 rounded bg-[#21262d] px-1.5 py-0.2 font-mono text-[10px] text-sky-300">
                              {diag.file}
                              {diag.line ? `:${diag.line}` : ''}
                            </span>
                          )}
                          <span className="rounded bg-[#161b22] px-1 py-0.2 font-mono text-[9.5px] uppercase text-[#8b949e]">
                            {diag.kind}
                          </span>
                        </div>
                        <p className="mt-0.5 break-words font-mono text-[10.5px] leading-snug text-[#c9d1d9]">
                          {diag.message}
                        </p>
                      </div>
                    </button>

                    {isError && canAskAgent && (
                      <button
                        type="button"
                        data-diag-ask-agent="true"
                        disabled={isSending || alreadySent}
                        onClick={() => onAskAgentFix(diag, diagKey)}
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[10px] font-semibold transition ${
                          alreadySent
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                            : 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 disabled:opacity-50'
                        }`}
                      >
                        {isSending ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : alreadySent ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Sparkles className="h-3 w-3 text-sky-300" />
                        )}
                        {alreadySent ? t('write.diagSentAgent') : t('write.diagAskAgent')}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
