import * as fc from 'fast-check'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CoinLooks } from '../server/coinLooks.ts'
import type { Database } from '../server/db/connect.ts'
import { settleLooks } from '../server/db/looks.ts'
import { factCheck, whatWeThinkOf } from '../server/engine/funnel.ts'
import { PriceLog } from '../server/priceLog.ts'
import { Store } from '../server/store.ts'
import { Terminal } from '../server/terminal.ts'
import { ENOUGH_LOOKS, isLookReason, upShareOf } from '../shared/looks.ts'
import type { LookResult } from '../shared/looks.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Candidate } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000
const HOUR = 60 * MIN
const isUp = { isUp: true, waiting: 0, issues: 0, problem: null }
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(() => postgres.empty())
afterAll(() => postgres.stop())

interface Reading {
  minute: number
  priceUsd: number
}
async function addCoin(database: Database, mint: string, readings: Reading[]) {
  await database.insertInto('coins').values({ mint, symbol: mint }).execute()
  await database
    .insertInto('coin_looks')
    .values({ mint, at: new Date(NOON), reason: 'judges', price_usd: 100, hour_pct: null })
    .execute()
  if (!readings.length) return
  const unknown = {
    ...{ mcap_usd: null, liquidity_usd: null, change_5m_pct: null, change_1h_pct: null },
    ...{ change_24h_pct: null, buys_5m: null, sells_5m: null, buy_volume_5m_usd: null },
    ...{ sell_volume_5m_usd: null, holders: null, top_holders_pct: null, in_feed: null },
  }
  await database
    .insertInto('prices')
    .values(
      readings.map(({ minute, priceUsd }) => ({
        ...{ mint, at: new Date(NOON + minute * MIN), source: 'test', price_usd: priceUsd },
        ...unknown,
      })),
    )
    .execute()
}
const outcomes = async (database: Database) => {
  const rows = await database.selectFrom('coin_looks').selectAll().orderBy('mint').execute()
  return rows.map(({ outcome, hour_pct }) => [
    outcome,
    hour_pct === null ? null : Math.round(Number(hour_pct)),
  ])
}
/** The same answer the slow way: walk along the prices, one at a time. */
function expected(readings: Reading[]): [string, number | null] {
  const inTime = readings.filter(({ minute }) => minute <= 240)
  const hour = inTime.find(({ minute }) => minute >= 60 && minute < 75)
  const hourPct = hour ? hour.priceUsd - 100 : null
  const times = [0, ...inTime.map(({ minute }) => minute)]
  const isSilent = times.some((minute, index) => minute - (times[index - 1] ?? 0) > 30)
  if (isSilent || times.at(-1)! < 210) return ['unknown', hourPct]
  const walk = (index: number): string => {
    const [reading, next] = [inTime[index], inTime[index + 1]]
    if (!reading || !next) return 'neither'
    if (reading.priceUsd >= 110 && next.priceUsd >= 110) return 'up'
    if (reading.priceUsd <= 90 && next.priceUsd <= 90) return 'down'
    return walk(index + 1)
  }
  return [walk(0), hourPct]
}
const path = fc
  .array(
    fc.record({
      step: fc.oneof(
        { weight: 60, arbitrary: fc.integer({ min: 5, max: 30 }) },
        { weight: 1, arbitrary: fc.constantFrom(30, 31, 90) },
      ),
      priceUsd: fc.oneof(
        { weight: 6, arbitrary: fc.constantFrom(91, 100, 109) },
        { weight: 3, arbitrary: fc.constantFrom(80, 90, 110, 130) },
      ),
    }),
    { minLength: 4, maxLength: 24 },
  )
  .map((steps) => {
    const minutes = steps.map((_, index) =>
      steps.slice(0, index + 1).reduce((total, { step }) => total + step, 0),
    )
    return steps.map(({ priceUsd }, index) => ({ minute: minutes[index]!, priceUsd }))
  })

describe('what became of a coin', () => {
  it('agrees with walking along its prices one by one', async () => {
    const { database } = postgres.connect()
    // All at once: one by one, a failure would take minutes to shrink through the database.
    const paths = await fc.sample(path, { seed: 20_261_231, numRuns: 400 })
    for (const [index, readings] of paths.entries())
      await addCoin(database, `Coin${100 + index}`, readings)
    await settleLooks(database, NOON + 5 * HOUR)
    const right = paths.map(expected)
    expect(await outcomes(database)).toEqual(right)
    const seen = Map.groupBy(right, ([outcome]) => outcome)
    for (const outcome of ['up', 'down', 'neither', 'unknown'])
      expect(seen.get(outcome)?.length ?? 0, outcome).toBeGreaterThan(8)
  }, 60_000)
  it('is not decided before the time is over, or fast coins would count too much', async () => {
    const { database } = postgres.connect()
    const minutes = Array.from({ length: 24 }, (_, index) => 10 * (index + 1))
    await addCoin(
      database,
      'Fast',
      minutes.map((minute) => ({ minute, priceUsd: 150 })),
    )
    await settleLooks(database, NOON + 4 * HOUR)
    expect(await outcomes(database)).toEqual([['pending', null]])
    await settleLooks(database, NOON + 5 * HOUR)
    expect(await outcomes(database)).toEqual([['up', 50]])
  })
})

describe('what the desk thinks of a coin', () => {
  const cases: [string | null, Partial<Candidate>][] = [
    ['scam', { earlyRise: 'jumped', mcapUsd: 5e5 }],
    ['small', { mcapUsd: 5e5 }],
    ['small', { mcapUsd: 5e4 }],
    [null, { mcapUsd: 19999 }],
    [null, { mcapUsd: Number.NaN }],
    ['launchpad', { launchpadId: null }],
    ['mint-authority', { mintAuthorityDisabled: false }],
    ['top-holders', { topHoldersPct: 90 }],
    ['min-liquidity', { liquidityUsd: 1 }],
    [null, { symbol: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }],
  ]
  it.each(cases)('says %s', (reason, facts) => {
    expect(whatWeThinkOf(candidate(facts), DEFAULT_SETTINGS, NOON)).toBe(reason)
  })
  it('knows every reason the safety check can give', () => {
    const facts: Partial<Candidate>[] = [
      { earlyRise: 'unchecked' },
      { bundledPct: 99 },
      { rugRisks: ['rug'] },
      { rugRisks: null },
      { freezeAuthorityDisabled: false },
      { transferFeePct: 9 },
    ]
    for (const fact of facts) {
      const check = factCheck(candidate(fact), DEFAULT_SETTINGS, NOON)!.check
      expect(isLookReason(check), check).toBe(true)
    }
  })
})

describe('following coins', () => {
  const setup = (store: Store | ConstructorParameters<typeof CoinLooks>[0]['store']) => {
    const clock = { now: NOON }
    const looks = new CoinLooks({
      store,
      settings: () => DEFAULT_SETTINGS,
      now: () => clock.now,
    })
    return { clock, looks }
  }
  it('looks at a coin once per reason in six hours, also after a restart', async () => {
    const saveLook = vi.fn<Store['saveLook']>()
    const { clock, looks } = setup({
      saveLook,
      health: isUp,
      looksSince: async () => [{ mint: 'Before', reason: 'small', at: NOON - HOUR }],
      settleLooks: async () => [],
    })
    const coins = ['Before', 'New'].map((mint) => candidate({ mint, mcapUsd: 5e5 }))
    looks.note(coins)
    // Until the history is read, a coin could be counted twice.
    expect(saveLook).not.toHaveBeenCalled()
    await looks.work()
    looks.note(coins)
    looks.note(coins)
    looks.turnedDown({ mint: 'New', check: 'judges' })
    looks.turnedDown({ mint: 'New', check: 'something else' })
    looks.turnedDown({ mint: 'Never seen', check: 'judges' })
    expect(saveLook.mock.calls.map(([{ mint, reason }]) => `${mint} ${reason}`)).toEqual([
      'New small',
      'New judges',
    ])
    expect([...looks.following]).toEqual(['Before', 'New'])
    clock.now += 4 * HOUR + MIN
    expect(looks.following.size).toBe(0)
  })
  it('keeps the price of a coin that was passed over, on the lists and after it left', async () => {
    const clock = { now: NOON }
    const small = candidate({ mint: 'Small', mcapUsd: 5e5 })
    const lists = { coins: [small] }
    const saved: [string, boolean | undefined][] = []
    const log = new PriceLog({
      store: {
        savePrice: ({ mint, inFeed }) => void saved.push([mint, inFeed]),
        health: isUp,
        coinsSeenSince: async () => new Map(),
      },
      settings: () => DEFAULT_SETTINGS,
      coins: async () => lists.coins.map((coin) => ({ ...coin, fetchedAt: clock.now })),
      lookUp: async (mints) => mints.map((mint) => candidate({ mint, fetchedAt: clock.now })),
      alsoFollow: () => new Set(['Small', 'Outside']),
      now: () => clock.now,
    })
    await log.work()
    lists.coins = []
    clock.now += MIN
    await log.work()
    expect(saved).toEqual([
      ['Small', true],
      ['Outside', false],
      ['Small', false],
      ['Outside', false],
    ])
  })
  it('goes through the store and the database, and back', async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    const { clock, looks } = setup(store)
    await looks.work()
    looks.note([candidate({ mint: 'Small', mcapUsd: 5e5 })])
    await store.settle()
    clock.now += HOUR
    await looks.work()
    const none = { up: 0, down: 0, neither: 0, unknown: 0, hourPct: null }
    expect(looks.results).toEqual([{ reason: 'small', coins: 1, pending: 1, ...none }])
    clock.now += 5 * HOUR
    await looks.work()
    // Nobody saw a price, so nothing is known.
    expect(looks.results).toEqual([{ ...none, reason: 'small', coins: 1, pending: 0, unknown: 1 }])
    expect(await store.looksSince(NOON)).toEqual([{ mint: 'Small', reason: 'small', at: NOON }])
    await store.close()
  })
})

describe('what is said about it', () => {
  const result = (over: Partial<LookResult>): LookResult => ({
    ...{ reason: 'judges', coins: 1, up: 0, down: 0, neither: 0, unknown: 0, pending: 0 },
    hourPct: null,
    ...over,
  })
  it('gives no share before there are enough results, and never counts unknown ones', () => {
    expect(upShareOf(undefined)).toBeNull()
    expect(upShareOf(result({ up: ENOUGH_LOOKS - 1, unknown: 50, pending: 50 }))).toBeNull()
    expect(upShareOf(result({ up: ENOUGH_LOOKS / 2, down: ENOUGH_LOOKS / 2, unknown: 9 }))).toBe(50)
  })
  it('tells an agent on a coin page what it asked for: safety, and coins like it', async () => {
    const terminal = new Terminal({
      rows: () => [],
      coin: async (mint) =>
        candidate({ mint, mintAuthorityDisabled: true, freezeAuthorityDisabled: null }),
      bars: async () => [],
      reasonOf: () => 'no-entry',
      chanceOf: () => '30% of 40 looks',
      mayAct: () => true,
      onChange: () => {},
    })
    const text = await terminal.showCoin('Coin')
    expect(text).toContain('first 90 minutes fine')
    expect(text).toContain('more coins can be made: no')
    expect(text).toContain('wallets can be frozen: unknown')
    expect(text).toContain('now: No strategy wanted it yet, 30% of 40 looks')
    expect(terminal.state.coin?.reason).toBe('no-entry')
  })
})
