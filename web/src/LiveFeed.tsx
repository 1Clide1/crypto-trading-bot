import type { DeskSnapshot, FeedCoin } from '../../shared/types.ts'
import { Panel, big, pct, post, price, tone, useAction, useNow } from './lib.tsx'

function Coin({ coin, onStudy }: { coin: FeedCoin; onStudy: () => void }) {
  const moved = coin.tickPct ? (coin.tickPct > 0 ? 'tick-up' : 'tick-down') : ''
  return (
    <li>
      <button
        type="button"
        onClick={onStudy}
        title={`Study ${coin.symbol}`}
        className="grid w-full grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)] items-baseline gap-x-3 border-t border-line px-4 py-1.5 text-left hover:bg-well"
      >
        <span className="truncate">
          <b>{coin.symbol}</b> <span className="text-[13px] text-soft">{big(coin.mcapUsd)}</span>
        </span>
        {/* A new key restarts the flash each time the price changes. */}
        <span key={coin.priceUsd} className={`rounded-md px-1 text-right ${moved}`}>
          {price(coin.priceUsd)}
        </span>
        <b className={`text-right ${tone(coin.change5mPct ?? 0)}`}>{pct(coin.change5mPct)}</b>
      </button>
    </li>
  )
}

/** A side list of real prices from public data. The main view is always Axiom. */
export function LiveFeed({ desk }: { desk: DeskSnapshot }) {
  const now = useNow()
  const { error, run } = useAction()
  const { at, coins, error: feedError } = desk.marketFeed
  const age = at === null ? 'loading' : `${Math.max(0, Math.round((now - at) / 1000))}s ago`
  return (
    <Panel title="Wider market" side={error ?? feedError ?? age}>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {coins.map((coin) => (
          <Coin
            key={coin.mint}
            coin={coin}
            onStudy={() => void run(() => post('desk/study', { mint: coin.mint }))}
          />
        ))}
      </ul>
    </Panel>
  )
}
