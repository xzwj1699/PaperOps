import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import type { SectionStatus } from '../types'

interface SectionStatusControlProps {
  value: SectionStatus
  disabled?: boolean
  onChange: (next: SectionStatus) => void
}

const SEGMENTS: Array<{ id: SectionStatus; labelKey: string }> = [
  { id: 'unreviewed', labelKey: 'overview.unreviewed' },
  { id: 'in_progress', labelKey: 'overview.inProgress' },
  { id: 'verified', labelKey: 'overview.verified' },
]

const PILL_STYLES: Record<SectionStatus, string> = {
  unreviewed: 'bg-slate-500/20 border-slate-500/45 shadow-[0_0_10px_rgba(148,163,184,0.12)]',
  in_progress: 'bg-amber-500/20 border-amber-500/55 shadow-[0_0_12px_rgba(245,158,11,0.22)]',
  verified: 'bg-emerald-500/20 border-emerald-500/55 shadow-[0_0_12px_rgba(16,185,129,0.22)]',
}

const ACTIVE_TEXT_STYLES: Record<SectionStatus, string> = {
  unreviewed: 'text-slate-100',
  in_progress: 'text-amber-200',
  verified: 'text-emerald-200',
}

export function SectionStatusControl({
  value,
  disabled = false,
  onChange,
}: SectionStatusControlProps) {
  const { lang, t } = useI18n()
  const trackRef = useRef<HTMLDivElement | null>(null)
  const buttonRefs = useRef<Record<SectionStatus, HTMLButtonElement | null>>({
    unreviewed: null,
    in_progress: null,
    verified: null,
  })
  const [pill, setPill] = useState<{ left: number; width: number; measured: boolean }>({
    left: 0,
    width: 0,
    measured: false,
  })
  const [animate, setAnimate] = useState(false)

  const measure = useCallback(() => {
    const btn = buttonRefs.current[value]
    if (!btn) return
    const nextLeft = btn.offsetLeft
    const nextWidth = btn.offsetWidth
    if (nextWidth <= 0) return
    setPill((prev) =>
      prev.measured && prev.left === nextLeft && prev.width === nextWidth
        ? prev
        : { left: nextLeft, width: nextWidth, measured: true },
    )
  }, [value])

  // Synchronously measure before paint on mount, value change, and language switch
  useLayoutEffect(() => {
    measure()
  }, [measure, lang])

  // Enable springy GPU transition only AFTER first measured paint (so it never flies in from x=0)
  useEffect(() => {
    if (!pill.measured || animate) return
    const raf = window.requestAnimationFrame(() => {
      setAnimate(true)
    })
    return () => window.cancelAnimationFrame(raf)
  }, [pill.measured, animate])

  // Keep pill pixel-locked on font load, container resize, or split-pane drag
  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    const observer = new ResizeObserver(() => {
      measure()
    })
    observer.observe(track)
    for (const seg of SEGMENTS) {
      const btn = buttonRefs.current[seg.id]
      if (btn) observer.observe(btn)
    }
    return () => observer.disconnect()
  }, [measure])

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      data-status-control="true"
      className="relative inline-flex items-center rounded-lg border border-[#30363d] bg-[#0d1117] p-0.5 text-[11px]"
    >
      {/* Dynamic Sliding Indicator Pill */}
      {pill.measured && (
        <span
          aria-hidden="true"
          data-status-pill="true"
          data-status-value={value}
          style={{
            transform: `translateX(${pill.left}px)`,
            width: `${pill.width}px`,
          }}
          className={`pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-md border ${
            PILL_STYLES[value]
          } ${
            animate
              ? 'transition-[transform,width,background-color,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]'
              : ''
          }`}
        />
      )}

      {SEGMENTS.map((seg) => {
        const active = value === seg.id
        return (
          <button
            key={seg.id}
            ref={(el) => {
              buttonRefs.current[seg.id] = el
            }}
            type="button"
            role="radio"
            aria-checked={active}
            data-status-segment={seg.id}
            disabled={disabled}
            onClick={() => {
              if (!active) onChange(seg.id)
            }}
            className={`relative z-10 rounded-md px-2.5 py-1 font-medium whitespace-nowrap transition-[color,transform] duration-200 active:scale-[0.97] ${
              active ? ACTIVE_TEXT_STYLES[seg.id] : 'text-[#8b949e] hover:text-[#e6edf3]'
            }`}
          >
            {t(seg.labelKey)}
          </button>
        )
      })}
    </div>
  )
}
