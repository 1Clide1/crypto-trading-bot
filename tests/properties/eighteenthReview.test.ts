import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { analytics } from '../../server/engine/analytics.ts'
import { liveParts } from '../../server/liveParts.ts'
import type { LiveDeps } from '../../server/liveParts.ts'
import { Store } from '../../server/store.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { DeskReport, Trade } from '../../shared/types.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const MINUTE = 60_000
const PART = 'One real trade, from the database to Analytics'

/** What the check says when this is the only trade since the user started again. */
async function lookAtOnly(more: Partial<Trade>) {
  const trade: Trade = {
    ...{ id: 'p1', strategy: 'scalp', mint: 'CoinA', symbol: 'A', pool: 1, confidence: 0.5 },
    ...{ openedAt: NOON, closedAt: NOON + 5 * MINUTE, costUsd: 10, proceedsUsd: 10.6 },
    ...{ pnlUsd: 0.6, pnlPct: 6, feesUsd: 0.2, exitReason: 'trail' },
    ...more,
  }
  const report = analytics({
    ...{ trades: [trade], decisions: [], equity: [], settings: DEFAULT_SETTINGS, now: NOON },
  })
  const saved = { id: trade.id, pnlUsd: trade.pnlUsd, hasCosts: true, hasDecision: true }
  const deps = {
    ...{ snapshot: () => ({ trades: [trade] }), analytics: () => report as DeskReport },
    store: { newestTrade: () => Promise.resolve(saved) },
  } as unknown as LiveDeps
  const found = await liveParts(deps, () => [])
    .find(({ part }) => part === PART)!
    .look()
  return typeof found === 'string' ? { status: 'working', reason: found } : found
}

describe('the newest trade, when Analytics leaves it out on purpose', () => {
  it('a trade by the rules is counted', async () => {
    expect((await lookAtOnly({})).status).toBe('working')
  })
  it('a trade by hand is not called missing', async () => {
    expect(await lookAtOnly({ pickedBy: 'user' })).not.toMatchObject({ status: 'not-working' })
  })
  it('nor is one that only nearly met the rules, such as a pick', async () => {
    expect(await lookAtOnly({ pickedBy: 'agents', fitPct: 70 })).not.toMatchObject({
      status: 'not-working',
    })
  })
})

describe('candles of coins, when the reading stopped', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('is noticed while coins still wait for their first history', async () => {
    const store = new Store(':memory:', { database: postgres.connect().database })
    await store.open()
    const now = Date.now()
    const deps = { store, now: () => now, awakeSince: () => now - 2 * 24 * 60 * MINUTE }
    const status = async () => {
      const found = await liveParts(deps as unknown as LiveDeps, () => [])
        .find(({ part }) => part === 'Candles for the tests')!
        .look()
      return typeof found === 'string' ? 'working' : found.status
    }
    await postgres.run(`
      insert into launchpads (id, name, access) values ('pad', 'Pad', 'full')
        on conflict (id) do nothing;
      insert into coins (mint, launchpad_id, first_seen_at)
        select 'Coin' || number, 'pad', now() - interval '4 days' from generate_series(1, 9) number;
      insert into prices (mint, at, price_usd, mcap_usd, liquidity_usd, source)
        select mint, now(), 1, 5000000, 100000, 'jupiter' from coins;
      insert into candle_series (mint, minutes, source, read_at)
        values ('Coin1', 60, 'geckoterminal', now() - interval '1 hour')`)
    expect(await store.historiesNeeded(now - 7 * 24 * 60 * MINUTE, [])).not.toHaveLength(0)
    expect(await status()).toBe('working')
    await postgres.run(`update candle_series set read_at = now() - interval '5 days'`)
    expect(await status()).toBe('not-working')
    // Nobody waits for coins of a launchpad that is switched off.
    await postgres.run(`update candle_series set read_at = now() - interval '9 days'`)
    expect((await store.filled())!.candlesDue).toBe(1)
    await postgres.run(`update launchpads set access = 'off' where id = 'pad'`)
    expect((await store.filled())!.candlesDue).toBe(0)
    await store.close()
  })
})
