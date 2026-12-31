import * as fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UsageTracker } from '../server/agents/usage.ts'
import { Desk } from '../server/desk.ts'
import type { CandleBar } from '../server/engine/candles.ts'
import { catchUp, rangeFor } from '../server/engine/downtime.ts'
import { engine as real } from '../server/engine/index.ts'
import { Store } from '../server/store.ts'
import { Terminal } from '../server/terminal.ts'
import { CHART_RANGES } from '../shared/chartRanges.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Position } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { holds } from './properties/check.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const MIN = 60_000
const HOUR = 60 * MIN

/** Pullback: stop at -8%, a third at +12% and +18%, the rest at +25%, 90 minutes at most. */
const held = (over: Partial<Position> = {}): Position => ({
  ...{ id: 'one', strategy: 'pullback', mint: 'M', symbol: 'COIN', pairAddress: null },
  ...{ openedAt: NOON, entryPrice: 1, costUsd: 10, tokens: 10, tokensRemaining: 10 },
  ...{ peakPrice: 1, lastPrice: 1, lastPriceAt: NOON, takeProfitsHit: 0, realizedUsd: 0 },
  ...{ liquidityUsd: 1e6, feesUsd: 0, confidence: null, decisionId: null, icon: null },
  ...over,
})
/** Five-minute candles from low to high, one after another. */
const candles = (ranges: [low: number, high: number][], from = NOON): CandleBar[] =>
  ranges.map(([low, high], index) => ({
    ...{ t: from + index * 5 * MIN, o: (low + high) / 2, h: high, l: low, c: (low + high) / 2 },
    v: null,
  }))
const look = (bars: CandleBar[], over: Partial<Position> = {}, now = NOON + 10 * HOUR) =>
  catchUp(held(over), DEFAULT_SETTINGS, bars, now)

describe('what happened while nobody watched', () => {
  it('finds a stop that was passed, also when the price is up again', () => {
    const { sales } = look(
      candles([
        [0.98, 1.01],
        [0.9, 0.99],
        [1.1, 1.3],
      ]),
    )
    expect(sales).toMatchObject([{ exit: { reason: 'stop', sellFraction: 1 }, at: NOON + 5 * MIN }])
    expect(sales[0]!.price).toBeLessThanOrEqual(0.92)
  })
  it('sells the targets one after another, each as a share of what is left', () => {
    const { sales } = look(
      candles([
        [1.09, 1.13],
        [1.14, 1.19],
        [1.2, 1.26],
      ]),
    )
    expect(sales.map(({ exit }) => exit.reason)).toEqual(Array(3).fill('take-profit'))
    const shares = sales.map(({ exit }) => exit.sellFraction)
    for (const [index, share] of [1 / 3, 1 / 2, 1].entries())
      expect(shares[index]).toBeCloseTo(share, 6)
  })
  it('does not sell a target again that was reached before', () => {
    const { sales } = look(candles([[1.1, 1.13]]), { takeProfitsHit: 1, tokensRemaining: 20 / 3 })
    expect(sales).toEqual([])
  })
  it('sells when the time was over, not when the app came back', () => {
    const quiet = candles(Array.from({ length: 60 }, () => [0.99, 1.01] as [number, number]))
    const { sales } = look(quiet)
    expect(sales).toMatchObject([{ exit: { reason: 'time' } }])
    expect(sales[0]!.at - NOON).toBeLessThanOrEqual(90 * MIN)
  })
  it('ignores what was seen already, and says when there is nothing', () => {
    const before = candles([[0.5, 2]], NOON - 5 * MIN)
    expect(look(before)).toMatchObject({ sales: [], last: null })
  })
  it('looks into the candle in which the prices stopped', () => {
    // An hour long, and the app went away after 40 minutes.
    const seen = { lastPriceAt: NOON + 40 * MIN, lowPrice: 0.97, peakPrice: 1.05 }
    const hours = (low: number, high: number, from = NOON): CandleBar[] => [
      { ...{ t: from, o: 1, l: low, h: high, c: 1 }, v: null },
      { ...{ t: from + HOUR, o: 1, l: 0.99, h: 1.01, c: 1 }, v: null },
    ]
    // Never seen that low, so it was after: the stop of -8% was passed.
    const crash = look(hours(0.8, 1.05), seen)
    expect(crash.sales).toMatchObject([{ exit: { reason: 'stop', sellFraction: 1 } }])
    expect(crash.sales[0]).toMatchObject({ at: seen.lastPriceAt })
    expect(crash.sales[0]!.price).toBeCloseTo(0.92)
    // Nothing new in it.
    expect(look(hours(0.97, 1.05), seen)).toMatchObject({ isFirstUnsure: false })
    // A high never becomes a profit, and a low from before the buy is no loss.
    expect(look(hours(0.97, 1.3), seen)).toMatchObject({ sales: [], isFirstUnsure: true })
    const older = look(hours(0.8, 1.05, NOON - 10 * MIN), seen)
    expect(older).toMatchObject({ sales: [], isFirstUnsure: true })
    const without = { lastPriceAt: seen.lastPriceAt, peakPrice: 1.05 }
    expect(look(hours(0.8, 1.05), without)).toMatchObject({ sales: [], isFirstUnsure: true })
    // Watched to its end: what the app saw counts, not another source.
    const watched = { ...seen, lastPriceAt: NOON + HOUR }
    expect(look(hours(0.8, 1.05), watched)).toMatchObject({ sales: [], isFirstUnsure: false })
  })
  it('never sells more than there is, and nothing after everything is sold', () =>
    holds(
      fc.array(
        fc.tuple(
          fc.double({ min: 0.5, max: 2, noNaN: true }),
          fc.double({ min: 0, max: 0.5, noNaN: true }),
        ),
        {
          minLength: 1,
          maxLength: 30,
        },
      ),
      (steps) => {
        const { sales } = look(candles(steps.map(([low, more]) => [low, low + more])))
        const left = sales.reduce((rest, { exit }) => rest * (1 - exit.sellFraction), 1)
        expect(left).toBeGreaterThanOrEqual(-1e-9)
        const ends = sales.findIndex(({ exit }) => exit.sellFraction >= 1 - 1e-9)
        if (ends >= 0) expect(ends).toBe(sales.length - 1)
        for (const { exit, price } of sales)
          if (exit.reason === 'stop') expect(price).toBeLessThanOrEqual(0.92 + 1e-9)
      },
    ))
  it('asks for candles that reach back far enough', () => {
    for (const minutes of [6, 60, 114, 116, 60 * 22, 60 * 24, 60 * 24 * 5, 60 * 24 * 20]) {
      const { candleMs, candles: count } = CHART_RANGES[rangeFor(minutes * MIN)]
      expect(candleMs * count).toBeGreaterThan(minutes * MIN)
    }
  })
})

const open: Desk[] = []
afterEach(() => open.splice(0).forEach((desk) => desk.shutdown()))
const setup = async (barsSince: (from: number) => Promise<CandleBar[] | null>) => {
  const market = { now: NOON, price: 1 }
  const store = new Store(':memory:')
  const usage = new UsageTracker(store)
  const coin = candidate({ mint: 'M', symbol: 'COIN', priceUsd: 1, launchpadId: 'pump-fun' })
  const paperSold = vi.fn(async () => {})
  const terminal = new Terminal({
    ...{ rows: () => [], coin: async () => coin, bars: async () => [], onChange: () => {} },
    ...{ mayAct: () => true, gestureMs: 0 },
  })
  const desk = new Desk({
    engine: {
      ...real,
      enrich: async (known) => known,
      factCheck: () => null,
      fetchPrices: async (mints) =>
        mints.map((mint) => ({
          ...{ mint, priceUsd: market.price, liquidityUsd: 1e6, at: market.now },
        })),
    },
    ...{ store, usage, terminal },
    coins: { byMint: async () => [coin] },
    judges: {
      ...{ judge: vi.fn(), tune: vi.fn(), steer: vi.fn(), prepare: vi.fn() },
      ...{ chooseStrategy: vi.fn(), activity: [] },
    },
    live: { paperBought: async () => {}, paperSold },
    costPct: async () => 1,
    barsSince: (_position, from) => barsSince(from),
    now: () => market.now,
  })
  open.push(desk)
  desk.takeOver()
  await desk.buyAsUser('M')
  const tick = async () => {
    await desk.priceTick()
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { desk, store, market, tick, paperSold }
}
/** The first candle after the app went away touches the stop of every strategy. */
const crashed = async (from: number) => candles([[0.8, 1.02]], from)

describe('coming back', () => {
  it('sells at the price of then, and at that time, when the stop was passed meanwhile', async () => {
    const { desk, store, market, tick, paperSold } = await setup(crashed)
    market.now += 3 * HOUR
    // The coin has doubled since, and none of that belongs to this trade.
    market.price = 2
    await tick()
    expect(desk.positions).toEqual([])
    const [trade] = store.trades()
    expect(trade).toMatchObject({ exitReason: 'stop', closedAt: NOON })
    expect(trade!.pnlUsd).toBeLessThan(0)
    expect(desk.pool.cashUsd).toBeCloseTo(desk.pool.startUsd + trade!.pnlUsd, 6)
    expect(paperSold).toHaveBeenCalledTimes(1)
  })
  it('does not wait for candles when the price is under the stop right now', async () => {
    const never = vi.fn(() => new Promise<null>(() => {}))
    const { store, market, tick } = await setup(never)
    market.now += 3 * HOUR
    market.price = 0.5
    await tick()
    expect(store.trades()).toMatchObject([{ exitReason: 'stop' }])
    expect(never).not.toHaveBeenCalled()
  })
  it('decides nothing else until it knows, and goes on after a minute without an answer', async () => {
    const never = vi.fn(() => new Promise<null>(() => {}))
    const { desk, market, tick } = await setup(never)
    market.now += 3 * HOUR
    market.price = 2
    await tick()
    market.now += 30_000
    await tick()
    expect(desk.positions[0]!.takeProfitsHit).toBe(0)
    market.now += 31_000
    await tick()
    expect(desk.positions[0]!.takeProfitsHit).toBe(1)
    expect(never).toHaveBeenCalledTimes(1)
  })
  it('says so when it does not believe a candle', async () => {
    const { desk, market, tick } = await setup(async (from) =>
      candles(
        [
          [0.99, 1.01],
          [9.9, 10],
          [0.99, 1.01],
        ],
        from,
      ),
    )
    market.now += 20 * MIN
    await tick()
    expect(desk.positions).toMatchObject([{ takeProfitsHit: 0 }])
    expect(desk.snapshot().feed.some(({ text }) => /Nothing confirms/.test(text))).toBe(true)
  })
  it('goes on with the live price when nothing was passed, and says so when nothing is known', async () => {
    const calm = await setup(async (from) => candles([[0.99, 1.01]], from))
    calm.market.now += 6 * MIN
    await calm.tick()
    expect(calm.desk.positions).toHaveLength(1)
    calm.market.now += 3_000
    calm.market.price = 1.01
    await calm.tick()
    expect(calm.desk.positions[0]!.lastPrice).toBe(1.01)

    const unknown = await setup(async () => null)
    unknown.market.now += 6 * MIN
    await unknown.tick()
    expect(unknown.desk.snapshot().feed.some(({ text }) => /is not known/.test(text))).toBe(true)
    await unknown.tick()
    expect(unknown.desk.positions[0]!.lastPriceAt).toBe(unknown.market.now)
  })
  it('looks back again after a second time away', async () => {
    const looked = vi.fn(async () => null)
    const { market, tick } = await setup(looked)
    for (const minutes of [10, 20]) {
      market.now += minutes * MIN
      await tick()
      await tick()
    }
    expect(looked).toHaveBeenCalledTimes(2)
  })
})
