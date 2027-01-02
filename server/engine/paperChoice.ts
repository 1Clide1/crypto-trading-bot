import type { BacktestRun, StrategyTest } from '../../shared/backtests.ts'
import type { Candidate, PaperId, Position, StrategyId, StrategyInfo } from '../../shared/types.ts'
import { isPaperId } from '../../shared/types.ts'
import { BAR_MS, candlePage, checkSeries, quickPoolOf } from './candles.ts'
import type { CandleBar } from './candles.ts'
import { ESTABLISHED_DAYS, ESTABLISHED_MCAP_USD, paperRule } from './paperRules.ts'

/** Paper can reproduce the one-day exit. A longer horizon has different stops and targets. */
export function rankedPaper(tests: BacktestRun['strategies'], strategies: StrategyInfo[]) {
  const rank = { promising: 3, unclear: 2, early: 1, losing: 0 }
  return strategies
    .flatMap(({ id, name }) => {
      const test = tests.find((row) => row.horizon === 'day' && row.strategy === name)
      if (!test || !test.trades || test.expectedPct === null) return []
      const edge = test.listed.verdict === 'early' ? test : test.listed
      if (edge.expectedPct === null) return []
      return [
        {
          id,
          test,
          rank: Math.min(rank[test.verdict], rank[edge.verdict]),
          average: edge.expectedPct,
        },
      ]
    })
    .sort((left, right) => right.rank - left.rank || right.average - left.average)
}
export function whyTest(test: StrategyTest) {
  return `${test.strategy} averaged ${test.expectedPct?.toFixed(2)}% after costs on ${test.trades} past trades of up to a day. This is a paper trial.`
}

export function candleDecision(id: PaperId, bars: CandleBar[], now: number) {
  const { size, rule } = paperRule(id)
  const width = BAR_MS[size]
  const closed = bars.filter((bar) => bar.t + width <= now)
  const last = closed.at(-1)
  if (!last || last.t + 2 * width <= now) return null
  const index = closed.length - 1
  return {
    until: last.t + 2 * width,
    closedAt: last.t + width,
    enter: rule.wants(closed, index),
    leave: rule.leaves?.(closed, index) ?? false,
  }
}

type Decision = NonNullable<ReturnType<typeof candleDecision>>
/** Only the current signal is retained. Nothing here reads the hidden test prices. */
export class PaperSignals {
  #known = new Map<string, Decision>()
  #asked = new Map<string, number>()
  #busy = false
  #again = 0
  #key = (id: PaperId, mint: string) => id + ':' + mint
  constructor(
    read = async (mint: string, id: PaperId, now: number) => {
      const pool = await quickPoolOf(mint)
      if (!pool) return []
      const { size } = paperRule(id)
      return checkSeries(await candlePage(pool, size, now), size, now).bars
    },
  ) {
    this.#read = read
  }
  #read: (mint: string, id: PaperId, now: number) => Promise<CandleBar[]>
  wants(coin: Candidate, id: StrategyId, now: number) {
    if (!isPaperId(id)) return false
    if (
      paperRule(id).established &&
      (coin.mcapUsd < ESTABLISHED_MCAP_USD ||
        coin.ageMinutes === null ||
        coin.ageMinutes < ESTABLISHED_DAYS * 1440)
    )
      return false
    const signal = this.#known.get(this.#key(id, coin.mint))
    return !!signal && signal.enter && now < signal.until
  }
  leaves(
    { strategy, mint, openedAt }: Pick<Position, 'strategy' | 'mint' | 'openedAt'>,
    now: number,
  ) {
    if (!isPaperId(strategy)) return false
    const signal = this.#known.get(this.#key(strategy, mint))
    return !!signal && signal.leave && signal.closedAt > openedAt && now < signal.until
  }
  fill(coins: Candidate[], id: StrategyId, now: number) {
    return isPaperId(id)
      ? coins.map((coin) => (this.wants(coin, id, now) ? { ...coin, paperSignal: id } : coin))
      : coins
  }
  async work(
    active: StrategyId,
    mints: string[],
    open: Pick<Position, 'strategy' | 'mint'>[],
    now: number,
  ) {
    if (this.#busy || now < this.#again) return
    const wanted = [
      ...open.filter(({ strategy }) => isPaperId(strategy) && paperRule(strategy).rule.leaves),
      ...mints.map((mint) => ({ strategy: active, mint })),
    ]
    const exits = new Set(open.map(({ mint }) => mint))
    const requests = wanted.flatMap(({ strategy, mint }) => {
      if (!isPaperId(strategy)) return []
      const key = this.#key(strategy, mint)
      return [{ key, mint, id: strategy, asked: this.#asked.get(key) ?? 0 }]
    })
    const current = new Set(requests.map(({ key }) => key))
    for (const key of this.#asked.keys())
      if (!current.has(key)) {
        this.#asked.delete(key)
        this.#known.delete(key)
      }
    const next = requests
      .filter(
        ({ key, asked }) => now >= (this.#known.get(key)?.until ?? 0) && now - asked >= 60_000,
      )
      .sort(
        (left, right) =>
          Number(exits.has(right.mint)) - Number(exits.has(left.mint)) || left.asked - right.asked,
      )[0]
    if (!next) return
    this.#busy = true
    this.#again = now + 60_000
    this.#asked.set(next.key, now)
    try {
      const decision = candleDecision(next.id, await this.#read(next.mint, next.id, now), now)
      if (decision) this.#known.set(next.key, decision)
    } finally {
      this.#busy = false
    }
  }
}
