import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { liveParts } from '../server/liveParts.ts'
import type { LiveDeps } from '../server/liveParts.ts'
import { Store } from '../server/store.ts'
import type { DeskReport, DeskSnapshot, Trade } from '../shared/types.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { REHEARSED, SystemCheck, broken, tooEarly, working } from '../server/systemCheck.ts'
import type { Part } from '../server/systemCheck.ts'

const setup = (parts: Part[], longestMs = 1_000) => {
  const clock = { now: 1_000_000 }
  const [save, announce] = [vi.fn(), vi.fn()]
  const check = new SystemCheck({
    ...{ live: () => parts, save, announce, onChange: () => {} },
    ...{ now: () => clock.now, rehearsed: [], longestMs },
  })
  return { check, clock, save, announce }
}

describe('the rehearsal', () => {
  it.each(REHEARSED)('$part works', async ({ look }) => {
    const found = await look()
    expect(typeof found).toBe('string')
    expect(found).not.toBe('')
  })
})

describe('the system check', () => {
  it('says of each part what was found, and a part that throws or hangs stops no other', async () => {
    const { check, save } = setup(
      [
        { part: 'plain', look: () => 'fine' },
        { part: 'throws', look: () => Promise.reject(new Error('no internet')) },
        { part: 'hangs', look: () => new Promise(() => {}) },
        { part: 'early', look: () => tooEarly('3 of 20') },
        { part: 'bad', look: () => broken('wrong') },
        { part: 'last', look: async () => working('ok') },
      ],
      30,
    )
    await check.run()
    expect(check.state.parts.map(({ part, status }) => [part, status])).toEqual([
      ...[['plain', 'working'] as const, ['throws', 'not-working'] as const],
      ...[['hangs', 'not-working'] as const, ['early', 'not-enough-data'] as const],
      ...[['bad', 'not-working'] as const, ['last', 'working'] as const],
    ])
    expect(check.state.parts[1]!.reason).toBe('no internet')
    expect(check.state.parts[2]!.reason).toMatch(/No answer within/)
    expect(save).toHaveBeenCalledTimes(6)
    expect(check.state).toMatchObject({ isRunning: false, at: 1_000_000 })
  })
  it('tells once when a part breaks, and when everything works again', async () => {
    const state = { isUp: true }
    const { check, announce } = setup([
      { part: 'Feed', look: () => (state.isUp ? 'fine' : broken('old')) },
    ])
    await check.run()
    expect(announce).not.toHaveBeenCalled()
    state.isUp = false
    await check.run()
    await check.run()
    expect(announce.mock.calls).toEqual([[false, expect.stringContaining('Feed')]])
    state.isUp = true
    await check.run()
    expect(announce).toHaveBeenLastCalledWith(true, expect.stringContaining('works again'))
  })
  it('runs some minutes after a start, then once a day, and never twice at once', async () => {
    const look = vi.fn(() => 'fine')
    const { check, clock } = setup([{ part: 'one', look }])
    await check.work()
    expect(look).not.toHaveBeenCalled()
    clock.now += 4 * 60_000
    await Promise.all([check.work(), check.work(), check.run()])
    expect(look).toHaveBeenCalledTimes(1)
    // Awake all the time: a long silence would mean that the computer slept.
    const stayAwake = async (minutes: number): Promise<void> => {
      if (!minutes) return
      clock.now += 60_000
      await check.work()
      await stayAwake(minutes - 1)
    }
    await stayAwake(23 * 60)
    expect(look).toHaveBeenCalledTimes(1)
    await stayAwake(60)
    expect(look).toHaveBeenCalledTimes(2)
  })
})

describe('the live parts', () => {
  const NOW = 10_000_000
  const full = {
    ...{ candles: 9_000, candleCoins: 12, priceMinutes: 1, walletTrades: 40 },
    ...{
      bundlerChecks: 80,
      tests: 6,
      candleMinutes: 60,
      testMinutes: 60,
      candlesDue: 0,
      coinsWaiting: 0,
    },
  }
  const trade = { id: 't', symbol: 'COIN', pnlUsd: -1.5 } as Trade
  const world = (over: Partial<LiveDeps> = {}, snapshot: Partial<DeskSnapshot> = {}): LiveDeps => ({
    now: () => NOW,
    snapshot: () => ({
      marketFeed: { at: NOW - 5_000, error: null, coins: [{ bundledPct: 3 }] as never },
      usage: [{ provider: 'claude', enabled: true, configured: true, level: 'ok' }] as never,
      signIns: { claude: { check: { ok: true, detail: 'Answered.' } } } as never,
      local: { problem: null } as never,
      database: { isUp: true, waiting: 0, issues: 0, problem: null },
      trades: [trade],
      strategyRecord: [{ strategy: 'scalp', measured: 30 }] as never,
      pool: { strategy: 'scalp' } as never,
      ...snapshot,
    }),
    isFeedNeeded: () => true,
    prices: async ([mint]) => [{ mint: mint!, priceUsd: 60, liquidityUsd: null, at: NOW }],
    store: {
      filled: async () => full,
      newestTrade: async () => ({ id: 't', pnlUsd: -1.5, hasCosts: true, hasDecision: true }),
    },
    briefing: () => 'The pool trades scalp: none finished.',
    analytics: () => ({ strategies: [{ trades: 1, netPnlUsd: -1.5 }] }) as DeskReport,
    trackedWallets: () => 4,
    ...{ walletsAnsweredAt: () => NOW - 60_000, awakeSince: () => NOW - 300_000 },
    ...over,
  })
  const statusOf = async (deps: LiveDeps, wanted: string, trades = [trade]) => {
    const { look } = liveParts(deps, () => trades).find(({ part }) => part === wanted)!
    const found = await look()
    return typeof found === 'string' ? 'working' : found.status
  }

  it('work when everything is as it should be, except what the user switched off', async () => {
    const parts = liveParts(world(), () => [trade])
    const found = await Promise.all(
      parts.map(async ({ part }) => [part, await statusOf(world(), part)] as const),
    )
    expect(found.filter(([, status]) => status !== 'working').map(([part]) => part)).toEqual([
      ...['Grok', 'ChatGPT', 'Gemini', 'The model on this computer'],
    ])
  })
  it.each<[string, Partial<LiveDeps>, Partial<DeskSnapshot>]>([
    ['The feed', {}, { marketFeed: { at: NOW - 300_000, coins: [{}] as never, error: null } }],
    ['Live prices', { prices: async () => [] }, {}],
    ['The database', {}, { database: { isUp: false, waiting: 3, issues: 0, problem: 'gone' } }],
    [
      'The price history',
      { store: { filled: async () => ({ ...full, priceMinutes: 90 }), newestTrade: vi.fn() } },
      {},
    ],
    [
      'The linked-wallet scanner',
      {},
      { marketFeed: { at: NOW, coins: [{ bundledPct: null }] as never, error: null } },
    ],
    ['Claude', {}, { signIns: { claude: { check: { ok: false, detail: 'late' } } } as never }],
    ['What models read first', { briefing: () => 'The pool trades runner: none finished.' }, {}],
    ['One real trade, from the database to Analytics', {}, { trades: [] }],
    ['One real trade, from the database to Analytics', {}, { trades: [{ ...trade, pnlUsd: 1.5 }] }],
    [
      'The sums in Analytics',
      { analytics: () => ({ strategies: [] }) as unknown as DeskReport },
      {},
    ],
  ])('%s is called broken when it is', async (part, deps, snapshot) => {
    expect(await statusOf(world(deps, snapshot), part)).toBe('not-working')
  })
  it('makes no news of one failed answer, but of two', async () => {
    const after = (failures: number) => {
      const lastCall = { at: NOW, error: 'late', failures }
      const own = { provider: 'claude', enabled: true, configured: true, level: 'ok', lastCall }
      return statusOf(world({}, { usage: [own] as never }), 'Claude')
    }
    expect(await after(1)).toBe('not-enough-data')
    expect(await after(2)).toBe('not-working')
  })
  it('calls nothing broken that only rests or has too little yet', async () => {
    const quiet = world({
      ...{ isFeedNeeded: () => false, trackedWallets: () => 0, briefing: () => null },
      store: {
        filled: async () => ({
          ...{ candles: 0, candleCoins: 0, priceMinutes: null, walletTrades: 0 },
          ...{
            bundlerChecks: 0,
            tests: 0,
            candleMinutes: null,
            testMinutes: null,
            candlesDue: 0,
            coinsWaiting: 0,
          },
        }),
        newestTrade: async () => null,
      },
    })
    const none = { status: 'not-enough-data' }
    for (const part of [
      ...['The feed', 'The price history', 'Candles for the tests', 'Tests of the strategies'],
      ...['The wallet tracker', 'What models read first'],
      'One real trade, from the database to Analytics',
    ])
      expect(await statusOf(quiet, part), part).toBe(none.status)
    expect(await statusOf(quiet, 'The sums in Analytics', [])).toBe(none.status)
  })
})

describe('what the database says of itself', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('counts what is there, saves a check, and knows when there is no trade', async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    expect(await store.filled()).toMatchObject({ candles: 0, priceMinutes: null, tests: 0 })
    expect(await store.newestTrade()).toBeNull()
    expect((await store.filled())!.testMinutes).toBeNull()
    store.saveCheck({
      ...{
        id: 'c1',
        at: Date.now(),
        part: 'The feed',
        status: 'working',
        reason: 'fine',
        tookMs: 3,
      },
    })
    await store.settle()
    expect(await postgres.count('system_checks')).toBe(1)
    expect(store.health.issues).toBe(0)
    await store.close()
  })
})
