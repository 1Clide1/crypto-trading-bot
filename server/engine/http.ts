/** Timeouts, 429 handling, and per-host pacing. Price calls skip the list queue. */

export const DEFAULT_TIMEOUT_MS = 8_000

type Priority = 'high' | 'normal'

type Job = {
  priority: Priority
  run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

type HostState = {
  high: Job[]
  normal: Job[]
  pumping: boolean
  nextAt: number
}

const hosts = new Map<string, HostState>()

function hostState(host: string): HostState {
  const existing = hosts.get(host)
  if (existing) return existing
  const created: HostState = { high: [], normal: [], pumping: false, nextAt: 0 }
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

export type FetchJsonOpts = {
  signal?: AbortSignal
  timeoutMs?: number
  minIntervalMs?: number
  retry429?: boolean
  priority?: Priority
}

async function execute(url: string, opts: FetchJsonOpts, state: HostState): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const minIntervalMs = opts.minIntervalMs ?? 0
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
    state.nextAt = Date.now() + retryAfterMs(response)
    throw new Error(`HTTP 429 from ${new URL(url).host}`)
  }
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
    const job = state.high.shift() ?? state.normal.shift()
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
  if (opts.priority === 'high') return execute(url, opts, state)
  return new Promise((resolve, reject) => {
    const job: Job = {
      priority: opts.priority ?? 'normal',
      run: () => execute(url, opts, state),
      resolve,
      reject,
    }
    if (job.priority === 'high') state.high.push(job)
    else state.normal.push(job)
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
