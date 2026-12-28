import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

export type ThemeId =
  | 'midnight'
  | 'overleaf'
  | 'editorial'
  | 'gemini'
  | 'vscode'
  | 'obsidian'

export type ThemePreference = ThemeId | 'auto'
export type ColorScheme = 'dark' | 'light'
export type PdfEyeCareMode = 'paper' | 'sepia' | 'dark'
export type EditorFontFamily = 'mono' | 'sf' | 'serif' | 'sans'
export type EditorLineHeight = 'compact' | 'comfortable' | 'relaxed'

export interface AppearanceSettings {
  theme: ThemePreference
  autoLightTheme: ThemeId
  autoDarkTheme: ThemeId
  pdfEyeCare: PdfEyeCareMode
  editorFont: EditorFontFamily
  editorFontSize: number
  editorLineHeight: EditorLineHeight
  vimMode: boolean
  autoCompileOnApply: boolean
}

export interface ThemeMeta {
  id: ThemeId
  scheme: ColorScheme
  nameZh: string
  nameEn: string
  descZh: string
  descEn: string
  swatches: {
    sidebar: string
    canvas: string
    surface: string
    accent: string
    text: string
  }
}

export const APPEARANCE_STORAGE_KEY = 'paperops_appearance_v1'

export const THEME_CATALOG: ThemeMeta[] = [
  {
    id: 'overleaf',
    scheme: 'light',
    nameZh: 'Overleaf 经典',
    nameEn: 'Overleaf Classic',
    descZh: '清爽学术白 + 经典常青藤绿（默认）',
    descEn: 'Clean academic white + emerald (default)',
    swatches: {
      sidebar: '#edf3ee',
      canvas: '#ffffff',
      surface: '#f4f7f5',
      accent: '#4f9c45',
      text: '#1f2933',
    },
  },
  {
    id: 'editorial',
    scheme: 'light',
    nameZh: '暖纸书卷',
    nameEn: 'Editorial Paper',
    descZh: '护眼暖羊皮纸 + 陶土红点缀',
    descEn: 'Warm parchment + terracotta',
    swatches: {
      sidebar: '#eee8dc',
      canvas: '#faf8f5',
      surface: '#f3efe7',
      accent: '#c96442',
      text: '#2c2520',
    },
  },
  {
    id: 'gemini',
    scheme: 'light',
    nameZh: '极简蓝白',
    nameEn: 'Gemini Clean',
    descZh: '通透云白 + 宝石蓝高亮',
    descEn: 'Airy clean white + sapphire',
    swatches: {
      sidebar: '#f1f5f9',
      canvas: '#f8fafc',
      surface: '#ffffff',
      accent: '#2563eb',
      text: '#0f172a',
    },
  },
  {
    id: 'vscode',
    scheme: 'dark',
    nameZh: 'Tokyo Night',
    nameEn: 'VS Code / Tokyo Night',
    descZh: '经典深邃 IDE 靛蓝配色',
    descEn: 'Deep IDE slate-navy syntax',
    swatches: {
      sidebar: '#16161e',
      canvas: '#1a1b26',
      surface: '#24283b',
      accent: '#7aa2f7',
      text: '#c0caf5',
    },
  },
  {
    id: 'obsidian',
    scheme: 'dark',
    nameZh: '极简黑曜',
    nameEn: 'Mono Obsidian',
    descZh: '纯黑曜石 + 极细边框',
    descEn: 'Pure obsidian + hairline borders',
    swatches: {
      sidebar: '#050506',
      canvas: '#09090b',
      surface: '#111113',
      accent: '#e4e4e7',
      text: '#fafafa',
    },
  },
  {
    id: 'midnight',
    scheme: 'dark',
    nameZh: 'PaperOps 午夜',
    nameEn: 'PaperOps Midnight',
    descZh: 'GitHub / Linear 深灰暗色',
    descEn: 'GitHub / Linear dark slate',
    swatches: {
      sidebar: '#0b0f15',
      canvas: '#0d1117',
      surface: '#161b22',
      accent: '#38bdf8',
      text: '#e6edf3',
    },
  },
]

const VALID_THEME_IDS = new Set<string>(THEME_CATALOG.map((t) => t.id))
const THEME_MAP = new Map<ThemeId, ThemeMeta>(THEME_CATALOG.map((t) => [t.id, t]))

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: 'overleaf',
  autoLightTheme: 'overleaf',
  autoDarkTheme: 'vscode',
  pdfEyeCare: 'paper',
  editorFont: 'mono',
  editorFontSize: 13.5,
  editorLineHeight: 'comfortable',
  vimMode: false,
  autoCompileOnApply: true,
}

export function getThemeMeta(id: ThemeId): ThemeMeta {
  return THEME_MAP.get(id) ?? THEME_CATALOG[0]
}

export function loadAppearanceSettings(): AppearanceSettings {
  try {
    const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_APPEARANCE }
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>
    const theme: ThemePreference =
      parsed.theme === 'auto' || (typeof parsed.theme === 'string' && VALID_THEME_IDS.has(parsed.theme))
        ? (parsed.theme as ThemePreference)
        : DEFAULT_APPEARANCE.theme
    const autoLightTheme: ThemeId =
      typeof parsed.autoLightTheme === 'string' && VALID_THEME_IDS.has(parsed.autoLightTheme)
        ? (parsed.autoLightTheme as ThemeId)
        : DEFAULT_APPEARANCE.autoLightTheme
    const autoDarkTheme: ThemeId =
      typeof parsed.autoDarkTheme === 'string' && VALID_THEME_IDS.has(parsed.autoDarkTheme)
        ? (parsed.autoDarkTheme as ThemeId)
        : DEFAULT_APPEARANCE.autoDarkTheme
    const pdfEyeCare: PdfEyeCareMode =
      parsed.pdfEyeCare === 'paper' || parsed.pdfEyeCare === 'sepia' || parsed.pdfEyeCare === 'dark'
        ? parsed.pdfEyeCare
        : DEFAULT_APPEARANCE.pdfEyeCare
    const editorFont: EditorFontFamily =
      parsed.editorFont === 'mono' ||
      parsed.editorFont === 'sf' ||
      parsed.editorFont === 'serif' ||
      parsed.editorFont === 'sans'
        ? parsed.editorFont
        : DEFAULT_APPEARANCE.editorFont
    const rawSize = Number(parsed.editorFontSize)
    const editorFontSize = Number.isFinite(rawSize)
      ? Math.min(18, Math.max(12, Math.round(rawSize * 2) / 2))
      : DEFAULT_APPEARANCE.editorFontSize
    const editorLineHeight: EditorLineHeight =
      parsed.editorLineHeight === 'compact' ||
      parsed.editorLineHeight === 'comfortable' ||
      parsed.editorLineHeight === 'relaxed'
        ? parsed.editorLineHeight
        : DEFAULT_APPEARANCE.editorLineHeight
    const vimMode = Boolean(parsed.vimMode)
    const autoCompileOnApply =
      typeof parsed.autoCompileOnApply === 'boolean'
        ? parsed.autoCompileOnApply
        : DEFAULT_APPEARANCE.autoCompileOnApply

    return {
      theme,
      autoLightTheme,
      autoDarkTheme,
      pdfEyeCare,
      editorFont,
      editorFontSize,
      editorLineHeight,
      vimMode,
      autoCompileOnApply,
    }
  } catch {
    return { ...DEFAULT_APPEARANCE }
  }
}

export function resolveEffectiveTheme(
  settings: AppearanceSettings,
  systemPrefersDark: boolean,
): ThemeId {
  if (settings.theme === 'auto') {
    return systemPrefersDark ? settings.autoDarkTheme : settings.autoLightTheme
  }
  return settings.theme
}

export function applyThemeToDocument(themeId: ThemeId): void {
  if (typeof document === 'undefined') return
  const meta = getThemeMeta(themeId)
  const root = document.documentElement
  root.dataset.theme = themeId
  root.dataset.colorScheme = meta.scheme
  root.classList.toggle('dark', meta.scheme === 'dark')
  root.style.colorScheme = meta.scheme
}

interface AppearanceContextValue {
  settings: AppearanceSettings
  resolvedTheme: ThemeId
  colorScheme: ColorScheme
  updateSettings: (patch: Partial<AppearanceSettings>) => void
  selectTheme: (pref: ThemePreference) => void
  cyclePdfEyeCare: () => void
  resetSettings: () => void
}

const AppearanceContext = createContext<AppearanceContextValue>({
  settings: DEFAULT_APPEARANCE,
  resolvedTheme: 'overleaf',
  colorScheme: 'light',
  updateSettings: () => {},
  selectTheme: () => {},
  cyclePdfEyeCare: () => {},
  resetSettings: () => {},
})

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppearanceSettings>(() => loadAppearanceSettings())
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const resolvedTheme = useMemo(
    () => resolveEffectiveTheme(settings, systemPrefersDark),
    [settings, systemPrefersDark],
  )
  const colorScheme = getThemeMeta(resolvedTheme).scheme

  useEffect(() => {
    applyThemeToDocument(resolvedTheme)
  }, [resolvedTheme])

  useEffect(() => {
    try {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(settings))
    } catch {
      // ignore storage quota errors
    }
  }, [settings])

  const updateSettings = useCallback((patch: Partial<AppearanceSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch }
      if (patch.editorFontSize !== undefined) {
        next.editorFontSize = Math.min(18, Math.max(12, Math.round(patch.editorFontSize * 2) / 2))
      }
      return next
    })
  }, [])

  const selectTheme = useCallback((pref: ThemePreference) => {
    setSettings((prev) => {
      if (pref === 'auto') {
        return { ...prev, theme: 'auto' }
      }
      const meta = getThemeMeta(pref)
      return {
        ...prev,
        theme: pref,
        autoLightTheme: meta.scheme === 'light' ? pref : prev.autoLightTheme,
        autoDarkTheme: meta.scheme === 'dark' ? pref : prev.autoDarkTheme,
      }
    })
  }, [])

  const cyclePdfEyeCare = useCallback(() => {
    setSettings((prev) => {
      const order: PdfEyeCareMode[] = ['paper', 'sepia', 'dark']
      const idx = order.indexOf(prev.pdfEyeCare)
      const next = order[(idx + 1) % order.length]
      return { ...prev, pdfEyeCare: next }
    })
  }, [])

  const resetSettings = useCallback(() => {
    setSettings({ ...DEFAULT_APPEARANCE })
  }, [])

  const value = useMemo(
    () => ({
      settings,
      resolvedTheme,
      colorScheme,
      updateSettings,
      selectTheme,
      cyclePdfEyeCare,
      resetSettings,
    }),
    [settings, resolvedTheme, colorScheme, updateSettings, selectTheme, cyclePdfEyeCare, resetSettings],
  )

  return createElement(AppearanceContext.Provider, { value }, children)
}

export function useAppearance(): AppearanceContextValue {
  return useContext(AppearanceContext)
}
