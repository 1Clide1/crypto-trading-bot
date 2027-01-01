import { LAUNCHPADS } from '../shared/launchpads.ts'
import { whyNotBuyable } from '../shared/coinRules.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Candidate, PriceTick, Window } from '../shared/types.ts'
import { UsageTracker } from './agents/usage.ts'
import { Desk } from './desk.ts'
import { engine } from './engine/index.ts'
import type { CandleBar } from './engine/candles.ts'
import { judge, looksAhead, randomFrom } from './engine/lab.ts'
import type { LabStrategy, Series } from './engine/lab.ts'
import { PriceGuard } from './engine/priceGuard.ts'
import { Store } from './store.ts'
import { Terminal } from './terminal.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const FIRST_COIN = 'Rehearsal1'

/** An answer that comes back at once, where the desk waits for one. */
const soon = <Value>(value: Value): Promise<Value> => Promise.resolve(value)

const windowOf = (priceChangePct: number, bought: number, sold: number): Window => ({
  ...{ priceChangePct, buyVolumeUsd: bought, sellVolumeUsd: sold },
  ...{ buys: 200, sells: 90, traders: 180, holderChangePct: 1 },
})
/** A made-up coin that breaks no rule and rises the way Scalp likes. */
const coinNamed = (mint: string, priceUsd = 1, now = 0): Candidate => ({
  ...{ mint, symbol: mint, name: mint, icon: null, pairAddress: null, priceUsd },
  ...{ mcapUsd: 5e6, liquidityUsd: 5e5, holderCount: 9_000, ageMinutes: 90 * 24 * 60 },
  ...{ m5: windowOf(6, 9_000, 3_000), h1: windowOf(4, 60_000, 40_000) },
  ...{ h6: windowOf(9, 300_000, 250_000), h24: windowOf(14, 900_000, 800_000) },
  ...{ organicScore: 85, topHoldersPct: 18, devPct: 1, insiderWallets: null, bundledPct: 2 },
  ...{ launchpad: 'pump.fun', launchpadId: 'pump-fun', transferFeePct: 0, earlyRise: 'fine' },
  ...{ mintAuthorityDisabled: true, freezeAuthorityDisabled: true, lpLockedPct: 100 },
  ...{ rugRisks: [], fetchedAt: now },
})

/**
 * The real desk with the real engine and rules, on a made-up market with a memory of its own. It
 * knows nothing of the real database, wallet or models, so nothing in here can become a result.
 */
class Rehearsal {
  now = Date.now()
  /** null: the source has no price for it. */
  priceUsd: number | null = 1
  coin = FIRST_COIN
  store = new Store(':memory:')
  #guard = new PriceGuard()
  desk: Desk
  constructor() {
    this.desk = this.#open()
  }
  #open(): Desk {
    const usage = new UsageTracker(this.store)
    usage.setConfigured('claude', true)
    const coin = () => coinNamed(this.coin, this.priceUsd ?? 1, this.now)
    return new Desk({
      ...{
        guard: this.#guard,
        store: this.store,
        usage,
        now: () => this.now,
        costPct: () => soon(1),
      },
      engine: {
        ...engine,
        fetchUniverse: () => soon([coin()]),
        enrich: (known) => soon(known),
        fetchPrices: (mints) => soon(this.#prices(mints)),
      },
      coins: { byMint: () => soon([coin()]) },
      judges: {
        judge: () =>
          soon({
            answers: [
              {
                ...{ provider: 'claude' as const, seat: 'Momentum', model: 'made-up', note: '' },
                ...{ pUpFirst: 0.8, pMoveAlreadySpent: 0.1, pManipulated: 0.1, latencyMs: 1 },
                ...{ bestStrategy: 'scalp' as const, tokens: 0 },
              },
            ],
            failures: [],
          }),
        tune: () => soon(null),
        steer: () => soon(null),
        chooseStrategy: () => soon(null),
        prepare: () => {},
        activity: [],
      },
      terminal: new Terminal({
        ...{ rows: () => [], coin: () => soon(null), bars: () => soon([]), onChange: () => {} },
        ...{ mayAct: () => false, gestureMs: 0 },
      }),
      // The bot only trades what a model chose, and here a model chose this coin.
      tryouts: {
        ...{ note: () => {}, onPrices: () => {}, clear: () => {}, wasPicked: () => true },
        ...{ mints: [], record: [], targets: [] },
        origins: { launchpads: [], bundles: [], listings: [], newListings: [] },
      },
    })
  }
  #prices(mints: string[]): PriceTick[] {
    const { priceUsd, now } = this
    if (priceUsd === null) return []
    return mints.map((mint) => ({ mint, priceUsd, liquidityUsd: 5e5, at: now }))
  }
  async buy() {
    this.desk.start()
    await this.desk.scan()
    if (this.desk.positions.length !== 1)
      throw new Error(
        `The made-up coin was not bought: ${this.store.decisions().at(-1)?.reason ?? 'the bot did not want it'}`,
      )
  }
  async price(priceUsd: number | null, afterMs = 3_000) {
    this.priceUsd = priceUsd
    this.now += afterMs
    await this.desk.priceTick()
  }
  restart() {
    this.desk.abandon()
    this.desk = this.#open()
  }
  /** Ends its clocks. Without this they would go on after the check. */
  end() {
    this.desk.shutdown()
  }
}

/** Runs one scene on a market of its own, and always closes it. */
async function scene(play: (own: Rehearsal) => Promise<string>): Promise<string> {
  const own = new Rehearsal()
  try {
    return await play(own)
  } finally {
    own.end()
  }
}
const money = (usd: number) => `${usd < 0 ? '-' : '+'}$${Math.abs(usd).toFixed(2)}`
function expect(isRight: boolean, problem: string) {
  if (!isRight) throw new Error(problem)
}

/** From the buy to the last slice, and every cent of it in the balance. */
export const tradeFromBuyToSale = () =>
  scene(async (own) => {
    await own.buy()
    const startUsd = own.desk.pool.startUsd
    await own.price(1.09)
    expect(own.desk.positions[0]?.takeProfitsHit === 1, 'The first target did not sell a slice.')
    await own.price(1.17)
    const [trade] = own.store.trades()
    expect(!!trade && !own.desk.positions.length, 'The last target did not close the trade.')
    expect(trade!.pnlUsd > 0, 'A trade that sold higher did not make money.')
    const isBalanced = Math.abs(own.desk.pool.cashUsd - startUsd - trade!.pnlUsd) < 1e-6
    expect(isBalanced, 'The balance is not what it was plus the result.')
    return `Bought, sold in slices, ${money(trade!.pnlUsd)}, and the balance adds up.`
  })

export const stopThatSells = () =>
  scene(async (own) => {
    await own.buy()
    await own.price(0.9)
    const [trade] = own.store.trades()
    expect(trade?.exitReason === 'stop', 'A fall of 10% did not reach the stop.')
    expect(trade!.pnlUsd < 0, 'A stop below the price it paid did not lose money.')
    return `Sold everything at the stop, ${money(trade!.pnlUsd)}.`
  })

export const strategyThatFails = () =>
  scene(async (own) => {
    const first = own.desk.pool.strategy
    const lose = async (left: number): Promise<number> => {
      if (!left || own.desk.pool.strategy !== first) return left
      // A day between them, so that the daily limit does not end it first.
      own.now += DAY
      own.coin = `Rehearsal${left}`
      await own.price(1)
      await own.desk.scan()
      await own.price(0.9)
      await new Promise((resolve) => setImmediate(resolve))
      return lose(left - 1)
    }
    own.desk.start()
    await lose(14)
    const trades = own.store.trades().length
    expect(own.desk.pool.strategy !== first, `${first} stayed after losing ${trades} times.`)
    const change = own.store.strategySwitches().at(-1)
    return `${first} was replaced by ${own.desk.pool.strategy} after ${trades} losses. ${change?.reason ?? ''}`
  })

export const restartWithAnOpenTrade = () =>
  scene(async (own) => {
    await own.buy()
    const before = own.desk.positions[0]!
    own.restart()
    const after = own.desk.positions[0]
    expect(after?.id === before.id, 'The open trade was gone after a restart.')
    await own.price(0.9)
    expect(own.store.trades()[0]?.exitReason === 'stop', 'Its stop no longer worked.')
    return 'The open trade was still there after a restart, with its stop.'
  })

export const timeWithoutPrices = () =>
  scene(async (own) => {
    await own.buy()
    for (const seconds of [20, 20, 20, 20, 20]) await own.price(null, seconds * 1_000)
    expect(own.desk.positions.length === 1, 'It was sold at a price nobody knew.')
    await own.price(0.9)
    expect(own.store.trades().length === 1, 'The stop did not work once prices were back.')
    return 'Nothing was sold without a price, and the stop worked as soon as there was one.'
  })

export function launchpadSwitches(): string {
  for (const { id, name } of LAUNCHPADS) {
    const coin = { ...coinNamed(FIRST_COIN), launchpadId: id, launchpad: name }
    const refused = (access: 'off' | 'test' | 'full') =>
      whyNotBuyable(coin, {
        ...DEFAULT_SETTINGS,
        launchpads: { ...DEFAULT_SETTINGS.launchpads, [id]: access },
      }) !== null
    expect(refused('off') && refused('test'), `A coin of ${name} could be bought while it is off.`)
    expect(!refused('full'), `A coin of ${name} could not be bought although it is on.`)
  }
  return `All ${LAUNCHPADS.length} switches do what they say.`
}

const STEP = 5 * MINUTE
/** Prices that go nowhere on average. A planted edge lifts them after three falls in a row. */
function madeUpPrices(seed: number, edgePct: number): Series[] {
  const random = randomFrom(seed)
  return Array.from({ length: 30 }, (_, coin) => {
    const state = { price: 1, falls: 0, lift: 0 }
    const bars = Array.from({ length: 300 }, (_bar, index): CandleBar => {
      const move = (random() - 0.5) * 0.03 + (state.lift > 0 ? edgePct / 100 : 0)
      state.lift = Math.max(0, state.lift - 1)
      const [open, close] = [state.price, state.price * (1 + move)]
      state.price = close
      state.falls = close < open ? state.falls + 1 : 0
      if (state.falls === 3) state.lift = 10
      const [high, low] = [Math.max(open, close) * 1.002, Math.min(open, close) * 0.998]
      // The coins are traded on different days, because one good day proves nothing.
      return {
        t: (coin % 15) * 24 * 60 * MINUTE + index * STEP,
        o: open,
        h: high,
        l: low,
        c: close,
        v: 1,
      }
    })
    return { mint: `Coin${coin}`, bars }
  })
}
const isFall = (bar: CandleBar | undefined) => bar !== undefined && bar.c < bar.o
const EXIT: LabStrategy['exit'] = {
  ...{ stopPct: 8, takeProfits: [{ atPct: 10, sellFraction: 1 }], trail: null, maxHoldMinutes: 60 },
}
const AFTER_FALLS: LabStrategy = {
  name: 'After three falls',
  exit: EXIT,
  wants: (bars, index) =>
    [0, 1, 2].every((back) => isFall(bars[index - back])) && !isFall(bars[index - 3]),
}
const CHEAT: LabStrategy = {
  name: 'Knows the future',
  exit: EXIT,
  wants: (bars, index) => (bars[index + 3]?.c ?? 0) > bars[index]!.c * 1.02,
}
/** What the backtests and the blind test decide with, on prices where the right answer is known. */
export function testsThatDecide(): string {
  const costs = { costPct: 1.6, isOnce: false }
  const planted = judge(AFTER_FALLS, madeUpPrices(1, 1), costs, 50)
  expect(planted.hasPassed, `An edge that was planted was not found: ${planted.why}`)
  const nothing = judge(AFTER_FALLS, madeUpPrices(2, 0), costs, 50)
  expect(!nothing.hasPassed, 'It found an edge in prices that go nowhere.')
  expect(looksAhead(CHEAT, madeUpPrices(3, 0)), 'A strategy that knows the future was not caught.')
  return 'Found a planted edge, none in random prices, and caught a strategy that looks ahead.'
}
