import type { ProviderId } from './types.ts'

/** How many coins a model compares well, and how often it is asked to. */
export interface Capacity {
  /** The most in one question. More are compared in rounds. */
  most: number
  /** The most altogether. The feed offers as many. */
  coins: number
  everyMs: number
}
const MINUTE = 60_000
/**
 * Measured with server/race.ts on 2026-12-31: one good coin among others with a clear flaw. Haiku and
 * Sonnet found it 4 out of 4 times among 80. A local model of 4B found it 6 out of 6 times among 3
 * and 5 out of 6 among 10, but only 2 out of 6 among 20, so it gets small groups.
 */
export const CAPACITY: Record<ProviderId, Capacity> = {
  claude: { most: 80, coins: 80, everyMs: 3 * MINUTE },
  grok: { most: 40, coins: 80, everyMs: 3 * MINUTE },
  // Not measured yet, so the same as Grok.
  openai: { most: 40, coins: 80, everyMs: 3 * MINUTE },
  local: { most: 5, coins: 25, everyMs: 2 * MINUTE },
}
