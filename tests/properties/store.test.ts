import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { DeskWorld } from './deskWorld.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { engine } from '../../server/engine/index.ts'
import { Store } from '../../server/store.ts'
import type { Account, Decision, Trade } from '../../shared/types.ts'
import { position } from '../engine/helpers.ts'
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
  return { store, trouble }
}
const account = (cashUsd: number): Account => ({
  strategy: 'scalp',
  startUsd: 100,
  cashUsd,
  dayStartEquityUsd: 100,
  equityUsd: cashUsd,
})
const held = (id: string, lastPrice = 1) =>
  position({
    id,
    mint: id,
    symbol: id,
    openedAt: NOON,
    lastPriceAt: NOON,
    costUsd: 1,
    tokens: 1,
    tokensRemaining: 1,
    lastPrice,
  })
const closed = (id: string, pnlUsd: number, closedAt = NOON): Trade => ({
  id,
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
  at: NOON,
  names: 0,
})

async function play(list: Event[], seen: { crashes: number; restarts: number }) {
  await postgres.empty()
  const file = newFile()
  const app = await openStore(file)
  const model = nothingYet()
  const saveBalance = () => app.store.saveAccount(account(model.cashUsd))
  const change = async ({ do: what, which }: Event) => {
    const { store, trouble } = app
    model.at += 1_000
    const id = [...model.open.keys()][which % Math.max(1, model.open.size)]
    const name = `new${model.names++}`
    if (what === 'open') {
      model.open.set(name, 1)
      model.cashUsd -= 1
      store.savePosition(held(name))
      saveBalance()
    } else if (what === 'price' && id) {
      model.open.set(id, 1 + which)
      store.savePosition(held(id, 1 + which))
    } else if (what === 'close' && id) {
      model.open.delete(id)
      model.closed.set(id, which)
      model.cashUsd += 1 + which
      saveBalance()
      store.dropPosition(id)
      store.addTrade(closed(id, which, model.at))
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
    expect(app.store.accounts()[0]!.cashUsd).toBe(model.cashUsd)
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
    expect(store.accounts()[0]!.cashUsd).toBe(model.cashUsd)
  }
}

describe('the records', () => {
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
    store.saveAccount(account(100))
    await store.settle()
    const error = Object.assign(new Error(message), code ? { code } : {})
    trouble.once = { matches: /insert into "trades"/, error }
    store.addTrade(closed('good', 1))
    await store.settle()
    await store.settle()
    const isSafe = (await postgres.count('trades')) + store.health.waiting > 0
    expect([store.trades().length, isSafe]).toEqual([1, true])
  })
  it('are not replaced by new balances when the local file is gone and the database is late', async () => {
    const first = await openStore()
    first.store.saveAccount(account(40))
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
    const scalp = world.desk.accounts.find(({ strategy }) => strategy === 'scalp')!
    expect(scalp.cashUsd).toBe(40)
    expect(world.desk.positions).toHaveLength(1)
    expect(store.accounts().find(({ strategy }) => strategy === 'scalp')!.cashUsd).toBe(40)
  })
})
