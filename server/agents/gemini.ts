import { z } from 'zod'
import { hasGeminiKey, readGeminiKey, redactGeminiKey } from './geminiKey.ts'
import type { Ask, Reply } from './judges.ts'
import type { UsageTracker } from './usage.ts'

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'
const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/.*)?$/
const MINUTE_MS = 60_000
const DAILY_RETRY_MS = 30 * MINUTE_MS

/** Only a loopback test server may override the Gemini endpoint, so a key can never be redirected. */
export function geminiEndpoint(override = process.env['GEMINI_API_BASE']): string {
  return override && LOOPBACK.test(override) ? override.replace(/\/+$/, '') : ENDPOINT
}

export type GeminiFetch = typeof fetch

export interface GeminiOptions {
  fetch?: GeminiFetch
  apiKey?: () => string | null
  now?: () => number
}

const geminiPart = z.looseObject({ text: z.string().optional() })
const geminiCandidate = z.looseObject({
  content: z.looseObject({ parts: z.array(geminiPart).optional() }).optional(),
})
const geminiUsage = z.looseObject({
  promptTokenCount: z.number().optional(),
  candidatesTokenCount: z.number().optional(),
  totalTokenCount: z.number().optional(),
})
const geminiResponse = z.looseObject({
  candidates: z.array(geminiCandidate).optional(),
  usageMetadata: geminiUsage.optional(),
})

const geminiErrorBody = z.looseObject({
  error: z
    .looseObject({
      code: z.number().optional(),
      message: z.string().optional(),
      status: z.string().optional(),
      details: z.array(z.looseObject({ retryDelay: z.string().optional() })).optional(),
    })
    .optional(),
})

function parseRetrySeconds(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)s$/i.exec(text.trim())
  return match ? Number(match[1]) : null
}

/** How long to wait after a 429 rate-limit response from Gemini. */
export function retryDelayMs(headers: Headers, body: unknown, now = Date.now()): number {
  const retryAfter = headers.get('retry-after')
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000)
    const dateMs = Date.parse(retryAfter)
    if (Number.isFinite(dateMs) && dateMs > now) return dateMs - now
  }
  const parsed = geminiErrorBody.safeParse(body)
  const delay = parsed.data?.error?.details
    ?.map((detail) => detail.retryDelay)
    .find((entry): entry is string => typeof entry === 'string')
  if (delay) {
    const seconds = parseRetrySeconds(delay)
    if (seconds !== null && seconds > 0) return Math.ceil(seconds * 1000)
  }
  const message = parsed.data?.error?.message ?? ''
  return /per day|daily|quota/i.test(message) ? DAILY_RETRY_MS : MINUTE_MS
}

export function parseGeminiReply(body: unknown, model: string): Reply {
  const parsed = geminiResponse.safeParse(body)
  if (!parsed.success) throw new Error('Gemini gave an answer that cannot be read.')
  const text = parsed.data.candidates?.[0]?.content?.parts?.find((part) => part.text)?.text
  if (!text) throw new Error('Gemini gave an empty answer.')
  const value = (() => {
    try {
      return JSON.parse(text) as unknown
    } catch {
      return null
    }
  })()
  if (value === null) throw new Error('Gemini gave an answer that cannot be read.')
  const tokensIn = parsed.data.usageMetadata?.promptTokenCount ?? 0
  const tokensOut = parsed.data.usageMetadata?.candidatesTokenCount ?? 0
  const tokens = parsed.data.usageMetadata?.totalTokenCount ?? tokensIn + tokensOut
  return { value, model, tokens, tokensIn, tokensOut }
}

/**
 * Calls Google's official Gemini Developer API (free tier) with no tools, no web search, and
 * structured JSON output only. The key is sent only in the x-goog-api-key header.
 */
export async function askGemini(
  request: Ask,
  usage: UsageTracker,
  options: GeminiOptions = {},
): Promise<Reply> {
  const key = (options.apiKey ?? readGeminiKey)()
  if (!key) throw new Error('No Gemini API key is set.')
  const fetchFn = options.fetch ?? fetch
  const now = (options.now ?? Date.now)()
  const url = `${geminiEndpoint()}/${encodeURIComponent(request.model)}:generateContent`
  const payload = {
    systemInstruction: { parts: [{ text: request.system }] },
    contents: [{ role: 'user', parts: [{ text: request.prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: request.schema,
    },
  }
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(request.timeoutMs),
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
      throw new Error(`no answer within ${request.timeoutMs / 1000}s`)
    throw new Error(redactGeminiKey(message, key).slice(0, 240))
  })
  const rawText = await response.text().catch(() => '')
  const body = (() => {
    try {
      return JSON.parse(rawText) as unknown
    } catch {
      return null
    }
  })()
  if (!response.ok) {
    const parsedError = geminiErrorBody.safeParse(body)
    const reason = redactGeminiKey(
      parsedError.data?.error?.message ?? (rawText || `HTTP ${response.status}`),
      key,
    ).slice(0, 240)
    const isQuota =
      response.status === 429 ||
      parsedError.data?.error?.status === 'RESOURCE_EXHAUSTED' ||
      /rate limit|quota|resource exhausted/i.test(reason)
    if (isQuota) {
      const waitMs = retryDelayMs(response.headers, body, now)
      const label = waitMs >= DAILY_RETRY_MS ? 'free-tier daily limit' : 'free-tier rate limit'
      usage.reportBlocked('gemini', now + waitMs, 'free-tier rate limit reached', label)
    }
    throw new Error(reason)
  }
  return parseGeminiReply(body, request.model)
}

export function geminiConfigured(): Promise<{ ok: boolean; error: string | null }> {
  return Promise.resolve(
    hasGeminiKey()
      ? { ok: true, error: null }
      : { ok: false, error: 'No free-tier API key entered.' },
  )
}
