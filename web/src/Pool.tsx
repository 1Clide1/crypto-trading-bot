import { RULES } from '../../shared/playbook.ts'
import { changeDuring, outcome, isNews as hasSwitched } from './activity.ts'
import { useState } from 'react'
import type { DeskSnapshot, StrategyId } from '../../shared/types.ts'
import {
  Empty,
  MODEL,
  Panel,
  STRATEGY,
  Stat,
  pct,
  signed,
  tone,
  usd,
  useNow,
  when,
} from './lib.tsx'

/** The name rolls over to the next one, so a change is seen but does not startle. */
function StrategyName({ strategy }: { strategy: StrategyId }) {
  const [shown, setShown] = useState<{ now: StrategyId; before: StrategyId | null }>({
    now: strategy,
    before: null,
  })
  if (shown.now !== strategy) setShown({ now: strategy, before: shown.now })
  const { now, before } = shown
  return (
    <span className="relative inline-grid overflow-hidden" aria-live="polite">
      {before && (
        <span key={`${before}-out`} aria-hidden="true" className="name-out col-start-1 row-start-1">
          {STRATEGY[before]}
        </span>
      )}
      <span key={now} className={`col-start-1 row-start-1 ${before ? 'name-in' : ''}`}>
        {STRATEGY[now]}
      </span>
    </span>
  )
}

/** The one paper balance, who trades it, and what every pool together came to. */
export function Balance({ desk }: { desk: DeskSnapshot }) {
  const { pool, pools } = desk
  const change = pool.equityUsd - pool.startUsd
  const refills = pools.length - 1
  return (
    <Stat label={`Paper pool${refills > 0 ? ` ${pool.number}` : ''}, peak ${usd(pool.peakUsd)}`}>
      <b className="balance leading-none font-semibold">{usd(pool.equityUsd)}</b>
      <b className={tone(change)}>{signed(change)}</b>
    </Stat>
  )
}
export function PoolBar({ desk }: { desk: DeskSnapshot }) {
  const { pool, pools, failure, recentTrades } = desk
  const total = pools.reduce((sum, { valueUsd, startUsd }) => sum + valueUsd - startUsd, 0)
  const refills = pools.length - 1
  return (
    <>
      <Stat label={`Strategy in charge · since ${when(pool.strategySince)}`}>
        <span className="text-lg leading-none font-semibold">
          <StrategyName strategy={pool.strategy} />
        </span>
      </Stat>
      <div className="failure-line flex flex-1 flex-wrap items-center gap-x-3">
        <div className="flex items-baseline justify-between gap-3 text-[13px]">
          <span>
            Failed <b>{failure.pct === null ? 'unknown' : failure.pct.toFixed(1) + '%'}</b> of{' '}
            {failure.trades}
          </span>
          <span className="text-soft">Limit {failure.limitPct.toFixed(1)}%</span>
        </div>
        <div
          className="relative my-1 h-1.5 min-w-24 flex-1 rounded-sm bg-well"
          title={`Switches above the limit after at least ${RULES.switchAfterTrades} trades.`}
        >
          {failure.pct !== null && (
            <div
              className={`h-full rounded-sm ${failure.pct > failure.limitPct ? 'bg-pink' : 'bg-mint'}`}
              style={{ width: `${failure.pct}%` }}
            />
          )}
          <div
            className="absolute -inset-y-0.5 w-0.5 bg-ink"
            style={{ left: `${failure.limitPct}%` }}
          />
        </div>
        {recentTrades.length ? (
          <ol
            className="flex flex-wrap gap-0.5"
            aria-label={`Last ${RULES.failureWindow} qualifying trades, oldest first`}
          >
            {recentTrades.map((trade) => {
              const label = `${trade.symbol} · ${outcome(trade.pnlUsd)} · ${signed(trade.pnlUsd)} · ${when(trade.closedAt)}`
              return (
                <li
                  key={trade.id}
                  title={label}
                  className={`size-2 rounded-full ${trade.pnlUsd > 0 ? 'bg-mint' : trade.pnlUsd < 0 ? 'bg-pink' : 'bg-soft'}`}
                >
                  <span className="sr-only">{label}</span>
                </li>
              )
            })}
          </ol>
        ) : (
          <p className="text-[13px] text-soft">No qualifying trades yet</p>
        )}
      </div>
      <Stat label="Money ran out">
        {refills === 0 ? 'never' : `${refills} ${refills === 1 ? 'time' : 'times'}`}
      </Stat>
      {refills > 0 && (
        <Stat label="All pools together">
          <span className={tone(total)}>{signed(total)}</span>
        </Stat>
      )}
    </>
  )
}

/** Folds open for a while when the strategy changes, so nothing on the page jumps. */
export function StrategyNews({ desk }: { desk: DeskSnapshot }) {
  const now = useNow()
  const [latest] = desk.switches
  const isNews = hasSwitched(latest, now)
  return (
    <div className={`fold ${isNews ? 'fold-open' : ''}`} role="status">
      <div className="min-h-0 overflow-hidden">
        {latest?.from && (
          <p className="rounded-2xl bg-sky px-4 py-2 text-on-fill" aria-hidden={!isNews}>
            <b>
              {STRATEGY[latest.from]} to {STRATEGY[latest.to]}.
            </b>{' '}
            {latest.reason}
          </p>
        )}
      </div>
    </div>
  )
}

/** Every strategy that was in charge, why it had to go, and what each pool came to. */
export function PoolHistory({ desk }: { desk: DeskSnapshot }) {
  const { pools, switches } = desk
  const ended = pools.filter(({ endedAt }) => endedAt !== null).toReversed()
  return (
    <Panel
      title="Strategy history"
      side={`${pools.length} ${pools.length === 1 ? 'pool' : 'pools'}`}
    >
      {switches.length ? (
        <ol className="min-h-0 overflow-y-auto px-4 pb-4">
          {switches.map((change, index) => {
            const delta = changeDuring(
              change,
              switches[index - 1],
              pools.find((pool) => pool.number === change.pool)?.valueUsd,
            )
            return (
              <li key={change.id} className="border-t border-line py-2">
                <p className="flex items-baseline justify-between gap-3">
                  <b>
                    {change.from ? `${STRATEGY[change.from]} to ` : ''}
                    {STRATEGY[change.to]}
                  </b>
                  <span className="shrink-0 text-[13px] text-soft">
                    {usd(change.poolUsd)}, {when(change.at)}
                  </span>
                </p>
                <p className="text-[13px] text-soft">
                  {change.reason}
                  {change.chosenBy !== 'code' && ` Chosen by ${MODEL[change.chosenBy]}.`}
                </p>
                {delta !== null && (
                  <p className="text-[13px]">
                    Pool {change.pool} during this turn ·{' '}
                    <b className={tone(delta)}>{signed(delta)}</b>
                  </p>
                )}
              </li>
            )
          })}
          {ended.map((pool) => (
            <li key={pool.number} className="border-t border-line py-2">
              <p className="flex items-baseline justify-between gap-3">
                <b>Pool {pool.number} ran empty</b>
                <span className={`shrink-0 ${tone(pool.valueUsd - pool.startUsd)}`}>
                  {signed(pool.valueUsd - pool.startUsd)}
                </span>
              </p>
              <p className="text-[13px] text-soft">
                {pool.byStrategy
                  .map(
                    ({ strategy, trades, won, pnlUsd }) =>
                      `${strategy === 'you' ? 'You' : STRATEGY[strategy]} ${signed(pnlUsd)}, won ${pct((won / trades) * 100, 0).replace('+', '')} of ${trades}`,
                  )
                  .join('. ')}
              </p>
            </li>
          ))}
        </ol>
      ) : (
        <Empty>No strategy has traded the pool yet.</Empty>
      )}
    </Panel>
  )
}
