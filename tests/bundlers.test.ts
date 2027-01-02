import { generateKeyPairSigner, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit'
import * as fc from 'fast-check'
import { address } from '@solana/kit'
import { describe, expect, it, vi } from 'vitest'
import { BundlerScans } from '../server/bundlerScans.ts'
import { groupsIn, scanHoldings, scanLaunch } from '../server/engine/bundlers.ts'
import type { BundlerRead, Holdings } from '../server/engine/bundlers.ts'
import { factCheck } from '../server/engine/funnel.ts'
import { TOKEN_PROGRAMS } from '../server/live/rpc.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { between, holds } from './properties/check.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P'
const newAddress = async (): Promise<string> => (await generateKeyPairSigner()).address
const account = (tokens: bigint) => {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(tokens)
  return { data: [bytes.toString('base64'), 'base64'] }
}
const reads = (over: Partial<BundlerRead> = {}): BundlerRead => ({
  graph: async () => null,
  mintInfo: async () => ({
    owner: TOKEN_PROGRAMS[0],
    data: { parsed: { info: { supply: '1000' } } },
  }),
  balances: async () => [],
  signatures: async () => [],
  transaction: async () => null,
  rest: async () => undefined,
  ...over,
})
const network = (wallets: string[]) => ({ nodes: wallets.map((id) => ({ id })) })

describe('what linked wallets hold', () => {
  it('counts every wallet once, in groups with the largest holder first', async () => {
    const [one, two, three, four] = await Promise.all([1, 2, 3, 4].map(newAddress))
    const holding = new Map([
      [0, 10n],
      [1, 20n],
      [2, 300n],
    ])
    const found = await scanHoldings(
      await newAddress(),
      reads({
        // The second wallet is in both groups.
        graph: async () => [network([one!, two!]), network([two!, three!, four!])],
        balances: async (accounts) =>
          accounts.map((_, place) => (holding.has(place) ? account(holding.get(place)!) : null)),
      }),
    )
    expect(found.heldPct).toBeCloseTo(33)
    expect(found.groups).toEqual([
      { wallets: 3, heldPct: 32 },
      { wallets: 2, heldPct: 3 },
    ])
  })
  it('is zero when RugCheck found no groups, without asking Solana', async () => {
    const mintInfo = vi.fn(async () => null)
    expect(await scanHoldings('x', reads({ mintInfo }))).toEqual({ heldPct: 0, groups: [] })
    expect(mintInfo).not.toHaveBeenCalled()
  })
  it('leaves out launchpads, and a wallet that is linked to nobody else', async () => {
    const wallet = await newAddress()
    expect(groupsIn([network([wallet, PUMP]), network([wallet])])).toEqual([])
  })
  it('throws instead of giving part of an answer', async () => {
    const wallets = await Promise.all([1, 2].map(newAddress))
    const graph = async () => [network(wallets)]
    const mint = await newAddress()
    const wrong: Partial<BundlerRead>[] = [
      { graph: async () => ({ error: 'busy' }) },
      { graph, balances: async () => null },
      { graph, balances: async () => [account(5n)] },
      { graph, balances: async () => [account(5n), { data: 'odd' }] },
      { graph, mintInfo: async () => null },
      {
        graph,
        mintInfo: async () => ({ owner: 'x', data: { parsed: { info: { supply: '0' } } } }),
      },
      { graph: async () => [network(Array.from({ length: 3001 }, (_, index) => `w${index}`))] },
    ]
    for (const over of wrong) await expect(scanHoldings(mint, reads(over))).rejects.toThrow()
  })
  it('never holds more than the whole coin, however the groups overlap', async () => {
    const wallets = await Promise.all(Array.from({ length: 6 }, newAddress))
    const mint = await newAddress()
    await holds(
      fc.tuple(
        fc.array(fc.subarray(wallets, { minLength: 2 }), { minLength: 1, maxLength: 4 }),
        fc.array(fc.nat(400), { minLength: 6, maxLength: 6 }),
      ),
      async ([networks, amounts]) => {
        const balances = async (accounts: string[]) =>
          accounts.map((_, place) => account(BigInt(amounts[place]!)))
        const graph = async () => networks.map(network)
        const { heldPct, groups } = await scanHoldings(mint, reads({ graph, balances }))
        expect(heldPct).toBeLessThanOrEqual(100)
        for (const group of groups) expect(group.heldPct).toBeLessThanOrEqual(heldPct + 1e-9)
      },
      40,
    )
  })
})

describe('what was bought the moment a coin was made', () => {
  const buy = (mint: string, wallet: string, amount: number, before = 0) => ({
    meta: {
      err: null,
      preTokenBalances: [{ mint, owner: wallet, uiTokenAmount: { amount: String(before) } }],
      postTokenBalances: [
        { mint, owner: wallet, uiTokenAmount: { amount: String(before + amount) } },
        { mint: 'another', owner: wallet, uiTokenAmount: { amount: '999' } },
      ],
    },
  })
  it('goes back to the first trade, and counts only those within a second of it', async () => {
    const mint = await newAddress()
    const [curve] = await getProgramDerivedAddress({
      programAddress: address(PUMP),
      seeds: [Buffer.from('bonding-curve'), getAddressEncoder().encode(address(mint))],
    })
    const asked: string[] = []
    // Three pages, newest first. The coin was made in slot 10.
    const all = [
      ...Array.from({ length: 2_500 }, (_, index) => ({
        signature: `s${index}`,
        slot: 5_000 - index,
      })),
      ...[
        ['late', 13],
        ['third', 12],
        ['second', 11],
        ['made', 10],
      ].map(([signature, slot]) => ({ signature, slot })),
    ]
    const share = await scanLaunch(
      mint,
      'pump-fun',
      reads({
        signatures: async (account, before) => {
          expect(account).toBe(curve)
          const from = before ? all.findIndex(({ signature }) => signature === before) + 1 : 0
          return all.slice(from, from + 1_000)
        },
        transaction: async (signature) => {
          asked.push(signature)
          if (signature === 'made') return buy(mint, curve, 400)
          return buy(mint, `wallet of ${signature}`, 30, 5)
        },
      }),
    )
    expect(asked.toSorted()).toEqual(['made', 'second', 'third'])
    // The curve itself holds the rest of the supply, and is nobody's wallet.
    expect(share).toBeCloseTo(6)
  })
  it('is unknown when the beginning cannot be read', async () => {
    const mint = await newAddress()
    const page = Array.from({ length: 1_000 }, (_, index) => ({ signature: `${index}`, slot: 9 }))
    const wrong: Partial<BundlerRead>[] = [
      { signatures: async () => [] },
      { signatures: async () => null },
      { signatures: async () => page },
      { signatures: async () => page.slice(0, 999) },
      { signatures: async () => page.slice(0, 1), transaction: async () => null },
    ]
    for (const over of wrong) await expect(scanLaunch(mint, null, reads(over))).rejects.toThrow()
  })
  it('is unknown when the very first trade may be the one that cannot be read', async () => {
    const signatures = async () => [{ signature: 'later', slot: 9 }, { slot: 1 }]
    await expect(scanLaunch(await newAddress(), null, reads({ signatures }))).rejects.toThrow(
      'A first trade could not be read.',
    )
  })
})

describe('scanning the feed', () => {
  const setup = () => {
    const clock = { now: NOON }
    const store = new Store(':memory:')
    const holdings = vi.fn<(mint: string) => Promise<Holdings>>(async (): Promise<Holdings> => ({
      heldPct: 5,
      groups: [{ wallets: 3, heldPct: 5 }],
    }))
    const launch = vi.fn(async () => 7)
    const settings = () => DEFAULT_SETTINGS
    const scans = new BundlerScans({ store, settings, holdings, launch, now: () => clock.now })
    const turn = async () => {
      clock.now += 8_000
      await scans.work()
    }
    return { clock, store, holdings, launch, scans, turn }
  }
  const coins = ['A', 'B'].map((mint) => candidate({ mint, bundledPct: null }))

  it('scans every coin once, then how it was bought at launch, then again after ten minutes', async () => {
    const { clock, scans, turn, holdings, launch } = setup()
    scans.fill([...coins, candidate({ mint: 'Small', mcapUsd: 5e5 })])
    await turn()
    await turn()
    expect(holdings.mock.calls.map(([mint]) => mint)).toEqual(['A', 'B'])
    await turn()
    await turn()
    expect(launch).toHaveBeenCalledTimes(2)
    await turn()
    expect(holdings.mock.calls.map(([mint]) => mint)).toEqual(['A', 'B', 'Small'])
    clock.now += 10 * MIN
    scans.fill(coins)
    await turn()
    expect(holdings).toHaveBeenCalledTimes(4)
    expect(launch).toHaveBeenCalledTimes(2)
    expect(scans.fill(coins)[0]!.bundlers).toMatchObject({ wallets: 3, launchBoughtPct: 7 })
  })
  it('knows whether they are buying or selling only after a second look', async () => {
    const { clock, scans, holdings } = setup()
    const looks: [number, string | null][] = [
      [5, null],
      [5.05, 'steady'],
      [9, 'buying'],
      [2, 'selling'],
    ]
    for (const [heldPct, direction] of looks) {
      holdings.mockResolvedValueOnce({ heldPct, groups: [] })
      const { bundlers } = await scans.measure(coins[0]!)
      expect(bundlers!.direction).toBe(direction)
      clock.now += 2 * MIN
    }
  })
  it('forgets a number that is old or could not be read again, so the coin is not bought', async () => {
    const { clock, scans, holdings } = setup()
    const buyable = (coin = coins[0]!) => factCheck(coin, DEFAULT_SETTINGS, NOON)?.check ?? 'passes'
    expect(buyable(scans.fill(coins)[0])).toBe('bundled')
    expect(buyable(await scans.measure(coins[0]!))).toBe('passes')
    clock.now += 21 * MIN
    expect(scans.fill(coins)[0]!.bundledPct).toBeNull()
    expect(buyable(scans.fill(coins)[0])).toBe('bundled')
    await scans.measure(coins[0]!)
    clock.now += 2 * MIN
    holdings.mockRejectedValueOnce(new Error('busy'))
    const failed = await scans.measure(coins[0]!)
    expect(failed.bundlers).toMatchObject({ heldPct: null, problem: 'busy' })
    expect(buyable(failed)).toBe('bundled')
  })
  it('never lets a coin through above the limit', () =>
    holds(fc.tuple(between(0, 100), between(1, 100)), ([bundledPct, maxBundledPct]) => {
      const settings = { ...DEFAULT_SETTINGS, maxBundledPct }
      const refused = factCheck(candidate({ bundledPct }), settings, NOON)?.check === 'bundled'
      expect(refused).toBe(bundledPct > maxBundledPct)
    }))
  it('waits after a failure, and lets other coins go first', async () => {
    const { scans, holdings, turn } = setup()
    holdings.mockRejectedValueOnce(new Error('Too many linked wallets to measure.'))
    scans.fill(coins)
    await turn()
    await turn()
    await turn()
    expect(holdings.mock.calls.map(([mint]) => mint)).toEqual(['A', 'B'])
  })
  it('shares one scan between two that ask at once', async () => {
    const { scans, holdings } = setup()
    await Promise.all([scans.measure(coins[0]!), scans.measure(coins[0]!)])
    await scans.measure(coins[0]!)
    expect(holdings).toHaveBeenCalledTimes(1)
  })
})
