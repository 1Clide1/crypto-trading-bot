import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  analytics,
  capBandsFromTrades,
  confidenceProfitablePct,
} from '../../server/engine/analytics.ts'
import { engine } from '../../server/engine/index.ts'
import { STRATEGIES, strategyById } from '../../server/engine/strategies.ts'
import { questionOf } from '../../shared/tradeQuestion.ts'
import { PickRecord } from '../../server/pickRecord.ts'
import { projectBalance } from '../../server/projection.ts'
import { Store } from '../../server/store.ts'
import { Tryouts } from '../../server/tryouts.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { RankedCoin, StrategyId, Trade } from '../../shared/types.ts'
import { candidate } from '../engine/helpers.ts'
import { anySize, between, holds } from './check.ts'
import { START, strategies } from './inputs.ts'
import { answer } from './deskWorld.ts'

const SECOND = 1_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const near = (actual: number | null, expected: number | null) => {
  if (actual === null || expected === null) return expect(actual).toBe(expected)
  const apart = Math.abs(actual - expected)
  expect(apart).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(expected)))
}
const average = (values: number[]) =>
  values.length ? values.reduce((total, value) => total + value, 0) / values.length : null
const shareOf = <Item>(items: Item[], isCounted: (item: Item) => boolean) =>
  items.length ? (100 * items.filter(isCounted).length) / items.length : null

const trades = (minLength = 0) =>
  fc
    .array(
      fc.record({
        strategy: strategies,
        costUsd: between(5, 100),
        pnlPct: between(-100, 200).map((pct) => Number(pct.toFixed(4))),
        openedAfter: fc.nat(30 * DAY),
        heldMs: fc.nat(6 * HOUR),
        exitReason: fc.constantFrom('stop' as const, 'trail' as const, 'time' as const),
        entryMcapUsd: fc.option(anySize(1e4, 1e9), { nil: undefined }),
      }),
      { minLength, maxLength: 60, size: 'max' },
    )
    .map((list) =>
      list.map(({ openedAfter, heldMs, pnlPct, costUsd, entryMcapUsd, ...rest }, index): Trade => {
        const pnlUsd = (costUsd * pnlPct) / 100
        return {
          ...rest,
          ...(entryMcapUsd === undefined ? {} : { entryMcapUsd }),
          id: String(index),
          mint: String(index),
          symbol: 'COIN',
          openedAt: START + openedAfter,
          closedAt: START + openedAfter + heldMs,
          costUsd,
          pnlPct,
          pnlUsd,
          proceedsUsd: costUsd + pnlUsd,
          feesUsd: 1,
          confidence: 0.7,
        }
      }),
    )
const tradeOf = (index: number): Trade => ({
  ...{ id: String(index), strategy: 'scalp', mint: 'mint', symbol: 'COIN', openedAt: START },
  ...{ closedAt: START, costUsd: 10, proceedsUsd: 10, pnlUsd: 0, pnlPct: 0, feesUsd: 0 },
  ...{ exitReason: 'time', confidence: null },
})
const reportOf = (list: Trade[], poolStartUsd = 100) =>
  analytics({
    trades: list,
    equity: [],
    decisions: [],
    settings: { ...DEFAULT_SETTINGS, poolStartUsd },
    now: START + 60 * DAY,
  })

/** Student's t by adding up thin slices of its density. Slow, but hard to get wrong. */
function slowConfidence(values: number[]) {
  const mean = average(values)!
  const spread = Math.sqrt(
    values.reduce((total, value) => total + (value - mean) ** 2, 0) / (values.length - 1),
  )
  const freedom = values.length - 1
  const end = Math.atan(mean / (spread / Math.sqrt(values.length)) / Math.sqrt(freedom))
  const slices = 20_000
  const area = (to: number) => {
    const width = (to + Math.PI / 2) / slices
    return Array.from(
      { length: slices },
      (_, index) => Math.cos(-Math.PI / 2 + (index + 0.5) * width) ** (freedom - 1) * width,
    ).reduce((total, slice) => total + slice, 0)
  }
  return (100 * area(end)) / area(Math.PI / 2)
}

describe('statistics equal a simple calculation', () => {
  it('results per strategy', () =>
    holds(trades(), (list) => {
      const { strategies: stats } = reportOf(list)
      expect(stats.reduce((total, one) => total + one.trades, 0)).toBe(list.length)
      for (const one of stats) {
        const own = list.filter(({ strategy }) => strategy === one.strategy)
        const won = own.filter(({ pnlUsd }) => pnlUsd > 0)
        const lost = own.filter(({ pnlUsd }) => pnlUsd <= 0)
        const sum = (of: Trade[]) => of.reduce((total, { pnlUsd }) => total + pnlUsd, 0)
        expect([one.trades, one.wins, one.losses]).toEqual([own.length, won.length, lost.length])
        near(one.netPnlUsd, sum(own))
        near(
          one.winRatePct,
          shareOf(own, ({ pnlUsd }) => pnlUsd > 0),
        )
        near(one.avgPnlPct, average(own.map(({ pnlPct }) => pnlPct)))
        near(one.avgWinPct, average(won.map(({ pnlPct }) => pnlPct)))
        near(one.avgLossPct, average(lost.map(({ pnlPct }) => pnlPct)))
        if (sum(lost) < 0) near(one.profitFactor, sum(won) / -sum(lost))
        near(
          one.byExit.reduce((total, { pnlUsd }) => total + pnlUsd, 0),
          sum(own),
        )
      }
    }))
  it('results by market cap count each known coin once, and no unknown one', () =>
    holds(trades(), (list) => {
      const known = list.filter(({ entryMcapUsd }) => entryMcapUsd !== undefined)
      const bands = capBandsFromTrades(list)
      expect(bands.reduce((total, band) => total + band.trades, 0)).toBe(known.length)
      near(
        bands.reduce((total, band) => total + band.netPnlUsd, 0),
        known.reduce((total, { pnlUsd }) => total + pnlUsd, 0),
      )
    }))
  it('the worst fall from a peak', () =>
    holds(fc.array(between(1, 1_000), { minLength: 1, maxLength: 40 }), (values) => {
      // Each trade takes the money from one value to the next.
      const list = values.slice(1).map((value, index) => ({
        ...tradeOf(index),
        pnlUsd: value - values[index]!,
        closedAt: START + index,
      }))
      const falls = values.flatMap((peak, index) =>
        values.slice(index).map((later) => ((peak - later) / peak) * 100),
      )
      const stats = reportOf(list, values[0]).strategies.find(
        ({ strategy }) => strategy === 'scalp',
      )!
      near(stats.maxDrawdownPct, Math.max(0, ...falls))
    }))
  it('how sure the average is above zero', () =>
    holds(
      fc.array(between(-30, 40), { minLength: 20, maxLength: 60, size: 'max' }),
      (values) => {
        if (new Set(values).size < 2) return
        expect(Math.abs(confidenceProfitablePct(values)! - slowConfidence(values))).toBeLessThan(
          0.01,
        )
      },
      40,
    ))
  it('how well the agents’ odds came true', () =>
    holds(
      fc.array(fc.record({ odds: between(0, 1), outcome: fc.option(fc.boolean()) }), {
        maxLength: 60,
      }),
      (list) => {
        const { judges } = analytics({
          trades: [],
          equity: [],
          settings: DEFAULT_SETTINGS,
          now: START,
          decisions: list.map(({ odds, outcome }, index) => ({
            id: String(index),
            at: START,
            mint: 'coin',
            symbol: 'COIN',
            priceUsd: 1,
            score: 80,
            answers: [answer('claude', odds)],
            failures: [],
            confidence: odds,
            action: 'skip',
            reason: '',
            strategies: [],
            outcome,
            resolvedAt: START,
          })),
        })
        const graded = list.filter(({ outcome }) => outcome !== null)
        const claude = judges.find(({ provider }) => provider === 'claude')!
        expect(claude.resolved).toBe(graded.length)
        near(
          claude.brier,
          average(graded.map(({ odds, outcome }) => (odds - Number(outcome)) ** 2)),
        )
        expect(claude.buckets.reduce((total, { count }) => total + count, 0)).toBe(graded.length)
        for (const { from, to, avgPredicted } of claude.buckets) {
          expect(avgPredicted).toBeGreaterThanOrEqual(from - 1e-9)
          expect(avgPredicted).toBeLessThanOrEqual(to + 1e-9)
        }
      },
    ))
  it('the projected balance', () =>
    holds(fc.tuple(trades(20), between(1, 500)), ([list, equityUsd]) => {
      const now = START + 60 * DAY
      const own = list.map((trade) => ({ ...trade, strategy: 'scalp' as const }))
      const account = { strategy: 'scalp' as const, startUsd: 100, equityUsd }
      const { balances, tradesPerDay } = projectBalance(account, own, now)
      const grown = own.reduce((total, { pnlUsd }) => total * Math.max(0.01, 1 + pnlUsd / 100), 1)
      const days = (now - Math.min(...own.map(({ openedAt }) => openedAt))) / DAY
      near(tradesPerDay, own.length / days)
      expect(balances).toHaveLength(3)
      for (const { days: ahead, lowUsd, middleUsd, highUsd } of balances) {
        near(middleUsd / equityUsd, grown ** (ahead / days))
        expect(lowUsd).toBeLessThanOrEqual(middleUsd)
        expect(highUsd).toBeGreaterThanOrEqual(middleUsd)
        expect(lowUsd).toBeGreaterThanOrEqual(0)
      }
      expect(projectBalance(account, own.slice(0, 19), now).balances).toEqual([])
    }))
})

const ranked = (mint: string, wantedBy: StrategyId[], priceUsd = 1): RankedCoin => ({
  coin: candidate({ mint, symbol: mint, priceUsd, liquidityUsd: 1e9 }),
  status: wantedBy.length ? 'ready' : 'waiting',
  wantedBy,
  priority: 80,
  isTest: false,
  fitPct: 100,
  why: '',
})

describe('followed coins', () => {
  const paths = fc.array(
    fc.record({
      strategy: strategies,
      moves: fc.array(fc.option(between(0.6, 1.6), { freq: 8 }), { minLength: 1, maxLength: 40 }),
    }),
    { minLength: 1, maxLength: 6 },
  )
  /** Follows one path by hand: what the first 10% was, the best gain and how it ended. */
  function follow(
    { strategy, moves }: { strategy: StrategyId; moves: (number | null)[] },
    gap: number,
  ) {
    const { stopPct, maxHoldMinutes } = STRATEGIES.find(({ id }) => id === strategy)!.exit
    const stop = Math.min(stopPct, DEFAULT_SETTINGS.hardStopPct)
    const missedAt = moves.findIndex(
      (_, index) =>
        moves.slice(0, index + 1).findLastIndex((move) => move !== null) <= index - 60_000 / gap,
    )
    const seen = (missedAt < 0 ? moves : moves.slice(0, missedAt)).flatMap((move, index) =>
      move === null ? [] : [{ gain: (move - 1) * 100, age: (index + 1) * gap }],
    )
    const first = seen.find(({ gain, age }) => Math.abs(gain) >= 10 || age >= HOUR)
    const last = seen.findIndex(({ gain, age }) => gain <= -stop || age >= maxHoldMinutes * 60_000)
    return {
      isUp: first && Math.abs(first.gain) >= 10 ? first.gain > 0 : null,
      end: last < 0 ? null : seen[last]!.gain,
      peak: Math.max(0, ...seen.slice(0, last < 0 ? undefined : last + 1).map(({ gain }) => gain)),
    }
  }
  it('first moves and best targets equal a path followed by hand', () =>
    holds(fc.tuple(paths, fc.constantFrom(10, 20, 30)), ([list, seconds]) => {
      const clock = { now: START }
      const tryouts = new Tryouts({
        engine,
        store: new Store(':memory:'),
        settings: () => DEFAULT_SETTINGS,
        bundledPct: async () => null,
        now: () => clock.now,
      })
      tryouts.note(list.map(({ strategy }, index) => ranked(`coin${index}`, [strategy])))
      const longest = Math.max(...list.map(({ moves }) => moves.length))
      for (const step of Array(longest).keys()) {
        clock.now += seconds * SECOND
        tryouts.onPrices(
          list.flatMap(({ moves }, index) => {
            const priceUsd = moves[step]
            return typeof priceUsd === 'number'
              ? [{ mint: `coin${index}`, priceUsd, liquidityUsd: null, at: clock.now }]
              : []
          }),
        )
      }
      for (const { id } of STRATEGIES) {
        const own = list
          .filter(({ strategy }) => strategy === id)
          .map(({ strategy, moves }) => {
            const padded = [...moves, ...Array<null>(longest - moves.length).fill(null)]
            return follow({ strategy, moves: padded }, seconds * SECOND)
          })
        const record = tryouts.record.find(({ strategy }) => strategy === id)!
        const graded = own.filter(({ isUp }) => isUp !== null)
        expect(record.graded).toBe(graded.length)
        near(
          record.gainedFirstPct,
          shareOf(graded, ({ isUp }) => isUp === true),
        )
        const ended = own.filter(({ end }) => end !== null)
        const plan = questionOf(strategyById(id).exit, DEFAULT_SETTINGS.hardStopPct)
        const decided = ended.filter(
          ({ peak, end }) => peak >= plan.targetPct || end! <= -plan.stopPct,
        )
        expect(record.targetGraded).toBe(decided.length)
        near(
          record.reachedTargetPct,
          shareOf(decided, ({ peak }) => peak >= plan.targetPct),
        )
        const target = tryouts.targets.find(({ strategy }) => strategy === id)!
        expect(target.coins).toBe(ended.length)
        for (const { atPct, reachedPct } of target.results)
          near(
            reachedPct,
            shareOf(ended, ({ peak }) => peak >= atPct),
          )
      }
    }))
  it('the result of the feed’s order is the plain average after costs', async () => {
    const coins = fc.array(
      fc.record({
        isReady: fc.boolean(),
        from: anySize(1e-6, 10),
        times: fc.option(between(0.1, 5)),
      }),
      { maxLength: 25 },
    )
    await holds(coins, async (list) => {
      const clock = { now: START }
      const costPct = 2
      const picks = new PickRecord({
        store: new Store(':memory:'),
        costPct: () => costPct,
        now: () => clock.now,
        prices: async () =>
          list.flatMap(({ from, times }, index) =>
            times === null
              ? []
              : [
                  {
                    mint: `coin${index}`,
                    priceUsd: from * times,
                    liquidityUsd: null,
                    at: clock.now,
                  },
                ],
          ),
      })
      picks.note(
        list.map(({ isReady, from }, index) =>
          ranked(`coin${index}`, isReady ? ['scalp'] : [], from),
        ),
      )
      clock.now += HOUR
      await picks.check()
      const groupOf = (index: number) =>
        list[index]!.isReady ? 'ready' : index < 10 ? 'top' : 'rest'
      for (const { group, known, pending, avgPct, wonPct } of picks.results) {
        const own = list.filter((_, index) => groupOf(index) === group)
        const nets = own.flatMap(({ times }) =>
          times === null ? [] : [(times - 1) * 100 - costPct],
        )
        expect([known, pending]).toEqual([nets.length, own.length - nets.length])
        near(avgPct, average(nets))
        near(
          wonPct,
          shareOf(nets, (net) => net > 0),
        )
      }
    })
  })
})
