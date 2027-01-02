import { useEffect, useRef, useState } from 'react'
import { describeFear, describeSeason } from '../../shared/market.ts'
import type { MarketMood, StripCoin } from '../../shared/market.ts'
import { big, pct, price, share, tone, when, useNow } from './lib.tsx'

/** One line about the whole market, because most coins move along with it. */
export function MarketBar({ mood }: { mood: MarketMood | null }) {
  if (!mood) return null
  const { fearGreed, btcSharePct, beatBtcPct, totalUsd } = mood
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
      className="market-strip flex flex-wrap items-center gap-x-6 gap-y-2 px-3"
    >
      <dl>
        {facts.map(([name, value, more]) => (
          <div key={name} title={more}>
            <dt className="text-[13px] leading-tight text-soft">{name}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>

      <Ticker mood={mood} />
    </section>
  )
}

function Ticker({ mood }: { mood: MarketMood }) {
  const rail = useRef<HTMLDivElement>(null)
  const drag = useRef<{ start: number; left: number } | null>(null)
  const [paused, setPaused] = useState(false)
  const [active, setActive] = useState<string | null>(null)
  const coins: StripCoin[] = mood.strip?.coins.length
    ? mood.strip.coins
    : mood.watched.map((coin) => ({
        ...coin,
        name: coin.symbol,
        icon: null,
        offers: [],
        unsure: false,
      }))
  const current = coins.find((coin) => coin.id === active)
  const clock = useNow()
  const age = Math.max(
    0,
    Math.floor((clock - (mood.strip?.coins.length ? mood.strip.at : mood.at)) / 1000),
  )
  useEffect(() => {
    const element = rail.current
    if (!element || paused) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const timing = { last: performance.now(), fraction: 0 }
    const timer = window.setInterval(() => {
      const now = performance.now()
      const elapsed = Math.min(100, now - timing.last)
      timing.last = now
      if (
        document.hidden ||
        reduced.matches ||
        drag.current ||
        element.matches(':hover,:focus-within')
      )
        return
      const width = element.scrollWidth / 2
      if (width <= element.clientWidth) return
      timing.fraction += (elapsed * Math.min(40, element.clientWidth / 15)) / 1000
      const pixels = Math.floor(timing.fraction)
      timing.fraction -= pixels
      if (pixels) element.scrollLeft = (element.scrollLeft + pixels) % width
    }, 25)
    return () => window.clearInterval(timer)
  }, [paused])
  return (
    <div
      className="relative min-w-0 flex-[1_1_20rem] text-[13px]"
      title="Only watched. The desk never buys these."
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={paused ? 'Resume market prices' : 'Pause market prices'}
          className="min-h-8 min-w-8"
          onClick={() => setPaused(!paused)}
        >
          {paused ? '▶' : 'Ⅱ'}
        </button>
        <div
          ref={rail}
          className="flex min-w-0 flex-1 cursor-grab touch-pan-y [scrollbar-width:none] overflow-x-auto select-none active:cursor-grabbing"
          onPointerDown={(event) => {
            if (event.button === 0) {
              drag.current = { start: event.clientX, left: event.currentTarget.scrollLeft }
              event.currentTarget.setPointerCapture(event.pointerId)
            }
          }}
          onPointerMove={(event) => {
            if (drag.current)
              event.currentTarget.scrollLeft =
                drag.current.left + drag.current.start - event.clientX
          }}
          onLostPointerCapture={() => {
            drag.current = null
          }}
          onMouseLeave={() => setActive(null)}
          onBlur={() => setActive(null)}
        >
          {[false, true].map((copy) => (
            <ul
              key={String(copy)}
              aria-hidden={copy}
              aria-label="Only watched. The desk never buys these."
              className="flex shrink-0"
            >
              {coins.map((coin) => (
                <li
                  key={coin.id}
                  tabIndex={copy ? undefined : 0}
                  onMouseEnter={() => setActive(coin.id)}
                  onFocus={() => setActive(coin.id)}
                  aria-describedby={!copy && active === coin.id ? 'market-quotes' : undefined}
                  className="flex w-52 shrink-0 items-center gap-2 px-2 tabular-nums focus:outline-offset-[-2px]"
                >
                  {coin.icon ? (
                    <img
                      loading="lazy"
                      draggable={false}
                      referrerPolicy="no-referrer"
                      width="22"
                      height="22"
                      alt=""
                      src={coin.icon}
                    />
                  ) : null}
                  <div className="min-w-0">
                    <div className="truncate text-soft">
                      {coin.symbol} {coin.name !== coin.symbol ? coin.name : ''}
                    </div>
                    <div className="font-semibold whitespace-nowrap">
                      {coin.unsure ? '⚠ ' : ''}
                      {price(coin.priceUsd)}{' '}
                      <span className={coin.dayPct === null ? 'text-soft' : tone(coin.dayPct)}>
                        {pct(coin.dayPct)} 24h
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
      {current && (
        <div
          role="tooltip"
          id="market-quotes"
          className="pointer-events-none absolute inset-x-0 top-full z-20 rounded bg-well p-2 shadow-lg"
        >
          <strong>
            {current.name} {current.unsure ? '· Unsure – prices differ by over 2%' : ''}
          </strong>
          {current.offers.length ? (
            current.offers.map((offer) => (
              <div key={offer.source}>
                {offer.source} {price(offer.priceUsd)} · read {age}s ago
              </div>
            ))
          ) : (
            <div>
              CoinGecko {price(current.priceUsd)} · read {age}s ago
            </div>
          )}
          Only watched. The desk never buys these.
        </div>
      )}
      {age > 120 && <span>Prices read {Math.floor(age / 60)} min ago. </span>}
      {!!mood.strip?.unavailable.length && (
        <span>Unavailable or refused · {mood.strip.unavailable.join(', ')}</span>
      )}
    </div>
  )
}
