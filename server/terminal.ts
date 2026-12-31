import type { ChartRange } from '../shared/chartRanges.ts'
import type { Bar, Candidate, EarlyRise, FeedCoin, TerminalState } from '../shared/types.ts'
import { LOOK_REASONS } from '../shared/looks.ts'
import type { LookReason } from '../shared/looks.ts'
import type { PageView } from './agents/pilot.ts'

const ROWS_IN_VIEW = 12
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

  look(): PageView {
    const { page, scroll } = this.state
    const visible = page === 'feed' ? this.#deps.rows().slice(scroll, scroll + ROWS_IN_VIEW) : []
    return {
      page,
      coins: visible.map((coin) => {
        const name = coin.symbol.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 14)
        const moves = `5m ${percent(coin.change5mPct)}, 1h ${percent(coin.change1hPct)}`
        return {
          mint: coin.mint,
          text: `${name} ${dollars(coin.mcapUsd)} cap, ${moves}, ${coin.buys} buys ${coin.sells} sells, priority ${Math.round(coin.priority)}, ${coin.status}: ${coin.why}`,
        }
      }),
    }
  }

  showFeed() {
    this.#turn = Symbol()
    this.#update({ page: 'feed', coin: null })
  }
  scroll(direction: 'up' | 'down') {
    const step = direction === 'down' ? ROWS_IN_VIEW : -ROWS_IN_VIEW
    const last = Math.max(0, this.#deps.rows().length - ROWS_IN_VIEW)
    this.#update({ scroll: Math.min(last, Math.max(0, this.state.scroll + step)) })
  }

  #reasonOf = (coin: Candidate) => this.#deps.reasonOf?.(coin) ?? null
  #open(details: Candidate, bars: Bar[]) {
    this.#update({
      page: 'coin',
      coin: {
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
      this.#deps.coin(mint),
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
