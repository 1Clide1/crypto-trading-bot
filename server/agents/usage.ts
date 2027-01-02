import { modelName } from '../../shared/localModels.ts'
import type {
  ModelJob,
  ProviderId,
  ProviderUsage,
  Routing,
  Settings,
  UsageLevel,
} from '../../shared/types.ts'
import type { Reply } from './judges.ts'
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
  /** The limit that is used up. null: it is blocked for another reason. */
  usedUp: string | null
  failuresInRow: number
  samples: { at: number; pct: number; resetsAt: number }[]
  lastLatencyMs: number | null
  toldAt: number | null
  lastError: string | null
  lastCall: ProviderUsage['lastCall']
}

const PROVIDERS: ProviderId[] = ['claude', 'grok', 'openai', 'gemini', 'local']
const NAME: Record<ProviderId, string> = {
  ...{ claude: 'Claude', grok: 'Grok', openai: 'ChatGPT', gemini: 'Gemini', local: 'Local AI' },
}
const MIN = 60_000

export const midnightAfter = (now: number) => {
  const date = new Date(now)
  date.setHours(24, 0, 0, 0)
  return date.getTime()
}
const midnightBefore = (now: number) => {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** A used-up limit is shown as 100%, also when the provider only said no and gave no figure. */
function withUsedUp({ windows, usedUp, blockedUntil }: State): LimitWindow[] {
  if (!usedUp || !blockedUntil) return windows
  const isIt = ({ resetsAt }: LimitWindow) => Math.abs(resetsAt - blockedUntil) < MIN
  return windows.some(isIt)
    ? windows.map((limit) => (isIt(limit) ? { ...limit, usedPct: 100 } : limit))
    : [{ label: usedUp, usedPct: 100, resetsAt: blockedUntil }, ...windows]
}

/** Records every model call and decides which models the desk may use. */
export class UsageTracker {
  #states: Record<ProviderId, State>
  #store: Store
  constructor(store: Store) {
    this.#store = store
    const blank = (via: string): State => ({
      configured: false,
      via,
      windows: [],
      blockedUntil: null,
      blockedWhy: null,
      usedUp: null,
      failuresInRow: 0,
      samples: [],
      lastLatencyMs: null,
      toldAt: null,
      lastError: null,
      lastCall: null,
    })
    this.#states = {
      claude: blank('Claude Code sign-in'),
      grok: blank('Cursor sign-in'),
      openai: blank('Codex sign-in'),
      gemini: blank('Google AI Studio API key (free tier)'),
      local: blank('This computer'),
    }
  }
  isConfigured(provider: ProviderId) {
    return this.#states[provider].configured
  }
  setConfigured(provider: ProviderId, configured: boolean, error: string | null = null) {
    this.#states[provider].configured = configured
    this.#states[provider].lastError = error
  }
  /** Limits the provider itself reported. */
  reportWindows(provider: ProviderId, windows: LimitWindow[], now = Date.now()) {
    this.#states[provider].windows = windows
    this.#states[provider].toldAt = now
    this.#sample(provider, now)
  }
  /** The provider refused: out of quota, or it keeps failing, and then no limit is used up. */
  reportBlocked(
    provider: ProviderId,
    until: number,
    why: string,
    usedUp: string | null = 'plan limit',
  ) {
    this.#states[provider].usedUp = usedUp
    this.#states[provider].blockedUntil = until
    this.#states[provider].blockedWhy = why
  }
  record(
    provider: ProviderId,
    call: Pick<Reply, 'tokens' | 'tokensIn' | 'tokensOut' | 'costUsd'> & {
      latencyMs: number
      model?: string
      job?: ModelJob
      error?: string
    },
    now = Date.now(),
  ) {
    const state = this.#states[provider]
    this.#store.addCall({
      at: now,
      provider: provider,
      tokens: call.tokens,
      latencyMs: call.latencyMs,
      ok: !call.error,
      model: call.model ?? null,
      job: call.job ?? null,
      tokensIn: call.tokensIn ?? null,
      tokensOut: call.tokensOut ?? null,
      costUsd: call.costUsd ?? null,
    })
    // Nothing is traded on a comparison or a pick, so they must not stop the model that trades either.
    if (call.job === 'trial' || call.job === 'pick') return
    state.lastLatencyMs = call.latencyMs
    state.lastCall = {
      ...{ at: now, error: call.error ?? null },
      failures: call.error ? (state.lastCall?.failures ?? 0) + 1 : 0,
    }
    state.lastError = call.error ?? null
    state.failuresInRow = call.error ? state.failuresInRow + 1 : 0
    if (state.failuresInRow >= 3 && !(state.blockedUntil && state.blockedUntil > now)) {
      this.reportBlocked(provider, now + 10 * MIN, `failed 3 times in a row: ${call.error}`, null)
      state.failuresInRow = 0
    }
  }
  #sample(provider: ProviderId, now: number) {
    const tightest = this.#states[provider].windows.toSorted(
      (limit, nextLimit) => nextLimit.usedPct - limit.usedPct,
    )[0]
    if (!tightest) return
    const list = this.#states[provider].samples.filter(
      (sample) => sample.resetsAt === tightest.resetsAt && sample.at > now - 60 * MIN,
    )
    list.push({ at: now, pct: tightest.usedPct, resetsAt: tightest.resetsAt })
    this.#states[provider].samples = list
  }
  usage(provider: ProviderId, cfg: Settings, now = Date.now()): ProviderUsage {
    const state = this.#states[provider]
    state.windows = state.windows.filter((limit) => limit.resetsAt > now)
    if (state.blockedUntil && state.blockedUntil <= now) {
      state.blockedUntil = null
      state.blockedWhy = null
      state.usedUp = null
    }
    const calls = this.#store
      .calls(midnightBefore(now))
      .filter((call) => call.provider === provider)
    const tokens = calls.reduce((total, call) => total + call.tokens, 0)
    if (provider === 'grok' && state.configured) {
      // Cursor does not report how much of the plan is left, so this measures the user's own daily budget.
      state.windows = [
        {
          label: 'your daily budget',
          usedPct: (tokens / cfg.grokDailyTokenBudget) * 100,
          resetsAt: midnightAfter(now),
        },
      ]
      const last = state.samples.at(-1)
      if (!last || now - last.at > MIN) this.#sample(provider, now)
    }
    const windows = withUsedUp(state)
    const top = windows.toSorted((limit, nextLimit) => nextLimit.usedPct - limit.usedPct)[0] ?? null
    const pace = this.#pacePerMs(provider, now)
    const enabled = cfg.providers[provider]
    const level: UsageLevel = !(state.configured && enabled)
      ? 'off'
      : state.blockedUntil
        ? 'stop'
        : provider === 'local'
          ? 'ok'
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
      enabled,
      provider: provider,
      configured: state.configured,
      via: state.via,
      level,
      windows: windows.map((limit) => ({
        ...limit,
        usedPct: Math.round(limit.usedPct * 10) / 10,
      })),
      usedPct: top ? Math.round(top.usedPct * 10) / 10 : null,
      windowLabel: (state.usedUp ? null : state.blockedWhy) ?? top?.label ?? null,
      trouble: state.usedUp ? null : state.blockedWhy,
      resetsAt: state.blockedUntil ?? top?.resetsAt ?? null,
      projectedStopAt:
        projected !== null && top && projected < top.resetsAt ? Math.round(projected) : null,
      calls: calls.length,
      tokens,
      lastLatencyMs: state.lastLatencyMs,
      toldAt: state.toldAt,
      lastError: state.lastError,
      lastCall: state.lastCall,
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
  #pacePerMs(provider: ProviderId, now: number): number | null {
    const list = this.#states[provider].samples
    const first = list[0]
    const last = list.at(-1)
    if (!first || !last || last.at - first.at < 10 * MIN || last.pct <= first.pct) return null
    return (last.pct - first.pct) / (now - first.at)
  }
  all(cfg: Settings, now = Date.now()) {
    return PROVIDERS.map((provider) => this.usage(provider, cfg, now))
  }
  routing(cfg: Settings, now = Date.now()): Routing {
    return route(this.all(cfg, now), modelName(cfg.localModel))
  }
}

const clock = (timestamp: number) =>
  new Date(timestamp).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })

export function route(usage: ProviderUsage[], localName = NAME.local): Routing {
  const nameOf = (provider: ProviderId) => (provider === 'local' ? localName : NAME[provider])
  const on = usage.filter((usage) => usage.configured && usage.enabled)
  const active = on.filter((usage) => usage.level !== 'stop')
  // A model on this computer never runs out, so it says nothing about who has more left.
  const limited = active.filter(({ provider }) => provider !== 'local')
  const out = on.filter((usage) => usage.level === 'stop')
  const preferred =
    (limited.length ? limited : active).toSorted(
      (usage, nextUsage) => (usage.usedPct ?? 50) - (nextUsage.usedPct ?? 50),
    )[0]?.provider ?? null
  const reset = (usage: ProviderUsage) =>
    `${nameOf(usage.provider)} is unavailable${usage.resetsAt ? ` until ${clock(usage.resetsAt)}` : ''} (${usage.usedPct !== null && usage.usedPct >= 75 ? `${Math.round(usage.usedPct)}% of ${usage.windowLabel} used` : usage.windowLabel})`
  const alone = active[0] && nameOf(active[0].provider)
  const clouds = active.filter(({ provider }) => provider !== 'local')
  const names = active.map(({ provider }) => nameOf(provider))
  const most = clouds.length > 1 && preferred ? ` ${nameOf(preferred)} has more usage left.` : ''
  const both = `Using ${names.slice(0, -1).join(', ')} and ${names.at(-1)}.${most}`
  const other = usage.find(
    ({ provider }) => provider !== active[0]?.provider && provider !== 'local',
  )
  const detail = !on.length
    ? 'No model is connected yet.'
    : !alone
      ? `${out.map(reset).join('. ')}. Trading stops until then.`
      : out.length
        ? `${active.length === 1 ? `Using ${alone} alone.` : both} ${out.map(reset).join('. ')}.`
        : active.length === 1
          ? `Using ${alone} alone.${other ? ` ${nameOf(other.provider)} is ${other.enabled ? 'not connected' : 'switched off'}.` : ''}`
          : both
  return { active: active.map((usage) => usage.provider), preferred, detail }
}
