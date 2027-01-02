import { outcome } from './activity.ts'
import { useState } from 'react'
import type { Decision, DeskSnapshot, FeedEvent, ProviderUsage } from '../../shared/types.ts'
import { modelName } from '../../shared/localModels.ts'
import { USUAL_QUESTION, describeQuestion } from '../../shared/tradeQuestion.ts'
import { CoinIcon } from './CoinIcon.tsx'
import { OpenTrades } from './OpenTrades.tsx'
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
  share,
  signed,
  span,
  time,
  tone,
  useAction,
} from './lib.tsx'

export function Coins({ desk }: { desk: DeskSnapshot }) {
  const { error, run } = useAction()
  const [address, setAddress] = useState('')
  const study = (mint: string | null) => run(() => post('desk/study', { mint }))
  return (
    <Panel
      title="Coins"
      side={
        desk.coinCounts
          ? `${desk.coinCounts.found.toLocaleString()} different coins found`
          : undefined
      }
    >
      {desk.coinCounts && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 pb-3 text-[13px]">
          {[
            ['Kept, not filtered out', desk.coinCounts.kept],
            ['Filtered out', desk.coinCounts.found - desk.coinCounts.kept],
            ['Kept, with price history', desk.coinCounts.withHistory],
            ['Looks since the start', desk.scannedTotal],
          ].map(([name, count]) => (
            <div key={name}>
              <dt className="text-soft">{name}</dt>
              <dd className="text-base font-semibold">{count!.toLocaleString()}</dd>
            </div>
          ))}
          <p className="col-span-2 text-soft">
            The same coin is looked at again every few minutes, so there are more looks than coins.
          </p>
        </dl>
      )}
      <form
        className="pc-only px-4 pb-3"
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
                <summary className="grid cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto_auto] items-baseline gap-x-3 px-4 py-2 hover:bg-well">
                  <CoinIcon
                    icon={coin.icon}
                    symbol={coin.symbol}
                    className="row-span-2 size-8 self-center"
                  />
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
                  <Button className="pc-only mt-3" onClick={() => void study(coin.mint)}>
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
              Turned down lately (the newest {desk.rejections.length}, more are not kept here)
            </summary>
            <ul className="mt-1">
              {desk.rejections.slice(0, 60).map((rejection) => (
                <li
                  key={`${rejection.mint}${rejection.at}${rejection.check}`}
                  className="flex gap-2 py-0.5"
                >
                  <CoinIcon
                    icon={desk.pictures[rejection.mint]}
                    symbol={rejection.symbol}
                    className="size-5"
                  />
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
        <Verdict decision={latest} picture={desk.pictures[latest.mint]} usage={desk.usage} />
      ) : (
        <Empty>Their full reasoning on each coin is kept here.</Empty>
      )}
      {desk.decisions.length > 1 && (
        <ul className="min-h-0 flex-1 overflow-y-auto border-t border-line text-[13px]">
          {desk.decisions.slice(1).map((decision) => (
            <li key={decision.id} className="flex items-center gap-2 px-4 py-1.5">
              <CoinIcon
                icon={desk.pictures[decision.mint]}
                symbol={decision.symbol}
                className="size-5"
              />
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
                    ? `rose ${(decision.question ?? USUAL_QUESTION).targetPct}%`
                    : `fell ${(decision.question ?? USUAL_QUESTION).stopPct}%`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

export function verdictProviders(
  usage: Pick<ProviderUsage, 'provider' | 'enabled'>[],
  answers: Pick<ProviderUsage, 'provider'>[],
  failures: Pick<ProviderUsage, 'provider'>[],
) {
  const asked = new Set([...answers, ...failures].map((row) => row.provider))
  const shown = usage
    .filter((row) => row.enabled || asked.has(row.provider))
    .map((row) => row.provider)
  return [...new Set([...shown, ...asked])]
}

function Verdict({
  decision,
  picture,
  usage,
}: {
  decision: Decision
  picture: string | undefined
  usage: ProviderUsage[]
}) {
  return (
    <div className="min-h-0 overflow-y-auto px-4 pb-3">
      <p className="text-lg leading-snug font-semibold">
        <CoinIcon
          icon={picture}
          symbol={decision.symbol}
          className="mr-2 inline-grid size-7 align-middle"
        />
        {decision.symbol}:{' '}
        {decision.action === 'buy'
          ? `bought (${decision.strategies.map((strategy) => STRATEGY[strategy]).join(', ')})`
          : 'skipped'}
      </p>
      <p className="text-soft">{decision.reason}</p>
      <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-4">
        {verdictProviders(usage, decision.answers, decision.failures).map((provider) => {
          const mine = decision.answers.filter((answer) => answer.provider === provider)
          const failed = decision.failures.find((failure) => failure.provider === provider)
          return (
            <div key={provider} className="min-w-0">
              <h3 className={`font-semibold ${TINT[provider]}`}>
                {provider === 'local' ? modelName(mine[0]?.model ?? null) : MODEL[provider]}
              </h3>
              {mine.map((answer) => (
                <div key={answer.seat} className="mt-1">
                  <p>
                    <b className="text-2xl leading-none">{Math.round(answer.pUpFirst * 100)}%</b>{' '}
                    <span className="text-[13px] text-soft">
                      for {describeQuestion(decision.question ?? USUAL_QUESTION)}
                    </span>
                  </p>
                  <p className="mt-1 text-[13px]">{answer.note}</p>
                  <p className="mt-0.5 text-[13px] text-soft">
                    {answer.bestStrategy === 'none'
                      ? 'Would not trade it'
                      : `Suits ${STRATEGY[answer.bestStrategy]}`}
                    . {answer.seat}, {(answer.latencyMs / 1000).toFixed(1)}s
                  </p>
                  {answer.briefing && (
                    <details className="mt-1 text-[13px] text-soft">
                      <summary className="cursor-pointer">What it read first</summary>
                      <p className="mt-1 whitespace-pre-line">{answer.briefing}</p>
                    </details>
                  )}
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

export function Trades({ desk }: { desk: DeskSnapshot }) {
  return (
    <Panel
      title="Holding now, and paper trades"
      side={desk.live.enabled ? 'Real money copies one strategy' : 'No real money'}
    >
      <div id="holding" className="min-h-0 flex-1 overflow-y-auto">
        <OpenTrades desk={desk} />
        <p className="border-t border-line px-4 pt-3 text-[13px] text-soft">Finished trades</p>
        {!desk.trades.length && <Empty>None yet.</Empty>}
        <ul className="text-[13px]">
          {desk.trades.map((trade) => (
            <li
              key={trade.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-line px-4 py-1.5"
            >
              <span className="truncate">
                <CoinIcon
                  icon={desk.pictures[trade.mint]}
                  symbol={trade.symbol}
                  className="mr-2 inline-grid size-5 align-middle"
                />
                <b>{trade.symbol}</b>{' '}
                <span className="text-soft">
                  {STRATEGY[trade.strategy]}
                  {trade.pickedBy === 'user' && ', bought by you'}, {EXIT[trade.exitReason]}, held{' '}
                  {span(trade.closedAt - trade.openedAt)}
                </span>
              </span>
              <span className={tone(trade.pnlUsd)}>
                {outcome(trade.pnlUsd)} · {signed(trade.pnlUsd)} ({pct(trade.pnlPct)})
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
  ...MODEL,
  risk: 'Limits',
  broker: 'Trades',
}
const WHO_TONE: Partial<Record<FeedEvent['who'], string>> = {
  ...TINT,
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
            className="grid grid-cols-[4.75rem_5.5rem_minmax(0,1fr)] gap-x-2 px-4 py-1"
          >
            <time className="text-soft">{time(event.at)}</time>
            <b className={`truncate ${WHO_TONE[event.who] ?? ''}`} title={event.model}>
              {event.model ? modelName(event.model) : WHO[event.who]}
            </b>
            <span className={LEVEL[event.level]}>{event.text}</span>
          </li>
        ))}
      </ol>
    </Panel>
  )
}
