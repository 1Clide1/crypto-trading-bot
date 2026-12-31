import { EARLY_MS, MIN_MCAP_USD } from '../../shared/coinRules.ts'
import type { Candidate } from '../../shared/types.ts'
import { parseOhlcv } from './backtest.ts'
import { fetchJson } from './http.ts'

const CANDLE_MS = 5 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** A day of candles, and a few more. */
const CANDLES = 300
const SOURCE = 'https://api.geckoterminal.com/api/v2/networks/solana/pools'

export const bornAt = ({ ageMinutes, fetchedAt }: Candidate): number | null =>
  ageMinutes === null ? null : fetchedAt - ageMinutes * 60_000

/**
 * The most a coin was worth at the end of any five minutes, shortly after it was made. One wrong
 * trade can move the high of a candle, but hardly its end. null: not known.
 */
export async function earlyPeakUsd(
  coin: Candidate,
  read: (url: string) => Promise<unknown> = (url) => fetchJson(url, { minIntervalMs: 2_000 }),
): Promise<number | null> {
  const born = bornAt(coin)
  if (born === null || !coin.pairAddress) return null
  const before = Math.floor((born + DAY_MS) / 1000)
  const query = `aggregate=5&limit=${CANDLES}&currency=usd&token=${coin.mint}&before_timestamp=${before}`
  const candles = parseOhlcv(await read(`${SOURCE}/${coin.pairAddress}/ohlcv/minute?${query}`))
    .filter(({ t: startedAt }) => startedAt > born - CANDLE_MS)
    .toSorted((left, right) => left.t - right.t)
  // The supply hardly changes, so the price says how much the coin was worth.
  const supply = coin.mcapUsd / coin.priceUsd
  const early = candles.filter(({ t: startedAt }) => startedAt < born + EARLY_MS)
  if (early.length) return Math.max(...early.map(({ c: close }) => close)) * supply
  // Its main pool opened later. When it opened under $1M, the coin was not worth more before that.
  const opening = candles[0] ? candles[0].o * supply : null
  return opening !== null && opening < MIN_MCAP_USD ? opening : null
}
