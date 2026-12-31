import { ENOUGH_TRADES, profitVerdict } from './profit.ts'
import type { WalletTrade } from './wallets.ts'

const DAY = 24 * 60 * 60_000
/** Less than this part left counts as sold. */
const DUST = 0.05
/**
 * A coin that is still held after this long counts as lost. Traders often keep the coins that went
 * to nothing and never sell them, and then only the wins would show.
 */
const FORGOTTEN_MS = 3 * DAY

export interface WalletProfit {
  /** Coins it bought and sold again, or bought and never sold. */
  coins: number
  won: number
  /** Of those coins that it never sold. Counted as lost. */
  forgotten: number
  /** After what it paid, with forgotten coins as a total loss. */
  netUsd: number
  /** confirmed: enough coins, at least half of them won, and it made money. */
  verdict: 'confirmed' | 'unknown' | 'losing'
}

/** Whether it still had the coin when the app stopped watching. Then a sale may have been missed. */
function heldAt(trades: WalletTrade[], at: number): boolean {
  const total = (side: WalletTrade['side']) =>
    trades
      .filter((trade) => trade.side === side && trade.at <= at)
      .reduce((sum, { tokens }) => sum + tokens, 0)
  const bought = total('buy')
  return bought > 0 && total('sell') < bought * (1 - DUST)
}

/** What one coin brought. null: still open, bought before the app watched, or not known. */
function resultOf(
  trades: WalletTrade[],
  now: number,
  gaps: number[],
): { netUsd: number; isForgotten: boolean } | null {
  if (gaps.some((gap) => heldAt(trades, gap))) return null
  const end = trades
    .toSorted((left, right) => left.at - right.at)
    .reduce(
      (state, { side, tokens, amountUsd }) => {
        if (side === 'buy')
          return {
            ...state,
            held: state.held + tokens,
            bought: state.bought + tokens,
            costUsd: state.costUsd + amountUsd,
          }
        // Coins from before the app watched have no known price, so their sale says nothing.
        const known = Math.min(tokens, state.held)
        return {
          ...state,
          held: state.held - known,
          receivedUsd: state.receivedUsd + (amountUsd * known) / tokens,
        }
      },
      { held: 0, bought: 0, costUsd: 0, receivedUsd: 0 },
    )
  if (!end.bought) return null
  const isSold = end.held <= end.bought * DUST
  const lastAt = Math.max(...trades.map(({ at }) => at))
  if (!isSold && now - lastAt < FORGOTTEN_MS) return null
  return { netUsd: end.receivedUsd - end.costUsd, isForgotten: !isSold }
}

/** Whether a wallet really makes money, only from trades that are confirmed on Solana. */
export function walletProfit(
  trades: WalletTrade[],
  now: number,
  gaps: number[] = [],
): WalletProfit {
  const results = [...Map.groupBy(trades, ({ mint }) => mint).values()].flatMap(
    (own) => resultOf(own, now, gaps) ?? [],
  )
  const won = results.filter(({ netUsd }) => netUsd > 0).length
  const netUsd = results.reduce((total, result) => total + result.netUsd, 0)
  const winRatePct = results.length ? (won / results.length) * 100 : null
  const verdict = profitVerdict({ trades: results.length, winRatePct, netPnlUsd: netUsd })
  return {
    ...{ coins: results.length, won, netUsd },
    forgotten: results.filter(({ isForgotten }) => isForgotten).length,
    verdict:
      results.length < ENOUGH_TRADES
        ? 'unknown'
        : verdict === 'profitable'
          ? 'confirmed'
          : netUsd <= 0
            ? 'losing'
            : 'unknown',
  }
}
