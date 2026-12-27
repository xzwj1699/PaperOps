import { useEffect, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileUp,
  Loader2,
  PackagePlus,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { ImportRulePackResponse, RulePresetPack } from '../types'
import { SeverityBadge } from './Badge'
import { CustomSelect } from './CustomSelect'

interface RulePackImportModalProps {
  open: boolean
  onClose: () => void
  onImported: (res: ImportRulePackResponse) => Promise<void> | void
}

type ImportScope = 'personal' | 'advisor'

export function RulePackImportModal({
  open,
  onClose,
  onImported,
}: RulePackImportModalProps) {
  const { lang, t } = useI18n()
  const [tab, setTab] = useState<'presets' | 'yaml'>('presets')
  const [presets, setPresets] = useState<RulePresetPack[]>([])
  const [loadingPresets, setLoadingPresets] = useState(false)
  const [presetError, setPresetError] = useState<string | null>(null)
  const [presetScope, setPresetScope] = useState<ImportScope>('personal')
  const [expandedPacks, setExpandedPacks] = useState<Set<string>>(new Set())
  const [importingPackId, setImportingPackId] = useState<string | null>(null)
  const [importedPackIds, setImportedPackIds] = useState<Set<string>>(new Set())

  const [yamlScope, setYamlScope] = useState<ImportScope>('personal')
  const [yamlFilename, setYamlFilename] = useState('')
  const [yamlText, setYamlText] = useState('')
  const [yamlImporting, setYamlImporting] = useState(false)
  const [yamlError, setYamlError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setPresetError(null)
    setYamlError(null)
    setImportedPackIds(new Set())
    let cancelled = false
    setLoadingPresets(true)
    api
      .listRulePresets()
      .then((list) => {
        if (!cancelled) setPresets(list)
      })
      .catch((err) => {
        if (!cancelled) {
          setPresetError(
            err instanceof Error
              ? err.message
              : lang === 'en'
                ? 'Failed to load rule presets'
                : '加载预设规则包失败',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPresets(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, lang])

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

  const toggleExpand = (packId: string) => {
    setExpandedPacks((prev) => {
      const next = new Set(prev)
      if (next.has(packId)) next.delete(packId)
      else next.add(packId)
      return next
    })
  }

  const handleImportPreset = async (pack: RulePresetPack) => {
    setImportingPackId(pack.id)
    setPresetError(null)
    try {
      const res = await api.importRulePack({
        preset_id: pack.id,
        scope: presetScope,
      })
      setImportedPackIds((prev) => new Set(prev).add(pack.id))
      await onImported(res)
    } catch (err) {
      setPresetError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to import rule pack'
            : '导入规则包失败',
      )
    } finally {
      setImportingPackId(null)
    }
  }

  const handleYamlFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      setYamlFilename(file.name)
      setYamlText(text)
      setYamlError(null)
    } catch {
      setYamlError(lang === 'en' ? 'Failed to read file' : '读取 YAML 文件失败')
    }
  }

  const handleYamlSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!yamlText.trim()) {
      setYamlError(
        lang === 'en'
          ? 'Upload a .yaml file or paste YAML rule definitions'
          : '请上传 .yaml 文件或粘贴 YAML 规则内容',
      )
      return
    }
    setYamlImporting(true)
    setYamlError(null)
    try {
      const res = await api.importRulePack({
        yaml_text: yamlText,
        scope: yamlScope,
      })
      setYamlText('')
      setYamlFilename('')
      await onImported(res)
      onClose()
    } catch (err) {
      setYamlError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to import YAML rules'
            : '导入 YAML 规则失败',
      )
    } finally {
      setYamlImporting(false)
    }
  }

  const scopeOptions: Array<{ value: ImportScope; label: string }> = [
    { value: 'personal', label: t('rules.scopePersonal') },
    { value: 'advisor', label: t('rules.scopeAdvisor') },
  ]

  return (
    <div
      data-rules-import-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#262c36] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
              <PackagePlus className="h-4 w-4 text-sky-400" />
              {t('rules.importModalTitle')}
            </h3>

            <div className="flex items-center rounded-lg border border-[#30363d] bg-[#0d1117] p-0.5 text-xs">
              <button
                type="button"
                data-rules-import-tab="presets"
                onClick={() => setTab('presets')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  tab === 'presets'
                    ? 'bg-sky-600/25 text-sky-200 ring-1 ring-sky-500/40'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                {t('rules.importTabPresets')}
              </button>
              <button
                type="button"
                data-rules-import-tab="yaml"
                onClick={() => setTab('yaml')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  tab === 'yaml'
                    ? 'bg-sky-600/25 text-sky-200 ring-1 ring-sky-500/40'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                {t('rules.importTabYaml')}
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        {tab === 'presets' ? (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[#8b949e]">{t('rules.presetsHint')}</span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-[#8b949e]">{t('rules.targetScope')}</span>
                <CustomSelect<ImportScope>
                  value={presetScope}
                  onChange={setPresetScope}
                  options={scopeOptions}
                  size="xs"
                  className="min-w-[110px]"
                  menuMinWidth={132}
                  dataTestId="rule-pack-preset-scope"
                />
              </div>
            </div>

            {presetError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {presetError}
              </div>
            )}

            {loadingPresets ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#8b949e]">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                {t('rules.loadingPresets')}
              </div>
            ) : presets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#30363d] bg-[#0d1117]/50 py-10 text-center text-xs text-[#8b949e]">
                {t('rules.emptyPresets')}
              </div>
            ) : (
              <div className="space-y-3">
                {presets.map((pack) => {
                  const title =
                    lang === 'en' ? pack.name : pack.name_zh || pack.name
                  const desc =
                    lang === 'en'
                      ? pack.description
                      : pack.description_zh || pack.description
                  const expanded = expandedPacks.has(pack.id)
                  const isImporting = importingPackId === pack.id
                  const isDone = importedPackIds.has(pack.id)
                  const ruleCount = pack.rule_count ?? pack.rules?.length ?? 0

                  return (
                    <div
                      key={pack.id}
                      data-rule-preset-card={pack.id}
                      className="rounded-xl border border-[#262c36] bg-[#0d1117]/80 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-[#e6edf3]">
                              {title}
                            </span>
                            <span className="shrink-0 whitespace-nowrap rounded-full border border-[#30363d] bg-[#161b22] px-2 py-0.5 font-mono text-[10px] text-[#8b949e]">
                              {t('rules.packRuleCount', { n: ruleCount })}
                            </span>
                          </div>
                          {desc && (
                            <p className="mt-1 text-[11px] leading-relaxed text-[#8b949e]">
                              {desc}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          data-import-preset={pack.id}
                          disabled={importingPackId !== null}
                          onClick={() => void handleImportPreset(pack)}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                            isDone
                              ? 'border border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                              : 'bg-sky-600 text-white hover:bg-sky-500'
                          }`}
                        >
                          {isImporting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : isDone ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <PackagePlus className="h-3.5 w-3.5" />
                          )}
                          {isDone ? t('rules.packImported') : t('rules.packImportBtn')}
                        </button>
                      </div>

                      {pack.rules && pack.rules.length > 0 && (
                        <div className="mt-2.5 border-t border-[#21262d] pt-2">
                          <button
                            type="button"
                            onClick={() => toggleExpand(pack.id)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8b949e] hover:text-[#e6edf3]"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                            {expanded ? t('rules.packHidePreview') : t('rules.packPreview')}
                          </button>

                          {expanded && (
                            <div className="mt-2 space-y-1.5">
                              {pack.rules.map((r) => (
                                <div
                                  key={r.id || r.pattern}
                                  className="flex items-start justify-between gap-2 rounded-md border border-[#21262d] bg-[#161b22]/70 px-2.5 py-1.5"
                                >
                                  <div className="min-w-0 flex-1">
                                    <code className="block truncate font-mono text-[11px] text-amber-200">
                                      {r.pattern}
                                    </code>
                                    <p className="mt-0.5 text-[11px] text-[#8b949e]">
                                      {r.description}
                                    </p>
                                  </div>
                                  <SeverityBadge severity={r.severity} />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleYamlSubmit} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-5">
            {yamlError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {yamlError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[#30363d] bg-[#0d1117]/70 p-3">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-sky-500/45 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25">
                <FileUp className="h-3.5 w-3.5" />
                {t('rules.yamlUploadBtn')}
                <input
                  type="file"
                  accept=".yaml,.yml,.txt"
                  onChange={(e) => void handleYamlFileChange(e)}
                  className="hidden"
                />
              </label>

              <div className="flex items-center gap-2">
                {yamlFilename && (
                  <span className="rounded bg-[#161b22] px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                    {yamlFilename}
                  </span>
                )}
                <span className="text-[11px] text-[#8b949e]">{t('rules.targetScope')}</span>
                <CustomSelect<ImportScope>
                  value={yamlScope}
                  onChange={setYamlScope}
                  options={scopeOptions}
                  size="xs"
                  className="min-w-[110px]"
                  menuMinWidth={132}
                  dataTestId="rule-pack-yaml-scope"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#c9d1d9]">
                {t('rules.yamlPasteLabel')}
              </label>
              <textarea
                rows={10}
                value={yamlText}
                onChange={(e) => setYamlText(e.target.value)}
                placeholder={`rules:\n  - id: my_rule\n    category: banned_term\n    pattern: '\\b(delve|seamless)\\b'\n    description: "Use a more direct verb or adjective."\n    severity: style`}
                className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-2 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                required
              />
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#2a313c]"
              >
                {t('repoModal.cancel')}
              </button>
              <button
                type="submit"
                data-import-yaml-submit="true"
                disabled={yamlImporting || !yamlText.trim()}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {yamlImporting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('rules.yamlImportSubmit')}
              </button>
            </div>
          </form>
        )}

        {tab === 'presets' && (
          <div className="flex items-center justify-end border-t border-[#262c36] bg-[#0d1117]/60 px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
            >
              {t('tex.close')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
