import { address, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BundlerScans } from '../../server/bundlerScans.ts'
import { scanHoldings, scanLaunch } from '../../server/engine/bundlers.ts'
import type { BundlerRead, Holdings } from '../../server/engine/bundlers.ts'
import { factCheck } from '../../server/engine/funnel.ts'
import { resetHttpForTests } from '../../server/engine/http.ts'
import { engine } from '../../server/engine/index.ts'
import { Listings } from '../../server/listings.ts'
import { Store } from '../../server/store.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import { candidate } from '../engine/helpers.ts'

afterEach(() => vi.unstubAllGlobals())
const NOON = Date.UTC(2026, 11, 31, 12)
const HOUR = 60 * 60_000
const MINT = '8LfGm2V7n27JRxdNuJsWoWJxHCwtDGZUxU3SU1wpump'
const PUMP = address('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P')
const settings = () => DEFAULT_SETTINGS
const clean: Holdings = { heldPct: 3, groups: [] }
const mintAccount = {
  owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  data: { parsed: { info: { supply: '1000' } } },
}
const reading = (over: Partial<BundlerRead>): BundlerRead => ({
  graph: () => Promise.resolve(null),
  mintInfo: () => Promise.resolve(mintAccount),
  balances: () => Promise.resolve([]),
  signatures: () => Promise.resolve([]),
  transaction: () => Promise.resolve({}),
  rest: () => Promise.resolve(),
  ...over,
})
const tradeWith = (after: [owner: string, amount: string][]) => ({
  meta: {
    err: null,
    preTokenBalances: [],
    postTokenBalances: after.map(([owner, amount]) => ({
      ...{ mint: MINT, owner, uiTokenAmount: { amount } },
    })),
  },
})

/** Marked `fails` until each is fixed. Then remove `.fails`, and it guards the fix. */
describe('findings of the sixth review', () => {
  it.fails('a coin whose RugCheck report could not be read is not bought', async () => {
    resetHttpForTests()
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('busy', { status: 503 })))
    const store = new Store(':memory:')
    const scans = new BundlerScans({ store, settings, holdings: () => Promise.resolve(clean) })
    const coin = await scans.measure(await engine.enrich(candidate({ bundledPct: null })))
    expect(coin.bundledPct).toBe(3)
    expect(factCheck(coin, DEFAULT_SETTINGS, NOON)).not.toBeNull()
  })
  it.fails.each([
    ['nothing in a group', [{}]],
    ['no wallets in a group', [{ nodes: null }]],
    ['wallets without an address', [{ nodes: [{ wallet: 'one' }, { wallet: 'two' }] }]],
  ])('groups that cannot be read are unknown, not 0%%: %s', async (_name, graph) => {
    const read = reading({ graph: () => Promise.resolve(graph) })
    await expect(scanHoldings(MINT, read)).rejects.toThrow()
  })
  it.fails('a listing that is missing once is not new when it is back', async () => {
    const store = new Store(':memory:')
    const clock = { now: NOON }
    const answers = [['Binance'], [], ['Binance']]
    const listings = new Listings({
      ...{ store, settings, now: () => clock.now },
      known: () => Promise.resolve(new Map([[candidate().mint, 'coin']])),
      exchanges: () => Promise.resolve(answers.shift()!),
    })
    listings.fill([candidate()])
    await listings.work()
    while (answers.length) {
      clock.now += 7 * HOUR
      listings.fill([candidate()])
      await listings.work()
    }
    const [binance] = store.listings().get(candidate().mint)!.on
    expect(binance).toMatchObject({ exchange: 'Binance', isNew: false })
  })
  it.fails('the launch share is kept when holdings were being read meanwhile', async () => {
    const store = new Store(':memory:')
    const clock = { now: NOON }
    const slow = { finish: () => {} }
    const holdings = vi
      .fn<() => Promise<Holdings>>()
      .mockResolvedValueOnce(clean)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            slow.finish = () => resolve(clean)
          }),
      )
    const launch = () => Promise.resolve(44)
    const scans = new BundlerScans({ store, settings, holdings, launch, now: () => clock.now })
    scans.fill([candidate()])
    await scans.work()
    clock.now += 70_000
    scans.fill([candidate()])
    const measuring = scans.measure(candidate())
    await scans.work()
    slow.finish()
    await measuring
    expect(store.bundlerChecks().get(candidate().mint)!.launchBoughtPct).toBe(44)
  })
  it.fails('one wallet that buys most of a coin at launch is not taken for the curve', async () => {
    const seeds = [Buffer.from('bonding-curve'), getAddressEncoder().encode(address(MINT))]
    const [curve] = await getProgramDerivedAddress({ programAddress: PUMP, seeds })
    const read = reading({
      signatures: () => Promise.resolve([{ signature: 'first', slot: 1 }]),
      transaction: () =>
        Promise.resolve(
          tradeWith([
            [curve, '400'],
            ['Buyer', '600'],
          ]),
        ),
    })
    expect(await scanLaunch(MINT, 'pump-fun', read)).toBe(60)
  })
  it.fails('a row that cannot be read does not end the search for the first trade', async () => {
    const full = Array.from({ length: 1_000 }, (_, index) =>
      index === 5 ? {} : { signature: `later${index}`, slot: 9_000 - index },
    )
    const asked: string[] = []
    const read = reading({
      signatures: (_account, before) =>
        Promise.resolve(before ? [{ signature: 'first', slot: 1 }] : full),
      transaction: (signature) => {
        asked.push(signature)
        return Promise.resolve(tradeWith([]))
      },
    })
    await scanLaunch(MINT, 'pump-fun', read).catch(() => undefined)
    expect(asked.filter((signature) => signature !== 'first')).toEqual([])
  })
})
