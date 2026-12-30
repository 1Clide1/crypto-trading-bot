/** Timeouts, 429 handling, and per-host pacing. No retry storms. */

export const DEFAULT_TIMEOUT_MS = 8_000

type HostState = {
  chain: Promise<void>
  nextAt: number
}

const hosts = new Map<string, HostState>()

function hostState(host: string): HostState {
  let s = hosts.get(host)
  if (!s) {
    s = { chain: Promise.resolve(), nextAt: 0 }
    hosts.set(host, s)
  }
  return s
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(signal?.reason ?? new Error('aborted'))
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

function retryAfterMs(res: Response): number {
  const raw = res.headers.get('retry-after')
  if (raw) {
    const sec = Number(raw)
    if (Number.isFinite(sec) && sec >= 0) return Math.min(30_000, Math.max(1_000, sec * 1000))
    const when = Date.parse(raw)
    if (Number.isFinite(when)) return Math.min(30_000, Math.max(1_000, when - Date.now()))
  }
  return 5_000
}

export type FetchJsonOpts = {
  signal?: AbortSignal
  timeoutMs?: number
  /** Minimum gap between requests to this host. */
  minIntervalMs?: number
  /** At most one retry, and only on 429. */
  retry429?: boolean
}

export async function fetchJson(url: string, opts: FetchJsonOpts = {}): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const host = new URL(url).host
  const state = hostState(host)
  const minIntervalMs = opts.minIntervalMs ?? 0

  const run = async (): Promise<unknown> => {
    const wait = state.nextAt - Date.now()
    if (wait > 0) await sleep(wait, opts.signal)

    const attempt = async (): Promise<Response> => {
      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
      return fetch(url, { signal, headers: { Accept: 'application/json' } })
    }

    let res = await attempt()
    state.nextAt = Date.now() + minIntervalMs

    if (res.status === 429 && opts.retry429 !== false) {
      const delay = retryAfterMs(res)
      await sleep(delay, opts.signal)
      res = await attempt()
      state.nextAt = Date.now() + minIntervalMs
    }

    if (res.status === 429) {
      throw new Error(`HTTP 429 from ${host}`)
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`)
    }
    return res.json() as Promise<unknown>
  }

  const pending = state.chain.then(run, run)
  state.chain = pending.then(() => undefined, () => undefined)
  return pending
}

export function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

export function bool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}
