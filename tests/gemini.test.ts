import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import { askGemini, retryDelayMs } from '../server/agents/gemini.ts'
import type { GeminiFetch } from '../server/agents/gemini.ts'
import {
  clearGeminiKey,
  hasGeminiKey,
  readGeminiKey,
  redactGeminiKey,
  setGeminiKey,
} from '../server/agents/geminiKey.ts'
import { ANSWER_SCHEMA, leadOf } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { Store } from '../server/store.ts'
import { modelTitle } from '../shared/modelNames.ts'
import { DEFAULT_SETTINGS, countsForRealMoney } from '../shared/types.ts'
import type { Settings } from '../shared/types.ts'
import { ModelIcon } from '../web/src/ModelIcon.tsx'
import { MODEL, TINT } from '../web/src/lib.tsx'

const folder = mkdtempSync(join(tmpdir(), 'desk-gemini-'))
afterAll(() => {
  clearGeminiKey(null)
  rmSync(folder, { recursive: true, force: true })
})

/** Generated fresh each run so the test file never holds a real key. */
const fakeApiKey = () => `AIza${randomBytes(20).toString('hex').slice(0, 35)}`

const on: Settings = {
  ...DEFAULT_SETTINGS,
  providers: { claude: false, grok: false, openai: false, gemini: true, local: false },
}

const request = {
  schema: ANSWER_SCHEMA,
  system: 'Judge tokens.',
  prompt: 'This one.',
  model: 'gemini-2.5-flash',
  timeoutMs: 1_000,
}

const usageOf = () => {
  const usage = new UsageTracker(new Store(':memory:'))
  usage.setConfigured('gemini', true)
  return usage
}

describe('Gemini', () => {
  it('calls generateContent with structured JSON, no tools, and the key only in a header', async () => {
    const key = fakeApiKey()
    const seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
      []
    const fakeFetch: GeminiFetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const rawBody = typeof init?.body === 'string' ? init.body : '{}'
      seen.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(rawBody) as Record<string, unknown>,
      })
      return Promise.resolve(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"p_up_first":0.62}' }] } }],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 20, totalTokenCount: 100 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
    }

    const reply = await askGemini(request, usageOf(), { fetch: fakeFetch, apiKey: () => key })
    expect(reply).toMatchObject({
      value: { p_up_first: 0.62 },
      model: 'gemini-2.5-flash',
      tokens: 100,
      tokensIn: 80,
      tokensOut: 20,
    })
    expect(seen).toHaveLength(1)
    const [call] = seen as [(typeof seen)[number]]
    expect(call.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    )
    expect(call.url).not.toContain(key)
    expect(call.headers['x-goog-api-key']).toBe(key)
    expect(call.body['tools']).toBeUndefined()
    expect(call.body['toolConfig']).toBeUndefined()
    expect(call.body['generationConfig']).toMatchObject({
      responseMimeType: 'application/json',
      responseJsonSchema: ANSWER_SCHEMA,
    })
  })

  it('keeps unknown usage as null instead of zero', () => {
    const usage = usageOf()
    expect(usage.usage('gemini', on)).toMatchObject({
      level: 'unknown',
      usedPct: null,
      windows: [],
    })
  })

  it('pauses until reset on a 429 rate limit and shows 100% used', async () => {
    const key = fakeApiKey()
    const now = Date.UTC(2027, 0, 2, 12, 0, 0)
    const usage = usageOf()
    const fakeFetch: GeminiFetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'Quota exceeded for requests per minute.',
            details: [{ retryDelay: '45s' }],
          },
        }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      )

    await expect(
      askGemini(request, usage, { fetch: fakeFetch, apiKey: () => key, now: () => now }),
    ).rejects.toThrow(/Quota exceeded/)
    expect(usage.usage('gemini', on, now)).toMatchObject({
      level: 'stop',
      usedPct: 100,
      resetsAt: now + 45_000,
      trouble: null,
    })
    expect(usage.routing(on, now).active).toEqual([])
    expect(usage.routing(on, now + 46_000).active).toEqual(['gemini'])
  })

  it('reads retry-after headers and falls back cleanly', () => {
    const now = Date.UTC(2027, 0, 2, 12, 0, 0)
    expect(retryDelayMs(new Headers({ 'retry-after': '12' }), null, now)).toBe(12_000)
    expect(retryDelayMs(new Headers(), { error: { message: 'Daily quota reached' } }, now)).toBe(
      30 * 60_000,
    )
    expect(retryDelayMs(new Headers(), { error: { message: 'Too many requests' } }, now)).toBe(
      60_000,
    )
  })

  it('never leaks the API key into errors, state, or usage', async () => {
    const key = fakeApiKey()
    const usage = usageOf()
    const fakeFetch: GeminiFetch = async () =>
      new Response(JSON.stringify({ error: { message: `API key not valid: ${key}` } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })

    const error = await askGemini(request, usage, { fetch: fakeFetch, apiKey: () => key }).catch(
      (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
    )
    expect(error).not.toContain(key)
    expect(error).toContain('[redacted]')
    expect(redactGeminiKey(`bad key ${key}`, key)).not.toContain(key)
    expect(JSON.stringify(usage.all(on))).not.toContain(key)
  })

  it('reads, saves, and clears the key from a private file without touching process.env', () => {
    const key = fakeApiKey()
    const file = join(folder, '.env.gemini')
    setGeminiKey(key, file)
    expect(hasGeminiKey(file)).toBe(true)
    expect(readGeminiKey(file)).toBe(key)
    expect(process.env['GEMINI_API_KEY']).toBeUndefined()
    clearGeminiKey(file)
    expect(readGeminiKey(file)).toBeNull()
  })

  it('is off by default, steps in after ChatGPT, and never counts for real money', () => {
    expect(DEFAULT_SETTINGS.providers.gemini).toBe(false)
    expect(countsForRealMoney('gemini')).toBe(false)
    expect(countsForRealMoney('claude')).toBe(true)
    expect(countsForRealMoney('grok')).toBe(true)
    const store = new Store(':memory:')
    const { claude, grok, openai, local } = DEFAULT_SETTINGS.providers
    store.saveSettings({ ...DEFAULT_SETTINGS, providers: { claude, grok, openai, local } as never })
    expect(store.settings().providers.gemini).toBe(false)
    expect(leadOf(['gemini', 'openai', 'grok', 'claude'])).toBe('claude')
    expect(leadOf(['gemini', 'openai'])).toBe('openai')
    expect(leadOf(['local', 'gemini'])).toBe('gemini')
  })

  it('has a readable name, tint, and distinct icon', () => {
    expect(MODEL.gemini).toBe('Gemini')
    expect(TINT.gemini).toBe('text-gemini')
    expect(modelTitle('gemini-2.5-flash')).toBe('Gemini 2.5 Flash')
    const icon = (model: string) => renderToStaticMarkup(createElement(ModelIcon, { model }))
    expect(icon('gemini')).toBe(icon('gemini-2.5-flash'))
    expect(icon('gemini')).toContain('<path')
    expect(icon('gemini')).not.toBe(icon('openai'))
  })
})
