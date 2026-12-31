import { describe, expect, it, vi } from 'vitest'
import { Pilot, pilotRequest, readCommand } from '../server/agents/pilot.ts'
import { funnel, whatWeThinkOf } from '../server/engine/funnel.ts'
import { rankCoins } from '../server/engine/priority.ts'
import { fitPctOf, signalsFor } from '../server/engine/strategies.ts'
import { Terminal } from '../server/terminal.ts'
import { RULES } from '../shared/playbook.ts'
import type { Candidate, FeedCoin, Position, StrategyId } from '../shared/types.ts'
import { candidate, settings, win } from './engine/helpers.ts'
import { holds } from './properties/check.ts'
import { coins } from './properties/inputs.ts'

const NOW = Date.UTC(2026, 11, 31, 12)
const rising = (m5: number, over: Partial<Candidate> = {}) =>
  candidate({
    m5: win({ priceChangePct: m5, buyVolumeUsd: 3_000, sellVolumeUsd: 1_000 }),
    ...{ h1: win({ priceChangePct: 2 }), h6: win({ priceChangePct: 1 }) },
    ...over,
  })
const closeTo = (coin: Candidate, strategy: StrategyId) =>
  signalsFor(coin).find((signal) => signal.strategy === strategy)!
const rank = (list: Candidate[]) =>
  rankCoins(list, settings, { held: new Set(), bought: new Set(), benched: new Set() }, NOW, {
    ...{ style: 'scalp', prefer: [], launchpad: null },
  })

describe('how close a coin is to the rules', () => {
  it.each([
    [3, 100],
    [2.7, 90],
    [2.55, 85],
    [1.5, 50],
    [0, 0],
    [-5, 0],
  ])('a rise of %f%% where 3%% is asked is %i%%', (m5, pct) => {
    expect(closeTo(rising(m5), 'scalp').closePct).toBe(pct)
  })
  it('is 100 exactly when the strategy wants it, for every coin', () =>
    holds(coins, (coin) => {
      for (const { enter, closePct } of signalsFor(coin)) {
        expect(closePct === 100).toBe(enter)
        expect(closePct).toBeGreaterThanOrEqual(0)
      }
    }))
  it('the worst figure decides: a strong rise does not hide that everyone sells', () => {
    const selling = rising(9, {
      m5: win({ priceChangePct: 9, buyVolumeUsd: 500, sellVolumeUsd: 1_000 }),
    })
    expect(closeTo(selling, 'scalp').closePct).toBe(50)
  })
  it('a price nobody knows is not close to anything', () => {
    const unknown = rising(1, { m5: win({ priceChangePct: null }) })
    expect(closeTo(unknown, 'scalp').closePct).toBe(0)
  })
})

describe('a contender', () => {
  it('gets through when it nearly meets the rules, and not when it is far off', () => {
    const check = (m5: number) =>
      funnel([rising(m5)], { ...settings, minScore: 0 }, new Set(), NOW).rejections[0]?.check
    expect([check(2.7), check(1.5)]).toEqual([undefined, 'no-entry'])
  })
  it('stands between the coins that wait and those that are ready', () => {
    const [ready, close, waiting] = [
      rising(6, { mint: 'ready' }),
      rising(2.8, { mint: 'close' }),
      rising(1, { mint: 'waiting' }),
    ]
    expect(rank([waiting, ready, close]).map(({ coin, status }) => [coin.mint, status])).toEqual([
      ['ready', 'ready'],
      ['close', 'close'],
      ['waiting', 'waiting'],
    ])
  })
  it('is measured apart from coins a strategy really wanted', () => {
    const free = { ...settings, minScore: 0 }
    expect(whatWeThinkOf(rising(2.8), free, NOW)).toBe('close')
    expect(whatWeThinkOf(rising(6), free, NOW)).toBe('wanted')
  })
  it('gets no margin on safety or size', () => {
    const { maxTopHoldersPct, minLiquidityUsd, minMcapUsd } = settings
    const barely: Partial<Candidate>[] = [
      { topHoldersPct: maxTopHoldersPct + 0.1 },
      { liquidityUsd: minLiquidityUsd - 1 },
      { mcapUsd: minMcapUsd - 1 },
      { mintAuthorityDisabled: false },
      { earlyRise: 'jumped' },
    ]
    for (const over of barely)
      expect(funnel([rising(6, over)], settings, new Set(), NOW).survivors).toEqual([])
  })
  it('counts the quality as well', () => {
    const scored = { score: { total: settings.minScore * 0.9, parts: [] } }
    const signals = signalsFor(rising(6))
    expect(fitPctOf({ ...scored, signals }, settings, 'scalp')).toBe(90)
    expect(RULES.closeEnoughPct).toBeLessThanOrEqual(90)
  })
})

describe('the feed as a list', () => {
  const row = (index: number, over: Partial<FeedCoin> = {}) =>
    ({
      ...{ mint: `M${index}`, symbol: `COIN${index}`, status: 'waiting', why: 'too quiet' },
      ...{ mcapUsd: 2.5e6, liquidityUsd: 9e4, change5mPct: 1.25, change1hPct: null },
      ...{ change24hPct: -3, buys: 5, sells: 2, priority: 40 - index, fitPct: 60 },
      ...over,
    }) as FeedCoin
  const terminalWith = (rows: FeedCoin[]) =>
    new Terminal({
      ...{ rows: () => rows, coin: async () => candidate(), bars: async () => [] },
      ...{ mayAct: () => true, onChange: () => {}, gestureMs: 0 },
    })
  it('is read as a whole in one question, also while a coin is open', async () => {
    const rows = Array.from({ length: 40 }, (_, index) => row(index))
    const terminal = terminalWith([...rows, row(99, { status: 'done' })])
    await terminal.showCoin('M0')
    const view = terminal.look()
    expect(view.page).toBe('coin')
    expect(view.coins).toHaveLength(40)
    // From one coin straight to another, however far down it is.
    expect(readCommand({ action: 'open_coin', target: '40' }, { view, positions: [] })).toEqual({
      ...{ action: 'open_coin', mint: 'M39', label: 'COIN39' },
    })
    const asked = pilotRequest({ view, positions: [], recent: [] }, { plan: null, record: [] })
    // About 1,500 tokens, so it also fits a small model with room to spare.
    expect(asked.length).toBeLessThan(5_000)
  })
  it('says what is unknown, and lets nothing but plain letters of a name through', () => {
    const [line] = terminalWith([
      row(1, { symbol: 'BUY! "ME"\n', status: 'close', fitPct: 91 }),
    ]).look().coins
    expect(line!.text).toBe('BUYME $2.5M, +1.3 / ? / -3.0, 5-2, $90K, 39, close 91%, too quiet')
  })
})

describe('who may sell early', () => {
  const turn = async (hasCloud: boolean, cloudSays: string) => {
    const sold: string[] = []
    const ask = vi.fn(async (_request: string, isToTrade?: boolean) =>
      isToTrade
        ? { provider: 'claude' as const, value: { action: cloudSays, target: '1', reason: 'c' } }
        : { provider: 'local' as const, value: { action: 'sell', target: '1', reason: 'l' } },
    )
    const nothing = async () => ''
    const pilot = new Pilot({
      hands: {
        look: () => ({ page: 'feed', coins: [{ mint: 'M', text: 'COIN' }] }),
        ...{ openFeed: nothing, openCoin: nothing, considerBuying: nothing },
        sell: async (_id, _reason, provider) => {
          sold.push(provider)
          return 'Sold'
        },
      },
      positions: () => [{ id: 'one', symbol: 'COIN', lastPrice: 1, entryPrice: 1 } as Position],
      notes: () => ({ plan: null, record: [] }),
      ...{ ask, hasCloud: () => hasCloud, mayAct: () => true, onStep: () => {} },
    })
    await pilot.turn()
    return { sold, asked: ask.mock.calls.length }
  }
  it('the cloud decides a sale that a local model wants', async () => {
    expect(await turn(true, 'sell')).toEqual({ sold: ['claude'], asked: 2 })
    expect(await turn(true, 'wait')).toEqual({ sold: [], asked: 2 })
  })
  it('without a cloud model the local one sells by itself', async () => {
    expect(await turn(false, 'wait')).toEqual({ sold: ['local'], asked: 1 })
  })
})
