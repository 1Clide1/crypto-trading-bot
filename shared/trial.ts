import { leastWinRate } from './profit.ts'
import { isByTheRules, isDeskTrade } from './types.ts'
import type { PoolSummary, Position, Trade } from './types.ts'

const DAY_MS = 24 * 60 * 60_000
/** A week on paper, then a week in which the user may let real money copy the trades. */
export const TRIAL_DAYS = 14
export const PAPER_DAYS = 7
/** The first report comes after a week, then every week, also after the trial. */
export const REPORT_EVERY_DAYS = 7
/** With fewer trades, a result says more about luck. */
const ENOUGH_TRADES = 20
const LEAST_UPTIME_PCT = 90
/** What the pool has to make in 30 days, after costs. */
const GOAL_PCT = 10

/** The day of the trial, from 1. null: it has not begun. */
export const trialDay = (startedAt: number | null, now: number): number | null =>
  startedAt === null || now < startedAt ? null : Math.floor((now - startedAt) / DAY_MS) + 1

/** The newest report that should be there by now, by its day. null: none yet. */
export function reportDue(startedAt: number | null, now: number): number | null {
  const day = trialDay(startedAt, now)
  if (day === null) return null
  const done = Math.floor((day - 1) / REPORT_EVERY_DAYS) * REPORT_EVERY_DAYS
  return done > 0 ? done : null
}

export interface TrialFacts {
  startedAt: number
  until: number
  /** Every trade the pool paid for and finished, also on coins that only nearly met the rules. */
  trades: number
  wonPct: number | null
  /** After costs, and never with a refill counted as profit. */
  netUsd: number
  netPct: number
  refills: number
  /** null: unknown. Then it is never called good enough. */
  uptimePct: number | null
  /** The part of it on coins that met every rule. */
  byTheRules: { trades: number; netUsd: number }
  /** Not finished yet, so not in the result. gainUsd: what they would add if sold now. */
  open: { trades: number; gainUsd: number }
}
type OpenTrade = Pick<Position, 'openedAt' | 'pickedBy' | 'costUsd' | 'realizedUsd'> & {
  worthUsd: number
}
const sumOf = (trades: Pick<Trade, 'pnlUsd'>[]) =>
  trades.reduce((total, { pnlUsd }) => total + pnlUsd, 0)

/** What the pool made since the trial began. Only trades by hand are left out. */
export function trialFacts(
  { startedAt, until }: Pick<TrialFacts, 'startedAt' | 'until'>,
  all: Trade[],
  pools: Pick<PoolSummary, 'startedAt' | 'startUsd'>[],
  { uptimePct, open }: { uptimePct: number | null; open: OpenTrade[] },
): TrialFacts {
  const own = all.filter(
    (trade) => isDeskTrade(trade) && trade.openedAt >= startedAt && trade.closedAt <= until,
  )
  const netUsd = sumOf(own)
  const byTheRules = own.filter(isByTheRules)
  const waiting = open.filter((trade) => isDeskTrade(trade) && trade.openedAt >= startedAt)
  const inUse = pools.findLast((pool) => pool.startedAt <= startedAt) ?? pools[0]
  return {
    ...{ startedAt, until, trades: own.length, netUsd, uptimePct },
    wonPct: own.length ? (own.filter(({ pnlUsd }) => pnlUsd > 0).length / own.length) * 100 : null,
    netPct: inUse ? (netUsd / inUse.startUsd) * 100 : 0,
    // The first pool there is refilled nothing: the user began with it.
    refills: pools.slice(1).filter((pool) => pool.startedAt > startedAt && pool.startedAt <= until)
      .length,
    byTheRules: { trades: byTheRules.length, netUsd: sumOf(byTheRules) },
    open: {
      trades: waiting.length,
      gainUsd: waiting.reduce(
        (total, { worthUsd, realizedUsd, costUsd }) => total + worthUsd + realizedUsd - costUsd,
        0,
      ),
    },
  }
}

export type TrialVerdict = 'too early' | 'working' | 'not working' | 'not good enough'
/** One plain answer. Bad news is never softened, and a good week is never called proof. */
export function verdictOf(facts: TrialFacts): { verdict: TrialVerdict; why: string } {
  const { trades, wonPct, netUsd, netPct, uptimePct, startedAt, until, refills } = facts
  const days = Math.max(1, (until - startedAt) / DAY_MS)
  const won = `${(wonPct ?? 0).toFixed(0)}% of ${trades} trades won`
  const net = `${netUsd < 0 ? '−' : '+'}$${Math.abs(netUsd).toFixed(2)} after costs`
  if (refills > 0 || (trades >= ENOUGH_TRADES && netUsd <= 0))
    return {
      verdict: 'not working',
      why: `${won}, and the result is ${net}.${refills ? ` The money ran out ${refills} ${refills === 1 ? 'time' : 'times'}.` : ''} Do not use real money.`,
    }
  if (trades < ENOUGH_TRADES)
    return {
      verdict: 'too early',
      why: `Only ${trades} of the ${ENOUGH_TRADES} trades it takes to say anything. So far the result is ${net}.`,
    }
  const problems = [
    ...((wonPct ?? 0) < leastWinRate('day') ? [`only ${won}`] : []),
    ...((netPct / days) * 30 < GOAL_PCT
      ? [`at this pace it makes less than ${GOAL_PCT}% in 30 days`]
      : []),
    ...(uptimePct === null
      ? ['how long the app ran is unknown']
      : uptimePct < LEAST_UPTIME_PCT
        ? [`the app ran only ${uptimePct.toFixed(0)}% of the time`]
        : []),
  ]
  return problems.length
    ? { verdict: 'not good enough', why: `It made money (${net}), but ${problems.join(', and ')}.` }
    : {
        verdict: 'working',
        why: `${won}, ${net}. That is a good start and no proof: the checks for real money ask for far more trades.`,
      }
}
