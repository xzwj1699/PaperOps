import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  Bot,
  Check,
  Eye,
  Focus,
  Hammer,
  Minus,
  Monitor,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Sun,
  Terminal,
  Type,
  X,
} from 'lucide-react'
import { useI18n } from '../i18n'
import type { AgentEditPolicy } from '../types'
import {
  THEME_CATALOG,
  useAppearance,
  type EditorFontFamily,
  type EditorLineHeight,
  type PdfEyeCareMode,
} from '../utils/themeManager'

interface AppearancePopoverProps {
  open: boolean
  anchorRef: RefObject<HTMLButtonElement | null>
  focusMode: boolean
  agentEditPolicy?: AgentEditPolicy
  onToggleFocusMode: () => void
  onChangeAgentEditPolicy?: (policy: AgentEditPolicy) => void
  onClose: () => void
}

export function AppearancePopover({
  open,
  anchorRef,
  focusMode,
  agentEditPolicy = 'review_first',
  onToggleFocusMode,
  onChangeAgentEditPolicy,
  onClose,
}: AppearancePopoverProps) {
  const { lang, t } = useI18n()
  const { settings, resolvedTheme, selectTheme, updateSettings, resetSettings } = useAppearance()
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 56,
    left: 600,
    width: 392,
  })

  useLayoutEffect(() => {
    if (!open) return
    const updatePos = () => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const popW = Math.min(396, vw - 24)
      const popH = 540
      const btn = anchorRef.current
      if (!btn) {
        setCoords({ top: 56, left: Math.max(12, vw - popW - 16), width: popW })
        return
      }
      const rect = btn.getBoundingClientRect()
      let left = rect.right - popW
      left = Math.max(12, Math.min(vw - popW - 12, left))
      let top = rect.bottom + 8
      if (top + popH > vh - 12) {
        top = Math.max(12, vh - popH - 12)
      }
      setCoords({ top, left, width: popW })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    return () => window.removeEventListener('resize', updatePos)
  }, [open, anchorRef])

  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (anchorRef.current && target && anchorRef.current.contains(target)) return
      if (popoverRef.current && target && !popoverRef.current.contains(target)) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    window.addEventListener('mousedown', handleClickOutside)
    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('mousedown', handleClickOutside)
    }
  }, [open, anchorRef, onClose])

  if (!open) return null

  const eyeCareOptions: Array<{ id: PdfEyeCareMode; label: string; icon: typeof Sun }> = [
    { id: 'paper', label: t('appearance.pdfPaper'), icon: Sun },
    { id: 'sepia', label: t('appearance.pdfSepia'), icon: Eye },
    { id: 'dark', label: t('appearance.pdfDark'), icon: Moon },
  ]

  const fontOptions: Array<{ id: EditorFontFamily; label: string }> = [
    { id: 'mono', label: 'JetBrains' },
    { id: 'sf', label: 'SF Mono' },
    { id: 'serif', label: t('appearance.fontSerif') },
    { id: 'sans', label: t('appearance.fontSans') },
  ]

  const lineHeightOptions: Array<{ id: EditorLineHeight; label: string }> = [
    { id: 'compact', label: t('appearance.lhCompact') },
    { id: 'comfortable', label: t('appearance.lhComfortable') },
    { id: 'relaxed', label: t('appearance.lhRelaxed') },
  ]

  return createPortal(
    <div
      ref={popoverRef}
      data-appearance-popover="true"
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${coords.width}px`,
      }}
      className="z-[400] max-h-[calc(100vh-76px)] overflow-y-auto rounded-xl border border-[#30363d] bg-[#161b22] shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[#262c36] px-4 py-3">
        <div className="flex items-center gap-2">
          <Palette className="h-4 w-4 text-sky-400" />
          <span className="text-xs font-semibold text-[#e6edf3]">{t('appearance.title')}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={resetSettings}
            title={t('appearance.reset')}
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close appearance settings"
            className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="space-y-4 p-4 text-xs">
        {/* 1. 6 Curated Themes + Auto System Toggle */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#c9d1d9]">
              {t('appearance.themeSection')}
            </span>
            <button
              type="button"
              data-theme-option="auto"
              onClick={() =>
                selectTheme(settings.theme === 'auto' ? resolvedTheme : 'auto')
              }
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition ${
                settings.theme === 'auto'
                  ? 'border-sky-500/50 bg-sky-500/18 text-sky-200'
                  : 'border-[#30363d] bg-[#0d1117] text-[#8b949e] hover:text-[#e6edf3]'
              }`}
            >
              <Monitor className="h-3 w-3" />
              {t('appearance.followSystem')}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {THEME_CATALOG.map((theme) => {
              const isSelected =
                settings.theme === theme.id ||
                (settings.theme === 'auto' && resolvedTheme === theme.id)
              return (
                <button
                  key={theme.id}
                  type="button"
                  data-theme-option={theme.id}
                  data-theme-active={isSelected ? 'true' : 'false'}
                  onClick={() => selectTheme(theme.id)}
                  className={`group flex flex-col gap-1.5 rounded-lg border p-2 text-left transition ${
                    isSelected
                      ? 'border-sky-500 bg-sky-500/12 ring-1 ring-sky-500/40'
                      : 'border-[#262c36] bg-[#0d1117] hover:border-[#3c4452]'
                  }`}
                >
                  {/* Mini Workbench Visual Swatch */}
                  <div
                    className="flex h-9 w-full overflow-hidden rounded border border-black/15"
                    style={{ backgroundColor: theme.swatches.canvas }}
                  >
                    <div
                      className="flex w-5 flex-col gap-1 p-1"
                      style={{ backgroundColor: theme.swatches.sidebar }}
                    >
                      <span
                        className="h-1.5 w-full rounded-xs"
                        style={{ backgroundColor: theme.swatches.accent }}
                      />
                      <span
                        className="h-1 w-2.5 rounded-xs opacity-35"
                        style={{ backgroundColor: theme.swatches.text }}
                      />
                      <span
                        className="h-1 w-2 rounded-xs opacity-25"
                        style={{ backgroundColor: theme.swatches.text }}
                      />
                    </div>
                    <div className="flex flex-1 flex-col justify-between p-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className="h-1.5 w-10 rounded-xs opacity-70"
                          style={{ backgroundColor: theme.swatches.text }}
                        />
                        <span
                          className="h-2 w-4 rounded-xs"
                          style={{ backgroundColor: theme.swatches.accent }}
                        />
                      </div>
                      <div
                        className="flex h-3 items-center gap-1 rounded-xs px-1"
                        style={{ backgroundColor: theme.swatches.surface }}
                      >
                        <span
                          className="h-1 w-8 rounded-xs opacity-45"
                          style={{ backgroundColor: theme.swatches.text }}
                        />
                        <span
                          className="h-1 w-5 rounded-xs opacity-30"
                          style={{ backgroundColor: theme.swatches.accent }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[11px] font-semibold text-[#e6edf3]">
                      {lang === 'en' ? theme.nameEn : theme.nameZh}
                    </span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* 2. Overleaf Focus Mode Toggle */}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-[#262c36] bg-[#0d1117] px-3 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#e6edf3]">
              <Focus className="h-3.5 w-3.5 text-emerald-400" />
              <span>{t('appearance.focusMode')}</span>
            </div>
            <p className="mt-0.5 text-[10.5px] text-[#8b949e]">{t('appearance.focusModeDesc')}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={focusMode}
            data-pref-focus-toggle="true"
            onClick={onToggleFocusMode}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
              focusMode ? 'bg-emerald-600' : 'bg-[#30363d]'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                focusMode ? 'translate-x-4.5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* 3. PDF Eye-Care Reading Mode */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#c9d1d9]">
            <Eye className="h-3.5 w-3.5 text-purple-400" />
            <span>{t('appearance.pdfEyeCare')}</span>
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-[#262c36] bg-[#0d1117] p-1">
            {eyeCareOptions.map((opt) => {
              const Icon = opt.icon
              const active = settings.pdfEyeCare === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-pref-eyecare={opt.id}
                  onClick={() => updateSettings({ pdfEyeCare: opt.id })}
                  className={`inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-[#21262d] text-[#e6edf3] shadow-xs ring-1 ring-[#30363d]'
                      : 'text-[#8b949e] hover:text-[#e6edf3]'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  {opt.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* 4. Editor Craft: Font Family, Font Size, Line Height, Vim Mode */}
        <div className="space-y-3 border-t border-[#262c36] pt-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#c9d1d9]">
            <Type className="h-3.5 w-3.5 text-sky-400" />
            <span>{t('appearance.editorCraft')}</span>
          </div>

          {/* Font Family */}
          <div className="grid grid-cols-4 gap-1 rounded-lg border border-[#262c36] bg-[#0d1117] p-1">
            {fontOptions.map((f) => {
              const active = settings.editorFont === f.id
              return (
                <button
                  key={f.id}
                  type="button"
                  data-pref-font={f.id}
                  onClick={() => updateSettings({ editorFont: f.id })}
                  className={`whitespace-nowrap rounded-md px-1.5 py-1 text-[10.5px] font-medium transition ${
                    active
                      ? 'bg-[#21262d] text-[#e6edf3] shadow-xs ring-1 ring-[#30363d]'
                      : 'text-[#8b949e] hover:text-[#e6edf3]'
                  }`}
                >
                  {f.label}
                </button>
              )
            })}
          </div>

          {/* Font Size & Line Height Row */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-[#8b949e]">{t('appearance.fontSize')}</span>
              <div className="flex items-center rounded-md border border-[#30363d] bg-[#0d1117] p-0.5">
                <button
                  type="button"
                  data-pref-fontsize-dec="true"
                  disabled={settings.editorFontSize <= 12}
                  onClick={() =>
                    updateSettings({ editorFontSize: settings.editorFontSize - 0.5 })
                  }
                  className="rounded p-1 text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-35"
                  aria-label="Decrease font size"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <span
                  data-pref-fontsize-val="true"
                  className="w-11 text-center font-mono text-[11px] font-semibold text-[#e6edf3]"
                >
                  {settings.editorFontSize}px
                </span>
                <button
                  type="button"
                  data-pref-fontsize-inc="true"
                  disabled={settings.editorFontSize >= 18}
                  onClick={() =>
                    updateSettings({ editorFontSize: settings.editorFontSize + 0.5 })
                  }
                  className="rounded p-1 text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-35"
                  aria-label="Increase font size"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>

            <div className="flex items-center rounded-md border border-[#30363d] bg-[#0d1117] p-0.5">
              {lineHeightOptions.map((lh) => {
                const active = settings.editorLineHeight === lh.id
                return (
                  <button
                    key={lh.id}
                    type="button"
                    data-pref-lineheight={lh.id}
                    onClick={() => updateSettings({ editorLineHeight: lh.id })}
                    className={`whitespace-nowrap rounded px-2 py-0.5 text-[10.5px] font-medium transition ${
                      active
                        ? 'bg-[#21262d] text-[#e6edf3] ring-1 ring-[#30363d]'
                        : 'text-[#8b949e] hover:text-[#e6edf3]'
                    }`}
                  >
                    {lh.label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Vim Keymap Toggle */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-[#262c36] bg-[#0d1117] px-3 py-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-3.5 w-3.5 text-amber-400" />
              <span className="text-[11.5px] font-medium text-[#e6edf3]">
                {t('appearance.vimMode')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.vimMode}
              data-pref-vim-toggle="true"
              onClick={() => updateSettings({ vimMode: !settings.vimMode })}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                settings.vimMode ? 'bg-amber-600' : 'bg-[#30363d]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                  settings.vimMode ? 'translate-x-4.5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        {/* 5. Workflow & Agent Collaboration */}
        <div className="space-y-2.5 border-t border-[#262c36] pt-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#c9d1d9]">
            <Bot className="h-3.5 w-3.5 text-emerald-400" />
            <span>{t('appearance.workflowSection')}</span>
          </div>

          {/* Agent Edit Policy Segmented Control */}
          <div className="space-y-1.5 rounded-lg border border-[#262c36] bg-[#0d1117] p-2.5">
            <div className="text-[11px] font-medium text-[#e6edf3]">
              {t('appearance.agentPolicy')}
            </div>
            <div
              data-pref-agent-policy="true"
              data-policy-value={agentEditPolicy}
              role="group"
              aria-label={t('appearance.agentPolicy')}
              className="grid grid-cols-2 gap-1 rounded-md border border-[#262c36] bg-[#161b22] p-0.5"
            >
              {(
                [
                  { id: 'review_first', label: t('appearance.policyReviewFirst') },
                  { id: 'assisted_auto', label: t('appearance.policyAssistedAuto') },
                ] as Array<{ id: AgentEditPolicy; label: string }>
              ).map((opt) => {
                const active = agentEditPolicy === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-agent-policy-option={opt.id}
                    onClick={() => onChangeAgentEditPolicy?.(opt.id)}
                    className={`whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'bg-[#21262d] text-[#e6edf3] shadow-xs ring-1 ring-sky-500/45'
                        : 'text-[#8b949e] hover:text-[#e6edf3]'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            <p className="text-[10.5px] leading-relaxed text-[#8b949e]">
              {agentEditPolicy === 'assisted_auto'
                ? t('appearance.policyAssistedAutoDesc')
                : t('appearance.policyReviewFirstDesc')}
            </p>
          </div>

          {/* Auto-compile PDF on Apply Toggle */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-[#262c36] bg-[#0d1117] px-3 py-2">
            <div className="flex items-center gap-2">
              <Hammer className="h-3.5 w-3.5 text-purple-400" />
              <span className="text-[11.5px] font-medium text-[#e6edf3]">
                {t('appearance.autoCompileOnApply')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoCompileOnApply}
              data-pref-autocompile-toggle="true"
              onClick={() =>
                updateSettings({ autoCompileOnApply: !settings.autoCompileOnApply })
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                settings.autoCompileOnApply ? 'bg-emerald-600' : 'bg-[#30363d]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                  settings.autoCompileOnApply ? 'translate-x-4.5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
