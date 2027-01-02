import { modelName } from './localModels.ts'

/** Added to a model's name when it also got the desk's own results. */
export const BRIEFED = ' with briefing'

const FAMILIES = [
  'claude',
  'grok',
  'gpt',
  'gemini',
  'qwen',
  'gemma',
  'jan',
  'ornith',
  'inkling',
] as const
export type ModelFamily = (typeof FAMILIES)[number] | 'other'
/** Who a model belongs to, by how its name begins. */
export const familyOf = (model: string): ModelFamily =>
  FAMILIES.find((family) => model.toLowerCase().startsWith(family)) ?? 'other'

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
/** "claude-sonnet-5-6" is "Claude Sonnet 5.6", and "Qwen3.5-4B-Q4_K_M" is "Qwen3.5 4B". */
export function modelTitle(model: string): string {
  const family = familyOf(model)
  if (family !== 'claude' && family !== 'grok' && family !== 'gpt' && family !== 'gemini')
    return modelName(model)
  // A date at the end says which build it is, which nobody needs to read here.
  if (family === 'gpt' || family === 'gemini') {
    const [, version = '', ...rest] = model.split('-')
    const head = family === 'gpt' ? 'GPT' : 'Gemini'
    return [head, version, ...rest.map(capital)].join(' ').trim()
  }
  const words = model.replace(/-\d{8}$/, '').split('-')
  const numbers = words.filter((word) => /^\d/.test(word)).join('.')
  return [...words.filter((word) => !/^\d/.test(word)).map(capital), numbers]
    .filter(Boolean)
    .join(' ')
}
