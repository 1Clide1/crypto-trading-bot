import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PriceGuard } from '../../server/engine/priceGuard.ts'
import { DeskWorld } from './deskWorld.ts'

const HOUR = 60 * 60_000
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => void vi.useRealTimers())

async function holding(world = new DeskWorld()) {
  await world.offerOne()
  if (world.desk.positions.length !== 1) throw new Error('The test needs an open trade.')
  return world
}

/** Marked `fails` until each is fixed. Then remove `.fails`, and it guards the fix. */
describe('findings of the second review', () => {
  it.fails('a trade that loses everything is still recorded', async () => {
    const world = await holding()
    world.prices.set('CoinA', 0.000_000_1)
    await world.tick()
    expect(world.desk.positions).toHaveLength(0)
    expect(world.store.trades()).toHaveLength(1)
    expect(world.store.health.issues).toBe(0)
  })
  it.fails(
    'one reading of no liquidity does not sell anything while the price is the same',
    async () => {
      const world = await holding()
      world.liquidityUsd = 0
      await world.tick()
      expect(world.desk.positions).toHaveLength(1)
    },
  )
  it.fails('the time the app was off does not count towards writing a coin off', async () => {
    const world = await holding()
    world.crash(25 * HOUR)
    world.prices.set('CoinA', null)
    await world.tick()
    expect(world.desk.positions).toHaveLength(1)
  })
  it.fails(
    'close everything sells the real coin, also when the paper price is missing',
    async () => {
      const world = new DeskWorld()
      const paperSold = vi.fn(() => Promise.resolve())
      world.live = { paperBought: () => Promise.resolve(), paperSold }
      world.crash()
      await holding(world)
      world.prices.set('CoinA', null)
      await world.tick(61_000)
      world.desk.kill()
      expect(paperSold).toHaveBeenCalled()
    },
  )
  it.fails('one wrong low price read by two callers at once does not confirm a fall', () => {
    const guard = new PriceGuard()
    const at = (priceUsd: number) => ({ mint: 'coin', priceUsd, liquidityUsd: null, at: 0 })
    guard.accept(at(1), 0)
    expect(guard.accept(at(0.001), 5_000, at(1))).toBe(false)
    expect(guard.accept(at(0.001), 5_100, at(1))).toBe(false)
  })
})
