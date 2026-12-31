import type { Schema } from '../agents/judges.ts'

/** Longer than this, a remark is no longer a remark. */
const LONGEST_TEXT = 220
interface Field {
  type?: string
  description?: string
  enum?: string[]
  items?: Field
}
const fieldsOf = (schema: Schema): [string, Field][] =>
  Object.entries((schema as { properties?: Record<string, Field> }).properties ?? {})

/**
 * The same form, with an end to every text. A small model otherwise sometimes goes on until its
 * answer is cut off, and is then of no use at all.
 */
export const withShortTexts = (schema: Schema): object => ({
  ...schema,
  properties: Object.fromEntries(
    fieldsOf(schema).map(([name, field]) => [
      name,
      field.type === 'string' && !field.enum && !('maxLength' in field)
        ? { ...field, maxLength: LONGEST_TEXT }
        : field,
    ]),
  ),
})

/**
 * What each field means. The engine only uses the form to refuse wrong answers and never shows it to
 * the model. Measured on 18 coins with a model of 4B: 0.8 instead of 1.6 seconds, because it no
 * longer thinks aloud in its remark.
 */
export function explainForm(schema: Schema): string {
  const lines = fieldsOf(schema).map(([name, { description, enum: options, items }]) => {
    const choices = options ?? items?.enum
    return `- ${name}${description ? `: ${description}` : ''}${choices ? ` One of: ${choices.join(', ')}.` : ''}`
  })
  return lines.length ? `\nAnswer with these fields:\n${lines.join('\n')}` : ''
}

/** About how many letters a token has. Data has fewer than prose, so this is on the safe side. */
const LETTERS_PER_TOKEN = 2.5
export interface Shortened {
  prompt: string
  /** The part that did not fit. */
  left: string
}
/**
 * Makes a question fit. The instructions stay whole, and so do the beginning and the end of the
 * data, where the coin and what is asked are. null: it fits as it is.
 */
export function compress(
  system: string,
  prompt: string,
  tokens: number,
  notes: string | null = null,
): Shortened | null {
  const room = Math.floor(tokens * LETTERS_PER_TOKEN) - system.length
  if (prompt.length <= room) return null
  const middle = notes
    ? `\n[Shortened. What mattered in the part that was left out: ${notes}]\n`
    : '\n[Shortened: the middle of the data was left out.]\n'
  const kept = Math.max(0, room - middle.length)
  const first = Math.ceil(kept * 0.7)
  const last = prompt.length - (kept - first)
  return {
    prompt: prompt.slice(0, first) + middle + prompt.slice(last),
    left: prompt.slice(first, last),
  }
}
