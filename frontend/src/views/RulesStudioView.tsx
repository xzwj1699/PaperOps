import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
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
  Search,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  Wand2,
  X,
} from 'lucide-react'
import { RuleCategoryBadge, RuleScopeBadge, SeverityBadge, SourceBadge } from '../components/Badge'
import { useI18n } from '../i18n'
import type {
  CreatePersonaPayload,
  CreateRulePayload,
  ImportPersonaPayload,
  IssueSeverity,
  PersonaScope,
  PersonaSourceTag,
  ReviewerPersona,
  RuleCategory,
  RuleScope,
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
  onCreatePersona: (payload: CreatePersonaPayload) => Promise<void>
  onImportPersona: (payload: ImportPersonaPayload) => Promise<void>
  onUpdatePersona: (personaId: string, patch: UpdatePersonaPayload) => Promise<void>
  onDeletePersona: (personaId: string) => Promise<void>
  onExportPersona: (personaId: string) => Promise<void>
}

const SCOPE_OPTIONS: Array<{ id: 'all' | RuleScope; labelKey: string }> = [
  { id: 'all', labelKey: 'rules.allRules' },
  { id: 'builtin', labelKey: 'rules.scopeBuiltin' },
  { id: 'personal', labelKey: 'rules.scopePersonal' },
  { id: 'advisor', labelKey: 'rules.scopeAdvisor' },
]

const CATEGORY_OPTIONS: Array<{ id: 'all' | RuleCategory; labelKey: string }> = [
  { id: 'all', labelKey: 'rules.allCategories' },
  { id: 'banned_term', labelKey: 'rules.catBannedTerm' },
  { id: 'punctuation', labelKey: 'rules.catPunctuation' },
  { id: 'structure', labelKey: 'rules.catStructure' },
  { id: 'claim', labelKey: 'rules.catClaim' },
  { id: 'figure', labelKey: 'rules.catFigure' },
  { id: 'custom', labelKey: 'rules.catCustom' },
]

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

function buildAdvisorPrompt(advisorName: string, rawNotes: string, lang: 'zh' | 'en'): string {
  const lines = rawNotes
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*([-*•]|\d+[.)、])\s*/, '').trim())
    .filter(Boolean)

  if (lang === 'en') {
    return [
      `You are reviewing this manuscript from the perspective of **${advisorName}**.`,
      '',
      '## Key Review Standards & Recurring Feedback',
      ...lines.map((item) => `- ${item}`),
      '',
      '## Instructions',
      '- Check every section carefully against the standards above and flag concrete line-level gaps.',
      '- Cite specific claims, paragraphs, tables, or figures rather than giving generic advice.',
      '- File 3–6 crisp, actionable review threads prioritizing the highest-impact issues first.',
    ].join('\n')
  }

  return [
    `请站在 **${advisorName}** 的审稿视角深度审阅这篇论文。`,
    '',
    '## 核心审稿标准与高频关注点',
    ...lines.map((item) => `- ${item}`),
    '',
    '## 审稿要求',
    '- 逐节对照上述偏好与标准，精准指出具体行号处的论断漏洞、表述问题或实验缺口。',
    '- 每条审阅线索必须锚定具体段落、图表或公式，避免泛泛而谈。',
    '- 优先提炼 3–6 条最具影响力、可直接落地的审阅线索。',
  ].join('\n')
}

export function RulesStudioView({
  repoId,
  rules,
  personas,
  loading,
  loadingPersonas = false,
  initialSubTab = 'personas',
  onToggleRule,
  onCreateRule,
  onDeleteRule,
  onCreatePersona,
  onImportPersona,
  onUpdatePersona,
  onDeletePersona,
  onExportPersona,
}: RulesStudioViewProps) {
  const { lang, t } = useI18n()

  const [subTab, setSubTab] = useState<'personas' | 'rules'>(initialSubTab)

  useEffect(() => {
    setSubTab(initialSubTab)
  }, [initialSubTab])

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

  // Distill Advisor Persona Modal
  const [advisorModalOpen, setAdvisorModalOpen] = useState(false)
  const [advisorName, setAdvisorName] = useState('')
  const [advisorNotes, setAdvisorNotes] = useState('')
  const [advisorDraftPrompt, setAdvisorDraftPrompt] = useState('')
  const [advisorSaving, setAdvisorSaving] = useState(false)
  const [advisorError, setAdvisorError] = useState<string | null>(null)

  // --- Deterministic Rules State ---
  const [scopeFilter, setScopeFilter] = useState<'all' | RuleScope>('all')
  const [categoryFilter, setCategoryFilter] = useState<'all' | RuleCategory>('all')
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  // Add Rule Modal state
  const [addRuleOpen, setAddRuleOpen] = useState(false)
  const [scope, setScope] = useState<RuleScope>('personal')
  const [category, setCategory] = useState<RuleCategory>('banned_term')
  const [severity, setSeverity] = useState<IssueSeverity>('style')
  const [pattern, setPattern] = useState('')
  const [description, setDescription] = useState('')
  const [sourceNote, setSourceNote] = useState('')
  const [testText, setTestText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  // Global Escape handler for any open modal inside this studio
  const anyModalOpen = personaModalOpen || importModalOpen || advisorModalOpen || addRuleOpen
  useEffect(() => {
    if (!anyModalOpen) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setPersonaModalOpen(false)
        setImportModalOpen(false)
        setAdvisorModalOpen(false)
        setAddRuleOpen(false)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [anyModalOpen])

  const filteredRules = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rules.filter((r) => {
      if (scopeFilter !== 'all' && r.scope !== scopeFilter) return false
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false
      if (q) {
        const hay = `${r.id} ${r.pattern} ${r.description} ${r.source_note ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rules, scopeFilter, categoryFilter, query])

  const regexPreview = useMemo(() => {
    if (!pattern.trim()) return { valid: true, matched: false, error: null as string | null }
    try {
      const re = new RegExp(pattern, 'i')
      return { valid: true, matched: testText ? re.test(testText) : false, error: null }
    } catch (err) {
      return {
        valid: false,
        matched: false,
        error:
          err instanceof Error
            ? err.message
            : lang === 'en'
              ? 'Invalid regular expression'
              : '无效正则表达式',
      }
    }
  }, [pattern, testText, lang])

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

  const handleGenerateAdvisorDraft = () => {
    const cleanName = advisorName.trim() || (lang === 'en' ? 'Advisor Style' : '导师审稿视角')
    if (!advisorNotes.trim()) {
      setAdvisorError(
        lang === 'en'
          ? 'Please paste at least 1–3 advisor comments first'
          : '请先粘贴至少 1–3 条导师历史批注',
      )
      return
    }
    setAdvisorError(null)
    setAdvisorDraftPrompt(buildAdvisorPrompt(cleanName, advisorNotes, lang))
  }

  const handleSaveAdvisorPersona = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = advisorName.trim() || (lang === 'en' ? 'Advisor Style' : '导师审稿视角')
    const finalPrompt =
      advisorDraftPrompt.trim() ||
      (advisorNotes.trim() ? buildAdvisorPrompt(cleanName, advisorNotes, lang) : '')
    if (!finalPrompt) {
      setAdvisorError(
        lang === 'en' ? 'Please paste advisor comments first' : '请先粘贴导师批注内容',
      )
      return
    }
    setAdvisorSaving(true)
    setAdvisorError(null)
    try {
      await onCreatePersona({
        name: cleanName,
        name_zh: cleanName,
        description:
          lang === 'en'
            ? `Distilled from real advisor review feedback (${cleanName})`
            : `从导师历史批注提炼的私有审稿视角（${cleanName}）`,
        description_zh: `从导师历史批注提炼的私有审稿视角（${cleanName}）`,
        source_tag: 'advisor',
        color: 'amber',
        scope: 'personal',
        prompt: finalPrompt,
        origin: 'advisor_distilled',
      })
      setAdvisorName('')
      setAdvisorNotes('')
      setAdvisorDraftPrompt('')
      setAdvisorModalOpen(false)
    } catch (err) {
      setAdvisorError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to save advisor persona'
            : '保存导师角色失败',
      )
    } finally {
      setAdvisorSaving(false)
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

  // --- Rule Handlers ---
  const handleToggleRule = async (rule: StyleRule) => {
    setBusyId(rule.id)
    try {
      await onToggleRule(rule.id, !rule.enabled)
    } finally {
      setBusyId(null)
    }
  }

  const handleDeleteRule = async (rule: StyleRule) => {
    setBusyId(rule.id)
    try {
      await onDeleteRule(rule.id)
    } finally {
      setBusyId(null)
    }
  }

  const handleCreateRuleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pattern.trim() || !description.trim()) {
      setFormError(
        lang === 'en'
          ? 'Please enter both a regex pattern and a rule description'
          : '请填写匹配规则和规则说明',
      )
      return
    }
    if (!regexPreview.valid) {
      setFormError(
        lang === 'en'
          ? `Regex syntax error: ${regexPreview.error}`
          : `正则表达式语法错误: ${regexPreview.error}`,
      )
      return
    }
    setSubmitting(true)
    setFormError(null)
    try {
      await onCreateRule({
        scope,
        category,
        severity,
        pattern: pattern.trim(),
        description: description.trim(),
        enabled: true,
        source_note: sourceNote.trim() || 'Added via Web Studio',
      })
      setPattern('')
      setDescription('')
      setSourceNote('')
      setTestText('')
      setAddRuleOpen(false)
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to create rule'
            : '创建规则失败',
      )
    } finally {
      setSubmitting(false)
    }
  }

  const enabledRuleCount = rules.filter((r) => r.enabled).length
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
    if (low.includes('advisor')) return t('personas.originAdvisor')
    if (low === 'custom') return t('personas.originCustom')
    return null
  }

  return (
    <div className="flex h-full flex-col">
      {/* Unified Header with 2-Pill Sub-Tab Switcher */}
      <div className="space-y-3 border-b border-[#262c36] bg-[#161b22]/80 px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
              <Sliders className="h-4 w-4 text-sky-400" />
              {t('rules.title')}
            </h2>

            {/* 2-Pill Sub-Tab Switcher */}
            <div className="flex items-center rounded-lg border border-[#30363d] bg-[#0d1117] p-0.5 text-xs">
              <button
                type="button"
                data-rules-subtab="personas"
                onClick={() => setSubTab('personas')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${
                  subTab === 'personas'
                    ? 'bg-sky-600/25 text-sky-200 ring-1 ring-sky-500/45'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                {t('personas.subtabPersonas')}
                <span className="rounded-full bg-[#161b22] px-1.5 py-0.2 font-mono text-[10px]">
                  {enabledPersonaCount}/{personas.length}
                </span>
              </button>

              <button
                type="button"
                data-rules-subtab="rules"
                onClick={() => setSubTab('rules')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition ${
                  subTab === 'rules'
                    ? 'bg-sky-600/25 text-sky-200 ring-1 ring-sky-500/45'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                <Sliders className="h-3.5 w-3.5" />
                {t('personas.subtabRules')}
                <span className="rounded-full bg-[#161b22] px-1.5 py-0.2 font-mono text-[10px]">
                  {enabledRuleCount}/{rules.length}
                </span>
              </button>
            </div>
          </div>

          {subTab === 'personas' ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-persona-advisor-btn="true"
                onClick={() => {
                  setAdvisorError(null)
                  setAdvisorModalOpen(true)
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                <GraduationCap className="h-3.5 w-3.5" />
                {t('personas.distillAdvisorBtn')}
              </button>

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
          ) : (
            <button
              type="button"
              onClick={() => setAddRuleOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('rules.addRule')}
            </button>
          )}
        </div>

        {subTab === 'personas' ? (
          <p className="text-[11px] text-[#8b949e]">{t('personas.subtitle')}</p>
        ) : (
          <>
            <p className="text-[11px] text-[#8b949e]">
              {t('rules.descPrefix')}{' '}
              <code className="text-[#c9d1d9]">~/.paperops/profiles/</code>
              {lang === 'en' ? '). ' : '）。'}
              {t('rules.descEnabled')}{' '}
              <strong className="text-[#e6edf3]">{enabledRuleCount}</strong> / {rules.length}{' '}
              {t('rules.descUnit')}
            </p>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {SCOPE_OPTIONS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setScopeFilter(s.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      scopeFilter === s.id
                        ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40'
                        : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]'
                    }`}
                  >
                    {t(s.labelKey)}
                  </button>
                ))}

                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value as 'all' | RuleCategory)}
                  className="ml-2 rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-[11px] text-[#c9d1d9] focus:border-sky-500 focus:outline-none"
                >
                  {CATEGORY_OPTIONS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {t(c.labelKey)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative w-64">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#8b949e]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('rules.searchPlaceholder')}
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] py-1 pr-3 pl-8 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Main Content Area */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {subTab === 'personas' ? (
          loadingPersonas && personas.length === 0 ? (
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
          )
        ) : loading && rules.length === 0 ? (
          <div className="py-16 text-center text-xs text-[#8b949e]">{t('rules.loading')}</div>
        ) : filteredRules.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 py-14 text-center text-xs text-[#8b949e]">
            {t('rules.empty')}
          </div>
        ) : (
          <div className="divide-y divide-[#21262d] overflow-hidden rounded-xl border border-[#262c36] bg-[#161b22]">
            {filteredRules.map((rule) => {
              const isBusy = busyId === rule.id
              return (
                <div
                  key={rule.id}
                  className={`flex items-start gap-4 px-5 py-3.5 transition ${
                    rule.enabled ? 'hover:bg-[#1c222d]/50' : 'opacity-60 hover:opacity-85'
                  }`}
                >
                  {/* Toggle switch */}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleToggleRule(rule)}
                    aria-label={
                      rule.enabled
                        ? lang === 'en'
                          ? 'Disable rule'
                          : '禁用规则'
                        : lang === 'en'
                          ? 'Enable rule'
                          : '启用规则'
                    }
                    className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                      rule.enabled ? 'bg-emerald-600' : 'bg-[#30363d]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                        rule.enabled ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <RuleScopeBadge scope={rule.scope} />
                      <RuleCategoryBadge category={rule.category} />
                      <SeverityBadge severity={rule.severity} />
                      <span className="font-mono text-[11px] text-[#6e7681]">{rule.id}</span>
                    </div>

                    <div className="text-xs font-medium text-[#e6edf3]">{rule.description}</div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px]">
                      {rule.pattern && (
                        <code className="rounded border border-[#262c36] bg-[#0d1117] px-2 py-0.5 font-mono text-[11px] text-amber-200/90">
                          /{rule.pattern}/
                        </code>
                      )}
                      {rule.source_note && (
                        <span className="text-[#8b949e]">
                          {t('rules.sourcePrefix')} {rule.source_note}
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleDeleteRule(rule)}
                    title={t('rules.deleteTitle')}
                    className="rounded-md p-1.5 text-[#8b949e] hover:bg-red-500/15 hover:text-red-300 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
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
                  <select
                    value={pSourceTag}
                    onChange={(e) => setPSourceTag(e.target.value as PersonaSourceTag)}
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3]"
                  >
                    <option value="pc">{t('source.pc')}</option>
                    <option value="advisor">{t('source.advisor')}</option>
                    <option value="de_ai">{t('source.de_ai')}</option>
                    <option value="external">{t('source.external')}</option>
                  </select>
                </div>

                {!editingPersona && (
                  <div>
                    <label className="mb-1 block text-xs text-[#c9d1d9]">
                      {t('personas.fieldScope')}
                    </label>
                    <select
                      value={pScope}
                      onChange={(e) => setPScope(e.target.value as PersonaScope)}
                      className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3]"
                    >
                      <option value="personal">{t('personas.scopePersonal')}</option>
                      {repoId && <option value="repo">{t('personas.scopeRepo')}</option>}
                    </select>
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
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
                  <select
                    value={importScope}
                    onChange={(e) => setImportScope(e.target.value as PersonaScope)}
                    className="rounded border border-[#30363d] bg-[#161b22] px-2 py-1 text-[11px] text-[#e6edf3]"
                  >
                    <option value="personal">{t('personas.scopePersonal')}</option>
                    {repoId && <option value="repo">{t('personas.scopeRepo')}</option>}
                  </select>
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

      {/* Modal 3: Distill Private Advisor Persona */}
      {advisorModalOpen && (
        <div
          onClick={() => setAdvisorModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2 border-b border-[#262c36] px-5 py-3.5">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
                  <GraduationCap className="h-4 w-4 text-amber-400" />
                  {t('personas.advisorModalTitle')}
                </h3>
                <p className="mt-0.5 text-[11px] text-[#8b949e]">
                  {t('personas.advisorModalDesc')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdvisorModalOpen(false)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAdvisorPersona} className="space-y-3.5 overflow-y-auto p-5">
              {advisorError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {advisorError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs text-[#c9d1d9]">
                  {t('personas.advisorNameLabel')}
                </label>
                <input
                  type="text"
                  value={advisorName}
                  onChange={(e) => setAdvisorName(e.target.value)}
                  placeholder={t('personas.advisorNamePlaceholder')}
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs text-[#c9d1d9]">
                    {t('personas.advisorNotesLabel')}
                  </label>
                  <button
                    type="button"
                    onClick={handleGenerateAdvisorDraft}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
                  >
                    <Sparkles className="h-3 w-3" />
                    {t('personas.advisorGenerate')}
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={advisorNotes}
                  onChange={(e) => setAdvisorNotes(e.target.value)}
                  placeholder={t('personas.advisorNotesPlaceholder')}
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-2 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>

              {advisorDraftPrompt && (
                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('personas.fieldPrompt')}
                  </label>
                  <textarea
                    rows={6}
                    value={advisorDraftPrompt}
                    onChange={(e) => setAdvisorDraftPrompt(e.target.value)}
                    className="w-full rounded-md border border-amber-500/35 bg-[#0d1117] px-3 py-2 font-mono text-xs text-[#e6edf3] focus:border-amber-500 focus:outline-none"
                  />
                </div>
              )}

              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
                <Shield className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{t('personas.advisorPrivacyNote')}</span>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-3">
                <button
                  type="button"
                  onClick={() => setAdvisorModalOpen(false)}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#2a313c]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={advisorSaving || (!advisorNotes.trim() && !advisorDraftPrompt.trim())}
                  className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                >
                  {advisorSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('personas.advisorSave')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Add Custom Deterministic Rule */}
      {addRuleOpen && (
        <div
          onClick={() => setAddRuleOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#262c36] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Plus className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-[#e6edf3]">{t('rules.modalTitle')}</h3>
              </div>
              <button
                type="button"
                onClick={() => setAddRuleOpen(false)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateRuleSubmit} className="space-y-3.5 p-5">
              {formError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('rules.fieldScope')}
                  </label>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as RuleScope)}
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3]"
                  >
                    <option value="personal">{t('rules.scopePersonal')}</option>
                    <option value="advisor">{t('rules.scopeAdvisor')}</option>
                    <option value="builtin">{t('rules.scopeBuiltin')}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('rules.fieldCategory')}
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as RuleCategory)}
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3]"
                  >
                    <option value="banned_term">{t('rules.catBannedTerm')}</option>
                    <option value="punctuation">{t('rules.catPunctuation')}</option>
                    <option value="structure">{t('rules.catStructure')}</option>
                    <option value="claim">{t('rules.catClaim')}</option>
                    <option value="figure">{t('rules.catFigure')}</option>
                    <option value="custom">{t('rules.catCustom')}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#c9d1d9]">
                    {t('rules.fieldSeverity')}
                  </label>
                  <select
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value as IssueSeverity)}
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#e6edf3]"
                  >
                    <option value="style">Style</option>
                    <option value="minor">Minor</option>
                    <option value="major">Major</option>
                    <option value="critical">Critical</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[#c9d1d9]">
                  {t('rules.fieldPattern')} <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder="\\b(delve into|paradigm shift|seamless)\\b"
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  required
                />
                {!regexPreview.valid && (
                  <p className="mt-1 flex items-center gap-1 text-[11px] text-red-400">
                    <AlertCircle className="h-3 w-3" /> {regexPreview.error}
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs text-[#c9d1d9]">
                  {t('rules.fieldDesc')} <span className="text-red-400">*</span>
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={
                    lang === 'en'
                      ? 'e.g. Avoid hype LLM phrasing; replace with concrete technical verbs.'
                      : '例如：避免使用浮夸 AI 腔词汇，改用具体技术动词表述。'
                  }
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-xs text-[#c9d1d9]">
                  {t('rules.fieldSource')}
                </label>
                <input
                  type="text"
                  value={sourceNote}
                  onChange={(e) => setSourceNote(e.target.value)}
                  placeholder="Advisor feedback on Intro draft"
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>

              {/* Live regex tester */}
              <div className="space-y-1.5 rounded-lg border border-[#262c36] bg-[#0d1117]/70 p-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#8b949e]">{t('rules.fieldTest')}</span>
                  {testText && regexPreview.valid && (
                    <span
                      className={`inline-flex items-center gap-1 font-medium ${
                        regexPreview.matched ? 'text-amber-300' : 'text-[#8b949e]'
                      }`}
                    >
                      {regexPreview.matched ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" /> {t('rules.testMatched')}
                        </>
                      ) : (
                        t('rules.testUnmatched')
                      )}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={testText}
                  onChange={(e) => setTestText(e.target.value)}
                  placeholder={t('rules.testPlaceholder')}
                  className="w-full rounded border border-[#30363d] bg-[#161b22] px-2.5 py-1 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-3">
                <button
                  type="button"
                  onClick={() => setAddRuleOpen(false)}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#2a313c]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting || !regexPreview.valid}
                  className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? t('rules.saving') : t('rules.createSubmit')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
