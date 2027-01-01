import { createHash } from 'node:crypto'
import * as fc from 'fast-check'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  adoptedChanges,
  improvements,
  keptChanges,
  saveAttempt,
  triesOf,
} from '../server/db/improvements.ts'
import type { Database } from '../server/db/connect.ts'
import { addVersion, saveResult, testResults } from '../server/db/labResults.ts'
import {
  exitIdeas,
  isProvenBetter,
  isRegretted,
  luckFor,
  surelyBetterBy,
  tryOne,
} from '../server/engine/improve.ts'
import type { Attempt } from '../server/engine/improve.ts'
import type { Stage } from '../server/db/labResults.ts'
import { replay } from '../server/engine/lab.ts'
import type { Judgement, LabStrategy, LabTrade, Series } from '../server/engine/lab.ts'
import { currentOf, improve, versionOf, weakNeighbour } from '../server/lab.ts'
import type { Group } from '../server/lab.ts'
import type { ExitPlan } from '../shared/types.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { between, holds } from './properties/check.ts'

const HOUR = 60 * 60_000
const EXIT: ExitPlan = {
  ...{ stopPct: 20, takeProfits: [], trail: null, maxHoldMinutes: 8 * 60 },
}
/** Every tenth hour it is bought. It rises for four hours and gives everything back in the next four. */
const market = (coins: number, hours: number, risePct = 2): Series[] =>
  Array.from({ length: coins }, (_coin, coin) => {
    const state = { price: 1 }
    const bars = Array.from({ length: hours }, (_hour, index) => {
      const place = index % 10
      const change = place >= 1 && place <= 4 ? risePct : place >= 5 && place <= 8 ? -risePct : 0
      const open = state.price
      state.price = open * (1 + (change + ((coin * 7 + index) % 5) * 0.01) / 100)
      const [high, low] = [Math.max(open, state.price), Math.min(open, state.price)]
      return { t: index * HOUR, o: open, h: high, l: low, c: state.price, v: 1 }
    })
    return { mint: `Coin${coin}`, bars }
  })
const STRATEGY: LabStrategy = {
  ...{ name: 'Tide: every tenth hour', exit: EXIT, wants: (_bars, index) => index % 10 === 0 },
}
const PERIODS = {
  first: { from: 0, to: 600 * HOUR },
  second: { from: 600 * HOUR, to: 1_000 * HOUR },
}
const attemptOn = (series: Series[], needed: [number, number] = [50, 25], triedBefore = 0) =>
  tryOne({
    ...{ now: STRATEGY, ideas: exitIdeas(EXIT, EXIT, 'swing'), series, needed, ...PERIODS },
    ...{ options: { costPct: 0.5, isOnce: false }, triedBefore },
  })

describe('ideas about when to sell', () => {
  it('lead back to the stop of the author, and not past it', () => {
    const closer = { ...EXIT, stopPct: 18 }
    const stops = exitIdeas(closer, EXIT, 'swing').map(({ exit }) => exit.stopPct)
    // 1.4 times 18 would be more than the 20 its author allowed.
    expect(stops).toContain(20)
    expect(Math.max(...stops)).toBe(20)
  })
  it('change one thing, keep the risk, and are real changes', () =>
    holds(
      fc.record({
        ...{ stop: between(2, 30), narrower: between(0.1, 1), target: between(2, 100) },
        ...{ trailPct: between(2, 30), hours: fc.integer({ min: 1, max: 720 }) },
      }),
      ({ stop, narrower, target, trailPct, hours }) => {
        const original: ExitPlan = {
          stopPct: stop,
          takeProfits: [{ atPct: target, sellFraction: 1 }],
          trail: { armPct: 5, trailPct },
          maxHoldMinutes: hours * 60,
        }
        const now = { ...original, stopPct: Math.max(1, stop * narrower) }
        const ideas = exitIdeas(now, original, 'swing')
        expect(ideas.length).toBeGreaterThan(3)
        for (const { exit } of ideas) {
          expect(exit.stopPct).toBeLessThanOrEqual(stop + 0.05)
          expect(exit.maxHoldMinutes).toBeLessThanOrEqual(30 * 24 * 60)
          // The replay flatters a wider distance, so the loop leaves it alone.
          expect(exit.trail).toEqual(now.trail)
          const parts = ['stopPct', 'takeProfits', 'trail', 'maxHoldMinutes'] as const
          const changed = parts.filter(
            (part) => JSON.stringify(exit[part]) !== JSON.stringify(now[part]),
          )
          expect(changed).toHaveLength(1)
        }
      },
    ))
  it('finds the better holding time and keeps it, because newer prices agree', () => {
    const found = attemptOn(market(6, 1_000))
    expect(found).toMatchObject({ isBetter: true, exit: { maxHoldMinutes: 4 * 60 } })
    expect(found!.averagePct!).toBeGreaterThan(found!.beforePct!)
  })
  it('refuses what only worked on the older prices', () => {
    const [older, newer] = [market(6, 1_000), market(6, 1_000, -2)]
    const turned = older.map(({ mint, bars }, coin) => ({
      mint,
      bars: bars.map((bar, index) => (index < 600 ? bar : newer[coin]!.bars[index]!)),
    }))
    expect(attemptOn(turned)).toMatchObject({ isBetter: false })
  })
  it('waits for enough trades', () => {
    expect(attemptOn(market(6, 1_000), [5_000, 25])).toBeNull()
    expect(attemptOn(market(6, 1_000), [50, 5_000])).toBeNull()
  })
})

/** Each coin on a day of its own, because trades of one day move together. */
const trade = (mint: string, resultPct: number): LabTrade => {
  const day = Number.parseInt(createHash('sha256').update(mint).digest('hex').slice(0, 6), 16)
  return { mint, resultPct, openedAt: day * 24 * HOUR, closedAt: day * 24 * HOUR + 1 }
}
describe('better or lucky', () => {
  it('is only sure when nearly all coins agree', () => {
    const coins = ['A', 'B', 'C', 'D', 'E', 'F']
    const flat = coins.map((coin) => trade(coin, 0))
    expect(
      surelyBetterBy(
        coins.map((coin) => trade(coin, 3)),
        flat,
      ),
    ).toBeCloseTo(3)
    // One coin made all of it.
    const lucky = coins.map((coin) => trade(coin, coin === 'A' ? 60 : -1))
    expect(surelyBetterBy(lucky, flat)).toBeLessThan(0)
    expect(surelyBetterBy([trade('A', 9)], [trade('A', 0)])).toBeNull()
  })
  it('asks for more with every idea, so all of them together pass by luck in under 5%', () => {
    const all = Array.from({ length: 1_000 }, (_, index) => luckFor(index + 1))
    expect(all.reduce((sum, luck) => sum + luck, 0)).toBeLessThan(0.05)
    expect(all.every((luck, index) => index === 0 || luck < all[index - 1]!)).toBe(true)
    // Good enough as the first idea, and not as the tenth.
    const coins = Array.from({ length: 12 }, (_, index) => `Coin${index}`)
    const [now, next] = [0, 1].map((gain) =>
      coins.map((coin, index) => trade(coin, gain * (index % 3 ? 2 : -2.2))),
    )
    expect(surelyBetterBy(next!, now!, 1)).toBeGreaterThan(-0.7)
    expect(surelyBetterBy(next!, now!, 10)!).toBeLessThan(surelyBetterBy(next!, now!, 1)!)
  })
  it('regrets a change only after enough new trades', () => {
    const many = (resultPct: number, count = 30) =>
      Array.from({ length: count }, (_, index) => trade(`${index}`, resultPct))
    expect(isRegretted(many(1), many(2), 30)).toBe(true)
    expect(isRegretted(many(2), many(1), 30)).toBe(false)
    expect(isRegretted(many(1, 29), many(2), 30)).toBe(false)
    // The same is no reason to go back.
    expect(isRegretted(many(2), many(2), 30)).toBe(false)
  })
  it('is never proven while it loses money, however much less than before', () => {
    const coins = (resultPct: number) =>
      Array.from({ length: 200 }, (_, index) => ({
        ...{ mint: `M${index}`, openedAt: index * HOUR, closedAt: (index + 1) * HOUR },
        resultPct: resultPct + (index % 5) / 100,
      }))
    expect(isProvenBetter(coins(-1), coins(-2), 200)).toBe(false)
    expect(isProvenBetter(coins(1), coins(-2), 200)).toBe(true)
  })
  it('is only looked at when there are half as many trades more', () => {
    const coins = (count: number, late: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...{ mint: `M${index}`, openedAt: index, closedAt: index + 1 },
        resultPct: index < 200 ? 1 : late,
      }))
    const before = (count: number) => coins(count, 0).map((own) => ({ ...own, resultPct: 0 }))
    // From the 200th on it loses a lot, but that is only looked at once there are 300.
    expect(isRegretted(coins(299, -50), before(299), 200)).toBe(false)
    expect(isRegretted(coins(300, -50), before(300), 200)).toBe(true)
  })
  it('says nobody can tell after too many ideas, and never 100% sure', () => {
    const coins = Array.from({ length: 30 }, (_, index) => ({
      ...{ mint: `M${index}`, openedAt: index * 24 * HOUR, closedAt: index * 24 * HOUR + 1 },
      resultPct: 5,
    }))
    const worse = coins.map((own) => ({ ...own, resultPct: 1 }))
    expect(surelyBetterBy(coins, worse, 20)).toBeCloseTo(4)
    expect(surelyBetterBy(coins, worse, 80)).toBeNull()
  })
})

// Naming a version replays 24,000 made-up candles.
describe('the first loop', { timeout: 60_000 }, () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  beforeEach(() => postgres.run('truncate improvements, backtests, strategies cascade'))
  afterAll(() => postgres.stop())
  const GROUP: Group = {
    ...{
      title: 'Test',
      style: 'swing',
      strategies: [STRATEGY],
      minutes: 60,
      lowestUsd: 0,
      days: 0,
    },
    ...{ isOnce: false, needed: [50, 25, 25, 30] },
  }
  const ROOT = versionOf('lab-tide', STRATEGY, GROUP)
  const [START, always] = [Date.UTC(2026, 11, 1), () => true]
  const result: Judgement = {
    ...{
      trades: 60,
      coins: 20,
      days: 9,
      averagePct: 1,
      wonPct: 55,
      surelyAbovePct: 0,
      chancePct: 0,
    },
    ...{ insteadPct: {}, hasPassed: false, isKnown: true, why: '', months: [] },
  }
  const setup = async () => {
    const { database } = postgres.connect()
    const lab = { strategyId: 'lab-tide', name: STRATEGY.name, style: 'swing' } as const
    await saveResult(database, { ...lab, versionId: ROOT }, 'backtest-1', result, START)
    const pair = { original: STRATEGY, now: STRATEGY }
    const coins = { coins: market(6, 1_000), may: always }
    const go = (at = START) => improve(database, GROUP, pair, coins, PERIODS, at)
    return { database, go }
  }

  it('keeps a better way of selling, uses it from then on, and tries nothing twice', async () => {
    const { database, go } = await setup()
    expect(await go()).toMatchObject({ isBetter: true })
    const [kept] = await keptChanges(database, ROOT)
    expect(kept).toMatchObject({ exit: { maxHoldMinutes: 240 }, before: EXIT, since: START })
    const quiet = { coins: [], mayOnceMet: always }
    const current = await currentOf(database, GROUP, STRATEGY, quiet, START)
    expect(current.exit.maxHoldMinutes).toBe(240)
    expect(await improvements(database)).toMatchObject([
      {
        strategy: STRATEGY.name,
        status: 'kept',
        idea: expect.stringContaining('holding') as string,
      },
    ])
    expect(await postgres.count(`strategy_versions where parent_id = '${ROOT}'`)).toBe(1)
    // The same again finds the next best idea or none, never this one.
    await expect(go()).resolves.not.toMatchObject({ exit: { maxHoldMinutes: 240 } })
    // A strategy that was rewritten starts without it.
    const rewritten = { ...STRATEGY, wants: (_bars: unknown, index: number) => index % 9 === 0 }
    expect((await currentOf(database, GROUP, rewritten, quiet, START)).exit).toEqual(EXIT)
  })
  it('undoes a change that did worse on prices from after it', async () => {
    const { database, go } = await setup()
    await go()
    // From then on it falls first and rises later, so holding longer was right after all.
    const later = market(6, 1_000, -2).map(({ mint, bars }) => ({
      mint,
      bars: bars.map((bar) => ({ ...bar, t: bar.t + START + HOUR })),
    }))
    const now = START + 2_000 * HOUR
    const back = await currentOf(
      database,
      GROUP,
      STRATEGY,
      { coins: later, mayOnceMet: always },
      now,
    )
    expect(back.exit).toEqual(EXIT)
    expect(await improvements(database)).toMatchObject([{ status: 'undone' }])
    expect(await keptChanges(database, ROOT)).toEqual([])
  })
  describe('reaches the paper pool', () => {
    const hold = (hours: number): ExitPlan => ({ ...EXIT, maxHoldMinutes: hours * 60 })
    const after = (rise: number, from: number) =>
      market(6, 1_000, rise).map(({ mint, bars }) => ({
        mint,
        bars: bars.map((bar) => ({ ...bar, t: bar.t + from + HOUR })),
      }))
    const look = (database: Database, coins: Series[], at: number) =>
      currentOf(database, GROUP, STRATEGY, { coins, mayOnceMet: always }, at)
    const keep = async (database: Database, before: ExitPlan, exit: ExitPlan, at: number) => {
      const toVersion = versionOf('lab-tide', { ...STRATEGY, exit }, GROUP)
      await addVersion(database, {
        strategyId: 'lab-tide',
        name: STRATEGY.name,
        style: 'swing',
        versionId: toVersion,
      })
      await saveAttempt(
        database,
        { root: ROOT, fromVersion: ROOT, toVersion, before },
        { label: 'x', exit, isBetter: true, why: '', averagePct: 1, beforePct: 0, trades: 60 },
        at,
      )
      return async (stages: Stage[]) => {
        for (const stage of stages)
          await saveResult(
            database,
            { strategyId: 'lab-tide', name: STRATEGY.name, style: 'swing', versionId: toVersion },
            stage,
            { ...result, hasPassed: true },
            at,
          )
      }
    }
    const ALL_TESTS: Stage[] = ['backtest-1', 'backtest-2', 'blind', 'future']
    const inUse = async (database: Database) =>
      (await adoptedChanges(database)).map(({ exit }) => exit.maxHoldMinutes / 60)

    it('only when it passed every test itself', async () => {
      const { database } = await setup()
      const pass = await keep(database, EXIT, hold(4), START)
      const [coins, later] = [after(2, START), START + 2_000 * HOUR]
      await pass(['backtest-1', 'backtest-2', 'future'])
      await look(database, coins, later)
      expect(await inUse(database)).toEqual([])
      await pass(['blind'])
      // The last trades are only hours old, so a later reading may still change them.
      await look(
        database,
        coins.map((own) => ({ ...own, bars: own.bars.slice(0, 230) })),
        START + 232 * HOUR,
      )
      expect(await inUse(database)).toEqual([])
      await look(database, coins, later)
      expect(await inUse(database)).toEqual([4])
    })
    it('only when it beats what the pool uses, not just the idea before it', async () => {
      const { database } = await setup()
      await (
        await keep(database, EXIT, hold(4), START)
      )(ALL_TESTS)
      await look(database, after(2, START), START + 2_000 * HOUR)
      await keep(database, hold(4), hold(7), START + 1)
      await (
        await keep(database, hold(7), hold(5), START + 2)
      )(ALL_TESTS)
      const now = await look(database, after(2, START), START + 2_000 * HOUR)
      // Five hours beat seven, so the search goes on from there. Four are still better.
      expect(now.exit).toEqual(hold(5))
      expect(await inUse(database)).toEqual([4])
    })
    it('and leaves it again when it does worse there, also while a newer idea waits', async () => {
      const { database } = await setup()
      await (
        await keep(database, EXIT, hold(4), START)
      )(ALL_TESTS)
      const adoptedAt = START + 1_002 * HOUR
      const early = after(2, START)
      await look(database, early, adoptedAt)
      expect(await inUse(database)).toEqual([4])
      await keep(database, hold(4), hold(3), adoptedAt + 1)
      // Since then it falls first and rises later.
      const turned = after(-2, adoptedAt)
      const all = early.map(({ mint, bars }, coin) => ({
        mint,
        bars: [...bars, ...turned[coin]!.bars],
      }))
      await look(database, all, adoptedAt + 2_000 * HOUR)
      expect(await inUse(database)).toEqual([])
    })
  })
  it('does not trust a plan whose neighbours lose money', () => {
    const coins = market(6, 1_000)
    const options = { costPct: 0.5, isOnce: false }
    // It rises for four hours: selling after three or five still pays.
    const sound = { ...STRATEGY, exit: { ...EXIT, maxHoldMinutes: 4 * 60 } }
    expect(weakNeighbour(sound, coins, options)).toBeNull()
    // After eight hours everything is given back, so only some shorter times pay.
    const edge = { ...STRATEGY, exit: { ...EXIT, maxHoldMinutes: 7 * 60 } }
    expect(
      replay(edge, coins, options).reduce((sum, own) => sum + own.resultPct, 0),
    ).toBeGreaterThan(0)
    expect(weakNeighbour(edge, coins, options)).toBe('a longer time')
  })
  it('stops after eight ideas in a day', async () => {
    const { database, go } = await setup()
    const attempt: Attempt = {
      ...{
        label: 'x',
        exit: EXIT,
        isBetter: false,
        why: '',
        averagePct: 0,
        beforePct: 0,
        trades: 1,
      },
    }
    for (const index of Array.from({ length: 8 }).keys())
      await saveAttempt(
        database,
        { root: ROOT, fromVersion: ROOT, toVersion: `other${index}`, before: EXIT },
        attempt,
        START,
      )
    expect(await go(START + HOUR)).toBeNull()
    expect(await go(START + 25 * HOUR)).not.toBeNull()
  })
  it('counts ideas anew once hidden prices became normal ones', async () => {
    const { database, go } = await setup()
    await go()
    expect(await triesOf(database, ROOT)).toBe(1)
    await postgres.run(`insert into blind.blocks (id, from_at, to_at, opened_at)
      values ('old', '2026-11-01', '2026-12-01', '2026-12-02')`)
    expect(await triesOf(database, ROOT)).toBe(0)
    await go(START + 2 * 24 * HOUR)
    expect(await triesOf(database, ROOT)).toBe(1)
    await postgres.run(`truncate blind.blocks`)
  })
  it('leaves the tests of the version in use on the page', async () => {
    const { database } = await setup()
    expect(await testResults(database)).toMatchObject([{ stage: 'backtest-1', averagePct: 1 }])
  })
})
