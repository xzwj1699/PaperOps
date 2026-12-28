import type { FormEvent, ReactNode } from 'react'
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Copy,
  FileCode2,
  FileImage,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useI18n } from '../../i18n'
import type { FileTreeNode } from '../../utils/fileTree'

interface WriteFileTreePaneProps {
  canEdit?: boolean
  visibleFileTree: FileTreeNode[]
  allDirPaths: string[]
  allDirsExpanded: boolean
  expandedDirs: Set<string>
  filterExpandedDirs: Set<string>
  fileFilter: string
  activeFile: string | null
  previewFigure: string | null
  mainTex?: string
  copiedFigure: string | null
  loadingTree: boolean
  uploading: boolean
  isDragOverTree: boolean
  dropTargetDir: string
  creatingFile: boolean
  newFilePath: string
  submittingCreate: boolean
  creatingFolder: boolean
  newFolderPath: string
  submittingFolder: boolean
  onFileFilterChange: (value: string) => void
  onToggleDir: (dirPath: string) => void
  onToggleAllDirs: () => void
  onRefreshTree: () => void
  onTriggerUploadInto: (dir: string | null) => void
  onToggleCreateFile: () => void
  onNewFilePathChange: (value: string) => void
  onCancelCreateFile: () => void
  onSubmitCreateFile: (e: FormEvent) => void
  onToggleCreateFolder: () => void
  onNewFolderPathChange: (value: string) => void
  onCancelCreateFolder: () => void
  onSubmitCreateFolder: (e: FormEvent) => void
  onOpenNewFileInDir: (dir: string) => void
  onOpenNewSubfolderInDir: (dir: string) => void
  onSetDropTargetDir: (dir: string) => void
  onSelectFile: (path: string) => void
  onSelectFigure: (path: string) => void
  onInsertFigure: (path: string) => void
  onCopyFigure: (path: string) => void
  onOpenRename: (path: string) => void
  onOpenDelete: (path: string) => void
  onOpenDeleteFolder: (path: string, fileCount: number) => void
}

export function WriteFileTreePane({
  canEdit = true,
  visibleFileTree,
  allDirPaths,
  allDirsExpanded,
  expandedDirs,
  filterExpandedDirs,
  fileFilter,
  activeFile,
  previewFigure,
  mainTex,
  copiedFigure,
  loadingTree,
  uploading,
  isDragOverTree,
  dropTargetDir,
  creatingFile,
  newFilePath,
  submittingCreate,
  creatingFolder,
  newFolderPath,
  submittingFolder,
  onFileFilterChange,
  onToggleDir,
  onToggleAllDirs,
  onRefreshTree,
  onTriggerUploadInto,
  onToggleCreateFile,
  onNewFilePathChange,
  onCancelCreateFile,
  onSubmitCreateFile,
  onToggleCreateFolder,
  onNewFolderPathChange,
  onCancelCreateFolder,
  onSubmitCreateFolder,
  onOpenNewFileInDir,
  onOpenNewSubfolderInDir,
  onSetDropTargetDir,
  onSelectFile,
  onSelectFigure,
  onInsertFigure,
  onCopyFigure,
  onOpenRename,
  onOpenDelete,
  onOpenDeleteFolder,
}: WriteFileTreePaneProps) {
  const { lang, t } = useI18n()
  const isFiltering = fileFilter.trim().length > 0

  const renderNodes = (nodes: FileTreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      const padLeft = depth * 14 + 6
      if (node.kind === 'dir') {
        const isOpen = isFiltering
          ? filterExpandedDirs.has(node.path) || expandedDirs.has(node.path)
          : expandedDirs.has(node.path)
        const isDropTarget = isDragOverTree && dropTargetDir === node.path
        return (
          <div key={`dir:${node.path}`}>
            <div
              data-tree-dir={node.path}
              data-tree-expanded={isOpen ? 'true' : 'false'}
              onDragEnter={(e) => {
                if (!e.dataTransfer.types.includes('Files')) return
                e.stopPropagation()
                onSetDropTargetDir(node.path)
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('Files')) return
                e.preventDefault()
                e.stopPropagation()
                onSetDropTargetDir(node.path)
              }}
              style={{ paddingLeft: `${padLeft}px` }}
              className={`group relative flex items-center justify-between gap-1 rounded-md py-1 pr-1.5 transition ${
                isDropTarget
                  ? 'bg-sky-500/25 text-sky-100 ring-1 ring-sky-400'
                  : 'text-[#c9d1d9] hover:bg-[#161b22]'
              }`}
            >
              {depth > 0 && (
                <span
                  aria-hidden="true"
                  style={{ left: `${depth * 14 - 2}px` }}
                  className="pointer-events-none absolute top-0 bottom-0 w-px bg-[#21262d]"
                />
              )}
              <button
                type="button"
                onClick={() => onToggleDir(node.path)}
                title={node.path}
                className="flex min-w-0 flex-1 items-center gap-1 text-left font-medium"
              >
                {isOpen ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-[#6e7681]" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 text-[#6e7681]" />
                )}
                {isOpen ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/85" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/75" />
                )}
                <span className="truncate font-mono text-[11px]">{node.name}</span>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-[#21262d] px-1.5 py-0.2 font-mono text-[9.5px] text-[#8b949e]">
                  {node.fileCount}
                </span>
              </button>

              {/* Folder Quick Actions on Hover */}
              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                <button
                  type="button"
                  data-tree-dir-upload={node.path}
                  onClick={(e) => {
                    e.stopPropagation()
                    onTriggerUploadInto(node.path)
                  }}
                  title={t('write.uploadIntoDir')}
                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-emerald-300"
                >
                  <Upload className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-tree-dir-newfile={node.path}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenNewFileInDir(node.path)
                  }}
                  title={t('write.newFileInDir')}
                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                >
                  <FilePlus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-tree-dir-mkdir={node.path}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenNewSubfolderInDir(node.path)
                  }}
                  title={t('write.newSubfolderInDir')}
                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                >
                  <FolderPlus className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-tree-dir-delete={node.path}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenDeleteFolder(node.path, node.fileCount)
                  }}
                  title={lang === 'en' ? 'Delete folder' : '删除文件夹'}
                  className="rounded p-0.5 text-[#8b949e] hover:bg-red-500/15 hover:text-red-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>

            {isOpen && (
              <div className="space-y-0.5">
                {node.children.length > 0 ? (
                  renderNodes(node.children, depth + 1)
                ) : (
                  <div
                    style={{ paddingLeft: `${(depth + 1) * 14 + 18}px` }}
                    className="py-1 text-[10px] italic text-[#484f58]"
                  >
                    {t('write.emptyFolder')}
                  </div>
                )}
              </div>
            )}
          </div>
        )
      }

      // File Node
      const isFigure = node.category === 'figure'
      const isActive = isFigure
        ? previewFigure === node.path
        : activeFile === node.path && !previewFigure
      const isMain = mainTex === node.path
      const parentDir = node.path.includes('/')
        ? node.path.slice(0, node.path.lastIndexOf('/'))
        : ''

      const fileIcon =
        node.category === 'tex' ? (
          <FileCode2
            className={`h-3.5 w-3.5 shrink-0 ${
              isActive ? 'text-sky-300' : 'text-sky-400/80'
            }`}
          />
        ) : node.category === 'bib' ? (
          <BookMarked
            className={`h-3.5 w-3.5 shrink-0 ${
              isActive ? 'text-amber-300' : 'text-amber-400/80'
            }`}
          />
        ) : isFigure ? (
          <FileImage
            className={`h-3.5 w-3.5 shrink-0 ${
              isActive ? 'text-purple-300' : 'text-purple-400/80'
            }`}
          />
        ) : (
          <FileText className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />
        )

      return (
        <div
          key={`file:${node.path}`}
          onDragEnter={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.stopPropagation()
            onSetDropTargetDir(parentDir)
          }}
          style={{ paddingLeft: `${padLeft + 12}px` }}
          className={`group relative flex items-center justify-between gap-1 rounded-md py-1 pr-1.5 transition ${
            isActive
              ? isFigure
                ? 'bg-purple-500/20 font-semibold text-purple-200 ring-1 ring-purple-500/35'
                : 'bg-sky-500/20 font-semibold text-sky-200 ring-1 ring-sky-500/35'
              : isFigure
                ? 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#e6edf3]'
                : 'text-[#c9d1d9] hover:bg-[#161b22]'
          }`}
        >
          {depth > 0 && (
            <span
              aria-hidden="true"
              style={{ left: `${depth * 14 - 2}px` }}
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-[#21262d]"
            />
          )}

          <button
            type="button"
            data-write-file={!isFigure ? node.path : undefined}
            data-write-figure={isFigure ? node.path : undefined}
            onClick={() =>
              isFigure ? onSelectFigure(node.path) : onSelectFile(node.path)
            }
            title={node.path}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-0.2 text-left font-mono"
          >
            {fileIcon}
            <span className="truncate">{node.name}</span>
            {isMain && (
              <span className="shrink-0 whitespace-nowrap rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0 text-[9px] font-semibold text-sky-300">
                {t('write.mainFileBadge')}
              </span>
            )}
          </button>

          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
            {isFigure && (
              <>
                {canEdit && (
                  <button
                    type="button"
                    data-write-insert-fig={node.path}
                    onClick={() => onInsertFigure(node.path)}
                    title={t('write.insertInclude')}
                    className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-emerald-300"
                  >
                    <Code2 className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onCopyFigure(node.path)}
                  title={t('write.copyInclude')}
                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                >
                  {copiedFigure === node.path ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
              </>
            )}
            {canEdit && (
              <>
                <button
                  type="button"
                  data-write-rename={node.path}
                  onClick={() => onOpenRename(node.path)}
                  title={t('write.renameFile')}
                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-write-delete={node.path}
                  disabled={isMain}
                  onClick={() => {
                    if (!isMain) onOpenDelete(node.path)
                  }}
                  title={isMain ? t('write.deleteProtectedMain') : t('write.deleteFile')}
                  className="rounded p-0.5 text-[#8b949e] hover:bg-[#21262d] hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </>
            )}
          </div>
        </div>
      )
    })

  return (
    <>
      {/* Compact File Actions Bar */}
      <div className="flex items-center justify-between border-b border-[#262c36] bg-[#11161f] px-2 py-1.5">
        <span className="truncate text-[10.5px] font-medium text-[#8b949e]">
          {t('write.filesTitle')}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          {canEdit && (
            <>
              <button
                type="button"
                data-write-upload-btn="true"
                disabled={uploading}
                onClick={() => onTriggerUploadInto(null)}
                title={t('write.uploadFiles')}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-emerald-300 disabled:opacity-50"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={onToggleCreateFile}
                title={t('write.newFile')}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
              >
                <FilePlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                data-write-mkdir-btn="true"
                onClick={onToggleCreateFolder}
                title={t('write.newFolder')}
                className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-sky-300"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          {allDirPaths.length > 0 && (
            <button
              type="button"
              data-write-tree-toggle-all="true"
              onClick={onToggleAllDirs}
              title={
                allDirsExpanded ? t('write.collapseAllDirs') : t('write.expandAllDirs')
              }
              className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
            >
              {allDirsExpanded ? (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            disabled={loadingTree}
            onClick={onRefreshTree}
            title={t('topbar.refresh')}
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <RefreshCw className={`h-3 w-3 ${loadingTree ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Compact Filename Filter Input */}
      <div className="border-b border-[#262c36] bg-[#161b22]/50 px-2 py-1.5">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[#6e7681]" />
          <input
            type="text"
            data-write-file-filter="true"
            value={fileFilter}
            onChange={(e) => onFileFilterChange(e.target.value)}
            placeholder={t('write.fileFilterPlaceholder')}
            className="w-full rounded border border-[#30363d] bg-[#0d1117] py-1 pr-6 pl-6 text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
          />
          {fileFilter && (
            <button
              type="button"
              onClick={() => onFileFilterChange('')}
              className="absolute right-1.5 rounded p-0.5 text-[#6e7681] hover:text-[#e6edf3]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Inline + New Folder Input */}
      {creatingFolder && (
        <form
          onSubmit={onSubmitCreateFolder}
          className="space-y-1.5 border-b border-[#262c36] bg-[#161b22] p-2.5"
        >
          <input
            type="text"
            autoFocus
            value={newFolderPath}
            onChange={(e) => onNewFolderPathChange(e.target.value)}
            placeholder={t('write.newFolderPlaceholder')}
            className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 font-mono text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={onCancelCreateFolder}
              className="rounded px-2 py-0.5 text-[10px] text-[#8b949e] hover:text-[#e6edf3]"
            >
              {t('repoModal.cancel')}
            </button>
            <button
              type="submit"
              disabled={!newFolderPath.trim() || submittingFolder}
              className="rounded bg-sky-600 px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {t('write.createBtn')}
            </button>
          </div>
        </form>
      )}

      {/* Inline + New File Input */}
      {creatingFile && (
        <form
          onSubmit={onSubmitCreateFile}
          className="space-y-1.5 border-b border-[#262c36] bg-[#161b22] p-2.5"
        >
          <input
            type="text"
            autoFocus
            value={newFilePath}
            onChange={(e) => onNewFilePathChange(e.target.value)}
            placeholder={t('write.newFilePlaceholder')}
            className="w-full rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 font-mono text-[11px] text-[#e6edf3] placeholder-[#484f58] focus:border-sky-500 focus:outline-none"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={onCancelCreateFile}
              className="rounded px-2 py-0.5 text-[10px] text-[#8b949e] hover:text-[#e6edf3]"
            >
              {t('repoModal.cancel')}
            </button>
            <button
              type="submit"
              disabled={!newFilePath.trim() || submittingCreate}
              className="rounded bg-sky-600 px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {t('write.createBtn')}
            </button>
          </div>
        </form>
      )}

      {/* Collapsible Hierarchical Directory Tree */}
      <div
        data-write-file-tree="true"
        onDragOver={(e) => {
          if (e.target === e.currentTarget) {
            onSetDropTargetDir('')
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto p-1.5 text-[11px]"
      >
        {visibleFileTree.length === 0 ? (
          <div className="px-2 py-8 text-center text-[11px] text-[#6e7681]">
            {fileFilter.trim() ? t('write.fileFilterEmpty') : t('write.selectFileHint')}
          </div>
        ) : (
          <div className="space-y-0.5">{renderNodes(visibleFileTree, 0)}</div>
        )}
      </div>
    </>
  )
}
