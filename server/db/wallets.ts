import { sql } from 'kysely'
import type { Database } from './connect.ts'

/** A look at the coin begins when its next price arrives, moments after the trade was seen. */
const LOOK_WITHIN_MINUTES = 15

/**
 * How the coins did that each wallet bought, from the moment this app saw the buy. That is what
 * somebody copying it could have had, not what the wallet itself made.
 */
export async function walletResults(
  database: Database,
): Promise<Map<string, { graded: number; up: number }>> {
  const { rows } = await sql<{ wallet: string; graded: number; up: number }>`
    select wallet_trades.wallet, count(distinct coin_looks.mint)::int as graded,
      count(distinct coin_looks.mint) filter (where coin_looks.outcome = 'up')::int as up
    from wallet_trades join coin_looks on coin_looks.mint = wallet_trades.mint
      and coin_looks.reason = 'wallets' and coin_looks.outcome in ('up', 'down')
      and coin_looks.at between wallet_trades.seen_at
        and wallet_trades.seen_at + make_interval(mins => ${LOOK_WITHIN_MINUTES})
    where wallet_trades.side = 'buy'
    group by wallet_trades.wallet`.execute(database)
  return new Map(rows.map(({ wallet, graded, up }) => [wallet, { graded, up }]))
}
