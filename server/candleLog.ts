import {
  BAR_MS,
  LOOKBACK_MS,
  benchmarkHistory,
  candlePage,
  checkSeries,
  quickPoolOf,
} from './engine/candles.ts'
import type { BarSize, BenchmarkAsset, CandleBar, HistoryOpts, PoolRef } from './engine/candles.ts'
import type { CandleRecord, HistoryNeed } from './db/candles.ts'
import type { Store } from './store.ts'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
/** Five minutes for day trades, hours and days for longer ones. */
export const KEPT_SIZES: BarSize[] = ['5m', '1h', '1d']
const COIN_AGAIN_MS = 7 * DAY
const BENCHMARK_AGAIN_MS = DAY
const RETRY_MS = 10 * 60_000
const NOTHING_TO_DO_MS = 10 * 60_000
/** The largest page of the source. A shorter one is the last. */
export const PAGE = 1_000
const PER_RECORD = 500
/** Every so many turns a coin that was filtered out comes first. */
const KEPT_TURNS = 3
const SIDES = ['kept', 'filtered'] as const
const BENCHMARKS: BenchmarkAsset[] = ['BTC', 'SOL']

interface CandleDeps {
  store: Pick<Store, 'saveCandles' | 'historiesNeeded' | 'benchmarkReadAt' | 'settle' | 'health'>
  pool?: (mint: string) => Promise<PoolRef | null>
  page?: (pool: PoolRef, size: BarSize, before: number) => Promise<unknown[]>
  benchmark?: (
    asset: BenchmarkAsset,
    opts: HistoryOpts,
  ) => Promise<Pick<Awaited<ReturnType<typeof benchmarkHistory>>, 'sizes' | 'problems'>>
  now?: () => number
}

/**
 * The candle of the moment it was asked for still changes, and what is saved is never replaced. By
 * the time it is saved that candle may be over, but what was read of it is not.
 */
const finishedBy = (askedAt: number, bars: CandleBar[], size: BarSize) =>
  bars.filter(({ t: startedAt }) => startedAt + BAR_MS[size] <= askedAt)

const isBusySource = (error: unknown) =>
  error instanceof Error && error.message.startsWith('HTTP 429')

/**
 * Reads up to six months of candles, one page at a time and only when nothing else needs the free
 * source. Every page is saved at once, so after a restart it goes on where it was. Coins that failed
 * since are read as well, because leaving them out makes any test look too good.
 */
export class CandleLog {
  #deps: CandleDeps
  #stop = new AbortController()
  #isBusy = false
  #turn = 0
  #isLookedUp = false
  #notBefore = new Map<string, number>()
  /** How often in a row a coin gave trouble. */
  #troubles = new Map<string, number>()
  #pools = new Map<string, PoolRef>()
  /** Newer candles of a history that was read before. Saved once they reach what is known. */
  #newer = new Map<string, CandleBar[]>()
  constructor(deps: CandleDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()
  stop() {
    this.#stop.abort()
  }

  async work(): Promise<void> {
    if (this.#isBusy || this.#stop.signal.aborted || !this.#deps.store.health.isUp) return
    this.#isBusy = true
    try {
      const asset = BENCHMARKS.find((name) => this.#isDue(name))
      if (asset) return await this.#readBenchmark(asset)
      if (!this.#isDue('coins')) return
      const waiting = [...this.#notBefore.keys()].filter((name) => !this.#isDue(name))
      // A coin that was just looked up keeps its turn, for its first page.
      if (!this.#isLookedUp) this.#turn++
      const sides = this.#turn % KEPT_TURNS ? SIDES : SIDES.toReversed()
      const ask = (side: (typeof SIDES)[number]) =>
        this.#deps.store.historiesNeeded(this.#now() - COIN_AGAIN_MS, waiting, side)
      const next = (await ask(sides[0]))[0] ?? (await ask(sides[1]))[0]
      if (!next) this.#wait('coins', NOTHING_TO_DO_MS)
      else
        await this.#readPage(next).catch((error: unknown) => {
          // It asked others to wait, which says nothing about this coin. Blaming the coin left most
          // histories half read for up to a day.
          if (isBusySource(error)) throw error
          const troubles = this.#troubles.get(next.mint) ?? 0
          this.#troubles.set(next.mint, troubles + 1)
          // Longer each time, so a few coins that never work do not take every turn.
          this.#wait(next.mint, Math.min(DAY, RETRY_MS * 2 ** troubles))
          throw error
        })
      // The next page starts where this one ends, so it has to be in the database first.
      await this.#deps.store.settle()
    } finally {
      this.#isBusy = false
    }
  }
  #isDue = (name: string) => this.#now() >= (this.#notBefore.get(name) ?? 0)
  #wait = (name: string, ms: number) => void this.#notBefore.set(name, this.#now() + ms)

  async #readBenchmark(asset: BenchmarkAsset) {
    this.#wait(asset, RETRY_MS)
    const readAt = await this.#deps.store.benchmarkReadAt(asset)
    const now = this.#now()
    if (readAt !== null && now - readAt < BENCHMARK_AGAIN_MS)
      return this.#wait(asset, readAt + BENCHMARK_AGAIN_MS - now)
    const { sizes, problems } = await (this.#deps.benchmark ?? benchmarkHistory)(asset, {
      ...{ signal: this.#stop.signal, now, sizes: KEPT_SIZES },
      // Again from the day it ended in.
      lookbackMs: readAt === null ? LOOKBACK_MS : Math.min(LOOKBACK_MS, now - readAt + DAY),
    })
    const isWhole = !problems.length && !this.#stop.signal.aborted
    for (const size of KEPT_SIZES) {
      const { bars, stoppedBecause } = sizes[size]
      // Coinbase counts coins, not dollars.
      const inCoins = finishedBy(now, bars, size).map((bar) => ({ ...bar, v: null }))
      const series = { mint: null, benchmark: asset, source: 'coinbase' } as const
      this.#save(series, size, inCoins, isWhole ? stoppedBecause : null)
    }
    if (isWhole) this.#wait(asset, BENCHMARK_AGAIN_MS)
  }

  async #readPage({ mint, minutes, readAt, oldest, newest }: HistoryNeed) {
    const size = KEPT_SIZES.find((kept) => BAR_MS[kept] === minutes * 60_000)!
    const series = { mint, benchmark: null, source: 'geckoterminal' } as const
    const pool = this.#pools.get(mint) ?? (await (this.#deps.pool ?? quickPoolOf)(mint))
    if (!pool) return this.#save(series, size, [], 'no pool')
    const isNew = !this.#pools.has(mint)
    this.#pools.set(mint, pool)
    // One question a turn. The next turn asks for the first page.
    this.#isLookedUp = isNew
    if (isNew) return
    const key = `${mint}:${size}`
    const gathered = this.#newer.get(key) ?? []
    const isUpdate = readAt !== null && newest !== null
    const before = (isUpdate ? gathered[0]?.t : oldest) ?? this.#now()
    const askedAt = this.#now()
    const rows = await (this.#deps.page ?? candlePage)(pool, size, before)
    this.#troubles.delete(mint)
    const wantedFrom = isUpdate ? newest : this.#now() - LOOKBACK_MS
    const { bars } = checkSeries(rows, size, this.#now())
    const own = finishedBy(askedAt, bars, size).filter(
      ({ t: at }) => at >= wantedFrom && at < before,
    )
    // A page without anything older would be asked for again and again.
    const isLast = rows.length < PAGE || !own.length || bars[0]!.t <= wantedFrom
    // The time the newest candles were asked for, or earlier. After that nothing is known of the coin.
    const readUntil = (isUpdate ? gathered.at(-1)?.t : oldest === null ? null : newest) ?? askedAt
    if (!isUpdate)
      return this.#save(series, size, own, isLast ? 'read to the start' : null, readUntil)
    if (!isLast) return void this.#newer.set(key, [...own, ...gathered])
    this.#newer.delete(key)
    this.#save(series, size, [...own, ...gathered], 'brought up to date', readUntil)
  }

  /** With a note, the history counts as read. */
  #save(
    series: Pick<CandleRecord, 'mint' | 'benchmark' | 'source'>,
    size: BarSize,
    bars: CandleBar[],
    note: string | null,
    readAt = this.#now(),
  ) {
    const parts = Array.from(
      { length: Math.max(1, Math.ceil(bars.length / PER_RECORD)) },
      (_, part) => bars.slice(part * PER_RECORD, (part + 1) * PER_RECORD),
    )
    for (const [index, part] of parts.entries()) {
      const isRead = note !== null && index === parts.length - 1
      if (!part.length && !isRead) continue
      this.#deps.store.saveCandles({
        ...series,
        minutes: BAR_MS[size] / 60_000,
        bars: part.map((bar) => ({
          ...{ at: bar.t, open: bar.o, high: bar.h, low: bar.l, close: bar.c, volumeUsd: bar.v },
        })),
        read: isRead ? { at: readAt, note } : null,
      })
    }
  }
}
