import { describe, expect, it } from 'vitest'
import { ENOUGH_TRADES, WIN_RATE, describeProfit, profitVerdict } from '../shared/profit.ts'

const stats = (winRatePct: number | null, netPnlUsd: number, trades = ENOUGH_TRADES) => ({
  ...{ trades, winRatePct, netPnlUsd },
})
describe('whether trading makes money', () => {
  it.each([
    ['too early', 100, 50, ENOUGH_TRADES - 1],
    ['too early', null, 0, 0],
    ['profitable', WIN_RATE.profitable, 0.01, 20],
    ['losses too large', 90, -5, 50],
    ['losses too large', 60, 0, 50],
    ['wins too few', WIN_RATE.profitable - 0.1, 20, 50],
    ['losing', 30, -20, 50],
  ])('%s at %s%% wins and $%s', (verdict, won, net, trades) => {
    expect(profitVerdict(stats(won, net, trades))).toBe(verdict)
  })
  it('never calls a loss a success, whatever the win rate', () => {
    expect(describeProfit(stats(95, -1))).toMatch(/^Not profitable/)
  })
})
