import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Plus,
  Search,
  Sliders,
  Trash2,
  X,
} from 'lucide-react'
import { RuleCategoryBadge, RuleScopeBadge, SeverityBadge } from '../components/Badge'
import { useI18n } from '../i18n'
import type {
  CreateRulePayload,
  IssueSeverity,
  RuleCategory,
  RuleScope,
  StyleRule,
} from '../types'

interface RulesStudioViewProps {
  rules: StyleRule[]
  loading: boolean
  onToggleRule: (ruleId: string, enabled: boolean) => Promise<void>
  onCreateRule: (payload: CreateRulePayload) => Promise<void>
  onDeleteRule: (ruleId: string) => Promise<void>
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

export function RulesStudioView({
  rules,
  loading,
  onToggleRule,
  onCreateRule,
  onDeleteRule,
}: RulesStudioViewProps) {
  const { lang, t } = useI18n()
  const [scopeFilter, setScopeFilter] = useState<'all' | RuleScope>('all')
  const [categoryFilter, setCategoryFilter] = useState<'all' | RuleCategory>('all')
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  // Add Rule Modal state
  const [addOpen, setAddOpen] = useState(false)
  const [scope, setScope] = useState<RuleScope>('personal')
  const [category, setCategory] = useState<RuleCategory>('banned_term')
  const [severity, setSeverity] = useState<IssueSeverity>('style')
  const [pattern, setPattern] = useState('')
  const [description, setDescription] = useState('')
  const [sourceNote, setSourceNote] = useState('')
  const [testText, setTestText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!addOpen) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setAddOpen(false)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [addOpen])

  const filtered = useMemo(() => {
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

  const handleToggle = async (rule: StyleRule) => {
    setBusyId(rule.id)
    try {
      await onToggleRule(rule.id, !rule.enabled)
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (rule: StyleRule) => {
    setBusyId(rule.id)
    try {
      await onDeleteRule(rule.id)
    } finally {
      setBusyId(null)
    }
  }

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pattern.trim() || !description.trim()) {
      setFormError(
        lang === 'en'
          ? 'Please enter both a regex pattern and a rule description'
          : '请填写匹配 Pattern 和规则说明',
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
      setAddOpen(false)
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

  const enabledCount = rules.filter((r) => r.enabled).length

  return (
    <div className="flex h-full flex-col">
      {/* Top Toolbar */}
      <div className="space-y-3 border-b border-[#262c36] bg-[#161b22]/80 px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
              <Sliders className="h-4 w-4 text-sky-400" />
              {t('rules.title')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[#8b949e]">
              {t('rules.descPrefix')}{' '}
              <code className="text-[#c9d1d9]">~/.paperops/profiles/</code>
              {lang === 'en' ? '). ' : '）。'}
              {t('rules.descEnabled')}{' '}
              <strong className="text-[#e6edf3]">{enabledCount}</strong> / {rules.length}{' '}
              {t('rules.descUnit')}
            </p>
          </div>

          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('rules.addRule')}
          </button>
        </div>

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
      </div>

      {/* Rules List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {loading && rules.length === 0 ? (
          <div className="py-16 text-center text-xs text-[#8b949e]">{t('rules.loading')}</div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#30363d] bg-[#161b22]/40 py-14 text-center text-xs text-[#8b949e]">
            {t('rules.empty')}
          </div>
        ) : (
          <div className="divide-y divide-[#21262d] overflow-hidden rounded-xl border border-[#262c36] bg-[#161b22]">
            {filtered.map((rule) => {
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
                    onClick={() => void handleToggle(rule)}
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
                    onClick={() => void handleDelete(rule)}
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

      {/* Add Custom Rule Modal */}
      {addOpen && (
        <div
          onClick={() => setAddOpen(false)}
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
                onClick={() => setAddOpen(false)}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-3.5 p-5">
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
                  onClick={() => setAddOpen(false)}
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
