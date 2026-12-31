import { useState } from 'react'
import type { DeskSnapshot, StrategyId } from '../../shared/types.ts'
import { Empty, MODEL, Panel, STRATEGY, pct, signed, tone, usd, useNow, when } from './lib.tsx'

/** How long a change of strategy stays in view on its own. */
const NEWS_MS = 30_000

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
export function PoolBar({ desk }: { desk: DeskSnapshot }) {
  const { pool, pools, failure } = desk
  const change = pool.equityUsd - pool.startUsd
  const total = pools.reduce((sum, { valueUsd, startUsd }) => sum + valueUsd - startUsd, 0)
  const refills = pools.length - 1
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-x-8 gap-y-2">
      <div>
        <p className="text-[13px] text-soft">
          Paper pool{refills > 0 && ` ${pool.number}`}, started with {usd(pool.startUsd, 0)}
        </p>
        <p className="flex items-baseline gap-2">
          <b className="text-4xl leading-none font-semibold">{usd(pool.equityUsd)}</b>
          <b className={tone(change)}>{signed(change)}</b>
        </p>
      </div>
      <div>
        <p className="text-[13px] text-soft">Strategy in charge</p>
        <p className="text-2xl leading-tight font-semibold">
          <StrategyName strategy={pool.strategy} />
        </p>
      </div>
      <dl className="flex flex-wrap gap-x-6 text-[13px]">
        <div title={`It is replaced above ${failure.limitPct.toFixed(0)}%, after 10 trades.`}>
          <dt className="text-soft">Failed trades</dt>
          <dd className="font-semibold">
            {failure.pct === null
              ? 'none finished yet'
              : `${failure.pct.toFixed(0)}% of ${failure.trades}, limit ${failure.limitPct.toFixed(0)}%`}
          </dd>
        </div>
        <div>
          <dt className="text-soft">Money ran out</dt>
          <dd className="font-semibold">
            {refills === 0 ? 'never' : `${refills} ${refills === 1 ? 'time' : 'times'}`}
          </dd>
        </div>
        {refills > 0 && (
          <div>
            <dt className="text-soft">All pools together</dt>
            <dd className={`font-semibold ${tone(total)}`}>{signed(total)}</dd>
          </div>
        )}
      </dl>
    </div>
  )
}

/** Folds open for a while when the strategy changes, so nothing on the page jumps. */
export function StrategyNews({ desk }: { desk: DeskSnapshot }) {
  const now = useNow()
  const [latest] = desk.switches
  const isNews = latest !== undefined && latest.from !== null && now - latest.at < NEWS_MS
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
          {switches.map((change) => (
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
            </li>
          ))}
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
