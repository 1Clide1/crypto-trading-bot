import { randomUUID } from 'node:crypto'
import type { Engine } from '../shared/engine.ts'
import type {
  PriceTick,
  RankedCoin,
  Settings,
  StrategyId,
  StrategyRecord,
  Tryout,
} from '../shared/types.ts'
import type { Store } from './store.ts'

const HOUR = 60 * 60_000
const AGAIN_MS = 6 * HOUR
/** Keeps every price check within one request. */
const MOST_OPEN = 40
/** With no results yet, a coin is as likely to gain 10% first as to lose 10% first. */
const EVEN_ODDS_WEIGHT = 20

interface TryoutDeps {
  engine: Pick<Engine, 'strategies' | 'buy' | 'mark' | 'exit' | 'sell'>
  store: Store
  settings: () => Settings
  now?: () => number
}

const mean = (values: number[]) =>
  values.length ? values.reduce((total, value) => total + value, 0) / values.length : null

/**
 * Follows every coin a strategy wants, bought or not, with that strategy's own stop, targets and
 * costs. No balance is used. It shows what each strategy earns long before enough coins are bought.
 */
export class Tryouts {
  #deps: TryoutDeps
  #all: Tryout[]
  constructor(deps: TryoutDeps) {
    this.#deps = deps
    this.#all = deps.store.tryouts()
    // Nobody watched the price while the app was closed, so these cannot be measured.
    for (const tryout of this.#open()) this.#finish(tryout, 'missed')
  }
  #now = () => (this.#deps.now ?? Date.now)()
  #open() {
    return this.#all.filter((tryout) => tryout.status === 'open')
  }
  #finish(tryout: Tryout, status: 'done' | 'missed') {
    Object.assign(tryout, { status, position: null })
    this.#deps.store.saveTryout(tryout)
  }

  /** Coins whose prices are needed. */
  get mints(): string[] {
    return [...new Set(this.#open().map((tryout) => tryout.mint))]
  }

  /** Starts following coins that a strategy wants now. Once per coin and strategy in six hours. */
  note(ranked: RankedCoin[]) {
    const { engine, store } = this.#deps
    const settings = this.#deps.settings()
    const now = this.#now()
    const recent = new Set(
      this.#all
        .filter((tryout) => now - tryout.at < AGAIN_MS)
        .map((tryout) => `${tryout.strategy}:${tryout.mint}`),
    )
    const room = MOST_OPEN - this.#open().length
    const found = ranked
      .flatMap(({ coin, wantedBy }) => wantedBy.map((strategy) => ({ coin, strategy })))
      .filter(({ coin, strategy }) => !recent.has(`${strategy}:${coin.mint}`))
      .slice(0, Math.max(0, room))
    for (const { coin, strategy } of found) {
      const id = randomUUID()
      const { position } = engine.buy({
        strategy,
        candidate: coin,
        sizeUsd: (settings.bankPerStrategyUsd * settings.maxPositionPct) / 100,
        confidence: null,
        decisionId: null,
        settings,
        now,
        id,
      })
      const tryout: Tryout = {
        id,
        strategy,
        mint: coin.mint,
        at: now,
        priceUsd: coin.priceUsd,
        status: 'open',
        position,
        resultPct: null,
        upFirst: 'pending',
      }
      this.#all.push(tryout)
      store.saveTryout(tryout)
    }
  }

  onPrices(ticks: PriceTick[]) {
    const { engine } = this.#deps
    const settings = this.#deps.settings()
    const now = this.#now()
    const prices = new Map(ticks.map((tick) => [tick.mint, tick]))
    for (const tryout of this.#open()) {
      const tick = prices.get(tryout.mint)
      if (tick && tryout.upFirst === 'pending') {
        const move = tick.priceUsd / tryout.priceUsd - 1
        const isOver = now - tryout.at >= HOUR
        tryout.upFirst = move >= 0.1 ? 'yes' : move <= -0.1 ? 'no' : isOver ? 'neither' : 'pending'
      }
      if (tryout.position) {
        const marked = tick ? engine.mark(tryout.position, tick) : tryout.position
        const exit = engine.exit(marked, settings, now)
        if (exit?.reason === 'stale-data') {
          this.#finish(tryout, 'missed')
          continue
        }
        const sale = exit && engine.sell(marked, exit, settings, now)
        tryout.position = sale?.trade ? null : (sale?.position ?? marked)
        if (sale?.trade) tryout.resultPct = sale.trade.pnlPct
      } else if (now - tryout.at > 2 * HOUR) this.#finish(tryout, 'missed')
      if (!tryout.position && tryout.upFirst !== 'pending' && tryout.status === 'open')
        this.#finish(tryout, 'done')
    }
  }

  clear() {
    this.#all = []
  }

  get record(): StrategyRecord[] {
    return this.#deps.engine.strategies.map(({ id }) => this.#recordOf(id))
  }
  #recordOf(strategy: StrategyId): StrategyRecord {
    const own = this.#all.filter((tryout) => tryout.strategy === strategy)
    const results = own.flatMap(({ resultPct }) => (resultPct === null ? [] : [resultPct]))
    const ups = own.filter(({ upFirst }) => upFirst === 'yes').length
    const graded = ups + own.filter(({ upFirst }) => upFirst === 'no').length
    return {
      strategy,
      measured: results.length,
      following: own.filter(({ position }) => position !== null).length,
      missed: own.filter(({ status, resultPct }) => status === 'missed' && resultPct === null)
        .length,
      avgPct: mean(results),
      wonPct: mean(results.map((result) => (result > 0 ? 100 : 0))),
      graded,
      gainedFirstPct: graded ? (ups / graded) * 100 : null,
      startingOdds: (ups + EVEN_ODDS_WEIGHT / 2) / (graded + EVEN_ODDS_WEIGHT),
    }
  }
}
