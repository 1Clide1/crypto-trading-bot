import { useEffect, useState } from 'react'
import { LOOK_REASONS, isLookReason } from '../../shared/looks.ts'
import {
  FILTER_VERDICTS,
  HORIZONS,
  LEAST_PRIORITY,
  MONTE_CARLO_TRADES,
  VERDICTS,
} from '../../shared/backtests.ts'
import type {
  BacktestPage,
  FilterReport,
  FilterTest,
  HistoryProgress,
  Horizon,
  MonteCarlo,
  StrategyTest,
  Verdict,
} from '../../shared/backtests.ts'
import { Problem, get, pct, time, tone, usd, when } from './lib.tsx'

const VERDICT_TONE: Record<Verdict, string> = {
  ...{ promising: 'text-up', unclear: 'text-ink', losing: 'text-down', early: 'text-soft' },
}
const WIDTH = 640
const HEIGHT = 240
const LEFT = 48
const BOTTOM = 24

/** Where the pool could go: most paths end inside the dark band, nearly all inside the light one. */
export function RiskChart({ risk, name }: { risk: MonteCarlo; name: string }) {
  const top = Math.max(...risk.bands.map(({ high }) => high), ...risk.samples.flat())
  const least = Math.min(...risk.bands.map(({ low }) => low), ...risk.samples.flat())
  const room = Math.max(1, (top - least) * 0.08)
  const [low, high] = [Math.max(0, least - room), top + room]
  const across = (trade: number) => LEFT + (trade / risk.tradesPerPath) * (WIDTH - LEFT - 8)
  const up = (value: number) => 8 + ((high - value) / (high - low)) * (HEIGHT - BOTTOM - 8)
  const line = (values: number[]) =>
    values
      .map((value, step) => `${across(risk.bands[step]!.trade).toFixed(1)},${up(value).toFixed(1)}`)
      .join(' ')
  const band = (key: 'low' | 'lower', other: 'high' | 'upper') =>
    `${line(risk.bands.map((own) => own[key]))} ${line(risk.bands.map((own) => own[other]))
      .split(' ')
      .toReversed()
      .join(' ')}`
  const marks = [0, 1, 2, 3, 4].map((step) => low + ((high - low) * step) / 4)
  const last = risk.bands.at(-1)!
  return (
    <figure>
      <svg
        role="img"
        aria-label={`${name}: after ${risk.tradesPerPath} trades the middle path ends at ${usd(last.middle)}. Nine of ten end between ${usd(last.low)} and ${usd(last.high)}.`}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="w-full"
      >
        {marks.map((value) => (
          <g key={value}>
            <line x1={LEFT} x2={WIDTH - 8} y1={up(value)} y2={up(value)} stroke="var(--c-line)" />
            <text
              x={LEFT - 6}
              y={up(value) + 4}
              textAnchor="end"
              fontSize="11"
              fill="var(--c-soft)"
            >
              ${Math.round(value)}
            </text>
          </g>
        ))}
        {[0, 25, 50, 75, 100].map((trade) => (
          <text
            key={trade}
            x={across(trade)}
            y={HEIGHT - 6}
            textAnchor={trade === 100 ? 'end' : 'middle'}
            fontSize="11"
            fill="var(--c-soft)"
          >
            {trade === 100 ? '100 trades' : trade}
          </text>
        ))}
        <g fill="var(--violet)">
          <polygon points={band('low', 'high')} opacity="0.18" />
          <polygon points={band('lower', 'upper')} opacity="0.32" />
        </g>
        <g fill="none" stroke="var(--c-soft)" strokeWidth="1" opacity="0.55">
          {risk.samples.map((path, index) => (
            <polyline key={index} points={line(path)} />
          ))}
        </g>
        <line
          x1={LEFT}
          x2={WIDTH - 8}
          y1={up(risk.startUsd)}
          y2={up(risk.startUsd)}
          stroke="var(--c-ink)"
          strokeDasharray="4 4"
        />
        <polyline
          points={line(risk.bands.map(({ middle }) => middle))}
          fill="none"
          stroke="var(--violet)"
          strokeWidth="2.5"
        />
      </svg>
      <figcaption className="text-[13px] text-soft">
        {risk.paths.toLocaleString('en-US')} possible futures of {risk.tradesPerPath} trades with{' '}
        {usd(risk.startUsd, 0)}, drawn from whole past days. Thick line: the middle one. Dark band:
        half of them. Light band: nine of ten. Dashed: the start.
      </figcaption>
    </figure>
  )
}

function Risk({ test }: { test: StrategyTest }) {
  const { risk } = test
  if (!risk)
    return (
      <p className="text-soft">
        {test.strategy} has {test.trades.toLocaleString('en-US')} simulated trades. The risk is
        shown from {MONTE_CARLO_TRADES.toLocaleString('en-US')}.
      </p>
    )
  const last = risk.bands.at(-1)!
  const facts: [string, string][] = [
    ['Ends with less money', `${risk.losesPct.toFixed(0)}%`],
    ['Falls by half at some point', `${risk.halvedPct.toFixed(0)}%`],
    ['Runs empty', `${risk.emptyPct.toFixed(1)}%`],
    ['Middle end', usd(last.middle)],
    ['Usual worst fall', `${risk.usualFallPct.toFixed(0)}%`],
    ['Bad worst fall, 1 in 20', `${risk.badFallPct.toFixed(0)}%`],
  ]
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_15rem]">
      <RiskChart risk={risk} name={test.strategy} />
      <dl className="grid grid-cols-2 content-start gap-3 lg:grid-cols-1">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-[13px] text-soft">{name}</dt>
            <dd className="text-lg font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** One question is not one coin, so the time left is only a rough guess from the last hour. */
function Progress({ history }: { history: HistoryProgress }) {
  const { kept, filtered, limit } = history
  const sides: [string, typeof kept][] = [
    ['Kept coins', kept],
    ['Filtered out', filtered],
  ]
  return (
    <section className="space-y-2">
      <h4 className="font-semibold">Price history saved from GeckoTerminal</h4>
      {sides.map(([name, { coins, read }]) => (
        <div key={name} className="grid grid-cols-[7rem_1fr_auto] items-center gap-3">
          <span>{name}</span>
          <meter
            className="w-full"
            aria-label={name}
            min={0}
            max={Math.max(1, coins)}
            value={read}
          />
          <span className="tabular-nums">
            {read.toLocaleString('en-US')} of {coins.toLocaleString('en-US')}
          </span>
        </div>
      ))}
      <p className="text-[13px] text-soft">
        {history.candles.toLocaleString('en-US')} candles, {history.lastHour} histories in the last
        hour.{' '}
        {limit
          ? `It said "too many questions" ${limit.today} times in 24 hours, last ${when(limit.at)}, and was asked again at ${time(limit.askAgainAt)}.`
          : 'Its limit was not reached yet.'}{' '}
        Once 25 more coins have a history, the backtests run again by themselves.
      </p>
    </section>
  )
}

const reasonName = (reason: string) =>
  isLookReason(reason) ? LOOK_REASONS[reason].label : 'Reason not saved'
function FilterResults({ report }: { report: FilterReport }) {
  const rows: [string, FilterTest][] = [
    ['Bought at once, sold within 4 hours', report.atOnce],
    ['Bought by the day strategies', report.strategies],
    ...(report.history
      ? [['All strategies, on the whole price history', report.history] as [string, FilterTest]]
      : []),
  ]
  return (
    <section className="space-y-2">
      <h4 className="font-semibold">Does the filter work?</h4>
      <p className="max-w-prose text-[13px] text-soft">
        Coins the app kept against coins it filtered out, bought and sold the same way, after costs.
        The first two only count from the moment the app decided. The whole history also holds what
        came before, and coins are often kept because they had risen, so it flatters them.
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        {rows.map(([name, test]) => (
          <div key={name} className="rounded-xl bg-well p-3">
            <p className="text-[13px] text-soft">{name}</p>
            <p className="font-semibold">{FILTER_VERDICTS[test.verdict]}</p>
            <p>
              Kept <b>{number(test.kept.expectedPct)}</b> a trade ({test.kept.trades}), filtered out{' '}
              <b>{number(test.out.expectedPct)}</b> ({test.out.trades.toLocaleString('en-US')})
            </p>
            {test.verdict === 'early' && (
              <p className="text-[13px] text-soft">
                From {Math.min(test.kept.days, test.out.days)} days. It needs at least 8.
              </p>
            )}
          </div>
        ))}
      </div>
      <dl className="grid gap-x-6 sm:grid-cols-2">
        {report.reasons.map(({ reason, coins, averagePct, wonPct }) => (
          <div key={reason} className="flex justify-between gap-3 border-t border-line py-1.5">
            <dt>{reasonName(reason)}</dt>
            <dd className="text-right whitespace-nowrap">
              {number(averagePct, 1)}
              <span className="text-soft">
                {' '}
                · {wonPct === null ? 'unknown' : `${wonPct.toFixed(0)}% won`} · {coins} coins
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-[13px] text-soft">
        {report.unknown.toLocaleString('en-US')} trades are left out, because the app had stopped
        following the coin before they ended. Filters for safety are never loosened by this.
      </p>
    </section>
  )
}

const HEAD = ['Strategy', 'Verdict', 'A trade makes', 'Surely between', 'Won', 'Trades', 'Coins']
const number = (value: number | null, digits = 2) =>
  value === null ? 'unknown' : pct(value, digits)
const MOST_COINS = 50

export function BacktestResults({ page }: { page: BacktestPage }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const [horizon, setHorizon] = useState<Horizon>('day')
  const [words, setWords] = useState('')
  const { run, coins, state } = page
  if (!run)
    return (
      <p role="status" className="text-soft">
        {state === 'failed'
          ? 'The backtests did not finish. They are tried again later.'
          : 'The first backtests are running. New paper trades wait for them.'}
      </p>
    )
  const ranked = run.strategies
    .filter((own) => own.horizon === horizon)
    .toSorted((left, right) => (right.expectedPct ?? -Infinity) - (left.expectedPct ?? -Infinity))
  const withRisk = ranked.filter(({ risk }) => risk)
  const shown = ranked.find(({ strategy }) => strategy === chosen) ?? withRisk[0] ?? ranked[0]
  const all = run.strategies
  const winners = all.filter(({ verdict }) => verdict === 'promising')
  const losers = all.filter(({ verdict }) => verdict === 'losing')
  const found = coins.filter(({ symbol, mint }) =>
    `${symbol} ${mint}`.toLowerCase().includes(words.trim().toLowerCase()),
  )
  return (
    <div className="space-y-6">
      <div>
        <p className="text-lg font-semibold">
          {winners.length
            ? `${winners.map((own) => `${own.strategy} (${HORIZONS[own.horizon].name.toLowerCase()})`).join(', ')} made money on past prices.`
            : 'No strategy surely made money on past prices yet.'}{' '}
          {losers.length > 0 && `${losers.length} of ${all.length} tests surely lost.`}
        </p>
        <p className="text-soft">
          {run.trades.toLocaleString('en-US')} simulated trades on {run.coins} coins, after costs,{' '}
          {when(run.at)}.{state === 'running' && ' A new round is running.'}
        </p>
      </div>
      <div role="group" aria-label="How long a trade may last" className="flex flex-wrap gap-2">
        {(Object.keys(HORIZONS) as Horizon[]).map((own) => (
          <button
            key={own}
            type="button"
            aria-pressed={own === horizon}
            onClick={() => setHorizon(own)}
            className="min-h-9 rounded-full bg-well px-3 font-medium aria-pressed:bg-ink aria-pressed:text-ground"
          >
            {HORIZONS[own].name}
          </button>
        ))}
      </div>
      {HORIZONS[horizon].days >= run.days && (
        <p>
          The saved prices go back {Math.floor(run.days)} days, so trades this long cannot be tested
          yet.
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead className="text-[13px] text-soft">
            <tr>
              {HEAD.map((name, index) => (
                <th
                  key={name}
                  scope="col"
                  className={`py-1.5 pr-4 font-medium whitespace-nowrap ${index > 1 ? 'text-right' : ''}`}
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ranked.map((test) => (
              <tr key={test.strategy} className="border-t border-line *:py-1.5 *:pr-4">
                <td>
                  <button
                    type="button"
                    aria-pressed={test === shown}
                    className="font-semibold underline-offset-4 hover:underline aria-pressed:underline"
                    onClick={() => setChosen(test.strategy)}
                  >
                    {test.strategy}
                  </button>
                </td>
                <td className={`font-medium whitespace-nowrap ${VERDICT_TONE[test.verdict]}`}>
                  {VERDICTS[test.verdict]}
                </td>
                <td className={`text-right ${tone(test.expectedPct ?? 0)}`}>
                  {number(test.expectedPct)}
                </td>
                <td className="text-right whitespace-nowrap text-soft">
                  {test.lowPct === null || test.highPct === null
                    ? 'unknown'
                    : `${number(test.lowPct, 1)} to ${number(test.highPct, 1)}`}
                </td>
                <td className="text-right">
                  {test.wonPct === null ? 'unknown' : `${test.wonPct.toFixed(0)}%`}
                </td>
                <td className="text-right">{test.trades.toLocaleString('en-US')}</td>
                <td className="text-right">{test.coins}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[13px] text-soft">
        &ldquo;Surely between&rdquo; is the likely range for the true average trade after costs,
        allowing for luck; only a range above zero is promising.
      </p>
      {shown && (
        <section aria-live="polite">
          <h4 className="mb-1 font-semibold">{shown.strategy}: what could happen to the pool</h4>
          <p className="mb-2 text-[13px] text-soft">
            Average win {number(shown.averageWinPct, 1)}, average loss{' '}
            {number(shown.averageLossPct, 1)}. For each dollar lost it won{' '}
            {shown.profitFactor === null ? 'an unknown amount' : usd(shown.profitFactor)}. Without
            its three best coins a trade makes {number(shown.withoutBestPct)}. Since the app found
            the coin: {shown.listed.trades} trades, {number(shown.listed.expectedPct)} each.
          </p>
          <Risk test={shown} />
        </section>
      )}
      {page.history && <Progress history={page.history} />}
      {run.costs && (
        <p className="max-w-prose text-[13px] text-soft">
          Costs: {run.costs.knownCoins} coins are charged what trading them really cost (
          {run.costs.knownTrades} trades
          {run.costs.middlePct !== null && `, ${run.costs.middlePct.toFixed(1)}% in the middle`}).
          The others are estimated from that, their liquidity and their own fee, at least{' '}
          {run.costs.basePct.toFixed(1)}% for buying and selling. A stop sells another 1% lower.
        </p>
      )}
      {run.filter && <FilterResults report={run.filter} />}
      <p className="max-w-prose text-[13px] text-soft">
        These are coins the app found and did not filter out. Many were found because they had risen
        before, so results look better than they were. That can show that a strategy loses, but not
        prove that it will win. Proof comes from prices after the strategy was written, and from the
        paper trades.
      </p>
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h4 className="font-semibold">
            {coins.length} coins, {coins.filter(({ trades }) => trades > 0).length} tested so far
          </h4>
          <label className="flex items-center gap-2 text-[13px]">
            Find a coin
            <input
              id="backtest-coin"
              value={words}
              onChange={(event) => setWords(event.target.value)}
              className="min-h-9 w-44 rounded-md border border-line bg-well px-2 text-base"
            />
          </label>
        </div>
        <ul className="mt-2 max-h-80 overflow-y-auto">
          {found.slice(0, MOST_COINS).map((coin) => (
            <li
              key={coin.mint}
              className="flex flex-wrap justify-between gap-x-4 border-t border-line py-1.5"
            >
              <b className="w-28 truncate">{coin.symbol}</b>
              <span className="text-soft">
                Priority {coin.priority === null ? 'unknown' : Math.round(coin.priority)}
              </span>
              <span className="min-w-0 flex-1 text-right">
                {coin.trades
                  ? `${coin.trades} trades, best with ${coin.bestStrategy}${coin.bestHorizon ? `, ${HORIZONS[coin.bestHorizon].name.toLowerCase()}` : ''} (${number(coin.bestPct, 1)})`
                  : 'Waiting for its price history'}
              </span>
            </li>
          ))}
        </ul>
        {found.length > MOST_COINS && (
          <p className="text-[13px] text-soft">
            And {found.length - MOST_COINS} more. Search to see them.
          </p>
        )}
        <p className="text-[13px] text-soft">
          New coins join from a Priority of {LEAST_PRIORITY}. Once here, a coin stays, also when it
          falls.
        </p>
      </section>
    </div>
  )
}

const LOOK_EVERY_MS = 20_000
export function Backtests() {
  const [page, setPage] = useState<BacktestPage | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const load = () =>
      void get<BacktestPage>('backtests').then(
        (own) => {
          setPage(own)
          setFailed(false)
        },
        () => setFailed(true),
      )
    load()
    const timer = setInterval(load, LOOK_EVERY_MS)
    return () => clearInterval(timer)
  }, [])
  if (!page)
    return failed ? (
      <Problem>The backtests could not be loaded.</Problem>
    ) : (
      <p className="text-soft">Loading the backtests.</p>
    )
  return <BacktestResults page={page} />
}
