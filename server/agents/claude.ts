import { execFile, spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { tmpdir } from 'node:os'
import { ANSWER_SCHEMA } from './judges.ts'
import type { Ask, Reply } from './judges.ts'
import type { LimitWindow, UsageTracker } from './usage.ts'

const LABEL: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'weekly limit' }
const cleanEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE(CODE|_CODE)/.test(k)))

/** null when the text is not a JSON object. */
function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function claudeSignedIn(): Promise<{ ok: boolean; error: string | null }> {
  return new Promise((resolve) =>
    execFile(
      'claude',
      ['auth', 'status'],
      { env: cleanEnv(), timeout: 15_000, windowsHide: true },
      (e, out) => {
        if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT')
          return resolve({ ok: false, error: 'Claude Code is not installed.' })
        resolve(
          parseJson(out)?.['loggedIn'] === true
            ? { ok: true, error: null }
            : { ok: false, error: 'Not signed in. Run "claude" once in a terminal and sign in.' },
        )
      },
    ),
  )
}

interface LimitInfo {
  status?: string
  resetsAt?: number
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }>
}
export function readLimits(
  info: LimitInfo,
  now = Date.now(),
): { windows: LimitWindow[]; blockedUntil: number | null } {
  const windows = Object.entries(info.unifiedWindows ?? {}).flatMap(([k, w]) =>
    typeof w.utilization === 'number' && typeof w.resetsAt === 'number'
      ? [
          {
            label: LABEL[k] ?? k.replaceAll('_', ' '),
            usedPct: w.utilization * 100,
            resetsAt: w.resetsAt * 1000,
          },
        ]
      : [],
  )
  return {
    windows,
    blockedUntil:
      info.status === 'rejected'
        ? info.resetsAt
          ? info.resetsAt * 1000
          : now + 30 * 60_000
        : null,
  }
}

interface Message {
  type?: string
  subtype?: string
  is_error?: boolean
  result?: string
  rate_limit_info?: LimitInfo
  structured_output?: unknown
  usage?: Record<string, number | undefined>
  modelUsage?: Record<string, unknown>
}

/**
 * One Claude Code process kept running, because starting it takes longer than the answer.
 * Its memory is cleared after every coin so no judgment can lean on an earlier one.
 */
class WarmClaude {
  busy = false
  dead = false
  uses = 0
  lastUsed = Date.now()
  #p: ChildProcessWithoutNullStreams
  #buf = ''
  #err = ''
  #onMessage: ((m: Message) => void) | null = null
  #onDeath: ((e: Error) => void) | null = null

  constructor(model: string, system: string) {
    this.#p = spawn(
      'claude',
      [
        '-p',
        '--model',
        model,
        '--effort',
        'low',
        '--tools',
        '',
        '--strict-mcp-config',
        '--no-chrome',
        '--setting-sources',
        '',
        '--no-session-persistence',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--system-prompt',
        system,
        '--json-schema',
        JSON.stringify(ANSWER_SCHEMA),
      ],
      { cwd: tmpdir(), env: cleanEnv(), windowsHide: true },
    )
    this.#p.stdout.setEncoding('utf8').on('data', (d: string) => {
      const lines = (this.#buf + d).split('\n')
      this.#buf = lines.pop() ?? ''
      for (const line of lines) {
        const message = parseJson(line)
        if (message) this.#onMessage?.(message)
      }
    })
    this.#p.stderr.setEncoding('utf8').on('data', (d: string) => {
      this.#err = (this.#err + d).slice(-500)
    })
    this.#p.stdin.on('error', () => {})
    this.#p.on('error', (e) => this.#die(e))
    this.#p.on('close', (code) =>
      this.#die(new Error(this.#err.trim() || `Claude stopped (exit ${code})`)),
    )
  }
  #die(e: Error) {
    this.dead = true
    this.#onDeath?.(e)
  }
  kill() {
    this.dead = true
    this.#p.kill()
  }

  /** Sends one message and waits for its result. */
  #send(content: string, timeoutMs: number, seen: (m: Message) => void): Promise<Message> {
    return new Promise((resolve, reject) => {
      const done = (f: () => void) => {
        clearTimeout(timer)
        this.#onMessage = this.#onDeath = null
        f()
      }
      const timer = setTimeout(() => {
        this.kill()
        done(() => reject(new Error(`no answer within ${timeoutMs / 1000}s`)))
      }, timeoutMs)
      this.#onMessage = (m) => {
        seen(m)
        if (m.type === 'result') done(() => resolve(m))
      }
      this.#onDeath = (e) => done(() => reject(e))
      this.#p.stdin.write(
        JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n',
      )
    })
  }
  async ask(prompt: string, timeoutMs: number, seen: (m: Message) => void): Promise<Message> {
    try {
      return await this.#send(prompt, timeoutMs, seen)
    } finally {
      this.uses++
      this.lastUsed = Date.now()
      // Replaced rather than reused if its memory cannot be cleared.
      if (this.dead || this.uses >= 60) {
        this.kill()
        this.busy = false
      } else
        void this.#send('/clear', 5000, () => {})
          .then(
            (r) => {
              if (r.is_error) this.kill()
            },
            () => this.kill(),
          )
          .finally(() => {
            this.busy = false
          })
    }
  }
}

const pool = new Map<string, WarmClaude[]>()
const IDLE_MS = 5 * 60_000
setInterval(() => {
  for (const [key, list] of pool) {
    for (const w of list) if (!w.busy && Date.now() - w.lastUsed > IDLE_MS) w.kill()
    const live = list.filter((w) => !w.dead)
    if (live.length) pool.set(key, live)
    else pool.delete(key)
  }
}, 60_000).unref()

function take(model: string, system: string): WarmClaude {
  const key = `${model}\n${system}`
  const list = (pool.get(key) ?? []).filter((w) => !w.dead)
  const idle = list.find((x) => !x.busy)
  const w = idle ?? new WarmClaude(model, system)
  w.busy = true
  pool.set(key, idle ? list : [...list, w])
  return w
}
export function closeClaude() {
  for (const list of pool.values()) for (const w of list) w.kill()
  pool.clear()
}

export async function askClaude(a: Ask, usage: UsageTracker): Promise<Reply> {
  const m = await take(a.model, a.system).ask(a.prompt, a.timeoutMs, (x) => {
    if (x.type !== 'rate_limit_event') return
    const l = readLimits(x.rate_limit_info ?? {})
    if (l.windows.length) usage.reportWindows('claude', l.windows)
    if (l.blockedUntil) usage.reportBlocked('claude', l.blockedUntil, 'usage limit reached')
  })
  if (!m.structured_output)
    throw new Error((m.result ?? m.subtype ?? 'no result from Claude').slice(0, 240))
  const n = (k: string) => m.usage?.[k] ?? 0
  return {
    value: m.structured_output,
    model: Object.keys(m.modelUsage ?? {}).at(-1) ?? a.model,
    tokens:
      n('input_tokens') +
      n('cache_creation_input_tokens') +
      n('cache_read_input_tokens') +
      n('output_tokens'),
  }
}
