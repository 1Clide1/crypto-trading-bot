import type { DeskSnapshot, FeedCoin } from '../../shared/types.ts'
import { Button, big, pct, post, price, tone, useAction, useNow } from './lib.tsx'

function Coin({ coin, onStudy }: { coin: FeedCoin; onStudy: () => void }) {
  const trades = coin.buys + coin.sells
  const buyShare = trades ? (coin.buys / trades) * 100 : 50
  const moved = coin.tickPct ? (coin.tickPct > 0 ? 'tick-up' : 'tick-down') : ''
  return (
    <li>
      <button
        type="button"
        onClick={onStudy}
        title={`Study ${coin.symbol}`}
        className="grid w-full grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))] items-center gap-x-4 border-t border-line px-4 py-2 text-left hover:bg-well md:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))_minmax(0,1.2fr)]"
      >
        <span className="min-w-0">
          <b className="block truncate">{coin.symbol}</b>
          <span className="block truncate text-[13px] text-soft">{big(coin.mcapUsd)} cap</span>
        </span>
        {/* A new key restarts the flash each time the price changes. */}
        <span key={coin.priceUsd} className={`rounded-md px-1 text-right ${moved}`}>
          {price(coin.priceUsd)}
        </span>
        <b className={`text-right ${tone(coin.change5mPct ?? 0)}`}>{pct(coin.change5mPct)}</b>
        <span className={`text-right ${tone(coin.change1hPct ?? 0)}`}>{pct(coin.change1hPct)}</span>
        <span className="max-md:hidden">
          <span className="flex h-2 overflow-hidden rounded-full bg-pink">
            <span className="bg-mint" style={{ width: `${buyShare}%` }} />
          </span>
          <span className="flex justify-between text-[13px] text-soft">
            <span>{coin.buys} buys</span>
            <span>{coin.sells} sells</span>
          </span>
        </span>
      </button>
    </li>
  )
}

/** Real market data in the main view while Axiom is not on screen. */
export function LiveFeed({ desk }: { desk: DeskSnapshot }) {
  const now = useNow()
  const { error, run } = useAction()
  const { at, coins, error: feedError } = desk.marketFeed
  const age = at === null ? null : Math.max(0, Math.round((now - at) / 1000))
  const problem = error ?? feedError
  return (
    <section aria-label="Live market feed" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-baseline gap-x-4 px-4 pt-3 pb-2">
        <h2 className="flex-1 text-[15px] font-semibold whitespace-nowrap">Live market</h2>
        <p className={`text-[13px] ${problem ? 'text-down' : 'text-soft'}`}>
          {problem ?? (age === null ? 'Loading real prices' : `Real prices, updated ${age}s ago`)}
        </p>
        {desk.study && (
          <Button onClick={() => void run(() => post('desk/study', { mint: null }))}>
            Stop studying {desk.study.symbol}
          </Button>
        )}
      </header>
      <div className="grid grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))] gap-x-4 px-4 pb-1 text-[13px] text-soft md:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))_minmax(0,1.2fr)]">
        <span>Coin</span>
        <span className="text-right">Price</span>
        <span className="text-right">5 min</span>
        <span className="text-right">1 hour</span>
        <span className="max-md:hidden">Last 5 minutes</span>
      </div>
      <ul className="max-h-[52vh] min-h-64 flex-1 overflow-y-auto">
        {coins.map((coin) => (
          <Coin
            key={coin.mint}
            coin={coin}
            onStudy={() => void run(() => post('desk/study', { mint: coin.mint }))}
          />
        ))}
      </ul>
    </section>
  )
}
