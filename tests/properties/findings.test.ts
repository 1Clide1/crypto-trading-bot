import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allowedChanges, rangesFor } from '../../server/agents/tuning.ts'
import { factCheck } from '../../server/engine/funnel.ts'
import { linkedSharePct } from '../../server/engine/linkedWallets.ts'
import { applyRugcheck } from '../../server/engine/map.ts'
import { mark, sell } from '../../server/engine/paper.ts'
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

/**
 * Rules the app breaks today. Each test is written the right way round and marked `fails`, so it
 * goes red as soon as the rule holds. Then remove `.fails`, and it guards the fix.
 */
describe('open findings', () => {
  it.fails('a sale never brings more than the pool holds', () =>
    holds(fc.record({ poolUsd: anySize(0.01, 1e6), priceUsd: between(0.01, 2) }), (market) => {
      const tick = { mint: position().mint, liquidityUsd: market.poolUsd, at: START + 1 }
      const held = mark(position(), { ...tick, priceUsd: market.priceUsd })
      const all = { sellFraction: 1, reason: 'stop' as const, detail: '' }
      const { netUsd } = sell(held, all, DEFAULT_SETTINGS, START + 1).fill
      expect(netUsd).toBeLessThanOrEqual(market.poolUsd / 2)
    }),
  )
  it.fails('a RugCheck report without the authorities leaves them unknown', () => {
    const unknown = candidate({ mintAuthorityDisabled: null, freezeAuthorityDisabled: null })
    expect(applyRugcheck(unknown, { token: {} })).toMatchObject({
      mintAuthorityDisabled: null,
      freezeAuthorityDisabled: null,
    })
  })
  it.fails('an unreadable list of linked wallets is unknown, not 0%', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ message: 'try again later' }))
    const report = { tokenProgram: 'program', token: { supply: 1e9 } }
    expect(await linkedSharePct('unreadable', report)).toBeNull()
  })
  it.fails('unknown top holders or linked wallets do not pass the last safety check', () => {
    const check = (over: Parameters<typeof candidate>[0]) =>
      factCheck(candidate(over), DEFAULT_SETTINGS, START)
    expect(check({ topHoldersPct: null })).not.toBeNull()
    expect(check({ bundledPct: null })).not.toBeNull()
  })
  it.fails('agents never loosen a safety filter, also when it is not a whole number', () =>
    holds(fc.tuple(between(5, 100), between(-1e9, 1e9)), ([maxTopHoldersPct, wanted]) => {
      const user = { ...DEFAULT_SETTINGS, maxTopHoldersPct }
      const changed = allowedChanges(user, { maxTopHoldersPct: wanted }).maxTopHoldersPct
      expect(changed ?? 0).toBeLessThanOrEqual(rangesFor(user).maxTopHoldersPct[1])
    }),
  )
  it.fails('a coin whose cost could not be quoted is not bought', async () => {
    const world = new DeskWorld()
    world.costPct = async () => null
    await world.offerOne()
    expect(world.desk.positions).toHaveLength(0)
  })
  it.fails(
    'a trade left open by a crash is not sold at the price from before the crash',
    async () => {
      const world = new DeskWorld()
      await world.offerOne()
      world.crash(5 * HOUR)
      world.prices.set('CoinA', null)
      await world.tick()
      const [trade] = world.store.trades()
      expect(trade?.exitReason).not.toBe('stale-data')
    },
  )
  it.fails('a coin whose price disappears is not booked at its last good price', async () => {
    const world = new DeskWorld()
    await world.offerOne()
    world.prices.set('CoinA', null)
    await world.tick(MIN)
    expect(world.store.trades()[0]?.pnlPct ?? -100).toBeLessThan(-50)
  })
  it.fails(
    'a new day resets the daily loss limit, also when the app was closed at midnight',
    async () => {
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
    },
  )
  it.fails('a late warning about manipulation still sells after Stop', async () => {
    const world = new DeskWorld()
    await world.offerOne([answer('claude')], true)
    world.desk.stop()
    await world.secondOpinion([answer('grok', 0.5, 0.95)])
    expect(world.desk.positions).toHaveLength(0)
  })
})
