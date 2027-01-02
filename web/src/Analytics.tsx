import { Backtests } from './Backtests.tsx'
import { RULES } from '../../shared/playbook.ts'
import { useEffect, useState } from 'react'
import { Briefings, Health, PoolChart, WalletResults } from './History.tsx'
import { splitLaunchpads } from './results.ts'
import type { ReactNode } from 'react'
import { LOOK_REASONS, ENOUGH_LOOKS, resultsOf, upShareOf } from '../../shared/looks.ts'
import type { LookResult } from '../../shared/looks.ts'
import { isByTheRules, isDeskTrade } from '../../shared/types.ts'
import { ModelLabel } from './ModelIcon.tsx'
import { ENOUGH_SHARED, adviseModels, bestValue } from '../../shared/modelAdvice.ts'
import type { ModelPair, ModelPrice } from '../../shared/modelAdvice.ts'
import { modelTitle } from '../../shared/modelNames.ts'
import { LONG_WIN_RATE, SURE_PCT, WIN_RATE, describeProfit } from '../../shared/profit.ts'
import type {
  Traders,
  DeskReport,
  DeskSnapshot,
  DeskHistory,
  GroupRecord,
  ModelJob,
  ModelScore,
  PickGroup,
  PickedBy,
  Projection,
  StrategyId,
  TargetRecord,
  TestResult,
  TestStage,
  Trade,
} from '../../shared/types.ts'
import { LookBars, ModelBars, ResultBars, TargetLines } from './Charts.tsx'
import { TEST_STAGES } from '../../shared/types.ts'
import { Periods } from './Periods.tsx'
import { ResultVersions } from './ResultVersions.tsx'
import { ChangeHistory } from './Changes.tsx'
import { ExamTable } from './Exams.tsx'
import { Trial } from './Trial.tsx'
import { Button, EXIT, MODEL, STRATEGY, get, pct, share, signed, tone, usd, when } from './lib.tsx'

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

function Table({ head, rows }: { head: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead className="text-[13px] text-soft">
          <tr>
            {head.map((heading, index) => (
              <th
                key={heading}
                className={`py-1.5 pr-4 font-medium whitespace-nowrap ${index ? 'text-right' : ''}`}
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={head.length} className="border-t border-line py-3 text-soft">
                No results yet.
              </td>
            </tr>
          )}
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-line">
              {row.cells.map((cell, index) => (
                <td
                  key={head[index]}
                  className={`py-1.5 pr-4 whitespace-nowrap ${index ? 'text-right' : 'font-semibold'}`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
const TOPICS = {
  overview: 'Overview',
  backtests: 'Backtests: which strategy wins',
  pool: 'Paper pool and holding BTC or SOL',
  traders: 'Bot or AI: who trades better',
  outcomes: 'Trade outcomes and projections',
  briefings: 'Decision briefings',
  data: 'Data health',
  changes: 'Changes the desk tried',
  periods: 'Results over time',
  versions: 'Results by app version',
  tests: 'Tests of every strategy',
  recent: 'Recent trades',
  sales: 'Which multiple to sell at',
  trial: 'Two weeks on trial',
  profit: 'Does it make money?',
  readiness: 'Real money readiness',
  strategies: 'Strategies compared',
  coins: 'What each strategy makes on every coin it wants',
  origins: 'Does it matter where a coin comes from?',
  wallets: 'Coins bought by tracked wallets',
  forecasts: 'If results stay the same',
  expectations: 'Did trades bring what was expected?',
  feed: 'Does the feed put the right coins first?',
  skipped: 'Was it right to pass on them?',
  caps: 'Results by market cap',
  picks: 'Who picks better trades',
  agents: 'How accurate each agent is',
  judges: 'Which model is best at judging coins',
  exams: 'Which model can do the work of an agent',
  cost: 'What each model costs, and how well it works',
  replay: 'Replay on past prices',
  trades: 'Buys and sells',
}
function Contents({ recent, replay }: { recent: boolean; replay: boolean }) {
  return (
    <nav className="analytics-nav" aria-label="Analytics">
      <label className="flex min-w-0 items-center gap-3">
        <span className="eyebrow shrink-0">Jump to</span>
        <select
          className="min-h-9 min-w-0 flex-1 border border-line bg-panel px-2 font-medium"
          value=""
          onChange={(event) => {
            const target = document.getElementById('analytics-' + event.target.value)
            target?.focus({ preventScroll: true })
            target?.scrollIntoView({ block: 'start' })
          }}
        >
          <option disabled value="">
            Analytics sections
          </option>
          {Object.entries(TOPICS)
            .filter(([key]) => (key !== 'recent' || recent) && (key !== 'replay' || replay))
            .map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
        </select>
      </label>
    </nav>
  )
}
const Section = ({
  anchor,
  title,
  note,
  children,
}: {
  anchor: keyof typeof TOPICS
  title?: string
  note?: string
  children: ReactNode
}) => (
  <section className="analytics-section">
    <h3 id={'analytics-' + anchor} tabIndex={-1} className="text-lg font-semibold">
      {title ?? TOPICS[anchor]}
    </h3>

    {note && <p className="mb-2 max-w-prose text-soft">{note}</p>}
    {children}
  </section>
)

function projectionRow(projection: Projection) {
  const { strategy, trades, tradesNeeded, tradesPerDay, daysToDouble, balances } = projection
  const waiting = `needs ${tradesNeeded - trades} more trades`
  const balanceAfter = (days: number) => {
    const balance = balances.find((entry) => entry.days === days)
    if (!balance) return 'not yet'
    return (
      <span key={days}>
        <b>{usd(balance.middleUsd)}</b>
        <span className="block text-[13px] text-soft">
          {usd(balance.lowUsd, 0)} to {usd(balance.highUsd, 0)}
        </span>
      </span>
    )
  }
  const doubling = daysToDouble === null ? 'not while losing' : `${Math.ceil(daysToDouble)} days`
  return {
    key: strategy,
    cells: [
      STRATEGY[strategy],
      tradesPerDay === null ? waiting : tradesPerDay.toFixed(1),
      ...[7, 30, 90].map(balanceAfter),
      balances.length ? doubling : 'not yet',
    ],
  }
}

const groupRow = ({ label, measured, wonPct, avgPct, following }: GroupRecord) => ({
  key: label,
  cells: [
    label,
    measured,
    wonPct === null ? 'none yet' : share(wonPct),
    avgPct === null ? (
      'none yet'
    ) : (
      <span key="average" className={tone(avgPct)}>
        {pct(avgPct, 2)}
      </span>
    ),
    following,
  ],
})

/** Coins a strategy wanted come first, to compare the others with. */
const inOrder = (results: LookResult[]) =>
  results.toSorted(
    (left, right) =>
      Number(right.reason === 'wanted') - Number(left.reason === 'wanted') ||
      resultsOf(right) - resultsOf(left) ||
      right.pending - left.pending,
  )
function lookRow(result: LookResult) {
  const { reason, coins, down, hourPct, pending, unknown } = result
  const { label, isSafety } = LOOK_REASONS[reason]
  const known = resultsOf(result)
  const upPct = upShareOf(result)
  const soFar = `needs ${ENOUGH_LOOKS - known} more`
  return {
    key: reason,
    cells: [
      <span key="reason">
        {label}
        {isSafety && <span className="block text-[13px] font-normal text-soft">Safety rule</span>}
      </span>,
      coins,
      upPct === null ? soFar : share(upPct),
      upPct === null ? soFar : share((down / known) * 100),
      hourPct === null ? (
        'none yet'
      ) : (
        <span key="hour" className={tone(hourPct)}>
          {pct(hourPct, 2)}
        </span>
      ),
      pending,
      unknown,
    ],
  }
}

const JOBS: Record<ModelJob, string> = {
  judge: 'Judges coins',
  check: 'Second opinion',
  ideas: 'Suggests better selling',
  feed: 'Runs the feed',
  strategy: 'Chooses a strategy',
  screen: 'Works the screen',
  pick: 'Picks the best of the feed',
  test: 'Connection test',
  trial: 'Compared with others',
}
interface ModelPairs {
  pairs: ModelPair[]
  prices: ModelPrice[]
}
const VERDICT = {
  'worth it': 'Worth it',
  'not worth it': 'Not worth it',
  'too early': 'Too early',
} as const
/** Whether a more expensive model is right so much more often that it earns its price. */
function Worth({ pairs: { pairs, prices } }: { pairs: ModelPairs }) {
  if (!pairs.length) return null
  const advice = adviseModels(pairs, prices)
  const best = bestValue(advice, prices)
  return (
    <div className="mt-5">
      <h4 className="font-semibold">Is a more expensive model worth it?</h4>
      <p className="mb-1 max-w-prose text-[13px] text-soft">
        Two models at a time, on exactly the same real coins. The dearer one is only worth it when
        it is clearly right more often, over at least {ENOUGH_SHARED} coins. Before the desk changes
        the model that judges by itself, it wants to be even surer.{' '}
        {best
          ? `Best value so far: ${modelTitle(best)}.`
          : 'There are not enough results yet to name the best value.'}
      </p>
      <Table
        head={['Dearer', 'Cheaper', 'Price', 'Same coins', 'Mistakes', 'Verdict']}
        rows={advice.map((own) => ({
          key: `${own.cheaper}:${own.dearer}`,
          cells: [
            <ModelLabel key="dearer" model={own.dearer} />,
            modelTitle(own.cheaper),
            own.timesThePrice === null
              ? 'paid against free'
              : `${own.timesThePrice.toFixed(1)} times`,
            `${own.shared} of ${ENOUGH_SHARED}`,
            `${own.dearerError.toFixed(3)} against ${own.cheaperError.toFixed(3)}`,
            VERDICT[own.verdict],
          ],
        }))}
      />
    </div>
  )
}

/** Whether it helps a model to read the desk's own results before a question. */
function describeBriefing({ score, isUsed }: DeskSnapshot['briefing']): string {
  const about = 'Before each question a model reads what this desk has measured so far.'
  if (!score || score.withError === null || score.withoutError === null)
    return `${about} Whether that helps is being tested: no result yet.`
  const [withIt, without] = [score.withError.toFixed(3), score.withoutError.toFixed(3)]
  return `${about} On ${score.graded} coins its error was ${withIt} with it and ${without} without. ${isUsed ? 'It is in use.' : 'It made answers worse, so it is off.'}`
}
const ENOUGH_GRADES = 20
const isJob = (job: string): job is ModelJob => Object.hasOwn(JOBS, job)
const seconds = (ms: number | null) => (ms === null ? 'none yet' : `${(ms / 1000).toFixed(1)} s`)
const MODEL_GROUPS = [
  {
    ...{ isLocal: false, title: 'Cloud', head: ['100 answers'] },
    note: 'Uses the limits of your plans. The price is the list price of 100 answers. Your plan does not charge it, but it shows which model is cheap enough for simple work.',
  },
  {
    ...{ isLocal: true, title: 'On this computer', head: [] },
    note: 'Uses this computer instead of a limit. What the loaded model takes is shown at the top of the main screen.',
  },
]
const modelRow = ({ provider, model, job, calls, failed, ...score }: ModelScore) => ({
  key: `${provider}:${model}:${job}`,
  cells: [
    <ModelLabel key="model" model={model} />,
    isJob(job) ? JOBS[job] : job,
    calls,
    share((failed / calls) * 100),
    seconds(score.usualMs),
    seconds(score.slowMs),
    ...(provider === 'local'
      ? []
      : [score.costUsd === null ? 'not told' : `$${(score.costUsd * 100).toFixed(2)}`]),
    job !== 'judge' && job !== 'check'
      ? 'not graded'
      : score.error === null || score.graded < ENOUGH_GRADES
        ? `needs ${ENOUGH_GRADES - score.graded} more`
        : `${score.error.toFixed(3)} (${score.guessing?.toFixed(3) ?? 'unknown'})`,
  ],
})
/** The model that was asked most comes first, with all its jobs together. */
function byModel(models: ModelScore[]): ModelScore[] {
  const callsOf = (list: ModelScore[]) => list.reduce((total, { calls }) => total + calls, 0)
  return [...Map.groupBy(models, ({ model }) => model).values()]
    .toSorted((left, right) => callsOf(right) - callsOf(left))
    .flatMap((own) => own.toSorted((left, right) => right.calls - left.calls))
}

const LENGTH: Record<TestResult['style'], string> = {
  day: 'Hourly',
  swing: 'Daily',
  hold: 'Monthly',
}
const STAGES: Record<TestStage, string> = {
  'backtest-1': 'Backtest 1',
  'backtest-2': 'Backtest 2',
  blind: 'Blind test',
  future: 'Future test',
}
function Verdict({ result }: { result: TestResult | undefined }) {
  if (!result) return <span className="text-soft">not yet</span>
  const { hasPassed, averagePct, trades, why } = result
  return (
    <span title={why}>
      <b className={hasPassed === null ? '' : hasPassed ? 'text-up' : 'text-down'}>
        {hasPassed === null ? 'Not known yet' : hasPassed ? 'Passed' : 'Failed'}
      </b>
      <span className="block text-[13px] text-soft">
        {averagePct === null ? '' : `${pct(averagePct)}, `}
        {trades} {trades === 1 ? 'trade' : 'trades'}
      </span>
    </span>
  )
}
const testRows = (tests: TestResult[]) =>
  [...Map.groupBy(tests, ({ strategy }) => strategy)].map(([strategy, own]) => ({
    key: strategy,
    cells: [
      <span key="name">
        {strategy}
        <span className="block text-[13px] font-normal text-soft">{LENGTH[own[0]!.style]}</span>
      </span>,
      ...TEST_STAGES.map((stage) => (
        <Verdict key={stage} result={own.find((result) => result.stage === stage)} />
      )),
    ],
  }))

const PLACE: Record<PickGroup, string> = {
  ready: 'Ready: a strategy wanted it',
  top: 'Top 10, not ready',
  rest: 'The rest',
}

function pickRows(trades: Trade[]) {
  const names: Record<PickedBy | 'near', string> = {
    rule: 'Rule only',
    agents: 'Agents only',
    both: 'Rule and agents',
    near: 'Nearly met the rules',
    user: 'You',
  }
  const isNear = (trade: Trade) => isDeskTrade(trade) && !isByTheRules(trade)
  return (['rule', 'agents', 'both', 'near', 'user'] as const).flatMap((by) => {
    const list = trades.filter((trade) =>
      by === 'near' ? isNear(trade) : trade.pickedBy === by && !isNear(trade),
    )
    if (!list.length) return []
    const net = list.reduce((total, trade) => total + trade.pnlUsd, 0)
    const wins = list.filter((trade) => trade.pnlUsd > 0).length
    return [
      {
        key: by,
        cells: [
          names[by],
          list.length,
          share((wins / list.length) * 100),
          pct(list.reduce((total, trade) => total + trade.pnlPct, 0) / list.length, 2),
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
    'pool',
    'isPractice',
    'exitReason',
    'costUsd',
    'proceedsUsd',
    'pnlUsd',
    'pnlPct',
    'feesUsd',
    'confidence',
  ] as const
  const cell = (value: string | number | boolean | null | undefined) => {
    const text = String(value ?? '')
    // A leading = + - @ would run as a formula in a spreadsheet.
    return `"${(typeof value === 'string' && /^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
  }
  const rows = trades.map((trade) =>
    cols
      .map((col) =>
        cell(col.endsWith('At') ? new Date(Number(trade[col])).toISOString() : trade[col]),
      )
      .join(','),
  )
  const url = URL.createObjectURL(
    new Blob([[cols.join(','), ...rows].join('\n')], { type: 'text/csv' }),
  )
  const link = Object.assign(document.createElement('a'), {
    href: url,
    download: 'paper-trades.csv',
  })
  link.click()
  URL.revokeObjectURL(url)
}

/** The few numbers that say whether trading pays. */
function Totals({ report }: { report: DeskReport }) {
  const total = (field: 'trades' | 'wins' | 'netPnlUsd' | 'feesUsd') =>
    report.strategies.reduce((sum, stats) => sum + stats[field], 0)
  const [trades, net] = [total('trades'), total('netPnlUsd')]
  const tiles: [string, string, string][] = [
    ['Profit after costs', signed(net), tone(net)],
    ['Finished trades', String(trades), ''],
    ['Won', trades ? share((total('wins') / trades) * 100) : 'none yet', ''],
    ['Average per trade', trades ? signed(net / trades) : 'none yet', tone(trades ? net : 0)],
    ['Paid in costs', signed(-total('feesUsd')), ''],
  ]
  return (
    <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
      {tiles.map(([name, value, look]) => (
        <div key={name} className="rounded-2xl bg-well px-4 py-3">
          <dt className="text-[13px] text-soft">{name}</dt>
          <dd className={`text-xl leading-tight font-semibold ${look}`}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The best single selling point of each strategy so far. */
function targetRow({ strategy, coins, results }: TargetRecord) {
  const best = results.toSorted((left, right) => right.avgPct - left.avgPct)[0]
  return {
    key: strategy,
    cells: [
      STRATEGY[strategy],
      coins,
      best ? `${(1 + best.atPct / 100).toFixed(2)}×` : 'none yet',
      best ? (
        <span key="result" className={tone(best.avgPct)}>
          {pct(best.avgPct, 2)}
        </span>
      ) : (
        'none yet'
      ),
      best ? share(best.reachedPct) : 'none yet',
    ],
  }
}

function headline(report: DeskReport): string {
  const closed = report.strategies.reduce((total, stats) => total + stats.trades, 0)
  if (!closed) return 'No finished trades yet'
  const best = report.strategies.find((stats) => stats.strategy === report.best)
  if (!best) return `${closed} trades finished, too few to name a best strategy`
  return best.netPnlUsd > 0
    ? `${STRATEGY[best.strategy]} is ahead, ${signed(best.netPnlUsd)} after fees`
    : `Every strategy is losing. ${STRATEGY[best.strategy]} is losing least`
}

export function TraderResults({ traders }: { traders: Traders }) {
  const { verdict, asked, why } = traders
  return (
    <div>
      <p>
        <strong>
          {verdict === 'needs more data'
            ? 'Needs more data'
            : verdict === 'bot'
              ? 'Bot recommended'
              : 'AI recommended'}
        </strong>{' '}
        <span className="text-soft">
          / {asked.toLocaleString()} {asked === 1 ? 'coin' : 'coins'} compared
        </span>
      </p>
      <p className="mb-2 max-w-prose">{why}</p>
      <Table
        head={['Trader', 'Trades', 'Avg. return', 'Won']}
        rows={(['bot', 'ai'] as const).map((key) => {
          const { trades, avgPct, wonPct } = traders[key]
          return {
            key,
            cells: [
              key === 'bot' ? 'AI chooses, the bot trades' : 'AI decides every trade',
              trades.toLocaleString(),
              pct(avgPct, 2),
              share(wonPct),
            ],
          }
        })}
      />
      <p className="mt-1 text-sm text-soft">The same coins, stops and costs, without money.</p>
    </div>
  )
}

export function Analytics({ desk, theme }: { desk: DeskSnapshot; theme: string }) {
  const [report, setReport] = useState<DeskReport | null>(null)
  const [test, setTest] = useState<Backtest | null>(null)
  const [models, setModels] = useState<ModelScore[]>([])
  const [pairs, setPairs] = useState<ModelPairs>({ pairs: [], prices: [] })
  const localModels = new Set([
    ...desk.local.models.map(({ id }) => id),
    ...models.flatMap(({ provider, model }) => (provider === 'local' ? model : [])),
  ])
  const isLocal = (model: string) => localModels.has(model)
  const [tests, setTests] = useState<TestResult[]>([])
  const [failed, setFailed] = useState(false)
  const [history, setHistory] = useState<DeskHistory | null>(null)
  const latest = desk.trades[0]?.id
  useEffect(() => {
    const session = { active: true }
    const load = () => {
      void get<DeskReport>('analytics').then(
        (data) => {
          if (session.active) setReport(data)
        },
        () => {
          if (session.active) setFailed(true)
        },
      )
      void get<DeskHistory | null>('desk-history').then(
        (data) => {
          if (session.active) setHistory(data)
        },
        () => {
          if (session.active) setHistory(null)
        },
      )
    }
    load()
    const timer = setInterval(load, 30_000)
    return () => {
      session.active = false
      clearInterval(timer)
    }
  }, [latest])
  useEffect(() => {
    void get<TestResult[]>('tests').then(setTests, () => null)
    void get<ModelScore[]>('models').then(setModels, () => null)
    void get<ModelPairs>('model-pairs').then(setPairs, () => null)
    void get<Backtest | null>('backtest').then(setTest, () => null)
  }, [])

  if (!report)
    return (
      <p role="status" className="empty-state rounded-xl p-6 text-center text-soft">
        {failed ? 'Analytics could not be loaded.' : 'Loading trade results?'}
      </p>
    )
  const pads = splitLaunchpads(desk.originRecord.launchpads, desk.launchpads)
  const readiness = report.readiness
  const passed = readiness.checks.filter((check) => check.passed).length
  return (
    <div>
      <Contents recent={desk.trades.length > 0} replay={!!test} />
      <h2 tabIndex={-1} id="analytics-overview" className="text-2xl leading-tight font-semibold">
        {headline(report)}
      </h2>
      <Totals report={report} />
      <Section anchor="backtests">
        <p className="mb-3 text-soft">
          The paper pool uses {STRATEGY[desk.pool.strategy]}. It chooses among eligible one-day
          tests, preferring stronger evidence and then higher returns after costs. Lab strategies
          trade at half size. Your hard stop still applies, even when the test allowed a larger
          loss.
        </p>
        <Backtests />
      </Section>
      <Section anchor="traders">
        <TraderResults traders={desk.traders} />
      </Section>
      <Section anchor="pool">
        <PoolChart desk={desk} points={report.equity} history={history} theme={theme} />
      </Section>
      <Section
        anchor="outcomes"
        note="Latest finished paper trades. Low, average and high come from similar coins before entry. Actual returns include costs."
      >
        {desk.trades.length ? (
          <Table
            head={['Coin', 'Entry', 'Low', 'Average', 'High', 'Actual', 'Outcome', 'Exit']}
            rows={desk.trades.map((trade) => ({
              key: trade.id,
              cells: [
                trade.symbol,
                trade.pickedBy === 'user'
                  ? 'By hand'
                  : STRATEGY[trade.strategy] + (isByTheRules(trade) ? '' : ' · near'),
                ...(['lowPct', 'middlePct', 'highPct'] as const).map((field) =>
                  trade.projection ? pct(trade.projection[field], 2) : 'Unknown',
                ),
                <b key="actual" className={tone(trade.pnlUsd)}>
                  {pct(trade.pnlPct, 2)}
                </b>,
                trade.pnlUsd > 0 ? 'Worked' : trade.pnlUsd < 0 ? 'Failed' : 'Even',
                EXIT[trade.exitReason],
              ],
            }))}
          />
        ) : (
          <p className="text-soft">Waiting for a finished paper trade.</p>
        )}
      </Section>
      <Section
        anchor="briefings"
        note="Open a decision to see the exact text saved for each answer."
      >
        <Briefings latest={desk.decisions[0]?.id} />
      </Section>
      <Section anchor="data">
        <Health desk={desk} history={history} />
      </Section>
      <Section
        anchor="changes"
        note="The latest 50 attempts, newest first. Before and after compare average returns per trade after costs on the same newer prices."
      >
        <ChangeHistory connected={desk.database.isUp} />
      </Section>
      <Section
        anchor="periods"
        note="By the hour, day, month and year a trade ended in, in your own time. All time holds every trade, also of strategies that were replaced. Backtests are never mixed in."
      >
        <Periods />
      </Section>
      <Section
        anchor="versions"
        note="Everything measured by the last day of each version, earlier coins included. The market was different every day, so a change is a hint and no proof that the app got better or worse."
      >
        <ResultVersions />
      </Section>
      <Section
        anchor="tests"
        note="Run again once a day. Both backtests use older prices, the blind test prices that were hidden, and the future test only prices from after the rules were fixed. The future test counts most. Point at a result to see why."
      >
        {tests.length ? (
          <Table
            head={['Strategy', ...TEST_STAGES.map((stage) => STAGES[stage])]}
            rows={testRows(tests)}
          />
        ) : (
          <p className="text-soft">The first tests run ten minutes after the start.</p>
        )}
      </Section>
      {desk.trades.length > 0 && (
        <Section anchor="recent" note="How much each one made or lost, after costs.">
          <ResultBars trades={desk.trades} />
        </Section>
      )}
      <Section
        anchor="sales"
        note="What each strategy would have made on every coin it followed by selling everything at one price multiple, with the same stop and time limit. 1.10× means a 10% gain. Under 20 coins, the best one is mostly luck."
      >
        {desk.targetRecord.some((record) => record.coins > 0) && (
          <TargetLines targets={desk.targetRecord} theme={theme} />
        )}
        <Table
          head={['Strategy', 'Coins', 'Best multiple', 'Average at it', 'Coins that reached it']}
          rows={desk.targetRecord.map(targetRow)}
        />
      </Section>
      <Section
        anchor="trial"
        note="Everything the desk made since the trial began, in one report you can keep or print. Trades by hand are left out, and a refill never counts as profit."
      >
        <Trial desk={desk} />
      </Section>
      <Section
        anchor="profit"
        note={`Profitable means that at least ${WIN_RATE.profitable}% of its trades win and that it makes money after costs. The goal is ${WIN_RATE.goal}% or more. Real money is only recommended from ${WIN_RATE.realMoney}%, when the other checks below pass as well. Strategies that hold for days or longer need at least ${LONG_WIN_RATE.profitable}%, ideally ${LONG_WIN_RATE.goal}%, and it has to be ${SURE_PCT}% sure that their profit is no luck. For real money they also have to beat random buying, Bitcoin and Solana.`}
      >
        <ul className="mt-2">
          {report.strategies.map((stats) => (
            <li key={stats.strategy} className="border-t border-line py-1.5">
              <b>{STRATEGY[stats.strategy]}</b>{' '}
              {describeProfit(
                stats,
                desk.strategies.find(({ id }) => id === stats.strategy)?.style ?? 'day',
              )}
              .
            </li>
          ))}
        </ul>
      </Section>
      <Section
        anchor="readiness"
        title={
          readiness.ready
            ? 'Ready for a small real-money test'
            : `Not ready for real money: ${passed} of ${readiness.checks.length} checks passed`
        }
        note="No strategy wins 99% of trades. The 99% goal here means being 99% sure the average trade makes money after fees, which can be measured."
      >
        <ul className="mt-2 grid gap-x-8 sm:grid-cols-2">
          {readiness.checks.map((check) => (
            <li key={check.key} className="flex gap-3 border-t border-line py-2">
              <b className={`w-14 shrink-0 ${check.passed ? 'text-up' : 'text-soft'}`}>
                {check.passed ? 'Pass' : 'Not yet'}
              </b>
              <span>
                {check.label}
                <span className="block text-[13px] text-soft">{check.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section anchor="strategies">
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
          rows={report.strategies.map((stats) => ({
            key: stats.strategy,
            cells: [
              STRATEGY[stats.strategy],
              stats.trades,
              stats.winRatePct === null ? 'none yet' : share(stats.winRatePct),
              stats.avgPnlPct === null ? 'none yet' : pct(stats.avgPnlPct, 2),
              stats.profitFactor === null ? 'none yet' : stats.profitFactor.toFixed(2),
              share(stats.maxDrawdownPct),
              signed(-stats.feesUsd),
              <span key="net" className={tone(stats.netPnlUsd)}>
                {signed(stats.netPnlUsd)}
              </span>,
              stats.confidenceProfitablePct === null
                ? 'needs 20 trades'
                : share(stats.confidenceProfitablePct),
            ],
          }))}
        />
      </Section>
      <Section
        anchor="coins"
        note="Each coin a strategy wants is followed with its real stop, targets and costs, bought or not. The agents use this to decide what the feed looks for and how likely a coin is to rise. Under 20 coins, a difference is mostly luck."
      >
        <Table
          head={[
            'Strategy',
            'Coins',
            'Made money',
            'Average',
            'Reached its target first',
            'Being followed',
            'No price',
          ]}
          rows={desk.strategyRecord.map((record) => ({
            key: record.strategy,
            cells: [
              STRATEGY[record.strategy],
              record.measured,
              record.wonPct === null ? 'none yet' : share(record.wonPct),
              record.avgPct === null ? (
                'none yet'
              ) : (
                <span key="average" className={tone(record.avgPct)}>
                  {pct(record.avgPct, 2)}
                </span>
              ),
              record.reachedTargetPct === null
                ? 'none yet'
                : `${share(record.reachedTargetPct)} of ${record.targetGraded}`,
              record.following,
              record.missed,
            ],
          }))}
        />
      </Section>
      <Section
        anchor="origins"
        note="The same followed coins, split by launchpad and by how much linked wallets hold. Coins above your limit are never bought, but they are still followed, to see whether that rule helps."
      >
        <p className="mb-2 text-soft">
          Grouped by current access, oldest launchpads first. A change of access moves the whole
          history.
        </p>
        {(
          [
            ['Full', pads.full],
            ['Watch only (test)', pads.test],
            ['Off or unknown', pads.other],
          ] as const
        ).map(([name, rows]) => (
          <div key={name} className="mt-3">
            <h4 className="font-semibold">{name}</h4>
            {rows.length ? (
              <Table
                head={['Launchpad', 'Coins', 'Made money', 'Average', 'Being followed']}
                rows={rows.map(groupRow)}
              />
            ) : (
              <p className="text-soft">No results yet.</p>
            )}
          </div>
        ))}
        <div className="mt-4">
          <Table
            head={['Held by linked wallets', 'Coins', 'Made money', 'Average', 'Being followed']}
            rows={desk.originRecord.bundles.map(groupRow)}
          />
        </div>
        <div className="mt-4">
          <Table
            head={['On how many exchanges', 'Coins', 'Made money', 'Average', 'Being followed']}
            rows={desk.originRecord.listings.map(groupRow)}
          />
        </div>
        <div className="mt-4">
          <Table
            head={['New on an exchange', 'Coins', 'Made money', 'Average', 'Being followed']}
            rows={desk.originRecord.newListings.map(groupRow)}
          />
        </div>
      </Section>
      <Section
        anchor="wallets"
        note="Wallets are numbered in the order added. Counts distinct coins followed within 15 minutes of seeing a buy, graded by whether they rose 10% before falling 10%."
      >
        <WalletResults history={history} />
      </Section>
      <Section
        anchor="forecasts"
        note="Repeats the results of the strategy in charge at the same pace. Nine times out of ten the balance should land inside the range, but only if the market keeps behaving the same way."
      >
        <Table
          head={[
            'Strategy',
            'Trades a day',
            'After 7 days',
            'After 30 days',
            'After 90 days',
            'Doubles in',
          ]}
          rows={report.projections.map(projectionRow)}
        />
      </Section>
      <Section
        anchor="expectations"
        note="Before each buy the app writes down what similar coins made. Eight in ten trades should end between its low and its high."
      >
        {report.forecasts.withinPct === null ? (
          <p className="text-soft">
            {report.forecasts.trades} of {RULES.enoughCoins} finished trades with an expectation so
            far.
          </p>
        ) : (
          <Table
            head={[
              'Finished trades',
              'Ended within the range',
              'Expected on average',
              'Really made',
            ]}
            rows={[
              {
                key: 'all',
                cells: [
                  String(report.forecasts.trades),
                  `${report.forecasts.withinPct.toFixed(0)}%`,
                  pct(report.forecasts.expectedPct),
                  pct(report.forecasts.realPct),
                ],
              },
            ]}
          />
        )}
      </Section>
      <Section
        anchor="feed"
        note="What each listed coin would have made one hour later, bought or not, after the expected cost of trading. The order works if Ready does best and the rest does worst. Below about 100 coins, a difference is mostly luck."
      >
        <Table
          head={[
            'Place in the feed',
            'Coins',
            'Made money',
            'Average',
            'Being timed',
            'No price later',
          ]}
          rows={desk.pickResults.map((result) => ({
            key: result.group,
            cells: [
              PLACE[result.group],
              result.known,
              result.wonPct === null ? 'none yet' : share(result.wonPct),
              result.avgPct === null ? (
                'none yet'
              ) : (
                <span key="average" className={tone(result.avgPct)}>
                  {pct(result.avgPct, 2)}
                </span>
              ),
              result.pending,
              result.missed,
            ],
          }))}
        />
      </Section>
      <Section
        anchor="skipped"
        note="Every coin that reaches the lists is followed for four hours, wanted or not. If coins with one reason rise as often as the ones a strategy wanted, that rule may be too strict. The app only shows it: no safety rule gets looser by itself. A quick rise is not always one you could have sold into."
      >
        <LookBars results={inOrder(desk.lookResults)} />
        {desk.lookResults.length ? (
          <Table
            head={[
              'What the desk thought',
              'Coins',
              'Rose 10% first',
              'Fell 10% first',
              'After an hour',
              'Being followed',
              'No price',
            ]}
            rows={inOrder(desk.lookResults).map(lookRow)}
          />
        ) : (
          <p className="text-soft">Appears once the first coins are being followed.</p>
        )}
      </Section>
      <Section
        anchor="caps"
        note="Shows whether smaller or larger coins work better for your own trades."
      >
        <Table
          head={['Market cap', 'Trades', 'Won', 'Average', 'Net']}
          rows={report.capBands.map((band) => ({
            key: band.label,
            cells: [
              band.label,
              band.trades,
              band.winRatePct === null ? 'none yet' : share(band.winRatePct),
              band.avgPnlPct === null ? 'none yet' : pct(band.avgPnlPct, 2),
              <span key="net" className={tone(band.netPnlUsd)}>
                {signed(band.netPnlUsd)}
              </span>,
            ],
          }))}
        />
      </Section>
      <Section
        anchor="picks"
        note="Compares trades the strategy rule asked for with trades the agents chose themselves."
      >
        {desk.trades.some((trade) => trade.pickedBy) ? (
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
        anchor="agents"
        note="When an agent says 70%, it should be right about 70% of the time. Error runs from 0 (perfect) to 1. Guessing is the better of two: naming the odds of pure chance, or the share that really came true. So an error above that is worse than guessing."
      >
        <Table
          head={['Agent', 'Graded calls', 'Error', 'Said, then what happened']}
          rows={report.judges.map((judge) => ({
            key: judge.provider,
            cells: [
              MODEL[judge.provider],
              judge.resolved,
              judge.brier === null
                ? 'none yet'
                : `${judge.brier.toFixed(3)} (guessing ${judge.guessing?.toFixed(3) ?? 'unknown'})`,
              judge.buckets
                .filter((bucket) => bucket.count)
                .map(
                  (bucket) =>
                    `${Math.round(bucket.avgPredicted * 100)}% → ${Math.round(bucket.actualRate * 100)}% (${bucket.count})`,
                )
                .join(', ') || 'none yet',
            ],
          }))}
        />
      </Section>
      <Section
        anchor="judges"
        note="Every ten minutes all models, in the cloud and on this computer, get exactly the same question about the same coin, and nothing is traded on it. Four hours later the price shows who was right. Models on this computer also answer older questions they missed, without being told how it ended. The best model is the one that makes the fewest mistakes and is still quick; being cheap only decides between equals."
      >
        {desk.trialScores.length ? (
          <div className="mt-2 flex flex-wrap gap-x-10 gap-y-4">
            <ModelBars
              title="Mistakes, less is better"
              mark={{ value: 0.25, name: 'guessing' }}
              rows={desk.trialScores.map(({ model, graded, error }) => ({
                ...{ model, isLocal: isLocal(model) },
                value: graded < ENOUGH_GRADES ? null : error,
                text:
                  error === null || graded < ENOUGH_GRADES
                    ? `${ENOUGH_GRADES - graded} more needed`
                    : error.toFixed(3),
              }))}
            />
            <ModelBars
              title="9 in 10 answers within, less is better"
              rows={desk.trialScores.map(({ model, slowMs }) => ({
                ...{ model, isLocal: isLocal(model) },
                value: slowMs,
                text: seconds(slowMs),
              }))}
            />
            <ModelBars
              title="List price of 100 answers, cloud only"
              rows={desk.trialScores
                .filter(({ model }) => !isLocal(model))
                .map(({ model, costUsd }) => ({
                  ...{ model, isLocal: isLocal(model) },
                  value: costUsd,
                  text: costUsd === null ? 'not told' : `$${(costUsd * 100).toFixed(2)}`,
                }))}
            />
          </div>
        ) : (
          <p className="text-soft">Appears after the first comparison.</p>
        )}
        <Worth pairs={pairs} />
        <p className="mt-3 max-w-prose text-[13px] text-soft">{describeBriefing(desk.briefing)}</p>
      </Section>
      <Section
        anchor="exams"
        note="Every model gets the same made-up situations in all seven jobs, and code knows the right answer. A job is passed with at least 70% right and nearly every answer usable. A local model does not get a job it failed. Point at a mark to see its first mistake."
      >
        <ExamTable isLocal={isLocal} />
      </Section>
      <Section
        anchor="cost"
        note="Cloud models and models on this computer are listed apart. Error works as above, with that of pure chance on the same questions next to it."
      >
        {models.length ? (
          MODEL_GROUPS.map(({ isLocal, title, head, note }) => {
            const own = models.filter(({ provider }) => (provider === 'local') === isLocal)
            return (
              <div key={title} className="mt-4">
                <h4 className="flex items-center gap-2 text-base font-semibold">
                  <span
                    className={`rounded-full px-2.5 text-[13px] text-on-fill ${isLocal ? 'bg-mint' : 'bg-violet'}`}
                  >
                    {title}
                  </span>
                  <span className="text-[13px] font-normal text-soft">
                    {new Set(own.map(({ model }) => model)).size} models
                  </span>
                </h4>
                <p className="mt-1 max-w-prose text-[13px] text-soft">{note}</p>
                {own.length ? (
                  <Table
                    head={[
                      ...['Model', 'Job', 'Asked', 'Failed', 'Usual time', '9 in 10 within'],
                      ...[...head, 'Error (pure chance)'],
                    ]}
                    rows={byModel(own).map(modelRow)}
                  />
                ) : (
                  <p className="text-soft">None was asked yet.</p>
                )}
              </div>
            )
          })
        ) : (
          <p className="text-soft">Appears after the next question to a model.</p>
        )}
      </Section>
      {test && (
        <Section
          anchor="replay"
          note={`${test.pools.length} coins, run ${new Date(test.generatedAt).toLocaleDateString()}. These coins were still trending when tested, so real results would likely be worse. No agents were involved.`}
        >
          <Table
            head={['Strategy', 'Trades', 'Won', 'Average', 'Net']}
            rows={test.summary.map((result) => ({
              key: result.strategy,
              cells: [
                STRATEGY[result.strategy],
                result.trades,
                share(result.winRatePct),
                pct(result.avgPnlPct, 2),
                <span key="net" className={tone(result.netPnlUsd)}>
                  {signed(result.netPnlUsd)}
                </span>,
              ],
            }))}
          />
        </Section>
      )}
      <Section anchor="trades">
        {desk.trades.length ? (
          <>
            <Table
              head={[
                'Coin',
                'Strategy',
                'Bought',
                'Sold',
                'Paid',
                'Got back',
                'Multiple',
                'Sold because',
                'Result',
              ]}
              rows={desk.trades.map((trade) => ({
                key: trade.id,
                cells: [
                  trade.symbol,
                  `${STRATEGY[trade.strategy]}${trade.isPractice ? ', half size' : ''}`,
                  when(trade.openedAt),
                  when(trade.closedAt),
                  usd(trade.costUsd),
                  usd(trade.proceedsUsd),
                  `${(trade.proceedsUsd / trade.costUsd).toFixed(2)}×`,
                  EXIT[trade.exitReason],
                  <span key="net" className={tone(trade.pnlUsd)}>
                    {signed(trade.pnlUsd)} ({pct(trade.pnlPct)})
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
