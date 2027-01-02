import type { ReactNode } from 'react'
import { familyOf, modelTitle } from '../../shared/modelNames.ts'
import type { ModelFamily } from '../../shared/modelNames.ts'

const RAYS = Array.from({ length: 8 }, (_, index) => index * 45)
/** Drawn for this app to tell the families apart. None of them is a company's own logo. */
const DRAWN: Record<ModelFamily, ReactNode> = {
  gpt: (
    <g
      fill="none"
      stroke="var(--c-openai)"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M7 5h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-5l-5 3v-3a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z" />
      <path d="M8 13v-2m4 2V9m4 4v-3" />
    </g>
  ),
  claude: (
    <g stroke="#d97757" strokeWidth="2.2" strokeLinecap="round">
      {RAYS.map((angle) => (
        <path key={angle} d="M12 9.5V4.5" transform={`rotate(${angle} 12 12)`} />
      ))}
    </g>
  ),
  grok: (
    <g fill="none" stroke="var(--color-ink)" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="6" />
      <path d="M6 18 18.500 5.500" />
    </g>
  ),
  qwen: (
    <g fill="none" stroke="#8a7bf5" strokeWidth="2" strokeLinejoin="round">
      <path d="M12 4.500 18.500 8.250v7.500L12 19.500 5.500 15.750v-7.500Z" />
      <path d="M12 9l3 5H9Z" fill="#8a7bf5" />
    </g>
  ),
  gemma: (
    <path
      d="M12 4c.8 5 3 7.200 8 8-5 .8-7.200 3-8 8-.8-5-3-7.200-8-8 5-.8 7.200-3 8-8Z"
      fill="#3f95dc"
    />
  ),
  gemini: (
    <path
      d="M12 3.5c1.1 5.1 3.4 7.4 8.5 8.5-5.1 1.1-7.4 3.4-8.5 8.5-1.1-5.1-3.4-7.4-8.5-8.5 5.1-1.1 7.4-3.4 8.5-8.5Z"
      fill="var(--c-gemini)"
    />
  ),
  jan: (
    <path
      d="M14.500 5.500v9a4 4 0 0 1-7.500 1.900"
      fill="none"
      stroke="#e6c84b"
      strokeWidth="2.600"
      strokeLinecap="round"
    />
  ),
  ornith: (
    <path
      d="M4.500 8.500c4-1 6 .5 7.500 3 1.500-3.500 4-5 7.500-5-1 6-3.500 10.500-9 11-2-.2-3.500-1.500-4-3.500 1 .2 2 0 2.800-.6C7 12.400 5.500 11 4.500 8.500Z"
      fill="#2fb594"
    />
  ),
  inkling: (
    <path
      d="M12 4c3.500 4.500 5.500 7.200 5.500 10a5.500 5.500 0 0 1-11 0c0-2.800 2-5.500 5.500-10Z"
      fill="#6f7bd8"
    />
  ),
  other: null,
}

export function ModelIcon({ model }: { model: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6 shrink-0 rounded-full bg-well">
      {DRAWN[model === 'openai' ? 'gpt' : familyOf(model)] ?? (
        <text x="12" y="16.5" textAnchor="middle" className="fill-ink text-[12px] font-bold">
          {modelTitle(model).slice(0, 1)}
        </text>
      )}
    </svg>
  )
}

/** Its icon and a name people can read. The exact name appears when someone points at it. */
export const ModelLabel = ({ model }: { model: string }) => (
  <span className="flex items-center gap-2" title={model}>
    <ModelIcon model={model} />
    <span className="min-w-0">{modelTitle(model)}</span>
  </span>
)
