import { useId } from 'react'

interface PaperOpsLogoProps {
  className?: string
  title?: string
}

/**
 * PaperOps brand mark: folded manuscript page with an embedded Git PR merge branch
 * in Overleaf-inspired academic green.
 */
export function PaperOpsLogo({ className = 'h-7 w-7', title = 'PaperOps' }: PaperOpsLogoProps) {
  const gradId = useId()
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={title}
      className={className}
    >
      <defs>
        <linearGradient id={gradId} x1="11" y1="6" x2="53" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6AC956" />
          <stop offset="48%" stopColor="#47A141" />
          <stop offset="100%" stopColor="#2B7730" />
        </linearGradient>
      </defs>
      <path
        d="M17 6H39L54 21V50C54 54.4183 50.4183 58 46 58H17C12.5817 58 9 54.4183 9 50V14C9 9.58172 12.5817 6 17 6Z"
        fill={`url(#${gradId})`}
      />
      <path
        d="M39 6V16.5C39 18.9853 41.0147 21 43.5 21H54L39 6Z"
        fill="#B2EB98"
        fillOpacity="0.78"
      />
      <path d="M39 21H54V24.5L39 21Z" fill="#1F5923" fillOpacity="0.26" />
      <path d="M24 23V45" stroke="#FFFFFF" strokeWidth="4.2" strokeLinecap="round" />
      <path
        d="M39 31.5C39 38.8 33 41 24 41"
        stroke="#FFFFFF"
        strokeWidth="4.2"
        strokeLinecap="round"
      />
      <circle cx="24" cy="22" r="4.5" fill="#FFFFFF" />
      <circle cx="24" cy="45" r="4.5" fill="#FFFFFF" />
      <circle cx="39" cy="30" r="4.5" fill="#FFFFFF" />
    </svg>
  )
}
