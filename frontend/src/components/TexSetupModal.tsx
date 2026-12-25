import { useEffect, useState } from 'react'
import {
  Check,
  CloudDownload,
  Copy,
  FileText,
  Hammer,
  Loader2,
  RefreshCw,
  Terminal,
  X,
  Zap,
} from 'lucide-react'
import { useI18n } from '../i18n'
import type { TexStatus } from '../types'
import { copyToClipboard } from '../utils/clipboard'

interface TexSetupModalProps {
  open: boolean
  texStatus: TexStatus | null
  onClose: () => void
  onRecheck: () => Promise<TexStatus | null>
}

function CopyCommandRow({ cmd }: { cmd: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    await copyToClipboard(cmd)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5">
      <code className="truncate font-mono text-[11px] text-emerald-300">{cmd}</code>
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="inline-flex shrink-0 items-center gap-1 rounded border border-[#30363d] bg-[#161b22] px-2 py-0.5 text-[10px] font-medium text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-200"
      >
        {copied ? (
          <>
            <Check className="h-2.5 w-2.5 text-emerald-400" />
            {t('tex.copied')}
          </>
        ) : (
          <>
            <Copy className="h-2.5 w-2.5" />
            {t('tex.copy')}
          </>
        )}
      </button>
    </div>
  )
}

export function TexSetupModal({ open, texStatus, onClose, onRecheck }: TexSetupModalProps) {
  const { t } = useI18n()
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [open, onClose])

  if (!open) return null

  const handleRecheck = async () => {
    setChecking(true)
    try {
      const next = await onRecheck()
      if (next?.available) {
        onClose()
      }
    } finally {
      setChecking(false)
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#262c36] px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-purple-500/15 text-purple-300">
              <Hammer className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#e6edf3]">{t('tex.modalTitle')}</h2>
              <p className="mt-0.5 text-xs text-[#8b949e]">{t('tex.modalSubtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body: 3 Zero-Friction Paths */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          {/* Option A: Tectonic */}
          <div className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/[0.05] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-emerald-400" />
                <span className="text-xs font-semibold text-[#e6edf3]">{t('tex.optATitle')}</span>
              </div>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                {t('tex.optABadge')}
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-[#9da7b3]">{t('tex.optADesc')}</p>
            <CopyCommandRow cmd="paperops tex install --engine tectonic" />
            <div className="space-y-1 pt-0.5">
              <span className="text-[10px] text-[#8b949e]">{t('tex.optAAlt')}</span>
              <CopyCommandRow cmd="brew install tectonic" />
            </div>
          </div>

          {/* Option B: TinyTeX */}
          <div className="space-y-2 rounded-xl border border-sky-500/35 bg-sky-500/[0.05] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CloudDownload className="h-4 w-4 text-sky-400" />
                <span className="text-xs font-semibold text-[#e6edf3]">{t('tex.optBTitle')}</span>
              </div>
              <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                {t('tex.optBBadge')}
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-[#9da7b3]">{t('tex.optBDesc')}</p>
            <CopyCommandRow cmd="paperops tex install --engine tinytex" />
          </div>

          {/* Option C: Zero-Install / External PDF + Opt-In Docker */}
          <div className="space-y-2 rounded-xl border border-purple-500/35 bg-purple-500/[0.05] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-purple-400" />
                <span className="text-xs font-semibold text-[#e6edf3]">{t('tex.optCTitle')}</span>
              </div>
              <span className="rounded-full border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                {t('tex.optCBadge')}
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-[#9da7b3]">{t('tex.optCDesc')}</p>
            <div className="space-y-1 pt-0.5">
              <span className="text-[10px] text-[#8b949e]">
                {t('tex.optCDocker')}
                {texStatus?.docker_available ? ' (Docker detected ✓)' : ''}
              </span>
              <CopyCommandRow cmd="paperops compile --engine docker" />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#262c36] px-5 py-3">
          <div className="flex items-center gap-1.5 text-[11px] text-[#8b949e]">
            <Terminal className="h-3.5 w-3.5 text-[#6e7681]" />
            <span>{t('tex.doctorHint')}</span>
            <code className="rounded bg-[#0d1117] px-1.5 py-0.5 font-mono text-[10px] text-[#c9d1d9]">
              paperops tex doctor
            </code>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
            >
              {t('tex.close')}
            </button>
            <button
              type="button"
              disabled={checking}
              onClick={() => void handleRecheck()}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {checking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {checking ? t('tex.checking') : t('tex.recheck')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
