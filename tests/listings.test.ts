import { describe, expect, it, vi } from 'vitest'
import { exchangesOf, knownCoins } from '../server/engine/listings.ts'
import { priorityOf } from '../server/engine/priority.ts'
import { Listings } from '../server/listings.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { CoinListings } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const HOUR = 60 * 60_000

describe('what CoinGecko says', () => {
  it('finds coins by their address, never by their name', async () => {
    const known = await knownCoins(async () => [
      { id: 'real', symbol: 'max', platforms: { solana: 'MintReal' } },
      { id: 'other', symbol: 'max', platforms: { ethereum: '0xMintReal', solana: '' } },
      null,
    ])
    expect([...known]).toEqual([['MintReal', 'real']])
  })
  it('counts each exchange once, and no pool that anyone can open', async () => {
    const market = (identifier: string) => ({ market: { identifier } })
    const tickers = ['gdax', 'kraken', 'kraken', 'raydium2', 'orca', 'constructor', 'unheard-of']
    expect(await exchangesOf('max', async () => ({ tickers: tickers.map(market) }))).toEqual([
      'Coinbase',
      'Kraken',
    ])
  })
  it('throws when it gives no answer, instead of calling a coin unlisted', async () => {
    await expect(exchangesOf('max', async () => ({ status: 'busy' }))).rejects.toThrow()
    await expect(knownCoins(async () => ({ error: 'busy' }))).rejects.toThrow()
  })
})

describe('following listings', () => {
  const setup = (on = ['Kraken']) => {
    const clock = { now: NOON }
    const state = { on }
    const store = new Store(':memory:')
    const exchanges = vi.fn(async () => state.on)
    const listings = new Listings({
      store,
      settings: () => DEFAULT_SETTINGS,
      known: async () => new Map([['Known', 'known']]),
      exchanges,
      now: () => clock.now,
    })
    const coin = candidate({ mint: 'Known' })
    const look = async (hours = 0) => {
      clock.now += hours * HOUR + 20_000
      listings.fill([coin])
      await listings.work()
      return listings.fill([coin])[0]!.listings
    }
    return { clock, state, store, exchanges, listings, coin, look }
  }
  it('does not call a listing new that was there at the first look', async () => {
    const { clock, state, look } = setup()
    // The first question is the list of coins.
    expect(await look()).toBeUndefined()
    expect((await look())!.on).toMatchObject([{ exchange: 'Kraken', isNew: false }])
    state.on = ['Coinbase', 'Kraken']
    const { on } = (await look(6))!
    expect(on).toMatchObject([
      { exchange: 'Coinbase', isNew: true },
      { exchange: 'Kraken', isNew: false },
    ])
    expect(on[0]!.firstSeenAt).toBeGreaterThan(on[1]!.firstSeenAt)
    state.on = ['Kraken']
    expect((await look(6))!.on).toMatchObject([
      { exchange: 'Kraken', goneAt: null },
      { exchange: 'Coinbase', goneAt: clock.now },
    ])
  })
  it('keeps a coin unknown that the source does not know, or could not check', async () => {
    const { listings, look, exchanges, store } = setup()
    const other = candidate({ mint: 'Unknown' })
    await look()
    listings.fill([other])
    exchanges.mockRejectedValueOnce(new Error('busy'))
    await expect(look()).rejects.toThrow('busy')
    expect(store.listings().size).toBe(0)
    expect(listings.fill([other])[0]).not.toHaveProperty('listings')
  })
  it('asks again only after six hours', async () => {
    const { exchanges, look } = setup()
    await look()
    await look()
    await look(1)
    expect(exchanges).toHaveBeenCalledTimes(1)
    await look(6)
    expect(exchanges).toHaveBeenCalledTimes(2)
  })
})

describe('the place in the feed', () => {
  const on = (count: number): CoinListings => ({
    ...{ mint: 'M', symbol: 'M', checkedAt: NOON },
    on: Array.from({ length: count }, (_, index) => ({
      exchange: String(index),
      firstSeenAt: NOON,
      goneAt: null,
      isNew: false,
    })),
  })
  const priority = (listings?: CoinListings) =>
    priorityOf({
      candidate: candidate(listings ? { listings } : {}),
      score: { total: 50, parts: [] },
      signals: [],
    })
  it('is higher for a coin on more exchanges, up to a limit', () => {
    const [none, one, five, twenty] = [0, 1, 5, 20].map((count) => priority(on(count)))
    expect(one).toBeGreaterThan(none!)
    expect(five).toBeGreaterThan(one!)
    expect(twenty).toBe(five)
    expect(priority()).toBe(none)
    const gone = { ...on(5), on: on(5).on.map((listing) => ({ ...listing, goneAt: NOON })) }
    expect(priority(gone)).toBe(none)
  })
})
