import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { UsageTracker } from '../../server/agents/usage.ts'
import { engine } from '../../server/engine/index.ts'
import { randomFrom } from '../../server/engine/lab.ts'
import { liveParts } from '../../server/liveParts.ts'
import type { LiveDeps } from '../../server/liveParts.ts'
import { Store } from '../../server/store.ts'
import { SystemCheck } from '../../server/systemCheck.ts'
import { nextJudge } from '../../shared/modelAdvice.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { DeskReport, SignIn, Trade } from '../../shared/types.ts'
import { pool } from '../engine/helpers.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const MINUTE = 60_000
const HOUR = 60 * MINUTE

describe('which Claude judges', () => {
  /** Two models that are really just as good, read again after every new shared result. */
  const movesOf = (random: () => number, results: number): number => {
    const state = { judge: 'haiku', moves: 0, sums: [0, 0, 0] }
    const says = (odds: number) => odds + 0.17 * (random() - 0.5)
    for (const shared of Array.from({ length: results }, (_, index) => index + 1)) {
      const odds = 0.2 + 0.4 * random()
      const outcome = Number(random() < odds)
      const [cheaper, dearer] = [(says(odds) - outcome) ** 2, (says(odds) - outcome) ** 2]
      const [cheap, dear, squares] = state.sums as [number, number, number]
      state.sums = [cheap + cheaper, dear + dearer, squares + (cheaper - dearer) ** 2]
      if (shared < 2) continue
      const [cheaperError, dearerError] = [state.sums[0]! / shared, state.sums[1]! / shared]
      const variance = state.sums[2]! / shared - (cheaperError - dearerError) ** 2
      const pair = {
        ...{ cheaper: 'claude-haiku-5-5', dearer: 'claude-sonnet-5-6', shared },
        ...{ cheaperMs: 1_000, dearerMs: 1_000 },
        ...{ cheaperError, dearerError, spread: Math.sqrt((variance * shared) / (shared - 1)) },
      }
      const next = nextJudge(state.judge, [pair])
      if (next !== state.judge) state.moves++
      state.judge = next
    }
    return state.moves
  }
  const random = randomFrom(17)
  const runs = Array.from({ length: 200 }, () => movesOf(random, 1_500))
  it('does not go to and fro between two that are equally good', () => {
    expect(Math.max(...runs)).toBeLessThanOrEqual(4)
  })
  it('moves to the dearer one by luck in at most 1 of 20 cases', () => {
    expect(runs.filter((moves) => moves > 0).length).toBeLessThanOrEqual(14)
  })
})

const nothing = {
  ...{ candles: 0, candleCoins: 0, priceMinutes: null, walletTrades: 0 },
  ...{
    bundlerChecks: 0,
    tests: 0,
    candleMinutes: null,
    testMinutes: null,
    candlesDue: 0,
    coinsWaiting: 0,
  },
}
type Shown = ReturnType<LiveDeps['snapshot']>
const live = (over: Partial<LiveDeps> = {}, shown: Partial<Shown> = {}): LiveDeps => ({
  ...{ now: () => NOON, isFeedNeeded: () => true, prices: () => Promise.resolve([]) },
  ...{ briefing: () => null, trackedWallets: () => 1 },
  ...{ walletsAnsweredAt: () => null, awakeSince: () => NOON - 5 * HOUR },
  snapshot: () => shown as Shown,
  analytics: () => ({ strategies: [{ trades: 1, netPnlUsd: 0.6 }] }) as unknown as DeskReport,
  store: { filled: () => Promise.resolve(nothing), newestTrade: () => Promise.resolve(null) },
  ...over,
})
async function lookAt(part: string, deps: LiveDeps) {
  const found = await liveParts(deps, () => [])
    .find((own) => own.part === part)!
    .look()
  return typeof found === 'string' ? { status: 'working', reason: found } : found
}

describe('the system check', () => {
  it('says of a model that keeps failing that it does not work, not that its limit is used up', async () => {
    const usage = new UsageTracker(new Store(':memory:'))
    usage.setConfigured('claude', true)
    const call = { tokens: 0, latencyMs: 1, job: 'judge' as const, error: 'no answer within 30s' }
    for (const at of [1, 2, 3]) usage.record('claude', call, NOON + at)
    const signIn = { check: { ok: true, detail: 'Answered.' } } as SignIn
    const shown = {
      usage: usage.all(DEFAULT_SETTINGS, NOON + 4),
      signIns: { claude: signIn, grok: signIn, openai: signIn, gemini: signIn, local: signIn },
    }
    const found = await lookAt('Claude', live({}, shown))
    expect(found).toMatchObject({ status: 'not-working' })
    expect(found.reason).not.toMatch(/limit/)
  })
  it('does not run right after the computer slept, when every price is old', async () => {
    const clock = { now: NOON }
    const looks: number[] = []
    const check = new SystemCheck({
      ...{ save: () => {}, announce: () => {}, onChange: () => {}, now: () => clock.now },
      ...{ rehearsed: [], live: () => [{ part: 'The feed', look: () => `${looks.push(1)}` }] },
    })
    clock.now += 4 * MINUTE
    await check.work()
    expect(looks).toHaveLength(1)
    // Sixteen hours awake, a night asleep, and the first moment after it.
    for (const minutes of Array.from({ length: 16 * 60 }, () => MINUTE)) {
      clock.now += minutes
      await check.work()
    }
    clock.now += 9 * HOUR
    await check.work()
    expect(looks).toHaveLength(1)
  })
})

describe('what is collected', () => {
  const PARTS = ['Candles for the tests', 'Tests of the strategies', 'The wallet tracker'] as const
  const after = async (part: string, minutes: number | null, awakeHours: number) => {
    const deps = live({
      store: {
        filled: () =>
          Promise.resolve({
            ...{ ...nothing, candles: 9_000, tests: 60, walletTrades: 40 },
            ...{ candleMinutes: minutes, testMinutes: minutes, candlesDue: 3 },
          }),
        newestTrade: () => Promise.resolve(null),
      },
      walletsAnsweredAt: () => (minutes === null ? null : NOON - minutes * MINUTE),
      awakeSince: () => NOON - awakeHours * HOUR,
    })
    return (await lookAt(part, deps)).status
  }
  it.each(PARTS)('%s: once filled is not enough, it has to go on', async (part) => {
    expect(await after(part, 5, 5)).toBe('working')
    expect(await after(part, 21 * 24 * 60, 5)).toBe('not-working')
    expect(await after(part, null, 5)).toBe('not-working')
    // Right after a start nothing had the time to catch up.
    expect(await after(part, 21 * 24 * 60, 0.1)).toBe('not-enough-data')
  })
})

describe('the system check after starting again', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  const trade: Trade = {
    ...{ id: 'p1', strategy: 'scalp', mint: 'CoinA', symbol: 'A', pool: 1, confidence: 0.5 },
    ...{ openedAt: NOON, closedAt: NOON + 5 * MINUTE, costUsd: 10, proceedsUsd: 10.6 },
    ...{ pnlUsd: 0.6, pnlPct: 6, feesUsd: 0.2, exitReason: 'trail' },
  }
  it('does not miss the trades of before, which are kept but no longer shown', async () => {
    const store = new Store(':memory:', {
      ...{ database: postgres.connect().database, strategies: engine.strategies },
    })
    await store.open()
    store.savePool(pool())
    store.addTrade(trade)
    for (const [side, at] of [['buy', NOON] as const, ['sell', NOON + MINUTE] as const])
      store.saveCost({
        ...{ tradeId: 'p1', at, side, feeUsd: 0.1, impactPct: 0.1, isEstimate: false },
      })
    await store.settle()
    const part = 'One real trade, from the database to Analytics'
    const deps = () => live({ store }, { trades: store.trades(50) })
    expect(await lookAt(part, deps())).toMatchObject({ status: 'working' })
    // A balance from before there was one pool was set aside, so its trades are not missing.
    await postgres.run(`update pools set kind = 'bank', strategy_id = 'scalp'`)
    expect(await store.newestTrade()).toBeNull()
    await postgres.run(`update pools set kind = 'pool', strategy_id = null`)
    store.startAgain(NOON + HOUR)
    store.savePool(pool({ number: 2, startedAt: NOON + HOUR }))
    await store.settle()
    expect((await lookAt(part, deps())).status).toBe('not-enough-data')
    await store.close()
  })
  it('does not let the daily history of Bitcoin hide that no coin is read any more', async () => {
    const store = new Store(':memory:', { database: postgres.connect().database })
    await store.open()
    await postgres.run(`
      insert into candle_series (mint, minutes, source, read_at)
        values ('CoinA', 5, 'test', now() - interval '3 days');
      insert into candle_series (benchmark, minutes, source, read_at)
        values ('BTC', 60, 'test', now())`)
    expect((await store.filled())!.candleMinutes).toBeGreaterThan(2 * 24 * 60)
    await store.close()
  })
})
