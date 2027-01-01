import { RULES } from '../../shared/playbook.ts'
import { describe, expect, it } from 'vitest'
import {
  byChance,
  fixedLook,
  judge,
  looksAhead,
  measure,
  randomFrom,
  replay,
  shareOf,
  stagesOf,
} from '../../server/engine/lab.ts'
import type { LabStrategy, LabTrade, Series } from '../../server/engine/lab.ts'
import type { CandleBar } from '../../server/engine/candles.ts'
import type { ExitPlan } from '../../shared/types.ts'

const START = Date.UTC(2026, 6, 1)
const STEP = 5 * 60_000
const DAY = 24 * 60 * 60_000
const EXIT: ExitPlan = {
  stopPct: 8,
  takeProfits: [{ atPct: 10, sellFraction: 1 }],
  trail: null,
  maxHoldMinutes: 60,
}
const COSTS = { costPct: 1.6, isOnce: false }

/** Prices that go nowhere on average. A planted edge lifts them after three falls in a row. */
function madeUp(seed: number, edgePct = 0, coins = 40, length = 400): Series[] {
  const random = randomFrom(seed)
  return Array.from({ length: coins }, (_, coin) => {
    const state = { price: 1, falls: 0, lift: 0 }
    const bars = Array.from({ length }, (_bar, index): CandleBar => {
      const isLifted = state.lift > 0
      const move = (random() - 0.5) * 0.03 + (isLifted ? edgePct / 100 : 0)
      state.lift = Math.max(0, state.lift - 1)
      const [open, close] = [state.price, state.price * (1 + move)]
      state.price = close
      state.falls = close < open ? state.falls + 1 : 0
      if (state.falls === 3) state.lift = 10
      const [high, low] = [Math.max(open, close) * 1.002, Math.min(open, close) * 0.998]
      // On different days, because one good day proves nothing.
      const at = START + (coin % 20) * DAY + index * STEP
      return { t: at, o: open, h: high, l: low, c: close, v: 1 }
    })
    return { mint: `Coin${coin}`, bars }
  })
}
const isFall = (bar: CandleBar | undefined) => bar !== undefined && bar.c < bar.o
const afterFalls: LabStrategy = {
  name: 'after three falls',
  exit: EXIT,
  wants: (bars, index) =>
    [0, 1, 2].every((back) => isFall(bars[index - back])) && !isFall(bars[index - 3]),
}

describe('the backtester', () => {
  it('finds an edge that was planted', () => {
    const found = judge(afterFalls, madeUp(1, 1), COSTS, 100)
    expect(found.hasPassed, found.why).toBe(true)
    expect(found.averagePct).toBeGreaterThan(3)
  })
  it('finds nothing in random prices, in 40 markets in a row', () => {
    const free = { costPct: 0, isOnce: false }
    const markets = Array.from({ length: 40 }, (_, seed) => madeUp(seed + 100, 0, 20, 200))
    const passed = markets.filter((series) => judge(afterFalls, series, free, 20).hasPassed)
    // Even without costs. One in twenty may pass by luck.
    expect(passed.length).toBeLessThanOrEqual(4)
    const paid = markets.filter((series) => judge(afterFalls, series, COSTS, 20).hasPassed)
    expect(paid).toHaveLength(0)
  })
  it('catches a strategy that knows what comes next', () => {
    const cheat: LabStrategy = {
      name: 'cheat',
      exit: EXIT,
      wants: (bars, index) => (bars[index + 3]?.c ?? 0) > bars[index]!.c * 1.02,
    }
    const series = madeUp(3)
    expect(measure(replay(cheat, series, COSTS)).averagePct).toBeGreaterThan(0)
    expect(looksAhead(cheat, series)).toBe(true)
    expect(judge(cheat, series, COSTS, 20)).toMatchObject({ hasPassed: false })
    expect(looksAhead(afterFalls, series)).toBe(false)
  })
})

describe('a result that only looks good', () => {
  const trade = (mint: string, day: number, resultPct: number): LabTrade => ({
    ...{ mint, resultPct, openedAt: START + day * DAY, closedAt: START + day * DAY + STEP },
  })
  it('is not sure when one good day of the whole market made it', () => {
    // 200 different coins, 20 on each of ten days. On one day everything rose.
    const trades = Array.from({ length: 200 }, (_, index) =>
      trade(`Coin${index}`, index % 10, index % 10 === 0 ? 30 + (index % 7) : (index % 5) - 2),
    )
    const found = measure(trades)
    expect(found).toMatchObject({ trades: 200, coins: 200, days: 10 })
    expect(found.averagePct!).toBeGreaterThan(3)
    expect(found.surelyAbovePct!).toBeLessThan(0)
    // The same results, spread evenly over the days, are no luck.
    const spread = trades.map((own, index) => ({ ...own, openedAt: START + (index % 41) * DAY }))
    expect(measure(spread).surelyAbovePct!).toBeGreaterThan(0)
  })
  it('hardly ever passes by luck, also when all coins share the moves of the market', () => {
    const HOUR = 60 * 60_000
    const hours = 24 * 40
    const exit: ExitPlan = { ...EXIT, takeProfits: [], stopPct: 15, maxHoldMinutes: 24 * 60 }
    const daily: LabStrategy = { name: 'daily', exit, wants: (_bars, hour) => hour % 72 === 41 }
    const runs = Array.from({ length: 40 }, (_, run) => {
      const random = randomFrom(run + 1)
      const shared = Array.from({ length: hours }, () => random() - 0.5)
      return Array.from({ length: 25 }, (_coin, coin): Series => {
        const state = { price: 1 }
        const bars = Array.from({ length: hours }, (_hour, hour): CandleBar => {
          const open = state.price
          state.price = open * (1 + 0.03 * shared[hour]! + 0.02 * (random() - 0.5))
          const [high, low] = [Math.max(open, state.price), Math.min(open, state.price)]
          return { t: START + hour * HOUR, o: open, h: high, l: low, c: state.price, v: 1 }
        })
        return { mint: `Coin${coin}`, bars }
      })
    })
    const passed = runs.filter(
      (series) => judge(daily, series, { costPct: 0, isOnce: false }, 50).hasPassed,
    )
    // Before whole days were drawn as well, 30% of such markets passed.
    expect(passed.length).toBeLessThanOrEqual(3)
  }, 30_000)
  const first: LabStrategy = { name: 'first', exit: EXIT, wants: (_bars, index) => index === 0 }
  const market = (coins: number, days: number, closeOf: (coin: number) => number): Series[] =>
    Array.from({ length: coins }, (_, coin) => ({
      mint: `Coin${coin}`,
      bars: [100, 100, closeOf(coin), closeOf(coin)].map((close, index, all) => {
        const open = all[index - 1] ?? close
        return {
          ...{ t: START + (coin % days) * DAY + index * STEP, o: open, c: close, v: 1 },
          ...{ h: Math.max(open, close), l: Math.min(open, close) },
        }
      }),
    }))
  const free = { costPct: 0, isOnce: true }
  it('is not known while it bought on a few days only', () => {
    const rising = (days: number) =>
      judge(
        first,
        market(60, days, () => 105),
        free,
        50,
      )
    expect(rising(7)).toMatchObject({ hasPassed: false, isKnown: false })
    expect(rising(7).why).toContain('7 of the 8 different days')
    expect(rising(20).days).toBe(20)
  })
  it('does not pass when three coins made all of it', () => {
    const lucky = (coin: number) => (coin < 3 ? 109 : 99.99 + (coin % 2) / 100)
    const found = judge(first, market(60, 20, lucky), { ...free, surePct: 51 }, 50)
    expect(found.averagePct!).toBeGreaterThan(0)
    expect(found.hasPassed).toBe(false)
    expect(found.why).toBe('Without its 3 best coins it loses money.')
  })
  it('asks for more at every later look at the future', () => {
    expect([1, 2, 3, 4].map(shareOf).reduce((sum, share) => sum + share, 0)).toBeLessThan(1)
    expect(fixedLook(49, 50)).toBeNull()
    expect(fixedLook(74, 50)).toEqual({ size: 50, look: 1 })
    expect(fixedLook(75, 50)).toEqual({ size: 75, look: 2 })
    const series = market(74, 20, (coin) => 103 + (coin % 3))
    const future = { ...free, futureMinutes: 5 }
    const quick = { ...first, exit: { ...EXIT, maxHoldMinutes: 10 } }
    // Only the first 50 that closed count, until there are 75.
    expect(judge(quick, series, future, 50).trades).toBe(50)
    const late = { ...future, settledBefore: START + 15 * DAY }
    expect(judge(quick, series, late, 60).isKnown).toBe(false)
  })
})

describe('one trade', () => {
  const bar = (
    index: number,
    open: number,
    high: number,
    low: number,
    close: number,
  ): CandleBar => ({
    ...{ t: START + index * STEP, o: open, h: high, l: low, c: close, v: 1 },
  })
  const buyAtOnce: LabStrategy = { name: 'now', exit: EXIT, wants: (_bars, index) => index === 0 }
  const resultOf = (...bars: CandleBar[]) =>
    replay(buyAtOnce, [{ mint: 'A', bars }], { costPct: 1, isOnce: true })[0]!.resultPct
  const signal = bar(0, 50, 50, 50, 50)
  it('is bought at the next opening price and pays its costs', () => {
    expect(resultOf(signal, bar(1, 100, 111, 99, 105))).toBeCloseTo(9)
  })
  it('counts the stop first when a candle holds both, and a gap at its real price', () => {
    // At the stop it gets a little less than the price, because a falling price does not wait.
    const atStop = (price: number) => price * (1 - RULES.stopSlipPct / 100) - 100 - 1
    expect(resultOf(signal, bar(1, 100, 120, 90, 110))).toBeCloseTo(atStop(92))
    expect(resultOf(signal, bar(1, 100, 101, 99, 100), bar(2, 60, 60, 60, 60))).toBeCloseTo(
      atStop(60),
    )
  })
  it('that is still open at the end is worth its last price', () => {
    expect(resultOf(signal, bar(1, 100, 105, 99, 104))).toBeCloseTo(3)
  })
  it('never uses a price from after its period', () => {
    const bars = [signal, bar(1, 100, 101, 99, 100), bar(2, 100, 150, 99, 150)]
    const period = { from: START, to: START + 2 * STEP }
    const [trade] = replay(buyAtOnce, [{ mint: 'A', bars }], { costPct: 1, isOnce: true, period })
    expect(trade!.resultPct).toBeCloseTo(-1)
  })
  it('leaves at the next opening price when its reason is gone, unless the stop came first', () => {
    const leaves: LabStrategy = { ...buyAtOnce, leaves: (bars, index) => bars[index]!.c === 97 }
    const run = (...bars: CandleBar[]) =>
      replay(leaves, [{ mint: 'A', bars }], { costPct: 1, isOnce: true })[0]!
    const gone = run(signal, bar(1, 100, 101, 96, 97), bar(2, 95, 200, 95, 200))
    expect(gone.resultPct).toBeCloseTo(-6)
    expect(gone.closedAt).toBe(START + 2 * STEP)
    expect(run(signal, bar(1, 100, 101, 90, 97), bar(2, 95, 95, 95, 95)).resultPct).toBeCloseTo(
      92 * (1 - RULES.stopSlipPct / 100) - 101,
    )
    const cheat: LabStrategy = { ...afterFalls, leaves: (bars, index) => index + 1 < bars.length }
    expect(looksAhead(cheat, madeUp(1))).toBe(true)
  })
  it('is only compared with random buying at moments when it could have bought too', () => {
    const late: LabStrategy = { ...afterFalls, may: (_bars, index) => index >= 200 }
    const series = madeUp(1)
    const chance = byChance(late, series, COSTS)
    expect(chance.length).toBeGreaterThan(50)
    for (const { openedAt } of [...chance, ...replay(late, series, COSTS)])
      expect(openedAt).toBeGreaterThan(START + 200 * STEP)
  })
  it('has to beat holding something else at the same times', () => {
    const series = madeUp(1, 1)
    const priced = (growth: number, mint: string): Series => ({
      mint,
      bars: Array.from({ length: 6_200 }, (_, index) => {
        const price = growth ** index
        return bar(index, price, price, price, price)
      }),
    })
    const passed = (other: Series) => judge(afterFalls, series, COSTS, 100, [other])
    expect(passed(priced(1, 'Flat')).hasPassed).toBe(true)
    expect(passed(priced(1.01, 'Rocket')).why).toBe('It did not beat holding Rocket.')
    // The same trades, with more wins asked for than there are.
    const wonPct = judge(afterFalls, series, COSTS, 100).wonPct!
    const asking = (leastWonPct: number) =>
      judge(afterFalls, series, { ...COSTS, leastWonPct }, 100)
    expect(asking(wonPct).hasPassed).toBe(true)
    expect(asking(wonPct + 0.01)).toMatchObject({ hasPassed: false, isKnown: true })
    expect(asking(wonPct + 0.01).why).toMatch(/of its trades won, and it needs/)
    // Being less sure asks for less, and never changes what was really made.
    const trades = replay(afterFalls, series, COSTS)
    const [strict, usual, longer] = [99, 95, 70].map((surePct) => measure(trades, 1, surePct))
    expect(measure(trades)).toEqual(usual)
    expect(longer!.surelyAbovePct!).toBeGreaterThan(usual!.surelyAbovePct!)
    expect(usual!.surelyAbovePct!).toBeGreaterThan(strict!.surelyAbovePct!)
    expect(longer!.averagePct).toBe(usual!.averagePct)
    // Without its prices for all of the time nobody knows, so it does not pass.
    const short = { mint: 'Short', bars: priced(1, 'Short').bars.slice(600) }
    expect(passed(short)).toMatchObject({ hasPassed: false, insteadPct: { Short: null } })
  })
  it('is only bought once when that is the rule', () => {
    const always: LabStrategy = { ...buyAtOnce, wants: () => true }
    const series = madeUp(5, 0, 3, 100)
    expect(replay(always, series, { costPct: 1, isOnce: true })).toHaveLength(3)
    const trades = replay(always, series, { costPct: 1, isOnce: false })
    expect(trades.length).toBeGreaterThan(9)
    for (const [index, trade] of trades.entries()) {
      const next = trades[index + 1]
      if (next?.mint === trade.mint) expect(next.openedAt).toBeGreaterThan(trade.closedAt)
    }
  })
})

it('leaves the newest fifth of the time out of both tests', () => {
  expect(stagesOf(0, 80)).toEqual({ first: { from: 0, to: 60 }, second: { from: 60, to: 80 } })
  // The start moves on with the days, the hidden part does not, so the second part never runs dry.
  const later = stagesOf(37, 80).second
  expect(later.to).toBe(80)
  expect(later.to - later.from).toBeCloseTo(10.75)
})
it('is less sure when all trades are in a few coins', () => {
  const results = Array.from({ length: 40 }, (_, index) => (index < 24 ? 5 : -5))
  const trade = (coin: number, index: number): LabTrade => {
    const openedAt = index * DAY
    return { mint: `Coin${coin}`, resultPct: results[index]!, openedAt, closedAt: openedAt + 1 }
  }
  const apart = measure(results.map((_result, index) => trade(index, index)))
  const same = measure(results.map((_result, index) => trade(Math.floor(index / 8), index)))
  expect(same.averagePct).toBe(apart.averagePct)
  expect(same.surelyAbovePct!).toBeLessThan(apart.surelyAbovePct!)
})
