import type { Candidate, LaunchpadAccess, Settings } from './types.ts'

/** No coin below this may be shown, judged, followed or bought. No setting can lower it. */
export const MIN_MCAP_USD = 1_000_000
/** A coin joins the feed a little above the minimum, so it does not flicker around it. */
export const JOIN_MCAP_USD = 1.05 * MIN_MCAP_USD

type Coin = Pick<Candidate, 'launchpadId' | 'mcapUsd'>
/** The same coin at a newer price. Its market cap moves along, so the minimum still counts. */
export const atPrice = (coin: Candidate, priceUsd: number): Candidate => ({
  ...coin,
  priceUsd,
  mcapUsd: coin.mcapUsd * (priceUsd / coin.priceUsd),
})

type Rules = Pick<Settings, 'launchpads'>

/** Off for a launchpad nobody switched on, and for a coin whose origin is not known. */
export const accessOf = (
  { launchpadId }: Pick<Coin, 'launchpadId'>,
  rules: Rules,
): LaunchpadAccess =>
  launchpadId !== null && Object.hasOwn(rules.launchpads, launchpadId)
    ? (rules.launchpads[launchpadId] ?? 'off')
    : 'off'

/**
 * The one rule about which coins the app may touch. Why a coin may not be shown, judged or
 * followed, or null when it may. Coins on "test" may be, but never with the pool or real money.
 */
export function whyHidden(coin: Coin, rules: Rules): string | null {
  if (!(coin.mcapUsd >= MIN_MCAP_USD)) return 'worth less than $1,000,000'
  if (coin.launchpadId === null) return 'its launchpad is not confirmed yet'
  return accessOf(coin, rules) === 'off' ? 'its launchpad is switched off' : null
}

/** Why a coin may not be bought, or null when it may. */
export const whyNotBuyable = (coin: Coin, rules: Rules): string | null =>
  whyHidden(coin, rules) ??
  (accessOf(coin, rules) === 'full' ? null : 'its launchpad is only being tested')

export const CAP_GROUPS = [
  { id: '1-3', label: '$1M to $3M', from: 1e6, to: 3e6 },
  { id: '3-10', label: '$3M to $10M', from: 3e6, to: 10e6 },
  { id: '10-50', label: '$10M to $50M', from: 10e6, to: 50e6 },
  { id: '50+', label: 'over $50M', from: 50e6, to: Infinity },
] as const
export type CapGroup = (typeof CAP_GROUPS)[number]['id']

export const capGroupOf = (mcapUsd: number): CapGroup | null =>
  CAP_GROUPS.find(({ from, to }) => mcapUsd >= from && mcapUsd < to)?.id ?? null
