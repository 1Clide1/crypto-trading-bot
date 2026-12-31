import type { Bar } from '../shared/types.ts'

/** Prices of the last minute come from the feed, so candles this old still draw a full chart. */
const FRESH_MS = 3 * 60_000
/** The free source allows few questions, and other checks use it too. */
const EVERY_MS = 12_000
/** How many coins from the top of the feed are ready before anyone opens them. */
const AHEAD = 8
const MOST_KEPT = 60

interface ChartDeps {
  /** isUrgent: someone is looking at it, so it does not wait for its turn. */
  read: (mint: string, pool: string | null, isUrgent: boolean) => Promise<Bar[]>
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

  /** What is known already, or null. Never waits. */
  ready(mint: string): Bar[] | null {
    const kept = this.#kept.get(mint)
    return kept && this.#now() - kept.at < FRESH_MS ? kept.bars : null
  }

  async load(mint: string, pool: string | null, isUrgent = true): Promise<Bar[]> {
    const bars = await this.#deps.read(mint, pool, isUrgent)
    if (!bars.length) return this.ready(mint) ?? []
    this.#kept.delete(mint)
    this.#kept.set(mint, { bars, at: this.#now() })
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
