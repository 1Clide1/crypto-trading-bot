import { WATCHED, describeFear, describeSeason } from '../../shared/market.ts'
import type { MarketMood } from '../../shared/market.ts'
import { big, pct, price, share, tone, when } from './lib.tsx'

/** One line about the whole market, because most coins move along with it. */
export function MarketBar({ mood }: { mood: MarketMood | null }) {
  if (!mood) return null
  const { fearGreed, btcSharePct, beatBtcPct, totalUsd, watched } = mood
  const facts: [string, string, string][] = [
    [
      'Fear and greed, 0 to 100',
      fearGreed === null ? 'unknown' : `${fearGreed}, ${describeFear(fearGreed).toLowerCase()}`,
      `Read ${when(mood.at)}`,
    ],
    [
      'Large coins beating Bitcoin',
      beatBtcPct === null
        ? 'unknown'
        : `${share(beatBtcPct)}, ${describeSeason(beatBtcPct).toLowerCase()}`,
      'Of the 50 largest, over 30 days. From 75% it is called altcoin season.',
    ],
    [
      'Bitcoin’s part of the market',
      share(btcSharePct),
      totalUsd === null ? '' : `All coins together are worth ${big(totalUsd)}`,
    ],
  ]
  return (
    <section
      aria-label="The whole market"
      className="glass flex flex-wrap items-end gap-x-8 gap-y-2 rounded-2xl px-4 py-3"
    >
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {facts.map(([name, value, more]) => (
          <div key={name} title={more}>
            <dt className="text-[13px] leading-tight text-soft">{name}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <dl
        className="flex flex-wrap gap-x-6 gap-y-2"
        title="Only watched. The desk never buys these."
      >
        {Object.values(WATCHED).map((symbol) => {
          const coin = watched.find((entry) => entry.symbol === symbol)
          return (
            <div key={symbol}>
              <dt className="text-[13px] leading-tight text-soft">
                {symbol} {coin ? price(coin.priceUsd) : ''}
              </dt>
              <dd className={`font-semibold ${tone(coin?.dayPct ?? 0)}`}>
                {pct(coin?.dayPct ?? null)}
                <span className="font-normal text-soft"> 24h</span>
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
