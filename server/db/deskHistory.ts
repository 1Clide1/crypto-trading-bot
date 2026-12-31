import { sql } from 'kysely'
import { z } from 'zod'
import type { DeskHistory } from '../../shared/types.ts'
import type { Database } from './connect.ts'
import { walletResults } from './wallets.ts'

const quotes = z.array(z.object({ id: z.string(), priceUsd: z.number().positive() }))
const HOUR = 3600000

export async function deskHistory(database: Database, since: number): Promise<DeskHistory> {
  const market = await database
    .selectFrom('market_moods')
    .select(['at', 'watched'])
    .where('at', '>=', new Date(since))
    .orderBy('at')
    .execute()
  const prices = market.map(({ at, watched }) => {
    const found = quotes.safeParse(watched)
    const price = (id: string) => found.data?.find((coin) => coin.id === id)?.priceUsd ?? null
    return { at: at.getTime(), btc: price('bitcoin'), sol: price('solana') }
  })
  const gaps = prices.flatMap(({ at }, index) => {
    const previous = prices[index - 1]
    return previous && at - previous.at > HOUR ? [{ from: previous.at, to: at }] : []
  })
  const { rows } = await sql<{ name: string; last: Date | null }>`
 select 'Coin prices' as name,max(at) as last from prices
 union all select 'Candle reads',max(read_at) from candle_series
 union all select 'Market snapshots',max(at) from market_moods
 union all select 'Linked wallets',max(at) from bundler_checks
 union all select 'Tracked trades seen',max(seen_at) from wallet_trades
 union all select 'Followed coins',max(at) from coin_looks
 union all select 'Decisions',max(at) from decisions
 union all select 'Briefings',max(at) from briefings
 union all select 'Paper balance',max(at) from pool_values
 union all select 'Model calls',max(at) from usage_calls
 union all select 'System checks',max(at) from system_checks`.execute(database)
  const issues = await database
    .selectFrom('data_issues')
    .select(({ fn }) => ['source', fn.countAll().as('count'), fn.max('at').as('last')])
    .groupBy('source')
    .orderBy('last', 'desc')
    .execute()
  const results = await walletResults(database)
  const tracked = await database
    .selectFrom('tracked_wallets')
    .select('address')
    .orderBy('added_at')
    .orderBy('address')
    .execute()
  return {
    prices,
    gaps,
    sources: rows.map(({ name, last }) => ({ name, last: last?.getTime() ?? null })),
    refused: issues.map(({ source, count, last }) => ({
      source,
      count: Number(count),
      last: last.getTime(),
    })),
    wallets: tracked.map(({ address }, index) => ({
      number: index + 1,
      ...(results.get(address) ?? { up: 0, graded: 0 }),
    })),
  }
}
