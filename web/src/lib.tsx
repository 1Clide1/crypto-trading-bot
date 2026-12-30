import { useEffect, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import type { DeskSnapshot, ProviderId, StrategyId } from '../../shared/types.ts'

export async function post(name: string, body: unknown = {}): Promise<void> {
  const r = await fetch(`/api/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!r.ok)
    throw new Error(
      ((await r.json().catch(() => null)) as { error?: string } | null)?.error ??
        'The desk did not respond.',
    )
}
export const get = <T,>(name: string): Promise<T> =>
  fetch(`/api/${name}`).then((r) => {
    if (!r.ok) throw new Error('The desk did not respond.')
    return r.json() as Promise<T>
  })

export function useDesk() {
  const [desk, setDesk] = useState<DeskSnapshot | null>(null)
  const [online, setOnline] = useState(true)
  useEffect(() => {
    const s = new EventSource('/api/stream')
    s.onmessage = (e: MessageEvent<string>) => {
      setDesk(JSON.parse(e.data) as DeskSnapshot)
      setOnline(true)
    }
    s.onerror = () => setOnline(false)
    return () => s.close()
  }, [])
  return { desk, online }
}
/** Re-renders every second for countdowns. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

export const MODEL: Record<ProviderId, string> = { claude: 'Claude', grok: 'Grok' }
export const STRATEGY: Record<StrategyId, string> = {
  scalp: 'Scalp',
  pullback: 'Pullback',
  runner: 'Runner',
}
export const EXIT: Record<string, string> = {
  stop: 'Stop-loss',
  'take-profit': 'Take profit',
  trail: 'Trailing stop',
  time: 'Time limit',
  'stale-data': 'Lost price data',
  'usage-limit': 'Out of model usage',
  manual: 'Closed by you',
  'kill-switch': 'Close everything',
  'daily-loss': 'Daily loss limit',
  shutdown: 'App closed',
}

export const usd = (n: number, digits = 2) =>
  n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
export const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${usd(Math.abs(n))}`
export const pct = (n: number | null, digits = 1) =>
  n === null ? 'unknown' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(digits)}%`
export const share = (n: number | null) => (n === null ? 'unknown' : `${n.toFixed(1)}%`)
export const big = (n: number) =>
  `$${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)}`
export const price = (n: number) => `$${n >= 1 ? n.toFixed(2) : n.toPrecision(3)}`
export const time = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })
export const when = (t: number) =>
  new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
export function span(ms: number) {
  const m = Math.max(0, Math.ceil(ms / 60_000))
  return m >= 1440
    ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
    : m >= 60
      ? `${Math.floor(m / 60)}h ${m % 60}m`
      : `${m}m`
}
export const tone = (n: number) => (n > 0 ? 'text-up' : n < 0 ? 'text-down' : 'text-soft')

const LOOK = {
  main: 'bg-ink text-panel hover:opacity-85',
  plain: 'border border-line bg-panel text-ink hover:bg-well',
  danger: 'border border-down text-down hover:bg-down hover:text-panel',
}
export function Button({
  look = 'plain',
  className = '',
  ...p
}: ComponentProps<'button'> & { look?: keyof typeof LOOK }) {
  return (
    <button
      type="button"
      {...p}
      className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-md px-3 font-medium whitespace-nowrap transition ${LOOK[look]} ${className}`}
    />
  )
}
export function Panel({
  title,
  side,
  children,
  className = '',
}: {
  title: string
  side?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={`flex min-h-0 min-w-0 flex-col rounded-lg bg-panel ${className}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 px-4 pt-3 pb-2">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {side && <div className="text-[13px] text-soft">{side}</div>}
      </header>
      {children}
    </section>
  )
}
export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="px-4 pb-4 text-soft">{children}</p>
)

/** Runs an action and shows its error next to the control that caused it. */
export function useAction() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await f()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  return { error, busy, run }
}
export const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p role="alert" className="text-down">
      {children}
    </p>
  ) : null
