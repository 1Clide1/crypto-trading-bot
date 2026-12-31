import type { ReactNode } from 'react'
import { nameOfLaunchpad } from '../../shared/launchpads.ts'

/** Drawn for this app, each after what its launchpad is named for. */
const DRAWN: Record<string, ReactNode> = {
  'pump-fun': (
    <g transform="rotate(-45 12 12)">
      <path d="M3 12a4.5 4.5 0 0 1 4.5-4.5H12v9H7.5A4.5 4.5 0 0 1 3 12Z" fill="#f4fff8" />
      <path d="M12 7.5h4.5a4.5 4.5 0 0 1 0 9H12Z" fill="#27b26a" />
    </g>
  ),
  bags: (
    <g>
      <path d="M8.5 9V7.5a3.5 3.5 0 0 1 7 0V9" fill="none" stroke="#27b26a" strokeWidth="1.8" />
      <path d="M5.5 9h13l1 10.5h-15Z" fill="#27b26a" />
    </g>
  ),
  stonkfun: (
    <path
      d="M4 17l5-5 3.5 3L20 7M15 7h5v5"
      fill="none"
      stroke="#3f95dc"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  letsbonk: (
    <g>
      <path d="M5 5l4.5 3h5L19 5l.5 8a7.5 7.5 0 0 1-15 0Z" fill="#f29a38" />
      <circle cx="9.3" cy="12.4" r="1.2" fill="#14181b" />
      <circle cx="14.7" cy="12.4" r="1.2" fill="#14181b" />
      <path d="M10.6 15.6h2.8L12 17.2Z" fill="#14181b" />
    </g>
  ),
  'met-dbc': (
    <g>
      <path
        d="M3.5 4.5l8.5 5M6.5 3l7 5M3 9l7 4"
        stroke="#e8763a"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle cx="15" cy="15" r="5.2" fill="#e8763a" />
    </g>
  ),
}

/** Which launchpad a coin comes from. Its name appears when someone points at it. */
export function LaunchpadIcon({ id, isTest }: { id: string; isTest: boolean }) {
  const name = nameOfLaunchpad(id)
  const text = `Made on ${name}${isTest ? '. Watch only: shown and measured, never bought' : ''}`
  return (
    <span role="img" aria-label={text} className="group/pad relative inline-flex shrink-0">
      <svg viewBox="0 0 24 24" className="size-5 rounded-full bg-well">
        {DRAWN[id] ?? (
          <text x="12" y="16.5" textAnchor="middle" className="fill-ink text-[12px] font-bold">
            {name.slice(0, 1).toUpperCase()}
          </text>
        )}
      </svg>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-full left-0 z-20 mt-1 rounded-lg bg-ink px-2 py-1 text-[13px] whitespace-nowrap text-ground opacity-0 transition-opacity group-hover/pad:opacity-100"
      >
        {text}
      </span>
    </span>
  )
}
