import { describe, expect, it } from 'vitest'
import {
  ENOUGH_TRADES,
  LONG_WIN_RATE,
  SURE_PCT,
  WIN_RATE,
  describeProfit,
  profitVerdict,
} from '../shared/profit.ts'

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
  it.each([
    ['too early', 100, 50, 99, ENOUGH_TRADES - 1],
    ['profitable', LONG_WIN_RATE.profitable, 20, SURE_PCT, 50],
    ['wins too few', LONG_WIN_RATE.profitable - 0.1, 20, 100, 50],
    ['maybe luck', 90, 20, SURE_PCT - 0.1, 50],
    ['losses too large', 90, -1, 10, 50],
    ['losing', 35, -1, 10, 50],
  ])('a longer trade is %s at %s%% wins, $%s and %s%% sure', (verdict, won, net, sure, trades) => {
    const longer = { ...stats(won, net, trades), confidenceProfitablePct: sure }
    expect(profitVerdict(longer, 'swing')).toBe(verdict)
    expect(profitVerdict(longer, 'hold')).toBe(verdict)
  })
  it('few wins still count against a day strategy, however sure it is', () => {
    const day = { ...stats(35, 20), confidenceProfitablePct: 99 }
    expect(profitVerdict(day)).toBe('wins too few')
  })
  it('names the share that a trade of its kind needs', () => {
    expect(describeProfit(stats(55, 20), 'hold')).toMatch(/It needs 60%/)
    expect(describeProfit(stats(45, 20))).toMatch(/It needs 50%/)
  })
})
