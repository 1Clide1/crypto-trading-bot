import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cappedStopPct } from '../../server/engine/strategies.ts'
import { STALE_MS } from '../../server/engine/paper.ts'
import { RULES } from '../../shared/playbook.ts'
import { DeskWorld, MINTS, answer } from './deskWorld.ts'
import { between, holds } from './check.ts'

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => void vi.useRealTimers())

const odds = between(0, 1)
const events = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant('scan' as const) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('round' as const), pManipulated: odds }) },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant('reply' as const),
      pUp: fc.oneof(fc.constant(0.8), odds),
      pManipulated: fc.oneof(fc.constant(0.1), odds),
      isSecondLate: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('second' as const), pManipulated: odds }) },
  {
    weight: 6,
    arbitrary: fc.record({
      do: fc.constant('tick' as const),
      mint: fc.constantFrom(...MINTS),
      times: fc.oneof(fc.constant(null), between(0.8, 1.3), between(0.001, 50)),
      afterMs: fc.oneof(fc.constant(3_000), fc.integer({ min: 1, max: 8 * 3_600_000 })),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constantFrom(
        'start' as const,
        'start' as const,
        'stop' as const,
        'takeOver' as const,
        'handBack' as const,
        'kill' as const,
        'closeOne' as const,
        'modelsOut' as const,
        'modelsBack' as const,
      ),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constantFrom('crash' as const, 'restart' as const),
      downMs: fc.nat(50_000),
    }),
  },
)
type Event = typeof events extends fc.Arbitrary<infer One> ? One : never

async function apply(world: DeskWorld, event: Event) {
  const { desk } = world
  switch (event.do) {
    case 'scan':
      return world.scan()
    case 'round':
      await world.scan()
      while (world.asked.length) await world.reply([answer('claude', 0.8, event.pManipulated)])
      return
    case 'reply': {
      const claude = answer('claude', event.pUp, event.pManipulated)
      return world.reply(
        [claude, ...(event.isSecondLate ? [] : [answer('grok')])],
        event.isSecondLate,
      )
    }
    case 'second':
      return world.secondOpinion([answer('grok', 0.5, event.pManipulated)])
    case 'tick':
      world.prices.set(event.mint, event.times)
      return world.tick(event.afterMs)
    case 'start':
      if (world.usage.routing(desk.settings).active.length) desk.start()
      return
    case 'stop':
      return desk.stop()
    case 'takeOver':
      return desk.takeOver()
    case 'handBack':
      return desk.handBack()
    case 'kill':
      return desk.kill()
    case 'closeOne':
      return desk.closeOne(desk.positions[0]?.id ?? '')
    case 'modelsOut':
      return world.setModels(false)
    case 'modelsBack':
      return world.setModels(true)
    case 'crash':
      return world.crash(event.downMs)
    case 'restart':
      desk.shutdown()
      return world.crash(event.downMs)
  }
}

function checkBooks({ desk, store }: DeskWorld) {
  const trades = store.trades()
  for (const pool of store.pools().map((saved) => (saved.endedAt === null ? desk.pool : saved))) {
    const own = desk.positions.filter((position) => position.pool === pool.number)
    const earned = trades
      .filter((trade) => trade.pool === pool.number)
      .reduce((total, { pnlUsd }) => total + pnlUsd, 0)
    const inTrades = own.reduce((total, held) => total + held.costUsd - held.realizedUsd, 0)
    expect(pool.cashUsd).toBeCloseTo(pool.startUsd + earned - inTrades, 6)
    expect(Number.isFinite(pool.equityUsd)).toBe(true)
    // A pool only ends when it is empty and nothing is open.
    if (pool.endedAt !== null) expect([own.length, pool.equityUsd < 20]).toEqual([0, true])
  }
  expect(store.pools().filter(({ endedAt }) => endedAt === null)).toHaveLength(1)
  expect(desk.positions.length).toBeLessThanOrEqual(desk.settings.maxOpenCoins)
  const everBought = [...trades, ...desk.positions].map(({ mint }) => mint)
  expect(new Set(everBought).size).toBe(everBought.length)
  expect(
    store
      .positions()
      .map(({ id }) => id)
      .toSorted(),
  ).toEqual(desk.positions.map(({ id }) => id).toSorted())
}

/** Plays the events, checking what must be true after every single one. */
async function play(list: Event[]) {
  const world = new DeskWorld()
  const seen = { buys: 0, stops: 0 }
  for (const event of list) {
    const before = {
      bought: world.store.trades().length + world.desk.positions.length,
      mayBuy: world.desk.running && world.desk.control === 'agents',
      unpriced: world.desk.positions.filter(
        ({ lastPriceAt }) => world.now - lastPriceAt >= STALE_MS,
      ).length,
    }
    await apply(world, event)
    const { desk, store } = world
    checkBooks(world)
    const isNewBuy = store.trades().length + desk.positions.length > before.bought
    if (isNewBuy) {
      seen.buys++
      expect(before.mayBuy).toBe(true)
      expect(['reply', 'round']).toContain(event.do)
      if ('pManipulated' in event)
        expect(event.pManipulated).toBeLessThanOrEqual(RULES.maxManipulated)
      if ('pUp' in event) expect(event.pUp).toBeGreaterThanOrEqual(RULES.practiceConfidence)
    }
    // Without a usable price a trade cannot be sold. It stays open, and goes at the next price.
    const priced = () =>
      desk.positions.filter(({ lastPriceAt }) => world.now - lastPriceAt < STALE_MS)
    if (event.do === 'kill') expect(priced()).toHaveLength(0)
    if (event.do === 'restart') expect(desk.positions.length).toBeLessThanOrEqual(before.unpriced)
    if (event.do === 'tick') {
      for (const position of desk.positions) {
        const price = world.prices.get(position.mint) ?? null
        const stopPct = cappedStopPct(position.strategy, desk.settings)
        if (price !== null) expect(price).toBeGreaterThan(position.entryPrice * (1 - stopPct / 100))
      }
      if (!world.usage.routing(desk.settings).active.length) expect(priced()).toHaveLength(0)
      seen.stops += Number(store.trades().at(-1)?.exitReason === 'stop')
    }
  }
  await world.store.close()
  return seen
}

describe('the desk in every order of events', () => {
  it('keeps its books, limits and stops whatever happens and when', async () => {
    const seen = { buys: 0, stops: 0 }
    await holds(
      fc.array(events, { minLength: 1, maxLength: 40, size: 'max' }),
      async (list) => {
        // Starting is the only way anything happens, so every case begins with it.
        const { buys, stops } = await play([{ do: 'start' }, { do: 'scan' }, ...list])
        Object.assign(seen, { buys: seen.buys + buys, stops: seen.stops + stops })
      },
      150,
    )
    // A model that never trades would prove nothing.
    if (!process.env['REPLAY']) {
      expect(seen.buys).toBeGreaterThan(100)
      expect(seen.stops).toBeGreaterThan(10)
    }
  })
})
