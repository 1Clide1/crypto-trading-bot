import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { DeskWorld } from './deskWorld.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { engine } from '../../server/engine/index.ts'
import { Store } from '../../server/store.ts'
import type { Decision, LaunchpadAccess, Trade } from '../../shared/types.ts'
import { pool, position } from '../engine/helpers.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'
import { holds } from './check.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const postgres = new MemoryDatabase()
const folder = mkdtempSync(join(tmpdir(), 'desk-store-'))
const files = { count: 0 }
const newFile = () => join(folder, `${files.count++}.db`)
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(() => postgres.empty())
/** Every store, with a way to cut it off, so none is still busy when the tests are over. */
const opened: { store: Store; cutOff: () => void }[] = []
afterAll(async () => {
  for (const { store, cutOff } of opened) {
    cutOff()
    await store.close()
  }
  await postgres.stop()
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
})

const openStore = async (file = ':memory:', isAway = false) => {
  const { database, trouble } = postgres.connect()
  trouble.isAway = isAway
  const store = new Store(file, { database, strategies: engine.strategies })
  const cutOff = () => {
    trouble.isAway = true
  }
  opened.push({ store, cutOff })
  await store.open()
  return { store, trouble, cutOff }
}
const poolWith = (cashUsd: number, number = 1) => pool({ number, cashUsd, equityUsd: cashUsd })
const held = (id: string, lastPrice = 1, poolNumber = 1) =>
  position({
    id,
    mint: id,
    symbol: id,
    launchpadId: 'pump-fun',
    entryMcapUsd: 5e6,
    pool: poolNumber,
    openedAt: NOON,
    lastPriceAt: NOON,
    costUsd: 1,
    tokens: 1,
    tokensRemaining: 1,
    lastPrice,
  })
const savePrice = (store: Store, mint: string, at: number, inFeed: boolean) =>
  store.savePrice({
    ...{ mint, at, inFeed, mcapUsd: 2e6, symbol: mint, priceUsd: 1, liquidityUsd: 1e5 },
    ...{ m5Pct: 1, h1Pct: 1, h24Pct: 1, buys: 1, sells: 1, buyVolumeUsd: 1, sellVolumeUsd: 1 },
    ...{ holders: 5, topHoldersPct: 10, launchpadId: 'pump-fun' },
  })
const closed = (id: string, pnlUsd: number, closedAt = NOON, poolNumber = 1): Trade => ({
  id,
  pool: poolNumber,
  strategy: 'scalp',
  mint: id,
  symbol: id,
  openedAt: NOON,
  closedAt,
  costUsd: 1,
  proceedsUsd: 1 + pnlUsd,
  pnlUsd,
  pnlPct: pnlUsd * 100,
  feesUsd: 0,
  exitReason: 'stop',
  confidence: null,
})
const judged = (id: string, outcome: boolean | null): Decision => ({
  id,
  at: NOON,
  mint: 'judged',
  symbol: 'J',
  priceUsd: 1,
  score: 50,
  answers: [],
  failures: [],
  confidence: null,
  action: 'skip',
  reason: '',
  strategies: [],
  outcome,
  resolvedAt: outcome === null ? null : NOON,
})

const events = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constantFrom('open', 'price', 'close', 'pick', 'judge', 'grade'),
      which: fc.nat(3),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constantFrom('away', 'awaySoon', 'back', 'settle', 'crash', 'startAgain'),
      which: fc.nat(12),
    }),
  },
)
type Event = typeof events extends fc.Arbitrary<infer One> ? One : never

/** What the records should be, kept as simply as possible. */
const nothingYet = () => ({
  open: new Map<string, number>(),
  closed: new Map<string, number>(),
  judged: new Map<string, boolean | null>(),
  closedBefore: 0,
  picks: 0,
  cashUsd: 100,
  pool: 1,
  at: NOON,
  names: 0,
})

async function play(list: Event[], seen: { crashes: number; restarts: number }) {
  await postgres.empty()
  const file = newFile()
  const app = await openStore(file)
  const model = nothingYet()
  const saveBalance = () => app.store.savePool(poolWith(model.cashUsd, model.pool))
  const change = async ({ do: what, which }: Event) => {
    const { store, trouble } = app
    model.at += 1_000
    const id = [...model.open.keys()][which % Math.max(1, model.open.size)]
    const name = `new${model.names++}`
    if (what === 'open') {
      model.open.set(name, 1)
      model.cashUsd -= 1
      store.savePosition(held(name, 1, model.pool))
      saveBalance()
    } else if (what === 'price' && id) {
      model.open.set(id, 1 + which)
      store.savePosition(held(id, 1 + which, model.pool))
    } else if (what === 'close' && id) {
      model.open.delete(id)
      model.closed.set(id, which)
      model.cashUsd += 1 + which
      saveBalance()
      store.dropPosition(id)
      store.addTrade(closed(id, which, model.at, model.pool))
    } else if (what === 'pick') {
      model.picks++
      const pick = { mint: 'listed', group: 'top' as const, at: model.at, priceUsd: 1 }
      store.savePick({ ...pick, outcome: 'pending', changePct: null })
    } else if (what === 'judge') {
      model.judged.set(name, null)
      store.saveDecision(judged(name, null))
    } else if (what === 'grade') {
      const old = [...model.judged.keys()][which]
      if (!old) return
      model.judged.set(old, true)
      store.saveDecision(judged(old, true))
    } else if (what === 'startAgain' && !model.open.size) {
      seen.restarts++
      model.closedBefore += model.closed.size
      model.closed.clear()
      model.cashUsd = 100
      store.startAgain(model.at)
      model.pool = store.nextPoolNumber
      saveBalance()
    } else if (what === 'crash') {
      seen.crashes++
      // Nothing the old app was doing goes on.
      trouble.isAway = true
      Object.assign(app, await openStore(file))
    } else if (what === 'settle') await store.settle()
    else if (what === 'away') trouble.isAway = true
    else if (what === 'awaySoon') trouble.statementsLeft = which
    else if (what === 'back') Object.assign(trouble, { isAway: false, statementsLeft: Infinity })
  }
  const openTrades = (store: Store) =>
    new Map(store.positions().map(({ id, lastPrice }) => [id, lastPrice]))
  saveBalance()
  for (const event of list) {
    await change(event)
    // With or without the database, the app always knows its open trades and its cash.
    expect(openTrades(app.store)).toEqual(model.open)
    expect(app.store.pools().map(({ cashUsd }) => cashUsd)).toEqual([model.cashUsd])
  }
  Object.assign(app.trouble, { isAway: false, statementsLeft: Infinity })
  await app.store.settle()
  await app.store.settle()
  expect(app.store.health).toMatchObject({ isUp: true, waiting: 0, issues: 0 })
  expect(await postgres.count(`trades where status = 'open'`)).toBe(model.open.size)
  expect(await postgres.count(`trades where status = 'closed'`)).toBe(
    model.closed.size + model.closedBefore,
  )
  expect(await postgres.count('feed_picks')).toBe(model.picks)
  const elsewhere = await openStore()
  expect(openTrades(elsewhere.store)).toEqual(model.open)
  for (const { store } of [app, elsewhere]) {
    expect(new Map(store.trades().map(({ id, pnlUsd }) => [id, pnlUsd]))).toEqual(model.closed)
    expect(new Map(store.decisions().map(({ id, outcome }) => [id, outcome]))).toEqual(model.judged)
    expect(store.pools()).toMatchObject([{ number: model.pool, cashUsd: model.cashUsd }])
  }
}

describe('the records', () => {
  it('refuses late copies of a closed trade and pool even without an external database', async () => {
    const { store } = await openStore()
    const first = poolWith(100)
    store.savePool(first)
    store.savePosition(held('late'))
    await store.settle()
    store.dropPosition('late')
    store.addTrade(closed('late', 0, NOON + 1000))
    store.savePool({ ...first, endedAt: NOON + 2000 })
    await store.settle()
    expect(await postgres.count("trades where status='closed'")).toBe(1)
    expect(await postgres.count("pools where status='closed'")).toBe(1)
    const { store: late } = await openStore()
    late.savePosition(held('late', 9))
    late.savePool(first)
    await late.settle()
    expect(late.health.issues).toBe(0)
    expect(await postgres.count("trades where status='closed' and tokens_left=0")).toBe(1)
    expect(await postgres.count("pools where status='closed'")).toBe(1)
  })

  it('are never lost, doubled or reopened, in any order of saves, outages and crashes', async () => {
    const seen = { crashes: 0, restarts: 0 }
    const list = fc.array(events, { minLength: 3, maxLength: 30, size: 'max' })
    await holds(list, (some) => play(some, seen), 25)
    if (process.env['REPLAY']) return
    expect(seen.crashes).toBeGreaterThan(10)
    expect(seen.restarts).toBeGreaterThan(5)
  }, 600_000)
  const faults: [string, string | null, string][] = [
    ['a dropped connection', null, 'Connection terminated unexpectedly'],
    ['a server restart', '57P01', 'terminating connection due to administrator command'],
    ['a deadlock', '40P01', 'deadlock detected'],
    ['a full disk', '53100', 'could not extend file: No space left on device'],
    ['a statement that took too long', '57014', 'canceling statement due to statement timeout'],
  ]
  it.each(faults)('survive %s', async (_name, code, message) => {
    const { store, trouble } = await openStore()
    store.savePool(poolWith(100))
    await store.settle()
    const error = Object.assign(new Error(message), code ? { code } : {})
    trouble.once = { matches: /insert into "trades"/, error }
    store.addTrade(closed('good', 1))
    await store.settle()
    await store.settle()
    const isSafe = (await postgres.count('trades')) + store.health.waiting > 0
    expect([store.trades().length, isSafe]).toEqual([1, true])
  })
  it.each([
    ['its launchpad is only being tested', { launchpadId: 'letsbonk' }],
    ['its launchpad is not known', { launchpadId: undefined }],
    ['its launchpad is new', { launchpadId: 'new:scam.fun' }],
    ['it is worth one dollar too little', { entryMcapUsd: 999_999 }],
    ['nobody noted what it was worth', { entryMcapUsd: undefined }],
  ])('are refused by the database itself when a coin was bought and %s', async (_why, facts) => {
    const { store } = await openStore()
    store.savePool(poolWith(100))
    store.savePosition({ ...held('bad'), ...facts })
    await store.settle()
    expect(await postgres.count('trades')).toBe(0)
    expect(await postgres.count("data_issues where reason like '%may not be bought%'")).toBe(1)
  })
  it('of a trade are judged by the switch at the moment it was bought, however late they come', async () => {
    const pad = { launchpadId: 'pump-fun' }
    await holds(
      fc.record({
        isOneByOne: fc.boolean(),
        isLater: fc.boolean(),
        flips: fc.array(fc.constantFrom<LaunchpadAccess>('off', 'test', 'full'), { maxLength: 4 }),
      }),
      async ({ isOneByOne, isLater, flips }) => {
        await postgres.empty()
        const { store } = await openStore()
        const pause = async () => {
          if (isOneByOne) await store.settle()
        }
        store.savePool(poolWith(100))
        const states = flips.reduce<LaunchpadAccess[]>((all, next) => [...all, next], ['full'])
        for (const [index, access] of states.entries()) {
          const at = NOON + index * 1000
          if (index) store.saveSwitch({ ...pad, at, was: states[index - 1]!, access })
          store.savePosition({ ...held(`buy${index}`), openedAt: at, lastPriceAt: at })
          await pause()
        }
        // A new price for trades that are already open.
        if (isLater) store.savePosition({ ...held('buy0', 1.5), lastPriceAt: NOON + 9000 })
        await store.settle()
        const allowed = states.filter((access) => access === 'full').length
        expect(await postgres.count("trades where status = 'open'")).toBe(allowed)
        expect(await postgres.count('trades where last_price = 1.5')).toBe(isLater ? 1 : 0)
        expect(await postgres.count(`launchpads where access = '${states.at(-1)}'`)).toBe(1)
      },
      40,
    )
    // Each case empties and fills a real database, which takes longer while the computer is busy.
  }, 30_000)
  it('of a trade from before the launchpad rules are still kept up to date', async () => {
    const { store } = await openStore()
    const old = { ...held('old'), launchpadId: undefined } as ReturnType<typeof held>
    store.savePool(poolWith(100))
    await postgres.run('alter table trades disable trigger check_new_trade')
    store.savePosition(old)
    await store.settle()
    await postgres.run('alter table trades enable trigger check_new_trade')
    store.savePosition({ ...old, lastPrice: 1.5 })
    await store.settle()
    expect(await postgres.count('trades where last_price = 1.5')).toBe(1)
    expect(await postgres.count('data_issues')).toBe(0)
  })
  it('of a refused buy stay out after a restart as well', async () => {
    const file = newFile()
    const first = await openStore(file)
    first.store.savePool(poolWith(100))
    first.store.savePosition({ ...held('bad'), launchpadId: 'heaven' })
    await first.store.settle()
    first.cutOff()
    await first.store.close()
    const { store } = await openStore(file)
    store.addTrade(closed('bad', 1))
    store.addTrade(closed('good', 1))
    await store.settle()
    expect(store.trades().map(({ id }) => id)).toEqual(['good'])
    expect(await postgres.count("trades where id = 'bad'")).toBe(0)
  })
  it('survive a fault that comes while the ones next to a refused one are saved', async () => {
    const { store, trouble } = await openStore()
    store.savePool(poolWith(100))
    await store.settle()
    store.savePosition({ ...held('bad'), launchpadId: 'heaven' })
    savePrice(store, 'Good', NOON, true)
    // The refused buy comes first and stops the whole group, so the fault hits the price alone.
    trouble.once = {
      matches: /insert into "prices"/,
      error: new Error('Connection terminated unexpectedly'),
    }
    await store.settle()
    expect(trouble.once).toBeNull()
    await store.settle()
    expect([await postgres.count('prices'), await postgres.count('trades')]).toEqual([1, 0])
  })
  it('of a refused buy are noted once, and its stop goes on', async () => {
    const { store } = await openStore()
    store.savePool(poolWith(100))
    const bad = { ...held('bad'), launchpadId: 'heaven' }
    for (const lastPrice of [1, 1.1, 1.2]) {
      store.savePosition({ ...bad, lastPrice })
      await store.settle()
    }
    expect(await postgres.count('data_issues')).toBe(1)
    expect(store.positions()[0]!.lastPrice).toBe(1.2)
  })
  it('refuse a coin that was worth $1M at once, but only from when that was known', async () => {
    const { store } = await openStore()
    store.savePool(poolWith(100))
    const rise = { bornAt: NOON - 9e6, verdict: 'jumped' as const, peakUsd: 2e6, checkedAt: NOON }
    for (const mint of ['late', 'early']) store.saveEarlyRise({ mint, symbol: mint, ...rise })
    store.savePosition({ ...held('late'), openedAt: NOON + 1 })
    store.savePosition({ ...held('early'), openedAt: NOON - 1 })
    await store.settle()
    expect(await postgres.count("trades where id = 'early'")).toBe(1)
    expect(await postgres.count('trades')).toBe(1)
    const elsewhere = await openStore()
    expect(elsewhere.store.earlyRises().get('late')).toMatchObject({ symbol: 'late', ...rise })
    expect((await store.coinsSeenSince(NOON)).get('late')).toBe(NOON)
  })
  it('of a scam are never replaced, not even by a copy that did not know', async () => {
    const rise = { mint: 'Scam', symbol: 'S', bornAt: NOON - 9e6, peakUsd: 2e6, checkedAt: NOON }
    const [knows, doesNot] = [await openStore(), await openStore()]
    knows.store.saveEarlyRise({ ...rise, verdict: 'jumped' })
    await knows.store.settle()
    doesNot.store.saveEarlyRise({ ...rise, verdict: 'fine', peakUsd: 1 })
    knows.store.saveEarlyRise({ ...rise, verdict: 'fine', peakUsd: 1 })
    for (const { store } of [knows, doesNot]) await store.settle()
    expect(await postgres.count("coins where early_rise = 'jumped' and early_peak_usd = 2e6")).toBe(
      1,
    )
    expect(knows.store.earlyRises().get('Scam')!.verdict).toBe('jumped')
  })
  it('of scans and exchange listings come back as they were, the latest of each', async () => {
    const { store } = await openStore()
    const scan = (id: string, at: number, heldPct: number | null) => ({
      ...{ id, mint: 'Coin', symbol: 'C', at, heldPct, launchBoughtPct: 4.5, direction: null },
      ...(heldPct === null
        ? { wallets: null, groups: null, problem: 'busy' }
        : { wallets: 5, groups: [{ wallets: 5, heldPct }], problem: null }),
    })
    for (const check of [scan('b', NOON + 2, 9), scan('a', NOON, 3), scan('c', NOON + 3, null)])
      store.saveBundlerCheck(check)
    const listed = {
      ...{ mint: 'Coin', symbol: 'C', checkedAt: NOON },
      on: [
        { exchange: 'Gate', firstSeenAt: NOON, goneAt: NOON + 5, isNew: true },
        { exchange: 'Kraken', firstSeenAt: NOON, goneAt: null, isNew: false },
      ],
    }
    store.saveListings(listed)
    store.saveListings({ ...listed, on: listed.on.slice(1) })
    await store.settle()
    const { store: elsewhere } = await openStore()
    expect(await postgres.count('bundler_checks')).toBe(3)
    expect(elsewhere.bundlerChecks().get('Coin')).toEqual(scan('c', NOON + 3, null))
    expect(elsewhere.listings().get('Coin')).toEqual({ ...listed, on: listed.on.slice(1) })
    expect(store.health.issues).toBe(0)
  })
  it('of prices tell which coins were in the feed, and when last', async () => {
    const { store } = await openStore()
    savePrice(store, 'Left', NOON, true)
    // Followed after it left, and still worth over $1M.
    savePrice(store, 'Left', NOON + 60_000, false)
    savePrice(store, 'Old', NOON - 60_000, true)
    await store.settle()
    expect([...(await store.coinsSeenSince(NOON))]).toEqual([['Left', NOON]])
  })
  it('never get a guessed balance on the chart', async () => {
    const first = await openStore()
    first.store.savePool(poolWith(40))
    await first.store.settle()
    const { store, trouble } = await openStore(':memory:', true)
    const world = new DeskWorld()
    world.store = store
    world.crash()
    world.desk.start()
    await world.tick()
    trouble.isAway = false
    await store.settle()
    world.desk.readHistory()
    world.now += 6 * 60_000
    await world.tick()
    const points = store.equity()
    expect(points.map(({ equityUsd }) => equityUsd)).toEqual([40])
  })
  it('are not replaced by new balances when the local file is gone and the database is late', async () => {
    const first = await openStore()
    first.store.savePool(poolWith(40))
    first.store.savePosition(held('open'))
    await first.store.settle()
    const { store, trouble } = await openStore(':memory:', true)
    const world = new DeskWorld()
    world.store = store
    world.crash()
    await world.tick()
    trouble.isAway = false
    await store.settle()
    world.desk.readHistory()
    expect(world.desk.pool.cashUsd).toBe(40)
    expect(world.desk.positions).toHaveLength(1)
    expect(store.pools().map(({ cashUsd }) => cashUsd)).toEqual([40])
  })
})
