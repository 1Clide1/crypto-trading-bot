import { execFile, spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { tmpdir } from 'node:os'
import { ANSWER_SCHEMA } from './judges.ts'
import type { Ask, Reply } from './judges.ts'
import type { LimitWindow, UsageTracker } from './usage.ts'

const LABEL: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'weekly limit' }
const cleanEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([variable]) => !/^CLAUDE(CODE|_CODE)/.test(variable)),
  )

/** null when the text is not a JSON object. */
function parseJson(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null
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
      (error, out) => {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT')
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
  const windows = Object.entries(info.unifiedWindows ?? {}).flatMap(([windowId, window]) =>
    typeof window.utilization === 'number' && typeof window.resetsAt === 'number'
      ? [
          {
            label: LABEL[windowId] ?? windowId.replaceAll('_', ' '),
            usedPct: window.utilization * 100,
            resetsAt: window.resetsAt * 1000,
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
  /** Of this question only, because the memory is cleared after each. */
  total_cost_usd?: number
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
  #process: ChildProcessWithoutNullStreams
  #buf = ''
  #err = ''
  #onMessage: ((message: Message) => void) | null = null
  #onDeath: ((error: Error) => void) | null = null

  constructor(model: string, system: string, schema: object) {
    this.#process = spawn(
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
        JSON.stringify(schema),
      ],
      { cwd: tmpdir(), env: cleanEnv(), windowsHide: true },
    )
    this.#process.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (this.#buf + chunk).split('\n')
      this.#buf = lines.pop() ?? ''
      for (const line of lines) {
        const message = parseJson(line)
        if (message) this.#onMessage?.(message)
      }
    })
    this.#process.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.#err = (this.#err + chunk).slice(-500)
    })
    this.#process.stdin.on('error', () => {})
    this.#process.on('error', (error) => this.#die(error))
    this.#process.on('close', (code) =>
      this.#die(new Error(this.#err.trim() || `Claude stopped (exit ${code})`)),
    )
  }
  #die(error: Error) {
    this.dead = true
    this.#onDeath?.(error)
  }
  kill() {
    this.dead = true
    this.#process.kill()
  }

  /** Sends one message and waits for its result. */
  #send(content: string, timeoutMs: number, seen: (message: Message) => void): Promise<Message> {
    return new Promise((resolve, reject) => {
      const done = (settle: () => void) => {
        clearTimeout(timer)
        this.#onMessage = this.#onDeath = null
        settle()
      }
      const timer = setTimeout(() => {
        this.kill()
        done(() => reject(new Error(`no answer within ${timeoutMs / 1000}s`)))
      }, timeoutMs)
      this.#onMessage = (message) => {
        seen(message)
        if (message.type === 'result') done(() => resolve(message))
      }
      this.#onDeath = (error) => done(() => reject(error))
      this.#process.stdin.write(
        JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n',
      )
    })
  }
  async ask(prompt: string, timeoutMs: number, seen: (message: Message) => void): Promise<Message> {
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
            (message) => {
              if (message.is_error) this.kill()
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
    for (const worker of list)
      if (!worker.busy && Date.now() - worker.lastUsed > IDLE_MS) worker.kill()
    const live = list.filter((worker) => !worker.dead)
    if (live.length) pool.set(key, live)
    else pool.delete(key)
  }
}, 60_000).unref()

function take(model: string, system: string, schema: object): WarmClaude {
  const key = `${model}\n${system}\n${JSON.stringify(schema)}`
  const list = (pool.get(key) ?? []).filter((worker) => !worker.dead)
  const idle = list.find((worker) => !worker.busy)
  const worker = idle ?? new WarmClaude(model, system, schema)
  worker.busy = true
  pool.set(key, idle ? list : [...list, worker])
  return worker
}
/** Starts a process ahead of time, so the first coin does not wait for it. */
export function prepareClaude(model: string, system: string) {
  take(model, system, ANSWER_SCHEMA).busy = false
}
export function closeClaude() {
  for (const list of pool.values()) for (const worker of list) worker.kill()
  pool.clear()
}

export async function askClaude(request: Ask, usage: UsageTracker): Promise<Reply> {
  const message = await take(request.model, request.system, request.schema).ask(
    request.prompt,
    request.timeoutMs,
    (message) => {
      if (message.type !== 'rate_limit_event') return
      const limits = readLimits(message.rate_limit_info ?? {})
      if (limits.windows.length) usage.reportWindows('claude', limits.windows)
      if (limits.blockedUntil)
        usage.reportBlocked('claude', limits.blockedUntil, 'usage limit reached')
    },
  )
  if (!message.structured_output)
    throw new Error((message.result ?? message.subtype ?? 'no result from Claude').slice(0, 240))
  const tokenCount = (field: string) => message.usage?.[field] ?? 0
  const tokensIn =
    tokenCount('input_tokens') +
    tokenCount('cache_creation_input_tokens') +
    tokenCount('cache_read_input_tokens')
  const tokensOut = tokenCount('output_tokens')
  return {
    value: message.structured_output,
    model: Object.keys(message.modelUsage ?? {}).at(-1) ?? request.model,
    tokens: tokensIn + tokensOut,
    tokensIn,
    tokensOut,
    ...(message.total_cost_usd === undefined ? {} : { costUsd: message.total_cost_usd }),
  }
}
