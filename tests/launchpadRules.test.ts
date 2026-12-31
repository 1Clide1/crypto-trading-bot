import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MIN_MCAP_USD, capGroupOf, whyHidden, whyNotBuyable } from '../shared/coinRules.ts'
import { idForLabel } from '../shared/launchpads.ts'
import { allowedChanges, allowedPlan } from '../server/agents/tuning.ts'
import { funnel, factCheck } from '../server/engine/funnel.ts'
import { aboutCostPct } from '../server/engine/fills.ts'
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
    expect(rankCoins([coin], loose, nothing, NOON)).toEqual([])

    const tryouts = new Tryouts({
      engine,
      store: new Store(':memory:'),
      settings: () => loose,
      bundledPct: async () => 0,
    })
    const listed = { status: 'ready' as const, isTest: false, priority: 90, why: '' }
    tryouts.note([{ coin, wantedBy: ['scalp'], ...listed }])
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
      'stonkfun',
      'bags',
    ])
  })
})

describe('the feed around $1M', () => {
  it('lets a coin join a little above the minimum and keeps it until it falls under', () => {
    const settings = settingsWith('full')
    const at = (mcapUsd: number, shown: string[]) =>
      rankCoins([candidate({ mcapUsd })], settings, { ...nothing, shown: new Set(shown) }, NOON)
        .length
    const { mint } = candidate()
    expect([at(1.02e6, []), at(1.06e6, []), at(1.02e6, [mint]), at(0.99e6, [mint])]).toEqual([
      0, 1, 1, 0,
    ])
  })
  it('puts every size in one group, and none under the minimum', () => {
    expect([0.9e6, 1e6, 3e6, 10e6, 50e6, 9e9].map(capGroupOf)).toEqual([
      null,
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
  const blank = candidate({ mint: 'Blankpump', launchpad: null, launchpadId: null })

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
  it('asks slowly, and only about coins that are large enough', async () => {
    const { origins, confirm, readFees, askBoth } = setup('pump-fun')
    origins.fill([blank, { ...blank, mint: 'Other' }, { ...blank, mint: 'Small', mcapUsd: 9e5 }])
    expect(origins.waiting).toBe(2)
    await askBoth()
    await origins.work()
    expect(readFees.mock.calls).toEqual([[['Blankpump', 'Other']]])
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('PriceLog', () => {
  it('writes each coin once a minute, and keeps following one that left or crashed', async () => {
    const clock = { now: NOON }
    const lists = { coins: [candidate({ mint: 'Stays' }), candidate({ mint: 'Falls' })] }
    const saved: string[] = []
    const lookUp = vi.fn(async (mints: string[]) =>
      mints.map((mint) => candidate({ mint, mcapUsd: 20_000 })),
    )
    const log = new PriceLog({
      store: {
        savePrice: ({ mint, mcapUsd }) => void saved.push(`${mint} ${mcapUsd}`),
        health: { isUp: true, waiting: 0, issues: 0, problem: null },
        coinsSeenSince: async () => new Map(),
      },
      settings: () => DEFAULT_SETTINGS,
      coins: async () => lists.coins,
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
      .fn(async (mints: string[]) => mints.map((mint) => candidate({ mint })))
      .mockRejectedValueOnce(new Error('HTTP 429'))
    const log = new PriceLog({
      store: {
        savePrice: ({ mint }) => void saved.push(mint),
        health: { isUp: true, waiting: 0, issues: 0, problem: null },
        coinsSeenSince: async () => new Map([['Gone', NOON]]),
      },
      settings: () => DEFAULT_SETTINGS,
      coins: async () => [candidate({ mint: 'Here' })],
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
