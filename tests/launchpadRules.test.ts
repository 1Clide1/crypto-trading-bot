import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MIN_MCAP_USD, capGroupOf, whyHidden, whyNotBuyable } from '../shared/coinRules.ts'
import { idForLabel } from '../shared/launchpads.ts'
import { allowedChanges, allowedPlan } from '../server/agents/tuning.ts'
import { funnel, factCheck } from '../server/engine/funnel.ts'
import { aboutCostPct } from '../server/engine/fills.ts'
import { EarlyRises } from '../server/earlyRises.ts'
import { earlyPeakUsd } from '../server/engine/earlyRise.ts'
import { engine } from '../server/engine/index.ts'
import { rankCoins } from '../server/engine/priority.ts'
import { launchpadRows } from '../server/launchpadRows.ts'
import { Origins } from '../server/origins.ts'
import { PriceLog } from '../server/priceLog.ts'
import { Store } from '../server/store.ts'
import { Tryouts } from '../server/tryouts.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Candidate, LaunchpadAccess, Settings } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { DeskWorld } from './properties/deskWorld.ts'
import { holds } from './properties/check.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const nothing = { held: new Set<string>(), bought: new Set<string>(), benched: new Set<string>() }
const settingsWith = (access: LaunchpadAccess): Settings => ({
  ...DEFAULT_SETTINGS,
  trader: 'ai',
  minScore: 0,
  launchpads: { 'pump-fun': access },
})
/** Coins that may never be used: off, unknown, new, or worth too little. */
const forbidden: [string, Partial<Candidate>, LaunchpadAccess][] = [
  ['its launchpad is off', {}, 'off'],
  ['its launchpad is unknown', { launchpadId: null }, 'full'],
  ['its launchpad is new', { launchpadId: 'new:scam.fun' }, 'full'],
  ['its launchpad has a trick name', { launchpadId: 'constructor' }, 'full'],
  ['it is worth one dollar too little', { mcapUsd: MIN_MCAP_USD - 1 }, 'full'],
  ['its worth is not a number', { mcapUsd: Number.NaN }, 'full'],
  ['it rose to $1M at once', { earlyRise: 'jumped' }, 'full'],
]

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => void vi.useRealTimers())

describe('coins that may not be used', () => {
  it.each(forbidden)('are nowhere when %s', async (_why, facts, access) => {
    const settings = settingsWith(access)
    const coin = candidate(facts)
    expect(whyHidden(coin, settings)).not.toBeNull()
    expect(whyNotBuyable(coin, settings)).not.toBeNull()
    // Settings that ask for less cannot lower the minimum.
    const loose = { ...settings, minMcapUsd: 0, minLiquidityUsd: 0 }
    expect(funnel([coin], loose, new Set(), NOON).survivors).toEqual([])
    expect(factCheck(coin, loose, NOON)).not.toBeNull()
    // A coin that is only too small is listed at the bottom, and nobody wants to buy it.
    const listed = rankCoins([coin], loose, nothing, NOON)
    expect(listed.map(({ status, wantedBy }) => [status, wantedBy])).toEqual(
      coin.mcapUsd === MIN_MCAP_USD - 1 ? [['small', []]] : [],
    )

    const tryouts = new Tryouts({
      engine,
      store: new Store(':memory:'),
      settings: () => loose,
      bundledPct: async () => 0,
    })
    const ready = { status: 'ready' as const, isTest: false, fitPct: 100, priority: 90, why: '' }
    tryouts.note([{ coin, wantedBy: ['scalp'], ...ready }])
    expect(tryouts.mints).toEqual([])

    const world = new DeskWorld()
    world.desk.updateSettings(loose)
    world.facts = facts
    await world.offerOne()
    expect([world.asked.length, world.desk.positions.length]).toEqual([0, 0])
    await expect(world.desk.setStudy('CoinA')).rejects.toThrow(/cannot be studied/)
    world.openPage = 'CoinA'
    world.command = { action: 'consider_buying', target: '', reason: '' }
    await world.desk.pilotTurn()
    expect([world.asked.length, world.desk.positions.length]).toEqual([0, 0])
  })

  it('are refused at the last moment, when the switch changes while the judges think', async () => {
    const world = new DeskWorld()
    world.listed = ['CoinA']
    world.desk.start()
    await world.scan()
    expect(world.asked).toHaveLength(1)
    world.desk.setLaunchpad('pump-fun', 'off')
    const { answer } = await import('./properties/deskWorld.ts')
    await world.reply([answer('claude', 0.9), answer('grok', 0.9)])
    expect(world.desk.positions).toEqual([])
  })

  it('never reach the balance when only being tested, but are shown and followed', async () => {
    const settings = settingsWith('test')
    const coin = candidate({ mcapUsd: 5e6 })
    const [row] = rankCoins([coin], settings, nothing, NOON)
    expect(row).toMatchObject({ isTest: true })
    expect(whyHidden(coin, settings)).toBeNull()
    expect(whyNotBuyable(coin, settings)).toBe('its launchpad is only being tested')
    const world = new DeskWorld()
    world.desk.updateSettings({ ...world.desk.settings, launchpads: { 'pump-fun': 'test' } })
    await world.offerOne()
    expect(world.desk.positions).toEqual([])
  })

  it('keep their stops when a launchpad is switched off after buying', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.desk.setLaunchpad('pump-fun', 'off')
    expect(world.desk.positions).toHaveLength(1)
    world.prices.set('CoinA', 0.8)
    await world.tick()
    expect(world.store.trades()[0]!.exitReason).toBe('stop')
  })
})

describe('the switches', () => {
  it('survive a restart', () => {
    const world = new DeskWorld()
    world.desk.setLaunchpad('letsbonk', 'full')
    world.crash()
    expect(world.desk.settings.launchpads).toMatchObject({ letsbonk: 'full', 'pump-fun': 'full' })
  })
  it('note a new launchpad once, and save every change with its time', () => {
    const world = new DeskWorld()
    const saved = vi.spyOn(world.store, 'saveSwitch')
    for (const access of ['off', 'off', 'test', 'full', 'full'] as const)
      world.desk.setLaunchpad('new:brand.new', access)
    expect(saved.mock.calls.map(([{ was, access }]) => `${was} ${access}`)).toEqual([
      'off off',
      'off test',
      'test full',
    ])
  })
  it('cannot be reached by an agent, whatever it answers', () =>
    holds(fc.dictionary(fc.string(), fc.anything()), (reply) => {
      const hostile = { ...reply, launchpads: { heaven: 'full' }, minMcapUsd: 1 }
      const changes = allowedChanges(DEFAULT_SETTINGS, hostile)
      expect(changes).not.toHaveProperty('launchpads')
      expect(changes.minMcapUsd ?? MIN_MCAP_USD).toBeGreaterThanOrEqual(MIN_MCAP_USD)
      expect(allowedPlan({ launchpad: 'heaven' }, ['pump.fun']).launchpad).toBeNull()
    }))
  it('list every launchpad from oldest to newest, unknown dates last, new ones off', () => {
    const met = candidate({ launchpadId: idForLabel('brand.new') })
    const rows = launchpadRows([met, candidate()], [], DEFAULT_SETTINGS)
    const dated = rows.flatMap(({ firstRelease }) => firstRelease ?? [])
    expect(dated).toEqual(dated.toSorted())
    expect(rows.findIndex(({ firstRelease }) => firstRelease === null)).toBe(dated.length)
    expect(rows.find(({ id }) => id === 'new:brand.new')).toMatchObject({
      access: 'off',
      coinsNow: 1,
    })
    expect(rows.filter(({ access }) => access === 'full').map(({ id }) => id)).toEqual([
      'pump-fun',
      'bags',
      'stonkfun',
    ])
  })
})

describe('the feed around $1M', () => {
  it('lets a coin join a little above the minimum and keeps it until it falls under', () => {
    const settings = settingsWith('full')
    const at = (mcapUsd: number, shown: string[]) =>
      rankCoins(
        [candidate({ mcapUsd })],
        settings,
        { ...nothing, shown: new Set(shown) },
        NOON,
      ).filter(({ status }) => status !== 'small').length
    const { mint } = candidate()
    expect([at(1.02e6, []), at(1.06e6, []), at(1.02e6, [mint]), at(0.99e6, [mint])]).toEqual([
      0, 1, 1, 0,
    ])
  })
  it('puts every size in one group, and none under the minimum', () => {
    expect(
      [19999, 20000, 100000, 500000, 0.9e6, 1e6, 3e6, 10e6, 50e6, 9e9].map(capGroupOf),
    ).toEqual([
      null,
      '20k-100k',
      '100k-500k',
      '500k-1m',
      '500k-1m',
      '1-3',
      '3-10',
      '10-50',
      '50+',
      '50+',
    ])
  })
})

describe('what the coin itself takes from every transfer', () => {
  const settings = settingsWith('full')
  it('counts twice in the cost, and keeps out a coin that costs over 3%', () => {
    const plain = candidate()
    const at = (transferFeePct: number | null) => candidate({ transferFeePct })
    const added = (transferFeePct: number) =>
      aboutCostPct(at(transferFeePct), 10, settings)! - aboutCostPct(plain, 10, settings)!
    expect([added(0), added(1)].map((pct) => Number(pct.toFixed(9)))).toEqual([0, 2])
    expect(aboutCostPct(at(null), 10, settings)).toBeNull()
    expect(factCheck(at(null), settings, NOON)).toMatchObject({ check: 'transfer-fee' })
    expect(rankCoins([at(1.5)], settings, nothing, NOON)).toHaveLength(1)
    expect(rankCoins([at(1.6)], settings, nothing, NOON)).toEqual([])
    expect(factCheck(at(1.6), settings, NOON)).toMatchObject({ check: 'transfer-fee' })
  })
  it('is added to the quoted cost before anything is bought', async () => {
    const world = new DeskWorld()
    world.facts = { transferFeePct: 1.2 }
    await world.offerOne()
    expect(world.desk.positions).toEqual([])
    expect(world.store.decisions().at(-1)!.reason).toMatch(/costs 3\.4%, more than the 3% limit/)
    const cheap = new DeskWorld()
    cheap.facts = { transferFeePct: 0.5 }
    await cheap.offerOne()
    expect(cheap.desk.positions[0]!.roundTripPct).toBe(2)
  })
})

describe('the size day trading looks at first', () => {
  it('goes above an otherwise equal larger coin', () => {
    const coins = [12e6, 9e6].map((mcapUsd) => candidate({ mint: String(mcapUsd), mcapUsd }))
    const settings = settingsWith('full')
    const [small, large] = coins
      .toReversed()
      .map((coin) => rankCoins([coin], settings, nothing, NOON)[0]!.priority)
    expect(small).toBeGreaterThan(large!)
  })
})

const BLANK = '6n4ev4EuFt4E782kJm4kg4D1ENVJmPCzwSA9WiqaGrHh'
const OTHER = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

describe('Origins', () => {
  const setup = (launchpadId: string | null) => {
    const clock = { now: NOON }
    const store = new Store(':memory:')
    const confirm = vi.fn(async () => ({
      launchpadId,
      status: launchpadId ? ('confirmed' as const) : ('unknown' as const),
      evidence: '',
      transferFeeBps: 100,
    }))
    const readFees = vi.fn(async (mints: string[]) => new Map(mints.map((mint) => [mint, 100])))
    const origins = new Origins({ store, confirm, readFees, now: () => clock.now })
    /** Fees come first, in one question for all coins. Where a coin was made is asked after. */
    const askBoth = async () => {
      await origins.work()
      clock.now += 12_000
      await origins.work()
    }
    return { clock, store, confirm, readFees, origins, askBoth }
  }
  const blank = candidate({ mint: BLANK, launchpad: null, launchpadId: null })

  it('keeps a coin out until its origin is confirmed, then remembers it', async () => {
    const { origins, confirm, clock, askBoth } = setup('pump-fun')
    expect(origins.fill([blank])[0]!.launchpadId).toBeNull()
    await askBoth()
    expect(origins.fill([blank])[0]).toMatchObject({ launchpadId: 'pump-fun', transferFeePct: 1 })
    clock.now += 60_000
    await origins.work()
    expect(confirm).toHaveBeenCalledTimes(1)
  })
  it('stays unknown when it cannot be confirmed, and asks again a day later', async () => {
    const { origins, confirm, clock, askBoth } = setup(null)
    origins.fill([blank])
    await askBoth()
    expect(origins.fill([blank])[0]!.launchpadId).toBeNull()
    clock.now += 25 * 60 * 60_000
    origins.fill([blank])
    await askBoth()
    expect(confirm).toHaveBeenCalledTimes(2)
  })
  it('keeps what Solana confirmed when Jupiter gives another label', async () => {
    const { origins, askBoth } = setup('bags')
    origins.fill([blank])
    await askBoth()
    expect(origins.fill([{ ...blank, launchpadId: 'met-dbc' }])[0]!.launchpadId).toBe('bags')
  })
  it('reads the fee again after a day, because it can be raised', async () => {
    const { origins, readFees, clock } = setup('bags')
    const labelled = { ...blank, launchpadId: 'bags' }
    origins.fill([labelled])
    await origins.work()
    expect(origins.fill([labelled])[0]!.transferFeePct).toBe(1)
    readFees.mockImplementation(async (mints) => new Map(mints.map((mint) => [mint, 300])))
    clock.now += 25 * 60 * 60_000
    origins.fill([labelled])
    await origins.work()
    expect(origins.fill([labelled])[0]!.transferFeePct).toBe(3)
  })
  it('finds the one coin Solana refuses, and still reads the fees of the others', async () => {
    const { origins, readFees, clock } = setup('bags')
    const read = readFees.getMockImplementation()!
    readFees.mockImplementation((mints) =>
      mints.includes(BLANK) ? Promise.reject(new Error('Invalid param')) : read(mints),
    )
    const coins = [blank, { ...blank, mint: OTHER }, { ...blank, mint: 'not an address' }]
    for (const turn of [1, 2, 3]) {
      origins.fill(coins)
      await origins.work().catch(() => undefined)
      clock.now = NOON + turn * 12_000
    }
    expect(origins.fill(coins).map(({ transferFeePct }) => transferFeePct)).toEqual([null, 1, null])
    expect(readFees.mock.calls.flat(2)).not.toContain('not an address')
  })
  it('asks slowly, and only about coins that are large enough', async () => {
    const { origins, confirm, readFees, askBoth } = setup('pump-fun')
    origins.fill([blank, { ...blank, mint: OTHER }, { ...blank, mint: 'Small', mcapUsd: 9e5 }])
    expect(origins.waiting).toBe(2)
    await askBoth()
    await origins.work()
    expect(readFees.mock.calls).toEqual([[[BLANK, OTHER]]])
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('coins that are worth $1M about an hour after they are made', () => {
  const MIN = 60_000
  const setup = (peak: number | null = 5e5) => {
    const clock = { now: NOON }
    const store = new Store(':memory:')
    const peakUsd = vi.fn<(coin: Candidate) => Promise<number | null>>(async () => peak)
    const rises = new EarlyRises({ store, peakUsd, now: () => clock.now })
    const seen = (ageMinutes: number | null, mcapUsd = 5e6, mint = BLANK) =>
      rises.fill([candidate({ mint, ageMinutes, mcapUsd, fetchedAt: clock.now })])[0]!.earlyRise
    /** Two lists, a minute apart, that say the same. */
    const seenTwice = (...facts: Parameters<typeof seen>) => {
      seen(...facts)
      clock.now += MIN
      return seen(...facts)
    }
    return { clock, store, peakUsd, rises, seen, seenTwice }
  }
  it('are kept out at once, and for good once a second list says the same', () => {
    const { clock, store, seen } = setup()
    expect(seen(60)).toBe('jumped')
    expect(store.earlyRises().size).toBe(0)
    clock.now += MIN
    expect(seen(61)).toBe('jumped')
    expect(seen(9999, 2e5)).toBe('jumped')
  })
  it('are not taken for one after a single wrong value', () => {
    const { clock, store, seen } = setup()
    expect(seen(30, 5e6)).toBe('jumped')
    clock.now += MIN
    expect(seen(31, 2e5)).toBe('unchecked')
    clock.now += MIN
    expect(seen(32, 5e6)).toBe('jumped')
    expect(store.earlyRises().size).toBe(0)
  })
  it.each([
    [1e6, 'jumped'],
    [999_999, 'fine'],
    [null, 'unchecked'],
  ])('are found later from a peak of %s', async (peak, verdict) => {
    const { seen, seenTwice, rises, peakUsd, clock } = setup(peak)
    // Two looks at nearly the same moment are one reading.
    seen(3 * 60)
    clock.now += 10_000
    seen(3 * 60)
    await rises.work()
    expect(peakUsd).not.toHaveBeenCalled()
    expect(seenTwice(3 * 60)).toBe('unchecked')
    await rises.work()
    expect(seen(3 * 60)).toBe(verdict)
    clock.now += 15_000
    await rises.work()
    expect(peakUsd).toHaveBeenCalledTimes(1)
  })
  it('are not checked again while the earlier answers cannot be read', () => {
    const { seenTwice, rises, store } = setup()
    vi.spyOn(store, 'hasReadHistory', 'get').mockReturnValue(false)
    expect([seenTwice(300), rises.waiting]).toEqual(['unchecked', 0])
  })
  it('cannot be checked when they are too old or their age is not known', () => {
    const { seen, rises } = setup()
    expect([seen(200 * 24 * 60), seen(null), rises.waiting]).toEqual(['old', 'unchecked', 0])
  })
  it('are checked slowly, those large enough to buy first', async () => {
    const { seenTwice, rises, peakUsd } = setup()
    seenTwice(300, 2e5, 'Small')
    seenTwice(300, 5e6, 'Large')
    await rises.work()
    await rises.work()
    expect(peakUsd.mock.calls.map(([{ mint }]) => mint)).toEqual(['Large'])
  })
  it('are not judged, followed or bought while that is not checked, but are shown', async () => {
    const coin = candidate({ earlyRise: 'unchecked' })
    const settings = settingsWith('full')
    expect(whyNotBuyable(coin, settings)).toBe('how fast it rose at first is not checked yet')
    expect(factCheck(coin, settings, NOON)).toMatchObject({ check: 'early-rise' })
    expect(rankCoins([coin], settings, nothing, NOON)).toHaveLength(1)
    const world = new DeskWorld()
    world.facts = { earlyRise: 'unchecked' }
    await world.offerOne()
    expect([world.asked.length, world.desk.positions.length]).toEqual([0, 0])
  })

  /** Candles of five minutes: [minutes after it was made, close]. The coin is worth price × 1M. */
  const peakOf = (candles: [number, number][], leftCurveAfter?: number) => {
    const born = NOON - 600 * MIN
    const coin = candidate({
      ...{ ageMinutes: 600, fetchedAt: NOON, priceUsd: 2, mcapUsd: 2e6 },
      ...(leftCurveAfter === undefined ? {} : { graduatedAt: born + leftCurveAfter * MIN }),
    })
    const list = candles.map(([minutes, close]) => {
      const startedAt = (born + minutes * MIN) / 1000
      return [startedAt, close, close * 9, close, close, 1]
    })
    return earlyPeakUsd(coin, async () => ({ data: { attributes: { ohlcv_list: list } } }))
  }
  it('are measured at the end of each candle in the first 90 minutes', async () => {
    expect(await peakOf([[0, 0.1], [85, 0.8], [90, 7]])).toBeCloseTo(8e5) // prettier-ignore
    expect(await peakOf([[0, 0.1], [85, 1.2]])).toBeCloseTo(1.2e6) // prettier-ignore
  })
  it('count the price at which they left their curve, though not one stray trade', async () => {
    const born = NOON - 600 * MIN
    const facts = { ageMinutes: 600, fetchedAt: NOON, priceUsd: 1, mcapUsd: 1e6 }
    const falling = [[(born + 30 * MIN) / 1000, 1.2, 1.3, 0.7, 0.8, 1]]
    const read = async () => ({ data: { attributes: { ohlcv_list: falling } } })
    const left = candidate({ ...facts, graduatedAt: born + 30 * MIN })
    expect(await earlyPeakUsd(left, read)).toBeCloseTo(1.2e6)
  })
  it('are unknown when the first candles are missing, unless the coin was on its curve', async () => {
    expect(await peakOf([])).toBeNull()
    expect(await peakOf([[200, 0.05]])).toBeNull()
    expect(await peakOf([[60, 0.05]])).toBeNull()
    expect(await peakOf([[200, 0.05]], 60)).toBeNull()
    expect(await peakOf([[60, 0.05]], 60)).toBeCloseTo(5e4)
    expect(await peakOf([[200, 0.05]], 200)).toBeCloseTo(5e4)
    expect(await peakOf([[200, 3]], 200)).toBeNull()
  })
})

describe('coins under $1M', () => {
  const settings = settingsWith('full')
  const rank = (facts: Partial<Candidate>[]) =>
    rankCoins(
      facts.map((fact, index) => candidate({ mint: `M${index}`, ...fact })),
      settings,
      nothing,
      NOON,
    )
  it('displays the new floor without making it eligible for a regular trade', () => {
    expect(rank([{ mcapUsd: 20000 }]).map((row) => [row.status, row.wantedBy])).toEqual([
      ['small', []],
    ])
  })
  it('are listed below every other coin, whatever their quality', () => {
    const rows = rank([{ mcapUsd: 9e5 }, { organicScore: 0, holderCount: 1 }, { mcapUsd: 2e5 }])
    expect(rows.map(({ coin, status }) => [coin.mint, status === 'small'])).toEqual([
      ['M1', false],
      ['M0', true],
      ['M2', true],
    ])
  })
  it.each<[string, Partial<Candidate>]>([
    ['tiny', { mcapUsd: 19_999 }],
    ['hard to sell', { liquidityUsd: 14_999 }],
    ['still being made', { mintAuthorityDisabled: false }],
    ['easy to freeze', { freezeAuthorityDisabled: false }],
    ['owned by a few', { topHoldersPct: 60 }],
    ['too quick at first', { earlyRise: 'jumped' }],
    ['from a launchpad that is off', { launchpadId: 'heaven' }],
  ])('are not even shown when %s', (_why, facts) =>
    expect(rank([{ mcapUsd: 5e5, ...facts }])).toEqual([]),
  )
})

describe('PriceLog', () => {
  it('writes each coin once a minute, and keeps following one that left or crashed', async () => {
    const clock = { now: NOON }
    const lists = { coins: [candidate({ mint: 'Stays' }), candidate({ mint: 'Falls' })] }
    const saved: string[] = []
    const lookUp = vi.fn(async (mints: string[]) =>
      mints.map((mint) => candidate({ mint, mcapUsd: 20_000, fetchedAt: clock.now })),
    )
    const log = new PriceLog({
      store: {
        savePrice: ({ mint, mcapUsd }) => void saved.push(`${mint} ${mcapUsd}`),
        health: { isUp: true, waiting: 0, issues: 0, problem: null },
        coinsSeenSince: async () => new Map(),
      },
      settings: () => DEFAULT_SETTINGS,
      coins: async () => lists.coins.map((coin) => ({ ...coin, fetchedAt: clock.now })),
      lookUp,
      now: () => clock.now,
    })
    await log.work()
    await log.work()
    expect(saved).toEqual(['Stays 5000000', 'Falls 5000000'])
    lists.coins = [candidate({ mint: 'Stays' }), candidate({ mint: 'Hidden', launchpadId: null })]
    clock.now += 60_000
    await log.work()
    expect(lookUp).toHaveBeenCalledWith(['Falls'])
    expect(saved.slice(2)).toEqual(['Stays 5000000', 'Falls 20000'])
  })
  it('keeps the coins it does have when the others cannot be looked up, and asks for those again', async () => {
    const clock = { now: NOON }
    const saved: string[] = []
    const lookUp = vi
      .fn(async (mints: string[]) => mints.map((mint) => candidate({ mint, fetchedAt: clock.now })))
      .mockRejectedValueOnce(new Error('HTTP 429'))
    const log = new PriceLog({
      store: {
        savePrice: ({ mint }) => void saved.push(mint),
        health: { isUp: true, waiting: 0, issues: 0, problem: null },
        coinsSeenSince: async () => new Map([['Gone', NOON]]),
      },
      settings: () => DEFAULT_SETTINGS,
      coins: async () => [candidate({ mint: 'Here', fetchedAt: clock.now })],
      lookUp,
      now: () => clock.now,
    })
    await expect(log.work()).rejects.toThrow(/429/)
    clock.now += 60_000
    await log.work()
    expect(saved).toEqual(['Here', 'Here', 'Gone'])
  })
  it('goes on after a restart, and gives every coin that left its turn', async () => {
    const clock = { now: NOON }
    const left = Array.from({ length: 200 }, (_, index) => `Gone${index}`)
    const lookUp = vi.fn(async (mints: string[]) => mints.map((mint) => candidate({ mint })))
    const log = new PriceLog({
      store: {
        savePrice: () => {},
        health: { isUp: true, waiting: 0, issues: 0, problem: null },
        coinsSeenSince: async () => new Map(left.map((mint, index) => [mint, NOON - index])),
      },
      settings: () => DEFAULT_SETTINGS,
      coins: async () => [],
      lookUp,
      now: () => clock.now,
    })
    for (const minute of [1, 2, 3]) {
      await log.work()
      clock.now = NOON + minute * 60_000
    }
    expect(new Set(lookUp.mock.calls.flatMap(([mints]) => mints)).size).toBe(200)
  })
})
