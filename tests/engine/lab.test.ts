import { describe, expect, it } from 'vitest'
import {
  byChance,
  judge,
  looksAhead,
  measure,
  randomFrom,
  replay,
  stagesOf,
} from '../../server/engine/lab.ts'
import type { LabStrategy, Series } from '../../server/engine/lab.ts'
import type { CandleBar } from '../../server/engine/candles.ts'
import type { ExitPlan } from '../../shared/types.ts'

const START = Date.UTC(2026, 6, 1)
const STEP = 5 * 60_000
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
      return { t: START + index * STEP, o: open, h: high, l: low, c: close, v: 1 }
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
    expect(resultOf(signal, bar(1, 100, 120, 90, 110))).toBeCloseTo(-9)
    expect(resultOf(signal, bar(1, 100, 101, 99, 100), bar(2, 60, 60, 60, 60))).toBeCloseTo(-41)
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
    expect(run(signal, bar(1, 100, 101, 90, 97), bar(2, 95, 95, 95, 95)).resultPct).toBeCloseTo(-9)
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
      bars: Array.from({ length: 400 }, (_, index) => {
        const price = growth ** index
        return bar(index, price, price, price, price)
      }),
    })
    const passed = (other: Series) => judge(afterFalls, series, COSTS, 100, [other])
    expect(passed(priced(1, 'Flat')).hasPassed).toBe(true)
    expect(passed(priced(1.05, 'Rocket')).why).toBe('It did not beat holding Rocket.')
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
    const short = { mint: 'Short', bars: priced(1, 'Short').bars.slice(200) }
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
  const trade = (mint: string, resultPct: number) => ({ mint, resultPct, openedAt: 0, closedAt: 1 })
  const results = Array.from({ length: 40 }, (_, index) => (index < 24 ? 5 : -5))
  const apart = measure(results.map((result, index) => trade(`Coin${index}`, result)))
  const same = measure(
    results.map((result, index) => trade(`Coin${Math.floor(index / 8)}`, result)),
  )
  expect(same.averagePct).toBe(apart.averagePct)
  expect(same.surelyAbovePct!).toBeLessThan(apart.surelyAbovePct!)
})
