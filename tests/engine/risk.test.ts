import { describe, expect, it } from 'vitest'
import { risk } from '../../server/engine/risk.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import { candidate, pool, position } from './helpers.ts'

const settings = DEFAULT_SETTINGS
const large = { liquidityUsd: 1_000_000 }
const ask = (over: Partial<Parameters<typeof risk>[0]> = {}) =>
  risk({
    ...{ pool: pool(), strategy: 'scalp', candidate: candidate(large), confidence: 0.8 },
    ...{ open: [], settings, isProven: true, ...over },
  })

describe('risk sizing and vetoes', () => {
  it('risks 1% of what the pool is worth now, and half of that until proven', () => {
    expect(ask().sizeUsd).toBeCloseTo(100 * (0.01 / 0.06), 6)
    expect(ask({ isProven: false }).sizeUsd).toBeCloseTo((100 * (0.01 / 0.06)) / 2, 6)
    expect(ask({ pool: pool({ equityUsd: 200, cashUsd: 200 }) }).sizeUsd).toBeCloseTo(
      200 * (0.01 / 0.06),
      6,
    )
  })
  it('never puts more than a quarter of the pool in one coin', () => {
    const verdict = ask({ settings: { ...settings, riskPerTradePct: 3 } })
    expect(verdict.sizeUsd).toBeCloseTo(25, 6)
  })
  it('never buys for less than $5, and still can at $20', () => {
    const small = pool({ equityUsd: 20, cashUsd: 20, dayStartEquityUsd: 20 })
    expect(ask({ pool: small, isProven: false })).toMatchObject({ ok: true, sizeUsd: 5 })
    expect(ask({ pool: pool({ cashUsd: 4.99 }) }).veto).toBe('size')
  })
  it('caps size at 2% of the liquidity and at the cash', () => {
    expect(ask({ candidate: candidate({ liquidityUsd: 400 }) }).sizeUsd).toBeLessThanOrEqual(8)
    expect(ask({ pool: pool({ cashUsd: 7 }) }).sizeUsd).toBe(7)
  })
  it.each([
    ['not-active', { strategy: 'runner' }],
    ['pool-empty', { pool: pool({ equityUsd: 19.99, dayStartEquityUsd: 20 }) }],
    ['too-many', { open: ['a', 'b', 'c'].map((id) => position({ id })) }],
    ['daily-loss', { pool: pool({ equityUsd: 95 }) }],
    ['costs', { settings: { ...settings, feePct: 5 } }],
    ['confidence', { confidence: 0.2 }],
  ] as const)('vetoes for %s', (veto, over) => {
    expect(ask(over)).toMatchObject({ ok: false, veto })
  })
})
