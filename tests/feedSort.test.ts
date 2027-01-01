import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { nextSort, sortFeed } from '../web/src/feedSort.ts'
import { holds } from './properties/check.ts'

const coin = (mcapUsd: number, liquidityUsd = 1, priceUsd = 1) => ({
  ...{ mcapUsd, liquidityUsd, priceUsd },
})
it('goes from highest to lowest to the order of the feed, and starts anew in another column', () => {
  const first = nextSort(null, 'mcapUsd')
  const second = nextSort(first, 'mcapUsd')
  expect(first).toEqual({ column: 'mcapUsd', isHighestFirst: true })
  expect(second).toEqual({ column: 'mcapUsd', isHighestFirst: false })
  expect(nextSort(second, 'mcapUsd')).toBeNull()
  expect(nextSort(second, 'priceUsd')).toEqual({ column: 'priceUsd', isHighestFirst: true })
})
it('puts the values in order, keeps every coin, and leaves the feed itself alone', () =>
  holds(fc.array(fc.double({ min: 0, max: 1e9, noNaN: true }), { maxLength: 40 }), (values) => {
    const coins = values.map((value) => coin(value))
    const highest = sortFeed(coins, { column: 'mcapUsd', isHighestFirst: true })
    const lowest = sortFeed(coins, { column: 'mcapUsd', isHighestFirst: false })
    const inOrder = values.toSorted((left, right) => left - right)
    expect(lowest.map(({ mcapUsd }) => mcapUsd)).toEqual(inOrder)
    expect(highest.map(({ mcapUsd }) => mcapUsd)).toEqual(inOrder.toReversed())
    expect(coins.map(({ mcapUsd }) => mcapUsd)).toEqual(values)
    expect(sortFeed(coins, null)).toBe(coins)
  }))
it('puts an unknown value last both ways', () => {
  const coins = [coin(Number.NaN), coin(2), coin(1)]
  for (const isHighestFirst of [true, false])
    expect(sortFeed(coins, { column: 'mcapUsd', isHighestFirst }).at(-1)!.mcapUsd).toBeNaN()
})
