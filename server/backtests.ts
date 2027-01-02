import { HORIZONS } from '../shared/backtests.ts'
import type { BacktestRun, Horizon } from '../shared/backtests.ts'
import { RULES } from '../shared/playbook.ts'
import { SMALLEST_SHOWN_USD } from '../shared/coinRules.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { ExitPlan, Settings } from '../shared/types.ts'
import {
  coinFacts,
  decidedCoins,
  knownCosts,
  lastRun,
  listedSince,
  saveRun,
} from './db/backtests.ts'
import { databaseConfig, openDatabase } from './db/connect.ts'
import { adoptedChanges } from './db/improvements.ts'
import { APP_DATABASE } from './db/setup.ts'
import type { CandleBar } from './engine/candles.ts'
import { edgeOf, monteCarlo } from './engine/edge.ts'
import { costsOf } from './engine/costs.ts'
import { usualBuyUsd } from './engine/pool.ts'
import { compareTrades, testFilter } from './engine/filterTest.ts'
import { replay } from './engine/lab.ts'
import type { Entry, LabTrade, Series } from './engine/lab.ts'
import { GROUPS, marketOf, versionOf, idOf } from './lab.ts'
import type { Group } from './lab.ts'

/** What a usual $10 trade costs, and a little more, as in the other tests. */
const COST_PCT = 1.6 * RULES.costMargin

/** Longer trades need more room, or a usual bad day would end all of them. */
const LONGER: Record<
  Exclude<Horizon, 'day'>,
  Pick<ExitPlan, 'stopPct' | 'trail' | 'takeProfits'>
> = {
  week: { stopPct: 15, trail: { armPct: 15, trailPct: 15 }, takeProfits: [] },
  month: { stopPct: 20, trail: { armPct: 25, trailPct: 20 }, takeProfits: [] },
  quarter: { stopPct: 30, trail: { armPct: 50, trailPct: 30 }, takeProfits: [] },
  year: { stopPct: 30, trail: { armPct: 100, trailPct: 40 }, takeProfits: [] },
}
const DAY_MINUTES = 24 * 60
/** How a strategy sells when its trades may last this long. Its own way is used where it fits. */
export function exitFor(own: ExitPlan, horizon: Horizon): ExitPlan {
  const most = HORIZONS[horizon].days * DAY_MINUTES
  const before = Object.values(HORIZONS).findLast(({ days }) => days * DAY_MINUTES < most)
  const isOwn = own.maxHoldMinutes <= most && own.maxHoldMinutes > (before?.days ?? 0) * DAY_MINUTES
  if (isOwn) return own
  return horizon === 'day'
    ? { ...own, maxHoldMinutes: most }
    : { ...LONGER[horizon], maxHoldMinutes: most }
}

interface Tested {
  name: string
  horizon: Horizon
  minutes: number
  stopPct: number
  trades: LabTrade[]
}
/** The signals are worked out once, because they are the same however long a trade lasts. */
function remembered(wants: Entry): Entry {
  const known = new WeakMap<readonly CandleBar[], (boolean | undefined)[]>()
  return (bars, index) => {
    const own = known.get(bars) ?? []
    known.set(bars, own)
    return (own[index] ??= wants(bars, index))
  }
}
const MINUTE = 60_000
/** Every strategy on every coin there are prices of, over its whole history and for every length. */
export function testAll(
  groups: { group: Pick<Group, 'strategies' | 'minutes'>; coins: Series[]; may?: Entry }[],
  costOf?: (mint: string) => number,
): Tested[] {
  return groups.flatMap(({ group, coins, may }) => {
    const newest = Math.max(...coins.map(({ bars }) => bars.at(-1)?.t ?? 0), 0)
    const endOf = new Map(
      coins.map(({ bars, readUntil }): [readonly CandleBar[], number] => [
        bars,
        Math.min(readUntil ?? newest, newest),
      ]),
    )
    return group.strategies.flatMap((strategy) => {
      const wants = remembered(
        (bars, index) => (may?.(bars, index) ?? true) && strategy.wants(bars, index),
      )
      return (Object.keys(HORIZONS) as Horizon[]).map((horizon) => {
        const exit = exitFor(strategy.exit, horizon)
        // A trade counts only when its whole time has passed. Otherwise only those that were
        // stopped early would be there, or winners that did not have to end yet.
        const hasTime: Entry = (bars, index) =>
          (bars[index + 1]?.t ?? Infinity) + exit.maxHoldMinutes * MINUTE <= endOf.get(bars)!
        return {
          ...{ name: strategy.name.split(':')[0]!, horizon, minutes: group.minutes },
          stopPct: exit.stopPct,
          trades: replay({ ...strategy, exit, wants, may: hasTime }, coins, {
            ...{ costPct: COST_PCT, isOnce: false, ...(costOf ? { costOf } : {}) },
          }),
        }
      })
    })
  })
}

export function summary(
  tested: Tested[],
  listed: Map<string, number>,
  settings: Pick<Settings, 'poolStartUsd' | 'riskPerTradePct' | 'maxCoinPct'>,
  at: number,
  days = 0,
): BacktestRun {
  return {
    ...{ at, days },
    trades: tested.reduce((total, { trades }) => total + trades.length, 0),
    coins: new Set(tested.flatMap(({ trades }) => trades.map(({ mint }) => mint))).size,
    strategies: tested.map(({ name, horizon, minutes, stopPct, trades }) => ({
      ...{ strategy: name, horizon, candleMinutes: minutes, ...edgeOf(trades, tested.length) },
      risk: monteCarlo(trades, settings, stopPct),
      // A coin often has its Priority because it rose before, so only what came after counts here.
      listed: edgeOf(
        trades.filter(({ mint, openedAt }) => openedAt >= (listed.get(mint) ?? Infinity)),
        tested.length,
      ),
    })),
  }
}

if (import.meta.main) {
  const config = databaseConfig()
  if (!config) throw new Error('database.local.json is missing.')
  // The agents' login, because the database itself then refuses the prices of the blind test.
  const reading = openDatabase(config, 'agents', APP_DATABASE)
  const writing = openDatabase(config, 'app', APP_DATABASE)
  const changes = await adoptedChanges(writing)
  const listed = await listedSince(writing)
  const { costOf, report: costs } = costsOf(
    await knownCosts(writing),
    await coinFacts(writing),
    COST_PCT,
    usualBuyUsd(DEFAULT_SETTINGS),
  )
  const tested: Tested[] = []
  const filtered: Tested[] = []
  const span = { days: 0 }
  for (const group of GROUPS) {
    const terms = { minutes: group.minutes, lowestUsd: SMALLEST_SHOWN_USD, days: 0 }
    const market = await marketOf(reading, terms)
    const { may } = market
    // Only what the app found itself and did not filter out.
    const coins = market.coins.filter(({ mint }) => listed.has(mint))
    for (const { bars } of coins)
      span.days = Math.max(
        span.days,
        ((bars.at(-1)?.t ?? 0) - (bars[0]?.t ?? 0)) / (DAY_MINUTES * MINUTE),
      )
    const strategies = group.strategies.map((strategy) => {
      const root = versionOf(idOf(strategy.name), strategy, group)
      return { ...strategy, exit: changes.find((own) => own.root === root)?.exit ?? strategy.exit }
    })
    tested.push(...testAll([{ group: { ...group, strategies }, coins, may }], costOf))
    const others = market.coins.filter(({ mint }) => !listed.has(mint))
    filtered.push(...testAll([{ group: { ...group, strategies }, coins: others, may }], costOf))
  }
  const filter = testFilter(await decidedCoins(writing), GROUPS[0]!.strategies, COST_PCT, costOf)
  const found = summary(tested, listed, DEFAULT_SETTINGS, Date.now(), span.days)
  const all = (own: Tested[]) =>
    own.filter(({ horizon }) => horizon === 'day').flatMap(({ trades }) => trades)
  const history = compareTrades(all(tested), all(filtered))
  const run = { ...found, filter: { ...filter, history }, costs }
  await saveRun(
    writing,
    run,
    tested.map(({ name, horizon, trades }) => ({ strategy: name, horizon, trades })),
  )
  const saved = await lastRun(writing)
  if (saved?.at !== run.at) throw new Error('The run was not saved.')
  await reading.destroy()
  await writing.destroy()
}
