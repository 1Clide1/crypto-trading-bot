/** A coin that shows how the whole market does. The desk watches it and never trades it. */
export interface WatchedCoin {
  id: string
  symbol: string
  priceUsd: number
  dayPct: number | null
  weekPct: number | null
  monthPct: number | null
}

/** The state of the whole market. null: that part could not be read. */
export interface MarketMood {
  strip?: MarketStrip
  at: number
  /** From 0, extreme fear, to 100, extreme greed. */
  fearGreed: number | null
  btcSharePct: number | null
  totalUsd: number | null
  /** Of the 50 largest coins, the share that did better than Bitcoin over 30 days. */
  beatBtcPct: number | null
  watched: WatchedCoin[]
}

export interface StripCoin extends Pick<WatchedCoin, 'id' | 'symbol' | 'priceUsd' | 'dayPct'> {
  name: string
  icon: string | null
  unsure: boolean
  offers: { source: string; priceUsd: number }[]
}

export interface MarketStrip {
  at: number
  coins: StripCoin[]
  unavailable: string[]
}

/** What a project earns, found by the address of its coin. */
export interface CoinEarnings {
  mint: string
  name: string
  /** What the project kept in 30 days. null: not reported. */
  revenueUsd: number | null
  /** What went back to holders in 30 days: coins bought back, burned or paid out. */
  toHoldersUsd: number | null
  checkedAt: number
}

/** The three largest that others follow, and newer ones with income of their own. */
export const WATCHED: Record<string, string> = {
  bitcoin: 'BTC',
  ethereum: 'ETH',
  solana: 'SOL',
  zcash: 'ZEC',
  hyperliquid: 'HYPE',
  'venice-token': 'VVV',
}

const ALTCOIN_SEASON_PCT = 75
const BITCOIN_SEASON_PCT = 25

export const describeFear = (value: number): string =>
  value < 25
    ? 'Extreme fear'
    : value < 45
      ? 'Fear'
      : value <= 55
        ? 'Neutral'
        : value <= 75
          ? 'Greed'
          : 'Extreme greed'

export const describeSeason = (beatBtcPct: number): string =>
  beatBtcPct >= ALTCOIN_SEASON_PCT
    ? 'Altcoin season'
    : beatBtcPct <= BITCOIN_SEASON_PCT
      ? 'Bitcoin season'
      : 'No clear season'

const REWARD_HOLDERS = 5_000
const REWARD_MCAP_USD = 1_000_000
/** Less than this a year, measured against what the coin is worth, is only for show. */
const REWARD_YEAR_PCT = 1

/** What went back to holders, as if every month were like the last, in percent of the coin's worth. */
export const rewardYearPct = (toHoldersUsd: number | null | undefined, mcapUsd: number) =>
  toHoldersUsd == null || !(mcapUsd > 0) ? null : ((toHoldersUsd * 365) / 30 / mcapUsd) * 100

/** Gives a fair part of its worth back, and enough people hold it for that to mean something. */
export const paysHolders = (coin: {
  earnings?: CoinEarnings | null
  holderCount: number | null
  mcapUsd: number
}): boolean =>
  (rewardYearPct(coin.earnings?.toHoldersUsd, coin.mcapUsd) ?? 0) >= REWARD_YEAR_PCT &&
  (coin.holderCount ?? 0) >= REWARD_HOLDERS &&
  coin.mcapUsd >= REWARD_MCAP_USD
