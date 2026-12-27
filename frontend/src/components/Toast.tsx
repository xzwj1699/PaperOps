import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastItem {
  id: string
  type: 'success' | 'error' | 'info'
  title: string
  detail?: string
  action?: ToastAction
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[]
  onDismiss: (id: string) => void
}) {
  if (toasts.length === 0) return null

  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-[600] flex max-w-md flex-col gap-2">
      {toasts.map((t) => {
        const icon =
          t.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          ) : t.type === 'error' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
          )

        const borderCls =
          t.type === 'success'
            ? 'border-emerald-500/35'
            : t.type === 'error'
              ? 'border-red-500/40'
              : 'border-sky-500/35'

        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-start gap-2.5 rounded-lg border ${borderCls} bg-[#161b22]/95 px-3.5 py-2.5 shadow-2xl backdrop-blur`}
          >
            {icon}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[#e6edf3]">{t.title}</div>
              {t.detail && (
                <div className="mt-0.5 break-all text-[11px] leading-relaxed text-[#8b949e]">
                  {t.detail}
                </div>
              )}
              {t.action && (
                <button
                  type="button"
                  data-toast-action="true"
                  onClick={() => {
                    t.action?.onClick()
                    onDismiss(t.id)
                  }}
                  className="mt-2 inline-flex items-center gap-1 rounded border border-sky-500/45 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition hover:bg-sky-500/25"
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button
              onClick={() => onDismiss(t.id)}
              className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
