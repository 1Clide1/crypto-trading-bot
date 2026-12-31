import {
  compileTransaction,
  createTransactionMessage,
  getBase64Decoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import type { Address, Blockhash } from '@solana/kit'
import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allowedChanges, rangesFor } from '../../server/agents/tuning.ts'
import { factCheck } from '../../server/engine/funnel.ts'
import { linkedSharePct } from '../../server/engine/linkedWallets.ts'
import { applyRugcheck } from '../../server/engine/map.ts'
import { mark, sell } from '../../server/engine/paper.ts'
import { checkSwap } from '../../server/live/checkSwap.ts'
import { SOL } from '../../server/live/jupiter.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import { candidate, position } from '../engine/helpers.ts'
import { anySize, between, holds } from './check.ts'
import { DeskWorld, answer } from './deskWorld.ts'
import { START } from './inputs.ts'

const MIN = 60_000
const HOUR = 60 * MIN

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Rules the app broke until 30 December 2026. Each one failed before its fix. */
describe('findings of the first review', () => {
  it('a sale never brings more than the pool holds', () =>
    holds(fc.record({ poolUsd: anySize(0.01, 1e6), priceUsd: between(0.01, 2) }), (market) => {
      const tick = { mint: position().mint, liquidityUsd: market.poolUsd, at: START + 1 }
      // An empty pool is believed at the second reading.
      const once = mark(position(), { ...tick, priceUsd: market.priceUsd })
      const held = mark(once, { ...tick, priceUsd: market.priceUsd })
      const all = { sellFraction: 1, reason: 'stop' as const, detail: '' }
      const { netUsd } = sell(held, all, DEFAULT_SETTINGS, START + 1).fill
      expect(netUsd).toBeLessThanOrEqual(market.poolUsd / 2)
    }))
  it('a RugCheck report without the authorities leaves them unknown', () => {
    const unknown = candidate({ mintAuthorityDisabled: null, freezeAuthorityDisabled: null })
    expect(applyRugcheck(unknown, { token: {} })).toMatchObject({
      mintAuthorityDisabled: null,
      freezeAuthorityDisabled: null,
    })
  })
  it('an unreadable list of linked wallets is unknown, not 0%', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ message: 'try again later' }))
    const report = { tokenProgram: 'program', token: { supply: 1e9 } }
    expect(await linkedSharePct('unreadable', report)).toBeNull()
  })
  it('unknown top holders or linked wallets do not pass the last safety check', () => {
    const check = (over: Parameters<typeof candidate>[0]) =>
      factCheck(candidate(over), DEFAULT_SETTINGS, START)
    expect(check({ topHoldersPct: null })).not.toBeNull()
    expect(check({ bundledPct: null })).not.toBeNull()
  })
  it('agents never loosen a safety filter, also when it is not a whole number', () =>
    holds(fc.tuple(between(5, 100), between(-1e9, 1e9)), ([maxTopHoldersPct, wanted]) => {
      const user = { ...DEFAULT_SETTINGS, maxTopHoldersPct }
      const changed = allowedChanges(user, { maxTopHoldersPct: wanted }).maxTopHoldersPct
      expect(changed ?? 0).toBeLessThanOrEqual(rangesFor(user).maxTopHoldersPct[1])
    }))
  it('a coin whose cost could not be quoted is not bought', async () => {
    const world = new DeskWorld()
    world.costPct = async () => null
    await world.offerOne()
    expect(world.desk.positions).toHaveLength(0)
  })
  it('a trade left open by a crash is not sold at the price from before the crash', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.crash(5 * HOUR)
    world.prices.set('CoinA', null)
    await world.tick()
    const [trade] = world.store.trades()
    expect(trade?.exitReason).not.toBe('stale-data')
  })
  it('a coin whose price disappears is not booked at its last good price', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.prices.set('CoinA', null)
    await world.tick(MIN)
    expect(world.store.trades()[0]?.pnlPct ?? -100).toBeLessThan(-50)
  })
  it('a new day resets the daily loss limit, also when the app was closed at midnight', async () => {
    const world = new DeskWorld()
    world.store.saveAccount({
      strategy: 'scalp',
      startUsd: 100,
      cashUsd: 94,
      equityUsd: 94,
      dayStartEquityUsd: 100,
    })
    world.crash(24 * HOUR)
    await world.offerOne()
    expect(world.desk.positions).toHaveLength(1)
  })
  it('a coin that becomes worthless is booked as a total loss, not refused', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.prices.set('CoinA', 0.0000001)
    await world.tick()
    const [trade] = world.store.trades()
    expect(world.store.health.issues).toBe(0)
    expect(trade!.proceedsUsd).toBeGreaterThanOrEqual(0)
    expect(trade!.pnlPct).toBeLessThan(-99)
  })
  it('one reading of an empty pool sells nothing', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.liquidityUsd = 0
    await world.tick()
    expect(world.desk.positions).toHaveLength(1)
    world.liquidityUsd = 2e5
    await world.tick()
    expect(world.desk.positions).toHaveLength(1)
    expect(world.store.trades()).toEqual([])
  })
  it('time the app was off does not write a coin off', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.crash(48 * HOUR)
    world.prices.set('CoinA', null)
    await world.tick()
    expect(world.desk.positions).toHaveLength(1)
  })
  it('a source that is down does not write a coin off, but a silent coin does in a day', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.prices.set('CoinA', null)
    const rounds = (24 * HOUR) / 10_000 + 10
    const quietFor = (left: number): Promise<void> =>
      world.tick(10_000).then(() => (left > 1 ? quietFor(left - 1) : undefined))
    world.isSourceUp = false
    await quietFor(rounds)
    expect(world.desk.positions).toHaveLength(1)
    world.isSourceUp = true
    await quietFor(rounds)
    expect(world.store.trades()[0]).toMatchObject({ exitReason: 'stale-data', pnlPct: -100 })
  }, 30_000)
  it('closing everything also sells a real coin that has no price on paper', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    const [held] = world.desk.positions
    world.prices.set('CoinA', null)
    await world.tick(2 * MIN)
    world.desk.kill()
    expect(world.sold).toEqual([[held!.id, 1, true]])
  })
  it('a late warning about manipulation still sells after Stop', async () => {
    const world = new DeskWorld()
    await world.offerOne([answer('claude')], true)
    world.desk.stop()
    await world.secondOpinion([answer('grok', 0.5, 0.95)])
    expect(world.desk.positions).toHaveLength(0)
  })
  it('nothing is bought while the desk is paused because the models are out of usage', async () => {
    const world = new DeskWorld()
    world.desk.start()
    await world.scan()
    world.setModels(false)
    await world.tick()
    if (world.desk.pausedUntil === null) return
    await world.reply([answer('claude'), answer('grok')])
    expect(world.desk.positions).toHaveLength(0)
  })
  it('a swap is refused when the wallet balance cannot be read', async () => {
    const wallet = '11111111111111111111111111111112'
    const token = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
    const after = { owner: '11111111111111111111111111111111', lamports: 1, data: ['', 'base64'] }
    const bought = {
      owner: 'token program',
      lamports: 1,
      data: { parsed: { info: { mint: token, owner: wallet, tokenAmount: { amount: '500' } } } },
    }
    vi.stubGlobal('fetch', async (_url: string, { body }: { body: string }) => {
      const { method, params } = JSON.parse(body) as { method: string; params: unknown[] }
      if (method === 'getBalance') return Response.json({ result: { value: null } })
      if (method === 'getTokenAccountsByOwner') return Response.json({ result: { value: [] } })
      const { addresses } = (params[1] as { accounts: { addresses: string[] } }).accounts
      const accounts = addresses.map((address) => (address === wallet ? after : bought))
      return Response.json({ result: { value: { err: null, accounts } } })
    })
    const expected = { from: SOL, to: token, amount: 10_000_000n, atLeast: 400n }
    await expect(checkSwap(wallet, emptySwap(wallet), expected)).rejects.toThrow()
  })
})

/** A swap with no instructions, enough for the check to read. */
const emptySwap = (payer: string) =>
  getBase64Decoder().decode(
    getTransactionEncoder().encode(
      compileTransaction(
        pipe(
          createTransactionMessage({ version: 0 }),
          (message) => setTransactionMessageFeePayer(payer as Address, message),
          (message) =>
            setTransactionMessageLifetimeUsingBlockhash(
              {
                blockhash: '11111111111111111111111111111111' as Blockhash,
                lastValidBlockHeight: 1n,
              },
              message,
            ),
        ),
      ),
    ),
  )
