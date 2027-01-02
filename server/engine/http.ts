/** Timeouts, 429 handling, and per-host pacing. Price calls skip the list queue. */

export const DEFAULT_TIMEOUT_MS = 8_000

/** high: someone waits for it. low: when nothing else is waiting, and at least every second turn. */
type Priority = 'high' | 'normal' | 'low'
/** What a source allows from the whole app together, with a little room for urgent questions. */
const HOST_SPACING_MS: Record<string, number> = { 'api.geckoterminal.com': 7_000 }
const MOST_PASSED_OVER = 1
/** What a source allows changes, and it does not say how much. So the pace follows its answers. */
const SLOWER = 1.5
const FASTER = 0.97
const SLOWEST = 4
/** How much slower than usual to ask next. 1: the usual pace. */
export const paceAfter = (pace: number, isRefused: boolean): number =>
  isRefused ? Math.min(SLOWEST, pace * SLOWER) : Math.max(1, pace * FASTER)
const LONGEST_BACK_OFF_MS = 60_000

type Job = {
  priority: Exclude<Priority, 'high'>
  run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

type HostState = {
  normal: Job[]
  low: Job[]
  refusals: number
  /** How many turns quiet work has waited for others. */
  passedOver: number
  pumping: boolean
  nextAt: number
  pace: number
}

const hosts = new Map<string, HostState>()

/** Told each time a source refuses because it was asked too often, and when it is asked again. */
export const onLimit: { tell: (host: string, askAgainAt: number) => void } = { tell: () => {} }

function hostState(host: string): HostState {
  const existing = hosts.get(host)
  if (existing) return existing
  const created: HostState = {
    ...{ normal: [], low: [], refusals: 0, passedOver: 0, pumping: false, nextAt: 0, pace: 1 },
  }
  hosts.set(host, created)
  return created
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

function retryAfterMs(response: Response): number {
  const raw = response.headers.get('retry-after')
  if (raw) {
    const seconds = Number(raw)
    if (Number.isFinite(seconds) && seconds >= 0)
      return Math.min(30_000, Math.max(1_000, seconds * 1000))
    const when = Date.parse(raw)
    if (Number.isFinite(when)) return Math.min(30_000, Math.max(1_000, when - Date.now()))
  }
  return 5_000
}

/** An error in words for the person at the screen. */
export const inPlainWords = (message: string): string =>
  /^HTTP 429\b/.test(message)
    ? 'The price source is busy. Try again in a few seconds.'
    : /^HTTP \d+ from/.test(message)
      ? 'The price source did not answer. Try again in a moment.'
      : message

export type FetchJsonOpts = {
  signal?: AbortSignal
  timeoutMs?: number
  minIntervalMs?: number
  retry429?: boolean
  priority?: Priority
}

async function execute(url: string, opts: FetchJsonOpts, state: HostState): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const { host } = new URL(url)
  const spacingMs = (HOST_SPACING_MS[host] ?? 0) * state.pace
  const minIntervalMs = Math.max(opts.minIntervalMs ?? 0, spacingMs)
  const usualMs = Math.max(opts.minIntervalMs ?? 0, HOST_SPACING_MS[host] ?? 0)
  // Urgent requests never wait: not for pacing, and not for another request to finish.
  const wait = opts.priority === 'high' ? 0 : state.nextAt - Date.now()
  if (wait > 0) await sleep(wait, opts.signal)

  const attempt = async (): Promise<Response> => {
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
    return fetch(url, { signal, headers: { Accept: 'application/json' } })
  }

  const response = await attempt()
  if (response.status === 429) {
    // An urgent question did not wait its turn, so its refusal says little about the others.
    if (opts.priority === 'high') throw new Error(`HTTP 429 from ${host}`)
    // Some sources say "at once" and then refuse again, so each refusal in a row waits longer.
    const backOffMs = Math.min(
      LONGEST_BACK_OFF_MS,
      Math.max(usualMs, retryAfterMs(response)) * 2 ** state.refusals,
    )
    state.refusals++
    state.pace = paceAfter(state.pace, true)
    state.nextAt = Date.now() + backOffMs
    onLimit.tell(host, state.nextAt)
    throw new Error(`HTTP 429 from ${host}`)
  }
  state.refusals = 0
  state.pace = paceAfter(state.pace, false)
  state.nextAt = Date.now() + minIntervalMs
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`)
  }
  return response.json() as Promise<unknown>
}

async function pump(host: string): Promise<void> {
  const state = hostState(host)
  if (state.pumping) return
  state.pumping = true
  const next = async (): Promise<void> => {
    const isQuietTurn = state.passedOver >= MOST_PASSED_OVER && state.low.length > 0
    const job = isQuietTurn ? state.low.shift() : (state.normal.shift() ?? state.low.shift())
    state.passedOver = job?.priority === 'low' || !state.low.length ? 0 : state.passedOver + 1
    if (!job) {
      state.pumping = false
      return
    }
    try {
      job.resolve(await job.run())
    } catch (error) {
      job.reject(error)
    }
    await next()
  }
  await next()
}

export function fetchJson(url: string, opts: FetchJsonOpts = {}): Promise<unknown> {
  const host = new URL(url).host
  const state = hostState(host)
  const { priority = 'normal' } = opts
  if (priority === 'high') return execute(url, opts, state)
  return new Promise((resolve, reject) => {
    const job: Job = {
      priority,
      run: () => execute(url, opts, state),
      resolve,
      reject,
    }
    state[priority].push(job)
    void pump(host)
  })
}

export function resetHttpForTests(): void {
  hosts.clear()
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
