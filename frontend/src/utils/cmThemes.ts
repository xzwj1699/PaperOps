import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { vim } from '@replit/codemirror-vim'
import type {
  EditorFontFamily,
  EditorLineHeight,
  ThemeId,
} from './themeManager'

interface CmPalette {
  dark: boolean
  bg: string
  fg: string
  gutterBg: string
  gutterBorder: string
  gutterFg: string
  activeGutterBg: string
  activeGutterFg: string
  activeLine: string
  selection: string
  cursor: string
  panelBg: string
  panelBorder: string
  // Syntax tokens
  keyword: string
  atom: string
  string: string
  number: string
  comment: string
  tag: string
  bracket: string
  meta: string
  heading: string
  invalid: string
}

const CM_PALETTES: Record<ThemeId, CmPalette> = {
  midnight: {
    dark: true,
    bg: '#0d1117',
    fg: '#e6edf3',
    gutterBg: '#0b0f15',
    gutterBorder: '#21262d',
    gutterFg: '#6e7681',
    activeGutterBg: '#161b22',
    activeGutterFg: '#e6edf3',
    activeLine: 'rgba(56, 189, 248, 0.07)',
    selection: 'rgba(56, 189, 248, 0.24)',
    cursor: '#58a6ff',
    panelBg: '#161b22',
    panelBorder: '#262c36',
    keyword: '#79c0ff',
    atom: '#d2a8ff',
    string: '#a5d6ff',
    number: '#ffa657',
    comment: '#8b949e',
    tag: '#7ee787',
    bracket: '#f2cc60',
    meta: '#ff7b72',
    heading: '#79c0ff',
    invalid: '#ff7b72',
  },
  overleaf: {
    dark: false,
    bg: '#ffffff',
    fg: '#1f2933',
    gutterBg: '#f4f7f5',
    gutterBorder: '#dce5df',
    gutterFg: '#7c8f82',
    activeGutterBg: '#e7f1ea',
    activeGutterFg: '#1f2933',
    activeLine: 'rgba(79, 156, 69, 0.08)',
    selection: 'rgba(79, 156, 69, 0.22)',
    cursor: '#2f7a26',
    panelBg: '#f4f7f5',
    panelBorder: '#dce5df',
    keyword: '#2d7a25',
    atom: '#7c3aed',
    string: '#0f766e',
    number: '#b45309',
    comment: '#6b7f70',
    tag: '#1d4ed8',
    bracket: '#b45309',
    meta: '#be123c',
    heading: '#1b5e17',
    invalid: '#dc2626',
  },
  editorial: {
    dark: false,
    bg: '#faf8f5',
    fg: '#2c2520',
    gutterBg: '#f3efe7',
    gutterBorder: '#e4ddd0',
    gutterFg: '#978977',
    activeGutterBg: '#eae3d5',
    activeGutterFg: '#2c2520',
    activeLine: 'rgba(201, 100, 66, 0.08)',
    selection: 'rgba(201, 100, 66, 0.22)',
    cursor: '#b5502f',
    panelBg: '#f3efe7',
    panelBorder: '#e4ddd0',
    keyword: '#b5502f',
    atom: '#6d3b8e',
    string: '#356a4f',
    number: '#9a5a18',
    comment: '#8c7d6b',
    tag: '#2f5d8a',
    bracket: '#9a5a18',
    meta: '#9f2b4b',
    heading: '#8e361a',
    invalid: '#b91c1c',
  },
  gemini: {
    dark: false,
    bg: '#ffffff',
    fg: '#0f172a',
    gutterBg: '#f8fafc',
    gutterBorder: '#e2e8f0',
    gutterFg: '#94a3b8',
    activeGutterBg: '#eff6ff',
    activeGutterFg: '#1e3a8a',
    activeLine: 'rgba(37, 99, 235, 0.06)',
    selection: 'rgba(37, 99, 235, 0.2)',
    cursor: '#2563eb',
    panelBg: '#f8fafc',
    panelBorder: '#e2e8f0',
    keyword: '#2563eb',
    atom: '#7c3aed',
    string: '#0f766e',
    number: '#c2410c',
    comment: '#64748b',
    tag: '#0369a1',
    bracket: '#b45309',
    meta: '#be185d',
    heading: '#1d4ed8',
    invalid: '#dc2626',
  },
  vscode: {
    dark: true,
    bg: '#1a1b26',
    fg: '#c0caf5',
    gutterBg: '#16161e',
    gutterBorder: '#292e42',
    gutterFg: '#565f89',
    activeGutterBg: '#24283b',
    activeGutterFg: '#c0caf5',
    activeLine: 'rgba(122, 162, 247, 0.09)',
    selection: 'rgba(122, 162, 247, 0.26)',
    cursor: '#7aa2f7',
    panelBg: '#24283b',
    panelBorder: '#2f3549',
    keyword: '#7aa2f7',
    atom: '#bb9af7',
    string: '#9ece6a',
    number: '#ff9e64',
    comment: '#565f89',
    tag: '#2ac3de',
    bracket: '#e0af68',
    meta: '#f7768e',
    heading: '#7dcfff',
    invalid: '#f7768e',
  },
  obsidian: {
    dark: true,
    bg: '#09090b',
    fg: '#f4f4f5',
    gutterBg: '#060607',
    gutterBorder: '#27272a',
    gutterFg: '#52525b',
    activeGutterBg: '#141417',
    activeGutterFg: '#fafafa',
    activeLine: 'rgba(250, 250, 250, 0.05)',
    selection: 'rgba(228, 228, 231, 0.22)',
    cursor: '#fafafa',
    panelBg: '#111113',
    panelBorder: '#27272a',
    keyword: '#e4e4e7',
    atom: '#a1a1aa',
    string: '#d4d4d8',
    number: '#93c5fd',
    comment: '#71717a',
    tag: '#cbd5e1',
    bracket: '#a1a1aa',
    meta: '#fca5a5',
    heading: '#ffffff',
    invalid: '#f87171',
  },
}

function buildCmThemeForPalette(p: CmPalette): Extension {
  const editorTheme = EditorView.theme(
    {
      '&': {
        height: '100%',
        backgroundColor: p.bg,
        color: p.fg,
      },
      '.cm-content': {
        padding: '12px 0',
        caretColor: p.cursor,
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: p.cursor,
      },
      '.cm-gutters': {
        backgroundColor: p.gutterBg,
        borderRight: `1px solid ${p.gutterBorder}`,
        color: p.gutterFg,
        userSelect: 'none',
      },
      '.cm-activeLineGutter': {
        backgroundColor: p.activeGutterBg,
        color: p.activeGutterFg,
      },
      '.cm-activeLine': {
        backgroundColor: p.activeLine,
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: `${p.selection} !important`,
      },
      '.cm-panels': {
        backgroundColor: p.panelBg,
        color: p.fg,
        borderBottom: `1px solid ${p.panelBorder}`,
      },
      '.cm-search input, .cm-search button': {
        borderRadius: '4px',
      },
      '.cm-vim-panel input': {
        color: p.fg,
        backgroundColor: 'transparent',
        outline: 'none',
      },
      '.cm-matchingBracket, .cm-nonmatchingBracket': {
        backgroundColor: p.dark ? 'rgba(129, 140, 248, 0.24)' : 'rgba(37, 99, 235, 0.16)',
        outline: `1px solid ${p.dark ? 'rgba(129, 140, 248, 0.5)' : 'rgba(37, 99, 235, 0.45)'}`,
      },
      '.cm-foldPlaceholder': {
        backgroundColor: p.panelBg,
        border: `1px solid ${p.panelBorder}`,
        color: p.gutterFg,
        borderRadius: '4px',
        padding: '0 4px',
      },
    },
    { dark: p.dark },
  )

  const highlight = HighlightStyle.define([
    { tag: [t.keyword, t.controlKeyword, t.definitionKeyword], color: p.keyword, fontWeight: '600' },
    { tag: [t.atom, t.bool, t.special(t.variableName)], color: p.atom },
    { tag: [t.string, t.special(t.string)], color: p.string },
    { tag: [t.number, t.integer, t.float], color: p.number },
    { tag: [t.comment, t.lineComment, t.blockComment], color: p.comment, fontStyle: 'italic' },
    { tag: [t.tagName, t.typeName, t.className, t.variableName], color: p.tag },
    { tag: [t.bracket, t.brace, t.paren, t.squareBracket], color: p.bracket },
    { tag: [t.meta, t.processingInstruction, t.macroName], color: p.meta },
    { tag: [t.heading, t.strong], color: p.heading, fontWeight: '700' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.invalid, color: p.invalid, textDecoration: 'underline wavy' },
  ])

  return [editorTheme, syntaxHighlighting(highlight)]
}

const CM_THEME_CACHE: Partial<Record<ThemeId, Extension>> = {}

export function getCmThemeExtension(themeId: ThemeId): Extension {
  const cached = CM_THEME_CACHE[themeId]
  if (cached) return cached
  const ext = buildCmThemeForPalette(CM_PALETTES[themeId] ?? CM_PALETTES.midnight)
  CM_THEME_CACHE[themeId] = ext
  return ext
}

const FONT_STACKS: Record<EditorFontFamily, string> = {
  mono: '"JetBrains Mono", Menlo, Monaco, Consolas, monospace',
  sf: '"SF Mono", ui-monospace, Menlo, Monaco, monospace',
  serif: 'Georgia, Charter, "Source Serif 4", "Songti SC", "Noto Serif SC", serif',
  sans: '"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif',
}

const LINE_HEIGHT_VALUES: Record<EditorLineHeight, string> = {
  compact: '1.45',
  comfortable: '1.65',
  relaxed: '1.85',
}

export function getCmTypographyExtension(
  font: EditorFontFamily,
  fontSize: number,
  lineHeight: EditorLineHeight,
): Extension {
  const family = FONT_STACKS[font] ?? FONT_STACKS.mono
  const lh = LINE_HEIGHT_VALUES[lineHeight] ?? LINE_HEIGHT_VALUES.comfortable
  const clampedSize = Math.min(18, Math.max(12, fontSize))
  return EditorView.theme({
    '&': {
      fontSize: `${clampedSize}px`,
    },
    '.cm-scroller': {
      overflow: 'auto',
      fontFamily: family,
      lineHeight: lh,
      fontFeatureSettings: '"liga" 0',
    },
  })
}

export function getCmVimExtension(enabled: boolean): Extension {
  return enabled ? vim() : []
}

export function getCmSearchPhrases(lang: 'zh' | 'en'): Extension {
  if (lang === 'en') {
    return EditorState.phrases.of({
      Find: 'Find...',
      Replace: 'Replace...',
      next: 'Next',
      previous: 'Prev',
      all: 'All',
      'match case': 'Case',
      regexp: 'Regex',
      'by word': 'Word',
      replace: 'Replace',
      'replace all': 'Replace All',
      close: 'Close',
    })
  }
  return EditorState.phrases.of({
    Find: '查找...',
    Replace: '替换为...',
    next: '下一个',
    previous: '上一个',
    all: '全选',
    'match case': '区分大小写',
    regexp: '正则',
    'by word': '全词',
    replace: '替换',
    'replace all': '全部替换',
    close: '关闭',
  })
}
