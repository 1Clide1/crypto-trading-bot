import { CHART_RANGES } from '../shared/chartRanges.ts'
import type { ChartRange } from '../shared/chartRanges.ts'
import type { Bar } from '../shared/types.ts'

/** The free source allows few questions, and other checks use it too. */
const EVERY_MS = 12_000
/** How many coins from the top of the feed are ready before anyone opens them. */
const AHEAD = 8
const MOST_KEPT = 60

interface ChartDeps {
  /** isUrgent: someone is looking at it, so it does not wait for its turn. */
  read: (mint: string, pool: string | null, isUrgent: boolean, range: ChartRange) => Promise<Bar[]>
  /** The coins at the top of the feed, best first. */
  next: () => { mint: string; pool: string | null }[]
  now?: () => number
}

/** Keeps the candles of coins that are likely to be opened next, so their charts show at once. */
export class Charts {
  #deps: ChartDeps
  #kept = new Map<string, { bars: Bar[]; at: number }>()
  #askedAt = 0
  #isBusy = false
  constructor(deps: ChartDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /**
   * What is known already, or null. Never waits. The newest prices come from the feed, so candles
   * that are a little old still draw a full chart.
   */
  ready(mint: string, range: ChartRange = 'day'): Bar[] | null {
    const kept = this.#kept.get(`${range}:${mint}`)
    return kept && this.#now() - kept.at < CHART_RANGES[range].freshMs ? kept.bars : null
  }

  async load(
    mint: string,
    pool: string | null,
    isUrgent = true,
    range: ChartRange = 'day',
  ): Promise<Bar[]> {
    const key = `${range}:${mint}`
    const bars = await this.#deps.read(mint, pool, isUrgent, range)
    if (!bars.length) return this.ready(mint, range) ?? []
    this.#kept.delete(key)
    this.#kept.set(key, { bars, at: this.#now() })
    const [oldest] = this.#kept.keys()
    if (this.#kept.size > MOST_KEPT && oldest) this.#kept.delete(oldest)
    return bars
  }

  /** Loads one coin ahead of time, when it is time for the next. */
  async work(): Promise<void> {
    if (this.#isBusy || this.#now() - this.#askedAt < EVERY_MS) return
    const next = this.#deps
      .next()
      .slice(0, AHEAD)
      .find(({ mint }) => !this.ready(mint))
    if (!next) return
    this.#isBusy = true
    this.#askedAt = this.#now()
    try {
      await this.load(next.mint, next.pool, false)
    } finally {
      this.#isBusy = false
    }
  }
}
