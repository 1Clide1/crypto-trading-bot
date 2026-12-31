import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CandleLog, PAGE } from '../../server/candleLog.ts'
import {
  MOST_VERSIONS,
  finishBlindTurn,
  moveOnWhenUsedUp,
  saveResult,
  takeBlindTurn,
} from '../../server/db/labResults.ts'
import type { LabVersion } from '../../server/db/labResults.ts'
import { BAR_MS } from '../../server/engine/candles.ts'
import type { Judgement, LabStrategy } from '../../server/engine/lab.ts'
import { versionOf } from '../../server/lab.ts'
import { Store } from '../../server/store.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const NOW = Date.UTC(2026, 11, 31)
const HOUR = 60 * 60_000
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(async () => {
  await postgres.empty()
  await postgres.run(`
    truncate blind.blocks, backtests, candle_series, projections cascade;
    insert into blind.blocks (id, from_at, to_at) values ('first', '2026-12-01', '2026-12-31')`)
})
afterAll(() => postgres.stop())

const RESULT: Judgement = {
  ...{ trades: 60, coins: 20, averagePct: 4.25, wonPct: 55, surelyAbovePct: 1, chancePct: 0 },
  ...{ insteadPct: {}, hasPassed: true, why: '', months: [] },
}
const EXPECTED = { lowPct: 1, middlePct: 4, highPct: 7, trades: 60 }
const takeTurn = async (id: string) => {
  const { database } = postgres.connect()
  const version: LabVersion = {
    ...{ strategyId: 'lab-trend', name: 'Trend', style: 'swing', versionId: `trend@${id}` },
  }
  await saveResult(database, version, 'backtest-1', RESULT, NOW)
  await saveResult(database, version, 'backtest-2', RESULT, NOW)
  const turn = await takeBlindTurn(database, version.versionId, EXPECTED, NOW)
  if ('refused' in turn) throw new Error(turn.refused)
  return { database, version, turn }
}

describe('the blind test', () => {
  it.fails('does not tell the agents how much a version made', async () => {
    const { database, version, turn } = await takeTurn('one')
    await finishBlindTurn(database, version, turn, RESULT, NOW)
    // The agents may read this table. They may not read the backtests.
    expect(await postgres.count('projections where actual = 4.25')).toBe(0)
  })
  it.fails(
    'does not move on to an hour of hidden prices, where every try would be wasted',
    async () => {
      for (const index of Array(MOST_VERSIONS).keys()) await takeTurn(`v${index}`)
      const { database } = postgres.connect()
      expect(await moveOnWhenUsedUp(database, NOW + HOUR)).toBe(false)
    },
  )
})

describe('the version of a strategy', () => {
  const EXIT = { stopPct: 8, takeProfits: [], trail: null, maxHoldMinutes: 60 }
  const above = (price: number): LabStrategy => ({
    name: 'Above',
    exit: EXIT,
    wants: (bars, index) => bars[index]!.c > price,
  })
  it.fails('changes with a number the rule uses', () => {
    expect(versionOf('above', above(1))).toBe(versionOf('above', above(1)))
    expect(versionOf('above', above(1))).not.toBe(versionOf('above', above(2)))
  })
  it.fails('does not change with a remark, which would give a second look', () => {
    const plain: LabStrategy = { ...above(1), wants: (bars, index) => bars[index]!.c > 1 }
    const remarked: LabStrategy = {
      ...above(1),
      wants: (bars, index) => /* a rise */ bars[index]!.c > 1,
    }
    expect(versionOf('above', remarked)).toBe(versionOf('above', plain))
  })
})

describe('candle history', () => {
  it.fails('comes from the pool with the money, not from the first one that was made', async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    await postgres.run(`
      insert into launchpads (id, name, access) values ('pad', 'Pad', 'full') on conflict do nothing;
      insert into coins (mint, launchpad_id) values ('Coin', 'pad');
      insert into prices (mint, at, source, price_usd, mcap_usd)
        values ('Coin', now(), 'jupiter', 1, 2000000)`)
    const clock = { now: Date.now() }
    const none = { dex: null, liquidityUsd: 1, createdAt: null, quoteMint: null }
    const log = new CandleLog({
      store,
      now: () => clock.now,
      benchmark: () => Promise.reject(new Error('off')),
      knownPool: () => 'FirstPool',
      pool: async (mint) => ({ ...none, pool: 'DeepPool', mint, baseMint: mint }),
      page: async ({ pool }, size, before) => {
        if (pool === 'FirstPool') return []
        const last = Math.ceil(before / BAR_MS[size]) - 1
        return Array.from({ length: Math.min(PAGE, 20) }, (_, back) => {
          return [((last - back) * BAR_MS[size]) / 1_000, 1, 2, 0.5, 1.5, 10]
        })
      },
    })
    const start = clock.now
    for (const turn of Array(12).keys()) {
      await log.work().catch(() => {})
      clock.now = start + (turn + 1) * 1_000
    }
    const saved = (await postgres.count('candles')) + (await postgres.count('blind.candles'))
    await store.close()
    expect(saved).toBeGreaterThan(50)
  })
})
