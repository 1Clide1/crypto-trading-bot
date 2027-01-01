import type { FeedCoin } from '../../shared/types.ts'

export const SORT_LABELS = {
  mcapUsd: 'Market cap',
  liquidityUsd: 'Liquidity',
  priceUsd: 'Price',
} as const
export type SortColumn = keyof typeof SORT_LABELS
export interface FeedSort {
  column: SortColumn
  isHighestFirst: boolean
}

/** One click: highest first. Another: lowest first. A third: the order of the feed again. */
export function nextSort(now: FeedSort | null, column: SortColumn): FeedSort | null {
  if (now?.column !== column) return { column, isHighestFirst: true }
  return now.isHighestFirst ? { column, isHighestFirst: false } : null
}

type Sortable = Pick<FeedCoin, SortColumn>
/** A value that is not known stands last, whichever way it is sorted. */
export function sortFeed<Coin extends Sortable>(coins: Coin[], sort: FeedSort | null): Coin[] {
  if (!sort) return coins
  const { column, isHighestFirst } = sort
  const isKnown = (coin: Coin) => Number.isFinite(coin[column])
  return [
    ...coins
      .filter(isKnown)
      .toSorted((left, right) => (right[column] - left[column]) * (isHighestFirst ? 1 : -1)),
    ...coins.filter((coin) => !isKnown(coin)),
  ]
}
