import { memo, useEffect, useRef, useState } from 'react'
import { LineSeries, createChart, createSeriesMarkers } from 'lightweight-charts'
import type { Time } from 'lightweight-charts'
import type { Decision, DeskHistory, DeskSnapshot, EquityPoint } from '../../shared/types.ts'
import { Button, STRATEGY, get, share, signed, span, usd } from './lib.tsx'
import { LINE } from './Charts.tsx'
import { holdings, poolResults } from './results.ts'

const stamp = (at: number) => new Date(at).toLocaleString()
const second = (at: number) => Math.floor(at / 1000)
const asTime = (at: number): Time => second(at) as Time
const HOUR = 3600000

export const PoolChart = memo(
  function PoolChart({
    desk,
    points,
    history,
    theme,
  }: {
    desk: DeskSnapshot
    points: EquityPoint[]
    history: DeskHistory | null
    theme: string
  }) {
    const box = useRef<HTMLDivElement>(null)
    const { pools, switches } = desk
    const stake = pools[0]?.startUsd
    const prices = history?.prices
    useEffect(() => {
      if (!box.current || stake === undefined) return
      const css = getComputedStyle(document.documentElement)
      const color = (name: string) => css.getPropertyValue(name).trim()
      const chart = createChart(box.current, {
        autoSize: true,
        layout: {
          background: { color: 'transparent' },
          textColor: color('--c-soft'),
          fontFamily: 'Archivo Variable',
        },
        grid: { vertLines: { visible: false }, horzLines: { color: color('--c-line') } },
        rightPriceScale: { borderVisible: false },
        timeScale: { borderVisible: false, timeVisible: true },
        localization: {
          timeFormatter: (time: Time) => (typeof time === 'number' ? stamp(time * 1000) : ''),
        },
      })
      const line = (name: keyof typeof LINE, title: string) =>
        chart.addSeries(LineSeries, {
          title,
          color: theme === 'dark' ? LINE[name].dark : LINE[name].light,
          lineWidth: 2,
          priceLineVisible: false,
        })
      const series = line('scalp', 'Pool')
      const samples = poolResults(pools, points, switches)
      const unique = new Map(samples.map(({ at, value }) => [asTime(at), value]))
      series.setData([...unique].map(([time, value]) => ({ time, value })))
      createSeriesMarkers(
        series,
        switches.toReversed().map(({ at, to, trigger }) => ({
          time: asTime(at),
          position: 'aboveBar' as const,
          shape: trigger === 'refill' ? ('square' as const) : ('circle' as const),
          color: color(trigger === 'refill' ? '--pink' : '--sky'),
          text: (trigger === 'refill' ? 'Refill · ' : '') + STRATEGY[to],
        })),
      )
      const quotes = holdings(prices ?? [], stake)
      for (const key of ['btc', 'sol'] as const) {
        const segments: { time: Time; value: number }[][] = []
        for (const [index, row] of quotes.entries()) {
          const previous = quotes[index - 1]
          const value = row[key]
          if (value === null) continue
          if (!previous || previous[key] === null || row.at - previous.at > HOUR) segments.push([])
          segments.at(-1)?.push({ time: asTime(row.at), value })
        }
        for (const [index, segment] of segments.entries()) {
          // After a gap a new line begins. Only the last one carries the name.
          const isLast = index === segments.length - 1
          const series = line(
            key === 'btc' ? 'runner' : 'pullback',
            isLast ? key.toUpperCase() : '',
          )
          series.applyOptions({
            lastValueVisible: isLast && quotes.at(-1)?.[key] !== null,
            pointMarkersVisible: segment.length === 1,
          })
          series.setData(segment)
        }
      }
      const times = new Set(unique.keys())
      for (const { at, btc, sol } of quotes) if (btc !== null || sol !== null) times.add(asTime(at))
      const margin = Math.max(1, times.size * 0.06)
      chart.timeScale().setVisibleLogicalRange({ from: -margin, to: times.size - 1 + margin })
      return () => chart.remove()
    }, [points, pools, switches, prices, stake, theme])
    const quotes = stake === undefined ? [] : holdings(prices ?? [], stake)
    const latest = quotes.at(-1)
    return (
      <>
        <p className="text-soft">
          Gain or loss in dollars across all pools, excluding refills. Circles mark strategy changes
          and squares mark refills. Times on the axis are UTC.
        </p>
        <div ref={box} className="h-72 w-full" />
        {latest && quotes[0] && stake !== undefined ? (
          <p className="text-sm">
            Holding {usd(stake, 0)} from the first shared quote on {stamp(quotes[0].at)} to{' '}
            {stamp(latest.at)}, before fees · BTC{' '}
            {latest.btc === null ? 'unknown' : signed(latest.btc)} · SOL{' '}
            {latest.sol === null ? 'unknown' : signed(latest.sol)}
          </p>
        ) : (
          <p className="text-soft">Waiting for BTC and SOL prices from the same market snapshot.</p>
        )}
      </>
    )
  },
  (previous, next) =>
    previous.points === next.points &&
    previous.history === next.history &&
    previous.theme === next.theme &&
    previous.desk.switches[0]?.id === next.desk.switches[0]?.id &&
    previous.desk.pool.number === next.desk.pool.number,
)

export function Health({ desk, history }: { desk: DeskSnapshot; history: DeskHistory | null }) {
  const { database, systemCheck } = desk
  return (
    <>
      <p>
        {database.isUp ? 'Connected' : 'Disconnected'} · {database.waiting} waiting to be saved ·{' '}
        {database.issues} refused since startup
      </p>
      {history ? (
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <dl>
            {history.sources.map(({ name, last }) => (
              <div
                key={name}
                className="flex flex-wrap justify-between gap-2 border-t border-line py-1"
              >
                <dt>{name}</dt>
                <dd className="text-soft">{last === null ? 'No record' : stamp(last)}</dd>
              </div>
            ))}
          </dl>
          <div>
            <b>Market snapshots</b>
            <p className="text-soft">
              {history.prices.length} readings since the first pool.{' '}
              {history.prices.filter((row) => row.btc === null || row.sol === null).length} missing
              BTC or SOL.
            </p>
            {history.gaps.length > 0 && (
              <details>
                <summary className="cursor-pointer">
                  {history.gaps.length} gaps over an hour, including downtime
                </summary>
                {history.gaps.map((gap) => (
                  <p key={gap.from}>
                    {stamp(gap.from)} to {stamp(gap.to)} ({span(gap.to - gap.from)})
                  </p>
                ))}
              </details>
            )}
            <h4 className="mt-3 font-semibold">Refused records still on file</h4>
            {history.refused.length ? (
              history.refused.map((row) => (
                <p key={row.source}>
                  {row.source} · {row.count} · last {stamp(row.last)}
                </p>
              ))
            ) : (
              <p className="text-soft">None on file.</p>
            )}
          </div>
        </div>
      ) : (
        <p className="text-soft">Collection history unavailable.</p>
      )}
      <details className="mt-3">
        <summary className="cursor-pointer font-semibold">
          System check ·{' '}
          {systemCheck.isRunning
            ? 'Running'
            : systemCheck.at === null
              ? 'Waiting for first run'
              : stamp(systemCheck.at)}{' '}
          · {systemCheck.parts.filter((part) => part.status === 'not-working').length} failed
        </summary>
        {systemCheck.parts.map((part) => (
          <p key={part.part} className="border-t border-line py-1">
            <b>{part.part}</b> · {part.status.replaceAll('-', ' ')} · {part.reason}
          </p>
        ))}
      </details>
    </>
  )
}

export function WalletResults({ history }: { history: DeskHistory | null }) {
  if (!history) return <p className="text-soft">Wallet history unavailable.</p>
  if (!history.wallets.length) return <p className="text-soft">No wallets tracked yet.</p>
  return (
    <div className="max-h-60 overflow-auto">
      {history.wallets.map(({ number, graded, up }) => (
        <p key={number} className="flex justify-between gap-3 border-t border-line py-1">
          <b>Wallet {number}</b>
          <span>
            {graded
              ? `${up} of ${graded} rose first · ${share((up * 100) / graded)}`
              : 'No graded coins yet'}
          </span>
        </p>
      ))}
    </div>
  )
}

export function boughtByBot(
  decision: Pick<Decision, 'action' | 'answers' | 'failures' | 'confidence'>,
) {
  return (
    decision.action === 'buy' &&
    !decision.answers.length &&
    !decision.failures.length &&
    decision.confidence === null
  )
}

interface Page {
  rows: Decision[]
  more: boolean
}
export function Briefings({ latest }: { latest: string | undefined }) {
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<Page | null>(null)
  const [failed, setFailed] = useState(false)
  const refresh = offset === 0 ? latest : undefined
  useEffect(() => {
    const request = { active: true }
    void get<Page>(`decision-history?offset=${offset}`).then(
      (data) => {
        if (request.active) {
          setPage(data)
          setFailed(false)
        }
      },
      () => {
        if (request.active) setFailed(true)
      },
    )
    return () => {
      request.active = false
    }
  }, [offset, refresh])
  if (failed) return <p>Decision history unavailable.</p>
  if (!page) return <p>Loading decisions.</p>
  return (
    <>
      {!page.rows.length && <p className="text-soft">No decisions on this page.</p>}
      {page.rows.map((decision) => (
        <details key={decision.id} className="border-t border-line py-2">
          <summary className="cursor-pointer">
            <b>{decision.symbol}</b> ·{' '}
            {boughtByBot(decision) ? 'Bought by the bot' : decision.action} · {stamp(decision.at)} ·{' '}
            {decision.reason}
          </summary>
          {!boughtByBot(decision) && !decision.answers.length && (
            <p className="text-soft">No answer saved.</p>
          )}
          {decision.answers.map((answer) => (
            <div key={answer.provider + answer.seat} className="mt-2 rounded-md bg-well p-3">
              <b>
                {answer.model} · {answer.seat}
              </b>
              <p className="mt-1 text-sm whitespace-pre-wrap">
                {answer.briefing ?? 'No briefing saved for this answer.'}
              </p>
              <p className="mt-2 text-soft">{answer.note}</p>
            </div>
          ))}
        </details>
      ))}
      <div className="mt-2 flex gap-2">
        {offset > 0 && <Button onClick={() => setOffset(offset - 20)}>Newer decisions</Button>}
        {page.more && <Button onClick={() => setOffset(offset + 20)}>Older decisions</Button>}
      </div>
    </>
  )
}
