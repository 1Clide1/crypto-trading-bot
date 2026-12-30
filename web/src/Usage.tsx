import type { DeskSnapshot, ProviderUsage } from '../../shared/types.ts'
import { MODEL, span, useNow, when } from './lib.tsx'

const BAR = { claude: 'bg-claude', grok: 'bg-grok' }

function status(u: ProviderUsage, now: number): { text: string; tone: string } {
  if (!u.configured) return { text: 'Not connected', tone: 'text-soft' }
  const reset = u.resetsAt === null ? '' : `, back in ${span(u.resetsAt - now)}`
  if (u.level === 'stop') return { text: `Out of usage${reset}`, tone: 'text-down' }
  if (u.projectedStopAt !== null)
    return { text: `Runs out in about ${span(u.projectedStopAt - now)}`, tone: 'text-warn' }
  if (u.level === 'warn') return { text: 'Running low', tone: 'text-warn' }
  if (u.level === 'unknown') return { text: 'Known after the first answer', tone: 'text-soft' }
  return { text: 'Plenty left', tone: 'text-up' }
}

function Meter({ u, stopPct, now }: { u: ProviderUsage; stopPct: number; now: number }) {
  const s = status(u, now)
  return (
    <div className="min-w-0 flex-1 basis-64">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="font-semibold">{MODEL[u.provider]}</h3>
        <p className={`text-[13px] ${s.tone}`}>{s.text}</p>
      </div>
      {u.windows.map((w) => (
        <div key={w.label} className="mt-1.5">
          <div
            role="meter"
            aria-label={`${MODEL[u.provider]}, ${w.label}`}
            aria-valuenow={w.usedPct}
            aria-valuemin={0}
            aria-valuemax={100}
            className="relative h-2.5 overflow-hidden rounded-sm bg-well"
          >
            <div
              className={`h-full ${BAR[u.provider]}`}
              style={{ width: `${Math.min(100, w.usedPct)}%` }}
            />
            <div className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${stopPct}%` }} />
          </div>
          <div className="mt-0.5 flex flex-wrap justify-between gap-x-3 text-[13px] text-soft">
            <span>
              {w.usedPct.toFixed(w.usedPct < 10 ? 1 : 0)}% of {w.label}
            </span>
            <span>
              resets {when(w.resetsAt)} ({span(w.resetsAt - now)})
            </span>
          </div>
        </div>
      ))}
      {u.windows.length === 0 && (
        <div className="mt-1.5">
          <div className="h-2.5 rounded-sm bg-well" />
          <p className="mt-0.5 text-[13px] text-soft">
            {u.configured ? 'No usage figure yet' : (u.lastError ?? 'Connect it in Settings')}
          </p>
        </div>
      )}
    </div>
  )
}

/** Always on screen: how much of each model is used, when it resets, and which one is in use. */
export function Usage({ desk }: { desk: DeskSnapshot }) {
  const now = useNow()
  const stopped = desk.usage.some((u) => u.configured && u.level === 'stop')
  return (
    <section aria-label="Model usage" className="rounded-lg bg-panel px-4 py-3">
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        {desk.usage.map((u) => (
          <Meter key={u.provider} u={u} stopPct={desk.settings.usageStopPct} now={now} />
        ))}
      </div>
      <p
        role={stopped ? 'alert' : undefined}
        className={`mt-2 text-[13px] ${stopped ? 'font-semibold text-down' : 'text-soft'}`}
      >
        {desk.routing.detail}
      </p>
    </section>
  )
}
