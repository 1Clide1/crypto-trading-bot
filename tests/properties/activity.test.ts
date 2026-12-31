import { it, expect } from 'vitest'
import * as fc from 'fast-check'
import { holds } from './check.ts'
import { currentStep, changeDuring, isNews, outcome } from '../../web/src/activity.ts'
import { windowTrades } from '../../server/desk.ts'
import { failureRate } from '../../server/engine/pool.ts'
import type { Pool, Trade } from '../../shared/types.ts'
const pool: Pool = {
  number: 3,
  startedAt: 0,
  endedAt: null,
  strategy: 'scalp',
  strategySince: 100,
  strategyStartUsd: 100,
  startUsd: 100,
  cashUsd: 100,
  equityUsd: 100,
  dayStartEquityUsd: 100,
  dayStartedAt: 0,
  peakUsd: 100,
}
it('shows only the latest trades used in the failure rate even after many manual trades', async () => {
  const covered = { full: 0 }
  await holds(
    fc.array(fc.integer({ min: 0, max: 8 }), { minLength: 80, maxLength: 180 }),
    (kinds) => {
      const trades = kinds.map((kind, index): Trade => ({
        id: String(index),
        strategy: kind === 1 ? 'runner' : 'scalp',
        pool: kind === 2 ? 2 : 3,
        pickedBy: kind === 3 ? 'user' : 'rule',
        fitPct: kind === 4 ? 94 : 100,
        openedAt: kind === 5 ? 99 : 101,
        closedAt: 200 + index,
        pnlUsd: kind === 6 ? -1 : kind === 7 ? 0 : 1,
        feesUsd: 0.1,
        costUsd: 10,
        proceedsUsd: 10,
        pnlPct: 0,
        symbol: 'Paper',
        mint: 'demo',
        exitReason: 'time',
        confidence: null,
      }))
      const recent = windowTrades(pool, trades.toReversed())
      const expected = failureRate(pool, trades)
      if (recent.length === 20) covered.full++
      expect(recent.length).toBe(expected.trades)
      expect(
        recent.length
          ? (recent.filter((row) => row.pnlUsd < 0).length / recent.length) * 100
          : null,
      ).toBe(expected.pct)
      expect(recent.map((row) => row.id)).toEqual(
        trades
          .filter((_, index) => ![1, 2, 3, 4, 5].includes(kinds[index]!))
          .slice(-20)
          .map((row) => row.id),
      )
    },
  )
  expect(covered.full).toBeGreaterThan(50)
})
it('tracks observed work and returns to waiting without manufacturing intermediate steps', () => {
  const base = {
    running: true,
    control: 'agents' as const,
    mode: 'scanning' as const,
    modeDetail: 'Waiting for the next scan.',
    positions: [],
    decisions: [],
    trades: [],
    checking: [],
    comparing: [],
    lastScanAt: 100,
  }
  const coin = { symbol: 'Paper', mint: 'demo' }
  const decision = { ...coin, action: 'skip' as const, reason: 'Not enough buyers.', at: 120 }
  const trade = { ...coin, closedAt: 130, exitReason: 'stop' as const, pnlUsd: -1 }
  expect(currentStep(base, 150).step).toBe('Watching')
  expect(currentStep({ ...base, comparing: [coin] }, 150).step).toBe('Comparing')
  expect(currentStep({ ...base, checking: [coin] }, 150).step).toBe('Checking')
  expect(currentStep({ ...base, mode: 'judging' }, 150).step).toBe('Deciding')
  const skipped = currentStep({ ...base, decisions: [decision] }, 150)
  expect(skipped.step).toBe('Buying or skipping')
  expect(skipped.detail).toContain(decision.reason)
  expect(currentStep({ ...base, positions: [coin] }, 150).step).toBe('In a trade')
  const bought = { ...decision, action: 'buy' as const, reason: 'Both agreed.' }
  const holding = { ...base, positions: [coin], decisions: [bought] }
  expect(currentStep(holding, 150).detail).toContain(bought.reason)
  expect(currentStep(holding, 50000).step).toBe('In a trade')
  expect(currentStep({ ...base, trades: [trade], decisions: [decision] }, 150).step).toBe('Result')
  expect(currentStep({ ...base, trades: [trade] }, 50000).step).toBe('Watching')
  for (const mode of ['paused', 'handed-over', 'idle', 'halted'] as const)
    expect(currentStep({ ...base, mode, checking: [coin] }, 150).step).toBeNull()
})
it('ends each turn at the next switch or at the same pool balance, never the refill', () => {
  const start = { pool: 1, poolUsd: 90 }
  expect(changeDuring(start, { pool: 1, poolUsd: 80 }, 12)).toBe(-10)
  expect(changeDuring(start, { pool: 2, poolUsd: 100 }, 12)).toBe(-78)
  expect(changeDuring(start, undefined, undefined)).toBeNull()
})
it('reports only current switches and keeps break-even trades distinct', () => {
  expect([0, 1, 29999, 30000].map((age) => isNews({ at: 100, from: 'scalp' }, 100 + age))).toEqual([
    true,
    true,
    true,
    false,
  ])
  expect(isNews({ at: 100, from: null }, 100)).toBe(false)
  expect(isNews({ at: 100, from: 'runner' }, 99)).toBe(false)
  expect([-1, 0, 1].map(outcome)).toEqual(['Failed', 'Even', 'Worked'])
})
