import type { ProviderUsage } from './types.ts'

/** The user hears about a limit at these points, long before a model has to stop. */
export const HEADS_UP_PCT = [80, 90, 98] as const

export interface HeadsUp {
  /** The same limit is told about once for each point, and again after it was reset. */
  key: string
  label: string
  usedPct: number
  resetsAt: number
}
/**
 * Every limit of a model that passed a point. Only the last point counts, so nobody hears two at once.
 * Also of a model that is off in the desk: the threads that build the app use up the same plan.
 */
export function headsUps({ provider, configured, windows }: ProviderUsage): HeadsUp[] {
  if (!configured || provider === 'local') return []
  return windows.flatMap(({ label, usedPct, resetsAt }) => {
    const passed = HEADS_UP_PCT.findLast((pct) => usedPct >= pct)
    // Providers give the time of a reset to the second, and not always the same second.
    const reset = Math.round(resetsAt / 600_000)
    return passed === undefined
      ? []
      : [{ key: `${provider}:${label}:${reset}:${passed}`, label, usedPct, resetsAt }]
  })
}
