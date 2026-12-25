import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Copy,
  FileCode2,
  GraduationCap,
  Loader2,
  Radio,
  Scale,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { CreateReviewRequestResponse } from '../types'
import { copyToClipboard, WATCH_TRIGGER_CMD } from '../utils/clipboard'

interface SummonReviewModalProps {
  open: boolean
  repoId: string | null
  repoName?: string
  initialScope?: string
  fallbackSections?: string[]
  watcherConnected: boolean
  onClose: () => void
  onSubmitted: (res: CreateReviewRequestResponse) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const PERSONA_CARDS = [
  {
    id: 'advisor',
    titleKey: 'summon.personaAdvisorTitle',
    descKey: 'summon.personaAdvisorDesc',
    icon: GraduationCap,
    activeCls: 'border-amber-500/60 bg-amber-500/12 text-amber-100 ring-1 ring-amber-500/35',
    iconCls: 'text-amber-300',
  },
  {
    id: 'pc',
    titleKey: 'summon.personaPcTitle',
    descKey: 'summon.personaPcDesc',
    icon: Scale,
    activeCls: 'border-indigo-500/60 bg-indigo-500/12 text-indigo-100 ring-1 ring-indigo-500/35',
    iconCls: 'text-indigo-300',
  },
  {
    id: 'de_ai',
    titleKey: 'summon.personaDeAiTitle',
    descKey: 'summon.personaDeAiDesc',
    icon: Wand2,
    activeCls: 'border-fuchsia-500/60 bg-fuchsia-500/12 text-fuchsia-100 ring-1 ring-fuchsia-500/35',
    iconCls: 'text-fuchsia-300',
  },
] as const

export function SummonReviewModal({
  open,
  repoId,
  repoName,
  initialScope,
  fallbackSections = [],
  watcherConnected,
  onClose,
  onSubmitted,
  onToast,
}: SummonReviewModalProps) {
  const { t } = useI18n()

  const [texFiles, setTexFiles] = useState<string[]>([])
  const [loadingFiles, setLoadingFiles] = useState(false)
  const [scope, setScope] = useState<string>(initialScope || 'full')
  const [personas, setPersonas] = useState<string[]>(['advisor', 'pc'])
  const [focusNote, setFocusNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [offlineResult, setOfflineResult] = useState<CreateReviewRequestResponse | null>(null)
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [copiedWatch, setCopiedWatch] = useState(false)

  const fallbackSectionsRef = useRef(fallbackSections)
  fallbackSectionsRef.current = fallbackSections

  useEffect(() => {
    if (!open || !repoId) return
    setScope(initialScope || 'full')
    setFocusNote('')
    setOfflineResult(null)
    setCopiedPrompt(false)
    setCopiedWatch(false)

    let cancelled = false
    setLoadingFiles(true)
    api
      .listRepoFiles(repoId)
      .then((res) => {
        if (!cancelled) {
          setTexFiles(res.tex_files ?? [])
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTexFiles(fallbackSectionsRef.current)
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFiles(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, repoId, initialScope])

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

  const togglePersona = (id: string) => {
    setPersonas((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((p) => p !== id) : prev
      }
      return [...prev, id]
    })
  }

  const handleSubmit = async () => {
    if (!repoId || personas.length === 0 || submitting) return
    setSubmitting(true)
    try {
      const res = await api.createReviewRequest(repoId, {
        scope,
        personas,
        focus_note: focusNote.trim(),
      })
      onSubmitted(res)
      if (res.watcher_connected) {
        onClose()
      } else {
        setOfflineResult(res)
      }
    } catch (err) {
      onToast(
        'error',
        t('summon.title'),
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleCopyPrompt = async () => {
    if (!offlineResult?.fallback_prompt) return
    await copyToClipboard(offlineResult.fallback_prompt)
    setCopiedPrompt(true)
    onToast('success', t('summon.copiedPrompt'))
    setTimeout(() => setCopiedPrompt(false), 2000)
  }

  const handleCopyWatch = async () => {
    await copyToClipboard(WATCH_TRIGGER_CMD)
    setCopiedWatch(true)
    onToast('success', t('summon.copiedWatch'))
    setTimeout(() => setCopiedWatch(false), 2000)
  }

  // Merge scope if initialScope wasn't in texFiles yet
  const selectableFiles =
    scope !== 'full' && !texFiles.includes(scope) ? [scope, ...texFiles] : texFiles

  return (
    <div
      data-summon-review-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#262c36] px-5 py-4">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15 text-sky-300">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#e6edf3]">
                {t('summon.title')}
                {repoName ? (
                  <span className="ml-2 font-mono text-xs font-normal text-[#8b949e]">
                    · {repoName}
                  </span>
                ) : null}
              </h2>
              <p className="mt-0.5 text-[11px] text-[#8b949e]">{t('summon.subtitle')}</p>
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

        {/* Body */}
        <div className="space-y-4 overflow-y-auto px-5 py-4">
          {offlineResult ? (
            /* Offline Fallback Prompt Panel */
            <div className="space-y-3">
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
                <div className="font-semibold">{t('summon.offlineReadyTitle')}</div>
                <p className="mt-1 text-[11px] text-amber-200/85">
                  {t('summon.offlineReadyDesc')}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyPrompt()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  {copiedPrompt ? (
                    <Check className="h-3.5 w-3.5 text-emerald-200" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedPrompt ? t('summon.copiedPrompt') : t('summon.copyPrompt')}
                </button>

                <button
                  type="button"
                  onClick={() => void handleCopyWatch()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
                >
                  {copiedWatch ? (
                    <Check className="h-3.5 w-3.5 text-emerald-300" />
                  ) : (
                    <Radio className="h-3.5 w-3.5" />
                  )}
                  {copiedWatch ? t('summon.copiedWatch') : t('summon.copyWatch')}
                </button>
              </div>

              <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[#30363d] bg-[#0d1117] p-3.5 font-mono text-[11px] leading-relaxed text-[#c9d1d9]">
                {offlineResult.fallback_prompt}
              </pre>
            </div>
          ) : (
            <>
              {/* Scope Selector */}
              <div className="space-y-1.5">
                <label className="flex items-center justify-between text-xs font-medium text-[#c9d1d9]">
                  <span className="flex items-center gap-1.5">
                    <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
                    {t('summon.scopeLabel')}
                  </span>
                  {loadingFiles && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-[#8b949e]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      {t('summon.loadingFiles')}
                    </span>
                  )}
                </label>

                <select
                  data-summon-scope="true"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  className="w-full rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2 text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                >
                  <option value="full">{t('summon.scopeFull')}</option>
                  {selectableFiles.map((file) => (
                    <option key={file} value={file}>
                      {file}
                    </option>
                  ))}
                </select>
              </div>

              {/* Multi-Select Persona Toggle Cards */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-[#c9d1d9]">
                  {t('summon.personasLabel')}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {PERSONA_CARDS.map((card) => {
                    const Icon = card.icon
                    const active = personas.includes(card.id)
                    return (
                      <button
                        key={card.id}
                        type="button"
                        data-summon-persona={card.id}
                        data-active={active ? 'true' : 'false'}
                        onClick={() => togglePersona(card.id)}
                        className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                          active
                            ? card.activeCls
                            : 'border-[#262c36] bg-[#0d1117] text-[#8b949e] hover:border-[#3c4452] hover:text-[#e6edf3]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <Icon
                            className={`h-4 w-4 ${active ? card.iconCls : 'text-[#6e7681]'}`}
                          />
                          <span
                            className={`flex h-4 w-4 items-center justify-center rounded-full border text-[10px] ${
                              active
                                ? 'border-current bg-current/15'
                                : 'border-[#30363d] bg-transparent'
                            }`}
                          >
                            {active && <Check className="h-2.5 w-2.5" />}
                          </span>
                        </div>
                        <div className="mt-2 text-xs font-semibold">{t(card.titleKey)}</div>
                        <p className="mt-1 text-[11px] leading-relaxed opacity-80">
                          {t(card.descKey)}
                        </p>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Optional 1-line Focus Note */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#c9d1d9]">
                  {t('summon.focusLabel')}
                </label>
                <input
                  type="text"
                  data-summon-focus="true"
                  value={focusNote}
                  onChange={(e) => setFocusNote(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void handleSubmit()
                    }
                  }}
                  placeholder={t('summon.focusPlaceholder')}
                  className="w-full rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>

              {/* Watcher Status Hint */}
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px] ${
                  watcherConnected
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : 'border-[#30363d] bg-[#0d1117]/80 text-[#8b949e]'
                }`}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    watcherConnected
                      ? 'bg-emerald-400 shadow-[0_0_6px_#34d399]'
                      : 'border border-zinc-400 bg-zinc-700'
                  }`}
                />
                <span>
                  {watcherConnected ? t('summon.liveHint') : t('summon.offlineHint')}
                </span>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[#262c36] bg-[#0d1117]/60 px-5 py-3">
          {offlineResult ? (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-[#21262d] px-4 py-1.5 text-xs font-semibold text-[#e6edf3] hover:bg-[#2a313c]"
            >
              {t('summon.done')}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
              >
                {t('tex.close')}
              </button>
              <button
                type="button"
                data-summon-submit="true"
                disabled={submitting || personas.length === 0 || !repoId}
                onClick={() => void handleSubmit()}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-sky-500 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('summon.submitting')}
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    {watcherConnected ? t('summon.submitLive') : t('summon.submitOffline')}
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
