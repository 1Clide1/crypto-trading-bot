import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { holds } from './check.ts'
import { DeskWorld } from './deskWorld.ts'
import { candidate } from '../engine/helpers.ts'
import { PAPER_STRATEGIES, paperRule } from '../../server/engine/paperRules.ts'
import { candleDecision, PaperSignals, rankedPaper } from '../../server/engine/paperChoice.ts'
import { STRATEGIES } from '../../server/engine/strategies.ts'
import { edgeOf } from '../../server/engine/edge.ts'
import { exitFor } from '../../server/backtests.ts'
import { PAPER_IDS } from '../../shared/types.ts'
import type { BacktestRun, StrategyTest, Verdict } from '../../shared/backtests.ts'
const hour = 3_600_000
const bars = Array.from({ length: 169 }, (_, index) => ({
  t: index * hour,
  o: 10,
  h: 10,
  l: 3,
  c: index === 168 ? 3 : 10,
  v: 100,
}))
const now = 169 * hour
const all = [...STRATEGIES, ...PAPER_STRATEGIES]
const test = (strategy: string, verdict: Verdict, expectedPct: number): StrategyTest => ({
  ...edgeOf([], 14),
  strategy,
  verdict,
  expectedPct,
  trades: 145,
  horizon: 'day',
  risk: null,
  candleMinutes: 60,
  listed: edgeOf([], 14),
})
const run = (strategies: StrategyTest[]): BacktestRun => ({
  strategies,
  at: now,
  trades: 290,
  coins: 30,
  days: 50,
})
it('selects only a tested day strategy and respects later listed losses', async () => {
  await holds(
    fc.integer({ min: -10, max: 10 }),
    (average) => {
      const rows = [
        test('Scalp', 'losing', -1),
        test('Crash', 'unclear', average),
        { ...test('Runner', 'promising', 80), listed: test('Runner', 'losing', -5) },
        { ...test('Trend', 'promising', 90), horizon: 'year' as const },
      ]
      expect(rankedPaper(rows, all)[0]?.id).toBe('crash')
    },
    40,
  )
  for (const id of PAPER_IDS) {
    const info = PAPER_STRATEGIES.find((row) => row.id === id)!
    expect(info.exit).toEqual(exitFor(paperRule(id).rule.exit, 'day'))
    expect(rankedPaper([test(info.name, 'unclear', 1)], all)[0]?.id).toBe(id)
  }
})
it('uses only completed fresh candles, with expiry at the next close', async () => {
  expect(candleDecision('crash', bars, now - 1)?.enter).toBe(false)
  expect(candleDecision('crash', bars, now)?.enter).toBe(true)
  expect(candleDecision('crash', bars, now + hour)).toBeNull()
  const signals = new PaperSignals(async () => bars)
  const coin = candidate()
  await signals.work('crash', [coin.mint], [], now)
  expect(signals.wants(coin, 'crash', now)).toBe(true)
  expect(signals.wants(coin, 'crash', now + hour)).toBe(false)
  expect(signals.wants(coin, 'snapback', now)).toBe(false)
})
const trial = run([test('Scalp', 'losing', -5), test('Crash', 'unclear', 1)])
it('keeps the old position intact across a switch and a restart', async () => {
  const world = new DeskWorld(new PaperSignals())
  await world.offerOne()
  const before = world.desk.positions[0]!
  expect(before.strategy).toBe('scalp')
  expect(world.desk.useBacktests(run([]))).toBe(false)
  expect(world.desk.useBacktests(trial)).toBe(true)
  expect(world.desk.pool.strategy).toBe('crash')
  expect(world.desk.useBacktests(trial)).toBe(true)
  expect(world.store.strategySwitches().filter((row) => row.trigger === 'backtest')).toHaveLength(1)
  world.crash()
  expect(world.desk.pool.strategy).toBe('crash')
  expect(world.desk.positions[0]).toEqual(before)
})
it('cannot turn an expired signal into a buy or copy a lab trade to live', async () => {
  for (const enter of [true, false]) {
    const world = new DeskWorld({ wants: () => enter, leaves: () => false })
    world.costPct = async () => 0.3
    world.facts = { paperSignal: 'crash' }
    expect(world.desk.useBacktests(trial)).toBe(true)
    await world.offerOne()
    expect(world.desk.positions.length).toBe(Number(enter))
    if (enter) expect(world.desk.positions[0]).toMatchObject({ isPractice: true, costUsd: 5 })
    expect(world.copied).toHaveLength(0)
  }
})

it('checks the tested exit for an open position even after another strategy takes over', async () => {
  const rising = Array.from({ length: 121 }, (_, index) => ({
    t: index * hour,
    o: 10,
    h: 12,
    l: 9,
    c: index === 120 ? 12 : 10,
    v: 100,
  }))
  const signals = new PaperSignals(async () => rising)
  const open = { mint: 'Example', strategy: 'snapback' as const, openedAt: 120 * hour }
  await signals.work('scalp', [], [open], 121 * hour)
  expect(signals.leaves(open, 121 * hour)).toBe(true)
  expect(signals.leaves({ ...open, openedAt: 121 * hour }, 121 * hour)).toBe(false)
  expect(signals.leaves(open, 122 * hour)).toBe(false)
})
