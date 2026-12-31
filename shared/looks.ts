/** How a coin has done by the time its look is over. */
export const LOOK_HOURS = 4
export const LOOK_MOVE_PCT = 10
/** With fewer coins, a share says more about luck than about the reason. */
export const ENOUGH_LOOKS = 20

/** What the desk thought of a coin at one moment: that a strategy wanted it, or why it was passed over. */
export const LOOK_REASONS = {
  /** Models were compared on it. Kept apart from what the desk itself thought. */
  trial: { label: 'Used to compare models', isSafety: false },
  wanted: { label: 'A strategy wanted it', isSafety: false },
  close: { label: 'Nearly met the rules', isSafety: false },
  /** Only to see whether following well-known wallets would pay. */
  wallets: { label: 'Bought by tracked wallets', isSafety: false },
  'no-entry': { label: 'No strategy wanted it yet', isSafety: false },
  'min-score': { label: 'Quality too low', isSafety: false },
  judges: { label: 'Claude or Grok said no', isSafety: false },
  small: { label: 'Worth under $1M', isSafety: false },
  'min-mcap': { label: 'Under your smallest size', isSafety: false },
  'max-mcap': { label: 'Over your largest size', isSafety: false },
  'min-liquidity': { label: 'Too little money in its market', isSafety: true },
  launchpad: { label: 'Launchpad off or not known', isSafety: true },
  scam: { label: 'Worth $1M about an hour after it was made', isSafety: true },
  'early-rise': { label: 'First 90 minutes not checked yet', isSafety: true },
  'transfer-fee': { label: 'Takes a cut of every trade', isSafety: true },
  'mint-authority': { label: 'More coins could be made', isSafety: true },
  'freeze-authority': { label: 'Wallets could be frozen', isSafety: true },
  'top-holders': { label: 'Too much held by the top wallets', isSafety: true },
  bundled: { label: 'Too much held by linked wallets', isSafety: true },
  'rug-risk': { label: 'Warning in its safety report', isSafety: true },
} as const satisfies Record<string, { label: string; isSafety: boolean }>
export type LookReason = keyof typeof LOOK_REASONS

export const isLookReason = (check: string): check is LookReason =>
  Object.hasOwn(LOOK_REASONS, check)

export interface CoinLook {
  mint: string
  symbol: string
  at: number
  reason: LookReason
  priceUsd: number
}
/** What became of the coins with one reason. */
export interface LookResult {
  reason: LookReason
  /** Different coins, because the same one can be looked at more than once. */
  coins: number
  up: number
  down: number
  neither: number
  /** The app was off, or the price went missing. Never counted as a result. */
  unknown: number
  pending: number
  /** The average change after an hour, before costs. */
  hourPct: number | null
}

export const resultsOf = ({ up, down, neither }: LookResult) => up + down + neither
/** The share that gained 10% before it lost 10%. null until there are enough. */
export function upShareOf(result: LookResult | undefined): number | null {
  const known = result ? resultsOf(result) : 0
  return result && known >= ENOUGH_LOOKS ? (result.up / known) * 100 : null
}
export function describeLooks(result: LookResult | undefined): string {
  const share = upShareOf(result)
  return result && share !== null
    ? `${Math.round(share)}% of ${resultsOf(result)} looks at such coins gained ${LOOK_MOVE_PCT}% first`
    : 'too few coins like it so far'
}
