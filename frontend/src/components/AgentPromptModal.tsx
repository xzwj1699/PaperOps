import { useEffect, useState } from 'react'
import { Check, Copy, Loader2, Sparkles, Terminal, X } from 'lucide-react'
import { api } from '../api/client'
import { CustomSelect } from './CustomSelect'
import { useI18n } from '../i18n'
import type { SectionState } from '../types'

interface AgentPromptModalProps {
  open: boolean
  repoId: string | null
  repoName?: string
  sections: SectionState[]
  initialMode?: 'review' | 'pr'
  initialSectionFile?: string
  initialIssueIds?: string[]
  onClose: () => void
  onCopied?: () => void
}

const PERSONA_OPTIONS = [
  {
    id: 'advisor',
    labelZh: 'Advisor 导师视角',
    labelEn: 'Advisor',
    descZh: '叙事主线、动机锋利度与审稿致命弱点',
    descEn: 'Narrative arc, motivation sharpness, and fatal weaknesses',
  },
  {
    id: 'pc',
    labelZh: 'PC 顶会审稿人',
    labelEn: 'PC Reviewer',
    descZh: '实验严谨性、论断支撑度与基线公平性',
    descEn: 'Evaluation rigor, claim support, and baseline fairness',
  },
  {
    id: 'de_ai',
    labelZh: 'De-AI 去味润色',
    labelEn: 'De-AI Polish',
    descZh: '消除机械模板句、空洞副词与冗余总结',
    descEn: 'Remove template phrasing, empty adverbs, and formulaic summaries',
  },
  {
    id: 'bib',
    labelZh: 'BibTeX 规范',
    labelEn: 'BibTeX',
    descZh: '补全会议年份、页码与 ArXiv 转正式版',
    descEn: 'Upgrade arXiv preprints and fix missing citation metadata',
  },
  {
    id: 'anon',
    labelZh: '双盲匿名检查',
    labelEn: 'Double-Blind',
    descZh: '排查机构、仓库、致谢与元信息泄露',
    descEn: 'Detect institution, repo, funding, and metadata leaks',
  },
]

export function AgentPromptModal({
  open,
  repoId,
  repoName,
  sections,
  initialMode = 'review',
  initialSectionFile,
  initialIssueIds,
  onClose,
  onCopied,
}: AgentPromptModalProps) {
  const { lang } = useI18n()
  const [mode, setMode] = useState<'review' | 'pr'>(initialMode)
  const [personas, setPersonas] = useState<string[]>(['advisor', 'pc', 'de_ai'])
  const [sectionFile, setSectionFile] = useState<string>(initialSectionFile ?? '')
  const [issueIds, setIssueIds] = useState<string[]>(initialIssueIds ?? [])
  const [prompt, setPrompt] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!open) return
    setMode(initialMode)
    setSectionFile(initialSectionFile ?? '')
    setIssueIds(initialIssueIds ?? [])
    setCopied(false)
  }, [open, initialMode, initialSectionFile, initialIssueIds])

  const generate = async (
    reqMode: 'review' | 'pr',
    reqPersonas: string[],
    reqSection: string,
    reqIssueIds: string[],
  ) => {
    if (!repoId) return
    setLoading(true)
    setError(null)
    try {
      const res = await api.generateAgentPrompt({
        repo_id: repoId,
        mode: reqMode,
        personas: reqPersonas.length > 0 ? reqPersonas : ['advisor', 'pc'],
        section_file: reqSection || undefined,
        issue_ids: reqIssueIds.length > 0 ? reqIssueIds : undefined,
      })
      const rawPrompt = res.prompt || ''
      const hasChineseDirective =
        rawPrompt.includes('中文') || rawPrompt.toLowerCase().includes('chinese')
      setPrompt(
        lang === 'en' || hasChineseDirective
          ? rawPrompt
          : `【语言要求】请务必使用简洁自然的中文撰写所有 Issue 标题、审阅依据、PR 标题/摘要及评论回复（仅引用论文英文原文与 LaTeX Diff 代码保留英文）。\n\n${rawPrompt}`,
      )
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : lang === 'en'
            ? 'Failed to generate agent prompt'
            : '生成 Agent 指令失败',
      )
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open || !repoId) return
    void generate(
      initialMode,
      personas,
      initialSectionFile ?? '',
      initialIssueIds ?? [],
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, repoId, initialMode, initialSectionFile, initialIssueIds])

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
    setPersonas((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id],
    )
  }

  const handleCopy = async () => {
    if (!prompt) return
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied(true)
      onCopied?.()
      setTimeout(() => setCopied(false), 2200)
    } catch {
      // Fallback textarea selection
      const ta = document.createElement('textarea')
      ta.value = prompt
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
      setCopied(true)
      onCopied?.()
      setTimeout(() => setCopied(false), 2200)
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[500] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#262c36] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#e6edf3]">
                {lang === 'en'
                  ? 'Agent-Native Review / PR Prompt Generator'
                  : 'Agent-Native 审稿 / PR 指令生成器'}
              </h2>
              <p className="text-[11px] text-[#8b949e]">
                {lang === 'en'
                  ? 'Copy and paste into your AI Agent chat to run'
                  : '复制后粘贴到 AI Agent 对话中执行'}
                {repoName ? ` · ${repoName}` : ''}
              </p>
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

        {/* Config strip */}
        <div className="space-y-3 border-b border-[#262c36] bg-[#0d1117]/60 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-lg border border-[#30363d] bg-[#0d1117] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMode('review')}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  mode === 'review'
                    ? 'bg-sky-600 text-white'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                {lang === 'en' ? 'Review Issues' : '审稿发现 Issues (Review)'}
              </button>
              <button
                type="button"
                onClick={() => setMode('pr')}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  mode === 'pr'
                    ? 'bg-emerald-600 text-white'
                    : 'text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                {lang === 'en' ? 'Draft Minimal-Diff PR (Plan A/B)' : '生成最小改动 PR (Plan A/B)'}
              </button>
            </div>

            {sections.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-[#8b949e]">
                  {lang === 'en' ? 'Section:' : '限定章节:'}
                </span>
                <CustomSelect
                  value={sectionFile}
                  onChange={setSectionFile}
                  options={[
                    {
                      value: '',
                      label: lang === 'en' ? 'All Sections (.tex)' : '全部章节 (All .tex)',
                    },
                    ...sections.map((s) => ({
                      value: s.file,
                      label: s.file,
                      sublabel: s.title || undefined,
                    })),
                  ]}
                  size="sm"
                  className="min-w-[190px] max-w-[280px]"
                  buttonClassName="font-mono"
                  menuMinWidth={240}
                  dataTestId="agent-prompt-section-select"
                />
              </div>
            )}

            {issueIds.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                {lang === 'en'
                  ? `Linked ${issueIds.length} issue(s)`
                  : `已关联 ${issueIds.length} 条 Issues`}
                <button
                  type="button"
                  onClick={() => setIssueIds([])}
                  className="ml-0.5 hover:text-[#e6edf3]"
                  title={lang === 'en' ? 'Clear linked issues' : '清空关联 Issues'}
                >
                  ×
                </button>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {PERSONA_OPTIONS.map((p) => {
                const active = personas.includes(p.id)
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => togglePersona(p.id)}
                    title={lang === 'en' ? p.descEn : p.descZh}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                        : 'border-[#30363d] bg-[#161b22] text-[#8b949e] hover:text-[#e6edf3]'
                    }`}
                  >
                    {lang === 'en' ? p.labelEn : p.labelZh}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => void generate(mode, personas, sectionFile, issueIds)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1 text-xs font-medium text-[#e6edf3] hover:bg-[#2a313c] disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Terminal className="h-3.5 w-3.5 text-sky-400" />
              )}
              {lang === 'en' ? 'Regenerate' : '重新生成指令'}
            </button>
          </div>
        </div>

        {/* Prompt Output */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {error ? (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-300">
              {error}
            </div>
          ) : loading && !prompt ? (
            <div className="flex h-48 items-center justify-center gap-2 text-xs text-[#8b949e]">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              {lang === 'en' ? 'Assembling context and style rules...' : '正在拼装上下文与品味规则...'}
            </div>
          ) : (
            <pre className="whitespace-pre-wrap rounded-lg border border-[#30363d] bg-[#0d1117] p-4 font-mono text-[12px] leading-relaxed text-[#c9d1d9]">
              {prompt}
            </pre>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[#262c36] px-5 py-3">
          <span className="text-[11px] text-[#8b949e]">
            {lang === 'en'
              ? 'Refresh after execution to inspect new threads or Plan A/B PR proposals.'
              : '执行完毕后刷新页面，新的 Issues 或 Plan A/B PR 将自动出现在工作台。'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs font-medium text-[#c9d1d9] hover:bg-[#2a313c]"
            >
              {lang === 'en' ? 'Close' : '关闭'}
            </button>
            <button
              type="button"
              disabled={!prompt || loading}
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  {lang === 'en' ? 'Copied' : '已复制到剪贴板'}
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  {lang === 'en' ? 'Copy Prompt' : '复制指令'}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
