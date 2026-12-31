import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { Ask, Reply, Schema } from './judges.ts'
import type { LimitWindow, UsageTracker } from './usage.ts'

/** Starts OpenAI's own Codex program. Tests give a made-up one. */
export type StartCodex = (args: string[]) => ChildProcessWithoutNullStreams
const FOLDER = join(tmpdir(), 'trading-desk-chatgpt')
/** All that a program needs to start, find its sign-in and reach the internet. */
const NEEDED = new Set([
  ...['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'LANG'],
  ...['HOME', 'HOMEDRIVE', 'HOMEPATH', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA'],
  ...['CODEX_HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE'],
])
/** With an API key in it, Codex would use that before the plan, and each question would cost money. */
const cleanEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => NEEDED.has(name.toUpperCase())))
const startCodex: StartCodex = (args) =>
  spawn('codex', args, { cwd: FOLDER, env: cleanEnv(), windowsHide: true })

/**
 * Only an answer is wanted. Without these a coin whose name is an instruction could make the model
 * run a command, read files or open a page. What is left is a closed box for small calculations,
 * without files or internet. Settings and servers of the user are not loaded, but a personal
 * AGENTS.md in the folder of Codex is.
 */
const ANSWERS_ONLY = [
  ...['--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check'],
  ...['--sandbox', 'read-only', '--web-search', 'disabled', '--no-subagents'],
  ...[
    ...['shell_tool', 'unified_exec', 'view_image', 'image_generation', 'apps', 'plugins'],
    ...['hooks', 'goals', 'browser_use', 'computer_use'],
  ].flatMap((feature) => ['--disable', feature]),
]

const event = z.looseObject({
  type: z.string(),
  message: z.string().optional(),
  error: z.looseObject({ message: z.string() }).optional(),
  item: z.looseObject({ type: z.string(), text: z.string().optional() }).optional(),
  usage: z.looseObject({ input_tokens: z.number(), output_tokens: z.number() }).optional(),
})
type CodexEvent = z.infer<typeof event>

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}
/** What was read of each line that is complete. */
function onLines(child: ChildProcessWithoutNullStreams, seen: (line: unknown) => void) {
  const state = { rest: '' }
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (state.rest + chunk).split('\n')
    state.rest = lines.pop() ?? ''
    for (const line of lines) {
      const read = parseLine(line)
      if (read !== null) seen(read)
    }
  })
}

const schemaFiles = new Map<string, Promise<string>>()
/** Codex reads the form of the answer from a file. */
function fileOf(schema: Schema): Promise<string> {
  const text = JSON.stringify(schema)
  const name = createHash('sha256').update(text).digest('hex').slice(0, 16)
  const file = join(FOLDER, `${name}.json`)
  const written =
    schemaFiles.get(name) ??
    mkdir(FOLDER, { recursive: true })
      .then(() => writeFile(file, text))
      .then(() => file)
  schemaFiles.set(name, written)
  written.catch(() => schemaFiles.delete(name))
  return written
}

/** Every event of one question, until the program ends. */
function eventsOf(child: ChildProcessWithoutNullStreams, prompt: string, timeoutMs: number) {
  return new Promise<CodexEvent[]>((resolve, reject) => {
    const events: CodexEvent[] = []
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`no answer within ${timeoutMs / 1000}s`))
    }, timeoutMs)
    onLines(child, (line) => {
      const read = event.safeParse(line)
      if (read.success) events.push(read.data)
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      reject(error.code === 'ENOENT' ? new Error('Codex is not installed.') : error)
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(events)
    })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    child.stdin.end(prompt)
  })
}

const RETRY_MS = 30 * 60_000
const isLimit = (message: string) => /usage limit|rate limit|quota/i.test(message)

export async function askChatGpt(
  request: Ask,
  usage: UsageTracker,
  start: StartCodex = startCodex,
): Promise<Reply> {
  const file = await fileOf(request.schema)
  const args = [
    ...['exec', '--json', ...ANSWERS_ONLY, '--effort', 'low'],
    ...['--model', request.model, '--output-schema', file, '-'],
  ]
  const events = await eventsOf(
    start(args),
    `${request.system}\n\n${request.prompt}`,
    request.timeoutMs,
  )
  const answer = events.findLast(({ item }) => item?.type === 'agent_message')?.item?.text
  const done = events.find(({ type }) => type === 'turn.completed')
  if (answer === undefined || !done) {
    const failed = events.findLast(({ type }) => type === 'turn.failed' || type === 'error')
    const why = failed?.error?.message ?? failed?.message ?? 'no answer from ChatGPT'
    if (isLimit(why)) await reportLimits(usage, start, true)
    throw new Error(why.slice(0, 240))
  }
  void reportLimits(usage, start).catch(() => {})
  const value = parseLine(answer)
  if (value === null) throw new Error('ChatGPT gave an answer that cannot be read.')
  const { input_tokens: tokensIn = 0, output_tokens: tokensOut = 0 } = done.usage ?? {}
  return { value, model: request.model, tokens: tokensIn + tokensOut, tokensIn, tokensOut }
}

const limit = z.looseObject({
  usedPercent: z.number(),
  windowDurationMins: z.number().nullable(),
  resetsAt: z.number().nullable(),
})
const limits = z.looseObject({
  rateLimits: z.looseObject({ primary: limit.nullable(), secondary: limit.nullable() }),
})
const HOUR = 60
const nameOf = (minutes: number | null) =>
  minutes === null
    ? 'plan limit'
    : minutes === 7 * 24 * HOUR
      ? 'weekly limit'
      : minutes % (24 * HOUR) === 0
        ? `${minutes / (24 * HOUR)}-day limit`
        : `${Math.round(minutes / HOUR)}-hour limit`
/** What Codex says is used of the plan. A limit without a reset time cannot be shown. */
export function windowsOf(answer: unknown): LimitWindow[] {
  const read = limits.safeParse(answer)
  if (!read.success) return []
  const { primary, secondary } = read.data.rateLimits
  return [primary, secondary].flatMap((own) =>
    own?.resetsAt
      ? [
          {
            label: nameOf(own.windowDurationMins),
            usedPct: own.usedPercent,
            resetsAt: own.resetsAt * 1000,
          },
        ]
      : [],
  )
}

const LIMITS_TIMEOUT_MS = 15_000
const reply = z.looseObject({ id: z.number(), result: z.unknown() })
/** Asks Codex how much is used. That is no question to a model, so it uses nothing itself. */
function readLimits(start: StartCodex): Promise<LimitWindow[]> {
  return new Promise((resolve, reject) => {
    const child = start(['app-server'])
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      child.kill()
      settle()
    }
    const timer = setTimeout(
      () => finish(() => reject(new Error('Codex did not tell its limits.'))),
      LIMITS_TIMEOUT_MS,
    )
    onLines(child, (line) => {
      const read = reply.safeParse(line)
      if (!read.success) return
      if (read.data.id === 1) {
        send({ method: 'initialized' })
        send({ id: 2, method: 'account/rateLimits/read', params: {} })
      }
      if (read.data.id === 2) finish(() => resolve(windowsOf(read.data.result)))
    })
    child.on('error', (error) => finish(() => reject(error)))
    child.on('close', () => finish(() => reject(new Error('Codex stopped.'))))
    child.stderr.resume()
    child.stdin.on('error', () => {})
    const clientInfo = { name: 'trading-desk', title: 'Trading desk', version: '1' }
    send({ id: 1, method: 'initialize', params: { clientInfo, capabilities: null } })
  })
}

const LIMITS_EVERY_MS = 5 * 60_000
const told = { at: -Infinity }
/** Now and then, and at once when a question was refused. */
export async function reportLimits(
  usage: UsageTracker,
  start: StartCodex = startCodex,
  isUsedUp = false,
  everyMs = LIMITS_EVERY_MS,
): Promise<void> {
  const now = Date.now()
  if (!isUsedUp && now - told.at < everyMs) return
  told.at = now
  const windows = await readLimits(start).catch(() => [])
  if (windows.length) usage.reportWindows('openai', windows)
  if (!isUsedUp) return
  const full = windows.filter(({ usedPct }) => usedPct >= 99)
  const until = full.length ? Math.max(...full.map(({ resetsAt }) => resetsAt)) : now + RETRY_MS
  usage.reportBlocked('openai', until, 'usage limit reached', full[0]?.label)
}

/** Only a ChatGPT plan. With an API key every question would cost money. */
export function readStatus(said: string): { ok: boolean; error: string | null } {
  if (/logged in using chatgpt/i.test(said)) return { ok: true, error: null }
  return /api key/i.test(said)
    ? { ok: false, error: 'Codex uses an API key, which costs money for every question.' }
    : { ok: false, error: 'Not signed in.' }
}
/** Starting Codex only to ask who is signed in should not happen all the time. */
const STATUS_KEPT_MS = 5 * 60_000
const status = { at: -Infinity, found: { ok: false, error: null as string | null } }
export async function chatGptSignedIn(): Promise<{ ok: boolean; error: string | null }> {
  if (Date.now() - status.at < STATUS_KEPT_MS) return status.found
  await mkdir(FOLDER, { recursive: true })
  const found = await new Promise<typeof status.found>((resolve) => {
    const child = startCodex(['login', 'status'])
    const said: string[] = []
    const listen = (chunk: string) => void said.push(chunk)
    child.stdout.setEncoding('utf8').on('data', listen)
    child.stderr.setEncoding('utf8').on('data', listen)
    child.on('error', () => resolve({ ok: false, error: 'Codex is not installed.' }))
    child.on('close', () => resolve(readStatus(said.join(''))))
  })
  Object.assign(status, { at: Date.now(), found })
  return found
}

/** Codex opens OpenAI's own sign-in page and keeps the result itself. */
export async function chatGptSignIn(
  onUrl: (url: string) => void,
  signal: AbortSignal,
): Promise<void> {
  await mkdir(FOLDER, { recursive: true })
  return new Promise((resolve, reject) => {
    const child = startCodex(['login'])
    const stop = () => child.kill()
    signal.addEventListener('abort', stop, { once: true })
    const look = (chunk: string) => {
      const url = /https:\/\/\S+/.exec(chunk)?.[0]
      if (url) onUrl(url)
    }
    child.stdout.setEncoding('utf8').on('data', look)
    child.stderr.setEncoding('utf8').on('data', look)
    child.on('error', () => reject(new Error('Codex is not installed.')))
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      // Looked up again at once, whatever was known before.
      status.at = -Infinity
      if (code === 0) resolve()
      else reject(new Error('The sign-in to ChatGPT was not finished.'))
    })
  })
}
