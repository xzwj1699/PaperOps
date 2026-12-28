import { useEffect, useState } from 'react'
import {
  Check,
  FileCode2,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import { useI18n } from '../i18n'
import type {
  CreateFromTemplatePayload,
  CreateRepoPayload,
  PaperRepo,
  PaperTemplate,
} from '../types'

interface AddRepoModalProps {
  open: boolean
  workspaceRootLocked?: boolean
  onClose: () => void
  onSubmit: (payload: CreateRepoPayload) => Promise<void>
  onCreateFromTemplate: (payload: CreateFromTemplatePayload) => Promise<void>
  onRepoImported?: (repo: PaperRepo) => void
}

const FALLBACK_TEMPLATES: PaperTemplate[] = [
  {
    id: 'systems-two-col',
    name: 'OSDI / SOSP / EuroSys (Two-Column)',
    name_zh: 'OSDI / SOSP / EuroSys 双栏系统模板',
    venue: 'OSDI / SOSP',
    description: 'Two-column 10pt systems layout with Intro, Design, and Evaluation sections.',
    description_zh: '标准双栏 10pt 系统论文结构，含 Intro / Design / Evaluation 章节与 Makefile。',
    files: ['main.tex', 'sections/1-intro.tex', 'sections/2-design.tex', 'sections/3-eval.tex', 'refs.bib'],
  },
  {
    id: 'ml-conference',
    name: 'NeurIPS / ICML / ICLR (Single-Column)',
    name_zh: 'NeurIPS / ICML / ICLR 单栏机器学习模板',
    venue: 'NeurIPS / ICML',
    description: 'Clean single-column 11pt ML template with Intro, Method, and Experiments.',
    description_zh: '清爽单栏 11pt 机器学习模板，含 Intro / Method / Experiments 章节。',
    files: ['main.tex', 'sections/1-intro.tex', 'sections/2-method.tex', 'sections/3-experiments.tex', 'refs.bib'],
  },
  {
    id: 'db-two-col',
    name: 'VLDB / SIGMOD (Two-Column)',
    name_zh: 'VLDB / SIGMOD 双栏数据库模板',
    venue: 'VLDB / SIGMOD',
    description: 'Two-column 10pt database layout with Intro, Architecture, and Evaluation.',
    description_zh: '双栏 10pt 数据库论文模板，含 Intro / Architecture / Evaluation 章节。',
    files: ['main.tex', 'sections/1-intro.tex', 'sections/2-architecture.tex', 'sections/3-eval.tex', 'refs.bib'],
  },
  {
    id: 'blank-article',
    name: 'Minimal / Blank Article',
    name_zh: '极简空白模板',
    venue: 'Article',
    description: 'Minimal single-file main.tex and refs.bib starter.',
    description_zh: '最简 main.tex + refs.bib 起步骨架，适合自由定制。',
    files: ['main.tex', 'refs.bib'],
  },
]

export function AddRepoModal({
  open,
  workspaceRootLocked = false,
  onClose,
  onSubmit,
  onCreateFromTemplate,
  onRepoImported,
}: AddRepoModalProps) {
  const { lang, t } = useI18n()

  const [mode, setMode] = useState<'import' | 'overleaf' | 'template' | 'zip' | 'clone'>(() =>
    workspaceRootLocked ? 'overleaf' : 'import',
  )

  useEffect(() => {
    if (open && workspaceRootLocked && mode === 'import') {
      setMode('overleaf')
    }
  }, [open, workspaceRootLocked, mode])

  // Overleaf Git Bridge state
  const [olName, setOlName] = useState('')
  const [olUrl, setOlUrl] = useState('')
  const [olToken, setOlToken] = useState('')
  const [olVenue, setOlVenue] = useState('OSDI / SOSP')

  // ZIP upload & Git clone state (server-safe workspace import)
  const [zipName, setZipName] = useState('')
  const [zipVenue, setZipVenue] = useState('OSDI / SOSP')
  const [zipFile, setZipFile] = useState<File | null>(null)
  const [cloneName, setCloneName] = useState('')
  const [cloneUrl, setCloneUrl] = useState('')
  const [cloneBranch, setCloneBranch] = useState('')
  const [cloneVenue, setCloneVenue] = useState('OSDI / SOSP')
  const [cloneToken, setCloneToken] = useState('')

  // Import existing state
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [mainTex, setMainTex] = useState('main.tex')
  const [bibFile, setBibFile] = useState('refs.bib')
  const [venue, setVenue] = useState('SOSP / OSDI')
  const [advisorAuthors, setAdvisorAuthors] = useState('')
  const [baseRef, setBaseRef] = useState('')

  // Template scaffolder state
  const [templates, setTemplates] = useState<PaperTemplate[]>(FALLBACK_TEMPLATES)
  const [loadingTemplates, setLoadingTemplates] = useState(false)
  const [selectedTemplate, setSelectedTemplate] = useState<string>('systems-two-col')
  const [tplName, setTplName] = useState('')
  const [tplDir, setTplDir] = useState('')
  const [tplTitle, setTplTitle] = useState('')
  const [tplVenue, setTplVenue] = useState('')
  const [initGit, setInitGit] = useState(true)
  const [compileInitial, setCompileInitial] = useState(true)

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    let cancelled = false
    setLoadingTemplates(true)
    api
      .listTemplates()
      .then((list) => {
        if (!cancelled && Array.isArray(list) && list.length > 0) {
          setTemplates(list)
        }
      })
      .catch(() => {
        // fallback templates already populated
      })
      .finally(() => {
        if (!cancelled) setLoadingTemplates(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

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

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !path.trim()) {
      setError(
        lang === 'en'
          ? 'Please enter paper name and local repository path'
          : '请填写论文名称与本地仓库绝对路径',
      )
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const authors = advisorAuthors
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      await onSubmit({
        name: name.trim(),
        path: path.trim(),
        main_tex: mainTex.trim() || 'main.tex',
        bib_file: bibFile.trim() || 'refs.bib',
        venue: venue.trim() || 'Systems Conference',
        advisor_authors: authors,
        base_ref: baseRef.trim() || null,
      })
      setName('')
      setPath('')
      setMainTex('main.tex')
      setBibFile('refs.bib')
      setVenue('SOSP / OSDI')
      setAdvisorAuthors('')
      setBaseRef('')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register repository')
    } finally {
      setSubmitting(false)
    }
  }

  const handleTemplateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!tplName.trim() || (!workspaceRootLocked && !tplDir.trim())) {
      setError(
        lang === 'en'
          ? 'Please enter paper name' + (workspaceRootLocked ? '' : ' and target directory')
          : '请填写论文简称' + (workspaceRootLocked ? '' : '与目标保存目录'),
      )
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await onCreateFromTemplate({
        name: tplName.trim(),
        directory: workspaceRootLocked ? '' : tplDir.trim(),
        template: selectedTemplate,
        venue: tplVenue.trim() || undefined,
        title: tplTitle.trim() || undefined,
        init_git: initGit,
        compile_initial: compileInitial,
      })
      setTplName('')
      setTplDir('')
      setTplTitle('')
      setTplVenue('')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create paper from template')
    } finally {
      setSubmitting(false)
    }
  }

  const handleZipSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!zipFile || !zipName.trim()) {
      setError(lang === 'en' ? 'Select a .zip file and enter a paper name' : '请选择 .zip 文件并填写论文简称')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const res = await api.importRepoZip(zipFile, zipName.trim(), zipVenue.trim() || 'generic')
      onRepoImported?.(res.repo)
      setZipFile(null)
      setZipName('')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ZIP import failed')
    } finally {
      setSubmitting(false)
    }
  }

  const handleOverleafSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!olName.trim() || !olUrl.trim() || !olToken.trim()) {
      setError(
        lang === 'en'
          ? 'Enter paper name, Overleaf project URL, and Overleaf Git Token'
          : '请填写论文简称、Overleaf 项目链接和 Overleaf Git Token',
      )
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const res = await api.cloneRepo({
        name: olName.trim(),
        git_url: olUrl.trim(),
        venue: olVenue.trim() || 'generic',
        branch: 'master',
        git_token: olToken.trim(),
      })
      onRepoImported?.(res.repo)
      setOlName('')
      setOlUrl('')
      setOlToken('')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Overleaf import failed')
    } finally {
      setSubmitting(false)
    }
  }

  const handleCloneSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!cloneName.trim() || !cloneUrl.trim()) {
      setError(lang === 'en' ? 'Enter paper name and Git HTTPS URL' : '请填写论文简称与 Git 仓库地址')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const res = await api.cloneRepo({
        name: cloneName.trim(),
        git_url: cloneUrl.trim(),
        venue: cloneVenue.trim() || 'generic',
        branch: cloneBranch.trim() || undefined,
        git_token: cloneToken.trim() || undefined,
      })
      onRepoImported?.(res.repo)
      setCloneName('')
      setCloneUrl('')
      setCloneBranch('')
      setCloneToken('')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Git clone failed')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-add-repo-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#262c36] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-[#e6edf3]">{t('repoModal.title')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#262c36] bg-[#0d1117]/60 px-5 py-2.5">
          {!workspaceRootLocked && (
            <button
              type="button"
              data-add-repo-tab="import"
              onClick={() => {
                setMode('import')
                setError(null)
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                mode === 'import'
                  ? 'bg-[#1c2330] text-[#e6edf3] ring-1 ring-sky-500/45'
                  : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
              }`}
            >
              <FolderGit2 className="h-3.5 w-3.5 text-sky-400" />
              {t('repoModal.tabImport')}
            </button>
          )}

          <button
            type="button"
            data-add-repo-tab="overleaf"
            onClick={() => {
              setMode('overleaf')
              setError(null)
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              mode === 'overleaf'
                ? 'bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/45'
                : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5 text-[#47A141]" />
            {lang === 'en' ? 'Overleaf' : 'Overleaf 导入'}
          </button>

          <button
            type="button"
            data-add-repo-tab="zip"
            onClick={() => {
              setMode('zip')
              setError(null)
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              mode === 'zip'
                ? 'bg-[#1c2330] text-[#e6edf3] ring-1 ring-sky-500/45'
                : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
            }`}
          >
            <Upload className="h-3.5 w-3.5 text-sky-400" />
            {lang === 'en' ? 'Upload ZIP' : '上传 LaTeX ZIP'}
          </button>

          <button
            type="button"
            data-add-repo-tab="clone"
            onClick={() => {
              setMode('clone')
              setError(null)
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              mode === 'clone'
                ? 'bg-[#1c2330] text-[#e6edf3] ring-1 ring-purple-500/45'
                : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5 text-purple-400" />
            {lang === 'en' ? 'Git Clone' : 'Git 克隆'}
          </button>

          <button
            type="button"
            data-add-repo-tab="template"
            onClick={() => {
              setMode('template')
              setError(null)
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              mode === 'template'
                ? 'bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/45'
                : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
            }`}
          >
            <FolderPlus className="h-3.5 w-3.5 text-emerald-400" />
            {t('repoModal.tabTemplate')}
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {error && (
            <div className="mb-3.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {mode === 'overleaf' ? (
            <form onSubmit={(e) => void handleOverleafSubmit(e)} className="space-y-4">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-emerald-200">
                <div className="font-semibold">
                  {lang === 'en'
                    ? 'Overleaf Pro / Campus Git Bridge (2-Way Pull & Push Sync)'
                    : 'Overleaf 机构版 / Pro 双向同步（支持随时拉取导师修改 & 推回 Overleaf）'}
                </div>
                <p className="mt-1 text-[11px] opacity-85">
                  {lang === 'en'
                    ? 'Paste your Overleaf project link and Git Authentication Token (Overleaf → Account Settings → Git Integration). Using Overleaf Free?'
                    : '直接粘贴 Overleaf 浏览器项目链接和 Git Token（Overleaf → Account Settings → Git Integration 生成）。如果使用免费版 Overleaf？'}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('zip')
                      setError(null)
                    }}
                    className="font-semibold underline hover:text-white"
                  >
                    {lang === 'en' ? 'Import via Download Source (.zip) →' : '改用 Download Source (.zip) 导入 →'}
                  </button>
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.nameLabel')} <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={olName}
                    onChange={(e) => setOlName(e.target.value)}
                    placeholder="MyPaper"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] focus:border-[#47A141] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.venueLabel')}
                  </label>
                  <input
                    type="text"
                    value={olVenue}
                    onChange={(e) => setOlVenue(e.target.value)}
                    placeholder="OSDI / ICML"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] focus:border-[#47A141] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                  {lang === 'en' ? 'Overleaf Project URL' : 'Overleaf 项目链接'}{' '}
                  <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={olUrl}
                  onChange={(e) => setOlUrl(e.target.value)}
                  placeholder="https://www.overleaf.com/project/65f1a2b3c4d5e6f7a8b9c0d1"
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-[#47A141] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                  {lang === 'en' ? 'Overleaf Git Token' : 'Overleaf Git Token'}{' '}
                  <span className="text-red-400">*</span>
                </label>
                <input
                  type="password"
                  required
                  value={olToken}
                  onChange={(e) => setOlToken(e.target.value)}
                  placeholder="olp_..."
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-[#47A141] focus:outline-none"
                />
                <p className="mt-1 text-[10.5px] text-[#8b949e]">
                  {lang === 'en'
                    ? 'Encrypted on disk (never written into .git/config) and reused for 1-click Pull & Push.'
                    : 'Token 将加密保存在服务端（不写入 .git/config），导入后即可一键 Pull / Push。'}
                </p>
              </div>

              <div className="flex justify-end gap-2 border-t border-[#262c36] pt-4">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting || !olName.trim() || !olUrl.trim() || !olToken.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <GitBranch className="h-3.5 w-3.5" />
                  )}
                  {lang === 'en' ? 'Import & Link Sync' : '导入并绑定双向同步'}
                </button>
              </div>
            </form>
          ) : mode === 'zip' ? (
            <form onSubmit={(e) => void handleZipSubmit(e)} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.nameLabel')} <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={zipName}
                    onChange={(e) => setZipName(e.target.value)}
                    placeholder="MyPaper"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.venueLabel')}
                  </label>
                  <input
                    type="text"
                    value={zipVenue}
                    onChange={(e) => setZipVenue(e.target.value)}
                    placeholder="OSDI / ICML"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                  {lang === 'en' ? 'LaTeX Project Archive (.zip)' : 'Overleaf / LaTeX 压缩包 (.zip)'}{' '}
                  <span className="text-red-400">*</span>
                </label>
                <input
                  type="file"
                  accept=".zip,application/zip"
                  required
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null
                    setZipFile(f)
                    if (f && !zipName.trim()) {
                      setZipName(f.name.replace(/\.zip$/i, ''))
                    }
                  }}
                  className="w-full rounded-md border border-dashed border-[#30363d] bg-[#0d1117] px-3 py-4 text-xs text-[#c9d1d9]"
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-[#262c36] pt-4">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting || !zipFile}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                >
                  {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  {lang === 'en' ? 'Upload & Import' : '上传并导入'}
                </button>
              </div>
            </form>
          ) : mode === 'clone' ? (
            <form onSubmit={(e) => void handleCloneSubmit(e)} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.nameLabel')} <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={cloneName}
                    onChange={(e) => setCloneName(e.target.value)}
                    placeholder="MyPaper"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.venueLabel')}
                  </label>
                  <input
                    type="text"
                    value={cloneVenue}
                    onChange={(e) => setCloneVenue(e.target.value)}
                    placeholder="OSDI / ICML"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                  {lang === 'en' ? 'Git HTTPS URL' : 'Git HTTPS 仓库地址'}{' '}
                  <span className="text-red-400">*</span>
                </label>
                <input
                  type="url"
                  required
                  value={cloneUrl}
                  onChange={(e) => setCloneUrl(e.target.value)}
                  placeholder="https://github.com/org/my-paper.git"
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {lang === 'en' ? 'Branch (optional)' : '分支（可选）'}
                  </label>
                  <input
                    type="text"
                    value={cloneBranch}
                    onChange={(e) => setCloneBranch(e.target.value)}
                    placeholder="main"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {lang === 'en' ? 'Access Token (for private repos)' : '访问令牌（私有仓库可选）'}
                  </label>
                  <input
                    type="password"
                    value={cloneToken}
                    onChange={(e) => setCloneToken(e.target.value)}
                    placeholder="ghp_..."
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 border-t border-[#262c36] pt-4">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#47A141] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#3d8d38] disabled:opacity-50"
                >
                  {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitBranch className="h-3.5 w-3.5" />}
                  {lang === 'en' ? 'Clone & Import' : '克隆并导入'}
                </button>
              </div>
            </form>
          ) : mode === 'import' ? (
            <form onSubmit={handleImportSubmit} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.nameLabel')} <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="FastKV-Paper"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    required
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.venueLabel')}
                  </label>
                  <input
                    type="text"
                    value={venue}
                    onChange={(e) => setVenue(e.target.value)}
                    placeholder="OSDI / SOSP / SIGMOD"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                  {t('repoModal.pathLabel')} <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder="/path/to/your-latex-paper"
                  className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.mainTexLabel')}
                  </label>
                  <input
                    type="text"
                    value={mainTex}
                    onChange={(e) => setMainTex(e.target.value)}
                    placeholder="main.tex"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.bibLabel')}
                  </label>
                  <input
                    type="text"
                    value={bibFile}
                    onChange={(e) => setBibFile(e.target.value)}
                    placeholder="refs.bib"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.advisorLabel')}
                  </label>
                  <input
                    type="text"
                    value={advisorAuthors}
                    onChange={(e) => setAdvisorAuthors(e.target.value)}
                    placeholder="Jane Doe, advisor@uni.edu"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                  <p className="mt-1 text-[10px] text-[#8b949e]">{t('repoModal.advisorHint')}</p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.baseRefLabel')}
                  </label>
                  <input
                    type="text"
                    value={baseRef}
                    onChange={(e) => setBaseRef(e.target.value)}
                    placeholder="HEAD~1 / origin/main"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-4">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? t('repoModal.importing') : t('repoModal.importSubmit')}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleTemplateSubmit} className="space-y-4">
              {/* 4 Template Cards */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-[#c9d1d9]">
                  <span>{t('repoModal.tplChoose')}</span>
                  {loadingTemplates && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {templates.map((tpl) => {
                    const active = selectedTemplate === tpl.id
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        data-template-card={tpl.id}
                        data-active={active ? 'true' : 'false'}
                        onClick={() => setSelectedTemplate(tpl.id)}
                        className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                          active
                            ? 'border-emerald-500/60 bg-emerald-500/10 text-[#e6edf3] ring-1 ring-emerald-500/35'
                            : 'border-[#262c36] bg-[#0d1117] text-[#8b949e] hover:border-[#3c4452] hover:text-[#e6edf3]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded bg-[#161b22] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                            <FileCode2 className="h-3 w-3" />
                            {tpl.venue}
                          </span>
                          <span
                            className={`flex h-4 w-4 items-center justify-center rounded-full border ${
                              active
                                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                                : 'border-[#30363d]'
                            }`}
                          >
                            {active && <Check className="h-2.5 w-2.5" />}
                          </span>
                        </div>
                        <div className="mt-2 text-xs font-semibold text-[#e6edf3]">
                          {lang === 'en' ? tpl.name : tpl.name_zh || tpl.name}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[#8b949e]">
                          {lang === 'en' ? tpl.description : tpl.description_zh || tpl.description}
                        </p>
                        <div className="mt-2 font-mono text-[10px] text-[#6e7681]">
                          {t('repoModal.tplFilesCount', { n: tpl.files?.length ?? 0 })}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Paper Name & Target Directory */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.nameLabel')} <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={tplName}
                    onChange={(e) => {
                      const val = e.target.value
                      setTplName(val)
                      if (!tplDir || tplDir.startsWith('~/papers/')) {
                        const slug = val
                          .trim()
                          .toLowerCase()
                          .replace(/[^a-z0-9_-]+/g, '-')
                          .replace(/^-+|-+$/g, '')
                        setTplDir(slug ? `~/papers/${slug}` : '')
                      }
                    }}
                    placeholder="MySystem-Paper"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                    required
                  />
                </div>

                {!workspaceRootLocked && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                      {t('repoModal.tplDirLabel')} <span className="text-red-400">*</span>
                    </label>
                    <input
                      type="text"
                      value={tplDir}
                      onChange={(e) => setTplDir(e.target.value)}
                      placeholder="~/papers/my-paper"
                      className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                      required
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.tplTitleLabel')}
                  </label>
                  <input
                    type="text"
                    value={tplTitle}
                    onChange={(e) => setTplTitle(e.target.value)}
                    placeholder="A High-Throughput System for ..."
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                    {t('repoModal.venueLabel')}
                  </label>
                  <input
                    type="text"
                    value={tplVenue}
                    onChange={(e) => setTplVenue(e.target.value)}
                    placeholder="OSDI '26"
                    className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Options */}
              <div className="flex flex-wrap items-center gap-5 rounded-lg border border-[#262c36] bg-[#0d1117]/70 px-3.5 py-2.5 text-xs text-[#c9d1d9]">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={initGit}
                    onChange={(e) => setInitGit(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-emerald-500"
                  />
                  {t('repoModal.tplInitGit')}
                </label>

                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={compileInitial}
                    onChange={(e) => setCompileInitial(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#30363d] bg-[#0d1117] accent-emerald-500"
                  />
                  {t('repoModal.tplCompile')}
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[#262c36] pt-4">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-[#30363d] bg-[#21262d] px-3.5 py-1.5 text-xs font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
                >
                  {t('repoModal.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t('repoModal.tplCreating')}
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      {t('repoModal.tplSubmit')}
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
