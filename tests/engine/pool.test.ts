import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  describeLoss,
  describeRating,
  failureLimitPct,
  failureRate,
  isEmpty,
  nextStrategies,
  ratingOf,
  summariesOf,
  whySwitch,
} from '../../server/engine/pool.ts'
import { STRATEGIES, strategyById } from '../../server/engine/strategies.ts'
import type { StrategyId, StrategyRecord, StrategySwitch, Trade } from '../../shared/types.ts'
import { between, holds } from '../properties/check.ts'
import { pool } from './helpers.ts'

const START = pool().strategySince
const scalp = strategyById('scalp')
const trade = (index: number, pnlUsd: number, over: Partial<Trade> = {}): Trade => ({
  ...{ id: String(index), strategy: 'scalp', mint: `M${index}`, symbol: 'M', pool: 1 },
  ...{ openedAt: START + index, closedAt: START + index + 1, costUsd: 10, pnlUsd },
  ...{ proceedsUsd: 10 + pnlUsd, pnlPct: pnlUsd * 10, feesUsd: 0, exitReason: 'time' },
  confidence: null,
  ...over,
})
const results = (values: number[]) => values.map((value, index) => trade(index, value))
const measured = (
  strategy: StrategyId,
  avgPct: number | null,
  coins = 20,
  recentAvgPct: number | null = avgPct,
): StrategyRecord => ({
  ...{ strategy, measured: coins, following: 0, missed: 0, avgPct, recentAvgPct, wonPct: null },
  ...{ graded: 0, gainedFirstPct: null, startingOdds: 0.5 },
  ...{ targetGraded: 0, reachedTargetPct: null, targetOdds: 0.5 },
})
const switched = (from: StrategyId, trigger: StrategySwitch['trigger']): StrategySwitch => ({
  ...{ id: from, pool: 1, at: START, from, to: 'runner', trigger, reason: '', chosenBy: 'code' },
  poolUsd: 90,
})

describe('how many losers a strategy can afford', () => {
  it('is where its wins just pay for its losses', () => {
    const plan = { takeProfits: [{ atPct: 10, sellFraction: 1 }], stopPct: 5, trail: null }
    const info = { ...scalp, exit: { ...scalp.exit, ...plan } } as typeof scalp
    expect(failureLimitPct(info, 0)).toBeCloseTo(66.7, 1)
    // Costs take from every win and add to every loss.
    expect(failureLimitPct(info, 1.6)).toBeCloseTo((8.4 / 15) * 100, 6)
  })
  it('never breaks even above its limit, for any strategy and cost', () =>
    holds(fc.tuple(fc.constantFrom(...STRATEGIES), between(0, 5)), ([info, costPct]) => {
      const lost = failureLimitPct(info, costPct) / 100
      const sold = info.exit.takeProfits.reduce(
        ({ winPct, left }, { atPct, sellFraction }) => ({
          winPct: winPct + atPct * Math.min(left, sellFraction),
          left: Math.max(0, left - sellFraction),
        }),
        { winPct: 0, left: 1 },
      )
      expect((1 - lost) * (sold.winPct - costPct)).toBeCloseTo(lost * (info.exit.stopPct + costPct))
    }))
})

describe('when the strategy in charge has to go', () => {
  const losers = (lost: number, won: number) => [
    ...Array<number>(lost).fill(-0.1),
    ...Array<number>(won).fill(0.1),
  ]
  it('needs ten trades, however badly it starts', () => {
    expect(whySwitch(pool(), results(losers(9, 0)), scalp, 1.6)).toBeNull()
    expect(whySwitch(pool(), results(losers(10, 0)), scalp, 1.6)).toMatchObject({
      trigger: 'failures',
      reason: 'Scalp lost 100% of its last 10 trades. Its limit is 57%.',
    })
  })
  it('looks at the last twenty only, and allows the share it can afford', () => {
    expect(whySwitch(pool(), results([...losers(20, 0), ...losers(11, 9)]), scalp, 1.6)).toBeNull()
    expect(whySwitch(pool(), results([...losers(0, 20), ...losers(12, 8)]), scalp, 1.6)).not.toBe(
      null,
    )
  })
  it('counts only its own trades in this pool since it took over', () => {
    const others = [
      ...results(losers(20, 0)).map((entry) => ({ ...entry, strategy: 'runner' as const })),
      ...results(losers(20, 0)).map((entry) => ({ ...entry, pool: 2 })),
      ...results(losers(20, 0)).map((entry) => ({ ...entry, openedAt: START - 1 })),
    ]
    expect(failureRate(pool(), others)).toEqual({ pct: null, trades: 0 })
  })
  it('goes at once when the pool has fallen 10% under it', () => {
    const at = (equityUsd: number) =>
      whySwitch(pool({ equityUsd, strategyStartUsd: 50 }), [], scalp, 1.6)?.trigger
    expect([at(45.01), at(45)]).toEqual([undefined, 'drop'])
  })
})

describe('which strategy is next', () => {
  const next = (
    from: StrategyId | null,
    record: StrategyRecord[],
    switches: StrategySwitch[] = [],
  ) => nextStrategies(from, STRATEGIES, record, switches)
  it('is the one with the best results, and never the one that has to go', () =>
    holds(
      fc.tuple(
        fc.constantFrom(null, ...STRATEGIES.map(({ id }) => id)),
        fc.array(fc.tuple(between(-20, 20), fc.nat(60)), { minLength: 4, maxLength: 4 }),
        fc.subarray(STRATEGIES.map(({ id }) => id)),
      ),
      ([from, facts, failed]) => {
        const record = STRATEGIES.map(({ id }, index) => measured(id, ...facts[index]!))
        const { options } = next(
          from,
          record,
          failed.map((id) => switched(id, 'failures')),
        )
        expect(options.length).toBeGreaterThan(0)
        expect(options).not.toContain(from)
        const ratings = options.map((id) => ratingOf(record.find((one) => one.strategy === id)))
        expect(ratings).toEqual(ratings.toSorted((left, right) => right - left))
      },
    ))
  it('does not trust a good result on a few coins', () => {
    expect(next('runner', [measured('scalp', 3, 40), measured('pullback', 6, 3)]).options[0]).toBe(
      'scalp',
    )
  })
  it('leaves out measured losers while there is anything better', () => {
    const record = [measured('scalp', -2), measured('pullback', 1), measured('rebound', null, 0)]
    expect(next('runner', record)).toEqual({
      options: ['pullback', 'rebound'],
      isEveryoneFailing: false,
    })
  })
  it('lets one that failed come back only after its last twenty coins made money', () => {
    const record = (recent: number | null) => [
      measured('scalp', 5, 40, recent),
      measured('pullback', 1),
      measured('rebound', 1),
    ]
    const options = (recent: number | null) =>
      next('runner', record(recent), [switched('scalp', 'drop')]).options
    expect(options(-1)).not.toContain('scalp')
    expect(options(null)).not.toContain('scalp')
    expect(options(0.1)[0]).toBe('scalp')
    // Losing the pool is counted by its own rules, so a refill bans nobody.
    expect(next('runner', record(-1), [switched('scalp', 'refill')]).options[0]).toBe('scalp')
  })
  it('goes on with the best loser when every strategy fails', () => {
    const record = STRATEGIES.map(({ id }, index) => measured(id, -1 - index))
    const switches = STRATEGIES.map(({ id }) => switched(id, 'failures'))
    expect(next('scalp', record, switches)).toMatchObject({ isEveryoneFailing: true })
    expect(next('scalp', record, switches).options[0]).toBe('pullback')
  })
})

describe('why a strategy is next', () => {
  it.each([
    [undefined, /not been measured yet/],
    [measured('scalp', 2, 30), /made 2\.0% per coin on 30 coins, the best result/],
    [measured('scalp', -3, 3), /No strategy makes money yet\. Scalp lost 3\.0%.*too few/],
    [measured('scalp', -3, 20), /lost 3\.0% per coin on 20 coins\.$/],
  ])('never calls a loser a winner', (record, said) => {
    expect(describeRating('Scalp', record)).toMatch(said)
  })
})

describe('what became of each pool', () => {
  it.each([
    [25, 20],
    [10, 50],
  ])('with %s%% in one coin, it is empty under $%s', (maxCoinPct, usd) => {
    const at = (equityUsd: number) => isEmpty({ equityUsd }, { maxCoinPct })
    expect([at(usd), at(usd - 0.01)]).toEqual([false, true])
  })
  it('shows who lost the money, and gives every trade to one pool', () => {
    const trades = [
      trade(1, -60),
      trade(2, 5),
      trade(3, -26, { strategy: 'runner' }),
      trade(4, 9, { pool: 2 }),
    ]
    const ended = pool({ equityUsd: 19, endedAt: START + 9 })
    const [first, second] = summariesOf([ended, pool({ number: 2, equityUsd: 109 })], trades)
    expect(first!.byStrategy).toEqual([
      { strategy: 'scalp', trades: 2, won: 1, pnlUsd: -55 },
      { strategy: 'runner', trades: 1, won: 0, pnlUsd: -26 },
    ])
    expect(second!.byStrategy).toMatchObject([{ trades: 1, pnlUsd: 9 }])
    expect(describeLoss(first!, STRATEGIES)).toBe(
      'Pool 1 is empty: $19.00 of $100.00 is left. Scalp lost $55.00 in 2 trades, 1 won. Runner lost $26.00 in 1 trade, 0 won.',
    )
  })
})
