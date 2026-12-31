import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { ENOUGH_SHARED, adviseModels, bestValue } from '../shared/modelAdvice.ts'
import type { ModelPair } from '../shared/modelAdvice.ts'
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
