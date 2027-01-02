import type { BundlerCheck, Candidate, LaunchpadAccess, Settings } from './types.ts'

/** No coin below this may be judged, traded on paper or bought. Its price may be followed. */
export const MIN_MCAP_USD = 1_000_000
/** A coin joins the feed a little above the minimum, so it does not flicker around it. */
export const JOIN_MCAP_USD = 1.05 * MIN_MCAP_USD

/** Smaller coins may be shown below the others, down to this. */
export const SMALLEST_SHOWN_USD = 20_000
/** With less than this, hardly anyone could sell. */
export const SMALL_LIQUIDITY_USD = 15_000
/** Worth $1M within this time after it was made is treated as a scam: "an hour or so". */
export const EARLY_MS = 90 * 60_000
/** The free price history goes back this far. */
export const OLDEST_CHECK_MS = 180 * 24 * 60 * 60_000

type Coin = Pick<Candidate, 'launchpadId' | 'mcapUsd' | 'earlyRise'>
/** The same coin at a newer price. Its market cap moves along, so the minimum still counts. */
export const atPrice = (coin: Candidate, priceUsd: number): Candidate => ({
  ...coin,
  priceUsd,
  mcapUsd: coin.mcapUsd * (priceUsd / coin.priceUsd),
})

/** The exchanges that list a coin now. null: not known. */
export const listedOn = ({ listings }: Pick<Candidate, 'listings'>) =>
  listings ? listings.on.filter(({ goneAt }) => goneAt === null) : null

/** RugCheck names at most this many groups, so there may be more. */
const MOST_GROUPS = 10
/** Whether linked wallets may hold more than what was measured. */
export const isAtLeast = (check: Pick<BundlerCheck, 'groups'> | null | undefined): boolean =>
  (check?.groups?.length ?? 0) >= MOST_GROUPS

/** How long ago the newest listing came that the app saw appear. null: none that is known to be new. */
export function newestListingDays(coin: Pick<Candidate, 'listings'>, now: number) {
  const seen = (listedOn(coin) ?? []).flatMap(({ isNew, firstSeenAt }) =>
    isNew ? [firstSeenAt] : [],
  )
  return seen.length ? Math.max(0, (now - Math.max(...seen)) / 86_400_000) : null
}

type Rules = Pick<Settings, 'launchpads'>

/** Off for a launchpad nobody switched on, and for a coin whose origin is not known. */
export const accessOf = (
  { launchpadId }: Pick<Coin, 'launchpadId'>,
  rules: Rules,
): LaunchpadAccess =>
  launchpadId !== null && Object.hasOwn(rules.launchpads, launchpadId)
    ? (rules.launchpads[launchpadId] ?? 'off')
    : 'off'

/** Why a coin may not even be shown, or null when it may. */
export function whyNotShown(coin: Coin, rules: Rules): string | null {
  if (!(coin.mcapUsd >= SMALLEST_SHOWN_USD)) return 'worth less than $20,000'
  if (coin.earlyRise === 'jumped') return 'it was worth $1,000,000 about an hour after it was made'
  if (coin.launchpadId === null) return 'its launchpad is not confirmed yet'
  return accessOf(coin, rules) === 'off' ? 'its launchpad is switched off' : null
}

/**
 * The one rule about which coins the app may use. Why a coin may not be judged or followed, or null
 * when it may. Coins on "test" may be, but never with the pool or real money.
 */
export const whyHidden = (coin: Coin, rules: Rules): string | null =>
  coin.mcapUsd >= MIN_MCAP_USD ? whyNotShown(coin, rules) : 'worth less than $1,000,000'

export const isEarlyRiseKnown = ({ earlyRise }: Pick<Coin, 'earlyRise'>): boolean =>
  earlyRise === 'fine' || earlyRise === 'old'

/** Why a coin may not be bought, or null when it may. */
export const whyNotBuyable = (coin: Coin, rules: Rules): string | null =>
  whyHidden(coin, rules) ??
  (accessOf(coin, rules) !== 'full'
    ? 'its launchpad is only being tested'
    : isEarlyRiseKnown(coin)
      ? null
      : 'how fast it rose at first is not checked yet')

/**
 * How much it moves in an hour lately, up or down: the largest of its last hour and its longer
 * changes, scaled to an hour. It says nothing about the direction. null: unknown.
 */
export function recentMovePct({
  h1,
  h6,
  h24,
}: Pick<Candidate, 'h1' | 'h6' | 'h24'>): number | null {
  const known = [
    { change: h1.priceChangePct, scale: 1 },
    { change: h6.priceChangePct, scale: 2.5 },
    { change: h24.priceChangePct, scale: 5 },
  ].flatMap(({ change, scale }) => (change === null ? [] : [Math.abs(change) / scale]))
  return known.length ? Math.max(...known) : null
}

export const CAP_GROUPS = [
  { id: '20k-100k', label: '$20K to $100K', from: SMALLEST_SHOWN_USD, to: 100000 },
  { id: '100k-500k', label: '$100K to $500K', from: 100000, to: 500000 },
  { id: '500k-1m', label: '$500K to $1M', from: 500000, to: MIN_MCAP_USD },
  { id: '1-3', label: '$1M to $3M', from: 1e6, to: 3e6 },
  { id: '3-10', label: '$3M to $10M', from: 3e6, to: 10e6 },
  { id: '10-50', label: '$10M to $50M', from: 10e6, to: 50e6 },
  { id: '50+', label: 'over $50M', from: 50e6, to: Infinity },
] as const
export type CapGroup = (typeof CAP_GROUPS)[number]['id']

export const capGroupOf = (mcapUsd: number): CapGroup | null =>
  CAP_GROUPS.find(({ from, to }) => mcapUsd >= from && mcapUsd < to)?.id ?? null
