import type { ChartRange } from '../shared/chartRanges.ts'
import type {
  Bar,
  Candidate,
  EarlyRise,
  FeedCoin,
  PriceTick,
  TerminalState,
} from '../shared/types.ts'
import { LOOK_REASONS } from '../shared/looks.ts'
import type { LookReason } from '../shared/looks.ts'
import type { PageView } from './agents/pilot.ts'

/** What stays in sight above the coin that is opened. */
const ROWS_ABOVE = 3
/** Long enough for a person watching to see the pointer arrive before the page changes. */
const GESTURE_MS = 900
const BARS_MAX_AGE_MS = 30_000
/** An empty chart is tried again soon, and then less and less often. */
const BARS_MISSING_MS = 4_000
const BARS_SELDOM_MS = 5 * 60_000

interface TerminalDeps {
  rows: () => FeedCoin[]
  coin: (mint: string) => Promise<Candidate | null>
  bars: (mint: string, pool: string | null, range: ChartRange) => Promise<Bar[]>
  /** What is known without asking anyone, so the page can open at once. */
  known?: (mint: string, range: ChartRange) => { details: Candidate; bars: Bar[] } | null
  reasonOf?: (coin: Candidate) => LookReason | null
  /** How often coins with the same reason rose. */
  chanceOf?: (reason: LookReason) => string
  /** False as soon as the user takes over. */
  mayAct: () => boolean
  onChange: () => void
  gestureMs?: number
}

const FIRST_RISE: Record<EarlyRise, string> = {
  fine: 'fine',
  old: 'fine, it is old',
  jumped: 'worth $1M, treated as a scam',
  unchecked: 'not checked yet',
}
const opposite = (value: boolean | null) => (value === null ? 'unknown' : value ? 'no' : 'yes')
const percent = (value: number | null) => (value === null ? 'unknown' : `${value.toFixed(1)}%`)
const dollars = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`

const short = (usd: number) =>
  usd >= 1e6 ? `$${(usd / 1e6).toFixed(1)}M` : `$${Math.round(usd / 1e3)}K`
const change = (value: number | null) =>
  value === null ? '?' : `${value > 0 ? '+' : ''}${value.toFixed(1)}`
function lineOf(coin: FeedCoin): string {
  // Names are written by strangers, so only plain letters and numbers get through.
  const name = coin.symbol.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 14)
  const changes = [coin.change5mPct, coin.change1hPct, coin.change24hPct].map(change).join(' / ')
  const status = coin.status === 'close' ? `close ${coin.fitPct}%` : coin.status
  const people = coin.wallets?.bought ? `, ${coin.wallets.bought} known traders bought` : ''
  return `${name} ${short(coin.mcapUsd)}, ${changes}, ${coin.buys}-${coin.sells}, ${short(coin.liquidityUsd)}, ${Math.round(coin.priority)}, ${status}, ${coin.why}${people}`
}

/**
 * The app's own trading screen: a live feed, coin pages and charts on real market data. Agents
 * and the user work it through the same few actions, and its state is what the page shows.
 */
export class Terminal {
  state: TerminalState = { page: 'feed', scroll: 0, coin: null, pointer: null }
  #deps: TerminalDeps
  /** How often in a row the open coin had no candles. */
  #misses = 0
  #range: ChartRange = 'day'
  /** Replaced whenever another page is asked for. */
  #turn = Symbol()
  constructor(deps: TerminalDeps) {
    this.#deps = deps
  }

  #update(change: Partial<TerminalState>) {
    this.state = { ...this.state, ...change }
    this.#deps.onChange()
  }

  /** Moves the pointer to something on the page. False when the user took over meanwhile. */
  async gesture(target: string): Promise<boolean> {
    if (!this.#deps.mayAct()) return false
    this.#update({ pointer: { target, at: Date.now() } })
    await new Promise((resolve) => setTimeout(resolve, this.#deps.gestureMs ?? GESTURE_MS))
    return this.#deps.mayAct()
  }

  /** The whole feed in short lines, so one question is enough to go through all of it. */
  look(): PageView {
    const rows = this.#deps.rows()
    const usable = rows.filter(({ status }) => status !== 'done')
    const mint = this.state.page === 'coin' ? this.state.coin?.details.mint : undefined
    const open = rows.find((coin) => coin.mint === mint)
    return {
      page: this.state.page,
      ...(open ? { open: lineOf(open) } : {}),
      coins: usable.map((coin) => ({ mint: coin.mint, text: lineOf(coin) })),
    }
  }

  showFeed() {
    this.#turn = Symbol()
    this.#update({ page: 'feed', coin: null })
  }
  /** Moves the list to a coin, so someone watching sees which one is opened. */
  reveal(mint: string) {
    const row = this.#deps.rows().findIndex((coin) => coin.mint === mint)
    if (row >= 0) this.#update({ scroll: Math.max(0, row - ROWS_ABOVE) })
  }

  onPrices(prices: PriceTick[], now: number) {
    const open = this.state.coin
    if (!open) return
    const cutoff = now - 20 * 60_000
    const ticks = (open.ticks ?? []).filter(({ at }) => at >= cutoff)
    const tick = prices.find(({ mint }) => mint === open.details.mint)
    if (
      tick &&
      tick.at >= cutoff &&
      tick.at <= now &&
      tick.at > (ticks.at(-1)?.at ?? -Infinity) &&
      Number.isFinite(tick.priceUsd) &&
      tick.priceUsd > 0
    ) {
      ticks.push({ at: tick.at, priceUsd: tick.priceUsd })
    } else if (ticks.length === open.ticks?.length) return
    this.#update({
      coin: { ...open, ticks, openingPrice: open.openingPrice ?? ticks[0]?.priceUsd },
    })
  }

  #reasonOf = (coin: Candidate) => this.#deps.reasonOf?.(coin) ?? null
  #open(details: Candidate, bars: Bar[]) {
    this.#update({
      page: 'coin',
      coin: {
        ticks: [],
        ...(this.state.coin?.details.mint === details.mint
          ? { ticks: this.state.coin.ticks, openingPrice: this.state.coin.openingPrice }
          : {}),
        details,
        bars,
        range: this.#range,
        barsAt: Date.now(),
        reason: this.#reasonOf(details),
      },
    })
  }
  /** Another part of the same coin's history. Looking changes nothing, so anyone may at any time. */
  async showRange(range: ChartRange): Promise<void> {
    this.#range = range
    const open = this.state.coin
    if (!open) return
    const { mint, pairAddress } = open.details
    const known = this.#deps.known?.(mint, range)?.bars ?? []
    this.#misses = 0
    this.#update({ coin: { ...open, range, bars: known, barsAt: Date.now() } })
    if (known.length) return
    const bars = await this.#deps.bars(mint, pairAddress, range)
    const current = this.state.coin
    if (bars.length && current?.details.mint === mint && current.range === range)
      this.#update({ coin: { ...current, bars, barsAt: Date.now() } })
  }
  /** Opens a coin's page. Returns what it shows, or null when there is no data for it. */
  async showCoin(mint: string): Promise<string | null> {
    const turn = Symbol()
    this.#turn = turn
    this.#misses = 0
    // Someone may go back, or open another coin, while this one loads.
    const isWanted = () => this.#turn === turn
    const known = this.#deps.known?.(mint, this.#range) ?? null
    if (known) this.#open(known.details, known.bars)
    // The chart does not wait for the safety facts, which take longest.
    const loading = this.#deps.bars(mint, known?.details.pairAddress ?? null, this.#range)
    const [details, bars] = await Promise.all([
      // What the feed knows is enough to look at while the source is busy. A buy asks again.
      this.#deps.coin(mint).catch((error: unknown) => {
        if (!known) throw error
        return known.details
      }),
      loading.then((bars) => {
        if (known && isWanted() && bars.length) this.#open(this.state.coin!.details, bars)
        return bars
      }),
    ])
    if (!details) {
      if (known && isWanted()) this.showFeed()
      return null
    }
    if (isWanted()) this.#open(details, bars.length ? bars : (known?.bars ?? []))
    const { mcapUsd, liquidityUsd, topHoldersPct, bundledPct, launchpad, m5, h1 } = details
    const reason = this.#reasonOf(details)
    return [
      `market cap ${dollars(mcapUsd)}`,
      `liquidity ${dollars(liquidityUsd)}`,
      `5m ${percent(m5.priceChangePct)}`,
      `1h ${percent(h1.priceChangePct)}`,
      `top holders ${percent(topHoldersPct)}`,
      `held by linked wallets ${percent(bundledPct)}`,
      `launchpad ${launchpad ?? 'unknown'}`,
      `first 90 minutes ${FIRST_RISE[details.earlyRise ?? 'unchecked']}`,
      `more coins can be made: ${opposite(details.mintAuthorityDisabled)}`,
      `wallets can be frozen: ${opposite(details.freezeAuthorityDisabled)}`,
      ...(reason
        ? [`now: ${LOOK_REASONS[reason].label}`, this.#deps.chanceOf?.(reason) ?? []].flat()
        : []),
    ].join(', ')
  }

  /** Keeps the open coin's chart moving. */
  async refreshCoin() {
    const open = this.state.coin
    if (!open) return
    const maxAgeMs = open.bars.length
      ? BARS_MAX_AGE_MS
      : Math.min(BARS_SELDOM_MS, BARS_MISSING_MS * 2 ** this.#misses)
    if (Date.now() - open.barsAt < maxAgeMs) return
    this.state = { ...this.state, coin: { ...open, barsAt: Date.now() } }
    const bars = await this.#deps.bars(open.details.mint, open.details.pairAddress, open.range)
    const current = this.state.coin
    if (current?.details.mint !== open.details.mint || current.range !== open.range) return
    this.#misses = bars.length ? 0 : this.#misses + 1
    if (!bars.length) return
    this.#update({ coin: { ...current, bars } })
  }
}
