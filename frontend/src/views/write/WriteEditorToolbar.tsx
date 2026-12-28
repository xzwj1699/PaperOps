import type { RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  Bold,
  BookMarked,
  ChevronDown,
  Code2,
  Hammer,
  Italic,
  Loader2,
  PanelLeftOpen,
  Save,
  Sigma,
  Sparkles,
  SpellCheck2,
  Table2,
  WrapText,
  Zap,
} from 'lucide-react'
import { MathSymbolPopover } from '../../components/MathSymbolPopover'
import { useI18n } from '../../i18n'
import type { LatexTemplateEnv } from '../../utils/latexCmExtensions'
import type { LatexSymbolItem } from '../../utils/latexSymbols'

interface WriteEditorToolbarProps {
  hidden: boolean
  treeCollapsed: boolean
  activeFile: string | null
  cursorLine: number
  canEdit: boolean
  serverMode: boolean
  yjsStatus: 'off' | 'connecting' | 'connected' | 'disconnected'
  dirty: boolean
  softWrap: boolean
  autoCompile: boolean
  saving: 'save' | 'compile' | null
  hasSelection: boolean
  vimMode: boolean
  wordCounts: { total: number; selected: number }
  mathPreviewEnabled: boolean
  symbolPopoverOpen: boolean
  envMenuOpen: boolean
  envMenuCoords: { top: number; left: number }
  symbolsBtnRef: RefObject<HTMLButtonElement | null>
  envBtnRef: RefObject<HTMLButtonElement | null>
  envMenuRef: RefObject<HTMLDivElement | null>
  onExpandTree: () => void
  onToggleSoftWrap: () => void
  onToggleAutoCompile: () => void
  onSave: (compileAfter: boolean) => void
  onWrapSelection: (prefix: string, suffix: string) => void
  onToggleComment: () => void
  onToggleSymbolPopover: () => void
  onCloseSymbolPopover: () => void
  onSelectMathSymbol: (sym: LatexSymbolItem) => void
  onToggleEnvMenu: () => void
  onSelectEnvTemplate: (env: LatexTemplateEnv) => void
  onOpenTableModal: () => void
  onOpenCitationModal: () => void
  onRunProseCheck: () => void
  proseChecking?: boolean
  proseCount?: number | null
  onOpenInlineAi: () => void
  onToggleMathPreview: () => void
}

const ENV_TEMPLATES: Array<{ id: LatexTemplateEnv; desc: string }> = [
  { id: 'equation', desc: '单行编号公式' },
  { id: 'align', desc: '多行对齐公式' },
  { id: 'itemize', desc: '无序列表' },
  { id: 'enumerate', desc: '有序列表' },
  { id: 'figure', desc: '单栏图片' },
  { id: 'figure*', desc: '双栏通栏图片' },
]

export function WriteEditorToolbar({
  hidden,
  treeCollapsed,
  activeFile,
  cursorLine,
  canEdit,
  serverMode,
  yjsStatus,
  dirty,
  softWrap,
  autoCompile,
  saving,
  hasSelection,
  vimMode,
  wordCounts,
  mathPreviewEnabled,
  symbolPopoverOpen,
  envMenuOpen,
  envMenuCoords,
  symbolsBtnRef,
  envBtnRef,
  envMenuRef,
  onExpandTree,
  onToggleSoftWrap,
  onToggleAutoCompile,
  onSave,
  onWrapSelection,
  onToggleComment,
  onToggleSymbolPopover,
  onCloseSymbolPopover,
  onSelectMathSymbol,
  onToggleEnvMenu,
  onSelectEnvTemplate,
  onOpenTableModal,
  onOpenCitationModal,
  onRunProseCheck,
  proseChecking,
  proseCount,
  onOpenInlineAi,
  onToggleMathPreview,
}: WriteEditorToolbarProps) {
  const { lang, t } = useI18n()

  return (
    <>
      {/* Compact Editor Header Toolbar */}
      <div
        className={
          hidden
            ? 'hidden'
            : 'flex flex-wrap items-center justify-between gap-2 border-b border-[#262c36] bg-[#161b22] px-3 py-2'
        }
      >
        <div className="flex min-w-0 items-center gap-2">
          {treeCollapsed && (
            <button
              type="button"
              onClick={onExpandTree}
              title={t('write.expandTree')}
              className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}

          {activeFile ? (
            <div className="flex min-w-0 items-center gap-2">
              <span
                data-write-active-file={activeFile}
                className="truncate rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-xs font-medium text-[#e6edf3]"
              >
                {activeFile}
              </span>
              <span className="rounded bg-[#21262d] px-1.5 py-0.5 font-mono text-[10px] text-[#8b949e]">
                L{cursorLine}
              </span>
              {!canEdit && (
                <span
                  data-write-readonly="true"
                  className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 text-[10px] font-semibold text-sky-300"
                >
                  {lang === 'en' ? 'Read-only reviewer' : '只读审阅'}
                </span>
              )}
              {serverMode && yjsStatus !== 'off' && (
                <span
                  data-yjs-status={yjsStatus}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    yjsStatus === 'connected'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : yjsStatus === 'disconnected'
                        ? 'bg-red-500/15 text-red-300'
                        : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      yjsStatus === 'connected'
                        ? 'bg-emerald-400'
                        : yjsStatus === 'disconnected'
                          ? 'bg-red-400'
                          : 'animate-pulse bg-amber-400'
                    }`}
                  />
                  {yjsStatus === 'connected'
                    ? lang === 'en'
                      ? 'Live Sync'
                      : '实时协同'
                    : yjsStatus === 'disconnected'
                      ? lang === 'en'
                        ? 'Disconnected · Reconnecting'
                        : '已断开 · 重连中'
                      : lang === 'en'
                        ? 'Syncing...'
                        : '连接中...'}
                </span>
              )}
              {dirty && (
                <span
                  data-write-dirty="true"
                  className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  {t('write.unsaved')}
                </span>
              )}
            </div>
          ) : (
            <span className="text-xs text-[#8b949e]">{t('write.selectFileHint')}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleSoftWrap}
            title={t('write.wrap')}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition ${
              softWrap
                ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                : 'border-[#30363d] bg-[#21262d] text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <WrapText className="h-3 w-3" />
            {t('write.wrap')}
          </button>

          {canEdit && (
            <>
              <button
                type="button"
                data-write-autocompile-toggle="true"
                onClick={onToggleAutoCompile}
                title={
                  lang === 'en'
                    ? 'Auto-compile PDF after 2.5s editing pause'
                    : '编辑停顿 2.5 秒后自动静默编译 PDF'
                }
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition ${
                  autoCompile
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                    : 'border-[#30363d] bg-[#21262d] text-[#8b949e] hover:text-[#e6edf3]'
                }`}
              >
                <Zap className="h-3 w-3" />
                {lang === 'en' ? 'Auto Compile' : '自动编译'}
              </button>

              <button
                type="button"
                data-write-save="true"
                disabled={!activeFile || saving !== null}
                onClick={() => onSave(false)}
                className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#21262d] px-2.5 py-1 text-[11px] font-medium text-[#e6edf3] hover:bg-[#2a313c] disabled:opacity-40"
              >
                {saving === 'save' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Save className="h-3 w-3 text-[#8b949e]" />
                )}
                {saving === 'save' ? t('write.saving') : t('write.save')}
              </button>

              <button
                type="button"
                data-write-save-compile="true"
                disabled={!activeFile || saving !== null}
                onClick={() => onSave(true)}
                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-40"
              >
                {saving === 'compile' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Hammer className="h-3 w-3" />
                )}
                {saving === 'compile' ? t('write.compiling') : t('write.saveCompile')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Compact Formatting Micro-Bar */}
      <div
        data-write-format-bar="true"
        className={
          hidden || !canEdit
            ? 'hidden'
            : 'flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[#262c36] bg-[#11161f] px-2.5 text-[11px]'
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            data-fmt-bold="true"
            disabled={!activeFile}
            onClick={() => onWrapSelection('\\textbf{', '}')}
            title={t('write.fmtBold')}
            className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-sky-300 disabled:opacity-40"
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-fmt-italic="true"
            disabled={!activeFile}
            onClick={() => onWrapSelection('\\textit{', '}')}
            title={t('write.fmtItalic')}
            className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-sky-300 disabled:opacity-40"
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-fmt-code="true"
            disabled={!activeFile}
            onClick={() => onWrapSelection('\\texttt{', '}')}
            title={t('write.fmtCode')}
            className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-sky-300 disabled:opacity-40"
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-fmt-math="true"
            disabled={!activeFile}
            onClick={() => onWrapSelection('$', '$')}
            title={t('write.fmtMath')}
            className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded font-mono text-xs font-bold text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-indigo-300 disabled:opacity-40"
          >
            $
          </button>
          <button
            type="button"
            data-fmt-comment="true"
            disabled={!activeFile}
            onClick={onToggleComment}
            title={t('write.fmtComment')}
            className="inline-flex h-6 w-5.5 shrink-0 items-center justify-center rounded font-mono text-xs font-bold text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-amber-300 disabled:opacity-40"
          >
            %
          </button>

          <span className="mx-1 h-4 w-px shrink-0 bg-[#262c36]" />

          <button
            ref={symbolsBtnRef}
            type="button"
            data-write-symbols-btn="true"
            disabled={!activeFile}
            onClick={onToggleSymbolPopover}
            className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 font-medium transition disabled:opacity-40 ${
              symbolPopoverOpen
                ? 'bg-indigo-500/25 text-indigo-200 ring-1 ring-indigo-500/45'
                : 'text-[#c9d1d9] hover:bg-[#21262d] hover:text-indigo-200'
            }`}
          >
            <Sigma className="h-3.5 w-3.5 text-indigo-400" />
            <span>{t('write.fmtSymbols')}</span>
          </button>

          <MathSymbolPopover
            open={symbolPopoverOpen}
            anchorRef={symbolsBtnRef}
            onClose={onCloseSymbolPopover}
            onSelectSymbol={onSelectMathSymbol}
          />

          <button
            ref={envBtnRef}
            type="button"
            data-write-env-btn="true"
            disabled={!activeFile}
            onClick={onToggleEnvMenu}
            className={`inline-flex h-6 shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1.5 font-medium transition disabled:opacity-40 ${
              envMenuOpen
                ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40'
                : 'text-[#c9d1d9] hover:bg-[#21262d] hover:text-[#e6edf3]'
            }`}
          >
            <span>{t('write.fmtEnv')}</span>
            <ChevronDown className="h-3 w-3 text-[#8b949e]" />
          </button>

          {envMenuOpen &&
            createPortal(
              <div
                ref={envMenuRef}
                data-write-env-menu="true"
                style={{
                  position: 'fixed',
                  top: `${envMenuCoords.top}px`,
                  left: `${envMenuCoords.left}px`,
                }}
                className="z-[400] w-44 overflow-hidden rounded-lg border border-[#30363d] bg-[#161b22] p-1 shadow-xl"
              >
                {ENV_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    data-write-env-option={tpl.id}
                    onClick={() => onSelectEnvTemplate(tpl.id)}
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition hover:bg-[#21262d]"
                  >
                    <span className="font-mono text-[11px] font-semibold text-sky-300">
                      {tpl.id}
                    </span>
                    <span className="text-[10px] text-[#8b949e]">
                      {lang === 'en' ? `\\begin{${tpl.id}}` : tpl.desc}
                    </span>
                  </button>
                ))}
              </div>,
              document.body,
            )}

          <button
            type="button"
            data-write-table-btn="true"
            disabled={!activeFile}
            onClick={onOpenTableModal}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 font-medium text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-emerald-300 disabled:opacity-40"
          >
            <Table2 className="h-3.5 w-3.5 text-emerald-400" />
            <span>{t('write.fmtTable')}</span>
          </button>

          <button
            type="button"
            data-write-cite-btn="true"
            disabled={!activeFile}
            onClick={onOpenCitationModal}
            title={
              lang === 'en'
                ? 'Search arXiv / DOI / DBLP and insert BibTeX + \\cite{}'
                : '搜 arXiv / DOI / DBLP 文献并自动写入 .bib 插入 \\cite{}'
            }
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 font-medium text-[#c9d1d9] transition hover:bg-[#21262d] hover:text-[#47A141] disabled:opacity-40"
          >
            <BookMarked className="h-3.5 w-3.5 text-[#47A141]" />
            <span>{lang === 'en' ? 'Cite' : '文献'}</span>
          </button>

          <button
            type="button"
            data-write-prose-btn="true"
            disabled={!activeFile || !activeFile.toLowerCase().endsWith('.tex') || Boolean(proseChecking)}
            onClick={onRunProseCheck}
            title={
              lang === 'en'
                ? 'LaTeX-aware English typo, repeated word & a/an check'
                : 'LaTeX 感知英文拼写、重复词与冠词检查（自动跳过公式与命令）'
            }
            className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 font-medium transition disabled:opacity-40 ${
              proseCount && proseCount > 0
                ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/35'
                : 'text-[#c9d1d9] hover:bg-[#21262d] hover:text-amber-300'
            }`}
          >
            {proseChecking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
            ) : (
              <SpellCheck2 className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span>{lang === 'en' ? 'Prose' : '纠错'}</span>
            {typeof proseCount === 'number' && proseCount > 0 && (
              <span className="rounded-full bg-amber-500/25 px-1 font-mono text-[9.5px] font-semibold">
                {proseCount}
              </span>
            )}
          </button>

          <span className="mx-1 h-4 w-px shrink-0 bg-[#262c36]" />

          <button
            type="button"
            data-write-ask-ai-btn="true"
            disabled={!activeFile || !hasSelection}
            onClick={onOpenInlineAi}
            title={t('write.fmtAskAiTip')}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded border border-sky-500/35 bg-sky-500/12 px-2 font-medium text-sky-200 transition enabled:hover:bg-sky-500/22 disabled:cursor-not-allowed disabled:border-transparent disabled:bg-transparent disabled:text-[#6e7681] disabled:opacity-55"
          >
            <Sparkles className="h-3 w-3 text-sky-400" />
            <span>{t('write.fmtAskAi')}</span>
            <span className="font-mono text-[9.5px] opacity-75">⌘K</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 border-l border-[#262c36] pl-2">
          {vimMode && (
            <span
              data-write-vim-badge="true"
              className="shrink-0 whitespace-nowrap rounded border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.2 font-mono text-[9.5px] font-bold text-amber-300"
            >
              VIM
            </span>
          )}

          {activeFile && (
            <span
              data-write-word-count="true"
              className="shrink-0 whitespace-nowrap font-mono text-[10.5px] text-[#8b949e]"
            >
              {wordCounts.selected > 0
                ? t('write.wordCountSelected', {
                    sel: wordCounts.selected,
                    total: wordCounts.total,
                  })
                : t('write.wordCount', { n: wordCounts.total })}
            </span>
          )}

          <button
            type="button"
            data-write-math-preview-toggle="true"
            onClick={onToggleMathPreview}
            className={`inline-flex h-5.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[10px] font-medium transition ${
              mathPreviewEnabled
                ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-200'
                : 'border-[#30363d] bg-[#161b22] text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            <Sigma className="h-2.5 w-2.5" />
            {t('write.fmtMathPreview')}
          </button>
        </div>
      </div>
    </>
  )
}
