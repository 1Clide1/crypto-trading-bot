import { modelName } from '../../shared/localModels.ts'
import { useEffect, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import type { DeskSnapshot, ProviderId, StrategyId } from '../../shared/types.ts'

export const wholeUsd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
})
export async function post(name: string, body: unknown = {}): Promise<void> {
  const response = await fetch(`/api/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok)
    throw new Error(
      ((await response.json().catch(() => null)) as { error?: string } | null)?.error ??
        'The desk did not respond.',
    )
}
export const get = <Reply,>(name: string): Promise<Reply> =>
  fetch(`/api/${name}`).then((response) => {
    if (!response.ok) throw new Error('The desk did not respond.')
    return response.json() as Promise<Reply>
  })

export function useDesk() {
  const [desk, setDesk] = useState<DeskSnapshot | null>(null)
  const [online, setOnline] = useState(true)
  useEffect(() => {
    const stream = new EventSource('/api/stream')
    stream.onmessage = (event: MessageEvent<string>) => {
      setDesk(JSON.parse(event.data) as DeskSnapshot)
      setOnline(true)
    }
    stream.onerror = () => setOnline(false)
    return () => stream.close()
  }, [])
  return { desk, online }
}
/** Re-renders every second for countdowns. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

export const MODEL: Record<ProviderId, string> = {
  claude: 'Claude',
  grok: 'Grok',
  openai: 'ChatGPT',
  gemini: 'Gemini',
  local: 'Local AI',
}
/** A model on this computer is called what it is, and changes its name when another one is chosen. */
export const nameOf = (
  provider: ProviderId,
  { settings }: Pick<DeskSnapshot, 'settings'>,
): string => (provider === 'local' ? modelName(settings.localModel) : MODEL[provider])
/** The colour of a model's name. */
export const TINT: Record<ProviderId, string> = {
  claude: 'text-claude',
  grok: 'text-grok',
  openai: 'text-openai',
  gemini: 'text-gemini',
  local: 'text-up',
}
export const STRATEGY: Record<StrategyId, string> = {
  scalp: 'Scalp',
  pullback: 'Pullback',
  runner: 'Runner',
  rebound: 'Rebound',
  reclaim: 'Reclaim',
  average: 'Average',
  breakout: 'Breakout',
  crash: 'Crash',
  swing: 'Swing',
  trend: 'Trend',
  range: 'Range',
  snapback: 'Snapback',
  fifty: 'Fifty',
  hold: 'Hold',
}
export const EXIT: Record<string, string> = {
  stop: 'Stop-loss',
  'take-profit': 'Take profit',
  trail: 'Trailing stop',
  time: 'Time limit',
  'stale-data': 'Lost price data',
  'usage-limit': 'All models asleep',
  manual: 'Closed by you',
  'kill-switch': 'Close everything',
  'daily-loss': 'Daily loss limit',
  shutdown: 'App closed',
  agent: 'Sold by an agent',
  strategy: 'Candle exit',
}

export const usd = (amount: number, digits = 2) =>
  amount.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
export const signed = (amount: number) =>
  `${amount > 0 ? '+' : amount < 0 ? '−' : ''}${usd(Math.abs(amount))}`
export const pct = (percent: number | null, digits = 1) =>
  percent === null
    ? 'unknown'
    : `${percent > 0 ? '+' : percent < 0 ? '−' : ''}${Math.abs(percent).toFixed(digits)}%`
export const share = (percent: number | null) =>
  percent === null ? 'unknown' : `${percent.toFixed(1)}%`
export const big = (amount: number) =>
  `$${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(amount)}`
export const price = (amount: number) =>
  `$${amount >= 1 ? amount.toFixed(2) : amount.toPrecision(3)}`
export const time = (timestamp: number) =>
  new Date(timestamp).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
export const when = (timestamp: number) =>
  new Date(timestamp).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
export function span(ms: number) {
  const minutes = Math.max(0, Math.ceil(ms / 60_000))
  return minutes >= 1440
    ? `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`
    : minutes >= 60
      ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
      : `${minutes}m`
}
export const tone = (change: number) =>
  change > 0 ? 'text-up' : change < 0 ? 'text-down' : 'text-soft'

const LOOK = {
  main: 'bg-violet text-on-fill hover:brightness-110',
  solid: 'bg-panel text-ink hover:brightness-110',
  plain: 'border border-line bg-well text-ink hover:border-ink',
  danger: 'border border-down text-down hover:bg-pink hover:text-on-fill',
}
export function Button({
  look = 'plain',
  className = '',
  ...props
}: ComponentProps<'button'> & { look?: keyof typeof LOOK }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex min-h-9 items-center justify-center gap-2 px-4 font-medium whitespace-nowrap transition ${LOOK[look]} ${className}`}
    />
  )
}
/** A name above a value. Side by side, all names and all values stand on one line, whatever their size. */
export const Stat = ({
  label,
  title,
  className = '',
  children,
}: {
  label: ReactNode
  title?: string
  className?: string
  children: ReactNode
}) => (
  <div className={`min-w-0 ${className}`} title={title}>
    <p className="text-[13px] leading-5 text-soft">{label}</p>
    <div className="stat-value flex items-baseline gap-2 font-semibold">{children}</div>
  </div>
)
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
    <section className={`glass flex min-h-0 min-w-0 flex-col rounded-2xl ${className}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 px-4 pt-3 pb-2">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {side && <div className="text-[13px] text-soft">{side}</div>}
      </header>
      {children}
    </section>
  )
}
export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="empty-state mx-4 mb-4 rounded-xl px-4 py-5 text-center text-soft">{children}</p>
)

/** Runs an action and shows its error next to the control that caused it. */
export function useAction() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      return true
    } catch (error) {
      setError((error as Error).message)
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
