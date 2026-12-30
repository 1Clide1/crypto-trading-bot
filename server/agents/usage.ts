import type {
  ProviderId,
  ProviderUsage,
  Routing,
  Settings,
  UsageLevel,
} from '../../shared/types.ts'
import type { Store } from '../store.ts'

export interface LimitWindow {
  label: string
  usedPct: number
  resetsAt: number
}

interface State {
  configured: boolean
  via: string
  windows: LimitWindow[]
  blockedUntil: number | null
  blockedWhy: string | null
  failuresInRow: number
  samples: { at: number; pct: number; resetsAt: number }[]
  lastLatencyMs: number | null
  lastError: string | null
}

const PROVIDERS: ProviderId[] = ['claude', 'grok']
const NAME: Record<ProviderId, string> = { claude: 'Claude', grok: 'Grok' }
const MIN = 60_000

export const midnightAfter = (now: number) => {
  const d = new Date(now)
  d.setHours(24, 0, 0, 0)
  return d.getTime()
}
const midnightBefore = (now: number) => {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Records every model call and decides which models the desk may use. */
export class UsageTracker {
  #s: Record<ProviderId, State>
  #store: Store
  constructor(store: Store) {
    this.#store = store
    const blank = (via: string): State => ({
      configured: false,
      via,
      windows: [],
      blockedUntil: null,
      blockedWhy: null,
      failuresInRow: 0,
      samples: [],
      lastLatencyMs: null,
      lastError: null,
    })
    this.#s = { claude: blank('Claude Code sign-in'), grok: blank('Cursor sign-in') }
  }
  setConfigured(p: ProviderId, configured: boolean, error: string | null = null) {
    this.#s[p].configured = configured
    this.#s[p].lastError = error
  }
  /** Limits the provider itself reported. */
  reportWindows(p: ProviderId, windows: LimitWindow[], now = Date.now()) {
    this.#s[p].windows = windows
    this.#sample(p, now)
  }
  /** The provider refused: out of quota. */
  reportBlocked(p: ProviderId, until: number, why: string) {
    this.#s[p].blockedUntil = until
    this.#s[p].blockedWhy = why
  }
  record(
    p: ProviderId,
    c: { tokens: number; latencyMs: number; error?: string },
    now = Date.now(),
  ) {
    const s = this.#s[p]
    s.lastLatencyMs = c.latencyMs
    s.lastError = c.error ?? null
    s.failuresInRow = c.error ? s.failuresInRow + 1 : 0
    this.#store.addCall({
      at: now,
      provider: p,
      tokens: c.tokens,
      latencyMs: c.latencyMs,
      ok: !c.error,
    })
    if (s.failuresInRow >= 3 && !(s.blockedUntil && s.blockedUntil > now)) {
      this.reportBlocked(p, now + 10 * MIN, `failed 3 times in a row: ${c.error}`)
      s.failuresInRow = 0
    }
  }
  #sample(p: ProviderId, now: number) {
    const w = this.#s[p].windows.toSorted((a, b) => b.usedPct - a.usedPct)[0]
    if (!w) return
    const list = this.#s[p].samples.filter(
      (x) => x.resetsAt === w.resetsAt && x.at > now - 60 * MIN,
    )
    list.push({ at: now, pct: w.usedPct, resetsAt: w.resetsAt })
    this.#s[p].samples = list
  }
  usage(p: ProviderId, cfg: Settings, now = Date.now()): ProviderUsage {
    const s = this.#s[p]
    s.windows = s.windows.filter((w) => w.resetsAt > now)
    if (s.blockedUntil && s.blockedUntil <= now) {
      s.blockedUntil = null
      s.blockedWhy = null
    }
    const calls = this.#store.calls(midnightBefore(now)).filter((c) => c.provider === p)
    const tokens = calls.reduce((n, c) => n + c.tokens, 0)
    if (p === 'grok' && s.configured) {
      // Cursor does not report how much of the plan is left, so this measures the user's own daily budget.
      s.windows = [
        {
          label: 'your daily budget',
          usedPct: (tokens / cfg.grokDailyTokenBudget) * 100,
          resetsAt: midnightAfter(now),
        },
      ]
      const last = s.samples.at(-1)
      if (!last || now - last.at > MIN) this.#sample(p, now)
    }
    const top = s.windows.toSorted((a, b) => b.usedPct - a.usedPct)[0] ?? null
    const pace = this.#pacePerMs(p, now)
    const level: UsageLevel = !s.configured
      ? 'off'
      : s.blockedUntil
        ? 'stop'
        : top === null
          ? 'unknown'
          : top.usedPct >= cfg.usageStopPct
            ? 'stop'
            : top.usedPct >= cfg.usageWarnPct
              ? 'warn'
              : 'ok'
    const room = top ? Math.max(0, cfg.usageStopPct - top.usedPct) : null
    const projected = pace && room !== null ? now + room / pace : null
    return {
      provider: p,
      configured: s.configured,
      via: s.via,
      level,
      windows: s.windows.map((w) => ({ ...w, usedPct: Math.round(w.usedPct * 10) / 10 })),
      usedPct: top ? Math.round(top.usedPct * 10) / 10 : null,
      windowLabel: s.blockedWhy ?? top?.label ?? null,
      resetsAt: s.blockedUntil ?? top?.resetsAt ?? null,
      projectedStopAt:
        projected !== null && top && projected < top.resetsAt ? Math.round(projected) : null,
      calls: calls.length,
      tokens,
      lastLatencyMs: s.lastLatencyMs,
      lastError: s.lastError,
      sustainableSeats:
        pace && room !== null && top
          ? Math.min(
              5,
              Math.floor(
                (Math.max(1, cfg.agentsPerProvider) * room) / (pace * (top.resetsAt - now)),
              ),
            )
          : null,
    }
  }
  /** Percent per ms over the last hour. Needs 10 minutes of samples, otherwise unknown. */
  #pacePerMs(p: ProviderId, now: number): number | null {
    const list = this.#s[p].samples
    const first = list[0]
    const last = list.at(-1)
    if (!first || !last || last.at - first.at < 10 * MIN || last.pct <= first.pct) return null
    return (last.pct - first.pct) / (now - first.at)
  }
  all(cfg: Settings, now = Date.now()) {
    return PROVIDERS.map((p) => this.usage(p, cfg, now))
  }
  routing(cfg: Settings, now = Date.now()): Routing {
    return route(this.all(cfg, now))
  }
}

const clock = (t: number) =>
  new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })

export function route(usage: ProviderUsage[]): Routing {
  const on = usage.filter((u) => u.configured)
  const active = on.filter((u) => u.level !== 'stop')
  const out = on.filter((u) => u.level === 'stop')
  const preferred =
    active.toSorted((a, b) => (a.usedPct ?? 50) - (b.usedPct ?? 50))[0]?.provider ?? null
  const reset = (u: ProviderUsage) =>
    `${NAME[u.provider]} is unavailable${u.resetsAt ? ` until ${clock(u.resetsAt)}` : ''} (${u.usedPct !== null && u.usedPct >= 75 ? `${Math.round(u.usedPct)}% of ${u.windowLabel} used` : u.windowLabel})`
  const alone = active[0] && NAME[active[0].provider]
  const both = preferred ? `Using both. ${NAME[preferred]} has more usage left.` : ''
  const other = active[0]?.provider === 'claude' ? NAME.grok : NAME.claude
  const detail = !on.length
    ? 'No model is connected yet.'
    : !alone
      ? `${out.map(reset).join('. ')}. Trading stops until then.`
      : out.length
        ? `Using ${alone} alone. ${out.map(reset).join('. ')}.`
        : active.length === 1
          ? `Using ${alone} alone. ${other} is not connected.`
          : both
  return { active: active.map((u) => u.provider), preferred, detail }
}
