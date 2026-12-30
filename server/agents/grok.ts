import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ANSWER_SCHEMA } from './judges.ts'
import type { Ask, Reply } from './judges.ts'
import type { UsageTracker } from './usage.ts'

// Loaded on first use: the SDK is large and the desk works without it.
const sdk = () => import('@cursor/sdk')

export async function grokSignedIn(): Promise<{ ok: boolean; error: string | null }> {
  if (process.env['CURSOR_API_KEY']) return { ok: true, error: null }
  try {
    const { Cursor } = await sdk()
    const s = await Cursor.auth.status()
    return s.status === 'logged-in'
      ? { ok: true, error: null }
      : { ok: false, error: 'Not connected yet.' }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** Opens Cursor's own sign-in page. Cursor keeps the key in the user's home folder; the desk never sees a password. */
export async function grokSignIn(): Promise<void> {
  const { Cursor } = await sdk()
  await Cursor.auth.login({ apiKeyName: 'Trading desk', signal: AbortSignal.timeout(5 * 60_000) })
}

const fastest = new Map<string, Promise<{ id: string; value: string }[]>>()
/** The model's own low-effort setting, looked up because each model names it differently. */
function fastParams(model: string) {
  const hit = fastest.get(model)
  if (hit) return hit
  const p = sdk()
    .then(async ({ Cursor }) => {
      const m = (await Cursor.models.list()).find((x) => x.id === model)
      return (m?.parameters ?? []).flatMap((q) =>
        /effort/i.test(q.id) && q.values.some((v) => v.value === 'low')
          ? [{ id: q.id, value: 'low' }]
          : [],
      )
    })
    .catch(() => {
      fastest.delete(model)
      return []
    })
  fastest.set(model, p)
  return p
}

export async function askGrok(a: Ask, usage: UsageTracker): Promise<Reply> {
  const { Agent, RateLimitError } = await sdk()
  const cwd = join(tmpdir(), 'trading-desk-grok')
  await mkdir(cwd, { recursive: true })
  const agent = await Agent.create({
    model: { id: a.model, params: await fastParams(a.model) },
    tools: [],
    systemPrompt: a.system,
    local: { cwd },
  })
  const timeout = new AbortController()
  try {
    const run = await agent.send(a.prompt, { outputSchema: ANSWER_SCHEMA })
    const late = new Promise<never>((_, no) => {
      const timer = setTimeout(() => {
        void run.cancel().catch(() => {})
        no(new Error(`no answer within ${a.timeoutMs / 1000}s`))
      }, a.timeoutMs)
      timeout.signal.addEventListener('abort', () => clearTimeout(timer))
    })
    const r = await Promise.race([run.wait(), late])
    if (r.structuredOutput === undefined)
      throw new Error(r.error?.message ?? `run ended as ${r.status} without an answer`)
    return {
      value: r.structuredOutput,
      model: r.model?.id ?? a.model,
      tokens: r.usage?.totalTokens ?? 0,
    }
  } catch (e) {
    if (e instanceof RateLimitError) {
      const reset = e.rateLimit?.reset
      usage.reportBlocked(
        'grok',
        reset ? reset * 1000 : Date.now() + 30 * 60_000,
        reset
          ? 'usage limit reached'
          : 'usage limit reached; Cursor gave no reset time, trying again in 30 minutes',
      )
    }
    throw e
  } finally {
    timeout.abort()
    await agent[Symbol.asyncDispose]()
  }
}
