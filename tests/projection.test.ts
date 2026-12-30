import { describe, expect, it } from 'vitest'
import { projectBalance } from '../server/projection.ts'
import type { Account, Trade } from '../shared/types.ts'

const DAY = 86_400_000
const NOW = 100 * DAY
const account: Account = {
  strategy: 'scalp',
  startUsd: 100,
  cashUsd: 100,
  dayStartEquityUsd: 100,
  equityUsd: 100,
}
const tradesOver = (days: number, results: number[]): Trade[] =>
  results.map((pnlUsd, index) => ({
    id: String(index),
    strategy: 'scalp',
    mint: 'mint',
    symbol: 'COIN',
    openedAt: NOW - days * DAY + index,
    closedAt: NOW,
    costUsd: 10,
    proceedsUsd: 10 + pnlUsd,
    pnlUsd,
    pnlPct: pnlUsd * 10,
    feesUsd: 0,
    exitReason: 'time',
    confidence: null,
  }))

describe('projectBalance', () => {
  it('refuses to guess from too few trades', () => {
    expect(projectBalance(account, tradesOver(5, [1, 1, 1]), NOW)).toMatchObject({
      balances: [],
      daysToDouble: null,
      trades: 3,
      tradesNeeded: 20,
    })
  })
  it('compounds a steady gain at the observed pace', () => {
    const projection = projectBalance(account, tradesOver(10, Array<number>(20).fill(1)), NOW)
    expect(projection.tradesPerDay).toBeCloseTo(2, 5)
    expect(projection.balances[0]!.middleUsd).toBeCloseTo(100 * 1.01 ** 14, 1)
    expect(projection.daysToDouble).toBeCloseTo(34.8, 1)
  })
  it('shows a losing strategy shrinking, with no doubling date', () => {
    const projection = projectBalance(account, tradesOver(10, Array<number>(20).fill(-1)), NOW)
    expect(projection.daysToDouble).toBeNull()
    expect(projection.balances[1]!.middleUsd).toBeLessThan(60)
  })
  it('gives a wide range when results are mixed', () => {
    const mixed = Array.from({ length: 20 }, (_, index) => (index % 2 ? 5 : -4.5))
    const month = projectBalance(account, tradesOver(10, mixed), NOW).balances[1]!
    expect(month.lowUsd).toBeLessThan(100)
    expect(month.highUsd).toBeGreaterThan(100)
  })
  it('does not multiply a busy first hour by 24', () => {
    expect(
      projectBalance(account, tradesOver(1 / 24, Array<number>(20).fill(1)), NOW).tradesPerDay,
    ).toBe(20)
  })
})
