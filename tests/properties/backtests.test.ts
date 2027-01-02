import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { edgeOf, monteCarlo, shareOfPool } from '../../server/engine/edge.ts'
import { randomFrom } from '../../server/engine/lab.ts'
import type { Horizon } from '../../shared/backtests.ts'
import type { LabTrade, Series } from '../../server/engine/lab.ts'
import { exitFor, summary, testAll } from '../../server/backtests.ts'
import { HORIZONS, MONTE_CARLO_TRADES } from '../../shared/backtests.ts'
import { emptyBelowUsd } from '../../shared/playbook.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import { holds } from './check.ts'
import { DeskWorld } from './deskWorld.ts'

const DAY = 24 * 60 * 60_000
const START = Date.UTC(2026, 6, 1)
/** Trades with a known average, on many coins and days. */
const made = (count: number, averagePct: number, seed = 1, spread = 10): LabTrade[] => {
  const random = randomFrom(seed)
  return Array.from({ length: count }, (_, index) => {
    const openedAt = START + Math.floor(random() * 90) * DAY + index
    const resultPct = Math.max(-100, averagePct + (random() - 0.5) * 2 * spread)
    return { mint: `coin${Math.floor(random() * 60)}`, openedAt, closedAt: openedAt + 1, resultPct }
  })
}

it('says losing and promising only when it is sure, and nothing with few trades', async () => {
  const seen = { promising: 0, losing: 0 }
  await holds(
    fc.record({ averagePct: fc.constantFrom(-5, 5), seed: fc.nat(9_999) }),
    ({ averagePct, seed }) => {
      const edge = edgeOf(made(600, averagePct, seed), 14)
      expect(edge.verdict).toBe(averagePct > 0 ? 'promising' : 'losing')
      if (averagePct > 0) seen.promising++
      else seen.losing++
      expect(edge.lowPct!).toBeLessThan(edge.expectedPct!)
      expect(edge.highPct!).toBeGreaterThan(edge.expectedPct!)
      expect(edgeOf(made(99, averagePct, seed), 14).verdict).toBe('early')
    },
    16,
  )
  expect(Math.min(seen.promising, seen.losing)).toBeGreaterThan(3)
}, 30_000)

it('hardly ever calls luck promising, also when many strategies are tried', () => {
  const lucky = Array.from({ length: 60 }, (_, seed) => edgeOf(made(300, 0, seed, 30), 14)).filter(
    ({ verdict }) => verdict === 'promising',
  )
  expect(lucky.length).toBeLessThanOrEqual(1)
}, 30_000)

it('does not call a strategy promising that lives from a few lucky coins', () => {
  const lucky = made(400, -2).map((trade) =>
    ['coin1', 'coin2', 'coin3'].includes(trade.mint) ? { ...trade, resultPct: 400 } : trade,
  )
  // With so little asked, only the rule about the best coins can refuse it.
  const edge = edgeOf(lucky, 0.08)
  expect(edge.expectedPct!).toBeGreaterThan(0)
  expect(edge.withoutBestPct!).toBeLessThan(0)
  expect(edge.verdict).not.toBe('promising')
})

it('shows no risk before there are enough trades', () => {
  const few = made(MONTE_CARLO_TRADES - 1, 1)
  expect(monteCarlo(few, DEFAULT_SETTINGS, 10, { paths: 10 })).toBeNull()
  expect(monteCarlo([...few, few[0]!], DEFAULT_SETTINGS, 10, { paths: 10 })).not.toBeNull()
})

it('works out the pool as a slow calculation does when every trade is the same', async () => {
  await holds(
    fc.record({
      resultPct: fc.integer({ min: -60, max: 60 }),
      stopPct: fc.integer({ min: 5, max: 30 }),
    }),
    ({ resultPct, stopPct }) => {
      const same = made(MONTE_CARLO_TRADES, 0).map((trade) => ({ ...trade, resultPct }))
      const risk = monteCarlo(same, DEFAULT_SETTINGS, stopPct, { paths: 3 })!
      const share = shareOfPool(DEFAULT_SETTINGS, stopPct)
      const slow = Array.from({ length: 100 }).reduce<number>(
        (usd) =>
          usd < emptyBelowUsd(DEFAULT_SETTINGS) ? usd : usd * (1 + (share * resultPct) / 100),
        DEFAULT_SETTINGS.poolStartUsd,
      )
      const last = risk.bands.at(-1)!
      for (const end of [last.low, last.middle, last.high]) expect(end).toBeCloseTo(slow, 6)
      expect(risk.losesPct).toBe(resultPct < 0 ? 100 : 0)
      expect(risk.usualFallPct).toBeCloseTo(
        Math.max(0, 1 - slow / DEFAULT_SETTINGS.poolStartUsd) * 100,
        6,
      )
    },
    40,
  )
})

it('draws whole days, so a day on which all coins fall together is felt', () => {
  const days = Array.from({ length: 50 }, (_, day) => day)
  const together = days.flatMap((day) =>
    Array.from({ length: 20 }, (_, index) => ({
      ...{
        mint: `c${index}`,
        openedAt: START + day * DAY + index,
        closedAt: START + day * DAY + 99,
      },
      resultPct: day % 2 ? 10 : -10,
    })),
  )
  const apart = together.map((trade, index) => ({ ...trade, resultPct: index % 2 ? 10 : -10 }))
  const fall = (trades: LabTrade[]) =>
    monteCarlo(trades, DEFAULT_SETTINGS, 10, { paths: 500 })!.usualFallPct
  expect(fall(together)).toBeGreaterThan(2 * fall(apart))
})

const coin = (mint: string, last: number): Series => ({
  mint,
  bars: Array.from({ length: 200 }, (_, index) => ({
    ...{ t: START + index * 5 * 60_000, v: 1 },
    ...{ o: 1, h: 1, l: index === 199 ? last : 1, c: index === 199 ? last : 1 },
  })),
})
it('tests every strategy on every coin, charges costs, and counts apart what came after finding it', () => {
  const exit = { stopPct: 10, takeProfits: [], trail: null, maxHoldMinutes: 60 }
  const always = (name: string) => ({ name, exit, wants: () => true })
  const coins = [coin('found', 1), coin('unknown', 1)]
  const group = { strategies: [always('One: a'), always('Two: b')], minutes: 5 }
  const tested = testAll([{ group, coins }])
  expect(
    tested
      .filter(({ horizon }) => horizon === 'day')
      .map(({ name, trades }) => [name, new Set(trades.map(({ mint }) => mint)).size]),
  ).toEqual([
    ['One', 2],
    ['Two', 2],
  ])
  // The price never moved, so what is left is exactly what trading costs.
  for (const { trades } of tested)
    for (const { resultPct } of trades) expect(resultPct).toBeLessThan(-1.6)
  const foundAt = START + 100 * 5 * 60_000
  const run = summary(tested, new Map([['found', foundAt]]), DEFAULT_SETTINGS, 1)
  const after = tested[0]!.trades.filter(
    ({ mint, openedAt }) => mint === 'found' && openedAt >= foundAt,
  )
  expect(after.length).toBeGreaterThan(0)
  expect(run.strategies[0]!.listed.trades).toBe(after.length)
  expect(run.trades).toBe(tested.reduce((total, { trades }) => total + trades.length, 0))
})

it('tests every length, and only counts a trade whose whole time has passed', async () => {
  const lengths = Object.keys(HORIZONS) as Horizon[]
  const seen = new Set<Horizon>()
  await holds(
    fc.record({ days: fc.integer({ min: 2, max: 450 }), stopPct: fc.integer({ min: 5, max: 20 }) }),
    ({ days, stopPct }) => {
      const bars = Array.from({ length: days }, (_, day) => ({
        ...{ t: START + day * DAY, o: 1, h: 1, l: 1, c: 1, v: 1 },
      }))
      const exit = { stopPct, takeProfits: [], trail: null, maxHoldMinutes: 600 }
      const group = { strategies: [{ name: 'All: x', exit, wants: () => true }], minutes: 1_440 }
      const tested = testAll([{ group, coins: [{ mint: 'one', bars }] }])
      expect(tested.map(({ horizon }) => horizon)).toEqual(lengths)
      const newest = bars.at(-1)!.t
      for (const { horizon, trades } of tested) {
        const most = exitFor(exit, horizon).maxHoldMinutes * 60_000
        expect(most).toBeLessThanOrEqual(HORIZONS[horizon].days * DAY)
        for (const { openedAt } of trades) expect(openedAt + most).toBeLessThanOrEqual(newest)
        if (trades.length) seen.add(horizon)
      }
    },
    60,
  )
  expect(seen.size).toBe(lengths.length)
})

it('buys nothing by itself before the first tests are done', async () => {
  const world = new DeskWorld()
  const first = { isWaiting: true }
  world.whyWait = () => (first.isWaiting ? 'Testing first.' : null)
  world.desk.start()
  await world.scan()
  expect(world.asked).toEqual([])
  expect(world.desk.snapshot().modeDetail).toBe('Testing first.')
  first.isWaiting = false
  world.now += 60_000
  await world.scan()
  expect(world.asked.length).toBeGreaterThan(0)
})
