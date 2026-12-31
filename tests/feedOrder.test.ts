import { describe, expect, it } from 'vitest'
import { rankCoins } from '../server/engine/priority.ts'
import { PickRecord } from '../server/pickRecord.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Candidate, PriceTick, RankedCoin } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000
const nothing = { held: new Set<string>(), bought: new Set<string>(), benched: new Set<string>() }
const settings = { ...DEFAULT_SETTINGS, minScore: 40 }
const base = candidate({})
const moving = (mint: string, m5: number, h1: number, more: Partial<Candidate> = {}) =>
  candidate({
    mint,
    symbol: mint,
    m5: { ...base.m5, priceChangePct: m5, buyVolumeUsd: 9000, sellVolumeUsd: 1000 },
    h1: { ...base.h1, priceChangePct: h1 },
    h6: { ...base.h6, priceChangePct: 0 },
    ...more,
  })
const STRONG = moving('STRONG', 12, 2)
const WEAK = moving('WEAK', 3, 2)
const FLAT = moving('FLAT', 0, 0)

describe('rankCoins', () => {
  it('puts coins a strategy wants first, strongest signal at the top, and says why', () => {
    const ranked = rankCoins([FLAT, WEAK, STRONG], settings, nothing, NOON)
    expect(ranked.map(({ coin, status }) => [coin.mint, status])).toEqual([
      ['STRONG', 'ready'],
      ['WEAK', 'ready'],
      ['FLAT', 'waiting'],
    ])
    expect(ranked[0]!.why).toMatch(/^Scalp: /)
    expect(ranked[1]!.priority).toBeGreaterThanOrEqual(50)
    expect(ranked[2]!.priority).toBeLessThanOrEqual(50)
  })
  it('calls a coin ready only for the strategy in charge', () => {
    const plan = { style: 'runner' as const, prefer: [], launchpad: null }
    const [row] = rankCoins([STRONG], settings, nothing, NOON, plan)
    expect(row).toMatchObject({ status: 'waiting', wantedBy: ['scalp'] })
    expect(row!.why).toMatch(/^Only Scalp wants it/)
  })
  it('leaves out coins that break a size or safety limit', () => {
    const coins = [
      moving('SMALL', 12, 2, { mcapUsd: 1000 }),
      moving('THIN', 12, 2, { liquidityUsd: 10 }),
      moving('OWNED', 12, 2, { topHoldersPct: 90 }),
      moving('MINTABLE', 12, 2, { mintAuthorityDisabled: false }),
    ]
    expect(rankCoins(coins, settings, nothing, NOON)).toEqual([])
  })
  it('sinks coins that are held, already traded or recently turned down', () => {
    const known = {
      held: new Set(['A']),
      bought: new Set(['A', 'B']),
      benched: new Set(['C']),
    }
    const coins = ['A', 'B', 'C'].map((mint) => moving(mint, 12, 2))
    const ranked = rankCoins([...coins, FLAT], settings, known, NOON)
    expect(ranked[0]!.coin.mint).toBe('FLAT')
    expect(ranked.slice(1).map(({ why }) => why)).toEqual([
      'In an open paper trade',
      'Already traded once',
      'Recently turned down',
    ])
  })
})

function setup(store = new Store(':memory:')) {
  const clock = { now: NOON }
  const prices = new Map<string, number>()
  const record = new PickRecord({
    store,
    costPct: () => 2,
    now: () => clock.now,
    prices: async (mints): Promise<PriceTick[]> =>
      mints.flatMap((mint) =>
        prices.has(mint)
          ? [{ mint, priceUsd: prices.get(mint)!, liquidityUsd: null, at: clock.now }]
          : [],
      ),
  })
  const result = (group: string) => record.results.find((entry) => entry.group === group)!
  return { store, clock, prices, record, result }
}
const listed = (mint: string, isWanted: boolean, status: RankedCoin['status']): RankedCoin => ({
  coin: candidate({ mint, priceUsd: 1 }),
  wantedBy: isWanted ? ['scalp'] : [],
  isTest: false,
  fitPct: 100,
  status,
  priority: 1,
  why: '',
})

describe('PickRecord', () => {
  it('measures each coin one hour later, after costs', async () => {
    const { record, clock, prices, result } = setup()
    record.note([listed('UP', true, 'ready'), listed('DOWN', false, 'waiting')])
    prices.set('UP', 1.1).set('DOWN', 0.95)
    clock.now += 59 * MIN
    await record.check()
    expect(result('ready')).toMatchObject({ known: 0, pending: 1, avgPct: null, wonPct: null })
    clock.now += MIN
    await record.check()
    expect(result('ready')).toMatchObject({ known: 1, pending: 0, wonPct: 100 })
    expect(result('ready').avgPct).toBeCloseTo(8)
    expect(result('top').avgPct).toBeCloseTo(-7)
  })
  it('keeps the figures each coin had, and never turns no trades into a zero share', () => {
    const { record, store } = setup()
    const quiet = candidate({ m5: { ...base.m5, buyVolumeUsd: 0, sellVolumeUsd: 0 } })
    record.note([{ ...listed('A', false, 'waiting'), coin: quiet }])
    expect(store.picks()[0]!.facts).toMatchObject({ h1Pct: 6, buySharePct: null, mcapUsd: 5e6 })
  })
  it('counts a coin once per group in six hours, and separates the top 10 from the rest', () => {
    const { record, clock, result } = setup()
    const feed = Array.from({ length: 12 }, (_, index) => listed(`C${index}`, false, 'waiting'))
    record.note(feed)
    clock.now += MIN
    record.note(feed)
    expect([result('top').pending, result('rest').pending]).toEqual([10, 2])
    clock.now += 6 * 60 * MIN
    record.note(feed)
    expect([result('top').pending, result('rest').pending]).toEqual([20, 4])
  })
  it('keeps a wanted coin the desk just turned down, but not other finished ones', () => {
    const { record, result } = setup()
    record.note([listed('TURNED', true, 'done'), listed('OLD', false, 'done')])
    expect(result('ready').pending).toBe(1)
    expect(result('top').pending).toBe(0)
  })
  it('never invents a result when the price came too late or not at all', async () => {
    const { record, clock, prices, result, store } = setup()
    record.note([listed('GONE', true, 'ready')])
    clock.now += 61 * MIN
    await record.check()
    expect(result('ready')).toMatchObject({ known: 0, pending: 1, missed: 0 })
    prices.set('GONE', 5)
    clock.now += 20 * MIN
    await record.check()
    expect(result('ready')).toMatchObject({ known: 0, pending: 0, missed: 1, avgPct: null })
    const reopened = setup(store)
    expect(reopened.result('ready')).toMatchObject({ missed: 1 })
  })
})
