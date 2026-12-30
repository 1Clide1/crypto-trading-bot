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
/** The model's own low-effort setting, looked up because each model names it differently. */
function fastParams(model: string) {
  const hit = fastest.get(model)
  if (hit) return hit
  const parameters = sdk()
    .then(async ({ Cursor }) => {
      const catalogEntry = (await Cursor.models.list()).find((listed) => listed.id === model)
      return (catalogEntry?.parameters ?? []).flatMap((parameter) =>
        /effort/i.test(parameter.id) && parameter.values.some((option) => option.value === 'low')
          ? [{ id: parameter.id, value: 'low' }]
          : [],
      )
    })
    .catch(() => {
      fastest.delete(model)
      return []
    })
  fastest.set(model, parameters)
  return parameters
}

export async function askGrok(request: Ask, usage: UsageTracker): Promise<Reply> {
  const { Agent, RateLimitError } = await sdk()
  const cwd = join(tmpdir(), 'trading-desk-grok')
  await mkdir(cwd, { recursive: true })
  const agent = await Agent.create({
    model: { id: request.model, params: await fastParams(request.model) },
    tools: [],
    systemPrompt: request.system,
    local: { cwd },
  })
  const timeout = new AbortController()
  try {
    const run = await agent.send(request.prompt, { outputSchema: ANSWER_SCHEMA })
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
    return {
      value: result.structuredOutput,
      model: result.model?.id ?? request.model,
      tokens: result.usage?.totalTokens ?? 0,
    }
  } catch (error) {
    if (error instanceof RateLimitError) {
      const reset = error.rateLimit?.reset
      usage.reportBlocked(
        'grok',
        reset ? reset * 1000 : Date.now() + 30 * 60_000,
        reset
          ? 'usage limit reached'
          : 'usage limit reached; Cursor gave no reset time, trying again in 30 minutes',
      )
    }
    throw error
  } finally {
    timeout.abort()
    await agent[Symbol.asyncDispose]()
  }
}
