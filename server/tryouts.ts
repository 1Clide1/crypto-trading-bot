import { isSoldAsNow, ownPlan, planOf } from './engine/strategies.ts'
import { pickBar } from '../shared/pickBar.ts'
import type { PickInfo, PickSummary } from '../shared/types.ts'
import { chanceOdds, questionOf } from '../shared/tradeQuestion.ts'
import { randomUUID } from 'node:crypto'
import type { Engine } from '../shared/engine.ts'
import type {
  Candidate,
  GroupRecord,
  OriginRecord,
  PriceTick,
  RankedCoin,
  Settings,
  StrategyId,
  StrategyRecord,
  TargetRecord,
  Tryout,
} from '../shared/types.ts'
import { isEarlyRiseKnown, listedOn, newestListingDays, whyHidden } from '../shared/coinRules.ts'
import { nameOfLaunchpad } from '../shared/launchpads.ts'
import { transferCostPct } from './engine/fills.ts'
import { usualBuyUsd } from './engine/pool.ts'
import { RULES } from '../shared/playbook.ts'
import type { Store } from './store.ts'

const HOUR = 60 * 60_000
const AGAIN_MS = 6 * HOUR
/** Keeps every price check within one request. */
const MOST_COINS = 45
/** Picks of models leave room, because strategies are proven on the coins their rules want. */
const MOST_PICKS = 20
/** Without a price for this long, what happened in between is unknown. */
const LONGEST_GAP_MS = 60_000
const TARGETS_PCT = [5, 8, 10, 15, 20, 30, 50, 75, 100]
/** With no results yet, a coin is as likely to gain 10% first as to lose 10% first. */
const EVEN_ODDS_WEIGHT = 20

interface TryoutDeps {
  engine: Pick<Engine, 'strategies' | 'buy' | 'mark' | 'exit' | 'sell'>
  store: Store
  settings: () => Settings
  /** Looked up for every coin, also those too bundled to buy, to see whether that rule pays. */
  bundledPct: (coin: Candidate) => Promise<number | null>
  now?: () => number
}

const mean = (values: number[]) =>
  values.length ? values.reduce((total, value) => total + value, 0) / values.length : null

const BANDS = ['under 10%', '10% to 25%', 'over 25%', 'unknown'] as const
const LISTED = ['6 or more', '3 to 5', '1 or 2', 'none', 'unknown'] as const
const listedBand = (count: number | null): (typeof LISTED)[number] =>
  count === null
    ? 'unknown'
    : count >= 6
      ? '6 or more'
      : count >= 3
        ? '3 to 5'
        : count >= 1
          ? '1 or 2'
          : 'none'
const NEW_DAYS = 7
const NEWS = ['new listing this week', 'no new listing', 'unknown'] as const
export const bandOf = (share: number | null): (typeof BANDS)[number] =>
  share === null ? 'unknown' : share < 10 ? 'under 10%' : share <= 25 ? '10% to 25%' : 'over 25%'

function summaryOf(label: string, own: Tryout[]): GroupRecord {
  const results = own.flatMap(({ resultPct }) => (resultPct === null ? [] : [resultPct]))
  return {
    label,
    measured: results.length,
    following: own.filter(({ position }) => position !== null).length,
    avgPct: mean(results),
    wonPct: mean(results.map((result) => (result > 0 ? 100 : 0))),
  }
}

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
    // After a quick restart nothing was missed. After a longer one the price in between is unknown.
    for (const tryout of this.#open())
      if (this.#now() - (tryout.checkedAt ?? 0) >= LONGEST_GAP_MS) this.#finish(tryout, 'missed')
  }
  /** Takes in results the database had, once it can be read. What is being followed stays. */
  readHistory() {
    const own = new Map(this.#all.map((tryout) => [tryout.id, tryout]))
    this.#all = this.#deps.store.tryouts().map((tryout) => own.get(tryout.id) ?? tryout)
    for (const tryout of this.#open())
      if (this.#now() - (tryout.checkedAt ?? tryout.at) >= LONGEST_GAP_MS)
        this.#finish(tryout, 'missed')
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
    const settings = this.#deps.settings()
    const allowed = ranked.filter(
      ({ coin }) =>
        whyHidden(coin, settings) === null &&
        isEarlyRiseKnown(coin) &&
        transferCostPct(coin) !== null,
    )
    const now = this.#now()
    const recent = new Set(
      this.#all
        .filter((tryout) => !tryout.pick && now - tryout.at < AGAIN_MS)
        .map((tryout) => `${tryout.strategy}:${tryout.mint}`),
    )
    const room = MOST_COINS - this.mints.length
    const found = allowed
      .flatMap(({ coin, wantedBy }) => wantedBy.map((strategy) => ({ coin, strategy })))
      .filter(({ coin, strategy }) => !recent.has(`${strategy}:${coin.mint}`))
      .slice(0, Math.max(0, room))
    for (const { coin, strategy } of found) this.#follow(coin, strategy)
  }
  /** Follows a coin that a model picked. False when there is no room or it was picked before. */
  followPick(coin: Candidate, strategy: StrategyId, pick: PickInfo): boolean {
    if (!this.hasRoomForPick || this.wasPicked(coin.mint) || transferCostPct(coin) === null)
      return false
    this.#follow(coin, strategy, pick)
    return true
  }
  get hasRoomForPick(): boolean {
    const picks = this.#open().filter(({ pick }) => pick)
    return picks.length < MOST_PICKS && this.mints.length < MOST_COINS
  }
  wasPicked(mint: string): boolean {
    const since = this.#now() - AGAIN_MS
    return this.#all.some((tryout) => tryout.pick && tryout.mint === mint && tryout.at >= since)
  }
  #follow(coin: Candidate, strategy: StrategyId, pick?: PickInfo) {
    const { engine, store } = this.#deps
    const settings = this.#deps.settings()
    const now = this.#now()
    const id = randomUUID()
    const feePct = settings.feePct + (transferCostPct(coin) ?? 0) / 2
    const { position } = engine.buy({
      strategy,
      candidate: coin,
      sizeUsd: usualBuyUsd(settings),
      confidence: null,
      decisionId: null,
      settings: { ...settings, feePct },
      now,
      id,
    })
    const way = ownPlan(engine.strategies.find(({ id: own }) => own === strategy)!)
    const tryout: Tryout = {
      id,
      strategy,
      mint: coin.mint,
      at: now,
      priceUsd: coin.priceUsd,
      status: 'open',
      position: {
        ...{ ...position, roundTripPct: 2 * feePct },
        ...way,
      },
      ...way,
      resultPct: null,
      upFirst: 'pending',
      launchpad: coin.launchpadId,
      bundledPct: null,
      listings: listedOn(coin)?.length ?? null,
      newestListingDays: newestListingDays(coin, now),
      peakPct: 0,
      endPct: null,
      ...(pick ? { pick } : {}),
    }
    this.#all.push(tryout)
    store.saveTryout(tryout)
    void this.#addBundledPct(tryout, coin)
  }

  async #addBundledPct(tryout: Tryout, coin: Candidate) {
    tryout.bundledPct = await this.#deps.bundledPct(coin).catch(() => null)
    if (this.#all.includes(tryout)) this.#deps.store.saveTryout(tryout)
  }

  onPrices(ticks: PriceTick[]) {
    const { engine } = this.#deps
    const settings = this.#deps.settings()
    const now = this.#now()
    const prices = new Map(ticks.map((tick) => [tick.mint, tick]))
    for (const tryout of this.#open()) {
      const tick = prices.get(tryout.mint)
      if (tick) tryout.checkedAt = now
      if (now - (tryout.checkedAt ?? tryout.at) >= LONGEST_GAP_MS) {
        this.#finish(tryout, 'missed')
        continue
      }
      if (!tick) continue
      const age = now - tryout.at
      const gain = (tick.priceUsd / tryout.priceUsd - 1) * 100
      if (tryout.upFirst === 'pending')
        tryout.upFirst =
          gain >= 10 ? 'yes' : gain <= -10 ? 'no' : age >= HOUR ? 'neither' : 'pending'
      if (tryout.endPct === null) {
        const { stopPct, maxHoldMinutes } = this.#planOf(tryout)
        tryout.peakPct = Math.max(tryout.peakPct ?? 0, gain)
        if (gain <= -stopPct || age >= maxHoldMinutes * 60_000) tryout.endPct = gain
      }
      if (tryout.position) {
        const marked = engine.mark(tryout.position, tick)
        const exit = engine.exit(marked, settings, now)
        const feePct = (marked.roundTripPct ?? 2 * settings.feePct) / 2
        const sale = exit && engine.sell(marked, exit, { ...settings, feePct }, now)
        tryout.position = sale?.trade ? null : (sale?.position ?? marked)
        if (sale?.trade) tryout.resultPct = sale.trade.pnlPct
      }
      if (!tryout.position && tryout.upFirst !== 'pending' && tryout.endPct !== null)
        this.#finish(tryout, 'done')
      else this.#deps.store.saveTryout(tryout)
    }
  }
  #planOf(tryout: Tryout) {
    const exit = planOf(tryout)
    return { ...exit, stopPct: Math.min(exit.stopPct, this.#deps.settings().hardStopPct) }
  }

  /** Which single target would have paid best. The stop and the time limit stay the same. */
  get targets(): TargetRecord[] {
    const settings = this.#deps.settings()
    const { feePct, fixedFeeUsd } = settings
    const costPct = 2 * (feePct + (fixedFeeUsd / usualBuyUsd(settings)) * 100)
    return this.#deps.engine.strategies.map(({ id }) => {
      const paths = this.inUse.flatMap(({ strategy, peakPct = 0, endPct }) =>
        strategy === id && typeof endPct === 'number' ? [{ peakPct, endPct }] : [],
      )
      return {
        strategy: id,
        coins: paths.length,
        results: paths.length
          ? TARGETS_PCT.map((atPct) => ({
              atPct,
              avgPct:
                mean(paths.map((path) => (path.peakPct >= atPct ? atPct : path.endPct)))! - costPct,
              reachedPct: mean(paths.map((path) => (path.peakPct >= atPct ? 100 : 0)))!,
            }))
          : [],
      }
    })
  }

  /** Coins the rules wanted. What a model picked by itself says nothing about a rule. */
  get all(): Tryout[] {
    return this.#all.filter(({ pick }) => !pick)
  }
  /** Everything that is followed, also what models picked. */
  get everything(): Tryout[] {
    return this.#all
  }
  /** Coins that models picked by themselves. */
  get picks(): PickSummary {
    const own = this.#all.filter(({ pick }) => pick)
    const results = own.flatMap(({ pick, resultPct }) =>
      pick && resultPct !== null ? [{ priority: pick.priority, resultPct }] : [],
    )
    return { ...summaryOf('picks', own), bar: pickBar(results) }
  }
  clear() {
    this.#all = []
  }

  /** Whether it matters where a coin comes from and how much linked wallets hold. */
  get origins(): OriginRecord {
    const launchpads = Map.groupBy(this.all, ({ launchpad }) =>
      launchpad ? nameOfLaunchpad(launchpad) : 'unknown',
    )
    const groupsOf = <Label extends string>(
      labels: readonly Label[],
      labelOf: (tryout: Tryout) => Label,
    ) => {
      const groups = Map.groupBy(this.all, labelOf)
      return labels.flatMap((label) => {
        const own = groups.get(label)
        return own ? [summaryOf(label, own)] : []
      })
    }
    return {
      launchpads: [...launchpads]
        .map(([label, own]) => summaryOf(label, own))
        .toSorted((left, right) => right.measured - left.measured),
      bundles: groupsOf(BANDS, ({ bundledPct }) => bandOf(bundledPct ?? null)),
      listings: groupsOf(LISTED, ({ listings }) => listedBand(listings ?? null)),
      newListings: groupsOf(NEWS, ({ listings, newestListingDays }) =>
        listings == null
          ? 'unknown'
          : newestListingDays != null && newestListingDays <= NEW_DAYS
            ? 'new listing this week'
            : 'no new listing',
      ),
    }
  }

  /** What was followed with the way of selling that is in use now. */
  get inUse(): Tryout[] {
    const now = new Map(this.#deps.engine.strategies.map((info) => [info.id, info]))
    return this.all.filter(({ strategy, exitPlan }) => isSoldAsNow(exitPlan, now.get(strategy)!))
  }
  get record(): StrategyRecord[] {
    return this.#deps.engine.strategies.map(({ id }) => this.#recordOf(id))
  }
  #recordOf(strategy: StrategyId): StrategyRecord {
    const { exit } = this.#deps.engine.strategies.find(({ id }) => id === strategy)!
    const question = questionOf(exit, this.#deps.settings().hardStopPct)
    const own = this.inUse.filter((tryout) => tryout.strategy === strategy)
    const results = own.flatMap(({ resultPct }) => (resultPct === null ? [] : [resultPct]))
    const ups = own.filter(({ upFirst }) => upFirst === 'yes').length
    const graded = ups + own.filter(({ upFirst }) => upFirst === 'no').length
    // A coin whose time ran out between the two says nothing about which would have come first.
    const ended = own.flatMap(({ peakPct, endPct }) =>
      typeof peakPct !== 'number' || typeof endPct !== 'number'
        ? []
        : peakPct >= question.targetPct
          ? [true]
          : endPct <= -question.stopPct
            ? [false]
            : [],
    )
    const reached = ended.filter(Boolean).length
    return {
      strategy,
      measured: results.length,
      following: own.filter(({ position }) => position !== null).length,
      missed: own.filter(({ status, resultPct }) => status === 'missed' && resultPct === null)
        .length,
      avgPct: mean(results),
      recentAvgPct:
        results.length < RULES.enoughCoins ? null : mean(results.slice(-RULES.enoughCoins)),
      wonPct: mean(results.map((result) => (result > 0 ? 100 : 0))),
      graded,
      gainedFirstPct: graded ? (ups / graded) * 100 : null,
      startingOdds: (ups + EVEN_ODDS_WEIGHT / 2) / (graded + EVEN_ODDS_WEIGHT),
      targetGraded: ended.length,
      reachedTargetPct: ended.length ? (reached / ended.length) * 100 : null,
      targetOdds:
        (reached + EVEN_ODDS_WEIGHT * chanceOdds(question)) / (ended.length + EVEN_ODDS_WEIGHT),
    }
  }
}
