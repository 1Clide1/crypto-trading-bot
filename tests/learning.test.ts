import { afterEach, describe, expect, it, vi } from 'vitest'
import { playbook, RULES } from '../shared/playbook.ts'
import { engine as real } from '../server/engine/index.ts'
import { priorityOf, rankCoins } from '../server/engine/priority.ts'
import { judgeRequest } from '../server/agents/judges.ts'
import type { Judges } from '../server/agents/judges.ts'
import { pilotPrompt } from '../server/agents/pilot.ts'
import { allowedPlan } from '../server/agents/tuning.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { Desk } from '../server/desk.ts'
import { Store } from '../server/store.ts'
import { Terminal } from '../server/terminal.ts'
import { Tryouts } from '../server/tryouts.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Candidate, JudgeAnswer, ProviderId, RankedCoin, Trade } from '../shared/types.ts'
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
  priority: 80,
  why: '',
})

function following(store = new Store(':memory:'), settings = free) {
  const clock = { now: NOON }
  const tryouts = new Tryouts({
    engine: real,
    store,
    settings: () => settings,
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
    expect(record('scalp').avgPct).toBeCloseTo(-6, 5)

    const costly = following(new Store(':memory:'), { ...free, feePct: 1 })
    costly.tryouts.note([wanted('A', ['scalp'])])
    costly.tick('A', 0.94)
    expect(costly.record('scalp').avgPct).toBeLessThan(-7.8)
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
    const reopened = following(store)
    expect(reopened.record('scalp')).toMatchObject({ measured: 0, following: 0, missed: 2 })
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
    expect(order({ style: 'pullback', prefer: [] })).toEqual(['DIP', 'SCALP'])
  })
  it('weighs the traits they ask for, but never lets an unsafe coin in', () => {
    const score = real.score(candidate({ organicScore: 100, holderCount: 1 }), settings)
    const scored = { score, signals: [] }
    expect(priorityOf(scored, { style: 'any', prefer: ['organic'] })).toBeGreaterThan(
      priorityOf(scored, { style: 'any', prefer: ['holders'] }),
    )
    const unsafe = candidate({ topHoldersPct: 90, organicScore: 100 })
    const plan = { style: 'any' as const, prefer: ['organic' as const] }
    expect(rankCoins([unsafe], settings, known, NOON, plan)).toEqual([])
  })
  it('accepts one known strategy and up to three known traits, and drops the rest', () => {
    expect(allowedPlan({ look_for: 'pullback', prefer: ['buyers', 'rug', 'size'] })).toEqual({
      style: 'pullback',
      prefer: ['buyers', 'size'],
    })
    expect(allowedPlan({ look_for: 'everything', prefer: 'toString' })).toEqual({
      style: 'any',
      prefer: [],
    })
    const all = { look_for: 'any', prefer: ['rising', 'buyers', 'organic', 'holders', 'size'] }
    expect(allowedPlan(all).prefer).toHaveLength(3)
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
    const rules = playbook({ ...DEFAULT_SETTINGS, minConfidence: 0.65 }).flatMap(
      (part) => part.rules,
    )
    expect(rules.join()).toContain('at least 65%')
    for (const rule of rules)
      expect(pilotPrompt({ ...DEFAULT_SETTINGS, minConfidence: 0.65 })).toContain(rule)
    const strict = playbook({ ...DEFAULT_SETTINGS, practiceBuys: false })
    expect(JSON.stringify(strict)).not.toMatch(/practice/i)
  })
})

const open: Desk[] = []
afterEach(() => open.splice(0).forEach((desk) => desk.shutdown()))

function trader(odds: number, more: Partial<JudgeAnswer> = {}, changes = {}) {
  const market = { now: NOON }
  const store = new Store(':memory:')
  store.saveSettings({ ...DEFAULT_SETTINGS, ...changes })
  const usage = new UsageTracker(store)
  usage.setConfigured('claude', true)
  usage.setConfigured('grok', true)
  const coin = candidate({ mint: 'M', symbol: 'COIN', ...deep })
  const signals = [{ strategy: 'scalp' as const, enter: true, strength: 1, reason: '' }]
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
    paperBought: vi.fn(() => Promise.resolve()),
    paperSold: vi.fn(() => Promise.resolve()),
  }
  const funnel = vi.fn<typeof real.funnel>(() => ({ survivors: [survivor], rejections: [] }))
  const desk: Desk = new Desk({
    store,
    usage,
    live,
    now: () => market.now,
    engine: {
      ...real,
      fetchUniverse,
      funnel,
      enrich: async (found) => found,
      factCheck: () => null,
      fetchPrices: async (mints) =>
        mints.map((mint) => ({ mint, priceUsd: 1, liquidityUsd: null, at: market.now })),
    },
    judges: { judge, steer, tune, prepare: vi.fn(), activity: [] },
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
  return { desk, store, live, market, steer, tune, judge, funnel, fetchUniverse, coin }
}
const finished = (id: number): Trade => ({
  id: String(id),
  strategy: 'scalp',
  mint: `OLD${id}`,
  symbol: 'OLD',
  openedAt: NOON - MIN,
  closedAt: NOON,
  costUsd: 10,
  proceedsUsd: 9,
  pnlUsd: -1,
  pnlPct: -10,
  feesUsd: 0,
  exitReason: 'stop',
  confidence: 0.5,
})

describe('practice trades', () => {
  const scan = async (world: ReturnType<typeof trader>) => {
    world.desk.start()
    await world.desk.scan()
    return world.desk.positions
  }
  it('buys an uncertain coin on paper only, marked as practice', async () => {
    const world = trader(0.5)
    expect(await scan(world)).toMatchObject([{ mint: 'M', isPractice: true }])
    expect(world.live.paperBought).not.toHaveBeenCalled()
    world.desk.closeAll('manual', '')
    expect(world.store.trades()[0]!.isPractice).toBe(true)
    expect(world.desk.analytics().readiness.checks[0]).toMatchObject({ detail: '0 so far' })
  })
  it('copies only full-confidence trades to real money', async () => {
    const world = trader(0.7)
    expect((await scan(world))[0]).not.toHaveProperty('isPractice')
    expect(world.live.paperBought).toHaveBeenCalledTimes(1)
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
  it('never practises on a coin the agents doubt, or one that breaks a safety rule', async () => {
    expect(await scan(trader(RULES.practiceConfidence - 0.01))).toEqual([])
    expect(await scan(trader(0.5, { pManipulated: 0.7 }))).toEqual([])
    expect(await scan(trader(0.5, { pMoveAlreadySpent: 0.8 }))).toEqual([])
  })
  it('stops once a strategy has enough results, or when the user turns it off', async () => {
    const world = trader(0.5)
    for (const id of Array(RULES.practiceTrades).keys()) world.store.addTrade(finished(id))
    expect(await scan(world)).toEqual([])
    expect(await scan(trader(0.5, {}, { practiceBuys: false }))).toEqual([])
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
    await vi.waitFor(() => expect(desk.snapshot().tuning?.style).toBe('pullback'))
    const said = desk.snapshot().feed.map(({ text }) => text)
    expect(said.join()).toMatch(/Changed the feed: looking for dips in an uptrend.*Dips pay/)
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
  it('lets agents buy a coin no rule wants only when the lead names a strategy', async () => {
    const noRule = async (more: Partial<JudgeAnswer>) => {
      const world = trader(0.7, more)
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
    expect(await noRule({ bestStrategy: 'runner' })).toMatchObject([
      { strategy: 'runner', pickedBy: 'agents' },
    ])
  })
})
