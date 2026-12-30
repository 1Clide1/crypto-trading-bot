import { describe, expect, it } from 'vitest'
import { risk } from '../../server/engine/risk.ts'
import { candidate, position, settings } from './helpers.ts'
import type { Account } from '../../shared/types.ts'

const account: Account = {
  strategy: 'scalp',
  startUsd: 1000,
  cashUsd: 1000,
  dayStartEquityUsd: 1000,
  equityUsd: 1000,
}

describe('risk sizing and vetoes', () => {
  it('sizes from riskPerTradePct and the stop, then applies caps', () => {
    const verdict = risk({
      account,
      strategy: 'scalp',
      candidate: candidate({ liquidityUsd: 1_000_000 }),
      confidence: 0.8,
      open: [],
      settings,
    })
    expect(verdict.ok).toBe(true)
    expect(verdict.sizeUsd).toBeCloseTo(100, 6)
  })

  it('caps size at 2% of pool liquidity', () => {
    const verdict = risk({
      account,
      strategy: 'scalp',
      candidate: candidate({ liquidityUsd: 1_000 }),
      confidence: 0.8,
      open: [],
      settings: { ...settings, minLiquidityUsd: 0 },
    })
    expect(verdict.sizeUsd).toBeLessThanOrEqual(20)
  })

  it('caps size at cash', () => {
    const verdict = risk({
      account: { ...account, cashUsd: 25 },
      strategy: 'scalp',
      candidate: candidate({ liquidityUsd: 1_000_000 }),
      confidence: 0.8,
      open: [],
      settings,
    })
    expect(verdict.ok).toBe(true)
    expect(verdict.sizeUsd).toBe(25)
  })

  it('vetoes a second position in the same strategy', () => {
    const verdict = risk({
      account,
      strategy: 'scalp',
      candidate: candidate(),
      confidence: 0.8,
      open: [position({ strategy: 'scalp' })],
      settings,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.veto).toBe('one-at-a-time')
  })

  it('vetoes when the daily loss limit is hit', () => {
    const verdict = risk({
      account: { ...account, equityUsd: 940, dayStartEquityUsd: 1000 },
      strategy: 'scalp',
      candidate: candidate(),
      confidence: 0.8,
      open: [],
      settings,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.veto).toBe('daily-loss')
  })

  it('vetoes when round-trip costs eat the expected move', () => {
    const verdict = risk({
      account,
      strategy: 'scalp',
      candidate: candidate({ liquidityUsd: 200 }),
      confidence: 0.8,
      open: [],
      settings: { ...settings, feePct: 5, minLiquidityUsd: 0 },
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.veto).toBe('costs')
  })

  it('vetoes low confidence', () => {
    const verdict = risk({
      account,
      strategy: 'scalp',
      candidate: candidate(),
      confidence: 0.2,
      open: [],
      settings,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.veto).toBe('confidence')
  })
})
