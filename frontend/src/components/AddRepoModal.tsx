import { useState } from 'react'
import { FolderGit2, X } from 'lucide-react'
import type { CreateRepoPayload } from '../types'

interface AddRepoModalProps {
  open: boolean
  onClose: () => void
  onSubmit: (payload: CreateRepoPayload) => Promise<void>
}

export function AddRepoModal({ open, onClose, onSubmit }: AddRepoModalProps) {
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [mainTex, setMainTex] = useState('main.tex')
  const [bibFile, setBibFile] = useState('refs.bib')
  const [venue, setVenue] = useState('SOSP / OSDI')
  const [advisorAuthors, setAdvisorAuthors] = useState('')
  const [baseRef, setBaseRef] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!open) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !path.trim()) {
      setError('请填写论文名称与本地仓库绝对路径')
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
      setError(err instanceof Error ? err.message : '添加论文仓库失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#262c36] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-[#e6edf3]">添加论文仓库</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5 p-5">
          {error && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                论文简称 <span className="text-red-400">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如: FastKV-Paper"
                className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">目标顶会 Venue</label>
              <input
                type="text"
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="例如: OSDI / SOSP / SIGMOD"
                className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
              本地 LaTeX 仓库路径 <span className="text-red-400">*</span>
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
              <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">入口主文件</label>
              <input
                type="text"
                value={mainTex}
                onChange={(e) => setMainTex(e.target.value)}
                placeholder="main.tex"
                className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 font-mono text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">BibTeX 文件</label>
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
                受保护作者 (git blame)
              </label>
              <input
                type="text"
                value={advisorAuthors}
                onChange={(e) => setAdvisorAuthors(e.target.value)}
                placeholder="Jane Doe, advisor@uni.edu"
                className="w-full rounded-md border border-[#30363d] bg-[#0d1117] px-3 py-1.5 text-xs text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-1 text-[10px] text-[#8b949e]">逗号分隔，命中其修改行将触发保护锁</p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
                Git Base Ref (可选)
              </label>
              <input
                type="text"
                value={baseRef}
                onChange={(e) => setBaseRef(e.target.value)}
                placeholder="HEAD~1 或 origin/main"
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
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {submitting ? '注册中...' : '添加仓库'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
