import { BAR_MS, LOOKBACK_MS, benchmarkHistory, coinHistory } from './engine/candles.ts'
import type { BarSize, BenchmarkAsset, HistoryOpts, SizeHistory } from './engine/candles.ts'
import type { CandleRecord, HistoryNeed } from './db/candles.ts'
import type { Store } from './store.ts'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
/** Five minutes for day trades, hours and days for longer ones. */
export const KEPT_SIZES: BarSize[] = ['5m', '1h', '1d']
const COIN_AGAIN_MS = 7 * DAY
const BENCHMARK_AGAIN_MS = DAY
const RETRY_MS = 6 * HOUR
/** Read again where the last reading ended, because its newest candle was not finished. */
const OVERLAP_MS = DAY
const PER_RECORD = 500
const MOST_COINS = 50
const BENCHMARKS: BenchmarkAsset[] = ['BTC', 'SOL']

type Histories = Pick<Awaited<ReturnType<typeof coinHistory>>, 'sizes' | 'problems'>
interface CandleDeps {
  store: Pick<Store, 'saveCandles' | 'coinsNeedingCandles' | 'health'>
  coin?: (mint: string, opts: HistoryOpts) => Promise<Histories>
  benchmark?: (asset: BenchmarkAsset, opts: HistoryOpts) => Promise<Histories>
  now?: () => number
}

/**
 * Reads up to six months of candles, one coin after another, slowly enough for a free source.
 * Coins that failed since are read as well, because leaving them out makes any test look too good.
 */
export class CandleLog {
  #deps: CandleDeps
  #stop = new AbortController()
  #isBusy = false
  #notBefore = new Map<string, number>()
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
      const waiting = await this.#deps.store.coinsNeedingCandles(
        this.#now() - COIN_AGAIN_MS,
        MOST_COINS,
      )
      const coin = waiting.find(({ mint }) => this.#isDue(mint))
      if (coin) await this.#readCoin(coin)
      else this.#notBefore.set('coins', this.#now() + HOUR / 6)
    } finally {
      this.#isBusy = false
    }
  }
  #isDue = (name: string) => this.#now() >= (this.#notBefore.get(name) ?? 0)
  #options = (readAt: number | null): HistoryOpts => ({
    signal: this.#stop.signal,
    now: this.#now(),
    sizes: KEPT_SIZES,
    lookbackMs:
      readAt === null ? LOOKBACK_MS : Math.min(LOOKBACK_MS, this.#now() - readAt + OVERLAP_MS),
  })

  async #readBenchmark(asset: BenchmarkAsset) {
    this.#notBefore.set(asset, this.#now() + BENCHMARK_AGAIN_MS)
    const read = await (this.#deps.benchmark ?? benchmarkHistory)(asset, this.#options(null))
    if (read.problems.length) this.#notBefore.set(asset, this.#now() + RETRY_MS)
    this.#save({ mint: null, benchmark: asset, source: 'coinbase' }, read)
  }
  async #readCoin({ mint, readAt }: HistoryNeed) {
    this.#notBefore.set(mint, this.#now() + RETRY_MS)
    const read = await (this.#deps.coin ?? coinHistory)(mint, this.#options(readAt))
    this.#save({ mint, benchmark: null, source: 'geckoterminal' }, read)
  }

  /** What was read is kept, but only a reading without a problem counts as read. */
  #save(
    series: Pick<CandleRecord, 'mint' | 'benchmark' | 'source'>,
    { sizes, problems }: Histories,
  ) {
    const isWhole = !problems.length && !this.#stop.signal.aborted
    for (const size of KEPT_SIZES) {
      const history = sizes[size]
      const minutes = BAR_MS[size] / 60_000
      const bars = this.#finished(history, size)
      const parts = Array.from(
        { length: Math.max(1, Math.ceil(bars.length / PER_RECORD)) },
        (_, part) => bars.slice(part * PER_RECORD, (part + 1) * PER_RECORD),
      )
      for (const [index, part] of parts.entries()) {
        const isLast = isWhole && index === parts.length - 1
        if (!part.length && !isLast) continue
        this.#deps.store.saveCandles({
          ...series,
          minutes,
          bars: part.map((bar) => ({
            ...{ at: bar.t, open: bar.o, high: bar.h, low: bar.l, close: bar.c },
            // Coinbase counts coins, not dollars.
            volumeUsd: series.benchmark ? null : bar.v,
          })),
          read: isLast ? { at: this.#now(), note: noteOf(history) } : null,
        })
      }
    }
  }
  /** The candle of this moment still changes, and what is saved is never replaced. */
  #finished = ({ bars }: SizeHistory, size: BarSize) =>
    bars.filter(({ t: startedAt }) => startedAt + BAR_MS[size] <= this.#now())
}

const noteOf = ({ stoppedBecause, check }: SizeHistory) =>
  [
    stoppedBecause,
    `${check.gaps.length} gaps`,
    `${check.jumps.length} jumps`,
    `${check.rejected.length} candles refused`,
  ].join(', ')
