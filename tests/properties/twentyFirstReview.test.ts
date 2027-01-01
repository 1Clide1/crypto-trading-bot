import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isProvenBetter } from '../../server/engine/improve.ts'
import { judge, pairedReplay } from '../../server/engine/lab.ts'
import type { LabStrategy, Series } from '../../server/engine/lab.ts'
import { marketOf } from '../../server/lab.ts'
import type { ExitPlan } from '../../shared/types.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const STEP = 5 * 60_000
const OPTIONS = { costPct: 1, isOnce: true, futureMinutes: 5 }
const exitAfter = (maxHoldMinutes: number): ExitPlan => ({
  ...{ stopPct: 10, takeProfits: [], trail: null, maxHoldMinutes },
})
const buysFirst = (maxHoldMinutes: number): LabStrategy => ({
  ...{ name: 'First', wants: (_bars, index) => index === 0, exit: exitAfter(maxHoldMinutes) },
})
/** A price at each step of five minutes. */
const coin = (mint: string, prices: number[], day = 0): Series => ({
  mint,
  bars: prices.map((price, index) => {
    const open = prices[index - 1] ?? price
    const [high, low] = [Math.max(open, price), Math.min(open, price)]
    return { t: day * 86_400_000 + index * STEP, o: open, h: high, l: low, c: price, v: 1 }
  }),
})

describe('two ways of selling on prices from after the change', () => {
  // On ten different days, because one day of the market proves nothing.
  // Sold after 10 minutes: +3%. Held for 30: +5%, or the coin is gone by then.
  const stays = Array.from({ length: 40 }, (_, index) =>
    coin(
      `Stays${index}`,
      [100, 100, 103 + (index % 3) / 10, 104, 105, 105, 105 + (index % 2), 105],
      index % 10,
    ),
  )
  const gone = Array.from({ length: 30 }, (_, index) =>
    coin(`Gone${index}`, [100, 100, 103, 103], index % 10),
  )
  const compare = (series: Series[]) => {
    const [longer, shorter] = pairedReplay(buysFirst(30), exitAfter(10), series, OPTIONS)
    return isProvenBetter(longer, shorter, 30)
  }
  it('longer is better when every coin stays', () => {
    expect(compare(stays)).toBe(true)
  })
  it('longer is not better when almost half of the coins vanish while it holds them', () => {
    expect(judge(buysFirst(30), [...stays, ...gone], OPTIONS, 30).why).toContain('30 missing')
    expect(compare([...stays, ...gone])).toBe(false)
  })
})

describe('a coin whose newest candles were not read yet', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('is waiting, and has not vanished because another coin was read later', async () => {
    // The first was last read after 20 minutes, which happens once a week. The second a day later.
    await postgres.run(`
      insert into launchpads (id, name, access) values ('pad', 'Pad', 'full');
      insert into coins (mint, launchpad_id, first_seen_at)
        values ('Early', 'pad', to_timestamp(0)), ('Late', 'pad', to_timestamp(0));
      insert into prices (mint, at, source, price_usd, mcap_usd)
        select mint, to_timestamp(0), 'jupiter', 1, 5000000 from coins;
      insert into candle_series (mint, minutes, source, read_at)
        values ('Early', 5, 'sample', to_timestamp(1200)), ('Late', 5, 'sample', to_timestamp(86400));
      insert into candles (series_id, at, open, high, low, close)
        select id, to_timestamp(step * 300), 1, 1, 1, 1 from candle_series
        cross join generate_series(0, 287) step
        where mint = 'Late' or step * 300 < 1200`)
    const group = { minutes: 5, lowestUsd: 1e6, days: 0 }
    const { coins } = await marketOf(postgres.connect().database, group)
    expect(coins.map(({ bars }) => bars.length).toSorted((left, right) => left - right)).toEqual([
      4, 288,
    ])
    const { why } = judge(buysFirst(60), coins, OPTIONS, 1)
    expect(why).toContain('1 pending, 0 missing')
  })
})
