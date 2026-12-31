import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { CONFIRMATION, LiveBroker } from '../../server/live/broker.ts'
import { SOL } from '../../server/live/jupiter.ts'
import type { SwapService } from '../../server/live/jupiter.ts'
import type { TradingWallet } from '../../server/live/wallet.ts'
import { Store } from '../../server/store.ts'
import type { Position } from '../../shared/types.ts'
import { between, holds } from './check.ts'

const LIMITS = { strategy: 'pullback' as const, tradeUsd: 10, maxLossUsd: 25 }
const SOL_USD = 100
const START_LAMPORTS = 1e9
const COINS = ['A', 'B', 'C', 'D', 'E'] as const
/** A coin the user already had before the app was used. */
const SAVED = { mint: 'E', amount: 500n }

/**
 * ok: goes through. refused: nothing happens. unclear: reported as failed, but it went through.
 * slow: reported as failed, and goes through half a minute later.
 */
type Outcome = 'ok' | 'refused' | 'unclear' | 'slow'

/** A pretend exchange and wallet. The wallet pays only what it has, like the real chain. */
class LiveWorld {
  now = 1_000_000
  lamports = START_LAMPORTS
  owned = new Map<string, bigint>([[SAVED.mint, SAVED.amount]])
  price = new Map<string, number>(COINS.map((mint) => [mint, 1_000]))
  openPaper = new Set<string>()
  next: Outcome[] = []
  swaps: { from: string; to: string }[] = []
  store = new Store(':memory:')
  #orders: (() => { spent: bigint; received: bigint })[] = []
  #landing: { at: number; run: () => void }[] = []
  live: LiveBroker

  constructor() {
    this.live = this.#open()
  }
  #worth(from: string, to: string, amount: bigint): bigint {
    if (from === SOL && !this.price.has(to)) return (amount * BigInt(SOL_USD)) / 1_000n
    return BigInt(
      Math.floor(
        from === SOL
          ? Number(amount) / this.price.get(to)!
          : Number(amount) * this.price.get(from)!,
      ),
    )
  }
  #service: SwapService = {
    order: async (from, to, amount) => {
      const outAmount = this.#worth(from, to, amount)
      if (amount <= 0n || outAmount <= 0n) throw new Error('No price for this swap.')
      this.#orders.push(() => {
        const held = from === SOL ? BigInt(this.lamports) : (this.owned.get(from) ?? 0n)
        if (held < amount) throw new Error('Not enough in the wallet.')
        this.swaps.push({ from, to })
        const [paid, got] =
          from === SOL ? [Number(amount), outAmount] : [-Number(outAmount), -amount]
        this.lamports -= paid
        const mint = from === SOL ? to : from
        this.owned.set(mint, (this.owned.get(mint) ?? 0n) + got)
        return { spent: amount, received: outAmount }
      })
      const requestId = String(this.#orders.length - 1)
      return { inAmount: amount, outAmount, requestId, transaction: 'tx', problem: null }
    },
    execute: async (_signed, requestId) => {
      const land = this.#orders[Number(requestId)]!
      const outcome = this.next.shift() ?? 'ok'
      if (outcome === 'ok') return { ...land(), signature: 'signature' }
      if (outcome === 'unclear') land()
      if (outcome === 'slow') this.#landing.push({ at: this.now + 30_000, run: land })
      throw new Error('It failed.')
    },
  }
  wallet: TradingWallet = {
    address: 'me',
    sign: async (transaction) => transaction,
    lamports: async () => BigInt(this.lamports),
    tokens: async (mint) => this.owned.get(mint) ?? 0n,
    decimals: async () => 0,
  }
  #open() {
    return new LiveBroker({
      store: this.store,
      service: this.#service,
      openPaperIds: () => [...this.openPaper],
      announce: vi.fn(),
      onChange: vi.fn(),
      mayNotCopy: () => null,
      notProven: () => null,
      now: () => this.now,
      settleMs: 0,
    })
  }
  wait(ms: number) {
    this.now += ms
    const due = this.#landing.filter(({ at }) => at <= this.now)
    this.#landing = this.#landing.filter(({ at }) => at > this.now)
    for (const { run } of due) {
      try {
        run()
      } catch {
        // The chain drops a swap the wallet can no longer pay for.
      }
    }
  }
  async restart() {
    await this.live.settle()
    this.live = this.#open()
    await this.live.connect(this.wallet)
  }
  /** Coins the app bought and still has. */
  bought() {
    return [...this.owned].filter(
      ([mint, amount]) => amount > (mint === SAVED.mint ? SAVED.amount : 0n),
    )
  }
}

const mints = fc.constantFrom(...COINS)
const events = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('buy' as const), mint: mints }) },
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constant('sell' as const),
      fraction: fc.oneof(fc.constantFrom(1 / 3, 0.5, 1), between(0.01, 1)),
      closes: fc.boolean(),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('next' as const),
      outcomes: fc.array(fc.constantFrom<Outcome[]>('ok', 'refused', 'unclear', 'slow'), {
        minLength: 1,
        maxLength: 3,
      }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant('price' as const), times: between(0.001, 3) }),
  },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('wait' as const), ms: fc.nat(60_000) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constantFrom('on' as const, 'off' as const, 'restart' as const),
    }),
  },
)
type Event = typeof events extends fc.Arbitrary<infer One> ? One : never

async function apply(world: LiveWorld, event: Event) {
  const { live, openPaper } = world
  switch (event.do) {
    case 'on':
      if (!live.state.enabled) live.enable(LIMITS, CONFIRMATION)
      return
    case 'off':
      return live.disable()
    case 'restart':
      return world.restart()
    case 'buy': {
      const { mint } = event
      openPaper.add(mint)
      const position = { id: mint, mint, symbol: mint, strategy: 'pullback' } as Position
      return live.paperBought(position, (world.price.get(mint)! * SOL_USD) / 1e9)
    }
    case 'sell': {
      const [id] = openPaper
      if (id === undefined) return
      if (event.closes) openPaper.delete(id)
      return live.paperSold(id, event.fraction, event.closes)
    }
    case 'next':
      world.next = [...event.outcomes]
      return
    case 'price':
      for (const mint of COINS) world.price.set(mint, 1_000 * event.times)
      return
    case 'wait':
      world.wait(event.ms)
      live.reconcile()
      await live.settle()
  }
}

async function finish(world: LiveWorld) {
  world.next = []
  world.openPaper.clear()
  for (const mint of COINS) world.price.set(mint, 1_000)
  // Long enough for every slow swap to land and every failed sale to be repeated.
  const isOver = world.now + 8 * 61_000
  while (world.now < isOver) {
    world.wait(61_000)
    world.live.reconcile()
    await world.live.settle()
  }
}
const play = async (list: Event[], check: (world: LiveWorld) => void) => {
  const world = new LiveWorld()
  await world.live.connect(world.wallet)
  for (const event of [{ do: 'on' as const }, ...list]) {
    await apply(world, event)
    await world.live.settle()
    check(world)
  }
  return world
}
const plays = fc.array(events, { minLength: 1, maxLength: 25, size: 'max' })

describe('real money in every order of events', () => {
  it('never loses more than the limit, even if every open coin is worth nothing', async () => {
    const seen = { swaps: 0 }
    await holds(
      plays,
      async (list) => {
        const world = await play(list, ({ lamports }) => {
          const lostUsd = ((START_LAMPORTS - lamports) / 1e9) * SOL_USD
          expect(lostUsd).toBeLessThanOrEqual(LIMITS.maxLossUsd + 1e-6)
        })
        seen.swaps += world.swaps.length
      },
      150,
    )
    if (!process.env['REPLAY']) expect(seen.swaps).toBeGreaterThan(150)
  })
  it('stops buying in a losing streak before the limit is passed', async () => {
    const seen = { stoppedItself: 0 }
    const streak = fc.array(
      fc.record({
        mint: mints,
        times: fc.oneof(fc.constant(0.001), between(0.001, 1.5)),
        outcomes: fc.array(fc.constantFrom<Outcome[]>('ok', 'ok', 'unclear', 'refused')),
      }),
      { minLength: 3, maxLength: 8, size: 'max' },
    )
    await holds(
      streak,
      async (rounds) => {
        const world = await play(
          rounds.flatMap(({ mint, times, outcomes }): Event[] => [
            { do: 'price', times: 1 },
            { do: 'next', outcomes },
            { do: 'buy', mint },
            { do: 'price', times },
            { do: 'sell', fraction: 1, closes: true },
            { do: 'wait', ms: 11_000 },
          ]),
          ({ lamports }) => {
            const lostUsd = ((START_LAMPORTS - lamports) / 1e9) * SOL_USD
            expect(lostUsd).toBeLessThanOrEqual(LIMITS.maxLossUsd + 1e-6)
          },
        )
        seen.stoppedItself += Number(!world.live.state.enabled)
      },
      100,
    )
    if (!process.env['REPLAY']) expect(seen.stoppedItself).toBeGreaterThan(20)
  })
  it('never sells the user’s own coins, and never swaps one coin for another', () =>
    holds(
      plays,
      async (list) => {
        await play(list, ({ owned, swaps }) => {
          expect(owned.get(SAVED.mint)).toBe(SAVED.amount)
          expect(swaps.every(({ from, to }) => (from === SOL) !== (to === SOL))).toBe(true)
        })
      },
      100,
    ))
  it('always knows about every coin it bought', () =>
    holds(
      plays,
      async (list) => {
        await play(list, (world) => {
          const { buying, holdings } = world.store.liveLedger()
          const known = [...holdings.map(({ mint }) => mint), ...(buying ? [buying.mint] : [])]
          for (const [mint] of world.bought()) expect(known).toContain(mint)
          expect(holdings.length).toBeLessThanOrEqual(1)
        })
      },
      100,
    ))
  it('sells everything it bought once the paper trades are closed', () =>
    holds(
      plays,
      async (list) => {
        const world = await play(list, () => undefined)
        await finish(world)
        expect(world.bought()).toEqual([])
        expect(world.live.state.holdings).toEqual([])
      },
      100,
    ))
  it('records the same result as the wallet, when every swap is clear', () =>
    holds(
      fc.tuple(plays),
      async ([list]) => {
        const world = await play(
          list.filter((event) => event.do !== 'next'),
          () => undefined,
        )
        await finish(world)
        const resultSol = world.store
          .liveLedger()
          .trades.reduce((total, trade) => total + trade.resultSol, 0)
        expect(resultSol).toBeCloseTo((world.lamports - START_LAMPORTS) / 1e9, 6)
      },
      60,
    ))
})
