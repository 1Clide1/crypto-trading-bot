import * as fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { priorityOf } from '../server/engine/priority.ts'
import { readMany, readSignatures, tradeIn } from '../server/engine/walletTrades.ts'
import { Store } from '../server/store.ts'
import { WalletWatch } from '../server/walletWatch.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import { WALLET_RULES, interestIn, judgeWallet, parseWallets, personOf } from '../shared/wallets.ts'
import type { TrackedWallet, WalletTrade } from '../shared/wallets.ts'
import { candidate } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { holds } from './properties/check.ts'

const NOW = Date.UTC(2026, 11, 31, 12)
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const SOL = 'So11111111111111111111111111111111111111112'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const ME = 'A'.repeat(40)
const OTHER = 'B'.repeat(40)

interface Made {
  signer?: string
  sol?: number
  coins?: Record<string, number>
  err?: unknown
}
/** A transaction as Solana gives it, in which the balances of one wallet change. */
const transaction = ({ signer = ME, sol = 0, coins = {}, err = null }: Made) => {
  const balance = (mint: string, amount: number) => ({
    ...{ owner: ME, mint, uiTokenAmount: { uiAmountString: String(amount) } },
  })
  const changes = Object.entries(coins)
  return {
    transaction: {
      message: {
        accountKeys: [OTHER, ME].map((pubkey) => ({ pubkey, signer: pubkey === signer })),
      },
    },
    meta: {
      ...{ err, fee: 5_000, preBalances: [0, 10e9], postBalances: [0, (10 + sol) * 1e9] },
      preTokenBalances: changes.map(([mint, change]) => balance(mint, change < 0 ? -change : 0)),
      postTokenBalances: changes.map(([mint, change]) => balance(mint, Math.max(0, change))),
    },
  }
}

describe('reading a trade', () => {
  it('knows a buy and a sale, paid in SOL or in dollars', () => {
    expect(tradeIn(transaction({ sol: -2, coins: { coin: 1_000 } }), ME, 100)).toEqual({
      ...{ mint: 'coin', side: 'buy', tokens: 1_000, amountUsd: 200, priceUsd: 0.2 },
    })
    expect(tradeIn(transaction({ coins: { coin: -500, [USDC]: 50 } }), ME, 100)).toMatchObject({
      ...{ side: 'sell', tokens: 500, amountUsd: 50, priceUsd: 0.1 },
    })
    expect(tradeIn(transaction({ coins: { coin: 10, [SOL]: -1 } }), ME, 100)).toMatchObject({
      ...{ side: 'buy', amountUsd: 100 },
    })
  })
  it.each([
    ['a stranger sent it', { signer: OTHER, coins: { coin: 1_000 } }],
    ['a stranger signed, although money moved', { signer: OTHER, sol: -2, coins: { coin: 1 } }],
    ['nothing was paid but the fee', { sol: -0.002, coins: { coin: 1_000 } }],
    ['the wallet gave both away', { sol: -1, coins: { coin: -5 } }],
    ['two coins changed, so it was no simple trade', { sol: -1, coins: { one: 5, two: 5 } }],
    ['it only changed SOL into dollars', { sol: -1, coins: { [USDC]: 100 } }],
    ['it failed', { sol: -2, coins: { coin: 5 }, err: { InstructionError: [] } }],
  ] satisfies [string, Made][])('is not fooled when %s', (_why, made) => {
    expect(tradeIn(transaction(made), ME, 100)).toBeNull()
  })
  it('a transfer without money is never a trade, whatever it holds', () =>
    holds(
      fc.record({ amount: fc.double({ min: -1e9, max: 1e9, noNaN: true }), isMine: fc.boolean() }),
      ({ amount, isMine }) => {
        const made = transaction({ signer: isMine ? ME : OTHER, coins: { coin: amount } })
        expect(tradeIn(made, ME, 100)).toBeNull()
      },
    ))
  it('survives answers that make no sense', () => {
    for (const nonsense of [null, 7, [], {}, { meta: null }, { meta: { err: null } }])
      expect(tradeIn(nonsense, ME, 100)).toBeNull()
    expect(readSignatures({})).toEqual([])
    expect(
      readSignatures([
        { signature: 'good', blockTime: 5, err: null },
        { signature: 'failed', blockTime: 5, err: {} },
        { signature: 'no time', blockTime: null, err: null },
      ]),
    ).toEqual([{ signature: 'good', at: 5_000 }])
  })
  it('puts answers back in the order of the questions', async () => {
    const answers = [
      { id: 1, result: 'second' },
      { id: 0, result: 'first' },
    ]
    const ask = vi.fn(async () => Response.json(answers))
    const questions = ['a', 'b', 'c'].map((method) => ({ method, params: [] }))
    expect(await readMany(questions, ask)).toEqual(['first', 'second', null])
  })
})

describe('the list', () => {
  it('reads an export and plain lines, once each, and leaves out other chains', () => {
    const text = `[{ "trackedWalletAddress": "${ME}", "name": "sun 1", "emoji": "x" }]
${OTHER}\tmoon_FOMO
${ME} again
0x${'1'.repeat(40)}\tsomeone_eth
SERIOUS WALLETS`
    expect(parseWallets(text)).toEqual({
      wallets: [
        { address: ME, label: 'sun 1' },
        { address: OTHER, label: 'moon_FOMO' },
      ],
      skipped: 1,
    })
  })
  it('counts several wallets of one person once, by the names the user gave them', () => {
    const people = (labels: string[]) =>
      new Set(labels.map((label) => personOf({ label, address: ME }))).size
    expect(people(['sun 1', 'sun 3', 'SunMain'])).toBe(1)
    expect(people(['moon_FOMO', 'moon'])).toBe(1)
    expect(people(['NEW Fox', 'FOX (multi)', 'fox side 2'])).toBe(1)
    expect(people(['apple', 'apples', 'zed', 'main'])).toBe(4)
    expect(personOf({ label: '123', address: ME })).toBe(ME)
  })
})

const wallet = (address: string, over: Partial<TrackedWallet> = {}): TrackedWallet => ({
  ...{ address, label: address, sources: ['user'], status: 'on', note: '' },
  ...{ trades30d: 0, split: {}, addedAt: NOW - DAY, readTo: 0 },
  ...over,
})
const trade = (over: Partial<WalletTrade> = {}): WalletTrade => ({
  ...{ signature: 's', wallet: ME, mint: 'coin', side: 'buy', at: NOW - HOUR, seenAt: NOW },
  ...{ tokens: 100, priceUsd: 1, amountUsd: 100 },
  ...over,
})

describe('who counts', () => {
  const many = (count: number, mint = 'pump', gap = HOUR) =>
    Array.from({ length: count }, (_, index) => trade({ mint, at: NOW - index * gap }))
  const judge = (trades: WalletTrade[], status: TrackedWallet['status'] = 'candidate') =>
    judgeWallet({ status }, trades, new Map([['pump', 'pump-fun']]), (id) => id === 'pump-fun', NOW)
      .status
  it.each([
    ['on', 'it trades enough in the right coins', many(WALLET_RULES.leastTrades)],
    ['candidate', 'one trade is missing', many(WALLET_RULES.leastTrades - 1)],
    ['on', 'four in five trades fit', [...many(80), ...many(20, 'other')]],
    ['candidate', 'fewer than that fit', [...many(79), ...many(21, 'other')]],
    [
      'candidate',
      'its trades are too old',
      many(40).map((old) => ({ ...old, at: NOW - 31 * DAY })),
    ],
    ['dropped', 'it trades like a program', many(WALLET_RULES.mostTradesPerDay + 1, 'pump', 1_000)],
  ])('%s when %s', (status, _why, trades) => {
    expect(judge(trades)).toBe(status)
  })
  it('what the user switched off stays off', () => {
    expect(judge(many(50), 'off')).toBe('off')
  })
})

describe('what they are in', () => {
  const wallets = new Map(
    [
      wallet('one', { label: 'sun 1' }),
      wallet('two', { label: 'sun 2' }),
      wallet('three', { label: 'zed' }),
      wallet('new', { status: 'candidate' }),
    ].map((entry) => [entry.address, entry]),
  )
  const look = (trades: Partial<WalletTrade>[]) =>
    interestIn(trades.map(trade), wallets, NOW).get('coin')
  it('counts people, not wallets, and only those that count', () => {
    const buys = ['one', 'two', 'three', 'new', 'stranger'].map((address) => ({ wallet: address }))
    expect(look(buys)).toMatchObject({ bought: 2, holding: 2, selling: 0 })
    expect(look([{ wallet: 'new' }])).toBeUndefined()
  })
  it('knows who sold, and who sold everything', () => {
    const buy = { wallet: 'one', at: NOW - 5 * HOUR }
    const sale = (tokens: number, at = NOW - HOUR / 2) => ({
      ...{ wallet: 'one', side: 'sell' as const, tokens, at },
    })
    expect(look([buy, sale(50)])).toMatchObject({ bought: 1, holding: 1, selling: 1 })
    expect(look([buy, sale(100)])).toMatchObject({ holding: 0, selling: 1 })
    expect(look([buy, sale(100, NOW - 2 * HOUR)])).toMatchObject({ holding: 0, selling: 0 })
    expect(look([sale(100)])).toBeUndefined()
  })
  it('moves a coin up only a little, and not while they are selling', () => {
    const rank = (holding: number, selling: number) =>
      priorityOf({
        candidate: candidate({
          wallets: { bought: 5, holding, confirmed: 0, selling, lastBuyAt: NOW },
        }),
        ...{ score: { total: 50, parts: [] }, signals: [] },
      })
    const without = rank(0, 0)
    expect(rank(1, 0) - without).toBe(3)
    expect(rank(50, 0) - without).toBe(9)
    expect(rank(1, 2) - without).toBe(0)
  })
})

describe('following them', () => {
  const postgres = new MemoryDatabase()
  beforeAll(async () => {
    await postgres.start()
  }, 60_000)
  afterAll(() => postgres.stop())

  it('reads, keeps and counts trades, and knows them again after a restart', async () => {
    const start = Date.now()
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    store.saveWallet(wallet(ME, { status: 'candidate', label: 'zed' }))
    const clock = { now: start }
    const times = Array.from({ length: 25 }, (_, index) => ({
      ...{
        signature: `sign ${index}`,
        blockTime: Math.floor(start / 1000) - 60 * index,
        err: null,
      },
    }))
    const read = vi.fn(async (questions: { method: string; params: unknown[] }[]) =>
      questions.map(({ method }) =>
        method === 'getSignaturesForAddress'
          ? times
          : transaction({ sol: -1, coins: { [`${'C'.repeat(36)}pump`]: 10 } }),
      ),
    )
    const watch = new WalletWatch({
      ...{ store, read, now: () => clock.now, solUsd: () => 100 },
      settings: () => DEFAULT_SETTINGS,
      launchpadsOf: async (mints) => new Map(mints.map((mint) => [mint, 'pump-fun'])),
    })
    // Look, read a few at a time, judge. Then the same again, which must not read anything twice.
    for (const _round of Array(10).keys()) {
      await watch.work()
      clock.now += 1_000 + _round
    }
    expect(watch.waiting).toBe(0)
    expect(store.wallets().get(ME)).toMatchObject({ status: 'on', trades30d: 25 })
    expect(watch.popular).toEqual([`${'C'.repeat(36)}pump`])
    clock.now += 5 * 60_000
    const before = read.mock.calls.length
    await watch.work()
    await watch.work()
    expect(read.mock.calls.length).toBe(before + 1)
    await store.settle()
    expect(await postgres.count('wallet_trades')).toBe(25)
    expect(store.health.issues).toBe(0)
    await store.close()

    const again = new Store(':memory:', { database: postgres.connect().database })
    await again.open()
    expect(again.walletTrades()).toHaveLength(25)
    expect(again.wallets().get(ME)!.readTo).toBeGreaterThan(start - 2 * 60_000)
    await again.close()
  })
  it('loses nothing when the server refuses, says so, and leaves it alone for a minute', async () => {
    const store = new Store(':memory:')
    vi.spyOn(store, 'hasReadHistory', 'get').mockReturnValue(true)
    store.saveWallet(wallet(ME))
    const clock = { now: NOW }
    const signed = [{ signature: 'one', blockTime: Math.floor(NOW / 1000), err: null }]
    const read = vi.fn(
      async ([question]: { method: string; params: unknown[] }[]): Promise<unknown[]> => {
        if (question!.method === 'getTransaction') throw new Error('HTTP 429 from Solana')
        return [signed]
      },
    )
    const watch = new WalletWatch({
      ...{ store, read, now: () => clock.now, solUsd: () => 100 },
      ...{ settings: () => DEFAULT_SETTINGS, launchpadsOf: async () => new Map() },
    })
    await watch.work()
    clock.now += 1_000
    await watch.work()
    expect(watch.problem).toMatch(/busy/)
    expect(watch.waiting).toBe(1)
    const asked = read.mock.calls.length
    clock.now += 30_000
    await watch.work()
    expect(read.mock.calls.length).toBe(asked)
    read.mockResolvedValue([transaction({ sol: -1, coins: { coin: 5 } })])
    clock.now += 31_000
    await watch.work()
    clock.now += 1_000
    await watch.work()
    expect(watch.problem).toBeNull()
    expect(store.walletTrades()).toHaveLength(1)
  })
  it('asks again about a transaction the server did not have yet, and gives up in the end', async () => {
    const store = new Store(':memory:')
    vi.spyOn(store, 'hasReadHistory', 'get').mockReturnValue(true)
    const reported = vi.spyOn(store, 'reportIssue')
    store.saveWallet(wallet(ME))
    const clock = { now: NOW }
    const answers: unknown[] = [null, null, transaction({ sol: -1, coins: { coin: 5 } })]
    const signed = ['late', 'never'].map((signature) => ({
      ...{ signature, blockTime: Math.floor(NOW / 1000), err: null },
    }))
    const read = async ([question]: {
      method: string
      params: unknown[]
    }[]): Promise<unknown[]> =>
      question!.method === 'getSignaturesForAddress'
        ? [signed]
        : [question!.params[0] === 'late' ? answers.shift() : null]
    const watch = new WalletWatch({
      ...{ store, read, now: () => clock.now, solUsd: () => 100 },
      ...{ settings: () => DEFAULT_SETTINGS, launchpadsOf: async () => new Map() },
    })
    for (const turn of Array(12).keys()) {
      await watch.work()
      clock.now = NOW + (turn + 1) * 1_000
    }
    expect(store.walletTrades()).toHaveLength(1)
    expect(watch.waiting).toBe(0)
    expect(reported).toHaveBeenCalledTimes(1)
  })
  it('gives every wallet its turn, however many transactions another one has', async () => {
    const store = new Store(':memory:')
    vi.spyOn(store, 'hasReadHistory', 'get').mockReturnValue(true)
    for (const address of [ME, OTHER]) store.saveWallet(wallet(address))
    const clock = { now: NOW }
    const signed = (name: string, count: number, ago: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...{ signature: `${name} ${index}`, err: null },
        blockTime: Math.floor(NOW / 1000) - ago - index * 60,
      }))
    const asked: unknown[] = []
    const read = async (questions: { method: string; params: unknown[] }[]) => {
      if (questions[0]!.method === 'getSignaturesForAddress')
        return [signed('busy', 300, 0), signed('quiet', 3, 90_000)]
      asked.push(questions[0]!.params[0])
      return [null]
    }
    const watch = new WalletWatch({
      ...{ store, read, now: () => clock.now, solUsd: () => 100 },
      ...{ settings: () => DEFAULT_SETTINGS, launchpadsOf: async () => new Map() },
    })
    await watch.work()
    clock.now += 1_000
    await watch.work()
    expect(asked).toEqual(['busy 0', 'quiet 0', 'busy 1', 'quiet 1', 'busy 2', 'quiet 2'])
  })
  it('gives up on a wallet that strangers flood with coins', async () => {
    const store = new Store(':memory:')
    vi.spyOn(store, 'hasReadHistory', 'get').mockReturnValue(true)
    store.saveWallet(wallet(ME))
    const flood = Array.from({ length: 1_000 }, (_, index) => ({
      ...{ signature: `s${index}`, blockTime: Math.floor(NOW / 1000) - index, err: null },
    }))
    const watch = new WalletWatch({
      ...{ store, read: async () => [flood], now: () => NOW, solUsd: () => 100 },
      ...{ settings: () => DEFAULT_SETTINGS, launchpadsOf: async () => new Map() },
    })
    await watch.work()
    expect(store.wallets().get(ME)).toMatchObject({ status: 'dropped' })
    expect(watch.waiting).toBe(0)
  })
})
