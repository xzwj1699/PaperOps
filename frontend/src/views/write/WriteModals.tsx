import { createPortal } from 'react-dom'
import { Loader2, Sparkles, X } from 'lucide-react'
import { useI18n } from '../../i18n'

interface WriteModalsProps {
  renameTarget: string | null
  renameNewPath: string
  renameUpdateRefs: boolean
  submittingRename: boolean
  onRenamePathChange: (val: string) => void
  onRenameUpdateRefsChange: (val: boolean) => void
  onCloseRename: () => void
  onSubmitRename: (e: React.FormEvent) => void

  deleteTarget: { path: string; isDir?: boolean; fileCount?: number } | null
  submittingDelete: boolean
  onCloseDelete: () => void
  onConfirmDelete: () => void

  uploadConflict: { files: File[]; directory: string; detail: string } | null
  uploading: boolean
  onCloseUploadConflict: () => void
  onConfirmUploadOverwrite: (files: File[], directory: string) => void

  selectionBubble: { top: number; left: number } | null
  showSelectionBubble: boolean
  onClickSelectionBubble: () => void
}

export function WriteModals({
  renameTarget,
  renameNewPath,
  renameUpdateRefs,
  submittingRename,
  onRenamePathChange,
  onRenameUpdateRefsChange,
  onCloseRename,
  onSubmitRename,
  deleteTarget,
  submittingDelete,
  onCloseDelete,
  onConfirmDelete,
  uploadConflict,
  uploading,
  onCloseUploadConflict,
  onConfirmUploadOverwrite,
  selectionBubble,
  showSelectionBubble,
  onClickSelectionBubble,
}: WriteModalsProps) {
  const { lang, t } = useI18n()

  return (
    <>
      {/* Rename / Move File Modal */}
      {renameTarget && (
        <div
          data-write-rename-modal="true"
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseRename()
          }}
        >
          <form
            onSubmit={onSubmitRename}
            className="w-full max-w-md space-y-4 rounded-xl border border-[#30363d] bg-[#161b22] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#e6edf3]">
                {t('write.renameModalTitle')}
              </h3>
              <button
                type="button"
                onClick={onCloseRename}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="mb-1 text-[11px] text-[#8b949e]">{t('write.renameOldPath')}</div>
                <div className="rounded border border-[#262c36] bg-[#0d1117] px-2.5 py-1.5 font-mono text-[#8b949e]">
                  {renameTarget}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#c9d1d9]">
                  {t('write.renameNewPath')}
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={renameNewPath}
                  onChange={(e) => onRenamePathChange(e.target.value)}
                  className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] focus:border-sky-500 focus:outline-none"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#262c36] bg-[#0d1117] p-2.5">
                <input
                  type="checkbox"
                  checked={renameUpdateRefs}
                  onChange={(e) => onRenameUpdateRefsChange(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-[#30363d] accent-sky-500"
                />
                <div>
                  <div className="font-medium text-[#e6edf3]">{t('write.renameUpdateRefs')}</div>
                  <div className="mt-0.5 text-[10.5px] text-[#8b949e]">
                    {t('write.renameUpdateRefsHint')}
                  </div>
                </div>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onCloseRename}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs text-[#c9d1d9] hover:text-[#e6edf3]"
              >
                {t('repoModal.cancel')}
              </button>
              <button
                type="submit"
                disabled={!renameNewPath.trim() || submittingRename}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {submittingRename && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submittingRename ? t('write.renaming') : t('write.renameSubmit')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete File / Folder Confirmation Modal */}
      {deleteTarget && (
        <div
          data-write-delete-modal="true"
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseDelete()
          }}
        >
          <div className="w-full max-w-md space-y-4 rounded-xl border border-red-500/35 bg-[#161b22] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-red-200">
                {t('write.deleteModalTitle')}
              </h3>
              <button
                type="button"
                onClick={onCloseDelete}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs text-[#c9d1d9]">
              <p>
                {deleteTarget.isDir
                  ? deleteTarget.fileCount && deleteTarget.fileCount > 0
                    ? lang === 'en'
                      ? `Delete this folder and all ${deleteTarget.fileCount} file(s) inside? This cannot be undone.`
                      : `确认删除该文件夹及其中的 ${deleteTarget.fileCount} 个文件？此操作不可撤销。`
                    : lang === 'en'
                      ? 'Delete this empty folder?'
                      : '确认删除这个空文件夹？'
                  : t('write.deleteConfirmDesc')}
              </p>
              <div className="rounded border border-red-500/30 bg-[#0d1117] px-3 py-2 font-mono text-red-200">
                {deleteTarget.path}
                {deleteTarget.isDir ? '/' : ''}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onCloseDelete}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs text-[#c9d1d9] hover:text-[#e6edf3]"
              >
                {t('repoModal.cancel')}
              </button>
              <button
                type="button"
                disabled={submittingDelete}
                onClick={onConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {submittingDelete && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submittingDelete ? t('write.deleting') : t('write.deleteSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upload 409 Conflict Overwrite Modal */}
      {uploadConflict && (
        <div
          data-write-conflict-modal="true"
          className="fixed inset-0 z-[500] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseUploadConflict()
          }}
        >
          <div className="w-full max-w-md space-y-4 rounded-xl border border-amber-500/40 bg-[#161b22] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-amber-200">
                {t('write.conflictTitle')}
              </h3>
              <button
                type="button"
                onClick={onCloseUploadConflict}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs text-[#c9d1d9]">
              <p>{t('write.conflictDesc')}</p>
              <div className="rounded border border-amber-500/30 bg-[#0d1117] px-3 py-2 font-mono text-[11px] text-amber-200">
                {uploadConflict.detail}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onCloseUploadConflict}
                className="rounded-md border border-[#30363d] bg-[#21262d] px-3 py-1.5 text-xs text-[#c9d1d9] hover:text-[#e6edf3]"
              >
                {t('repoModal.cancel')}
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() =>
                  onConfirmUploadOverwrite(uploadConflict.files, uploadConflict.directory)
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('write.conflictOverwrite')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cursor/Notion-style Floating Selection Pill (✨ 问 AI ⌘K) */}
      {selectionBubble &&
        showSelectionBubble &&
        typeof document !== 'undefined' &&
        createPortal(
          <button
            type="button"
            data-write-selection-bubble="true"
            style={{
              position: 'fixed',
              top: `${selectionBubble.top}px`,
              left: `${selectionBubble.left}px`,
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClickSelectionBubble}
            className="z-[380] inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--po-border-strong)] bg-[var(--po-bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--po-text-primary)] shadow-lg transition hover:border-sky-500/55 hover:bg-[var(--po-bg-hover)]"
          >
            <Sparkles className="h-3 w-3 shrink-0 text-sky-400" />
            <span>{t('write.fmtAskAi')}</span>
            <kbd className="rounded border border-[var(--po-border-strong)] bg-[var(--po-bg-canvas)] px-1 py-0.2 font-mono text-[9.5px] font-normal text-[var(--po-text-muted)]">
              ⌘K
            </kbd>
          </button>,
          document.body,
        )}
    </>
  )
}
