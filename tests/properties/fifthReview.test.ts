import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SignIns } from '../../server/agents/signIn.ts'
import { engine } from '../../server/engine/index.ts'
import { Store } from '../../server/store.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Pool, ProviderId } from '../../shared/types.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'
import { DeskWorld } from './deskWorld.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const postgres = new MemoryDatabase()
const folder = mkdtempSync(join(tmpdir(), 'desk-pool-'))
const opened: Store[] = []
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(() => postgres.empty())
afterAll(async () => {
  for (const store of opened) await store.close()
  await postgres.stop()
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
})
const files = { count: 0 }
const newFile = () => join(folder, `${files.count++}.db`)
const openStore = async (file = ':memory:', isAway = false) => {
  const { database, trouble } = postgres.connect()
  trouble.isAway = isAway
  const store = new Store(file, { database, strategies: engine.strategies })
  opened.push(store)
  await store.open()
  return { store, trouble }
}
const poolNumber = (number: number, over: Partial<Pool> = {}): Pool => ({
  ...{ number, strategy: 'scalp', startUsd: 100, cashUsd: 100, equityUsd: 100, peakUsd: 100 },
  ...{ dayStartEquityUsd: 100, dayStartedAt: NOON, startedAt: NOON + number * 1000 },
  ...{ endedAt: null, strategySince: NOON, strategyStartUsd: 100 },
  ...over,
})
/** Settles until nothing is waiting, also after an outage was noticed. */
const settleAll = async (store: Store) => {
  await store.settle()
  await store.settle()
  await store.settle()
}

describe('findings of the fifth review', () => {
  it('a new pool stays open when "start again" is sent twice after a crash', async () => {
    const [file, copy] = [newFile(), newFile()]
    const { store, trouble } = await openStore(file)
    store.savePool(poolNumber(1))
    await settleAll(store)
    trouble.isAway = true
    store.startAgain(NOON + 2000)
    store.savePool(poolNumber(2))
    // The local file as it is when the app dies after the database said yes.
    const local = new DatabaseSync(file)
    local.exec(`VACUUM INTO '${copy.replaceAll('\\', '/')}'`)
    local.close()
    trouble.isAway = false
    await settleAll(store)
    const next = await openStore(copy)
    await settleAll(next.store)
    next.store.savePool(poolNumber(2, { cashUsd: 150, equityUsd: 150 }))
    await settleAll(next.store)
    const elsewhere = await openStore()
    expect(elsewhere.store.pools()).toMatchObject([{ number: 2, cashUsd: 150 }])
  })
  it('no strategy is replaced while the results so far cannot be read', async () => {
    const file = newFile()
    const first = await openStore(file)
    first.store.savePool(poolNumber(1, { cashUsd: 85, equityUsd: 85 }))
    await settleAll(first.store)
    await first.store.close()
    const { store } = await openStore(file, true)
    const world = new DeskWorld()
    world.store = store
    world.crash()
    await world.tick()
    expect(store.hasReadHistory).toBe(false)
    expect(store.strategySwitches()).toEqual([])
  })
  it('money of a sale is counted once when the app dies in the middle of it', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    const dies = vi.spyOn(world.store, 'dropPosition').mockImplementation(() => {
      throw new Error('The power went out.')
    })
    world.prices.set('CoinA', 0.8)
    await world.tick()
    dies.mockRestore()
    world.crash()
    await world.tick()
    const earned = world.store.trades().reduce((total, { pnlUsd }) => total + pnlUsd, 0)
    expect(world.desk.positions).toEqual([])
    expect(world.desk.pool.cashUsd).toBeCloseTo(100 + earned, 6)
  })
  it('a sale that could not be saved is tried again, and pays once', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    const before = world.desk.pool.cashUsd
    const fails = vi.spyOn(world.store, 'addTrade').mockImplementationOnce(() => {
      throw new Error('The disk is full.')
    })
    world.prices.set('CoinA', 0.8)
    await world.tick()
    expect(fails).toHaveBeenCalledTimes(1)
    expect([world.desk.pool.cashUsd, world.desk.positions.length]).toEqual([before, 1])
    await world.tick()
    const [trade] = world.store.trades()
    expect(world.desk.positions).toEqual([])
    expect(world.desk.pool.cashUsd).toBeCloseTo(100 + trade!.pnlUsd, 6)
  })
  it('a real coin is sold even when the sale cannot be saved, and asked for only while it is open', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    const fails = vi.spyOn(world.store, 'addTrade').mockImplementation(() => {
      throw new Error('The disk is full.')
    })
    world.prices.set('CoinA', 0.5)
    await world.tick()
    expect(world.sold).toMatchObject([[world.desk.positions[0]!.id, 1, true]])
    fails.mockRestore()
    await world.tick()
    await world.tick()
    expect(world.sold).toHaveLength(2)
  })
  it('a setting never ends the pool in use', () => {
    const world = new DeskWorld()
    world.store.savePool({ ...world.desk.pool, cashUsd: 45, equityUsd: 45 })
    world.crash()
    const tighter = { ...world.desk.settings, maxCoinPct: 10 }
    expect(() => world.desk.updateSettings(tighter)).toThrow(/would end/)
    expect([world.desk.settings.maxCoinPct, world.desk.pool.number]).toEqual([25, 1])
    world.desk.updateSettings({ ...tighter, maxCoinPct: 20 })
    expect(world.desk.settings.maxCoinPct).toBe(20)
  })
  it('a buy costs its money or did not happen, when the app dies in the middle of it', async () => {
    const world = new DeskWorld()
    const dies = vi.spyOn(world.store, 'savePool').mockImplementation(() => {
      throw new Error('The power went out.')
    })
    await world.offerOne().catch(() => undefined)
    expect(dies).toHaveBeenCalled()
    dies.mockRestore()
    world.crash()
    expect(world.desk.positions).toEqual([])
    expect(world.desk.pool.cashUsd).toBe(100)
  })
  it('a model that is switched off is not asked anything, also not at the start', async () => {
    const { usage } = new DeskWorld()
    for (const provider of ['claude', 'grok'] as const) usage.setConfigured(provider, false)
    const sayHello = vi.fn((provider: ProviderId) =>
      Promise.resolve({ ok: true, detail: provider }),
    )
    const method = {
      isSignedIn: () => Promise.resolve({ ok: true, error: null }),
      open: () => Promise.resolve(),
    }
    const signIns = new SignIns({
      usage,
      judges: { sayHello },
      settings: () => ({
        ...DEFAULT_SETTINGS,
        providers: { claude: true, grok: false, openai: false, gemini: false, local: false },
      }),
      onChange: () => undefined,
      announce: () => undefined,
      methods: { claude: method, grok: method },
    })
    await signIns.refresh()
    expect(sayHello.mock.calls.map(([provider]) => provider)).toEqual(['claude'])
  })
  it('a trade that names no pool is not added to the one in use', async () => {
    const file = newFile()
    const { store } = await openStore()
    store.savePool(poolNumber(1))
    await settleAll(store)
    const away = await openStore(file, true)
    await away.store.close()
    const local = new DatabaseSync(file)
    const old = {
      ...{ id: 'old', strategy: 'scalp', mint: 'Old', symbol: 'O', openedAt: NOON, costUsd: 10 },
      ...{ closedAt: NOON + 1, proceedsUsd: 2, pnlUsd: -8, pnlPct: -80, feesUsd: 0 },
      ...{ exitReason: 'stop', confidence: null },
    }
    local
      .prepare('INSERT INTO waiting(kind, id, json) VALUES (?, ?, ?)')
      .run('trade', old.id, JSON.stringify(old))
    local.close()
    const next = await openStore(file)
    await settleAll(next.store)
    expect(await postgres.count('trades')).toBe(0)
  })
  it('a pool that can no longer buy anything counts as empty', async () => {
    const world = new DeskWorld()
    world.desk.updateSettings({ ...DEFAULT_SETTINGS, maxCoinPct: 10 })
    const left = { cashUsd: 45, equityUsd: 45, dayStartEquityUsd: 45, strategyStartUsd: 45 }
    world.store.savePool({ ...world.desk.pool, ...left })
    world.crash()
    await world.offerOne()
    await world.tick()
    expect(world.desk.positions.length + world.desk.pool.number).toBeGreaterThan(1)
  })
})
