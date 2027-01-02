import type { ProviderId } from './types.ts'

/** How many coins a model compares well, and how often it is asked to. */
export interface Capacity {
  /** The most in one question. More are compared in rounds. */
  most: number
  /** The most altogether. The feed offers as many. */
  coins: number
  everyMs: number
  /** Asked again in the reverse order. When the answers differ, one more question decides. */
  isAskedTwice?: true
}
const MINUTE = 60_000
/**
 * Measured with server/race.ts on 2026-12-31: one good coin among others with a clear flaw. Haiku and
 * Sonnet found it 4 out of 4 times among 80.
 */
const CLOUD: Record<Exclude<ProviderId, 'local'>, Capacity> = {
  claude: { most: 80, coins: 80, everyMs: 3 * MINUTE },
  grok: { most: 40, coins: 80, everyMs: 3 * MINUTE },
  // Not measured yet, so the same as Grok.
  openai: { most: 40, coins: 80, everyMs: 3 * MINUTE },
  gemini: { most: 40, coins: 80, everyMs: 3 * MINUTE },
}
/**
 * Models of 4B to 9B were right 6 to 8 out of 8 times among 5 coins, and rarely among 20. In rounds
 * of 5 they still found it 7 out of 8 times among 15, but only 2 out of 8 times among 25.
 *
 * They lean towards the place in the list. Asked twice, a model of 4B found the best coin 49 out of
 * 60 times instead of 36, in 4 seconds instead of 2.
 */
const SMALL: Capacity = { most: 5, coins: 15, everyMs: 2 * MINUTE, isAskedTwice: true }
/** Qwen 4 found it 8 out of 8 times among 5, 10 and 20. More was not tried. */
const LARGE: { model: RegExp; capacity: Capacity }[] = [
  { model: /^Qwen4-35B/i, capacity: { most: 20, coins: 20, everyMs: 2 * MINUTE } },
]
/** How many coins a model may compare. A local one that was not measured counts as a small one. */
export function capacityOf(provider: ProviderId, localModel: string | null): Capacity {
  if (provider !== 'local') return CLOUD[provider]
  return LARGE.find(({ model }) => model.test(localModel ?? ''))?.capacity ?? SMALL
}
