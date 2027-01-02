import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { listGeminiModels, parseGeminiModels } from '../tools/geminiModels.ts'

const fakeKey = () => `AIza${randomBytes(20).toString('hex').slice(0, 35)}`

describe('geminiModels', () => {
  it('keeps only chat-capable Gemini models and skips embeddings, image, and video models', () => {
    const models = parseGeminiModels({
      models: [
        {
          name: 'models/gemini-3.6-flash',
          displayName: 'Gemini 3.6 Flash',
          supportedGenerationMethods: ['generateContent'],
          inputTokenLimit: 1_048_576,
          outputTokenLimit: 65_536,
        },
        {
          name: 'models/gemini-3.5-flash-lite',
          displayName: 'Gemini 3.5 Flash Lite',
          supportedGenerationMethods: ['generateContent'],
        },
        {
          name: 'models/gemini-embedding-001',
          displayName: 'Gemini Embedding',
          supportedGenerationMethods: ['embedContent'],
        },
        {
          name: 'models/imagen-4.0',
          displayName: 'Imagen 4',
          supportedGenerationMethods: ['generateContent'],
        },
        {
          name: 'models/gemini-2.5-flash-tts',
          displayName: 'Gemini TTS',
          supportedGenerationMethods: ['generateContent'],
        },
      ],
    })
    expect(models).toEqual([
      {
        id: 'gemini-3.5-flash-lite',
        displayName: 'Gemini 3.5 Flash Lite',
        inputTokenLimit: null,
        outputTokenLimit: null,
      },
      {
        id: 'gemini-3.6-flash',
        displayName: 'Gemini 3.6 Flash',
        inputTokenLimit: 1_048_576,
        outputTokenLimit: 65_536,
      },
    ])
  })

  it('sends the API key only in a header and redacts it on errors', async () => {
    const key = fakeKey()
    const seen: { url: string; headerKey: string | undefined }[] = []
    const okFetch: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = (init?.headers ?? {}) as Record<string, string>
      seen.push({ url, headerKey: headers['x-goog-api-key'] })
      return Promise.resolve(
        new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-3.5-flash-lite',
                displayName: 'Gemini 3.5 Flash Lite',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          }),
          { status: 200 },
        ),
      )
    }
    const found = await listGeminiModels({ fetch: okFetch, apiKey: () => key })
    expect(found).toHaveLength(1)
    expect(seen[0]?.url).not.toContain(key)
    expect(seen[0]?.headerKey).toBe(key)

    const badFetch: typeof fetch = () =>
      Promise.resolve(new Response(`Invalid key ${key}`, { status: 403 }))
    const err = await listGeminiModels({ fetch: badFetch, apiKey: () => key }).catch(
      (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
    )
    expect(err).not.toContain(key)
    expect(err).toContain('[redacted]')
  })
})
