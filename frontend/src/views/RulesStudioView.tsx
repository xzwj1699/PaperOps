import { useEffect, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileUp,
  Flame,
  GraduationCap,
  Loader2,
  Pencil,
  Plus,
  Scale,
  Trash2,
  UserCheck,
  Users,
  Wand2,
  X,
} from 'lucide-react'
import { SourceBadge } from '../components/Badge'
import { CustomSelect } from '../components/CustomSelect'
import { useI18n } from '../i18n'
import type {
  CreatePersonaPayload,
  CreateRulePayload,
  ImportPersonaPayload,
  PersonaScope,
  PersonaSourceTag,
  ReviewerPersona,
  StyleRule,
  UpdatePersonaPayload,
} from '../types'

interface RulesStudioViewProps {
  repoId?: string | null
  rules: StyleRule[]
  personas: ReviewerPersona[]
  loading: boolean
  loadingPersonas?: boolean
  initialSubTab?: 'personas' | 'rules'
  onToggleRule: (ruleId: string, enabled: boolean) => Promise<void>
  onCreateRule: (payload: CreateRulePayload) => Promise<void>
  onDeleteRule: (ruleId: string) => Promise<void>
  onRefreshRules?: () => Promise<void>
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
  onCreatePersona: (payload: CreatePersonaPayload) => Promise<void>
  onImportPersona: (payload: ImportPersonaPayload) => Promise<void>
  onUpdatePersona: (personaId: string, patch: UpdatePersonaPayload) => Promise<void>
  onDeletePersona: (personaId: string) => Promise<void>
  onExportPersona: (personaId: string) => Promise<void>
}

const PERSONA_COLORS = [
  { id: 'indigo', swatch: 'bg-indigo-400', accent: 'border-l-indigo-400', icon: 'text-indigo-300' },
  { id: 'amber', swatch: 'bg-amber-400', accent: 'border-l-amber-400', icon: 'text-amber-300' },
  { id: 'purple', swatch: 'bg-purple-400', accent: 'border-l-purple-400', icon: 'text-purple-300' },
  { id: 'rose', swatch: 'bg-rose-400', accent: 'border-l-rose-400', icon: 'text-rose-300' },
  { id: 'emerald', swatch: 'bg-emerald-400', accent: 'border-l-emerald-400', icon: 'text-emerald-300' },
  { id: 'sky', swatch: 'bg-sky-400', accent: 'border-l-sky-400', icon: 'text-sky-300' },
  { id: 'cyan', swatch: 'bg-cyan-400', accent: 'border-l-cyan-400', icon: 'text-cyan-300' },
] as const

function getPersonaAccent(color: string) {
  return PERSONA_COLORS.find((c) => c.id === color) ?? PERSONA_COLORS[0]
}

function getPersonaIcon(persona: ReviewerPersona) {
  if (persona.id === 'devils-advocate' || persona.color === 'rose') return Flame
  if (persona.source_tag === 'advisor') return GraduationCap
  if (persona.source_tag === 'de_ai') return Wand2
  if (persona.source_tag === 'pc') return Scale
  return UserCheck
}

export function RulesStudioView({
  repoId,
  personas,
  loadingPersonas = false,
  onCreatePersona,
  onImportPersona,
  onUpdatePersona,
  onDeletePersona,
  onExportPersona,
}: RulesStudioViewProps) {
  const { lang, t } = useI18n()

  // --- Personas Studio State ---
  const [expandedPromptIds, setExpandedPromptIds] = useState<Set<string>>(new Set())
  const [personaBusyId, setPersonaBusyId] = useState<string | null>(null)

  // Create / Edit Persona Modal
  const [personaModalOpen, setPersonaModalOpen] = useState(false)
  const [editingPersona, setEditingPersona] = useState<ReviewerPersona | null>(null)
  const [pName, setPName] = useState('')
  const [pNameZh, setPNameZh] = useState('')
  const [pDesc, setPDesc] = useState('')
  const [pColor, setPColor] = useState<string>('indigo')
  const [pSourceTag, setPSourceTag] = useState<PersonaSourceTag>('pc')
  const [pScope, setPScope] = useState<PersonaScope>('personal')
  const [pPrompt, setPPrompt] = useState('')
  const [pSaving, setPSaving] = useState(false)
  const [pError, setPError] = useState<string | null>(null)

  // Import SKILL.md / Markdown Modal
  const [importModalOpen, setImportModalOpen] = useState(false)
  const [importFilename, setImportFilename] = useState('')
  const [importContent, setImportContent] = useState('')
  const [importScope, setImportScope] = useState<PersonaScope>('personal')
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)

  // Global Escape handler for any open modal inside this studio
  const anyModalOpen = personaModalOpen || importModalOpen
  useEffect(() => {
    if (!anyModalOpen) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setPersonaModalOpen(false)
        setImportModalOpen(false)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [anyModalOpen])

  // --- Persona Handlers ---
  const openCreatePersona = () => {
    setEditingPersona(null)
    setPName('')
    setPNameZh('')
    setPDesc('')
    setPColor('indigo')
    setPSourceTag('pc')
    setPScope('personal')
    setPPrompt('')
    setPError(null)
    setPersonaModalOpen(true)
  }

  const openEditPersona = (persona: ReviewerPersona) => {
    setEditingPersona(persona)
    setPName(persona.name)
    setPNameZh(persona.name_zh || '')
    setPDesc(lang === 'en' ? persona.description : persona.description_zh || persona.description)
    setPColor(persona.color || 'indigo')
    setPSourceTag(persona.source_tag || 'pc')
    setPScope(persona.scope)
    setPPrompt(persona.prompt)
    setPError(null)
    setPersonaModalOpen(true)
  }

  const handleSavePersona = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pName.trim() || !pPrompt.trim()) {
      setPError(
        lang === 'en'
          ? 'Please provide both a persona name and prompt instructions'
          : '请填写角色名称和审稿提示词',
      )
      return
    }
    setPSaving(true)
    setPError(null)
    try {
      if (editingPersona) {
        await onUpdatePersona(editingPersona.id, {
          name: pName.trim(),
          name_zh: pNameZh.trim() || pName.trim(),
          description: pDesc.trim(),
          description_zh: pDesc.trim(),
          color: pColor,
          source_tag: pSourceTag,
          prompt: pPrompt.trim(),
        })
      } else {
        await onCreatePersona({
          name: pName.trim(),
          name_zh: pNameZh.trim() || pName.trim(),
          description: pDesc.trim(),
          description_zh: pDesc.trim(),
          color: pColor,
          source_tag: pSourceTag,
          scope: pScope === 'repo' && repoId ? 'repo' : 'personal',
          repo_id: pScope === 'repo' ? repoId : undefined,
          prompt: pPrompt.trim(),
          origin: 'custom',
        })
      }
      setPersonaModalOpen(false)
    } catch (err) {
      setPError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to save persona'
            : '保存审稿角色失败',
      )
    } finally {
      setPSaving(false)
    }
  }

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      setImportFilename(file.name)
      setImportContent(text)
      setImportError(null)
    } catch {
      setImportError(lang === 'en' ? 'Failed to read file' : '读取本地文件失败')
    }
  }

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!importContent.trim()) {
      setImportError(
        lang === 'en'
          ? 'Upload a file or paste Markdown / SKILL.md content'
          : '请上传文件或粘贴 Markdown / SKILL.md 内容',
      )
      return
    }
    setImporting(true)
    setImportError(null)
    try {
      await onImportPersona({
        content: importContent,
        filename: importFilename.trim() || undefined,
        scope: importScope === 'repo' && repoId ? 'repo' : 'personal',
        repo_id: importScope === 'repo' ? repoId : undefined,
      })
      setImportContent('')
      setImportFilename('')
      setImportModalOpen(false)
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Import failed'
            : '导入角色失败',
      )
    } finally {
      setImporting(false)
    }
  }

  const handleTogglePersona = async (persona: ReviewerPersona) => {
    setPersonaBusyId(persona.id)
    try {
      await onUpdatePersona(persona.id, { enabled: !persona.enabled })
    } finally {
      setPersonaBusyId(null)
    }
  }

  const handleDeletePersonaClick = async (persona: ReviewerPersona) => {
    setPersonaBusyId(persona.id)
    try {
      await onDeletePersona(persona.id)
    } finally {
      setPersonaBusyId(null)
    }
  }

  const handleExportPersonaClick = async (persona: ReviewerPersona) => {
    setPersonaBusyId(persona.id)
    try {
      await onExportPersona(persona.id)
    } finally {
      setPersonaBusyId(null)
    }
  }

  const togglePromptExpand = (id: string) => {
    setExpandedPromptIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const enabledPersonaCount = personas.filter((p) => p.enabled).length

  const scopeBadgeLabel = (sc: PersonaScope) => {
    if (sc === 'builtin') return t('personas.scopeBuiltin')
    if (sc === 'repo') return t('personas.scopeRepo')
    return t('personas.scopePersonal')
  }

  const originBadgeLabel = (origin: string) => {
    const low = (origin || '').toLowerCase()
    if (low.includes('import') || low.includes('skill') || low.endsWith('.md')) {
      return t('personas.originImported')
    }
    if (low === 'custom') return t('personas.originCustom')
    return null
  }

  return (
    <div className="flex h-full flex-col">
      {/* Focused Reviewer Personas Header */}
      <div className="space-y-3 border-b border-[#262c36] bg-[#161b22]/80 px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
              <Users className="h-4 w-4 text-sky-400" />
              {t('rules.title')}
            </h2>
            <span className="rounded-full bg-[#0d1117] px-2 py-0.5 font-mono text-[10px] text-[#8b949e] ring-1 ring-[#30363d]">
              {enabledPersonaCount}/{personas.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-persona-import-btn="true"
              onClick={() => {
                setImportError(null)
                setImportModalOpen(true)
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/45 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
            >
              <FileUp className="h-3.5 w-3.5" />
              {t('personas.importBtn')}
            </button>

            <button
              type="button"
              data-persona-new-btn="true"
              onClick={openCreatePersona}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('personas.newBtn')}
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {loadingPersonas && personas.length === 0 ? (
            <div className="flex items-center justify-center py-16 text-xs text-[#8b949e]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
              {t('personas.loading')}
            </div>
          ) : personas.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 py-14 text-center text-xs text-[#8b949e]">
              {t('personas.empty')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
              {personas.map((persona) => {
                const accent = getPersonaAccent(persona.color)
                const Icon = getPersonaIcon(persona)
                const expanded = expandedPromptIds.has(persona.id)
                const isBusy = personaBusyId === persona.id
                const displayName =
                  lang === 'en' ? persona.name : persona.name_zh || persona.name
                const displayDesc =
                  lang === 'en'
                    ? persona.description
                    : persona.description_zh || persona.description
                const originBadge = originBadgeLabel(persona.origin)

                return (
                  <div
                    key={persona.id}
                    data-persona-card={persona.id}
                    className={`flex flex-col rounded-xl border border-l-4 border-[#262c36] bg-[#161b22] p-4 transition ${
                      accent.accent
                    } ${persona.enabled ? '' : 'opacity-60'}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Icon className={`h-4 w-4 shrink-0 ${accent.icon}`} />
                          <span className="text-xs font-semibold text-[#e6edf3]">
                            {displayName}
                          </span>
                          <span className="rounded-full border border-[#30363d] bg-[#0d1117] px-2 py-0.5 text-[10px] font-medium text-[#c9d1d9]">
                            {scopeBadgeLabel(persona.scope)}
                          </span>
                          {originBadge && (
                            <span className="rounded-full border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-200">
                              {originBadge}
                            </span>
                          )}
                          <SourceBadge source={persona.source_tag} />
                        </div>

                        {displayDesc && (
                          <p className="text-xs leading-relaxed text-[#9da7b3]">{displayDesc}</p>
                        )}
                      </div>

                      {/* Enable / Disable Toggle */}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleTogglePersona(persona)}
                        aria-label={persona.enabled ? 'Disable persona' : 'Enable persona'}
                        className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                          persona.enabled ? 'bg-emerald-600' : 'bg-[#30363d]'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                            persona.enabled ? 'translate-x-4.5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    {/* Expandable Markdown Prompt Preview */}
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() => togglePromptExpand(persona.id)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8b949e] hover:text-[#e6edf3]"
                      >
                        {expanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        {expanded ? t('personas.hidePrompt') : t('personas.showPrompt')}
                      </button>

                      {expanded && (
                        <pre className="mt-2 max-h-52 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[#262c36] bg-[#0d1117] p-3 font-mono text-[11px] leading-relaxed text-[#c9d1d9]">
                          {persona.prompt}
                        </pre>
                      )}
                    </div>

                    {/* Card Footer Actions */}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#21262d] pt-2.5 text-[11px]">
                      <span className="font-mono text-[10px] text-[#6e7681]">#{persona.id}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEditPersona(persona)}
                          className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[#c9d1d9] hover:border-sky-500/50 hover:text-sky-200"
                        >
                          <Pencil className="h-3 w-3" />
                          {t('personas.edit')}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleExportPersonaClick(persona)}
                          className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[#c9d1d9] hover:border-emerald-500/50 hover:text-emerald-200"
                        >
                          <Download className="h-3 w-3" />
                          {t('personas.exportMd')}
                        </button>
                        {persona.scope !== 'builtin' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeletePersonaClick(persona)}
                            className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2 py-1 text-[#8b949e] hover:border-red-500/40 hover:text-red-300"
                          >
                            <Trash2 className="h-3 w-3" />
                            {t('personas.delete')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
      </div>

      {/* Modal 1: Create / Edit Persona */}
      {personaModalOpen && (
        <div
          onClick={() => setPersonaModalOpen(false)}
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#262c36] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-[#e6edf3]">
                  {editingPersona ? t('personas.modalEditTitle') : t('personas.modalNewTitle')}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPersonaModalOpen(false)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSavePersona} className="space-y-3.5 overflow-y-auto p-5">
              {pError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {pError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('personas.fieldName')} <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    placeholder="e.g. Security & Privacy Reviewer"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('personas.fieldNameZh')}
                  </label>
                  <input
                    type="text"
                    value={pNameZh}
                    onChange={(e) => setPNameZh(e.target.value)}
                    placeholder="例如：安全与隐私审稿人"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[#c9d1d9]">
                  {t('personas.fieldDesc')}
                </label>
                <input
                  type="text"
                  value={pDesc}
                  onChange={(e) => setPDesc(e.target.value)}
                  placeholder={
                    lang === 'en'
                      ? 'One-line summary of what this reviewer checks'
                      : '一句话说明该角色关注的审稿维度'
                  }
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('personas.fieldSourceTag')}
                  </label>
                  <CustomSelect<PersonaSourceTag>
                    value={pSourceTag}
                    onChange={setPSourceTag}
                    options={[
                      { value: 'pc', label: t('source.pc') },
                      { value: 'advisor', label: t('source.advisor') },
                      { value: 'de_ai', label: t('source.de_ai') },
                      { value: 'external', label: t('source.external') },
                    ]}
                    size="sm"
                    className="w-full"
                    dataTestId="persona-source-tag-select"
                  />
                </div>

                {!editingPersona && (
                  <div>
                    <label className="mb-1 block text-xs text-[#c9d1d9]">
                      {t('personas.fieldScope')}
                    </label>
                    <CustomSelect<PersonaScope>
                      value={pScope}
                      onChange={setPScope}
                      options={[
                        { value: 'personal', label: t('personas.scopePersonal') },
                        ...(repoId
                          ? [{ value: 'repo' as PersonaScope, label: t('personas.scopeRepo') }]
                          : []),
                      ]}
                      size="sm"
                      className="w-full"
                      dataTestId="persona-scope-select"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('personas.fieldColor')}
                  </label>
                  <div className="flex items-center gap-1.5 pt-1.5">
                    {PERSONA_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setPColor(c.id)}
                        className={`h-5 w-5 rounded-full ${c.swatch} transition ${
                          pColor === c.id ? 'ring-2 ring-white ring-offset-2 ring-offset-[#161b22]' : 'opacity-65 hover:opacity-100'
                        }`}
                        aria-label={c.id}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[#c9d1d9]">
                  {t('personas.fieldPrompt')} <span className="text-red-400">*</span>
                </label>
                <textarea
                  rows={7}
                  value={pPrompt}
                  onChange={(e) => setPPrompt(e.target.value)}
                  placeholder={t('personas.promptPlaceholder')}
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-2 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-3">
                <button
                  type="button"
                  onClick={() => setPersonaModalOpen(false)}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#2a313c]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={pSaving}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {pSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('personas.saveBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Import SKILL.md / Markdown */}
      {importModalOpen && (
        <div
          onClick={() => setImportModalOpen(false)}
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2 border-b border-[#262c36] px-5 py-3.5">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
                  <FileUp className="h-4 w-4 text-sky-400" />
                  {t('personas.importModalTitle')}
                </h3>
                <p className="mt-0.5 text-[11px] text-[#8b949e]">
                  {t('personas.importModalDesc')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleImportSubmit} className="space-y-3.5 overflow-y-auto p-5">
              {importError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {importError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[#30363d] bg-[#0d1117]/70 p-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-sky-500/45 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25">
                  <FileUp className="h-3.5 w-3.5" />
                  {t('personas.uploadFile')}
                  <input
                    type="file"
                    accept=".md,.mdc,.yaml,.yml,.txt"
                    onChange={(e) => void handleImportFileChange(e)}
                    className="hidden"
                  />
                </label>

                <div className="flex items-center gap-2 text-xs">
                  {importFilename && (
                    <span className="rounded bg-[#161b22] px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                      {importFilename}
                    </span>
                  )}
                  <CustomSelect<PersonaScope>
                    value={importScope}
                    onChange={setImportScope}
                    options={[
                      { value: 'personal', label: t('personas.scopePersonal') },
                      ...(repoId
                        ? [{ value: 'repo' as PersonaScope, label: t('personas.scopeRepo') }]
                        : []),
                    ]}
                    size="xs"
                    className="min-w-[100px]"
                    menuMinWidth={128}
                    dataTestId="persona-import-scope-select"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[#c9d1d9]">
                  {t('personas.pasteLabel')}
                </label>
                <textarea
                  rows={9}
                  value={importContent}
                  onChange={(e) => setImportContent(e.target.value)}
                  placeholder={t('personas.pastePlaceholder')}
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-2 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  required
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-3">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#2a313c]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={importing || !importContent.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {importing ? t('personas.importing') : t('personas.importSubmit')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
