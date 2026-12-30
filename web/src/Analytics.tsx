import { LineSeries, createChart } from 'lightweight-charts'
import type { UTCTimestamp } from 'lightweight-charts'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  AnalyticsReport,
  DeskSnapshot,
  EquityPoint,
  PickedBy,
  StrategyId,
  Trade,
} from '../../shared/types.ts'
import { Button, EXIT, MODEL, STRATEGY, get, pct, share, signed, tone } from './lib.tsx'

interface Backtest {
  generatedAt: number
  bias: string
  pools: string[]
  summary: {
    strategy: StrategyId
    trades: number
    winRatePct: number
    avgPnlPct: number
    netPnlUsd: number
  }[]
}

const LINE: Record<StrategyId, { light: string; dark: string }> = {
  scalp: { light: '#0b7a75', dark: '#4fd1c5' },
  pullback: { light: '#8a3ffc', dark: '#c4a1ff' },
  runner: { light: '#a56a00', dark: '#f0b64a' },
}

function EquityChart({ points, theme }: { points: EquityPoint[]; theme: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!box.current) return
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
    })
    for (const id of ['scalp', 'pullback', 'runner'] as const) {
      const series = chart.addSeries(LineSeries, {
        color: theme === 'dark' ? LINE[id].dark : LINE[id].light,
        lineWidth: 2,
        title: STRATEGY[id],
        priceLineVisible: false,
      })
      const bySecond = new Map(
        points
          .filter((p) => p.strategy === id)
          .map((p) => [
            Math.floor(p.at / 1000) - new Date(p.at).getTimezoneOffset() * 60,
            p.equityUsd,
          ]),
      )
      series.setData([...bySecond].map(([time, value]) => ({ time: time as UTCTimestamp, value })))
    }
    chart.timeScale().fitContent()
    return () => chart.remove()
  }, [points, theme])
  return <div ref={box} className="h-72 w-full" />
}

function Table({ head, rows }: { head: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead className="text-[13px] text-soft">
          <tr>
            {head.map((h, i) => (
              <th
                key={h}
                className={`py-1.5 pr-4 font-medium whitespace-nowrap ${i ? 'text-right' : ''}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-line">
              {r.cells.map((c, i) => (
                <td
                  key={head[i]}
                  className={`py-1.5 pr-4 whitespace-nowrap ${i ? 'text-right' : 'font-semibold'}`}
                >
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
const Section = ({
  title,
  note,
  children,
}: {
  title: string
  note?: string
  children: ReactNode
}) => (
  <section className="mt-8">
    <h3 className="text-lg font-semibold">{title}</h3>
    {note && <p className="mb-2 max-w-prose text-soft">{note}</p>}
    {children}
  </section>
)

function pickRows(trades: Trade[]) {
  const names: Record<PickedBy, string> = {
    rule: 'Rule only',
    agents: 'Agents only',
    both: 'Rule and agents',
  }
  return (['rule', 'agents', 'both'] as const).flatMap((by) => {
    const list = trades.filter((t) => t.pickedBy === by)
    if (!list.length) return []
    const net = list.reduce((n, t) => n + t.pnlUsd, 0)
    const wins = list.filter((t) => t.pnlUsd > 0).length
    return [
      {
        key: by,
        cells: [
          names[by],
          list.length,
          share((wins / list.length) * 100),
          pct(list.reduce((n, t) => n + t.pnlPct, 0) / list.length, 2),
          <span key="net" className={tone(net)}>
            {signed(net)}
          </span>,
        ],
      },
    ]
  })
}

function download(trades: Trade[]) {
  const cols = [
    'closedAt',
    'openedAt',
    'symbol',
    'mint',
    'strategy',
    'pickedBy',
    'exitReason',
    'costUsd',
    'proceedsUsd',
    'pnlUsd',
    'pnlPct',
    'feesUsd',
    'confidence',
  ] as const
  const cell = (v: string | number | null | undefined) => {
    const text = String(v ?? '')
    // A leading = + - @ would run as a formula in a spreadsheet.
    return `"${(typeof v === 'string' && /^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
  }
  const rows = trades.map((t) =>
    cols.map((c) => cell(c.endsWith('At') ? new Date(Number(t[c])).toISOString() : t[c])).join(','),
  )
  const url = URL.createObjectURL(
    new Blob([[cols.join(','), ...rows].join('\n')], { type: 'text/csv' }),
  )
  const a = Object.assign(document.createElement('a'), { href: url, download: 'paper-trades.csv' })
  a.click()
  URL.revokeObjectURL(url)
}

function headline(r: AnalyticsReport): string {
  const closed = r.strategies.reduce((n, s) => n + s.trades, 0)
  if (!closed) return 'No finished trades yet'
  const best = r.strategies.find((s) => s.strategy === r.best)
  if (!best) return `${closed} trades finished, too few to name a best strategy`
  return best.netPnlUsd > 0
    ? `${STRATEGY[best.strategy]} is ahead, ${signed(best.netPnlUsd)} after fees`
    : `Every strategy is losing. ${STRATEGY[best.strategy]} is losing least`
}

export function Analytics({ desk, theme }: { desk: DeskSnapshot; theme: string }) {
  const [report, setReport] = useState<AnalyticsReport | null>(null)
  const [test, setTest] = useState<Backtest | null>(null)
  const [failed, setFailed] = useState(false)
  const latest = desk.trades[0]?.id
  useEffect(() => {
    const load = () => void get<AnalyticsReport>('analytics').then(setReport, () => setFailed(true))
    load()
    const timer = setInterval(load, 30_000)
    return () => clearInterval(timer)
  }, [latest])
  useEffect(() => {
    void get<Backtest | null>('backtest').then(setTest, () => null)
  }, [])

  if (!report)
    return <p className="text-soft">{failed ? 'Analytics could not be loaded.' : 'Loading.'}</p>
  const r = report.readiness
  const passed = r.checks.filter((c) => c.passed).length
  return (
    <div>
      <h2 className="text-2xl leading-tight font-semibold">{headline(report)}</h2>
      <Section
        title={
          r.ready
            ? 'Ready for a small real-money test'
            : `Not ready for real money: ${passed} of ${r.checks.length} checks passed`
        }
        note="No strategy wins 99% of trades. The 99% goal here means being 99% sure the average trade makes money after fees, which can be measured."
      >
        <ul className="mt-2 grid gap-x-8 sm:grid-cols-2">
          {r.checks.map((c) => (
            <li key={c.key} className="flex gap-3 border-t border-line py-2">
              <b className={`w-14 shrink-0 ${c.passed ? 'text-up' : 'text-soft'}`}>
                {c.passed ? 'Pass' : 'Not yet'}
              </b>
              <span>
                {c.label}
                <span className="block text-[13px] text-soft">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Strategies compared">
        <Table
          head={[
            'Strategy',
            'Trades',
            'Won',
            'Average',
            'Profit factor',
            'Worst drop',
            'Fees',
            'Net',
            'Sure it is profitable',
          ]}
          rows={report.strategies.map((s) => ({
            key: s.strategy,
            cells: [
              STRATEGY[s.strategy],
              s.trades,
              s.winRatePct === null ? 'none yet' : share(s.winRatePct),
              s.avgPnlPct === null ? 'none yet' : pct(s.avgPnlPct, 2),
              s.profitFactor === null ? 'none yet' : s.profitFactor.toFixed(2),
              share(s.maxDrawdownPct),
              signed(-s.feesUsd),
              <span key="net" className={tone(s.netPnlUsd)}>
                {signed(s.netPnlUsd)}
              </span>,
              s.confidenceProfitablePct === null
                ? 'needs 20 trades'
                : share(s.confidenceProfitablePct),
            ],
          }))}
        />
      </Section>
      {report.equity.length > 1 && (
        <Section title="Paper balance over time">
          <EquityChart points={report.equity} theme={theme} />
        </Section>
      )}
      <Section
        title="Who picks better trades"
        note="Compares trades the strategy rule asked for with trades the agents chose themselves."
      >
        {desk.trades.some((t) => t.pickedBy) ? (
          <Table
            head={['Picked by', 'Trades', 'Won', 'Average', 'Net']}
            rows={pickRows(desk.trades)}
          />
        ) : (
          <p className="text-soft">
            Appears after the first finished trade. Covers the latest {desk.trades.length || 50}{' '}
            trades.
          </p>
        )}
      </Section>
      <Section
        title="How accurate each agent is"
        note="When an agent says 70%, it should be right about 70% of the time. Error runs from 0 (perfect) to 1. Always saying 50% scores 0.25, so above that is worse than guessing."
      >
        <Table
          head={['Agent', 'Graded calls', 'Error', 'Said, then what happened']}
          rows={report.judges.map((j) => ({
            key: j.provider,
            cells: [
              MODEL[j.provider],
              j.resolved,
              j.brier === null ? 'none yet' : j.brier.toFixed(3),
              j.buckets
                .filter((b) => b.count)
                .map(
                  (b) =>
                    `${Math.round(b.avgPredicted * 100)}% → ${Math.round(b.actualRate * 100)}% (${b.count})`,
                )
                .join(', ') || 'none yet',
            ],
          }))}
        />
      </Section>
      {test && (
        <Section
          title="Replay on past prices"
          note={`${test.pools.length} coins, run ${new Date(test.generatedAt).toLocaleDateString()}. These coins were still trending when tested, so real results would likely be worse. No agents were involved.`}
        >
          <Table
            head={['Strategy', 'Trades', 'Won', 'Average', 'Net']}
            rows={test.summary.map((s) => ({
              key: s.strategy,
              cells: [
                STRATEGY[s.strategy],
                s.trades,
                share(s.winRatePct),
                pct(s.avgPnlPct, 2),
                <span key="net" className={tone(s.netPnlUsd)}>
                  {signed(s.netPnlUsd)}
                </span>,
              ],
            }))}
          />
        </Section>
      )}
      <Section title="Latest trades">
        {desk.trades.length ? (
          <>
            <Table
              head={['Coin', 'Strategy', 'Closed because', 'Held', 'Result']}
              rows={desk.trades.map((t) => ({
                key: t.id,
                cells: [
                  t.symbol,
                  STRATEGY[t.strategy],
                  EXIT[t.exitReason],
                  `${Math.max(1, Math.round((t.closedAt - t.openedAt) / 60_000))}m`,
                  <span key="net" className={tone(t.pnlUsd)}>
                    {signed(t.pnlUsd)} ({pct(t.pnlPct)})
                  </span>,
                ],
              }))}
            />
            <Button className="mt-3" onClick={() => download(desk.trades)}>
              Download as spreadsheet
            </Button>
          </>
        ) : (
          <p className="text-soft">Finished paper trades are listed here.</p>
        )}
      </Section>
    </div>
  )
}
