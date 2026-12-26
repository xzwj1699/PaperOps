import type { RepoFilesResponse } from '../types'

export type FileNodeCategory = 'tex' | 'bib' | 'figure' | 'other'

export interface FileTreeNode {
  kind: 'dir' | 'file'
  name: string
  path: string
  category?: FileNodeCategory
  children: FileTreeNode[]
  fileCount: number
  hasTex: boolean
}

const naturalCompare = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

const CATEGORY_PRIORITY: Record<FileNodeCategory, number> = {
  tex: 4,
  bib: 3,
  figure: 2,
  other: 1,
}

function normalizeRelPath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\/+/g, '/')
}

interface MutableDirNode {
  name: string
  path: string
  dirs: Map<string, MutableDirNode>
  files: Map<string, { name: string; path: string; category: FileNodeCategory }>
}

function createDirNode(name: string, path: string): MutableDirNode {
  return { name, path, dirs: new Map(), files: new Map() }
}

function ensureDir(root: MutableDirNode, segments: string[]): MutableDirNode {
  let cur = root
  let acc = ''
  for (const seg of segments) {
    if (!seg || seg === '.') continue
    acc = acc ? `${acc}/${seg}` : seg
    let child = cur.dirs.get(seg)
    if (!child) {
      child = createDirNode(seg, acc)
      cur.dirs.set(seg, child)
    }
    cur = child
  }
  return cur
}

function finalizeDir(dir: MutableDirNode): {
  children: FileTreeNode[]
  fileCount: number
  hasTex: boolean
} {
  const dirChildren: FileTreeNode[] = []
  let fileCount = 0
  let hasTex = false

  const sortedDirs = Array.from(dir.dirs.values()).sort((a, b) => naturalCompare(a.name, b.name))
  for (const d of sortedDirs) {
    const sub = finalizeDir(d)
    fileCount += sub.fileCount
    if (sub.hasTex) hasTex = true
    dirChildren.push({
      kind: 'dir',
      name: d.name,
      path: d.path,
      children: sub.children,
      fileCount: sub.fileCount,
      hasTex: sub.hasTex,
    })
  }

  const sortedFiles = Array.from(dir.files.values()).sort((a, b) =>
    naturalCompare(a.name, b.name),
  )
  const fileChildren: FileTreeNode[] = sortedFiles.map((f) => {
    fileCount += 1
    if (f.category === 'tex') hasTex = true
    return {
      kind: 'file',
      name: f.name,
      path: f.path,
      category: f.category,
      children: [],
      fileCount: 1,
      hasTex: f.category === 'tex',
    }
  })

  return {
    children: [...dirChildren, ...fileChildren],
    fileCount,
    hasTex,
  }
}

/**
 * Build a nested Overleaf / VS Code style directory tree from RepoFilesResponse.
 * Folders appear before files, both ordered with natural numeric sorting (1-intro before 10-appendix).
 */
export function buildFileTree(files: RepoFilesResponse): FileTreeNode[] {
  const root = createDirNode('', '')

  // 1. Ensure all known directories (including newly mkdir'd empty folders)
  for (const rawDir of files.dirs ?? []) {
    const clean = normalizeRelPath(rawDir)
    if (!clean) continue
    ensureDir(root, clean.split('/'))
  }

  // 2. Insert all files with deduplication by highest-priority category
  const addFiles = (list: string[] | undefined, category: FileNodeCategory) => {
    for (const rawPath of list ?? []) {
      const clean = normalizeRelPath(rawPath)
      if (!clean) continue
      const parts = clean.split('/')
      const fileName = parts.pop()!
      const parent = ensureDir(root, parts)
      const existing = parent.files.get(fileName)
      if (
        !existing ||
        CATEGORY_PRIORITY[category] > CATEGORY_PRIORITY[existing.category]
      ) {
        parent.files.set(fileName, { name: fileName, path: clean, category })
      }
    }
  }

  addFiles(files.tex_files, 'tex')
  addFiles(files.bib_files, 'bib')
  addFiles(files.figure_files, 'figure')
  addFiles(files.other_files, 'other')

  return finalizeDir(root).children
}

/**
 * Default expansion policy on initial repo load:
 * - Expand folders that contain .tex files (e.g., sections/) OR small folders (<= 8 files).
 * - Collapse pure-asset folders with > 8 files and no .tex files (e.g., figures/ with 47 PDFs)
 *   so root source files stay immediately visible.
 */
export function computeDefaultExpandedDirs(nodes: FileTreeNode[]): Set<string> {
  const expanded = new Set<string>()
  const walk = (list: FileTreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'dir') {
        if (node.hasTex || node.fileCount <= 8) {
          expanded.add(node.path)
        }
        walk(node.children)
      }
    }
  }
  walk(nodes)
  return expanded
}

/**
 * Return all ancestor directory paths for a relative file path (e.g. "a/b/c.tex" -> ["a", "a/b"]).
 */
export function getAncestorDirs(relPath: string): string[] {
  const clean = normalizeRelPath(relPath)
  const parts = clean.split('/')
  if (parts.length <= 1) return []
  const out: string[] = []
  let acc = ''
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i]
    out.push(acc)
  }
  return out
}

/**
 * Collect every directory path in the tree (for Expand All / Collapse All toggle).
 */
export function collectAllDirPaths(nodes: FileTreeNode[]): string[] {
  const out: string[] = []
  const walk = (list: FileTreeNode[]) => {
    for (const n of list) {
      if (n.kind === 'dir') {
        out.push(n.path)
        walk(n.children)
      }
    }
  }
  walk(nodes)
  return out
}

/**
 * Live filename/path filter returning matching branches and the set of folders that should auto-expand.
 */
export function filterFileTree(
  nodes: FileTreeNode[],
  query: string,
): { nodes: FileTreeNode[]; expandedDirs: Set<string> } {
  const q = query.trim().toLowerCase()
  const expandedDirs = new Set<string>()
  if (!q) return { nodes, expandedDirs }

  const filterList = (list: FileTreeNode[]): FileTreeNode[] => {
    const out: FileTreeNode[] = []
    for (const node of list) {
      if (node.kind === 'file') {
        if (
          node.name.toLowerCase().includes(q) ||
          node.path.toLowerCase().includes(q)
        ) {
          out.push(node)
        }
      } else {
        const dirSelfMatches =
          node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)
        const matchingChildren = filterList(node.children)
        if (matchingChildren.length > 0) {
          expandedDirs.add(node.path)
          out.push({ ...node, children: matchingChildren })
        } else if (dirSelfMatches) {
          expandedDirs.add(node.path)
          out.push(node)
        }
      }
    }
    return out
  }

  return { nodes: filterList(nodes), expandedDirs }
}
