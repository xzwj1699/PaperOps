import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface CustomSelectOption<T extends string = string> {
  value: T
  label: string
  sublabel?: string
  icon?: ReactNode
}

export interface CustomSelectProps<T extends string = string> {
  value: T
  onChange: (value: T) => void
  options: Array<CustomSelectOption<T>>
  placeholder?: string
  disabled?: boolean
  size?: 'xs' | 'sm' | 'md'
  className?: string
  buttonClassName?: string
  menuMinWidth?: number
  dataTestId?: string
  ariaLabel?: string
  triggerDataAttrs?: Record<string, string | undefined>
}

interface MenuPosition {
  top: number
  left: number
  width: number
  maxHeight: number
  placement: 'bottom' | 'top'
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', { button: string; chevron: string; item: string }> = {
  xs: {
    button: 'h-[26px] px-2 text-[11px] gap-1.5 rounded-md',
    chevron: 'h-3 w-3',
    item: 'px-2.5 py-1.5 text-[11px]',
  },
  sm: {
    button: 'h-[30px] px-2.5 text-xs gap-2 rounded-md',
    chevron: 'h-3.5 w-3.5',
    item: 'px-2.5 py-1.5 text-xs',
  },
  md: {
    button: 'h-[34px] px-3 text-xs gap-2 rounded-lg',
    chevron: 'h-3.5 w-3.5',
    item: 'px-3 py-2 text-xs',
  },
}

export function CustomSelect<T extends string = string>({
  value,
  onChange,
  options,
  placeholder,
  disabled = false,
  size = 'sm',
  className = '',
  buttonClassName = '',
  menuMinWidth,
  dataTestId,
  ariaLabel,
  triggerDataAttrs,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])

  const selectedIndex = useMemo(
    () => options.findIndex((o) => o.value === value),
    [options, value],
  )
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const margin = 12
    const gap = 5
    const vw = window.innerWidth
    const vh = window.innerHeight

    const desiredWidth = Math.max(rect.width, menuMinWidth ?? 0)
    const width = Math.min(desiredWidth, vw - margin * 2)
    const left = Math.min(Math.max(margin, rect.left), Math.max(margin, vw - width - margin))

    const estimatedMenuHeight = Math.min(
      280,
      menuRef.current?.scrollHeight
        ? menuRef.current.scrollHeight + 10
        : Math.max(44, options.length * 34 + 12),
    )

    const spaceBelow = vh - rect.bottom - margin - gap
    const spaceAbove = rect.top - margin - gap
    const openUpward = spaceBelow < Math.min(estimatedMenuHeight, 220) && spaceAbove > spaceBelow

    const availableHeight = Math.max(110, Math.min(280, openUpward ? spaceAbove : spaceBelow))
    const renderedHeight = Math.min(estimatedMenuHeight, availableHeight)
    const top = openUpward
      ? Math.max(margin, rect.top - gap - renderedHeight)
      : Math.min(vh - margin - renderedHeight, rect.bottom + gap)

    setMenuPos({
      top,
      left,
      width,
      maxHeight: availableHeight,
      placement: openUpward ? 'top' : 'bottom',
    })
  }, [menuMinWidth, options.length])

  const openMenu = useCallback(() => {
    if (disabled || options.length === 0) return
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0)
    setOpen(true)
  }, [disabled, options.length, selectedIndex])

  const closeMenu = useCallback((refocusTrigger = false) => {
    setOpen(false)
    if (refocusTrigger) {
      requestAnimationFrame(() => triggerRef.current?.focus())
    }
  }, [])

  const selectOption = useCallback(
    (opt: CustomSelectOption<T>) => {
      if (opt.value !== value) {
        onChange(opt.value)
      }
      closeMenu(true)
    },
    [closeMenu, onChange, value],
  )

  useLayoutEffect(() => {
    if (!open) return
    computePosition()
    // Re-measure once after portal mounts so exact scrollHeight drives flip calculation
    const raf = requestAnimationFrame(() => computePosition())
    return () => cancelAnimationFrame(raf)
  }, [open, computePosition])

  useEffect(() => {
    if (!open) return

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return
      }
      setOpen(false)
    }

    const handleScrollOrResize = (e: Event) => {
      if (e.type === 'scroll' && menuRef.current && e.target instanceof Node) {
        if (menuRef.current.contains(e.target)) return
      }
      computePosition()
    }

    const handleCaptureKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        closeMenu(true)
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        setActiveIndex((prev) => (options.length ? (prev + 1) % options.length : 0))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        setActiveIndex((prev) =>
          options.length ? (prev - 1 + options.length) % options.length : 0,
        )
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        setActiveIndex(0)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        e.stopPropagation()
        setActiveIndex(Math.max(0, options.length - 1))
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        const opt = options[activeIndex]
        if (opt) selectOption(opt)
        return
      }
      if (e.key === 'Tab') {
        setOpen(false)
      }
    }

    document.addEventListener('mousedown', handlePointerDown, true)
    window.addEventListener('resize', handleScrollOrResize)
    window.addEventListener('scroll', handleScrollOrResize, true)
    window.addEventListener('keydown', handleCaptureKeyDown, true)

    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true)
      window.removeEventListener('resize', handleScrollOrResize)
      window.removeEventListener('scroll', handleScrollOrResize, true)
      window.removeEventListener('keydown', handleCaptureKeyDown, true)
    }
  }, [open, options, activeIndex, computePosition, closeMenu, selectOption])

  // Keep active item visible inside scrollable dropdown
  useEffect(() => {
    if (!open) return
    const el = optionRefs.current[activeIndex]
    el?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (open) return
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      openMenu()
    }
  }

  const sizeCfg = SIZE_CLASSES[size]

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        data-testid={dataTestId}
        data-custom-select="true"
        data-open={open ? 'true' : 'false'}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        {...triggerDataAttrs}
        className={`po-select-trigger flex w-full items-center justify-between text-left font-medium transition select-none focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${sizeCfg.button} ${buttonClassName}`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
          {selectedOption?.icon && (
            <span className="flex shrink-0 items-center">{selectedOption.icon}</span>
          )}
          <span className="truncate">
            {selectedOption ? selectedOption.label : placeholder ?? ''}
          </span>
        </span>
        <ChevronDown
          className={`po-select-chevron shrink-0 transition-transform duration-150 ${sizeCfg.chevron} ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        menuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            data-custom-select-menu={dataTestId ?? 'true'}
            data-placement={menuPos.placement}
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
              zIndex: 550,
            }}
            className="po-select-menu overflow-y-auto rounded-lg p-1"
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value
              const isActive = idx === activeIndex
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  ref={(el) => {
                    optionRefs.current[idx] = el
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-active={isActive ? 'true' : 'false'}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    // Prevent blur/outside race on fast click
                    e.preventDefault()
                  }}
                  onClick={() => selectOption(opt)}
                  className={`po-select-option flex w-full items-center justify-between gap-2 rounded-md text-left transition ${sizeCfg.item}`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {opt.icon && <span className="flex shrink-0 items-center">{opt.icon}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{opt.label}</span>
                      {opt.sublabel && (
                        <span className="po-select-sublabel block truncate text-[10px]">
                          {opt.sublabel}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    {isSelected && <Check className="po-select-check h-3.5 w-3.5" />}
                  </span>
                </button>
              )
            })}
          </div>,
          document.body,
        )}
    </div>
  )
}
