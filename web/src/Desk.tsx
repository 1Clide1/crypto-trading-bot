import { useState } from 'react'
import type { Decision, DeskSnapshot, FeedEvent, Position } from '../../shared/types.ts'
import {
  Button,
  EXIT,
  Empty,
  MODEL,
  TINT,
  Panel,
  Problem,
  STRATEGY,
  big,
  pct,
  post,
  price,
  share,
  signed,
  time,
  tone,
  usd,
  useAction,
} from './lib.tsx'

export function Coins({ desk }: { desk: DeskSnapshot }) {
  const { error, run } = useAction()
  const [address, setAddress] = useState('')
  const study = (mint: string | null) => run(() => post('desk/study', { mint }))
  return (
    <Panel title="Coins" side={`${desk.scannedTotal.toLocaleString()} checked`}>
      <form
        className="px-4 pb-3"
        onSubmit={(event) => {
          event.preventDefault()
          void study(address.trim()).then((ok) => ok && setAddress(''))
        }}
      >
        {desk.study ? (
          <div className="flex items-center justify-between gap-2 rounded-md bg-well px-3 py-2">
            <span>
              Studying only <b>{desk.study.symbol}</b>
            </span>
            <Button onClick={() => void study(null)}>Watch the market</Button>
          </div>
        ) : (
          <label className="block">
            <span className="text-[13px] text-soft">Study one coin by its token address</span>
            <span className="mt-1 flex gap-2">
              <input
                id="study-address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="min-h-9 w-full min-w-0 rounded-md border border-line bg-well px-2 text-base"
              />
              <Button type="submit" disabled={!address.trim()}>
                Study
              </Button>
            </span>
          </label>
        )}
        <Problem>{error}</Problem>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {desk.candidates.length === 0 && (
          <Empty>
            {desk.running
              ? 'No coin has passed every check yet.'
              : 'Start the desk to look for coins.'}
          </Empty>
        )}
        <ul>
          {desk.candidates.map(({ candidate: coin, score, signals }) => (
            <li key={coin.mint} className="border-t border-line">
              <details className="group">
                <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 px-4 py-2 hover:bg-well">
                  <b className="truncate">{coin.symbol}</b>
                  <span className={tone(coin.m5.priceChangePct ?? 0)}>
                    {pct(coin.m5.priceChangePct)}
                  </span>
                  <span className="w-8 text-right text-lg leading-none font-semibold">
                    {Math.round(score.total)}
                  </span>
                  <span className="col-span-3 truncate text-[13px] text-soft">
                    {big(coin.mcapUsd)} cap, top holders {share(coin.topHoldersPct)}
                    {signals.some((signal) => signal.enter) &&
                      `, ${signals
                        .filter((signal) => signal.enter)
                        .map((signal) => STRATEGY[signal.strategy])
                        .join(' + ')}`}
                  </span>
                </summary>
                <div className="px-4 pb-3 text-[13px]">
                  {score.parts.map((part) => (
                    <div key={part.key} className="mt-1.5">
                      <div className="flex justify-between">
                        <span>{part.label}</span>
                        <span className="text-soft">
                          {part.points.toFixed(1)} of {part.max}
                        </span>
                      </div>
                      <div className="h-1 bg-well">
                        <div
                          className="h-full bg-violet"
                          style={{ width: `${(part.points / part.max) * 100}%` }}
                        />
                      </div>
                      <p className="text-soft">{part.detail}</p>
                    </div>
                  ))}
                  <Button className="mt-3" onClick={() => void study(coin.mint)}>
                    Study only this coin
                  </Button>
                </div>
              </details>
            </li>
          ))}
        </ul>
        {desk.rejections.length > 0 && (
          <details className="border-t border-line px-4 py-2 text-[13px]">
            <summary className="cursor-pointer font-medium">
              Turned down ({desk.rejections.length} most recent)
            </summary>
            <ul className="mt-1">
              {desk.rejections.slice(0, 60).map((rejection) => (
                <li
                  key={`${rejection.mint}${rejection.at}${rejection.check}`}
                  className="flex gap-2 py-0.5"
                >
                  <b className="w-20 shrink-0 truncate">{rejection.symbol}</b>
                  <span className="min-w-0 text-soft">{rejection.detail}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  )
}

/** What each model thought of the latest coin, side by side. */
export function Judges({ desk }: { desk: DeskSnapshot }) {
  const latest = desk.decisions[0]
  return (
    <Panel title="What the agents think" side={latest ? time(latest.at) : undefined}>
      {latest ? (
        <Verdict decision={latest} />
      ) : (
        <Empty>Their full reasoning on each coin is kept here.</Empty>
      )}
      {desk.decisions.length > 1 && (
        <ul className="min-h-0 flex-1 overflow-y-auto border-t border-line text-[13px]">
          {desk.decisions.slice(1).map((decision) => (
            <li key={decision.id} className="flex items-baseline gap-2 px-4 py-1.5">
              <b className="w-20 shrink-0 truncate">{decision.symbol}</b>
              <span className="min-w-0 flex-1 text-soft">
                {decision.action === 'buy' ? 'Bought' : decision.reason}
              </span>
              <span
                className={
                  decision.outcome === null
                    ? 'text-soft'
                    : decision.outcome
                      ? 'text-up'
                      : 'text-down'
                }
              >
                {decision.outcome === null
                  ? decision.resolvedAt
                    ? 'flat'
                    : 'open'
                  : decision.outcome
                    ? 'rose 10%'
                    : 'fell 10%'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function Verdict({ decision }: { decision: Decision }) {
  return (
    <div className="px-4 pb-3">
      <p className="text-lg leading-snug font-semibold">
        {decision.symbol}:{' '}
        {decision.action === 'buy'
          ? `bought (${decision.strategies.map((strategy) => STRATEGY[strategy]).join(', ')})`
          : 'skipped'}
      </p>
      <p className="text-soft">{decision.reason}</p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        {(['claude', 'grok', 'local'] as const).map((provider) => {
          const mine = decision.answers.filter((answer) => answer.provider === provider)
          const failed = decision.failures.find((failure) => failure.provider === provider)
          return (
            <div key={provider} className="min-w-0">
              <h3 className={`font-semibold ${TINT[provider]}`}>{MODEL[provider]}</h3>
              {mine.map((answer) => (
                <div key={answer.seat} className="mt-1">
                  <p>
                    <b className="text-2xl leading-none">{Math.round(answer.pUpFirst * 100)}%</b>{' '}
                    <span className="text-[13px] text-soft">to gain 10% first</span>
                  </p>
                  <p className="mt-1 text-[13px]">{answer.note}</p>
                  <p className="mt-0.5 text-[13px] text-soft">
                    {answer.bestStrategy === 'none'
                      ? 'Would not trade it'
                      : `Suits ${STRATEGY[answer.bestStrategy]}`}
                    . {answer.seat}, {(answer.latencyMs / 1000).toFixed(1)}s
                  </p>
                </div>
              ))}
              {!mine.length && (
                <p className="text-[13px] text-soft">{failed?.error ?? 'Was not asked'}</p>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function OpenPosition({ position, desk }: { position: Position; desk: DeskSnapshot }) {
  const { run, busy } = useAction()
  const plan = desk.strategies.find((strategy) => strategy.id === position.strategy)?.exit
  const move = (position.lastPrice / position.entryPrice - 1) * 100
  const stop = Math.min(plan?.stopPct ?? 10, desk.settings.hardStopPct)
  const target =
    plan?.takeProfits[position.takeProfitsHit]?.atPct ?? plan?.takeProfits.at(-1)?.atPct ?? 50
  const at = Math.max(0, Math.min(100, ((move + stop) / (target + stop)) * 100))
  return (
    <li className="border-t border-line px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate">
          <b>{position.symbol}</b>{' '}
          <span className="text-soft">
            {position.pickedBy === 'user'
              ? `Bought by you, sold like ${STRATEGY[position.strategy]}`
              : STRATEGY[position.strategy]}
            {position.fitPct !== undefined && `, met ${position.fitPct}% of the rules`}
            {position.isPractice && ', half size'}
          </span>
        </span>
        <b className={`text-lg leading-none ${tone(move)}`}>{pct(move)}</b>
      </div>
      <div className="relative mt-2 h-2 rounded-sm bg-well">
        <div
          className="absolute inset-y-0 w-px bg-soft"
          style={{ left: `${(stop / (target + stop)) * 100}%` }}
        />
        <div
          className={`absolute -top-0.5 h-3 w-1.5 -translate-x-1/2 rounded-sm ${move >= 0 ? 'bg-mint' : 'bg-pink'}`}
          style={{ left: `${at}%` }}
        />
      </div>
      <div className="mt-1 flex justify-between text-[13px] text-soft">
        <span>stop −{stop}%</span>
        <span>
          {usd(position.costUsd)} in at {price(position.entryPrice)}
        </span>
        <span>sell at +{target}%</span>
      </div>
      <Button
        className="mt-2"
        disabled={busy}
        onClick={() => void run(() => post('desk/close', { id: position.id }))}
      >
        Sell now
      </Button>
    </li>
  )
}

export function Trades({ desk }: { desk: DeskSnapshot }) {
  return (
    <Panel
      title="Paper trades"
      side={desk.live.enabled ? 'Real money copies one strategy' : 'No real money'}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!desk.positions.length && !desk.trades.length && <Empty>No trades yet.</Empty>}
        <ul>
          {desk.positions.map((position) => (
            <OpenPosition key={position.id} position={position} desk={desk} />
          ))}
        </ul>
        <ul className="text-[13px]">
          {desk.trades.map((trade) => (
            <li
              key={trade.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-line px-4 py-1.5"
            >
              <span className="truncate">
                <b>{trade.symbol}</b>{' '}
                <span className="text-soft">
                  {STRATEGY[trade.strategy]}
                  {trade.isPractice && ', half size'}, {EXIT[trade.exitReason]}
                </span>
              </span>
              <span className={tone(trade.pnlUsd)}>
                {signed(trade.pnlUsd)} ({pct(trade.pnlPct)})
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}

const WHO: Record<FeedEvent['who'], string> = {
  desk: 'Desk',
  claude: 'Claude',
  grok: 'Grok',
  local: 'Local AI',
  risk: 'Limits',
  broker: 'Trades',
}
const WHO_TONE: Partial<Record<FeedEvent['who'], string>> = {
  claude: 'text-claude',
  grok: 'text-grok',
  local: 'text-up',
}
const LEVEL = { info: '', good: 'text-up', bad: 'text-down', warn: 'text-down' }

export function Feed({ desk }: { desk: DeskSnapshot }) {
  return (
    <Panel title="Activity">
      {desk.feed.length === 0 && <Empty>Everything the agents do is logged here.</Empty>}
      <ol className="min-h-0 flex-1 overflow-y-auto pb-2 text-[13px]" aria-live="off">
        {desk.feed.map((event) => (
          <li
            key={event.id}
            className="grid grid-cols-[4.75rem_3.75rem_minmax(0,1fr)] gap-x-2 px-4 py-1"
          >
            <time className="text-soft">{time(event.at)}</time>
            <b className={WHO_TONE[event.who] ?? ''}>{WHO[event.who]}</b>
            <span className={LEVEL[event.level]}>{event.text}</span>
          </li>
        ))}
      </ol>
    </Panel>
  )
}
