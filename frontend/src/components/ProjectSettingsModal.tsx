import { useEffect, useState } from 'react'
import { Hammer, Loader2, RotateCcw, Settings2, X } from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type { PaperRepo } from '../types'

interface ProjectSettingsModalProps {
  open: boolean
  repo: PaperRepo | null
  canEdit?: boolean
  compiling?: boolean
  onClose: () => void
  onUpdated: (updated: PaperRepo) => void
  onCleanRecompile: () => void
  onToast?: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const ENGINE_OPTIONS: Array<{ value: string; labelZh: string; labelEn: string }> = [
  { value: 'auto', labelZh: '自动检测（推荐）', labelEn: 'Auto-detect (Recommended)' },
  { value: 'pdflatex', labelZh: 'pdfLaTeX（标准英文顶会）', labelEn: 'pdfLaTeX (Standard)' },
  { value: 'xelatex', labelZh: 'XeLaTeX（中文 / 自定义字体）', labelEn: 'XeLaTeX (Unicode / Custom Fonts)' },
  { value: 'lualatex', labelZh: 'LuaLaTeX', labelEn: 'LuaLaTeX' },
  { value: 'latexmk', labelZh: 'latexmk（自动多轮交叉引用）', labelEn: 'latexmk (Multi-pass)' },
  { value: 'tectonic', labelZh: 'Tectonic（轻量单文件引擎）', labelEn: 'Tectonic' },
  { value: 'makefile', labelZh: 'Makefile（项目自定义构建）', labelEn: 'Makefile (Custom Build)' },
]

export function ProjectSettingsModal({
  open,
  repo,
  canEdit = true,
  compiling = false,
  onClose,
  onUpdated,
  onCleanRecompile,
  onToast,
}: ProjectSettingsModalProps) {
  const { lang } = useI18n()
  const [texFiles, setTexFiles] = useState<string[]>([])
  const [bibFiles, setBibFiles] = useState<string[]>([])
  const [name, setName] = useState('')
  const [venue, setVenue] = useState('')
  const [mainTex, setMainTex] = useState('main.tex')
  const [bibFile, setBibFile] = useState('references.bib')
  const [compileEngine, setCompileEngine] = useState('auto')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open || !repo) return
    setName(repo.name)
    setVenue(repo.venue)
    setMainTex(repo.main_tex)
    setBibFile(repo.bib_file)
    setCompileEngine(repo.compile_engine || 'auto')

    let cancelled = false
    api
      .listRepoFiles(repo.id)
      .then((res) => {
        if (cancelled) return
        setTexFiles(res.tex_files ?? [])
        setBibFiles(res.bib_files ?? [])
      })
      .catch(() => {
        // fallback to manual input
      })
    return () => {
      cancelled = true
    }
  }, [open, repo])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open || !repo) return null

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canEdit || saving) return
    setSaving(true)
    try {
      const updated = await api.updateRepoSettings(repo.id, {
        name: name.trim() || repo.name,
        venue: venue.trim() || repo.venue,
        main_tex: mainTex.trim() || repo.main_tex,
        bib_file: bibFile.trim() || repo.bib_file,
        compile_engine: compileEngine,
      })
      onUpdated(updated)
      onToast?.(
        'success',
        lang === 'en' ? 'Project compile settings saved' : '项目编译设置已保存',
        `${updated.main_tex} · ${updated.compile_engine || 'auto'}`,
      )
      onClose()
    } catch (err) {
      onToast?.(
        'error',
        lang === 'en' ? 'Failed to save settings' : '保存设置失败',
        err instanceof Error ? err.message : undefined,
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-project-settings-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--po-border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Settings2 className="h-4 w-4 text-[#47A141]" />
            <h2 className="text-sm font-semibold text-[var(--po-text-primary)]">
              {lang === 'en' ? 'Project & Compiler Settings' : '项目编译设置'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--po-text-muted)] hover:bg-[var(--po-bg-hover)] hover:text-[var(--po-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4 p-5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Paper Name' : '论文名称'}
              </label>
              <input
                type="text"
                disabled={!canEdit}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-1.5 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none disabled:opacity-50"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Target Venue' : '目标会议 / 期刊'}
              </label>
              <input
                type="text"
                disabled={!canEdit}
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-1.5 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Main TeX Document' : '主编译文件 (Main .tex)'}
              </label>
              {texFiles.length > 0 ? (
                <select
                  disabled={!canEdit}
                  value={texFiles.includes(mainTex) ? mainTex : ''}
                  onChange={(e) => setMainTex(e.target.value)}
                  className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none disabled:opacity-50"
                >
                  {!texFiles.includes(mainTex) && (
                    <option value="">{mainTex}</option>
                  )}
                  {texFiles.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  disabled={!canEdit}
                  value={mainTex}
                  onChange={(e) => setMainTex(e.target.value)}
                  className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-1.5 font-mono text-xs text-[var(--po-text-primary)]"
                />
              )}
              <p className="mt-1 text-[10.5px] text-[var(--po-text-muted)]">
                {lang === 'en'
                  ? 'Switch temporarily to rebuttal.tex or appendix.tex whenever needed.'
                  : '可随时切换为 rebuttal.tex / appendix.tex 单独编译。'}
              </p>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
                {lang === 'en' ? 'Default BibTeX File' : '默认文献库 (.bib)'}
              </label>
              {bibFiles.length > 0 ? (
                <select
                  disabled={!canEdit}
                  value={bibFiles.includes(bibFile) ? bibFile : ''}
                  onChange={(e) => setBibFile(e.target.value)}
                  className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-2.5 py-1.5 font-mono text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none disabled:opacity-50"
                >
                  {!bibFiles.includes(bibFile) && (
                    <option value="">{bibFile}</option>
                  )}
                  {bibFiles.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  disabled={!canEdit}
                  value={bibFile}
                  onChange={(e) => setBibFile(e.target.value)}
                  className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-1.5 font-mono text-xs text-[var(--po-text-primary)]"
                />
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--po-text-secondary)]">
              {lang === 'en' ? 'LaTeX Compiler Engine' : 'LaTeX 编译器引擎'}
            </label>
            <select
              data-project-engine-select="true"
              disabled={!canEdit}
              value={compileEngine}
              onChange={(e) => setCompileEngine(e.target.value)}
              className="w-full rounded-md border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-3 py-1.5 text-xs text-[var(--po-text-primary)] focus:border-[#47A141] focus:outline-none disabled:opacity-50"
            >
              {ENGINE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {lang === 'en' ? opt.labelEn : opt.labelZh}
                </option>
              ))}
            </select>
          </div>

          {canEdit && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--po-border)] bg-[var(--po-bg-canvas)] px-3.5 py-2.5">
              <div>
                <div className="font-semibold text-[var(--po-text-primary)]">
                  {lang === 'en' ? 'Recompile from scratch' : '清空编译缓存并从头重编'}
                </div>
                <div className="mt-0.5 text-[10.5px] text-[var(--po-text-muted)]">
                  {lang === 'en'
                    ? 'Clears stale .aux / .bbl / build caches before compiling.'
                    : '遇到 .aux / .bbl 缓存错乱或引用问号时，一键清缓存重编。'}
                </div>
              </div>
              <button
                type="button"
                data-project-clean-recompile-btn="true"
                disabled={compiling}
                onClick={() => {
                  onCleanRecompile()
                  onClose()
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-purple-500/45 bg-purple-500/15 px-3 py-1.5 text-[11px] font-semibold text-purple-200 hover:bg-purple-500/25 disabled:opacity-45"
              >
                {compiling ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                {lang === 'en' ? 'Clean Rebuild' : '清缓存重编'}
              </button>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--po-border)] pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[var(--po-border-strong)] px-3.5 py-1.5 text-xs text-[var(--po-text-secondary)] hover:bg-[var(--po-bg-hover)]"
            >
              {lang === 'en' ? 'Cancel' : '取消'}
            </button>
            {canEdit && (
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-45"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Hammer className="h-3.5 w-3.5" />
                )}
                {lang === 'en' ? 'Save Settings' : '保存设置'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
