import { createHash } from 'node:crypto'
import type { Adopted, Candidate, ExitPlan, Window } from '../shared/types.ts'
import { SURE_PCT, leastWinRate } from '../shared/profit.ts'
import { MIN_MCAP_USD } from '../shared/coinRules.ts'
import { RULES } from '../shared/playbook.ts'
import { databaseConfig, openDatabase } from './db/connect.ts'
import type { Database } from './db/connect.ts'
import { blindFrom, readSeries } from './db/candles.ts'
import { modelIdeas, saveLabInfos } from './db/labIdeas.ts'
import type { LabInfo, ModelIdea } from './agents/ideas.ts'
import {
  adopt,
  adoptedChanges,
  keptChanges,
  saveAttempt,
  triedBefore,
  triesOf,
  triesSince,
  undo,
} from './db/improvements.ts'
import {
  addVersion,
  finishBlindTurn,
  finishRun,
  fixedSince,
  hasPassedAll,
  moveOnWhenReady,
  saveResult,
  takeBlindTurn,
} from './db/labResults.ts'
import type { LabVersion, Stage } from './db/labResults.ts'
import { APP_DATABASE } from './db/setup.ts'
import type { CandleBar } from './engine/candles.ts'
import { describeStep, exitIdeas, isProvenBetter, isRegretted, tryOne } from './engine/improve.ts'
import type { Attempt } from './engine/improve.ts'
import { judge, pairedReplay, randomFrom, replay, stagesOf } from './engine/lab.ts'
import type { Entry, Judgement, LabStrategy, LabTrade, Options, Series } from './engine/lab.ts'
import { IDEA_STRATEGIES, stretchOf } from './labIdeas.ts'
import { STRATEGIES, signalsFor } from './engine/strategies.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** What a usual $10 trade costs, and a little more. */
const COST_PCT = 1.6 * RULES.costMargin
/** Longer trades are only for coins that proved they last. */
const ESTABLISHED_MCAP_USD = 10_000_000
const ESTABLISHED_DAYS = 60
const BENCHMARKS = ['BTC', 'SOL']

/** The first candle that starts at or after a moment, looking back from `index`. */
function startOf(bars: readonly CandleBar[], index: number, from: number): number {
  const back = (place: number): number =>
    place > 0 && bars[place - 1]!.t >= from ? back(place - 1) : place
  return back(index)
}
/** The change over some time up to the end of an hourly candle. null: its history is too short. */
function changePct(bars: readonly CandleBar[], index: number, ms: number): number | null {
  const now = bars[index]!
  const from = now.t + HOUR - ms
  if (bars[0]!.t > from) return null
  return (now.c / bars[startOf(bars, index, from)]!.o - 1) * 100
}

/** What happened in the last minutes. Who bought and who sold is not in candles. */
function windowOf(bars: readonly CandleBar[], index: number, minutes: number): Window {
  const now = bars[index]!
  const from = now.t - (minutes - 5) * MINUTE
  const start = startOf(bars, index, from)
  const own = bars.slice(start, index + 1)
  const volume = own.reduce((total, bar) => total + (bar.v ?? 0), 0)
  const upShare = now.c >= own[0]!.o ? 0.6 : 0.4
  return {
    // Without older candles the first price of that time is not known.
    priceChangePct: bars[0]!.t <= from ? (now.c / own[0]!.o - 1) * 100 : null,
    buyVolumeUsd: volume * upShare,
    sellVolumeUsd: volume * (1 - upShare),
    ...{ buys: 0, sells: 0, traders: 0, holderChangePct: null },
  }
}

/** The day strategies as they are, on five-minute candles. */
export const DAY_STRATEGIES: LabStrategy[] = STRATEGIES.map(({ id, name, exit }) => ({
  name,
  exit,
  wants: (bars, index) => {
    const windows = {
      m5: windowOf(bars, index, 5),
      h1: windowOf(bars, index, 60),
      h6: windowOf(bars, index, 360),
    }
    return signalsFor(windows as Candidate).some(({ strategy, enter }) => strategy === id && enter)
  },
}))

/** The average closing price of the last days. null: there are not that many days yet. */
function averageClose(bars: readonly CandleBar[], index: number, days: number): number | null {
  const from = bars[index]!.t - days * DAY
  if (bars[0]!.t > from) return null
  const own = bars.slice(startOf(bars, index, from), index + 1)
  return own.reduce((total, bar) => total + bar.c, 0) / own.length
}
const isBetween = (value: number | null, low: number, high: number) =>
  value !== null && value >= low && value <= high

/**
 * On hourly candles, sold within a day. Found among 2,544 patterns in the prices of 99 coins, older
 * and newer ones alike. Those coins are all still alive, which flatters a rule that buys crashes, so
 * only the test on prices from after it was written can tell.
 */
export const CRASH_STRATEGIES: LabStrategy[] = [
  {
    name: 'Crash: a fall of 60% in a week, at its low',
    exit: { stopPct: 15, takeProfits: [], trail: null, maxHoldMinutes: 24 * 60 },
    wants: (bars, index) => {
      const week = stretchOf(bars, index, 7 * DAY)
      const { c: close } = bars[index]!
      return week !== null && close <= week.high * 0.4 && close <= week.low * 1.2
    },
  },
]
/** On hourly candles, one to thirty days. */
export const SWING_STRATEGIES: LabStrategy[] = [
  {
    name: 'Swing: a dip inside a rising week',
    exit: {
      stopPct: 15,
      takeProfits: [
        { atPct: 20, sellFraction: 1 / 3 },
        { atPct: 35, sellFraction: 1 / 3 },
        { atPct: 50, sellFraction: 1 },
      ],
      trail: { armPct: 15, trailPct: 10 },
      maxHoldMinutes: 30 * 24 * 60,
    },
    wants: (bars, index) =>
      isBetween(changePct(bars, index, DAY), -15, -4) &&
      isBetween(changePct(bars, index, 7 * DAY), 10, Infinity),
  },
  {
    name: 'Trend: the highest price in 20 days',
    exit: {
      stopPct: 15,
      takeProfits: [],
      trail: { armPct: 15, trailPct: 15 },
      maxHoldMinutes: 30 * 24 * 60,
    },
    wants: (bars, index) => {
      const from = bars[index]!.t - 20 * DAY
      if (bars[0]!.t > from || index === 0) return false
      const before = bars.slice(startOf(bars, index - 1, from), index)
      return before.length > 0 && bars[index]!.c > Math.max(...before.map(({ h: high }) => high))
    },
  },
  {
    name: 'Range: a breakout after quiet days',
    exit: {
      stopPct: 12,
      takeProfits: [],
      trail: { armPct: 15, trailPct: 12 },
      maxHoldMinutes: 30 * 24 * 60,
    },
    // For five days it stayed within a quarter, and now it closes above that with twice the trading.
    wants: (bars, index) => {
      const bar = bars[index]!
      const quiet = stretchOf(bars, index, 5 * DAY)
      return (
        quiet !== null &&
        quiet.volume > 0 &&
        quiet.high <= quiet.low * 1.25 &&
        bar.c > quiet.high &&
        (bar.v ?? 0) > (2 * quiet.volume) / quiet.candles
      )
    },
  },
  {
    name: 'Snapback: far below its average, and turning',
    exit: { stopPct: 10, takeProfits: [], trail: null, maxHoldMinutes: 7 * 24 * 60 },
    // Only while the month did not collapse: a coin that is dying does not come back.
    wants: (bars, index) => {
      const bar = bars[index]!
      const [away, month] = [swingsAway(bars, index, 5), changePct(bars, index, 30 * DAY)]
      return away !== null && away <= -2 && bar.c > bar.o && isBetween(month, -30, Infinity)
    },
    leaves: (bars, index) => (swingsAway(bars, index, 5) ?? -1) >= 0,
  },
]

/** How far a price is from its own average of some days, in usual swings. null: not enough history. */
function swingsAway(bars: readonly CandleBar[], index: number, days: number): number | null {
  const average = averageClose(bars, index, days)
  if (average === null) return null
  const own = bars.slice(startOf(bars, index, bars[index]!.t - days * DAY), index + 1)
  const spread = Math.sqrt(
    own.reduce((total, bar) => total + (bar.c - average) ** 2, 0) / own.length,
  )
  return spread > 0 ? (bars[index]!.c - average) / spread : null
}

/** On daily candles, for as long as the trend is up. */
export const HOLD_STRATEGIES: LabStrategy[] = [
  {
    name: 'Fifty: above a rising average of 50 days',
    exit: { stopPct: 30, takeProfits: [], trail: null, maxHoldMinutes: 365 * 24 * 60 },
    wants: (bars, index) => {
      const average = averageClose(bars, index, 50)
      const before = index >= 5 ? averageClose(bars, index - 5, 50) : null
      return average !== null && before !== null && average > before && bars[index]!.c > average
    },
    leaves: (bars, index) => {
      const average = averageClose(bars, index, 50)
      return average !== null && bars[index]!.c < average
    },
  },
  {
    name: 'Hold: above the average of 20 days',
    exit: { stopPct: 30, takeProfits: [], trail: null, maxHoldMinutes: 365 * 24 * 60 },
    wants: (bars, index) => {
      const average = averageClose(bars, index, 20)
      return average !== null && bars[index]!.c > average
    },
    leaves: (bars, index) => {
      const average = averageClose(bars, index, 20)
      return average !== null && bars[index]!.c < average
    },
  },
]

/**
 * Buys only while the coin was worth enough and old enough at that moment. How much money its market
 * held is not known for the past.
 */
const whileAllowed = (
  /** By the first candle of a coin, which also a shortened history begins with. */
  supplyOf: Map<CandleBar, number>,
  lowestUsd: number,
  days: number,
): Entry => {
  return (bars, index) => {
    const [first, now] = [bars[0]!, bars[index]!]
    const supply = supplyOf.get(first)
    return supply !== undefined && now.t - first.t >= days * DAY && now.c * supply >= lowestUsd
  }
}

export interface Group {
  title: string
  style: LabVersion['style']
  strategies: LabStrategy[]
  minutes: number
  lowestUsd: number
  days: number
  isOnce: boolean
  /** Trades it needs in both backtests, in the blind test and in the future test. */
  needed: [number, number, number, number]
}
/** The parts of a group that decide what is bought and when. */
type Terms = Pick<Group, 'minutes' | 'lowestUsd' | 'days' | 'isOnce'>
const ANY_TERMS: Terms = { minutes: 5, lowestUsd: 0, days: 0, isOnce: false }
const SAMPLE = { coins: 8, candles: 3_000, seed: 20_261_231 }

/** The same made-up coins every time: quiet and wild, rising and collapsing, with holes in between. */
export function sampleCoins(minutes: number): Series[] {
  const random = randomFrom(SAMPLE.seed)
  return Array.from({ length: SAMPLE.coins }, (_, coin) => {
    const wildness = 0.01 + 0.012 * coin
    const state = { price: 1, drift: 0 }
    const bars = Array.from({ length: SAMPLE.candles }, (_candle, index) => {
      if (random() < 0.03) state.drift = (random() - 0.5) * wildness
      // Pulled back towards where it began, so that every limit is crossed many times.
      const pull = -Math.log(state.price) * 0.002
      // Now and then a crash or a leap, because some rules are only about those.
      const shock = random() < 0.01 ? (random() - 0.6) * 1.2 : 0
      const usual = (random() - 0.5) * 2 * wildness + state.drift + pull
      const [open, move] = [state.price, usual + shock]
      state.price = open * Math.exp(move)
      const [top, bottom] = [Math.max(open, state.price), Math.min(open, state.price)]
      return {
        ...{ t: index * minutes * MINUTE, o: open, h: top * (1 + random() * wildness) },
        ...{ l: bottom * (1 - random() * wildness), c: state.price },
        // A leap comes with far more trading, because some rules are about that.
        v: random() * (shock ? 100_000 : 10_000),
      }
    })
    return { mint: `Sample${coin}`, bars: bars.filter(() => random() > 0.02) }
  })
}

/**
 * Named after what a strategy does on made-up coins, not after how it is written. Any change in a
 * rule, a limit or the exits changes a trade there, so no result is ever taken over. A remark or
 * another way of writing the same changes nothing, so it does not give a second look either.
 */
export function versionOf(
  strategyId: string,
  strategy: LabStrategy,
  { minutes, lowestUsd, days, isOnce }: Terms = ANY_TERMS,
): string {
  const coins = sampleCoins(minutes)
  // Worth about the least that is allowed, so that limit is crossed as well.
  const supply = lowestUsd || 1
  const may = whileAllowed(new Map(coins.map(({ bars }) => [bars[0]!, supply])), lowestUsd, days)
  const does = createHash('sha256')
  for (const { bars } of coins)
    for (const index of bars.keys()) {
      const wants = strategy.wants(bars, index) && may(bars, index)
      does.update(`${Number(wants)}${Number(strategy.leaves?.(bars, index) ?? false)}`)
    }
  for (const once of [isOnce, false]) {
    const trades = replay({ ...strategy, may }, coins, { costPct: COST_PCT, isOnce: once })
    for (const { mint, openedAt, closedAt, resultPct } of trades)
      does.update(`${mint} ${openedAt} ${closedAt} ${resultPct.toFixed(6)};`)
  }
  does.update(JSON.stringify([minutes, lowestUsd, days, isOnce, strategy.exit]))
  return `${strategyId}@${does.digest('hex').slice(0, 12)}`
}

const ESTABLISHED = { lowestUsd: ESTABLISHED_MCAP_USD, days: ESTABLISHED_DAYS, isOnce: false }
/** Trades needed in both backtests, the blind test and the future. Longer trades are fewer and wilder. */
export const GROUPS: Group[] = [
  {
    ...{ title: 'Hourly: trades within a day', style: 'day' },
    strategies: [...DAY_STRATEGIES, ...IDEA_STRATEGIES],
    ...{ minutes: 5, lowestUsd: MIN_MCAP_USD, days: 0, isOnce: true, needed: [100, 50, 50, 100] },
  },
  {
    ...{ title: 'Hourly candles: trades within a day', style: 'day', strategies: CRASH_STRATEGIES },
    // The same terms as other day trades, but hourly histories are there for many more coins.
    ...{ minutes: 60, lowestUsd: MIN_MCAP_USD, days: 0, isOnce: true, needed: [100, 50, 50, 100] },
  },
  {
    ...{ title: 'Daily: trades of 1 to 30 days', style: 'swing', strategies: SWING_STRATEGIES },
    ...{ minutes: 60, needed: [100, 50, 50, 150], ...ESTABLISHED },
  },
  {
    ...{ title: 'Monthly: holding for longer', style: 'hold', strategies: HOLD_STRATEGIES },
    ...{ minutes: 1_440, needed: [100, 50, 50, 150], ...ESTABLISHED },
  },
]

const termsOf = ({ isOnce, style }: Group) => ({
  isOnce,
  // For day trades the pool judges the win rate. A longer strategy has too few trades there.
  ...(style === 'day' ? {} : { leastWonPct: leastWinRate(style), surePct: SURE_PCT }),
})

interface Market {
  coins: Series[]
  others: Series[]
  may: Entry
  mayOnceMet: Entry
}
/** The coins of a group, with the rule that says when each may be bought. */
export async function marketOf(
  database: Database,
  { minutes, lowestUsd, days }: Pick<Group, 'minutes' | 'lowestUsd' | 'days'>,
  isBlind = false,
): Promise<Market> {
  const all = await readSeries(database, minutes, isBlind)
  const coins = all.filter(({ mint }) => !BENCHMARKS.includes(mint))
  const supplyOf = new Map(
    coins.flatMap(({ bars, supply }) =>
      supply === null || !bars[0] ? [] : [[bars[0], supply] as const],
    ),
  )
  const others: Series[] = all.filter(({ mint }) => BENCHMARKS.includes(mint))
  const metAt = new Map(
    coins.flatMap(({ bars, metAt }) =>
      metAt === null || !bars[0] ? [] : [[bars[0], metAt] as const],
    ),
  )
  const may = whileAllowed(supplyOf, lowestUsd, days)
  const observations = new Map(coins.map(({ bars, observed }) => [bars[0], observed]))
  /** Without hindsight: a coin counts only from the moment the app had really met it. */
  const mayOnceMet: Entry = (bars, index) => {
    const first = bars[0]!
    const current = bars[index]!
    const supply = observations.get(first)?.[index]
    return (
      supply !== null &&
      supply !== undefined &&
      current.t >= (metAt.get(first) ?? Infinity) &&
      current.t - first.t >= days * DAY &&
      current.c * supply >= lowestUsd
    )
  }
  return { coins, others, may, mayOnceMet }
}

const inPercent = (value: number | null) => (value === null ? 'unknown' : `${value.toFixed(2)}%`)
function describe(found: Judgement): string {
  const instead = Object.entries(found.insteadPct)
    .map(([name, value]) => `${name} ${inPercent(value)}`)
    .join(', ')
  const verdict = found.hasPassed ? 'NOT REJECTED' : !found.isKnown ? 'not known yet' : 'rejected'
  const months = found.months
    .map(({ month, trades, averagePct }) => `${month} ${inPercent(averagePct)} (${trades})`)
    .join(', ')
  return `${verdict}. ${found.why}
  ${found.trades} trades in ${found.coins} coins, average ${inPercent(found.averagePct)}, won ${inPercent(found.wonPct)}, surely above ${inPercent(found.surelyAbovePct)}. At random ${inPercent(found.chancePct)}. Instead: ${instead}${months ? `\n  By month: ${months}` : ''}`
}

/** Its one look at the hidden prices. Only says whether it passed. */
async function blindTest(
  database: Database,
  group: Group,
  strategy: LabStrategy,
  second: Judgement,
) {
  const { name } = strategy
  const strategyId = idOf(name)
  const version = {
    strategyId,
    name,
    style: group.style,
    versionId: versionOf(strategyId, strategy, group),
  }
  const middlePct = second.averagePct ?? 0
  const lowPct = Math.min(middlePct, second.surelyAbovePct ?? middlePct)
  const expected = { lowPct, middlePct, highPct: 2 * middlePct - lowPct, trades: second.trades }
  const turn = await takeBlindTurn(database, version.versionId, expected, Date.now())
  if ('refused' in turn) return turn.refused
  const { coins, others, may } = await marketOf(database, group, true)
  const options = { costPct: COST_PCT, ...termsOf(group), period: turn }
  const found = judge({ ...strategy, may }, coins, options, group.needed[2], others)
  const hasPassed = await finishBlindTurn(database, version, turn, found, Date.now())
  return hasPassed ? 'passed' : found.isKnown ? 'failed' : 'not known yet: too few trades'
}
/**
 * On prices from after its rules were fixed, and on coins the app had met by then. Nobody could have
 * known them, so this counts most. It needs time, not another try: it runs again every day.
 */
async function futureTest(
  database: Database,
  group: Group,
  strategy: LabStrategy,
  version: LabVersion,
  { coins, others, mayOnceMet }: Market,
) {
  const from = await fixedSince(database, version.versionId)
  if (from === null) return
  const options = {
    costPct: COST_PCT,
    futureMinutes: group.minutes,
    settledBefore: Date.now() - SETTLED_MS,
    ...termsOf(group),
    period: { from, to: Infinity },
  }
  const needed = group.needed[3]
  const found = judge({ ...strategy, may: mayOnceMet }, coins, options, needed, others)
  await saveResult(database, version, 'future', found, Date.now())
  console.info(`${strategy.name}, future: ${describe(found)}`)
}
/**
 * Histories are brought up to date once a week. Younger trades would still change what an earlier look
 * had seen, and every change would be one more chance for luck.
 */
const SETTLED_MS = 8 * DAY
/** A little less and a little more of each part of an exit plan, one at a time. */
const nearbyExits = (exit: ExitPlan): { label: string; exit: ExitPlan }[] =>
  [0.8, 1.25].flatMap((times) => {
    const word = times < 1 ? 'smaller' : 'larger'
    return [
      { label: `a ${word} stop`, exit: { ...exit, stopPct: exit.stopPct * times } },
      ...(exit.takeProfits.length
        ? [
            {
              label: `${word} targets`,
              exit: {
                ...exit,
                takeProfits: exit.takeProfits.map((own) => ({ ...own, atPct: own.atPct * times })),
              },
            },
          ]
        : []),
      {
        label: times < 1 ? 'a shorter time' : 'a longer time',
        exit: { ...exit, maxHoldMinutes: exit.maxHoldMinutes * times },
      },
    ]
  })
/** The settings next to its own that lose money. A real edge does not hang on one exact number. */
export function weakNeighbour(
  strategy: LabStrategy,
  coins: Series[],
  options: Options,
): string | null {
  const weak = nearbyExits(strategy.exit).find(({ exit }) => {
    const trades = replay({ ...strategy, exit }, coins, options)
    return trades.reduce((total, { resultPct }) => total + resultPct, 0) <= 0
  })
  return weak?.label ?? null
}

/** The plan of the loop: few ideas a day, so that luck gets few chances. */
const MOST_IDEAS_A_DAY = 8

/**
 * The strategy as the loop has it now: with the last change that was kept, unless that turned out
 * worse. Ideas build on each other, so a strategy may get better in several steps. The paper pool
 * only gets a change that passed every test itself and also beats what the pool uses now.
 */
export async function currentOf(
  database: Database,
  group: Group,
  strategy: LabStrategy,
  market: Pick<Market, 'coins' | 'mayOnceMet'>,
  now: number,
): Promise<LabStrategy> {
  const strategyId = idOf(strategy.name)
  const needed = group.needed[3]
  const changes = await keptChanges(database, versionOf(strategyId, strategy, group))
  const [newest] = changes
  if (!newest) return strategy
  const since = (from: number, exit: ExitPlan, other: ExitPlan) => {
    const [after, before] = pairedReplay(
      { ...strategy, exit, may: market.mayOnceMet },
      other,
      market.coins,
      {
        futureMinutes: group.minutes,
        ...{ costPct: COST_PCT, isOnce: group.isOnce, period: { from, to: Infinity } },
      },
    )
    const isSettled = ({ closedAt }: LabTrade) => closedAt <= now - SETTLED_MS
    return [after.filter(isSettled), before.filter(isSettled)] as const
  }
  const undoIt = async (id: string, than: string) => {
    await undo(database, id, `On prices from after the change it did worse than ${than}.`, now)
    return currentOf(database, group, strategy, market, now)
  }
  const deployed = changes.find(({ inUse }) => inUse !== null)
  if (deployed?.inUse) {
    // Only what came after it was put to use counts, so earlier wins cannot hide later losses.
    const { since: from, instead } = deployed.inUse
    if (isRegretted(...since(from, deployed.exit, instead), needed))
      return undoIt(deployed.id, 'what the desk used before')
  }
  if (newest.inUse) return { ...strategy, exit: newest.exit }
  if (isRegretted(...since(newest.since, newest.exit, newest.before), needed))
    return undoIt(newest.id, 'before')
  const used = deployed?.exit ?? strategy.exit
  const version = versionOf(strategyId, { ...strategy, exit: newest.exit }, group)
  if (
    isProvenBetter(...since(newest.since, newest.exit, used), needed) &&
    (await hasPassedAll(database, version))
  ) {
    const why =
      'It passed every test, makes money, and did better on prices from after it was found. The desk sells this way now.'
    await adopt(database, newest.id, used, why, now)
  }
  return { ...strategy, exit: newest.exit }
}

/** What the desk may use now. Checked against the strategies as they are written today. */
export async function adoptedNow(database: Database): Promise<Adopted[]> {
  const changes = await adoptedChanges(database)
  if (!changes.length) return []
  const group = GROUPS[0]!
  return STRATEGIES.flatMap(({ id, name }) => {
    const strategy = DAY_STRATEGIES.find((own) => own.name === name)!
    const root = versionOf(idOf(name), strategy, group)
    const own = changes.find((change) => change.root === root)
    return own ? [{ strategy: id, exit: own.exit, since: own.since, why: own.why }] : []
  })
}

/** One new idea about when to sell, for a strategy that has enough trades to tell. */
export async function improve(
  database: Database,
  group: Group,
  { original, now: current }: { original: LabStrategy; now: LabStrategy },
  { coins, may }: Pick<Market, 'coins' | 'may'>,
  periods: ReturnType<typeof stagesOf>,
  now: number,
  /** Ideas of a model, held to the same limits as the ones of code. */
  suggested: ModelIdea[] = [],
): Promise<Attempt | null> {
  if ((await triesSince(database, now - DAY)) >= MOST_IDEAS_A_DAY) return null
  const strategyId = idOf(original.name)
  const versionBy = (exit: ExitPlan) => versionOf(strategyId, { ...original, exit }, group)
  const theirs = suggested.filter(
    ({ strategy, exit }) =>
      strategy === original.name &&
      describeStep(current.exit, original.exit, group.style, exit) !== null,
  )
  const all = [...theirs, ...exitIdeas(current.exit, original.exit, group.style)].map((idea) => ({
    ...{ ...idea, version: versionBy(idea.exit) },
  }))
  const before = [versionBy(original.exit), versionBy(current.exit)] as const
  const tried = await triedBefore(database, [...all.map(({ version }) => version)])
  const attempt = tryOne({
    now: { ...current, may },
    ideas: all.filter(({ version }) => !tried.has(version) && !before.includes(version)),
    ...{ series: coins, options: { costPct: 1.5 * COST_PCT, isOnce: group.isOnce } },
    ...{ ...periods, needed: [group.needed[0], group.needed[1]] },
    triedBefore: await triesOf(database, before[0]),
  })
  if (!attempt) return null
  const toVersion = versionBy(attempt.exit)
  const own = { root: before[0], fromVersion: before[1], toVersion, before: current.exit }
  if (attempt.isBetter)
    await addVersion(
      database,
      { ...{ strategyId, name: original.name, style: group.style }, versionId: toVersion },
      { exit: attempt.exit, parent: before[1], reason: attempt.label },
    )
  await saveAttempt(database, own, attempt, now)
  return attempt
}
export const idOf = (name: string) => `lab-${name.split(':')[0]!.toLowerCase()}`

if (import.meta.main) {
  const config = databaseConfig()
  if (!config) throw new Error('database.local.json is missing.')
  // The agents' login, because the database itself then refuses the prices of the blind test.
  const reading = openDatabase(config, 'agents', APP_DATABASE)
  const writing = openDatabase(config, 'app', APP_DATABASE)
  const now = Date.now()
  const periods = stagesOf(now - 183 * DAY, (await blindFrom(writing, now)).getTime())
  const { first, second } = periods
  const ideas = (await modelIdeas(writing))?.ideas ?? []
  const infos: LabInfo[] = []
  for (const group of GROUPS) {
    const { coins, others, may } = await marketOf(reading, group)
    const candles = coins.reduce((total, { bars }) => total + bars.length, 0)
    console.info(`\n${group.title}. ${coins.length} coins, ${candles} candles.`)
    // With the newest prices, which only the test of the future may use.
    const whole = await marketOf(writing, group, true)
    for (const original of group.strategies) {
      const strategy = await currentOf(writing, group, original, whole, Date.now())
      infos.push({
        ...{ name: original.name, style: group.style },
        ...{ exit: strategy.exit, original: original.exit },
      })
      const strategyId = idOf(strategy.name)
      const version = {
        ...{ strategyId, name: strategy.name, style: group.style },
        versionId: versionOf(strategyId, strategy, group),
      }
      const run = async (stage: Stage, period: typeof first, costPct: number, needed: number) => {
        const options = { costPct, ...termsOf(group), period }
        const result = judge({ ...strategy, may }, coins, options, needed, others)
        // Only the first test was used to choose settings, so only there they can fit too well.
        const weak =
          stage === 'backtest-1' && result.hasPassed
            ? weakNeighbour({ ...strategy, may }, coins, options)
            : null
        const found = weak
          ? { ...result, hasPassed: false, why: `With ${weak} it loses money. ${result.why}` }
          : result
        console.info(`${strategy.name}, ${stage}: ${describe(found)}`)
        await saveResult(writing, version, stage, found, Date.now())
        return found
      }
      const one = await run('backtest-1', first, COST_PCT, group.needed[0])
      const two = await run('backtest-2', second, 1.5 * COST_PCT, group.needed[1])
      await futureTest(writing, group, strategy, version, whole)
      if (one.hasPassed && two.hasPassed)
        console.info(`${strategy.name}, blind: ${await blindTest(writing, group, strategy, two)}`)
      const market = { coins, may }
      const pair = { original, now: strategy }
      const tried = await improve(writing, group, pair, market, periods, Date.now(), ideas)
      if (tried)
        console.info(
          `${strategy.name}, ${tried.isBetter ? 'kept' : 'rejected'}: ${tried.label}. ${tried.why}`,
        )
    }
  }
  if (await moveOnWhenReady(writing, Date.now()))
    console.info('The hidden prices are normal ones now. Newer ones are hidden instead.')
  await saveLabInfos(writing, infos, Date.now())
  await finishRun(writing, Date.now())
  console.info(
    '\nNothing here is proof. These are coins the app knows because they did well enough to be met, so results look better than they were. That can reject a strategy, never prove one. Random buying has the same advantage; BTC and SOL do not.\nCandles do not say who bought and who sold, so day strategies use a guess: 60% on the side the price went.',
  )
  await reading.destroy()
  await writing.destroy()
}
