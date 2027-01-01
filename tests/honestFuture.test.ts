import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { judge, pairedReplay, replay } from '../server/engine/lab.ts'
import { holds } from './properties/check.ts'
import type { LabStrategy, Series } from '../server/engine/lab.ts'
import { marketOf } from '../server/lab.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const options = { costPct: 1, isOnce: true, futureMinutes: 5 }
const strategy: LabStrategy = {
  name: 'Jump',
  wants: (_bars, index) => index === 0,
  exit: {
    stopPct: 10,
    maxHoldMinutes: 15,
    takeProfits: [{ atPct: 5, sellFraction: 1 }],
    trail: null,
  },
}
const coin = (mint: string, length: number, high = 104): Series => ({
  mint,
  bars: Array.from({ length }, (_, index) => ({
    t: index * 300000,
    o: 100,
    c: index === 1 ? 104 : 100,
    h: index === 1 ? high : 100,
    l: 100,
    v: 1,
  })),
})
/** The same coin on another day, and read until long after it. */
const onDay = (own: Series, day: number): Series => ({
  ...own,
  bars: own.bars.map((bar) => ({ ...bar, t: bar.t + day * 86400000 })),
  readUntil: 1e12,
})
const winners = Array.from({ length: 40 }, (_, index) =>
  onDay(coin('Win' + String(index), 8, 106), index % 10),
)
it('counts a time exit only after the full holding period', () =>
  holds(
    fc.record({ minutes: fc.integer({ min: 1, max: 90 }), bars: fc.integer({ min: 1, max: 20 }) }),
    ({ minutes, bars }) => {
      const exit = { ...strategy.exit, maxHoldMinutes: minutes }
      const trades = replay({ ...strategy, exit }, [coin('Timed', bars + 1)], options)
      expect(trades.length).toBe(bars * 5 >= minutes ? 1 : 0)
    },
  ))
it('does not fill an early sale after a gap past the deadline', () => {
  const sample = coin('Gap', 3)
  Object.assign(sample.bars[2]!, { t: 1800000, o: 200, h: 200, c: 200 })
  const found = judge({ ...strategy, leaves: () => true }, [sample], options, 1)
  // It ends with the last price from before the deadline, never with the one from after it.
  expect(found.trades).toBe(1)
  expect(found.averagePct).toBeCloseTo(3)
})
it('takes a later candle for proof that a quiet coin lived on', () => {
  const quiet = coin('Quiet', 4)
  // Nobody traded around the deadline.
  quiet.bars[3]!.t = 3600000
  const found = judge(strategy, [quiet], options, 1)
  expect(found.trades).toBe(1)
  expect(found.why).toContain('0 pending, 0 missing')
})
it('waits for an exit, even after a partial sale', () => {
  const partial = {
    ...strategy,
    exit: { ...strategy.exit, takeProfits: [{ atPct: 2, sellFraction: 0.5 }] },
  }
  const result = judge(partial, [coin('Open', 2)], options, 1)
  expect(result.trades).toBe(0)
  expect(result.averagePct).toBeNull()
  expect(result.why).toContain('1 pending')
  expect(judge(strategy, [coin('Timed', 4)], options, 1).trades).toBe(1)
  expect(judge(strategy, [coin('Fast', 2)], options, 1).trades).toBe(0)
  expect(
    judge(
      { ...strategy, exit: { ...strategy.exit, maxHoldMinutes: 5 } },
      [coin('Fast', 2)],
      options,
      1,
    ).trades,
  ).toBe(1)
})
it('keeps the measured result but requires it to survive missing coins at the stop', () => {
  const gone = Array.from({ length: 40 }, (_, index) =>
    onDay(coin('Gone' + String(index), 2), index % 10),
  )
  const check = (count: number) =>
    judge(strategy, [...winners, ...gone.slice(0, count)], options, 40)
  expect(check(0).hasPassed).toBe(true)
  expect(check(1).hasPassed).toBe(true)
  const failed = check(40)
  expect(failed.trades).toBe(40)
  expect(failed.why).toContain('40 missing')
  expect(failed.hasPassed).toBe(false)
  expect(check(0).averagePct).toBeCloseTo(failed.averagePct!)
})
it('pairs only common completed entries at the time both exits are known', () => {
  const longer = { ...strategy.exit, takeProfits: [] }
  const [fast, slow] = pairedReplay(
    strategy,
    longer,
    // The short one was not read any further, so its longer sale is still to come.
    [{ ...coin('Short', 2, 106), readUntil: 600000 }, coin('Both', 4, 106)],
    options,
  )
  expect(fast.map(({ mint }) => mint)).toEqual(['Both'])
  expect(slow.map(({ mint }) => mint)).toEqual(['Both'])
  expect(fast[0]!.closedAt).toBe(900000)
  expect(slow[0]!.closedAt).toBe(900000)
})
it('uses first supply for estimates and only observations already known for future entries', async () => {
  const postgres = await new MemoryDatabase().start()
  try {
    await postgres.run(`
 insert into launchpads(id,name,access) values ('pad','pad','full');
 insert into coins(mint,launchpad_id,first_seen_at) values ('Sample','pad',to_timestamp(0));
 insert into prices(mint,at,source,price_usd,mcap_usd) values
 ('Sample',to_timestamp(400),'jupiter',2,1200000),('Sample',to_timestamp(700),'jupiter',2,2400000);
 insert into candle_series(mint,minutes,source) values ('Sample',5,'sample');
 insert into candles(series_id,at,open,high,low,close)
 select id,to_timestamp(step*300),1,1,1,1 from candle_series cross join generate_series(0,3) step;`)
    const { database } = postgres.connect()
    const { coins, may, mayOnceMet } = await marketOf(database, {
      minutes: 5,
      lowestUsd: 1000000,
      days: 0,
    })
    const bars = coins[0]!.bars
    expect(bars.map((_, index) => may(bars, index))).toEqual([false, false, false, false])
    expect(bars.map((_, index) => mayOnceMet(bars, index))).toEqual([false, false, true, true])
    const result = judge(strategy, coins, { costPct: 1, isOnce: true }, 1)
    expect(result.why).toContain('estimate')
    expect(result.why).toContain('1 coin')
    const low = await marketOf(database, { minutes: 5, lowestUsd: 500000, days: 0 }, true)
    const history = low.coins[0]!.bars
    expect(low.may(history, 0)).toBe(true)
    expect(low.mayOnceMet(history, 0)).toBe(false)
    expect(low.mayOnceMet(history, 1)).toBe(true)
  } finally {
    await postgres.stop()
  }
}, 60000)
