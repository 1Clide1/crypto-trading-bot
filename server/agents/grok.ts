import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SDKAgent } from '@cursor/sdk'
import type { Ask, Reply } from './judges.ts'
import type { UsageTracker } from './usage.ts'

// Loaded on first use: the SDK is large and the desk works without it.
const sdk = () => import('@cursor/sdk')

export async function grokSignedIn(): Promise<{ ok: boolean; error: string | null }> {
  if (process.env['CURSOR_API_KEY']) return { ok: true, error: null }
  try {
    const { Cursor } = await sdk()
    const signIn = await Cursor.auth.status()
    return signIn.status === 'logged-in'
      ? { ok: true, error: null }
      : { ok: false, error: 'Not connected yet.' }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

/** Opens Cursor's own sign-in page. Cursor keeps the key in the user's home folder; the desk never sees a password. */
export async function grokSignIn(
  onLoginUrl: (url: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const { Cursor } = await sdk()
  await Cursor.auth.login({ apiKeyName: 'Trading desk', onLoginUrl, signal })
}

const fastest = new Map<string, Promise<{ id: string; value: string }[]>>()
/** The model's own quickest settings, looked up because each model names them differently. */
function fastParams(model: string) {
  const hit = fastest.get(model)
  if (hit) return hit
  const parameters = sdk()
    .then(async ({ Cursor }) => {
      const catalogEntry = (await Cursor.models.list()).find((listed) => listed.id === model)
      return (catalogEntry?.parameters ?? []).flatMap(({ id, values }) => {
        const quickest = /effort/i.test(id) ? 'low' : /fast/i.test(id) ? 'true' : null
        return values.some(({ value }) => value === quickest) ? [{ id, value: quickest! }] : []
      })
    })
    .catch(() => {
      fastest.delete(model)
      return []
    })
  fastest.set(model, parameters)
  return parameters
}

interface Chat {
  agent: SDKAgent
  asked: number
  usedAt: number
}
/** Follow-up questions take about half as long as the first, but each one also gets longer. */
const QUESTIONS_PER_CHAT = 5
const CHAT_IDLE_MS = 10 * 60_000
const waiting = new Map<string, Chat[]>()

const close = ({ agent }: Chat) => agent[Symbol.asyncDispose]().catch(() => {})

async function takeChat(key: string, model: string): Promise<Chat> {
  const chat = waiting.get(key)?.pop()
  if (chat && Date.now() - chat.usedAt < CHAT_IDLE_MS) return chat
  if (chat) void close(chat)
  const { Agent } = await sdk()
  const cwd = join(tmpdir(), 'trading-desk-grok')
  await mkdir(cwd, { recursive: true })
  const agent = await Agent.create({
    model: { id: model, params: await fastParams(model) },
    tools: [],
    local: { cwd },
  })
  return { agent, asked: 0, usedAt: Date.now() }
}
function returnChat(key: string, chat: Chat) {
  chat.asked++
  chat.usedAt = Date.now()
  if (chat.asked >= QUESTIONS_PER_CHAT) return void close(chat)
  waiting.set(key, [...(waiting.get(key) ?? []), chat])
}
export function closeGrok() {
  for (const chats of waiting.values()) for (const chat of chats) void close(chat)
  waiting.clear()
}

const UNIT_MS = { minute: 60_000, hour: 60 * 60_000, day: 24 * 60 * 60_000 }
const RETRY_MS = 30 * 60_000

/** When a used-up plan can be used again, from Cursor's own words. null: it is another problem. */
export function limitEndsAt(message: string, now: number): number | null {
  if (!/usage limit/i.test(message)) return null
  const [, count, unit] = /resets? in (\d+) (minute|hour|day)s?\b/i.exec(message) ?? []
  if (!count || !unit) return now + RETRY_MS
  return now + Number(count) * UNIT_MS[unit.toLowerCase() as keyof typeof UNIT_MS]
}

/** Which limit it is, when the message names it. */
export const limitName = (message: string): string => {
  const [name] = /\b(\d+-hour|daily|weekly|monthly)\b/i.exec(message) ?? []
  return name ? `${name.toLowerCase()} limit` : 'plan limit'
}

export async function askGrok(request: Ask, usage: UsageTracker): Promise<Reply> {
  const { RateLimitError } = await sdk()
  const key = `${request.model}\n${request.system}`
  const chat = await takeChat(key, request.model)
  const timeout = new AbortController()
  try {
    const run = await chat.agent.send(
      chat.asked
        ? `A separate question. Answer it only from its own data.\n${request.prompt}`
        : `${request.system}\n\n${request.prompt}`,
      { outputSchema: request.schema },
    )
    const late = new Promise<never>((_, no) => {
      const timer = setTimeout(() => {
        void run.cancel().catch(() => {})
        no(new Error(`no answer within ${request.timeoutMs / 1000}s`))
      }, request.timeoutMs)
      timeout.signal.addEventListener('abort', () => clearTimeout(timer))
    })
    const result = await Promise.race([run.wait(), late])
    if (result.structuredOutput === undefined)
      throw new Error(result.error?.message ?? `run ended as ${result.status} without an answer`)
    returnChat(key, chat)
    return {
      value: result.structuredOutput,
      model: result.model?.id ?? request.model,
      tokens: result.usage?.totalTokens ?? 0,
    }
  } catch (error) {
    const { message } = error as Error
    // What went wrong may be the conversation itself, so it is not used again.
    void close(chat)
    if (error instanceof RateLimitError) {
      const reset = error.rateLimit?.reset
      usage.reportBlocked(
        'grok',
        reset ? reset * 1000 : Date.now() + 30 * 60_000,
        reset
          ? 'usage limit reached'
          : 'usage limit reached; Cursor gave no reset time, trying again in 30 minutes',
        limitName(message),
      )
    }
    const endsAt = limitEndsAt(message, Date.now())
    if (endsAt !== null)
      usage.reportBlocked('grok', endsAt, 'usage limit reached', limitName(message))
    throw error
  } finally {
    timeout.abort()
  }
}
