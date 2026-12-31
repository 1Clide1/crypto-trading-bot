import type { DeskSnapshot, Position, Decision, Trade, StrategySwitch } from '../../shared/types.ts'
import { EXIT, signed } from './lib.tsx'

export const STEPS = [
  'Watching',
  'Comparing',
  'Checking',
  'Deciding',
  'Buying or skipping',
  'In a trade',
  'Result',
] as const
type Step = (typeof STEPS)[number]
type Activity = Pick<
  DeskSnapshot,
  'control' | 'running' | 'mode' | 'modeDetail' | 'comparing' | 'checking' | 'lastScanAt'
> & {
  positions: Pick<Position, 'symbol'>[]
  decisions: Pick<Decision, 'at' | 'symbol' | 'action' | 'reason'>[]
  trades: Pick<Trade, 'symbol' | 'exitReason' | 'closedAt' | 'pnlUsd'>[]
}
const names = (coins: Pick<Position, 'symbol'>[]) =>
  coins
    .slice(0, 3)
    .map((coin) => coin.symbol)
    .join(', ') + (coins.length > 3 ? ` and ${coins.length - 3} more` : '')
const EVENT_MS = 15000

export function currentStep(desk: Activity, now: number): { step: Step | null; detail: string } {
  const { mode, modeDetail, checking, comparing, positions } = desk
  if (
    !desk.running ||
    desk.control === 'user' ||
    mode === 'idle' ||
    mode === 'handed-over' ||
    mode === 'paused' ||
    mode === 'halted'
  )
    return { step: null, detail: modeDetail }
  if (checking.length)
    return {
      step: 'Checking',
      detail: `${names(checking)} · Checking coin facts before asking the judges.`,
    }
  if (mode === 'judging') return { step: 'Deciding', detail: modeDetail }
  if (comparing.length)
    return {
      step: 'Comparing',
      detail: `${names(comparing)} · Comparing the strongest candidates in the feed.`,
    }
  const [decision] = desk.decisions
  const [trade] = desk.trades
  const recent = (at: number) => at <= now && at >= Math.max(now - EVENT_MS, desk.lastScanAt ?? 0)
  if (trade && recent(trade.closedAt) && (!decision || trade.closedAt >= decision.at))
    return {
      step: 'Result',
      detail: `${trade.symbol} · ${EXIT[trade.exitReason]} · ${signed(trade.pnlUsd)} after costs`,
    }
  if (decision && recent(decision.at))
    return {
      step: 'Buying or skipping',
      detail: `${decision.symbol} · ${decision.action === 'buy' ? 'Bought' : 'Skipped'} · ${decision.reason}`,
    }
  if (positions.length) return { step: 'In a trade', detail: `${names(positions)} · ${modeDetail}` }
  return { step: 'Watching', detail: modeDetail }
}

type SwitchValue = Pick<StrategySwitch, 'pool' | 'poolUsd'>
export function changeDuring(
  start: SwitchValue,
  next: SwitchValue | undefined,
  balance: number | undefined,
) {
  const end = next?.pool === start.pool ? next.poolUsd : balance
  return end === undefined ? null : end - start.poolUsd
}
export function outcome(pnlUsd: number) {
  return pnlUsd > 0 ? 'Worked' : pnlUsd < 0 ? 'Failed' : 'Even'
}
export const isNews = (change: Pick<StrategySwitch, 'at' | 'from'> | undefined, now: number) =>
  !!change?.from && now >= change.at && now - change.at < 30000
