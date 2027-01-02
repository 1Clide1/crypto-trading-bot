import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  CAP_GROUPS,
  MIN_MCAP_USD,
  capGroupOf,
  isAtLeast,
  listedOn,
} from '../../shared/coinRules.ts'
import type { CapGroup } from '../../shared/coinRules.ts'
import { CHART_RANGES, RANGE_NAMES } from '../../shared/chartRanges.ts'
import { CoinIcon } from './CoinIcon.tsx'
import { LaunchpadIcon, LaunchpadMark } from './LaunchpadIcon.tsx'
import { Picker } from './Picker.tsx'
import { nameOfLaunchpad } from '../../shared/launchpads.ts'
import { paysHolders, rewardYearPct } from '../../shared/market.ts'
import type { CoinEarnings } from '../../shared/market.ts'
import { LOOK_REASONS, describeLooks } from '../../shared/looks.ts'
import { describePlan } from '../../shared/playbook.ts'
import type {
  BundlerCheck,
  DeskSnapshot,
  FeedCoin,
  EarlyRise,
  TerminalCoin,
  CoinListings,
  PickSummary,
} from '../../shared/types.ts'
import { SORT_LABELS, nextSort, sortFeed } from './feedSort.ts'
import type { FeedSort, SortColumn } from './feedSort.ts'
import {
  Button,
  Problem,
  STRATEGY,
  big,
  nameOf,
  pct,
  post,
  price,
  share,
  tone,
  usd,
  useAction,
  wholeUsd,
  useNow,
} from './lib.tsx'

function describeListings(listings: CoinListings | null, isFull = false): string {
  if (!listings) return isFull ? 'not known' : 'exchanges not known'
  const on = listedOn({ listings }) ?? []
  if (!on.length) return isFull ? 'none' : 'on no exchange'
  if (!isFull) return `on ${on.length} ${on.length === 1 ? 'exchange' : 'exchanges'}`
  return on.map(({ exchange, isNew }) => (isNew ? `${exchange} (new)` : exchange)).join(', ')
}
const MOVING = { buying: ', buying more', selling: ', selling', steady: '' }
/** "Probably", because a shared history of transfers proves nothing about who owns a wallet. */
/** A buyback, a burn and a payout all count: each gives holders something. */
function describeEarnings(earnings: CoinEarnings | null | undefined, mcapUsd: number): string {
  if (!earnings) return 'no known income'
  const { revenueUsd, toHoldersUsd } = earnings
  const earned = revenueUsd === null ? 'income not known' : `earned ${big(revenueUsd)} in 30 days`
  return `${earned}, ${toHoldersUsd === null ? 'nothing known about buybacks' : `${big(toHoldersUsd)} went back to holders, ${share(rewardYearPct(toHoldersUsd, mcapUsd))} of its worth a year`}`
}
function describeLinked(check: BundlerCheck | null): string {
  if (!check) return 'linked wallets not checked yet'
  if (check.heldPct === null) return 'linked wallets not measurable'
  if (!check.wallets) return 'no linked wallets found'
  const groups = check.groups?.length ?? 0
  return `${check.wallets.toLocaleString()} linked wallets in ${groups} ${groups === 1 ? 'group' : 'groups'} hold ${isAtLeast(check) ? 'at least ' : ''}${share(check.heldPct)}${check.direction ? MOVING[check.direction] : ''}`
}

const EARLY_RISE: Record<EarlyRise, string> = {
  fine: 'stayed under $1M',
  jumped: 'reached $1M',
  old: 'too old to check',
  unchecked: 'not checked yet',
}
type Act = (action: string, target?: string) => void

/** The agents' hand: glides to whatever they are about to press, then ripples. */
function Pointer({ desk }: { desk: DeskSnapshot }) {
  const self = useRef<HTMLDivElement>(null)
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null)
  const { pointer } = desk.terminal
  const target = pointer?.target
  const at = pointer?.at
  useLayoutEffect(() => {
    const frame = self.current?.parentElement
    if (!target || !frame) return
    const wanted = [...frame.querySelectorAll<HTMLElement>('[data-target]')].find(
      (element) => element.dataset['target'] === target,
    )
    if (!wanted) return
    wanted.scrollIntoView({ block: 'nearest' })
    const [box, around] = [wanted.getBoundingClientRect(), frame.getBoundingClientRect()]
    setSpot({
      left: box.left - around.left + Math.min(box.width / 2, 120),
      top: frame.scrollTop + box.top - around.top + box.height / 2,
    })
  }, [target, at])
  const isShown = spot !== null && desk.control === 'agents' && desk.running
  return (
    <div
      ref={self}
      aria-hidden="true"
      className={`pointer-events-none absolute z-10 transition-all duration-500 ease-out ${isShown ? '' : 'opacity-0'}`}
      style={spot ?? { left: '50%', top: '50%' }}
    >
      <span key={at} className="ripple absolute -top-4 -left-4 size-8 rounded-full" />
      <svg viewBox="0 0 24 24" className="size-7 fill-pink stroke-on-fill drop-shadow-lg">
        <path
          d="M4 2 L4 19 L8.5 15 L11.5 21.5 L14.5 20 L11.5 13.8 L17.5 13.5 Z"
          strokeWidth="1.4"
        />
      </svg>
    </div>
  )
}

function Row({ coin, act, stage }: { coin: FeedCoin; act: Act; stage: string | undefined }) {
  const trades = coin.buys + coin.sells
  const moved = coin.tickPct ? (coin.tickPct > 0 ? 'tick-up' : 'tick-down') : ''
  return (
    <li data-mint={coin.mint}>
      <button
        type="button"
        data-target={`coin:${coin.mint}`}
        style={
          stage
            ? { backgroundColor: 'var(--c-well)', boxShadow: 'inset 3px 0 var(--violet)' }
            : undefined
        }
        onClick={() => act('open', coin.mint)}
        className="grid min-h-18 w-full grid-cols-[1.6rem_minmax(0,1fr)_4.6rem_3.4rem] items-center gap-x-2 border-t border-line px-3 py-1.5 text-left hover:bg-well md:grid-cols-[3rem_minmax(0,2.6fr)_repeat(4,minmax(0,0.8fr))_minmax(0,1.1fr)] md:gap-x-2 md:px-4 2xl:gap-x-4"
      >
        <b
          className={`text-lg leading-none ${coin.status === 'done' || coin.status === 'small' ? 'text-soft' : ''}`}
        >
          {Math.round(coin.priority)}
        </b>
        <span className="flex min-w-0 items-center gap-2 md:gap-3">
          <CoinIcon icon={coin.icon} symbol={coin.symbol} className="size-6 md:size-9" />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2">
              {stage && <b className="text-[13px] text-claude">{stage}</b>}
              {coin.launchpadId && (
                <span className="flex max-md:hidden">
                  <LaunchpadIcon id={coin.launchpadId} isTest={coin.isTest} />
                </span>
              )}
              <b className="max-w-full truncate text-[15px] leading-tight" title={coin.name}>
                {coin.symbol}
              </b>
              {coin.status === 'ready' && (
                <b className="rounded-full bg-mint px-2 text-[13px] leading-tight text-on-fill">
                  Ready
                </b>
              )}
              {coin.isTest && (
                <b
                  className="rounded-full bg-sky px-2 text-[13px] leading-tight text-on-fill"
                  title="Its launchpad is set to Test. The coin is shown and measured, and never bought."
                >
                  Watch only
                </b>
              )}
              {coin.mcapUsd < MIN_MCAP_USD && (
                <b className="rounded-full bg-well px-2 text-[13px] leading-tight">Under $1M</b>
              )}
              {!!coin.wallets?.bought && (
                <b
                  className="shrink-0 rounded-full bg-well px-2 text-[13px] leading-tight"
                  title={`${coin.wallets.bought} tracked traders bought it in 24 hours, ${coin.wallets.holding} still hold it (${coin.wallets.confirmed} of them proven to make money), ${coin.wallets.selling} sold in the last hour`}
                >
                  {coin.wallets.bought} {coin.wallets.bought === 1 ? 'trader' : 'traders'}
                </b>
              )}
              {paysHolders(coin) && (
                <b
                  className="shrink-0 rounded-full bg-mint px-2 text-[13px] leading-tight text-on-fill max-md:hidden"
                  title={`${coin.earnings!.name}: ${describeEarnings(coin.earnings, coin.mcapUsd)}`}
                >
                  Pays holders back
                </b>
              )}
              {coin.earlyRise === 'unchecked' && coin.status !== 'small' && (
                <b className="shrink-0 rounded-full bg-well px-2 text-[13px] leading-tight">
                  <span className="max-md:hidden">Early rise not checked</span>
                  <span className="md:hidden">Not checked</span>
                </b>
              )}
              {coin.status === 'close' && (
                <b
                  className="rounded-full bg-violet px-2 text-[13px] leading-tight text-on-fill"
                  title="It nearly meets the rules. The agents may buy it on paper, to learn from."
                >
                  {coin.fitPct}% match
                </b>
              )}
            </span>
            <span className="block truncate text-[13px] leading-tight text-soft" title={coin.why}>
              {coin.why}
            </span>
            <span className="block truncate text-[13px] leading-tight text-soft max-md:hidden">
              {coin.aboutCostPct === null
                ? 'Cost unknown'
                : `About ${share(coin.aboutCostPct)} to buy and sell`}
              , {coin.holderCount?.toLocaleString() ?? 'unknown'} holders, top 10 own{' '}
              {share(coin.topHoldersPct)}, {describeListings(coin.listings)},{' '}
              {describeLinked(coin.bundlers)}
            </span>
          </span>
        </span>
        <span className="text-right">
          {big(coin.mcapUsd)}
          <span
            className={`block text-[13px] leading-tight ${tone(coin.change1hPct ?? 0)}`}
            title={`${pct(coin.change24hPct)} in 24 hours`}
          >
            {pct(coin.change1hPct)} 1h
          </span>
        </span>
        <span className="text-right max-md:hidden">{big(coin.liquidityUsd)}</span>
        {/* A new key restarts the flash each time the price changes. */}
        <span key={coin.priceUsd} className={`rounded-md px-1 text-right max-md:hidden ${moved}`}>
          {price(coin.priceUsd)}
        </span>
        <b className={`text-right ${tone(coin.change5mPct ?? 0)}`}>{pct(coin.change5mPct)}</b>
        <span className="max-md:hidden">
          <span
            className={`flex h-2 overflow-hidden rounded-full ${trades ? 'bg-pink' : 'bg-well'}`}
          >
            <span
              className="bg-mint"
              style={{ width: `${trades ? (coin.buys / trades) * 100 : 0}%` }}
            />
          </span>
          <span className="flex justify-between text-[13px] leading-tight text-soft">
            <span>{coin.buys} buys</span>
            <span>{coin.sells} sells</span>
          </span>
        </span>
      </button>
    </li>
  )
}

/** How coins did that the models picked out of the feed by themselves. */
function Picks({ measured, following, avgPct, wonPct, bar }: PickSummary) {
  return (
    <div
      title={`The most promising coin of the feed, chosen by a model every few minutes and followed without money. ${bar ? `Only coins from priority ${bar} on, because those won more.` : 'Every priority, until the results show that higher ones win more.'}`}
    >
      <dt className="text-[13px] text-soft">Picked by the models</dt>
      <dd className="leading-tight">
        <b className={`text-lg ${tone(avgPct ?? 0)}`}>
          {avgPct === null ? 'not yet' : pct(avgPct)}
        </b>{' '}
        <span className="text-[13px] text-soft">
          {avgPct === null
            ? `${following} being followed`
            : `per coin, ${Math.round(wonPct ?? 0)}% of ${measured} won, ${following} open`}
        </span>
      </dd>
    </div>
  )
}

/** What each strategy makes on every coin it wants, bought or not. This decides which one is next. */
function Tried({ desk }: { desk: DeskSnapshot }) {
  return (
    <dl className="strategy-results">
      <Picks {...desk.agentPicks} />
      {desk.strategyRecord.map(({ strategy, measured, avgPct, following }) => {
        const isInCharge = strategy === desk.pool.strategy
        return (
          <div key={strategy}>
            <dt className={`text-[13px] ${isInCharge ? 'font-semibold' : 'text-soft'}`}>
              {STRATEGY[strategy]} {isInCharge ? 'trades the pool' : 'without money'}
            </dt>
            <dd className="leading-tight">
              <b className={`text-lg ${tone(avgPct ?? 0)}`}>
                {avgPct === null ? 'not yet' : pct(avgPct)}
              </b>{' '}
              <span className="text-[13px] text-soft">
                {avgPct === null ? `${following} being followed` : `per coin, ${measured} coins`}
              </span>
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

/** The coins the user keeps an eye on, also when they are not in the feed. */
function Saved({ desk, act }: { desk: DeskSnapshot; act: Act }) {
  if (!desk.saved.length) return null
  return (
    <div className="saved-coins px-5 pt-3">
      <h3 className="text-[13px] font-semibold">Your saved coins</h3>
      <ul className="mt-1 flex flex-wrap gap-2">
        {desk.saved.map(({ mint, symbol, name, icon, priceUsd, change24hPct }) => (
          <li key={mint}>
            <button
              type="button"
              title={name}
              onClick={() => act('open', mint)}
              className="flex min-h-9 items-center gap-2 bg-well px-3 text-[14px]"
            >
              <CoinIcon icon={icon} symbol={symbol} className="size-6" />
              <b>{symbol}</b> {priceUsd === null ? 'no price' : price(priceUsd)}{' '}
              <span className={tone(change24hPct ?? 0)}>{pct(change24hPct)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

interface SectionInfo {
  label: string
  hint: string
  has: (coin: FeedCoin, desk: DeskSnapshot) => boolean
}
const SECTION_NAMES = ['all', 'ready', 'close', 'rising', 'falling', 'traders', 'saved'] as const
type Section = (typeof SECTION_NAMES)[number]
/** Parts of the feed, for a user who chooses by hand. The agents read all of it as one list. */
const SECTIONS: Record<Section, SectionInfo> = {
  all: { label: 'All', hint: 'The whole feed, best first', has: () => true },
  ready: {
    label: 'Ready',
    hint: 'A strategy wants to buy it now',
    has: ({ status }) => status === 'ready',
  },
  close: {
    label: 'Nearly',
    hint: 'It meets most of the rules',
    has: ({ status }) => status === 'close',
  },
  rising: {
    label: 'Rising',
    hint: 'Up in 5 minutes and in the last hour, with more buys than sells',
    has: ({ change5mPct, change1hPct, buys, sells }) =>
      (change5mPct ?? 0) > 0 && (change1hPct ?? 0) > 0 && buys > sells,
  },
  falling: {
    label: 'Falling',
    hint: 'Down 10% or more in the last hour',
    has: ({ change1hPct }) => (change1hPct ?? 0) <= -10,
  },
  traders: {
    label: 'Traders bought',
    hint: 'Tracked wallets bought it in the last day',
    has: ({ wallets }) => !!wallets?.bought,
  },
  saved: {
    label: 'Saved',
    hint: 'Coins you saved',
    has: ({ mint }, { saved }) => saved.some((coin) => coin.mint === mint),
  },
}

function SortHead({
  column,
  sort,
  onSort,
  className = '',
}: {
  column: SortColumn
  sort: FeedSort | null
  /** null: the agents have the screen, and they read the feed in its own order. */
  onSort: ((sort: FeedSort | null) => void) | null
  className?: string
}) {
  const label = SORT_LABELS[column]
  if (!onSort) return <span className={`text-right ${className}`}>{label}</span>
  const own = sort?.column === column ? sort : null
  const now = own ? (own.isHighestFirst ? 'highest first' : 'lowest first') : 'not sorted'
  return (
    <button
      type="button"
      aria-label={`Sort by ${label.toLowerCase()}, ${now}`}
      title="Click for highest first, again for lowest first, and again for the usual order"
      onClick={() => onSort(nextSort(sort, column))}
      className={`cursor-pointer text-right hover:text-ink ${own ? 'font-semibold text-ink' : ''} ${className}`}
    >
      {label} <span aria-hidden="true">{own ? (own.isHighestFirst ? '↓' : '↑') : '↕'}</span>
    </button>
  )
}

function Feed({ desk, act }: { desk: DeskSnapshot; act: Act }) {
  const list = useRef<HTMLUListElement>(null)
  const now = useNow()
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(800)
  const [filterTop, setFilterTop] = useState(0)
  const filtered = desk.marketFeed.filtered ?? []
  const filterStart = Math.max(0, Math.min(filtered.length - 12, Math.floor(filterTop / 32) - 2))
  const [sizes, setSizes] = useState<Map<string, number>>(() => new Map())
  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const changes = new Map<string, number>()
      for (const item of entries) {
        if (item.target === element) setHeight(element.clientHeight)
        else if (item.target instanceof HTMLElement && item.target.dataset['mint'])
          changes.set(item.target.dataset['mint'], item.target.offsetHeight)
      }
      if (changes.size)
        setSizes((previous) => {
          if ([...changes].every(([mint, size]) => previous.get(mint) === size)) return previous
          const updated = new Map(previous)
          for (const [mint, size] of changes) updated.set(mint, size)
          return updated
        })
    })
    observer.observe(element)
    for (const row of element.querySelectorAll('li[data-mint]')) observer.observe(row)
    return () => observer.disconnect()
  })

  const [group, setGroup] = useState<CapGroup | null>(null)
  const [launchpad, setLaunchpad] = useState('')
  const [section, setSection] = useState<Section>('all')
  const [sort, setSort] = useState<FeedSort | null>(null)
  const isMine = desk.control === 'user'
  const { scroll } = desk.terminal
  const { coins } = desk.marketFeed
  const fitting = coins.filter(
    (coin) =>
      (!group || capGroupOf(coin.mcapUsd) === group) &&
      (!launchpad || coin.launchpadId === launchpad) &&
      SECTIONS[section].has(coin, desk),
  )
  const shown = sortFeed(fitting, isMine ? sort : null)
  const offsets = [0]
  for (const coin of shown) offsets.push(offsets.at(-1)! + (sizes.get(coin.mint) ?? 72))
  const first = Math.max(
    0,
    offsets.findIndex((offset) => offset >= Math.min(top, offsets.at(-1)!)) - 5,
  )
  const end = offsets.findIndex((offset) => offset >= top + height)
  const last = end === -1 ? shown.length : Math.min(end + 4, shown.length)
  const target = offsets[scroll]
  const onSort = isMine ? setSort : null
  const launchpads = [...new Set(coins.flatMap(({ launchpadId }) => launchpadId ?? []))]
  if (launchpad && !launchpads.includes(launchpad)) launchpads.push(launchpad)
  const active = new Map<string, string>()
  if (desk.running && desk.control === 'agents') {
    for (const coin of desk.comparing) active.set(coin.mint, 'Comparing')
    for (const coin of desk.checking) active.set(coin.mint, 'Checking')
  }
  const isFiltered = group !== null || launchpad !== '' || section !== 'all'
  useEffect(() => {
    // A filter is only for the user's own view, so the agents' place in the list does not fit it.
    if (isFiltered) return
    if (target !== undefined) list.current?.scrollTo({ top: target })
  }, [scroll, isFiltered, target])
  return (
    <>
      <Tried desk={desk} />
      <details className="px-5 text-sm">
        <summary className="cursor-pointer">
          {coins.length + filtered.length} coins seen, {filtered.length} filtered out,{' '}
          {coins.length} worth a look
        </summary>
        <div
          className="max-h-64 overflow-y-auto"
          onScroll={(event) => setFilterTop(event.currentTarget.scrollTop)}
        >
          <ul
            style={{
              paddingTop: filterStart * 32,
              paddingBottom: Math.max(0, filtered.length - filterStart - 12) * 32,
            }}
          >
            {filtered.slice(filterStart, filterStart + 12).map(({ symbol, reason }, index) => (
              <li key={filterStart + index} className="h-8 truncate" title={reason}>
                {symbol ?? 'Hidden coin'} ? {reason}
              </li>
            ))}
          </ul>
        </div>
      </details>
      <Saved desk={desk} act={act} />
      <div
        role="group"
        aria-label="Part of the feed"
        className="feed-filters flex flex-wrap gap-1 px-5 pt-3"
      >
        {SECTION_NAMES.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={section === id}
            title={SECTIONS[id].hint}
            onClick={() => setSection(id)}
            className={`min-h-9 rounded-full px-3 text-[14px] font-medium ${section === id ? 'bg-violet text-on-fill' : 'bg-well hover:brightness-110'}`}
          >
            {SECTIONS[id].label} {coins.filter((coin) => SECTIONS[id].has(coin, desk)).length}
          </button>
        ))}
      </div>
      <div className="feed-filters flex flex-wrap items-center gap-2 px-5 pt-3">
        <div role="group" aria-label="Show coins worth" className="flex flex-wrap gap-1">
          {[{ id: null, label: 'All sizes' }, ...CAP_GROUPS].map(({ id, label }) => (
            <button
              key={label}
              type="button"
              aria-pressed={group === id}
              onClick={() => setGroup(id)}
              className={`min-h-9 rounded-full px-3 text-[14px] font-medium ${group === id ? 'bg-ink text-ground' : 'text-soft hover:bg-well'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <Picker
          title="Launchpad"
          value={launchpad}
          onPick={setLaunchpad}
          className="ml-auto"
          options={[
            { value: '', label: 'All launchpads' },
            ...launchpads.map((id) => ({
              value: id,
              label: nameOfLaunchpad(id),
              icon: <LaunchpadMark id={id} />,
            })),
          ]}
        />
      </div>
      <div className="feed-head grid grid-cols-[1.6rem_minmax(0,1fr)_4.6rem_3.4rem] gap-x-2 px-3 pt-3 pb-1 text-[13px] text-soft md:grid-cols-[3rem_minmax(0,2.6fr)_repeat(4,minmax(0,0.8fr))_minmax(0,1.1fr)] md:gap-x-2 md:px-4 md:pr-8 2xl:gap-x-4">
        <span>
          <span className="max-md:hidden">Priority</span>
        </span>
        <span>Coin, and why it is here</span>
        <SortHead column="mcapUsd" sort={sort} onSort={onSort} />
        <SortHead column="liquidityUsd" sort={sort} onSort={onSort} className="max-md:hidden" />
        <SortHead column="priceUsd" sort={sort} onSort={onSort} className="max-md:hidden" />
        <span className="text-right">5 minutes</span>
        <span className="max-md:hidden">Trades in 5 minutes</span>
      </div>
      <ul
        ref={list}
        className="coin-list max-h-[60vh] overflow-y-auto"
        onScroll={(event) => setTop(event.currentTarget.scrollTop)}
      >
        <li aria-hidden="true" style={{ height: offsets[first] }} />
        {shown.slice(first, last).map((coin) => (
          <Row
            key={coin.mint}
            coin={coin}
            act={act}
            stage={
              active.get(coin.mint) ??
              (coin.priceAt !== undefined && now - coin.priceAt > 30000
                ? String(Math.floor((now - coin.priceAt) / 1000)) + 's old'
                : undefined)
            }
          />
        ))}
        <li aria-hidden="true" style={{ height: offsets.at(-1)! - offsets[last]! }} />
        {coins.length > 0 && !shown.length && (
          <li className="p-10 text-center text-soft">No coin fits this filter right now.</li>
        )}
        {!coins.length && (
          <li className="p-10 text-center text-soft">
            {desk.marketFeed.error ?? 'Waiting for coin prices.'}
          </li>
        )}
      </ul>
    </>
  )
}

type Quotes = NonNullable<TerminalCoin['ticks']>
export function capReading(
  { details, ticks = [], openingPrice }: Pick<TerminalCoin, 'details' | 'ticks' | 'openingPrice'>,
  now: number,
) {
  const last = ticks.at(-1)
  const age = last ? Math.max(0, Math.floor((now - last.at) / 1000)) : null
  const fresh = age !== null && age < 15
  const ratio = details.mcapUsd / details.priceUsd
  const supply = details.priceUsd > 0 && ratio > 0 && Number.isFinite(ratio) ? ratio : null
  const value = supply === null ? null : (last?.priceUsd ?? details.priceUsd) * supply
  const cap = value !== null && Number.isFinite(value) && value > 0 ? value : null
  const unit = cap === null ? null : 10 ** Math.floor(Math.log10(cap))
  const mark = unit === null || cap === null ? null : unit * (cap < 5 * unit ? 5 : 10)
  const before = last && ticks.findLast(({ at }) => at <= last.at - 60000)
  const change = (base?: number) =>
    last && base && base > 0 ? (last.priceUsd / base - 1) * 100 : null
  const minute = fresh && before && last.at - before.at < 75000 ? change(before.priceUsd) : null
  return { age, fresh, supply, cap, mark, minute, since: change(openingPrice) }
}

function CapLine({ ticks }: { ticks: Quotes }) {
  const end = ticks.at(-1)
  if (!end || ticks.length < 2) return null
  const values = ticks.map((tick) => tick.priceUsd)
  const bottom = Math.min(...values)
  const span = Math.max(...values) - bottom
  const first = ticks[0]!
  const points = ticks
    .map(({ at, priceUsd }, index) => {
      const x = ((at - first.at) / (end.at - first.at)) * 144
      const y = span ? 35 - ((priceUsd - bottom) / span) * 32 : 19
      return `${index === 0 || at - ticks[index - 1]!.at >= 15000 ? 'M' : 'L'}${x},${y}`
    })
    .join(' ')
  return (
    <svg
      viewBox="0 0 144 38"
      role="img"
      aria-label="Recent prices, up to 20 minutes"
      className={'h-10 w-36 ' + tone(end.priceUsd - first.priceUsd)}
    >
      <path d={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <circle
        cx="144"
        cy={span ? 35 - ((end.priceUsd - bottom) / span) * 32 : 19}
        r="2.5"
        fill="currentColor"
      />
    </svg>
  )
}

const LOADING_MS = 3_000

const Candles = lazy(() => import('./Candles.tsx'))

function CoinPage({
  desk,
  coin,
  theme,
}: {
  desk: DeskSnapshot
  coin: TerminalCoin
  theme: string
}) {
  const { details, bars, reason, range } = coin
  const { error, busy, run } = useAction()
  const isMine = desk.control === 'user'
  const isSaved = desk.saved.some(({ mint }) => mint === details.mint)
  const { mint, symbol, name } = details
  const now = useNow()
  const isLong = range === 'year' || range === 'all'
  const [showCap, setShowCap] = useState(false)
  const ticks = coin.ticks ?? []
  const { cap, mark, since, minute, age, fresh, supply } = capReading(coin, now)
  const asCap = showCap && supply !== null
  const freshness =
    age === null
      ? 'Waiting for a price'
      : fresh
        ? `Live / ${age}s ago`
        : `No fresh price / last quote ${age}s ago`
  const held = desk.positions.filter((position) => position.mint === details.mint)
  const newest = ticks.at(-1)?.priceUsd ?? null
  const holdings = held.map((position) => {
    const gain = (position.lastPrice / position.entryPrice - 1) * 100
    return `${STRATEGY[position.strategy]} holds ${usd(position.costUsd)}, ${pct(gain)}`
  })
  const facts: [string, string][] = [
    ['Liquidity', big(details.liquidityUsd)],
    ['Holders', details.holderCount?.toLocaleString() ?? 'unknown'],
    ['Top holders own', share(details.topHoldersPct)],
    ['Developer owns', share(details.devPct)],
    ['Probably linked wallets', describeLinked(details.bundlers ?? null)],
    [
      'Bought together at launch',
      details.bundlers?.launchBoughtPct == null
        ? 'not known'
        : share(details.bundlers.launchBoughtPct),
    ],
    ['Its project', describeEarnings(details.earnings, details.mcapUsd)],
    ['Exchanges', describeListings(details.listings ?? null, true)],
    ['Launchpad', details.launchpadId ? nameOfLaunchpad(details.launchpadId) : 'unknown'],
    ['First 90 minutes', EARLY_RISE[details.earlyRise ?? 'unchecked']],
    ...(reason
      ? [
          ['Right now', LOOK_REASONS[reason].label] as [string, string],
          [
            'Coins like this before',
            describeLooks(desk.lookResults.find((result) => result.reason === reason)),
          ] as [string, string],
        ]
      : []),
    ['1 hour', pct(details.h1.priceChangePct)],
    ['24 hours', pct(details.h24.priceChangePct)],
  ]
  return (
    <div className="px-5 pb-4">
      <div className="flex flex-wrap items-baseline gap-x-4 pt-3">
        <span className="flex items-center gap-3 self-center">
          <CoinIcon icon={details.icon} symbol={symbol} className="size-10" />
          <h2 className="text-3xl leading-none font-semibold">{symbol}</h2>
        </span>
        <div className="min-w-0">
          <p className="text-[13px] text-soft">Estimated market cap</p>
          <strong
            key={cap}
            className="cap-number block text-3xl leading-tight [overflow-wrap:anywhere] tabular-nums"
          >
            {cap === null ? 'Unknown' : wholeUsd.format(cap)}
          </strong>
        </div>
        <CapLine ticks={ticks} />
        <b className="text-xl leading-none">{price(newest ?? details.priceUsd)}</b>
        <b className={tone(details.m5.priceChangePct ?? 0)}>
          {pct(details.m5.priceChangePct)} in 5 minutes
        </b>
        <button
          type="button"
          aria-pressed={isSaved}
          disabled={busy}
          onClick={() =>
            void run(() => post('coin/save', { mint, symbol, name, isSaved: !isSaved }))
          }
          className="pc-only ml-auto min-h-9 rounded-full bg-well px-3 text-[14px] font-medium"
        >
          {isSaved ? '★ Saved' : '☆ Save this coin'}
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm tabular-nums">
        <b className={fresh ? 'text-up' : 'text-down'}>{freshness}</b>
        <span>
          Since opening <b className={since === null ? '' : tone(since)}>{pct(since)}</b>
        </span>
        <span>
          Last minute <b className={minute === null ? '' : tone(minute)}>{pct(minute)}</b>
        </span>
        {cap !== null && mark !== null && (
          <span>
            {wholeUsd.format(Math.ceil(mark - cap))} to <b>{big(mark)}</b>
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Chart value" className="flex rounded-full bg-well p-1">
          {['Price', 'Market cap'].map((label, index) => (
            <button
              type="button"
              key={label}
              disabled={index === 1 && supply === null}
              aria-pressed={asCap === (index === 1)}
              onClick={() => setShowCap(index === 1)}
              className="min-h-8 rounded-full px-3 text-sm font-medium disabled:opacity-50 aria-pressed:bg-ink aria-pressed:text-ground"
            >
              {label}
            </button>
          ))}
        </div>
        <div
          role="group"
          aria-label="How far back"
          className="pc-only flex flex-wrap items-center gap-1"
        >
          {RANGE_NAMES.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={range === id}
              onClick={() => void run(() => post('coin/range', { range: id }))}
              className={`min-h-9 rounded-full px-3 text-[14px] font-medium ${range === id ? 'bg-ink text-ground' : 'text-soft hover:bg-well'}`}
            >
              {CHART_RANGES[id].label}
            </button>
          ))}
          {isLong && bars[0] && (
            <span className="text-[13px] text-soft">
              from {new Date(bars[0].time).toLocaleDateString()}, as far as the free source goes
            </span>
          )}
        </div>
      </div>
      {bars.length || ticks.length ? (
        <Suspense fallback={<div className="h-[42vh] min-h-72 w-full" />}>
          <Candles
            key={`${details.mint}${range}`}
            bars={bars}
            ticks={ticks}
            supply={asCap ? supply : null}
            candleMs={CHART_RANGES[range].candleMs}
            theme={theme}
          />
        </Suspense>
      ) : (
        <p className="grid h-[42vh] min-h-72 place-items-center text-soft">
          {now - coin.barsAt < LOADING_MS
            ? 'Loading the price history.'
            : 'No price history yet. Trying again.'}
        </p>
      )}
      <p className="mt-1 text-[13px] text-soft">
        GeckoTerminal /{' '}
        {bars.length
          ? 'latest candle starts ' + new Date(bars.at(-1)!.time).toLocaleString()
          : 'no history yet'}
        . Jupiter prices with delayed DexScreener fallback / {freshness}.{' '}
        {asCap && 'Historical caps assume the current supply.'}
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-[13px] text-soft">{name}</dt>
            <dd className="font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="pc-only mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          data-target="buy"
          disabled={!isMine || busy || held.length > 0}
          onClick={() =>
            void run(() => post('desk/buy', { mint, seenPriceUsd: newest ?? details.priceUsd }))
          }
          className="rounded-full bg-mint px-5 py-2 font-semibold text-on-fill"
        >
          Paper buy
        </button>
        <button
          type="button"
          data-target="sell"
          disabled={!isMine || busy || !held.length}
          onClick={() => void run(() => post('desk/close', { id: held[0]?.id }))}
          className="rounded-full bg-pink px-5 py-2 font-semibold text-on-fill"
        >
          Paper sell
        </button>
        <p className="min-w-0 flex-1 basis-56 text-soft">
          {holdings.length
            ? holdings.join('. ')
            : isMine
              ? 'You decide. The app sets the size, the stop and the profit targets. No real money.'
              : desk.settings.trader === 'bot'
                ? 'The bot follows the strategy. Take over to trade yourself. No real money.'
                : 'The agents press these. Take over to trade yourself. No real money.'}
        </p>
      </div>
      <Problem>{error}</Problem>
    </div>
  )
}

/** Plain-English note when someone taps a coin or screen button on a phone. */
export const phoneViewMessage = (action: string): string =>
  action === 'open'
    ? 'Coins are chosen on the computer. A phone can only watch what is open there.'
    : 'The screen is controlled on the computer. A phone can only watch.'

/** The main view: a live market the agents work in front of you. */
export function Terminal({ desk, theme }: { desk: DeskSnapshot; theme: string }) {
  const now = useNow()
  const { error, run } = useAction()
  const { page, coin } = desk.terminal
  const { at } = desk.marketFeed
  const act: Act = (action, target = '') =>
    void run(() =>
      desk.viewOnly
        ? Promise.reject(new Error(phoneViewMessage(action)))
        : post('terminal/act', { action, target }),
    )
  return (
    <div className="terminal-body relative flex min-h-0 flex-1 flex-col">
      <nav aria-label="Market" className="flex flex-wrap items-center gap-2 px-4 pt-3">
        {page === 'coin' && (
          <Button data-target="feed" onClick={() => act('feed')}>
            Back to feed
          </Button>
        )}
        {page === 'feed' && (
          <p className="min-w-0">
            <b>
              Looking for{' '}
              {describePlan({
                prefer: [],
                launchpad: null,
                ...desk.tuning,
                style: desk.pool.strategy,
              })}
              .
            </b>{' '}
            <span className="text-soft">
              {desk.tuning
                ? `${nameOf(desk.tuning.provider, desk)}: ${desk.tuning.reason}`
                : 'Only the strategy in charge buys. The agents choose what else comes first.'}
            </span>
          </p>
        )}
        <span className="ml-auto text-[13px] text-soft">
          {page === 'coin' || at === null
            ? ''
            : `Real prices, ${Math.max(0, Math.round((now - at) / 1000))}s ago`}
        </span>
      </nav>
      <div className="px-5">
        <Problem>{error}</Problem>
      </div>
      {page === 'coin' && coin ? (
        <CoinPage key={coin.details.mint} desk={desk} coin={coin} theme={theme} />
      ) : (
        <Feed desk={desk} act={act} />
      )}
      <Pointer desk={desk} />
    </div>
  )
}
