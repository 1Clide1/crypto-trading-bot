import { z } from 'zod'
import { geminiEndpoint } from '../server/agents/gemini.ts'
import { readGeminiKey, redactGeminiKey } from '../server/agents/geminiKey.ts'

export interface AvailableGeminiModel {
  id: string
  displayName: string
  inputTokenLimit: number | null
  outputTokenLimit: number | null
}

const modelSchema = z.looseObject({
  name: z.string(),
  displayName: z.string().optional(),
  supportedGenerationMethods: z.array(z.string()).optional(),
  inputTokenLimit: z.number().optional(),
  outputTokenLimit: z.number().optional(),
})

const listSchema = z.looseObject({
  models: z.array(modelSchema).optional(),
})

const NON_CHAT = /(?:embedding|imagen|veo|lyria|aqa|tts|audio|robotics|computer-use)/i

/** Filters Google's `/v1beta/models` response to chat-capable Gemini models. */
export function parseGeminiModels(body: unknown): AvailableGeminiModel[] {
  const parsed = listSchema.safeParse(body)
  if (!parsed.success) return []
  return (parsed.data.models ?? [])
    .filter((entry) => {
      const id = entry.name.replace(/^models\//, '')
      const methods = entry.supportedGenerationMethods ?? []
      return id.startsWith('gemini-') && !NON_CHAT.test(id) && methods.includes('generateContent')
    })
    .map((entry) => {
      const id = entry.name.replace(/^models\//, '')
      return {
        id,
        displayName: entry.displayName ?? id,
        inputTokenLimit: entry.inputTokenLimit ?? null,
        outputTokenLimit: entry.outputTokenLimit ?? null,
      }
    })
    .toSorted((left, right) => left.id.localeCompare(right.id))
}

/** Lists chat-capable Gemini models available to the user's saved free-tier API key. */
export async function listGeminiModels(
  options: { fetch?: typeof fetch; apiKey?: () => string | null } = {},
): Promise<AvailableGeminiModel[]> {
  const key = (options.apiKey ?? readGeminiKey)()
  if (!key) throw new Error('No Gemini API key is saved yet.')
  const fetchFn = options.fetch ?? fetch
  const url = `${geminiEndpoint()}?pageSize=100`
  const response = await fetchFn(url, {
    headers: { 'x-goog-api-key': key },
    signal: AbortSignal.timeout(15_000),
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(redactGeminiKey(message, key).slice(0, 240))
  })
  const raw = await response.text().catch(() => '')
  if (!response.ok) {
    throw new Error(redactGeminiKey(raw || `HTTP ${response.status}`, key).slice(0, 240))
  }
  const body = (() => {
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return null
    }
  })()
  return parseGeminiModels(body)
}

if (import.meta.main) {
  try {
    const models = await listGeminiModels()
    if (process.argv.includes('--json')) {
      console.info(JSON.stringify(models, null, 2))
    } else if (!models.length) {
      console.info('No chat-capable Gemini models were returned for this key.')
    } else {
      console.info(`Available Gemini chat models (${models.length}):`)
      for (const model of models) {
        const limits =
          model.inputTokenLimit !== null && model.outputTokenLimit !== null
            ? ` (in ${model.inputTokenLimit.toLocaleString()}, out ${model.outputTokenLimit.toLocaleString()})`
            : ''
        console.info(`- ${model.id}: ${model.displayName}${limits}`)
      }
    }
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
