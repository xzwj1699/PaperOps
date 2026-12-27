import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Copy,
  FileCode2,
  Flame,
  GraduationCap,
  Loader2,
  Radio,
  Scale,
  Settings2,
  Sparkles,
  UserCheck,
  Wand2,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { CustomSelect } from './CustomSelect'
import { useI18n } from '../i18n'
import type { CreateReviewRequestResponse, ReviewerPersona } from '../types'
import { copyToClipboard, WATCH_TRIGGER_CMD } from '../utils/clipboard'

interface SummonReviewModalProps {
  open: boolean
  repoId: string | null
  repoName?: string
  initialScope?: string
  fallbackSections?: string[]
  personas?: ReviewerPersona[]
  watcherConnected: boolean
  onClose: () => void
  onManagePersonas: () => void
  onSubmitted: (res: CreateReviewRequestResponse) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const COLOR_STYLES: Record<string, { activeCls: string; iconCls: string }> = {
  indigo: {
    activeCls: 'border-indigo-500/60 bg-indigo-500/12 text-indigo-100 ring-1 ring-indigo-500/35',
    iconCls: 'text-indigo-300',
  },
  amber: {
    activeCls: 'border-amber-500/60 bg-amber-500/12 text-amber-100 ring-1 ring-amber-500/35',
    iconCls: 'text-amber-300',
  },
  purple: {
    activeCls: 'border-purple-500/60 bg-purple-500/12 text-purple-100 ring-1 ring-purple-500/35',
    iconCls: 'text-purple-300',
  },
  rose: {
    activeCls: 'border-rose-500/60 bg-rose-500/12 text-rose-100 ring-1 ring-rose-500/35',
    iconCls: 'text-rose-300',
  },
  emerald: {
    activeCls:
      'border-emerald-500/60 bg-emerald-500/12 text-emerald-100 ring-1 ring-emerald-500/35',
    iconCls: 'text-emerald-300',
  },
  sky: {
    activeCls: 'border-sky-500/60 bg-sky-500/12 text-sky-100 ring-1 ring-sky-500/35',
    iconCls: 'text-sky-300',
  },
  cyan: {
    activeCls: 'border-cyan-500/60 bg-cyan-500/12 text-cyan-100 ring-1 ring-cyan-500/35',
    iconCls: 'text-cyan-300',
  },
}

function getPersonaIcon(persona: ReviewerPersona) {
  if (persona.id === 'devils-advocate' || persona.color === 'rose') return Flame
  if (persona.source_tag === 'advisor') return GraduationCap
  if (persona.source_tag === 'de_ai') return Wand2
  if (persona.source_tag === 'pc') return Scale
  return UserCheck
}

export function SummonReviewModal({
  open,
  repoId,
  repoName,
  initialScope,
  fallbackSections = [],
  personas: propPersonas = [],
  watcherConnected,
  onClose,
  onManagePersonas,
  onSubmitted,
  onToast,
}: SummonReviewModalProps) {
  const { lang, t } = useI18n()

  const [texFiles, setTexFiles] = useState<string[]>([])
  const [loadingFiles, setLoadingFiles] = useState(false)
  const [availablePersonas, setAvailablePersonas] = useState<ReviewerPersona[]>(propPersonas)
  const [loadingPersonas, setLoadingPersonas] = useState(false)
  const [scope, setScope] = useState<string>(initialScope || 'full')
  const [selectedPersonas, setSelectedPersonas] = useState<string[]>([])
  const [focusNote, setFocusNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [offlineResult, setOfflineResult] = useState<CreateReviewRequestResponse | null>(null)
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [copiedWatch, setCopiedWatch] = useState(false)

  const fallbackSectionsRef = useRef(fallbackSections)
  fallbackSectionsRef.current = fallbackSections
  const propPersonasRef = useRef(propPersonas)
  propPersonasRef.current = propPersonas

  useEffect(() => {
    if (!open || !repoId) return
    setScope(initialScope || 'full')
    setFocusNote('')
    setOfflineResult(null)
    setCopiedPrompt(false)
    setCopiedWatch(false)

    let cancelled = false
    setLoadingFiles(true)
    setLoadingPersonas(true)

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

    api
      .listPersonas(repoId)
      .then((list) => {
        if (cancelled) return
        const enabled = list.filter((p) => p.enabled)
        setAvailablePersonas(enabled)
        setSelectedPersonas(enabled.slice(0, 2).map((p) => p.id))
      })
      .catch(() => {
        if (cancelled) return
        const enabled = propPersonasRef.current.filter((p) => p.enabled)
        setAvailablePersonas(enabled)
        setSelectedPersonas(enabled.slice(0, 2).map((p) => p.id))
      })
      .finally(() => {
        if (!cancelled) setLoadingPersonas(false)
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
    setSelectedPersonas((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id],
    )
  }

  const canSubmit = Boolean(repoId) && (selectedPersonas.length > 0 || focusNote.trim().length > 0)

  const handleSubmit = async () => {
    if (!repoId || !canSubmit || submitting) return
    setSubmitting(true)
    try {
      const res = await api.createReviewRequest(repoId, {
        scope,
        personas: selectedPersonas,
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

  const selectableFiles =
    scope !== 'full' && !texFiles.includes(scope) ? [scope, ...texFiles] : texFiles

  return (
    <div
      data-summon-review-modal="true"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#262c36] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15 text-sky-300">
              <Sparkles className="h-3.5 w-3.5" />
            </div>
            <h2 className="text-sm font-semibold text-[#e6edf3]">
              {t('summon.title')}
              {repoName ? (
                <span className="ml-2 font-mono text-xs font-normal text-[#8b949e]">
                  · {repoName}
                </span>
              ) : null}
            </h2>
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
              {/* Scope Selector: compact inline segmented toggle + file dropdown */}
              <div
                data-summon-scope="true"
                data-scope-value={scope}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-[#c9d1d9]">
                    <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
                    {t('summon.scopeLabel')}
                  </span>

                  <div
                    role="group"
                    aria-label={t('summon.scopeLabel')}
                    className="po-select-segmented inline-flex shrink-0 items-center rounded-lg p-0.5 text-xs"
                  >
                    <button
                      type="button"
                      data-summon-scope-mode="full"
                      onClick={() => setScope('full')}
                      className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        scope === 'full' ? 'po-select-seg-active' : 'po-select-seg-idle'
                      }`}
                    >
                      {t('summon.scopeFull')}
                    </button>
                    <button
                      type="button"
                      data-summon-scope-mode="section"
                      disabled={selectableFiles.length === 0}
                      onClick={() => {
                        if (scope === 'full' && selectableFiles.length > 0) {
                          setScope(selectableFiles[0])
                        }
                      }}
                      className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        scope !== 'full' ? 'po-select-seg-active' : 'po-select-seg-idle'
                      }`}
                    >
                      {t('summon.scopeSection')}
                    </button>
                  </div>

                  {scope !== 'full' && (
                    <CustomSelect
                      value={scope}
                      onChange={setScope}
                      options={selectableFiles.map((file) => ({
                        value: file,
                        label: file,
                        icon: <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-75" />,
                      }))}
                      size="sm"
                      className="min-w-[200px] max-w-[340px] flex-1"
                      buttonClassName="font-mono"
                      menuMinWidth={240}
                      dataTestId="summon-scope-select"
                      ariaLabel={t('summon.scopeSection')}
                    />
                  )}
                </div>

                {loadingFiles && (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-[#8b949e]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {t('summon.loadingFiles')}
                  </span>
                )}
              </div>

              {/* Dynamic Multi-Select Persona Toggle Cards */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#c9d1d9]">
                    {t('summon.personasLabel')}
                  </span>
                  <button
                    type="button"
                    data-summon-manage-personas="true"
                    onClick={() => {
                      onClose()
                      onManagePersonas()
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-400 transition hover:text-sky-300"
                  >
                    <Settings2 className="h-3 w-3" />
                    {t('summon.managePersonas')}
                  </button>
                </div>

                {loadingPersonas && availablePersonas.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-lg border border-[#262c36] bg-[#0d1117] px-3.5 py-4 text-xs text-[#8b949e]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    {t('summon.loadingPersonas')}
                  </div>
                ) : availablePersonas.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[#30363d] bg-[#0d1117]/60 px-3.5 py-3 text-xs text-[#8b949e]">
                    {t('summon.noEnabledPersonas')}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {availablePersonas.map((persona) => {
                      const Icon = getPersonaIcon(persona)
                      const style = COLOR_STYLES[persona.color] ?? COLOR_STYLES.indigo
                      const active = selectedPersonas.includes(persona.id)
                      const title =
                        lang === 'en' ? persona.name : persona.name_zh || persona.name
                      const desc =
                        lang === 'en'
                          ? persona.description
                          : persona.description_zh || persona.description
                      return (
                        <button
                          key={persona.id}
                          type="button"
                          data-summon-persona={persona.id}
                          data-active={active ? 'true' : 'false'}
                          onClick={() => togglePersona(persona.id)}
                          className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                            active
                              ? style.activeCls
                              : 'border-[#262c36] bg-[#0d1117] text-[#8b949e] hover:border-[#3c4452] hover:text-[#e6edf3]'
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <Icon
                                className={`h-4 w-4 ${active ? style.iconCls : 'text-[#6e7681]'}`}
                              />
                              <span className="text-xs font-semibold text-current">{title}</span>
                            </div>
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] ${
                                active
                                  ? 'border-current bg-current/15'
                                  : 'border-[#30363d] bg-transparent'
                              }`}
                            >
                              {active && <Check className="h-2.5 w-2.5" />}
                            </span>
                          </div>
                          {desc && (
                            <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed opacity-80">
                              {desc}
                            </p>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}

                {selectedPersonas.length === 0 && (
                  <div className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
                    {t('summon.freeformHint')}
                  </div>
                )}
              </div>

              {/* Focus Note (required when 0 personas selected) */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#c9d1d9]">
                  {t('summon.focusLabel')}
                  {selectedPersonas.length === 0 && (
                    <span className="ml-1 text-red-400">*</span>
                  )}
                </label>
                <input
                  type="text"
                  data-summon-focus="true"
                  value={focusNote}
                  onChange={(e) => setFocusNote(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit) {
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
                disabled={submitting || !canSubmit}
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
