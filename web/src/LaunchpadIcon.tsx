import type { ReactNode } from 'react'
import { LAUNCHPADS, nameOfLaunchpad } from '../../shared/launchpads.ts'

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
  moonshot: <path d="M15.5 4.5a8 8 0 1 0 4 11.5 6.8 6.8 0 0 1-4-11.5Z" fill="#e6c84b" />,
  believe: (
    <path
      d="M12 19S4.5 14.6 4.5 9.6A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7.5 1.6C19.5 14.6 12 19 12 19Z"
      fill="#2fb594"
    />
  ),
  'raydium-launchlab': (
    <path
      d="M12 3.5l7.4 4.2v8.6L12 20.5l-7.4-4.2V7.7ZM9 14.5h4.5a2.3 2.3 0 0 0 0-4.6H9"
      fill="none"
      stroke="#7a6cf0"
      strokeWidth="1.9"
      strokeLinejoin="round"
    />
  ),
  boop: (
    <g>
      <circle cx="12" cy="12" r="8" fill="#e84fc4" />
      <circle cx="12" cy="12" r="3" fill="#f4fff8" />
    </g>
  ),
  'jup-studio': (
    <g fill="none" stroke="#3f95dc" strokeWidth="1.9" strokeLinecap="round">
      <circle cx="12" cy="12" r="7.5" />
      <path d="M5.5 9.5c4 2.5 9 2.5 13 0M5 14c4.500 2.500 9.500 2.500 14 0" />
    </g>
  ),
  heaven: (
    <path
      d="M7.500 17.500a3.500 3.500 0 0 1-.3-7A5 5 0 0 1 16.800 9.700a4 4 0 0 1 .2 7.800Z"
      fill="#9fc8f0"
    />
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

const ALSO = new Map(LAUNCHPADS.map(({ id, alsoKnownAs }) => [id, alsoKnownAs]))
/** The name with its icon. Any other name it has appears when someone points at it. */
export function LaunchpadName({ id, name }: { id: string; name: string }) {
  const also = ALSO.get(id)
  return (
    <span className="flex items-center gap-2">
      <Drawing id={id} name={name} className="size-6" />
      {also ? (
        <span className="group/name relative">
          <b tabIndex={0} className="cursor-help text-[15px] underline decoration-dotted">
            {name}
          </b>
          <span
            role="tooltip"
            className="pointer-events-none absolute top-full left-0 z-20 mt-1 rounded-lg bg-ink px-2 py-1 text-[13px] whitespace-nowrap text-ground opacity-0 transition-opacity group-focus-within/name:opacity-100 group-hover/name:opacity-100"
          >
            {also}
          </span>
        </span>
      ) : (
        <b className="text-[15px]">{name}</b>
      )}
    </span>
  )
}
function Drawing({ id, name, className }: { id: string; name: string; className: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={`${className} rounded-full bg-well`}>
      {DRAWN[id] ?? (
        <text x="12" y="16.5" textAnchor="middle" className="fill-ink text-[12px] font-bold">
          {name.slice(0, 1).toUpperCase()}
        </text>
      )}
    </svg>
  )
}

/** Only the drawing, next to its name. */
export const LaunchpadMark = ({ id }: { id: string }) => (
  <Drawing id={id} name={nameOfLaunchpad(id)} className="size-6 shrink-0" />
)

/** Which launchpad a coin comes from. Its name appears when someone points at it. */
export function LaunchpadIcon({ id, isTest }: { id: string; isTest: boolean }) {
  const name = nameOfLaunchpad(id)
  const text = `Made on ${name}${isTest ? '. Watch only: shown and measured, never bought' : ''}`
  return (
    <span role="img" aria-label={text} className="group/pad relative inline-flex shrink-0">
      <Drawing id={id} name={name} className="size-5" />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-full left-0 z-20 mt-1 rounded-lg bg-ink px-2 py-1 text-[13px] whitespace-nowrap text-ground opacity-0 transition-opacity group-hover/pad:opacity-100"
      >
        {text}
      </span>
    </span>
  )
}
