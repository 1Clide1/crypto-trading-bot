import {
  appendTransactionMessageInstruction,
  createTransactionMessage,
  compileTransaction,
  generateKeyPairSigner,
  getBase64Decoder,
  getBase58Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import type { Address, Blockhash } from '@solana/kit'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CONFIRMATION, LiveBroker, TEST_CONFIRMATION } from '../server/live/broker.ts'
import { notProven } from '../server/engine/analytics.ts'
import { SOL } from '../server/live/jupiter.ts'
import type { SwapService } from '../server/live/jupiter.ts'
import { savedKey } from '../server/live/savedKey.ts'
import { openWallet } from '../server/live/wallet.ts'
import type { TradingWallet } from '../server/live/wallet.ts'
import { Store } from '../server/store.ts'
import type { Position } from '../shared/types.ts'

const paper = (id: string, mint = id): Position =>
  ({ id, mint, symbol: mint, strategy: 'pullback' }) as Position
/** What one unit costs in the tiny market: 1000 lamports, with SOL at $100. */
const COIN_USD = 0.0001
const LIMITS = { strategy: 'pullback' as const, tradeUsd: 10, maxLossUsd: 20 }

/** A tiny market: SOL is $100, one coin unit is worth `price` lamports. */
async function setup(store = new Store(':memory:'), maxSlippagePct = 1) {
  const market = { price: 1000, spread: 0, fails: 0, landsAnyway: false, sol: 1e9, solUsd: 100 }
  const owned = new Map<string, bigint>()
  const pending = new Map<string, () => { spent: bigint; received: bigint }>()
  const service: SwapService = {
    order: vi.fn(async (from: string, to: string, amount: bigint) => {
      const keep = 1 - market.spread
      const out =
        from === SOL
          ? to.startsWith('EPj')
            ? (amount * BigInt(market.solUsd)) / 1000n
            : BigInt(Math.floor((Number(amount) / market.price) * keep))
          : BigInt(Math.floor(Number(amount) * market.price * keep))
      const requestId = String(pending.size)
      pending.set(requestId, () => {
        if (from === SOL) {
          market.sol -= Number(amount)
          owned.set(to, (owned.get(to) ?? 0n) + out)
        } else {
          market.sol += Number(out)
          owned.set(from, (owned.get(from) ?? 0n) - amount)
        }
        return { spent: amount, received: out }
      })
      return { inAmount: amount, outAmount: out, requestId, transaction: 'tx', problem: null }
    }),
    execute: vi.fn(async (_signed: string, requestId: string) => {
      if (market.fails > 0) {
        market.fails--
        if (market.landsAnyway) pending.get(requestId)!()
        throw new Error('It failed.')
      }
      return { ...pending.get(requestId)!(), signature: 'sig' }
    }),
  }
  const wallet: TradingWallet = {
    address: 'me',
    sign: async (transaction) => transaction,
    lamports: async () => BigInt(market.sol),
    tokens: async (mint) => owned.get(mint) ?? 0n,
    decimals: async () => 0,
  }
  const clock = { now: 1_000_000 }
  const locked = { why: null as string | null }
  const announce = vi.fn()
  const openPaper = new Set(['A', 'B', 'C', 'D', 'E', 'again'])
  const live = new LiveBroker({
    store,
    service,
    maxSlippagePct: () => maxSlippagePct,
    openPaperIds: () => [...openPaper],
    announce,
    mayNotCopy: () => null,
    notProven: () => locked.why,
    onChange: vi.fn(),
    now: () => clock.now,
    settleMs: 0,
  })
  await live.connect(wallet)
  return { market, owned, service, live, store, announce, clock, wallet, openPaper, locked }
}
/** The app after a crash or restart, with the same saved records. */
const restarted = (store: Store, service: SwapService, openPaper: string[], now = Date.now()) =>
  new LiveBroker({
    store,
    service,
    openPaperIds: () => openPaper,
    announce: vi.fn(),
    mayNotCopy: () => null,
    notProven: () => null,
    onChange: vi.fn(),
    now: () => now,
    settleMs: 0,
  })
async function on(store?: Store, maxSlippagePct?: number) {
  const world = await setup(store, maxSlippagePct)
  world.live.enable(LIMITS, CONFIRMATION)
  return world
}

describe('real money', () => {
  it('stays locked until paper trading has proven the strategy, whatever is typed', async () => {
    const { live, locked } = await setup()
    locked.why = 'Locked until paper trading is proven profitable'
    expect(() => live.enable(LIMITS, CONFIRMATION)).toThrow(/Locked/)
    expect(live.state.enabled).toBe(false)
  })
  it('unlocks only the strategy that passed every check', () => {
    const readiness = (passed: boolean) => ({
      strategy: 'pullback' as const,
      ready: passed,
      checks: [{ key: 'trades', label: '', passed, detail: '' }],
    })
    expect(notProven(readiness(false), 'pullback')).toMatch(/0 of 1 checks/)
    expect(notProven(readiness(true), 'runner')).toMatch(/Only the pullback/)
    expect(notProven(readiness(true), 'pullback')).toBeNull()
  })
  it('does nothing until the user turns it on with the exact words', async () => {
    const { live, service } = await setup()
    await live.paperBought(paper('A'), COIN_USD)
    expect(service.execute).not.toHaveBeenCalled()
    expect(() => live.enable(LIMITS, 'yes')).toThrow(/TRADE REAL MONEY/)
    expect(live.state.enabled).toBe(false)
  })
  it('is off again after a restart, and warns about coins left open', async () => {
    const { live, store, service } = await on()
    await live.paperBought(paper('A'), COIN_USD)
    const next = restarted(store, service, ['A'])
    expect(next.state).toMatchObject({ enabled: false, address: null })
    expect(next.state.problem).toMatch(/not protected/)
  })
  it('copies only the chosen strategy, sells it in slices, and adds up', async () => {
    const { live, market, owned } = await on()
    await live.paperBought({ ...paper('B'), strategy: 'scalp' }, COIN_USD)
    expect(live.state.holdings).toHaveLength(0)
    await live.paperBought(paper('A'), COIN_USD)
    expect(live.state.holdings[0]!.costUsd).toBeCloseTo(10, 6)
    market.price *= 1.5
    await live.paperSold('A', 0.5, false)
    await live.paperSold('A', 1, true)
    expect(owned.get('A')).toBe(0n)
    expect(live.state.holdings).toHaveLength(0)
    expect(live.state.resultUsd).toBeCloseTo(5, 2)
    expect(live.state.trades[0]!.resultSol).toBeCloseTo(0.05, 4)
  })
  it('can never lose more than the limit, even if every coin goes to zero', async () => {
    const { live, market } = await on()
    const before = market.sol
    for (const mint of ['A', 'B', 'C', 'D', 'E']) {
      market.price = 1000
      await live.paperBought(paper(mint), COIN_USD)
      market.price = 0.000001
      await live.paperSold(mint, 1, true)
    }
    expect(((before - market.sol) / 1e9) * 100).toBeLessThanOrEqual(20.001)
    expect(live.state.enabled).toBe(false)
  })
  it('never holds two coins at once or buys one twice', async () => {
    const { live, service } = await on()
    await Promise.all([
      live.paperBought(paper('A'), COIN_USD),
      live.paperBought(paper('B'), COIN_USD),
    ])
    expect(live.state.holdings.map((held) => held.mint)).toEqual(['A'])
    await live.paperSold('A', 1, true)
    await live.paperBought(paper('again', 'A'), COIN_USD)
    expect(live.state.holdings).toHaveLength(0)
    expect(service.execute).toHaveBeenCalledTimes(2)
  })
  it('leaves a coin alone that the user already owns', async () => {
    const { live, owned, service } = await on()
    owned.set('A', 500n)
    await live.paperBought(paper('A'), COIN_USD)
    await live.paperSold('A', 1, true)
    expect(service.execute).not.toHaveBeenCalled()
    expect(owned.get('A')).toBe(500n)
  })
  it('skips coins that cost too much to get out of', async () => {
    const { live, market, service } = await on()
    market.spread = 0.03
    await live.paperBought(paper('A'), COIN_USD)
    expect(service.execute).not.toHaveBeenCalled()
  })
  it('keeps trying to sell when a sale fails, and still sells after being turned off', async () => {
    const { live, market, clock, owned } = await on()
    await live.paperBought(paper('A'), COIN_USD)
    live.disable()
    market.fails = 1
    await live.paperSold('A', 1, true)
    expect(live.state.holdings).toHaveLength(1)
    expect(live.state.problem).toMatch(/could not be sold yet/)
    clock.now += 11_000
    live.reconcile()
    await live.settle()
    expect(live.state.holdings).toHaveLength(0)
    expect(owned.get('A')).toBe(0n)
    expect(live.state.problem).toBeNull()
  })
  it('notices a buy that was reported as failed but went through', async () => {
    const { live, market } = await on()
    Object.assign(market, { fails: 1, landsAnyway: true })
    await live.paperBought(paper('A'), COIN_USD)
    expect(live.state.holdings).toHaveLength(1)
  })
  it('counts losses in SOL too, so a rising SOL price cannot stretch the limit', async () => {
    const { live, market, service, clock } = await setup()
    live.enable({ ...LIMITS, maxLossUsd: 25 }, CONFIRMATION)
    await live.paperBought(paper('A'), COIN_USD)
    market.price = 0.000001
    await live.paperSold('A', 1, true)
    market.price = 1000
    market.solUsd = 200
    clock.now += 31_000
    await live.paperBought(paper('B'), COIN_USD)
    expect(live.state.holdings).toHaveLength(0)
    expect(live.state.enabled).toBe(false)
    expect(service.execute).toHaveBeenCalledTimes(2)
  })
  it('counts the fees and deposits the wallet really paid', async () => {
    const { live, market, service } = await on()
    const swap = vi.mocked(service.execute).getMockImplementation()!
    vi.mocked(service.execute).mockImplementation(async (signed, requestId) => {
      market.sol -= 2_000_000
      return swap(signed, requestId)
    })
    await live.paperBought(paper('A'), COIN_USD)
    expect(live.state.holdings[0]!.costSol).toBeCloseTo(0.102, 6)
    await live.paperSold('A', 1, true)
    expect(live.state.trades[0]!.resultSol).toBeCloseTo(-0.004, 6)
  })
  it('sells after a restart when the paper trade is already gone', async () => {
    const { live, store, service, wallet, owned } = await on()
    await live.paperBought(paper('A'), COIN_USD)
    const next = restarted(store, service, [])
    next.reconcile()
    expect(next.state.problem).toMatch(/not protected/)
    await expect(next.connect({ ...wallet, address: 'other' })).rejects.toThrow(/wallet me/)
    await next.connect(wallet)
    next.reconcile()
    await next.settle()
    expect(owned.get('A')).toBe(0n)
    expect(next.state.holdings).toHaveLength(0)
  })
  it('finds a coin whose buy landed just before a crash, however late', async () => {
    const { store, service, wallet, owned } = await on()
    const buying = { positionId: 'A', mint: 'A', symbol: 'A', lamports: '100000000' }
    store.saveLiveLedger({
      address: 'me',
      holdings: [],
      trades: [],
      buying: { ...buying, balanceBefore: '1000000000', at: 1_000_000 },
    })
    const next = restarted(store, service, ['A'], 1_050_000)
    await next.connect(wallet)
    expect(next.state.holdings).toHaveLength(0)
    expect(store.liveLedger().buying).not.toBeNull()
    owned.set('A', 700n)
    next.reconcile()
    await next.settle()
    expect(next.state.holdings[0]).toMatchObject({ mint: 'A', tokens: '700', costSol: 0.1 })
    expect(store.liveLedger().buying).toBeNull()
  })
  it('gives up on a buy that can no longer land', async () => {
    const { live, market, clock, store } = await on()
    market.fails = 1
    await live.paperBought(paper('A'), COIN_USD)
    expect(store.liveLedger().buying).not.toBeNull()
    clock.now += 121_000
    live.reconcile()
    await live.settle()
    expect(store.liveLedger()).toMatchObject({ buying: null, holdings: [] })
  })
  it('repeats a slice that failed to sell, and sells it only once', async () => {
    const { live, market, clock, owned } = await on()
    await live.paperBought(paper('A'), COIN_USD)
    const all = owned.get('A')!
    market.fails = 1
    await live.paperSold('A', 0.5, false)
    expect(owned.get('A')).toBe(all)
    for (const wait of [11_000, 11_000]) {
      clock.now += wait
      live.reconcile()
      await live.settle()
    }
    expect(owned.get('A')).toBe(all / 2n)
  })
  it('takes a profit within the slippage limit first, and a stop with more room at once', async () => {
    const { live, service, market, clock } = await on(undefined, 0.5)
    await live.paperBought(paper('A'), COIN_USD)
    const limits = () =>
      vi
        .mocked(service.order)
        .mock.calls.filter(([from, , , taker]) => from === 'A' && taker)
        .map(([, , , , , slippage]) => slippage)
    const bought = vi
      .mocked(service.order)
      .mock.calls.find(([, to, , taker]) => to === 'A' && taker)
    expect(bought?.[5]).toBe(0.5)
    market.fails = 1
    await live.paperSold('A', 0.5, false, true).catch(() => {})
    expect(limits()).toEqual([0.5])
    clock.now += 11_000
    live.reconcile()
    await live.settle()
    expect(limits()).toEqual([0.5, undefined])
    await live.paperSold('A', 1, true)
    expect(limits()).toEqual([0.5, undefined, undefined])
  })
  it('never pays more than the limit over the price it was decided on', async () => {
    for (const [risePct, isBought] of [
      [0, true],
      [0.5, true],
      [1.1, false],
      [10, false],
    ] as const) {
      const { live, market, service, owned } = await on()
      market.price *= 1 + risePct / 100
      await live.paperBought(paper('A'), COIN_USD)
      expect(live.state.holdings).toHaveLength(isBought ? 1 : 0)
      expect(vi.mocked(service.execute)).toHaveBeenCalledTimes(isBought ? 1 : 0)
      if (!isBought) continue
      // Even at the worst the swap allows, a coin costs no more than 1% over that price.
      const limits = vi
        .mocked(service.order)
        .mock.calls.flatMap(([, to, , taker, , pct]) => (to === 'A' && taker ? [pct!] : []))
      const worst = Number(owned.get('A')) * (1 - limits.at(-1)! / 100)
      expect(LIMITS.tradeUsd / worst).toBeLessThanOrEqual(COIN_USD * 1.01 * (1 + 1e-6))
    }
  })
  it('refuses when the price rises between the two offers', async () => {
    const { live, market, service } = await on()
    const honest = vi.mocked(service.order).getMockImplementation()!
    vi.mocked(service.order).mockImplementation(async (from, to, ...rest) => {
      const offer = await honest(from, to, ...rest)
      if (to === 'A') market.price *= 1.02
      return offer
    })
    market.price *= 1.005
    await live.paperBought(paper('A'), COIN_USD)
    expect(service.execute).not.toHaveBeenCalled()
  })
  it('counts the quoted trading cost apart, and refuses when the coin cannot be read', async () => {
    const costly = await on()
    costly.market.spread = 0.015
    await costly.live.paperBought({ ...paper('A'), roundTripPct: 3 }, COIN_USD)
    expect(costly.live.state.holdings).toHaveLength(1)
    const unread = await on()
    unread.wallet.decimals = () => Promise.reject(new Error('Could not read the coin'))
    await unread.live.paperBought(paper('A'), COIN_USD)
    expect(unread.service.execute).not.toHaveBeenCalled()
  })
  it('refuses when Jupiter changes the amount', async () => {
    const { live, service } = await on()
    const honest = vi.mocked(service.order).getMockImplementation()!
    vi.mocked(service.order).mockImplementation(async (from, to, amount, taker) => {
      const order = await honest(from, to, amount, taker)
      return taker ? { ...order, inAmount: order.inAmount * 2n } : order
    })
    await live.paperBought(paper('A'), COIN_USD)
    expect(service.execute).not.toHaveBeenCalled()
    expect(live.state.holdings).toHaveLength(0)
  })
  it('does not buy when the paper trade closed in the meantime', async () => {
    const { live, service, openPaper } = await on()
    openPaper.delete('A')
    await live.paperBought(paper('A'), COIN_USD)
    expect(service.execute).not.toHaveBeenCalled()
  })
  it('makes one test trade with 15% of the wallet, only after the exact words', async () => {
    const { live, service, market } = await setup()
    expect(() => live.testTrade('yes')).toThrow(/TEST TRADE/)
    market.sol = 0.07e9
    await live.testTrade(TEST_CONFIRMATION)
    expect(service.execute).toHaveBeenCalledTimes(2)
    expect(live.state).toMatchObject({ enabled: false, holdings: [], problem: null })
    expect(live.state.trades[0]).toMatchObject({ buySignature: 'sig', signature: 'sig' })
    expect(live.state.trades[0]!.costUsd).toBeCloseTo(0.07 * 0.15 * 100, 4)
  })
  it('never spends more than $5 on a test, and sells later if the sale fails', async () => {
    const { live, market, clock, service } = await setup()
    const swap = vi.mocked(service.execute).getMockImplementation()!
    vi.mocked(service.execute).mockImplementationOnce(async (signed, requestId) => {
      const bought = await swap(signed, requestId)
      market.fails = 1
      return bought
    })
    await live.testTrade(TEST_CONFIRMATION)
    expect(live.state.holdings[0]!.costUsd).toBeCloseTo(5, 4)
    expect(live.state.problem).toMatch(/could not be sold yet/)
    clock.now += 11_000
    live.reconcile()
    await live.settle()
    expect(live.state.holdings).toHaveLength(0)
  })
  it('turns itself off when the wallet is nearly empty', async () => {
    const { live, market, service } = await on()
    market.sol = 0.05e9
    await live.paperBought(paper('A'), COIN_USD)
    expect(live.state.enabled).toBe(false)
    expect(service.execute).not.toHaveBeenCalled()
  })
})

describe('savedKey', () => {
  it('reads the key from .env without exposing it to programs the app starts', () => {
    const folder = mkdtempSync(join(tmpdir(), 'desk-env-'))
    const file = join(folder, '.env')
    writeFileSync(file, '# mine\nSOLANA_PRIVATE_KEY=" abc "\n')
    expect(savedKey(file)).toBe('abc')
    expect(process.env['SOLANA_PRIVATE_KEY']).toBeUndefined()
    writeFileSync(file, 'SOLANA_PRIVATE_KEY=\n')
    expect(savedKey(file)).toBeNull()
    rmSync(folder, { recursive: true })
    expect(savedKey(file)).toBeNull()
  })
})

describe('openWallet', () => {
  const exported = () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32)
    const open = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
    return Uint8Array.from([...seed, ...open])
  }
  /** Solana's answers about a wallet with 0.1 SOL and 900 of another coin, before and after a swap. */
  const pretendChain = (address: string) => {
    const chain = {
      sol: 90_000_000,
      walletOwner: '11111111111111111111111111111111',
      coinOwner: address,
      savings: 900,
      savingsDelegate: null as string | null,
      failed: false,
    }
    const token = (
      mint: string,
      owner: string,
      amount: number,
      delegate: string | null = null,
    ) => ({
      owner: 'token program',
      lamports: 2_039_280,
      data: {
        parsed: { info: { mint, owner, delegate, tokenAmount: { amount: String(amount) } } },
      },
    })
    const answer = (method: string, params: unknown[]) => {
      if (method === 'getBalance') return 100_000_000
      if (method === 'getTokenAccountsByOwner')
        return JSON.stringify(params).includes('Tokenkeg')
          ? [{ pubkey: 'savings', account: token('other', address, 900) }]
          : []
      const { addresses } = (params[1] as { accounts: { addresses: string[] } }).accounts
      const after = [
        { owner: chain.walletOwner, lamports: chain.sol, data: ['', 'base64'] },
        token('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', chain.coinOwner, 500),
        null,
        token('other', address, chain.savings, chain.savingsDelegate),
      ]
      const known = [address, '', '', 'savings']
      return {
        err: chain.failed ? 'failed' : null,
        accounts: addresses.map((at) =>
          known.includes(at) ? after[known.indexOf(at)] : homes(at, after),
        ),
      }
    }
    const seen: string[] = []
    const homes = (at: string, after: unknown[]) => {
      if (!seen.includes(at)) seen.push(at)
      return after[1 + seen.indexOf(at)]
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, request: { body: string }) => {
        const { method, params } = JSON.parse(request.body) as { method: string; params: unknown[] }
        return new Response(JSON.stringify({ result: { value: answer(method, params) } }))
      }),
    )
    return chain
  }
  type Chain = ReturnType<typeof pretendChain>
  const swapPaidBy = (payer: Address, program = '11111111111111111111111111111111') =>
    getBase64Decoder().decode(
      getTransactionEncoder().encode(
        compileTransaction(
          pipe(
            createTransactionMessage({ version: 0 }),
            (message) => setTransactionMessageFeePayer(payer, message),
            (message) =>
              setTransactionMessageLifetimeUsingBlockhash(
                {
                  blockhash: '11111111111111111111111111111111' as Blockhash,
                  lastValidBlockHeight: 1n,
                },
                message,
              ),
            (message) =>
              appendTransactionMessageInstruction({ programAddress: program as Address }, message),
          ),
        ),
      ),
    )

  it('reads both export formats and signs only its own swaps', async () => {
    const bytes = exported()
    const wallet = await openWallet(getBase58Decoder().decode(bytes))
    expect((await openWallet(JSON.stringify([...bytes]))).address).toBe(wallet.address)
    const coin = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
    pretendChain(wallet.address)
    const expected = { from: SOL, to: coin, amount: 10_000_000n, atLeast: 490n }
    const swap = swapPaidBy(wallet.address as Address)
    const signed = await wallet.sign(swap, expected)
    const { signatures } = getTransactionDecoder().decode(getBase64Encoder().encode(signed))
    expect(signatures[wallet.address as Address]).toHaveLength(64)
    const stranger = await generateKeyPairSigner()
    await expect(wallet.sign(swapPaidBy(stranger.address), expected)).rejects.toThrow(
      /not made for this wallet/,
    )
    vi.unstubAllGlobals()
  })
  it('refuses to sign anything beyond the one agreed exchange', async () => {
    const wallet = await openWallet(getBase58Decoder().decode(exported()))
    const swap = swapPaidBy(wallet.address as Address)
    const expected = {
      from: SOL,
      to: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      amount: 10_000_000n,
      atLeast: 490n,
    }
    const refusal = async (change: Partial<Chain>, agreed = expected) => {
      Object.assign(pretendChain(wallet.address), change)
      return wallet.sign(swap, agreed).then(
        () => 'signed',
        (error: unknown) => (error as Error).message,
      )
    }
    expect(await refusal({})).toBe('signed')
    expect(await refusal({ sol: 10_000_000 })).toMatch(/more SOL than agreed/)
    expect(await refusal({ walletOwner: 'thief' })).toMatch(/more SOL than agreed/)
    expect(await refusal({}, { ...expected, atLeast: 501n })).toMatch(/less than agreed/)
    expect(await refusal({ coinOwner: 'thief' })).toMatch(/less than agreed/)
    expect(await refusal({ savings: 0 })).toMatch(/touch other coins/)
    expect(await refusal({ savingsDelegate: 'thief' })).toMatch(/touch other coins/)
    expect(await refusal({ failed: true })).toMatch(/trial run of the swap failed/)
    vi.unstubAllGlobals()
    const strange = swapPaidBy(
      wallet.address as Address,
      'SysvarC1ock11111111111111111111111111111111',
    )
    await expect(wallet.sign(strange, expected)).rejects.toThrow(/unknown program/)
  })
  it('refuses a recovery phrase or an Ethereum key without repeating it', async () => {
    const phrase = 'apple banana cherry apple banana cherry apple banana cherry apple banana cherry'
    await expect(openWallet(phrase)).rejects.toThrow(/recovery phrase/)
    const error = await openWallet('0x' + 'ab'.repeat(32)).catch(
      (reason: unknown) => reason as Error,
    )
    expect((error as Error).message).toMatch(/not the EVM one/)
    expect((error as Error).message).not.toContain('abab')
  })
  it('never exposes the key', async () => {
    const wallet = await openWallet(getBase58Decoder().decode(exported()))
    expect(Object.keys(wallet).toSorted()).toEqual([
      ...['address', 'decimals', 'lamports', 'sign', 'tokens'],
    ])
  })
})
