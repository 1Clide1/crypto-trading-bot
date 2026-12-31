import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screenPrices } from '../../server/coinFeed.ts'
import { resetHttpForTests } from '../../server/engine/http.ts'
import { priceGuard } from '../../server/engine/priceGuard.ts'
import { fetchPrices, rideAlong } from '../../server/engine/universe.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
/** Jupiter and nobody else: the second source is away. */
const setup = (answerTo: (ids: string[]) => { status: number; body: unknown; afterMs: number }) => {
  const asked: string[][] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const ids = new URL(url).searchParams.get('ids')?.split(',')
      if (!ids) return new Response('', { status: 500 })
      asked.push(ids)
      const { status, body, afterMs } = answerTo(ids)
      await new Promise((resolve) => setTimeout(resolve, afterMs))
      return new Response(JSON.stringify(body), { status })
    }),
  )
  /** What the watcher of an open trade learns, three seconds after the last time. */
  const tick = async () => {
    const answer = fetchPrices(['held'])
    await vi.advanceTimersByTimeAsync(3_000)
    return (await answer).map(({ priceUsd }) => priceUsd)
  }
  return { asked, tick }
}
const priced = (ids: string[], priceUsd: number) =>
  Object.fromEntries(ids.map((id) => [id, { usdPrice: priceUsd }]))

beforeEach(() => {
  resetHttpForTests()
  priceGuard.clear()
  vi.useFakeTimers({ now: NOON })
})
afterEach(() => {
  rideAlong([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('an open trade whose question others ride along with', () => {
  it('does not believe one wrong price because the answer was slow and the coin is on screen', async () => {
    const world = { priceUsd: 1, afterMs: 40 }
    const { tick } = setup((ids) => ({
      ...{ status: 200, body: priced(ids, world.priceUsd), afterMs: world.afterMs },
    }))
    expect(await tick()).toEqual([1])
    expect(await tick()).toEqual([1])
    Object.assign(world, { priceUsd: 0.01, afterMs: 1_700 })
    expect(await tick()).toEqual([])
    // The feed looks at the very same reading.
    expect((await screenPrices(['held']))?.get('held')).toBeUndefined()
    Object.assign(world, { priceUsd: 1, afterMs: 40 })
    // The right price is back, and the stop needs it now.
    expect(await tick()).toEqual([1])
  })
})

it('looking at the screen never changes what is believed about an open trade', async () => {
  // The same prices, once with someone looking after every answer and once without.
  const prices = [1, 1, 0.3, 1, 0.3, 0.3, 0.3, 2.5, 2.5, 0.3, 0.3, 1, 1]
  const run = async (isLooking: boolean) => {
    resetHttpForTests()
    priceGuard.clear()
    const queue = [...prices]
    const { tick } = setup((ids) => ({
      ...{ status: 200, body: priced(ids, queue.shift()!), afterMs: 1_700 },
    }))
    const seen: number[][] = []
    const watch = async (left: number): Promise<void> => {
      if (!left) return
      seen.push(await tick())
      if (isLooking) await screenPrices(['held'])
      await watch(left - 1)
    }
    await watch(prices.length)
    return seen
  }
  const alone = await run(false)
  expect(await run(true)).toEqual(alone)
  // Both a refusal and a believed fall took place, or this would prove nothing.
  expect(alone).toContainEqual([])
  expect(alone).toContainEqual([0.3])
})
