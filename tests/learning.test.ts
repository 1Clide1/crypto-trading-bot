import { afterEach, describe, expect, it, vi } from 'vitest'
import { playbook, RULES } from '../shared/playbook.ts'
import { engine as real } from '../server/engine/index.ts'
import { priorityOf, rankCoins } from '../server/engine/priority.ts'
import { judgeRequest } from '../server/agents/judges.ts'
import type { Judges } from '../server/agents/judges.ts'
import type { LiveBroker } from '../server/live/broker.ts'
import { pilotPrompt } from '../server/agents/pilot.ts'
import { allowedPlan } from '../server/agents/tuning.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { Desk } from '../server/desk.ts'
import { Store } from '../server/store.ts'
import { Terminal } from '../server/terminal.ts'
import { Tryouts } from '../server/tryouts.ts'
import { strategyById } from '../server/engine/strategies.ts'
import { neededOdds, questionOf } from '../shared/tradeQuestion.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Candidate, JudgeAnswer, ProviderId, RankedCoin, Tryout } from '../shared/types.ts'
import { candidate, win } from './engine/helpers.ts'

const NOON = new Date(2026, 11, 30, 12).getTime()
const MIN = 60_000
const free = { ...DEFAULT_SETTINGS, feePct: 0, fixedFeeUsd: 0 }
const deep = { liquidityUsd: 1e12 }
const wanted = (
  mint: string,
  wantedBy: RankedCoin['wantedBy'],
  more: Partial<Candidate> = {},
): RankedCoin => ({
  coin: candidate({ mint, symbol: mint, ...deep, ...more }),
  status: 'ready',
  wantedBy,
  isTest: false,
  fitPct: 100,
  priority: 80,
  why: '',
})

function following(store = new Store(':memory:'), settings = free, now = NOON) {
  const clock = { now }
  const tryouts = new Tryouts({
    engine: real,
    store,
    settings: () => settings,
    bundledPct: async (coin) => coin.bundledPct,
    now: () => clock.now,
  })
  const tick = (mint: string, priceUsd: number, seconds = 10) => {
    clock.now += seconds * 1000
    tryouts.onPrices([{ mint, priceUsd, liquidityUsd: null, at: clock.now }])
  }
  const record = (strategy: string) => tryouts.record.find((entry) => entry.strategy === strategy)!
  return { store, clock, tryouts, tick, record }
}

describe('Tryouts', () => {
  it('follows a coin with the strategy’s own stop, after costs', () => {
    const { tryouts, tick, record } = following()
    tryouts.note([wanted('A', ['scalp'])])
    expect(record('scalp')).toMatchObject({ measured: 0, following: 1, avgPct: null })
    tick('A', 0.94)
    expect(record('scalp')).toMatchObject({ measured: 1, following: 0, wonPct: 0 })
    // A stop sells a little under the price that triggered it.
    expect(record('scalp').avgPct).toBeCloseTo(94 * (1 - RULES.stopSlipPct / 100) - 100, 5)

    const costly = following(new Store(':memory:'), { ...free, feePct: 1 })
    costly.tryouts.note([wanted('A', ['scalp'])])
    costly.tick('A', 0.94)
    expect(costly.record('scalp').avgPct).toBeLessThan(-7.8)
  })
  it('a pick of a model is followed the same way, and never counts for the rule', () => {
    const { tryouts, tick, record, clock } = following()
    const { coin } = wanted('A', [])
    const pick = { provider: 'claude' as const, model: 'haiku', priority: 45, among: 30 }
    expect(tryouts.followPick(coin, 'scalp', pick)).toBe(true)
    expect(tryouts.followPick(coin, 'scalp', pick)).toBe(false)
    expect(tryouts.wasPicked('A')).toBe(true)
    // The rule may still want the same coin, and is measured by itself.
    tryouts.note([wanted('A', ['scalp'])])
    tick('A', 0.94)
    expect(tryouts.picks).toMatchObject({ measured: 1, wonPct: 0, bar: 0 })
    expect(record('scalp')).toMatchObject({ measured: 1 })
    expect(tryouts.all).toHaveLength(1)
    clock.now += 7 * 60 * MIN
    expect(tryouts.wasPicked('A')).toBe(false)
  })
  it('takes profit in the strategy’s own slices', () => {
    const { tryouts, tick, record } = following()
    tryouts.note([wanted('A', ['scalp'])])
    tick('A', 1.0801)
    expect(record('scalp').measured).toBe(0)
    tick('A', 1.1501)
    expect(record('scalp').avgPct).toBeCloseTo((8 + 15) / 2, 1)
  })
  it('keeps watching for the first 10% after the trade itself is over', () => {
    const { tryouts, tick, record } = following()
    tryouts.note([wanted('A', ['scalp'])])
    tick('A', 0.93)
    expect(record('scalp')).toMatchObject({ measured: 1, graded: 0 })
    expect(tryouts.mints).toEqual(['A'])
    tick('A', 1.11)
    expect(record('scalp')).toMatchObject({ graded: 1, gainedFirstPct: 100 })
    expect(tryouts.mints).toEqual([])
  })
  it('counts a coin once per strategy in six hours', () => {
    const { tryouts, clock, record } = following()
    tryouts.note([wanted('A', ['scalp', 'runner'])])
    clock.now += MIN
    tryouts.note([wanted('A', ['scalp', 'runner'])])
    expect([record('scalp').following, record('runner').following]).toEqual([1, 1])
  })
  it('never invents a result when prices were missing or the app was closed', () => {
    const { tryouts, clock, record, store } = following()
    tryouts.note([wanted('A', ['scalp'])])
    clock.now += 2 * MIN
    tryouts.onPrices([])
    expect(record('scalp')).toMatchObject({ measured: 0, missed: 1, avgPct: null, graded: 0 })
    tryouts.note([wanted('B', ['scalp'])])
    const reopened = following(store, free, clock.now + 5 * MIN)
    expect(reopened.record('scalp')).toMatchObject({ measured: 0, following: 0, missed: 2 })
  })
  it('keeps following through a quick restart', () => {
    const { tryouts, tick, clock, store } = following()
    tryouts.note([wanted('A', ['scalp'])])
    tick('A', 1.03)
    const reopened = following(store, free, clock.now + 20_000)
    expect(reopened.record('scalp')).toMatchObject({ following: 1, missed: 0 })
    reopened.tick('A', 0.93)
    expect(reopened.record('scalp').measured).toBe(1)
  })
  it('finds the multiple that would have paid best, with the same stop', () => {
    const { tryouts, tick } = following()
    tryouts.note([wanted('UP', ['scalp']), wanted('DOWN', ['scalp'])])
    const both = (up: number, down: number) => {
      tick('UP', up, 5)
      tick('DOWN', down, 5)
    }
    both(1.16, 1.06)
    both(0.9, 0.9)
    const { coins, results } = tryouts.targets.find(({ strategy }) => strategy === 'scalp')!
    const at = (atPct: number) => results.find((result) => result.atPct === atPct)!
    expect(coins).toBe(2)
    expect(at(5)).toMatchObject({ avgPct: 5, reachedPct: 100 })
    expect(at(15).reachedPct).toBe(50)
    expect(at(15).avgPct).toBeCloseTo((15 - 10) / 2)
    expect(at(20).avgPct).toBeCloseTo(-10)
  })
  it('compares launchpads and the share linked wallets hold, and keeps unknown apart', async () => {
    const { tryouts, tick } = following()
    tryouts.note([
      wanted('A', ['scalp'], { launchpad: 'pump.fun', bundledPct: 54 }),
      wanted('B', ['scalp'], { launchpadId: 'letsbonk', bundledPct: null }),
    ])
    await vi.waitFor(() => expect(tryouts.origins.bundles).toHaveLength(2))
    tick('A', 0.93, 5)
    const { launchpads, bundles } = tryouts.origins
    expect(launchpads).toMatchObject([
      { label: 'pump.fun', measured: 1 },
      { label: 'Bonk', measured: 0, avgPct: null, following: 1 },
    ])
    expect(bundles.map(({ label, measured }) => [label, measured])).toEqual([
      ['over 25%', 1],
      ['unknown', 0],
    ])
  })
  it('starts from even odds and lets results move them only slowly', () => {
    const { tryouts, tick, record } = following()
    expect(record('scalp').startingOdds).toBe(0.5)
    tryouts.note([wanted('A', ['scalp'])])
    tick('A', 1.2)
    expect(record('scalp').startingOdds).toBeCloseTo(11 / 21)
  })
})

describe('a feed the agents point', () => {
  const scalp = candidate({ mint: 'SCALP', m5: win({ priceChangePct: 12, buyVolumeUsd: 9000 }) })
  const dip = candidate({
    mint: 'DIP',
    m5: win({ priceChangePct: -4 }),
    h1: win({ priceChangePct: 20 }),
  })
  const known = { held: new Set<string>(), bought: new Set<string>(), benched: new Set<string>() }
  const settings = { ...DEFAULT_SETTINGS, minScore: 30 }
  const order = (plan?: Parameters<typeof rankCoins>[4]) =>
    rankCoins([scalp, dip], settings, known, NOON, plan).map(({ coin }) => coin.mint)

  it('puts the strategy the agents look for first', () => {
    expect(order()).toEqual(['SCALP', 'DIP'])
    expect(order({ style: 'pullback', prefer: [], launchpad: null })).toEqual(['DIP', 'SCALP'])
  })
  it('weighs the traits they ask for, but never lets an unsafe coin in', () => {
    const coin = candidate({ organicScore: 100, holderCount: 1 })
    const scored = { candidate: coin, score: real.score(coin, settings), signals: [] }
    const any = { style: 'any' as const, launchpad: null }
    expect(priorityOf(scored, { ...any, prefer: ['organic'] })).toBeGreaterThan(
      priorityOf(scored, { ...any, prefer: ['holders'] }),
    )
    const unsafe = candidate({ topHoldersPct: 90, organicScore: 100 })
    const plan = { ...any, prefer: ['organic' as const] }
    expect(rankCoins([unsafe], settings, known, NOON, plan)).toEqual([])
  })
  it('puts the launchpad the agents ask for first, but never above a coin that is ready', () => {
    const quiet = (mint: string, launchpad: string | null) =>
      candidate({ mint, launchpad, m5: win(), h1: win() })
    const plan = { style: 'any' as const, prefer: [], launchpad: 'pump.fun' }
    const coins = [quiet('OTHER', 'stonkfun'), quiet('PUMP', 'pump.fun'), quiet('OLD', null)]
    const ranked = rankCoins([...coins, scalp], settings, known, NOON, plan)
    expect(ranked.map(({ coin }) => coin.mint).slice(0, 2)).toEqual(['SCALP', 'PUMP'])
  })
  it('accepts one known strategy and up to three known traits, and drops the rest', () => {
    const read = (answer: object) => allowedPlan(answer, ['pump.fun', 'stonkfun'])
    expect(
      read({ look_for: 'pullback', prefer: ['buyers', 'rug', 'size'], launchpad: 'pump.fun' }),
    ).toEqual({ style: 'pullback', prefer: ['buyers', 'size'], launchpad: 'pump.fun' })
    expect(read({ look_for: 'everything', prefer: 'toString', launchpad: 'scam.fun' })).toEqual({
      style: 'any',
      prefer: [],
      launchpad: null,
    })
    const all = { look_for: 'any', prefer: ['rising', 'buyers', 'organic', 'holders', 'size'] }
    expect(read(all).prefer).toHaveLength(3)
  })
})

describe('what the agents are told', () => {
  it('gives judges the measured odds of the rules that want the coin', () => {
    const { tryouts, tick } = following()
    tryouts.note([wanted('A', ['scalp'])])
    tick('A', 1.2)
    const asked = (wantedBy: RankedCoin['wantedBy']) =>
      judgeRequest(candidate(), { wantedBy, record: tryouts.record })
    expect(asked(['scalp'])).toContain('"starting_odds":0.52')
    expect(asked(['pullback'])).toContain('"starting_odds":0.5}')
  })
  it('uses the same rules on the page, in the prompt and in the code', () => {
    const rules = playbook({ ...DEFAULT_SETTINGS, trader: 'ai', minConfidence: 0.65 }).flatMap(
      (part) => part.rules,
    )
    expect(rules.join()).toContain('at least 65%')
    for (const rule of rules)
      expect(pilotPrompt({ ...DEFAULT_SETTINGS, trader: 'ai', minConfidence: 0.65 })).toContain(
        rule,
      )
    const strict = playbook({ ...DEFAULT_SETTINGS, practiceBuys: false })
    expect(JSON.stringify(strict)).not.toMatch(/practice/i)
  })
})

/** What the scalp strategy asks: its first target, its stop and its time limit. */
const SCALP = questionOf(strategyById('scalp').exit, DEFAULT_SETTINGS.hardStopPct)
const open: Desk[] = []
afterEach(() => open.splice(0).forEach((desk) => desk.shutdown()))

function trader(
  odds: number,
  more: Partial<JudgeAnswer> = {},
  changes = {},
  costPct = 1,
  scalpPct = 0,
  isProven = true,
  all: Tryout[] = [],
) {
  const market = { now: NOON, price: 1 }
  const store = new Store(':memory:')
  // The models decide here, unless a test says that the bot does.
  store.saveSettings({ ...DEFAULT_SETTINGS, trader: 'ai', ...changes })
  const usage = new UsageTracker(store)
  usage.setConfigured('claude', true)
  usage.setConfigured('grok', true)
  const coin = candidate({ mint: 'M', symbol: 'COIN', ...deep })
  const signals = [
    { strategy: 'scalp' as const, enter: true, closePct: 100, strength: 1, reason: '' },
  ]
  const survivor = { candidate: coin, score: { total: 80, parts: [] }, signals }
  const fetchUniverse = vi.fn(async () => [coin])
  const say = (provider: ProviderId): JudgeAnswer => ({
    provider,
    seat: 'Momentum',
    model: 'm',
    pUpFirst: odds,
    pMoveAlreadySpent: 0.2,
    pManipulated: 0.1,
    bestStrategy: 'none',
    note: '',
    latencyMs: 1,
    tokens: 1,
    ...more,
  })
  const judge = vi.fn<Judges['judge']>(async () => ({
    answers: [say('claude'), say('grok')],
    failures: [],
  }))
  const steer = vi.fn<Judges['steer']>(async () => null)
  const tune = vi.fn<Judges['tune']>(async () => null)
  const live = {
    paperBought: vi.fn<LiveBroker['paperBought']>(() => Promise.resolve()),
    paperSold: vi.fn(() => Promise.resolve()),
  }
  const funnel = vi.fn<typeof real.funnel>(() => ({ survivors: [survivor], rejections: [] }))
  const extraJudges: Partial<Pick<Judges, 'pick' | 'picker'>> = {}
  const extraTryouts: Partial<Pick<Tryouts, 'followPick' | 'hasRoomForPick' | 'wasPicked'>> = {}
  const desk: Desk = new Desk({
    store,
    usage,
    live,
    costPct: async () => costPct,
    tryouts: Object.assign(extraTryouts, {
      note: vi.fn(),
      onPrices: vi.fn(),
      clear: vi.fn(),
      mints: [],
      targets: [],
      ...{ all, inUse: all },
      origins: { launchpads: [], bundles: [], listings: [], newListings: [] },
      record: [
        {
          strategy: 'scalp' as const,
          measured: RULES.enoughCoins,
          following: 0,
          missed: 0,
          avgPct: scalpPct,
          recentAvgPct: null,
          wonPct: 50,
          graded: 0,
          gainedFirstPct: null,
          startingOdds: 0.5,
          targetGraded: 0,
          reachedTargetPct: null,
          targetOdds: 0.5,
        },
      ],
    }),
    now: () => market.now,
    engine: {
      ...real,
      fetchUniverse,
      funnel,
      enrich: async (found) => found,
      factCheck: () => null,
      fetchPrices: async (mints) =>
        mints.map((mint) => ({
          ...{ mint, priceUsd: market.price, liquidityUsd: null, at: market.now },
        })),
    },
    judges: Object.assign(extraJudges, {
      judge,
      steer,
      tune,
      chooseStrategy: async () => null,
      prepare: vi.fn(),
      activity: [],
    }),
    isProven: () => isProven,
    coins: { byMint: async () => [coin] },
    terminal: new Terminal({
      rows: () => [],
      coin: async () => coin,
      bars: async () => [],
      mayAct: () => desk.control === 'agents',
      onChange: vi.fn(),
      gestureMs: 0,
    }),
  })
  open.push(desk)
  const join = (more: typeof extraJudges, followed: typeof extraTryouts) => {
    Object.assign(extraJudges, more)
    Object.assign(extraTryouts, followed)
  }
  return {
    desk,
    join,
    store,
    live,
    market,
    steer,
    tune,
    judge,
    funnel,
    fetchUniverse,
    coin,
  }
}
describe('a strategy that is not proven yet', () => {
  const scan = async (world: ReturnType<typeof trader>) => {
    world.desk.start()
    await world.desk.scan()
    return world.desk.positions
  }
  const unproven = (
    odds: number,
    more: Partial<JudgeAnswer> = {},
    own: Partial<typeof DEFAULT_SETTINGS> = {},
  ) => trader(odds, more, own, 1, 0, false)

  it('buys at a lower bar and at half size, and real money never copies it', async () => {
    const world = unproven(0.5)
    expect(await scan(world)).toMatchObject([{ mint: 'M', isPractice: true, pool: 1 }])
    expect(world.live.paperBought).not.toHaveBeenCalled()
    const [half, full] = [world.desk.positions[0]!, (await scan(trader(0.7)))[0]!]
    expect(half.costUsd).toBeCloseTo(full.costUsd / 2, 6)
    world.desk.closeAll('manual', '')
    expect(world.store.trades()[0]).toMatchObject({ isPractice: true, pool: 1 })
    expect(world.desk.analytics().readiness.checks[0]).toMatchObject({ detail: '0 so far' })
  })
  it('is not copied with real money either when the agents are sure', async () => {
    const world = unproven(0.9)
    expect(await scan(world)).toHaveLength(1)
    expect(world.live.paperBought).not.toHaveBeenCalled()
  })
  it('is only copied with real money when Claude and Grok answered, no other model', async () => {
    const answeredBy = async (providers: JudgeAnswer['provider'][]) => {
      const world = trader(0.9)
      const [first] = (await world.judge(candidate(), DEFAULT_SETTINGS)).answers
      const answers = providers.map((provider) => ({ ...first!, provider }))
      world.judge.mockResolvedValue({ answers, failures: [] })
      expect(await scan(world)).toHaveLength(1)
      return world.live.paperBought.mock.calls.length
    }
    expect(await answeredBy(['claude', 'grok'])).toBe(1)
    expect(await answeredBy(['claude', 'openai'])).toBe(0)
    expect(await answeredBy(['claude', 'openai', 'local'])).toBe(0)
  })
  it('is held to the price the models were asked about, and so is real money', async () => {
    const risen = trader(0.7)
    risen.market.price = 1.02
    expect(await scan(risen)).toEqual([])
    expect(risen.store.decisions()[0]!.reason).toMatch(/Slippage would be 2\.\d+%/)
    const cheaper = trader(0.7)
    cheaper.market.price = 0.98
    expect(await scan(cheaper)).toHaveLength(1)
    expect(cheaper.live.paperBought.mock.calls[0]![1]).toBe(1)
  })
  it('writes down what similar coins made, and leaves the coin when that was too little', async () => {
    const past = (resultPct: number): Tryout => ({
      ...{ id: 'x', strategy: 'scalp', mint: 'P', at: 0, priceUsd: 1, status: 'done' },
      ...{ position: null, resultPct, upFirst: 'no', launchpad: null, bundledPct: null },
    })
    const good = trader(
      0.7,
      {},
      {},
      1,
      0,
      true,
      Array.from({ length: 20 }, () => past(2)),
    )
    expect(await scan(good)).toMatchObject([{ projection: { basedOn: 20, middlePct: 2 } }])
    good.desk.closeAll('manual', '')
    expect(good.store.trades()[0]!.projection).toMatchObject({ basedOn: 20 })
    const poor = trader(
      0.7,
      {},
      {},
      1,
      0,
      true,
      Array.from({ length: 20 }, () => past(0.5)),
    )
    expect(await scan(poor)).toEqual([])
    expect(poor.store.decisions()[0]!.reason).toMatch(/at least 1%/)
    const few = trader(
      0.7,
      {},
      {},
      1,
      0,
      true,
      Array.from({ length: 19 }, () => past(-50)),
    )
    expect((await scan(few))[0]).not.toHaveProperty('projection')
  })
  it('a model picks the best of the feed: always followed, and bought only after the judges agree', async () => {
    const picking = async (
      odds: number,
      more: Partial<typeof DEFAULT_SETTINGS> = {},
      isProven = false,
    ) => {
      const world = trader(odds, { bestStrategy: 'scalp' }, more, 1, 0, isProven)
      // Too quiet for the rule of any strategy, so only the agents can want it.
      if (!isProven) Object.assign(world.coin, { m5: { ...world.coin.m5, priceChangePct: 0.5 } })
      const other = candidate({ mint: 'N', symbol: 'OTHER', ...deep })
      const ranked = [world.coin, other].map((coin, index): RankedCoin => ({
        ...{ coin, status: 'waiting', wantedBy: [], isTest: false, fitPct: 60, why: '' },
        priority: 40 - index,
      }))
      const followPick = vi.fn(() => true)
      const pick = vi.fn(async (coins: Candidate[]) => ({
        ...{
          provider: 'claude' as const,
          model: 'haiku',
          among: coins.length,
          why: 'Broad buying.',
        },
        coin: coins[0]!,
      }))
      world.join({ pick, picker: () => 'claude' as const }, { followPick })
      world.funnel.mockReturnValue({
        survivors: [],
        rejections: [
          {
            ...{
              mint: 'M',
              symbol: 'COIN',
              stage: 'signal' as const,
              check: 'no-entry',
              detail: '',
            },
            ...{ benchMinutes: 0, at: NOON },
          },
        ],
      })
      world.desk.start()
      await world.desk.scan()
      world.desk.onFeed(ranked)
      await world.desk.pickTurn()
      return { ...world, pick, followPick }
    }
    const good = await picking(0.7)
    expect(good.pick.mock.calls[0]![0].map(({ mint }) => mint)).toEqual(['M', 'N'])
    expect(good.followPick).toHaveBeenCalledWith(good.coin, 'scalp', {
      ...{ provider: 'claude', model: 'haiku', among: 2, priority: 40 },
    })
    expect(good.desk.positions).toMatchObject([{ mint: 'M', pickedBy: 'agents', isPractice: true }])
    expect(good.live.paperBought).not.toHaveBeenCalled()
    // A pick that meets every rule is practice as well, also under a proven strategy.
    const proven = await picking(0.7, {}, true)
    expect(proven.desk.positions).toMatchObject([{ mint: 'M', isPractice: true }])
    expect(proven.live.paperBought).not.toHaveBeenCalled()
    // Not again right away.
    await good.desk.pickTurn()
    expect(good.pick).toHaveBeenCalledTimes(1)
    const doubted = await picking(0.1)
    expect(doubted.followPick).toHaveBeenCalledTimes(1)
    expect(doubted.desk.positions).toEqual([])
    const full = await picking(0.7, { maxOpenCoins: 0 })
    expect(full.followPick).toHaveBeenCalledTimes(1)
    expect(full.judge).not.toHaveBeenCalled()
  })

  it('gives a model only coins that move enough to pay for the trade', async () => {
    const world = trader(0.7)
    const seen: string[][] = []
    world.join(
      {
        picker: () => 'claude',
        pick: async (coins) => {
          seen.push(coins.map(({ mint }) => mint))
          return null
        },
      },
      { followPick: () => true },
    )
    world.funnel.mockReturnValue({ survivors: [], rejections: [] })
    world.desk.start()
    await world.desk.scan()
    const moved = (h1Pct: number | null, h6Pct: number | null, h24Pct: number | null) => {
      const { h1, h6, h24 } = candidate()
      return {
        h1: { ...h1, priceChangePct: h1Pct },
        h6: { ...h6, priceChangePct: h6Pct },
        h24: { ...h24, priceChangePct: h24Pct },
      }
    }
    world.desk.onFeed([
      wanted('CALM', [], moved(3.9, 9.9, 19.9)),
      wanted('UNKNOWN', [], moved(null, null, null)),
      wanted('RISING', [], moved(4, 0, 0)),
      // Falling counts as well: it shows that the coin moves, not where to.
      wanted('FALLING', [], moved(0, -10, null)),
      wanted('WILD', [], moved(null, null, 20)),
    ])
    await world.desk.pickTurn()
    expect(seen).toEqual([['RISING', 'FALLING', 'WILD']])
  })
  it('marks only coins being compared and clears both after a failed pick', async () => {
    const world = trader(0.7)
    const seen: string[][] = []
    world.join(
      {
        picker: () => 'claude',
        pick: async () => {
          seen.push(world.desk.snapshot().comparing.map((row) => row.mint))
          throw new Error('No answer')
        },
      },
      { followPick: () => true },
    )
    world.funnel.mockReturnValue({ survivors: [], rejections: [] })
    world.desk.start()
    await world.desk.scan()
    world.desk.onFeed([wanted('M', []), wanted('N', [])])
    await world.desk.pickTurn()
    expect(seen).toEqual([['M', 'N']])
    expect(world.desk.snapshot().comparing).toEqual([])
    expect(world.judge).not.toHaveBeenCalled()
  })
  it('waits longer after every comparison that failed, and asks nobody without a place', async () => {
    const world = trader(0.7, {}, {}, 1, 0, false)
    const coins = ['M', 'N'].map((mint) => candidate({ mint, symbol: mint, ...deep }))
    const ranked = coins.map((coin): RankedCoin => ({
      ...{ coin, status: 'waiting', wantedBy: [], isTest: false, fitPct: 60, why: '' },
      priority: 40,
    }))
    const pick = vi.fn(async () => null)
    const followed = { followPick: vi.fn(() => true), hasRoomForPick: true }
    world.join({ pick, picker: () => 'claude' as const }, followed)
    world.funnel.mockReturnValue({ survivors: [], rejections: [] })
    world.desk.start()
    await world.desk.scan()
    world.desk.onFeed(ranked)
    const asked = async (minutes: number) => {
      world.market.now += minutes * MIN
      await world.desk.pickTurn()
      return pick.mock.calls.length
    }
    expect([await asked(3), await asked(3), await asked(3)]).toEqual([1, 1, 2])
    expect([await asked(6), await asked(6)]).toEqual([2, 3])
    world.join({}, { hasRoomForPick: false })
    expect(await asked(600)).toBe(3)
  })
  it('a coin that no rule wants now stays open for the agents, one that broke a rule does not', async () => {
    const benched = async (check: string) => {
      const world = trader(0.7)
      world.funnel.mockReturnValue({
        survivors: [],
        rejections: [
          {
            ...{ mint: 'M', symbol: 'COIN', stage: 'free' as const, check, detail: '' },
            ...{ benchMinutes: 5, at: NOON },
          },
        ],
      })
      world.desk.start()
      await world.desk.scan()
      return world.store.benched(NOON + 1).has('M')
    }
    expect([await benched('no-entry'), await benched('min-score')]).toEqual([false, false])
    expect([await benched('min-liquidity'), await benched('bundled')]).toEqual([true, true])
  })
  it('leaves a coin alone that is too expensive to trade', async () => {
    const world = trader(0.7, {}, {}, 5)
    expect(await scan(world)).toEqual([])
    expect(world.store.decisions()[0]!.reason).toMatch(/costs 5.0%/)
  })
  it('needs full confidence once it is proven, and then real money copies it', async () => {
    const world = trader(0.7)
    expect((await scan(world))[0]).not.toHaveProperty('isPractice')
    expect(world.live.paperBought).toHaveBeenCalledTimes(1)
    expect(await scan(trader(0.55))).toEqual([])
  })
  it('is never copied with real money when only the bot bought it', async () => {
    const world = trader(0.7, {}, { trader: 'bot' })
    world.join({}, { wasPicked: () => true })
    expect((await scan(world))[0]).not.toHaveProperty('isPractice')
    expect(world.judge).not.toHaveBeenCalled()
    expect(world.live.paperBought).not.toHaveBeenCalled()
  })
  it('tells the user that the bot waits while a pick does not meet every rule yet', async () => {
    const world = trader(0.7, {}, { trader: 'bot' })
    const other = candidate({ mint: 'N', symbol: 'OTHER', ...deep })
    const picked = new Set<string>()
    const pick = { provider: 'claude' as const, model: 'haiku', among: 2, why: '', coin: other }
    world.join(
      { pick: () => Promise.resolve(pick), picker: () => 'claude' },
      {
        followPick: ({ mint }) => !!picked.add(mint),
        wasPicked: (mint) => picked.has(mint),
      },
    )
    world.funnel.mockReturnValue({ survivors: [], rejections: [] })
    world.desk.start()
    await world.desk.scan()
    world.funnel.mockReturnValue({
      survivors: [{ candidate: other, score: { total: 80, parts: [] }, signals: [] }],
      rejections: [],
    })
    world.desk.onFeed([wanted('M', []), { ...wanted('N', []), coin: other }])
    await world.desk.pickTurn()
    expect(world.desk.positions).toEqual([])
    const said = world.desk.snapshot().feed.map(({ text }) => text)
    expect(said.find((text) => /the pick of the feed/.test(text))).toMatch(
      /The bot buys it as soon as it meets every rule of Scalp/,
    )
  })
  it('tells the user that the bot bought the pick, when it did', async () => {
    const world = trader(0.7, {}, { trader: 'bot', maxOpenCoins: 1 }, 1, 0, false)
    const other = candidate({ mint: 'N', symbol: 'OTHER', ...deep })
    const ranked = [world.coin, other].map((coin, index): RankedCoin => ({
      ...{ coin, status: 'ready', wantedBy: ['scalp'], isTest: false, fitPct: 100, why: '' },
      priority: 90 - index,
    }))
    const picked = new Set<string>()
    const pick = {
      ...{ provider: 'claude' as const, model: 'haiku', among: 2, why: '', coin: world.coin },
    }
    world.join(
      { pick: () => Promise.resolve(pick), picker: () => 'claude' },
      {
        followPick: ({ mint }) => !!picked.add(mint),
        wasPicked: (mint) => picked.has(mint),
      },
    )
    world.desk.start()
    await world.desk.scan()
    expect(world.desk.positions).toEqual([])
    world.desk.onFeed(ranked)
    await world.desk.pickTurn()
    expect(world.desk.positions).toMatchObject([{ mint: 'M' }])
    const said = world.desk.snapshot().feed.map(({ text }) => text)
    expect(said.filter((text) => /the pick of the feed/.test(text))).toEqual([
      expect.stringContaining('Bought on paper'),
    ])
  })
  it('sells again when the second model finds manipulation too late, and tells real money nothing', async () => {
    const world = trader(0.7)
    const [claude, grok] = (await world.judge(world.coin, DEFAULT_SETTINGS)).answers
    const objection = { ...grok!, pManipulated: 0.9, note: 'One wallet.' }
    const { promise, resolve } = Promise.withResolvers<JudgeAnswer[]>()
    world.judge.mockResolvedValue({ answers: [claude!], failures: [], late: promise })
    expect(await scan(world)).toHaveLength(1)
    expect(world.live.paperBought).not.toHaveBeenCalled()
    resolve([objection])
    await vi.waitFor(() => expect(world.desk.positions).toHaveLength(0))
    expect(world.store.trades()[0]!.exitReason).toBe('agent')
    expect(world.store.decisions()[0]!.answers).toHaveLength(2)
  })
  it('asks about the target and stop of the strategy in charge, and grades the answer by them', async () => {
    const world = trader(0.7)
    await scan(world)
    expect(world.judge.mock.calls[0]![2]).toMatchObject({ strategy: 'scalp', question: SCALP })
    expect(world.store.decisions()[0]).toMatchObject({ question: SCALP, outcome: null })
    const grade = async (path: [price: number, waitMs: number][]) => {
      const own = trader(0.7)
      await scan(own)
      for (const [price, waitMs] of path) {
        own.market.now += waitMs
        own.market.price = price
        await own.desk.priceTick()
      }
      const { outcome, resolvedAt } = own.store.decisions()[0]!
      return [outcome, resolvedAt !== null]
    }
    const STEP = 11_000
    // Scalp: +8% before -6%, within 20 minutes.
    expect(await grade([[1.079, STEP]])).toEqual([null, false])
    expect(await grade([[1.081, STEP]])).toEqual([true, true])
    expect(await grade([[0.941, STEP]])).toEqual([null, false])
    expect(await grade([[0.939, STEP]])).toEqual([false, true])
    const quiet = Array.from({ length: 6 }, (): [number, number] => [1, 4 * MIN])
    expect(await grade(quiet)).toEqual([null, true])
    // Up when the app came back, but nobody saw what came first.
    expect(await grade([[1.2, 6 * MIN]])).toEqual([null, true])
  })
  it('never buys a coin the agents doubt, or one that breaks a safety rule', async () => {
    expect(await scan(unproven(neededOdds(RULES.practiceConfidence, SCALP) - 0.01))).toEqual([])
    expect(await scan(unproven(0.5, { pManipulated: 0.7 }))).toEqual([])
    expect(await scan(unproven(0.5, { pMoveAlreadySpent: 0.8 }))).toEqual([])
    expect(await scan(unproven(0.5, {}, { practiceBuys: false }))).toEqual([])
  })
})

describe('the desk and the feed', () => {
  const says = (action: string, target = '') => ({
    provider: 'grok' as const,
    value: { action, target, reason: 'Dips pay.' },
  })
  async function resting(odds = 0.1) {
    const world = trader(odds)
    world.desk.start()
    world.funnel.mockReturnValue({ survivors: [], rejections: [] })
    await world.desk.scan()
    world.market.now += MIN
    return world
  }
  it('sorts the feed by what the agent asked for, reviewed every ten minutes', async () => {
    const { desk, market, tune } = await resting()
    tune.mockResolvedValue({
      provider: 'grok',
      style: 'pullback',
      prefer: ['buyers'],
      launchpad: null,
      changes: {},
      reason: 'Dips pay.',
      at: NOON,
    })
    const review = async (minutes: number) => {
      market.now += minutes * MIN
      await desk.scan()
      await Promise.resolve()
    }
    await review(2)
    expect(tune).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(desk.snapshot().tuning?.prefer).toEqual(['buyers']))
    const said = desk.snapshot().feed.map(({ text }) => text)
    expect(said.join()).toMatch(
      /Changed the feed: looking for quick rises.*more buying than selling.*Dips pay/,
    )
    await review(5)
    expect(tune).toHaveBeenCalledTimes(1)
    await review(6)
    expect(tune).toHaveBeenCalledTimes(2)
    desk.resetTuning()
    expect(desk.snapshot().tuning).toBeNull()
  })
  it('never lets a slow feed review hold up a scan', async () => {
    const { desk, market, tune, judge, funnel } = await resting(0.7)
    tune.mockReturnValue(new Promise(() => {}))
    market.now += 2 * MIN
    await desk.scan()
    funnel.mockRestore()
    funnel.mockReturnValue({ survivors: [], rejections: [] })
    await desk.scan()
    expect(tune).toHaveBeenCalledTimes(1)
    expect(judge).not.toHaveBeenCalled()
  })
  it('looks right away when a coin becomes ready, but not twice for the same one', async () => {
    vi.useFakeTimers({ now: NOON })
    const world = trader(0.1)
    world.funnel.mockReturnValue({ survivors: [], rejections: [] })
    world.desk.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(world.fetchUniverse).toHaveBeenCalledTimes(1)
    world.market.now += 20_000
    world.desk.onFeed([wanted('NEW', ['scalp'])])
    await vi.advanceTimersByTimeAsync(0)
    expect(world.fetchUniverse).toHaveBeenCalledTimes(2)
    world.market.now += 20_000
    world.desk.onFeed([wanted('NEW', ['scalp'])])
    await vi.advanceTimersByTimeAsync(0)
    expect(world.fetchUniverse).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
  it('lets agents buy a coin no rule wants only when the lead names the strategy in charge', async () => {
    const noRule = async (more: Partial<JudgeAnswer>) => {
      const world = trader(0.7, more)
      // It hardly moves, so no strategy is anywhere near wanting it.
      Object.assign(world.coin, { m5: win({ priceChangePct: 0 }), h1: win({ priceChangePct: 0 }) })
      world.funnel.mockImplementation((coins, _settings, _benched, now) => ({
        survivors: [],
        rejections: coins.map(({ mint, symbol }) => ({
          mint,
          symbol,
          stage: 'signal',
          check: 'no-entry',
          detail: '',
          benchMinutes: 0,
          at: now - MIN,
        })),
      }))
      world.fetchUniverse.mockResolvedValue([])
      world.desk.start()
      await world.desk.scan()
      world.market.now += MIN
      world.steer
        .mockResolvedValueOnce(says('open_coin', '1'))
        .mockResolvedValueOnce(says('consider_buying'))
      const look = vi.spyOn(Terminal.prototype, 'look')
      look.mockReturnValueOnce({ page: 'feed', coins: [{ mint: 'M', text: 'COIN' }] })
      await world.desk.pilotTurn()
      look.mockRestore()
      return world.desk.positions
    }
    expect(await noRule({ bestStrategy: 'none' })).toEqual([])
    // Only the strategy in charge can buy, whatever the agent prefers.
    expect(await noRule({ bestStrategy: 'runner' })).toEqual([])
    expect(await noRule({ bestStrategy: 'scalp' })).toMatchObject([
      { strategy: 'scalp', pickedBy: 'agents', isPractice: true, fitPct: 0 },
    ])
  })
})
