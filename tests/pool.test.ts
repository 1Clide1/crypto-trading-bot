import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UsageTracker } from '../server/agents/usage.ts'
import { Judges } from '../server/agents/judges.ts'
import { Store } from '../server/store.ts'
import { RULES } from '../shared/playbook.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { StrategyId, Trade } from '../shared/types.ts'
import { DeskWorld, answer } from './properties/deskWorld.ts'

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => void vi.useRealTimers())

/** A desk whose pool is worth this much, with nothing open. */
function worldWorth(usd: number) {
  const world = new DeskWorld()
  world.store.savePool({ ...world.desk.pool, cashUsd: usd, equityUsd: usd, dayStartEquityUsd: usd })
  world.crash()
  return world
}
const lost = (world: DeskWorld, count: number): Trade[] =>
  Array.from({ length: count }, (_, index) => ({
    ...{ id: `lost${index}`, strategy: 'scalp', mint: `Lost${index}`, symbol: 'L', pool: 1 },
    ...{ openedAt: world.now, closedAt: world.now, costUsd: 5, proceedsUsd: 4.9, pnlUsd: -0.1 },
    ...{ pnlPct: -2, feesUsd: 0, exitReason: 'stop', confidence: null },
  }))
const says = (world: DeskWorld) =>
  world.desk
    .snapshot()
    .feed.map(({ text }) => text)
    .join('\n')

describe('one pool', () => {
  it('starts with $100, one strategy in charge, and says why', () => {
    const { desk, store } = new DeskWorld()
    expect(desk.pool).toMatchObject({ number: 1, cashUsd: 100, equityUsd: 100, strategy: 'scalp' })
    expect(store.pools()).toHaveLength(1)
    expect(desk.snapshot().switches).toMatchObject([{ from: null, to: 'scalp', trigger: 'start' }])
  })
  it('is only spent by the strategy in charge', async () => {
    const world = new DeskWorld()
    // CoinC suits only Pullback, so nobody even asks the agents about it.
    world.listed = ['CoinC']
    world.desk.start()
    await world.scan()
    expect(world.asked).toEqual([])
    world.listed = ['CoinA', 'CoinB', 'CoinC']
    await world.scan()
    while (world.asked.length) await world.reply([answer('claude', 0.9), answer('grok', 0.9)])
    expect(world.desk.positions.map(({ mint }) => mint).toSorted()).toEqual(['CoinA', 'CoinB'])
    const cost = world.desk.positions.reduce((total, { costUsd }) => total + costUsd, 0)
    expect(world.desk.pool.cashUsd).toBeCloseTo(100 - cost, 6)
  })
  it('sells everything and buys no more after losing 5% in a day', async () => {
    const world = worldWorth(100)
    await world.offerOne()
    world.store.savePool({ ...world.desk.pool, dayStartEquityUsd: 106 })
    world.crash()
    await world.tick()
    expect(world.store.trades().map(({ exitReason }) => exitReason)).toEqual(['daily-loss'])
    world.listed = ['CoinB']
    world.desk.start()
    await world.scan()
    await world.reply([answer('claude', 0.9), answer('grok', 0.9)])
    expect(world.desk.positions).toEqual([])
    expect(world.store.decisions().at(-1)!.reason).toMatch(/day loss/)
  })
})

describe('changing the strategy', () => {
  it('happens when it lost too often, keeps the money, and is told and saved', async () => {
    const world = worldWorth(95)
    for (const trade of lost(world, RULES.switchAfterTrades - 1)) world.store.addTrade(trade)
    await world.tick()
    expect(world.desk.pool.strategy).toBe('scalp')
    world.store.addTrade({ ...lost(world, 1)[0]!, id: 'last' })
    await world.tick()
    expect(world.desk.pool).toMatchObject({ strategy: 'pullback', number: 1, cashUsd: 95 })
    expect(world.desk.pool.strategyStartUsd).toBe(95)
    const [change] = world.desk.snapshot().switches
    expect(change).toMatchObject({ from: 'scalp', to: 'pullback', trigger: 'failures' })
    expect(change!.chosenBy).toBe('code')
    expect(says(world)).toMatch(/Changed from Scalp to Pullback\. Scalp lost 100%/)
    world.crash()
    expect(world.desk.pool.strategy).toBe('pullback')
    // Its losses are not held against the next one.
    await world.tick()
    expect(world.desk.pool.strategy).toBe('pullback')
  })
  it('lets an open trade of the old strategy finish under its own rules', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.store.savePool({ ...world.desk.pool, strategyStartUsd: 112 })
    world.crash()
    await world.tick()
    expect(world.desk.pool.strategy).toBe('pullback')
    expect(world.desk.positions).toMatchObject([{ strategy: 'scalp', pool: 1 }])
    world.prices.set('CoinA', 0.8)
    await world.tick()
    expect(world.store.trades()).toMatchObject([{ strategy: 'scalp', exitReason: 'stop', pool: 1 }])
  })

  const chooses = async (strategy: StrategyId, meanwhile?: (world: DeskWorld) => void) => {
    const world = worldWorth(90)
    const { promise, resolve } = Promise.withResolvers<{
      provider: 'claude'
      strategy: StrategyId
      reason: string
    }>()
    world.choose = () => promise
    world.desk.start()
    await world.tick()
    await world.scan()
    meanwhile?.(world)
    resolve({ provider: 'claude', strategy, reason: 'It did best.' })
    await vi.advanceTimersByTimeAsync(0)
    return world
  }
  it('lets an agent choose among those allowed, and buys nothing meanwhile', async () => {
    const world = await chooses('rebound', ({ asked, desk }) => {
      expect(asked).toEqual([])
      expect(desk.pool.strategy).toBe('scalp')
      expect(desk.snapshot().modeDetail).toBe('Choosing the next strategy.')
    })
    expect(world.desk.pool.strategy).toBe('rebound')
    expect(world.desk.snapshot().switches[0]).toMatchObject({ chosenBy: 'claude' })
  })
  it('ignores an agent that names the strategy that has to go', async () => {
    const world = await chooses('scalp')
    expect(world.desk.pool.strategy).toBe('pullback')
    expect(world.desk.snapshot().switches[0]).toMatchObject({ chosenBy: 'code' })
  })
  it('offers the agents nothing they made up themselves', async () => {
    const usage = new UsageTracker(new Store(':memory:'))
    usage.setConfigured('claude', true)
    const reply = (value: unknown) => {
      const ask = async () => ({ value, model: 'm', tokens: 1 })
      return new Judges(usage, { claude: ask, grok: ask }).chooseStrategy(
        { options: ['runner', 'rebound'], record: [], reason: '' },
        DEFAULT_SETTINGS,
      )
    }
    expect(await reply({ strategy: 'rebound', reason: 'Best.' })).toMatchObject({
      provider: 'claude',
      strategy: 'rebound',
    })
    for (const wrong of [{ strategy: 'scalp', reason: '' }, { strategy: 'runner' }, null, 'runner'])
      expect(await reply(wrong)).toBeNull()
  })
})

describe('an empty pool', () => {
  it('is counted, explained and followed by a new one with $100', async () => {
    const world = worldWorth(19.99)
    world.store.addTrade(lost(world, 1)[0]!)
    await world.tick()
    const { pool, pools, switches } = world.desk.snapshot()
    expect(pool).toMatchObject({ number: 2, cashUsd: 100, startUsd: 100, endedAt: null })
    expect(pools).toMatchObject([{ number: 1, valueUsd: 19.99 }, { number: 2 }])
    expect(pools[0]!.endedAt).not.toBeNull()
    expect(switches[0]).toMatchObject({ pool: 2, trigger: 'refill', from: 'scalp' })
    expect(says(world)).toMatch(
      /Pool 1 is empty: \$19\.99 of \$100\.00 is left\. Scalp lost \$0\.10/,
    )
    // The money that was put in again is not a profit.
    const total = pools.reduce((sum, { valueUsd, startUsd }) => sum + valueUsd - startUsd, 0)
    expect(total).toBeCloseTo(-80.01, 6)
    const { checks } = world.desk.analytics().readiness
    expect(checks.find(({ key }) => key === 'grew')).toMatchObject({
      passed: false,
      detail: 'The money ran out 1 time',
    })
    world.crash()
    await world.tick()
    expect(world.desk.pool.number).toBe(2)
    expect(world.desk.snapshot().pools).toHaveLength(2)
  })
  it('is not refilled while a trade is open, and buys nothing until then', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    const { costUsd } = world.desk.positions[0]!
    world.store.savePool({ ...world.desk.pool, cashUsd: 10 - costUsd + 5, dayStartEquityUsd: 10 })
    world.store.savePool({ ...world.store.pools()[0]!, cashUsd: 1, dayStartEquityUsd: 1 })
    world.crash()
    await world.tick()
    expect(world.desk.pool.number).toBe(1)
    world.listed = ['CoinB']
    world.desk.start()
    await world.scan()
    expect(world.asked).toEqual([])
    expect(world.desk.snapshot().modeDetail).toMatch(/pool is empty/)
    world.prices.set('CoinA', 0.5)
    await world.tick()
    expect(world.desk.positions).toEqual([])
    expect(world.desk.pool.number).toBe(2)
  })
  it('is not refilled while the real balance could not be read', async () => {
    const world = worldWorth(10)
    vi.spyOn(world.store, 'knowsBalances', 'get').mockReturnValue(false)
    world.crash()
    await world.tick()
    expect(world.store.pools()).toHaveLength(1)
  })
  it('never gives a number twice, also after the user started again', async () => {
    const world = worldWorth(10)
    await world.tick()
    world.desk.updateSettings({ ...world.desk.settings, trialStartedAt: 5 })
    world.desk.resetPaper()
    expect(world.desk.pool.number).toBe(3)
    // Its trades are gone, so a report about it would tell something that did not happen.
    expect(world.store.settings().trialStartedAt).toBeNull()
    expect(world.desk.snapshot()).toMatchObject({ pools: [{ number: 3 }], trades: [] })
  })
})

describe('switching a model off', () => {
  it('stops asking it, and tells it apart from one that is out of usage', () => {
    const usage = new UsageTracker(new Store(':memory:'))
    for (const provider of ['claude', 'grok'] as const) usage.setConfigured(provider, true)
    const settings = {
      ...DEFAULT_SETTINGS,
      providers: { claude: true, grok: false, openai: false, gemini: false, local: false },
    }
    expect(usage.routing(settings).active).toEqual(['claude'])
    expect(usage.usage('grok', settings)).toMatchObject({ enabled: false, level: 'off' })
    usage.reportBlocked('grok', Date.now() + 60_000, 'usage limit reached')
    expect(usage.usage('grok', DEFAULT_SETTINGS)).toMatchObject({ enabled: true, level: 'stop' })
  })
})
