import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  CLAUDE_SIZES,
  ENOUGH_SHARED,
  adviseModels,
  bestValue,
  describeMove,
  nextJudge,
} from '../shared/modelAdvice.ts'
import type { ModelPair } from '../shared/modelAdvice.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Settings } from '../shared/types.ts'
import { between, holds } from './properties/check.ts'

const PRICES = [
  { model: 'large', costUsd: 0.016 },
  { model: 'local', costUsd: 0 },
  { model: 'small', costUsd: 0.0008 },
]
const pair = (over: Partial<ModelPair> = {}): ModelPair => ({
  ...{ cheaper: 'small', dearer: 'large', shared: 100 },
  ...{ cheaperError: 0.25, dearerError: 0.2, spread: 0.1, ...over },
})
const verdictOf = (own: ModelPair) => adviseModels([own], PRICES)[0]!.verdict

describe('whether a dearer model earns its price', () => {
  it('needs enough questions, and a difference that is no luck', () => {
    expect(verdictOf(pair())).toBe('worth it')
    expect(verdictOf(pair({ shared: ENOUGH_SHARED - 1, dearerError: 0 }))).toBe('too early')
    // Better by 0.01, while one question differs from the next by far more than that.
    expect(verdictOf(pair({ dearerError: 0.24, spread: 0.3 }))).toBe('not worth it')
    expect(verdictOf(pair({ dearerError: 0.25, spread: 0 }))).toBe('not worth it')
  })
  it('never advises one that is as good or worse', () =>
    holds(
      fc.record({
        ...{ error: between(0, 1), worse: between(0, 1), spread: between(0, 1) },
        shared: fc.integer({ min: 1, max: 5_000 }),
      }),
      ({ error, worse, spread, shared }) => {
        const own = pair({ cheaperError: error, dearerError: error + worse, spread, shared })
        expect(verdictOf(own)).not.toBe('worth it')
      },
    ))
  it('says how many times the price is, and nothing when the cheaper one is free', () => {
    const [paid, free] = adviseModels([pair(), pair({ cheaper: 'local' })], PRICES)
    expect(paid!.timesThePrice).toBeCloseTo(20)
    expect(free!.timesThePrice).toBeNull()
  })
  it('the best value is the cheapest one that nothing clearly beats', () => {
    const best = (pairs: ModelPair[]) => bestValue(adviseModels(pairs, PRICES), PRICES)
    const localToSmall = pair({ cheaper: 'local', dearer: 'small' })
    const localToLarge = pair({ cheaper: 'local' })
    const same = { dearerError: 0.25 }
    expect(
      best([
        { ...localToSmall, ...same },
        { ...localToLarge, ...same },
      ]),
    ).toBe('local')
    expect(best([localToSmall, localToLarge, pair(same)])).toBe('small')
    expect(best([localToSmall, localToLarge, pair()])).toBe('large')
    expect(best([pair({ shared: 3 })])).toBeNull()
  })
})

describe('a size of Claude the user chose', () => {
  const saved = (own: Partial<Settings>) => {
    const store = new Store(':memory:')
    // As it was saved before the app could choose by itself.
    const before = Object.entries({ ...DEFAULT_SETTINGS, ...own }).filter(
      ([name]) => name !== 'claudeJudgeAuto' || name in own,
    )
    store.saveSettings(Object.fromEntries(before) as unknown as Settings)
    return store.settings().claudeJudgeAuto
  }
  it('stays, also when it was chosen before the app could choose', () => {
    expect(saved({ claudeJudgeModel: 'opus' })).toBe(false)
    expect(saved({})).toBe(true)
    expect(saved({ claudeJudgeModel: 'haiku', claudeJudgeAuto: true })).toBe(true)
  })
})

describe('which Claude judges', () => {
  const FAST = { cheaperMs: 1_000, dearerMs: 2_000 }
  const [HAIKU, SONNET, OPUS] = ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6']
  const small = (over: Partial<ModelPair> = {}) =>
    pair({ cheaper: HAIKU, dearer: SONNET, cheaperError: 0.2, spread: 0.02, ...FAST, ...over })
  const large = (over: Partial<ModelPair> = {}) => small({ cheaper: SONNET, dearer: OPUS, ...over })

  it('moves down only once the cheaper one is proven to be as good', () => {
    expect(nextJudge('sonnet', [small()])).toBe('haiku')
    expect(nextJudge('sonnet', [small({ shared: ENOUGH_SHARED - 1 })])).toBe('sonnet')
    // The same average, but the answers differ so much that nobody can know yet.
    expect(nextJudge('sonnet', [small({ spread: 0.3 })])).toBe('sonnet')
    expect(nextJudge('sonnet', [])).toBe('sonnet')
  })
  it('never moves down to one that is slower, fails more often or was not timed', () => {
    expect(nextJudge('sonnet', [small({ cheaperMs: 5_000 })])).toBe('sonnet')
    expect(nextJudge('sonnet', [small({ cheaperFailedPct: 20, dearerFailedPct: 1 })])).toBe(
      'sonnet',
    )
    const untimed = pair({ cheaper: HAIKU, dearer: SONNET, cheaperError: 0.2, spread: 0.02 })
    expect(nextJudge('sonnet', [untimed])).toBe('sonnet')
  })
  it('moves up only when the dearer one is clearly better', () => {
    expect(nextJudge('sonnet', [large({ dearerError: 0.15 }), small()])).toBe('opus')
    expect(nextJudge('haiku', [small({ dearerError: 0.15 })])).toBe('sonnet')
    expect(nextJudge('sonnet', [large({ dearerError: 0.15, shared: 20 })])).toBe('sonnet')
    expect(nextJudge('haiku', [small({ dearerError: 0.15, spread: 1 })])).toBe('haiku')
  })
  it('never moves up to one that fails more often, however good its other answers are', () => {
    const better = { dearerError: 0.15, cheaperFailedPct: 1 }
    expect(nextJudge('sonnet', [large({ ...better, dearerFailedPct: 3 })])).toBe('opus')
    expect(nextJudge('sonnet', [large({ ...better, dearerFailedPct: 30 })])).toBe('sonnet')
  })
  it('forgets what a replaced version did, and leaves another model alone', () => {
    const old = small({ dearer: 'claude-sonnet-5-2' })
    expect(nextJudge('sonnet', [old, small({ shared: 3 })])).toBe('sonnet')
    expect(nextJudge('claude-special', [small(), large()])).toBe('claude-special')
  })
  it('settles: with the same results it never goes to and fro', async () => {
    const results = fc.record({
      ...{ cheaperError: between(0, 0.5), dearerError: between(0, 0.5), spread: between(0, 0.3) },
      shared: fc.integer({ min: 1, max: 2_000 }),
    })
    const moves = { up: 0, down: 0 }
    await holds(
      fc.record({ first: results, second: results, start: fc.constantFrom(...CLAUDE_SIZES) }),
      ({ first, second, start }) => {
        const pairs = [small(first), large(second)]
        const next = nextJudge(start, pairs)
        const [from, to] = [start, next].map((size) =>
          CLAUDE_SIZES.findIndex((own) => own === size),
        )
        if (to! > from!) moves.up++
        if (to! < from!) moves.down++
        expect(Math.abs(to! - from!)).toBeLessThanOrEqual(1)
        if (next !== start) expect(nextJudge(next, pairs)).not.toBe(start)
      },
    )
    expect(Math.min(moves.up, moves.down)).toBeGreaterThan(5)
  })
  it('says why it moved', () => {
    expect(describeMove('sonnet', 'haiku')).toContain('as good and as fast as Sonnet, for less')
    expect(describeMove('sonnet', 'opus')).toContain('clearly right more often than Sonnet')
  })
})
