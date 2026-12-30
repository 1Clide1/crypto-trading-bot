import type { Bar, Candidate, FeedCoin, TerminalState, TerminalTab } from '../shared/types.ts'
import type { PageView } from './browser/commands.ts'

export const TERMINAL_TABS: TerminalTab[] = ['Rising', 'Busiest', 'New']
const ROWS_IN_VIEW = 12
/** Long enough for a person watching to see the pointer arrive before the page changes. */
const GESTURE_MS = 900
const BARS_MAX_AGE_MS = 30_000

interface TerminalDeps {
  rows: () => FeedCoin[]
  /** Loads the list for the tab that was just opened. */
  onTab: () => Promise<void>
  coin: (mint: string) => Promise<Candidate | null>
  bars: (mint: string) => Promise<Bar[]>
  /** False as soon as the user takes over. */
  mayAct: () => boolean
  onChange: () => void
  gestureMs?: number
}

const percent = (value: number | null) => (value === null ? 'unknown' : `${value.toFixed(1)}%`)
const dollars = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`

/**
 * The app's own trading screen: a live feed, coin pages and charts on real market data. Agents
 * and the user work it through the same few actions, and its state is what the page shows.
 */
export class Terminal {
  state: TerminalState = { page: 'feed', tab: 'Rising', scroll: 0, coin: null, pointer: null }
  #deps: TerminalDeps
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
      tabs: TERMINAL_TABS,
      coins: visible.map((coin) => {
        const name = coin.symbol.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 14)
        const moves = `5m ${percent(coin.change5mPct)}, 1h ${percent(coin.change1hPct)}`
        return {
          pool: coin.mint,
          text: `${name} ${dollars(coin.mcapUsd)} cap, ${moves}, ${coin.buys} buys ${coin.sells} sells`,
        }
      }),
    }
  }

  showFeed() {
    this.#update({ page: 'feed', coin: null })
  }
  async showTab(tab: TerminalTab) {
    this.#update({ page: 'feed', coin: null, tab, scroll: 0 })
    await this.#deps.onTab()
  }
  scroll(direction: 'up' | 'down') {
    const step = direction === 'down' ? ROWS_IN_VIEW : -ROWS_IN_VIEW
    const last = Math.max(0, this.#deps.rows().length - ROWS_IN_VIEW)
    this.#update({ scroll: Math.min(last, Math.max(0, this.state.scroll + step)) })
  }

  /** Opens a coin's page. Returns what it shows, or null when there is no data for it. */
  async showCoin(mint: string): Promise<string | null> {
    const [details, bars] = await Promise.all([this.#deps.coin(mint), this.#deps.bars(mint)])
    if (!details) return null
    this.#update({ page: 'coin', coin: { details, bars, barsAt: Date.now() } })
    const { mcapUsd, liquidityUsd, topHoldersPct, insiderWallets, m5, h1 } = details
    return [
      `market cap ${dollars(mcapUsd)}`,
      `liquidity ${dollars(liquidityUsd)}`,
      `5m ${percent(m5.priceChangePct)}`,
      `1h ${percent(h1.priceChangePct)}`,
      `top holders ${percent(topHoldersPct)}`,
      `linked insider wallets ${insiderWallets ?? 'unknown'}`,
    ].join(', ')
  }

  /** Keeps the open coin's chart moving. */
  async refreshCoin() {
    const open = this.state.coin
    if (!open || Date.now() - open.barsAt < BARS_MAX_AGE_MS) return
    this.state = { ...this.state, coin: { ...open, barsAt: Date.now() } }
    const bars = await this.#deps.bars(open.details.mint)
    const current = this.state.coin
    if (current?.details.mint !== open.details.mint || !bars.length) return
    this.#update({ coin: { ...current, bars } })
  }
}
