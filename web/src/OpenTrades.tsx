import { nameOfLaunchpad } from '../../shared/launchpads.ts'
import type { DeskSnapshot, PickedBy, Position, StrategyInfo } from '../../shared/types.ts'
import { CoinIcon } from './CoinIcon.tsx'
import {
  Button,
  Problem,
  STRATEGY,
  big,
  pct,
  post,
  price,
  signed,
  span,
  tone,
  usd,
  useAction,
  useNow,
} from './lib.tsx'

const MINUTE = 60_000
const CHOSEN_BY: Record<PickedBy, string> = {
  rule: "the strategy's rule",
  agents: 'the agents',
  both: 'the rule and the agents',
  user: 'you',
}

/** What a trade is worth now, together with what was already sold. */
const worthOf = ({ tokensRemaining, lastPrice, realizedUsd }: Position) =>
  tokensRemaining * lastPrice + realizedUsd
export const resultOf = (positions: Position[]): number =>
  positions.reduce((total, position) => total + worthOf(position) - position.costUsd, 0)

/** Price moves from the last quote, including a tighter trailing stop once armed. */
export function distances(
  position: Pick<Position, 'entryPrice' | 'lastPrice' | 'peakPrice' | 'takeProfitsHit'>,
  plan: StrategyInfo['exit'] | undefined,
  hardStopPct: number,
) {
  const { entryPrice, lastPrice, peakPrice, takeProfitsHit } = position
  if (!plan || lastPrice <= 0 || entryPrice <= 0) return { stop: 'unknown', target: 'unknown' }
  // Same tolerance as the paper engine at a price boundary.
  const epsilon = 1e-9
  const gain = (price: number) => ((price - entryPrice) / entryPrice) * 100
  const fixed = entryPrice * (1 - Math.min(plan.stopPct, hardStopPct) / 100)
  const trailing =
    plan.trail && gain(peakPrice) + epsilon >= plan.trail.armPct
      ? peakPrice * (1 - plan.trail.trailPct / 100)
      : fixed
  const stopPrice = Math.max(fixed, trailing)
  const next = plan.takeProfits[takeProfitsHit]
  return {
    stop:
      lastPrice <= stopPrice * (1 + epsilon) ? 'reached' : pct((stopPrice / lastPrice - 1) * 100),
    target: next
      ? gain(lastPrice) + epsilon >= next.atPct
        ? 'reached'
        : pct(((entryPrice * (1 + next.atPct / 100)) / lastPrice - 1) * 100)
      : 'none left',
  }
}

/** What similar coins made, as it was known when this one was bought. */
function Expected({ projection }: Pick<Position, 'projection'>) {
  if (!projection)
    return (
      <p className="mt-2 text-[13px] text-soft">
        Expected: not known, too few similar coins were followed when it was bought.
      </p>
    )
  const { targetPct, targetFirstPct, lowPct, middlePct, highPct, basedOn, alike } = projection
  return (
    <p className="mt-2 text-[13px] text-soft">
      Expected:{' '}
      <span className="text-ink">
        {targetFirstPct !== null && `${Math.round(targetFirstPct)}% reached +${targetPct}% first. `}
        {pct(middlePct)} on average, mostly from {pct(lowPct)} to {pct(highPct)}
      </span>
      , from {basedOn} coins {alike}, after costs.
    </p>
  )
}

/** The rules of the strategy in one line each, in the order they come. */
function Plan({ info, stopPct }: { info: StrategyInfo; stopPct: number }) {
  const { takeProfits, trail, maxHoldMinutes } = info.exit
  return (
    <ul className="mt-1 space-y-0.5 text-[13px] text-soft">
      <li>
        Buys: <span className="text-ink">{info.summary}</span>
      </li>
      <li>
        Sells:{' '}
        <span className="text-ink">
          {takeProfits
            .map(({ atPct, sellFraction }) =>
              sellFraction >= 1
                ? `the rest at +${atPct}%`
                : `${Math.round(sellFraction * 100)}% at +${atPct}%`,
            )
            .join(', then ')}
        </span>
      </li>
      <li>
        Stop: <span className="text-ink">everything at −{stopPct}%</span>
        {trail && `, and ${trail.trailPct}% below its best price once it was up ${trail.armPct}%`}
      </li>
      <li>
        At the latest: <span className="text-ink">after {span(maxHoldMinutes * MINUTE)}</span>
      </li>
    </ul>
  )
}

function Held({ position, desk }: { position: Position; desk: DeskSnapshot }) {
  const { run, busy, error } = useAction()
  const now = useNow()
  const info = desk.strategies.find((strategy) => strategy.id === position.strategy)
  // It keeps the plan it was bought with, also when the strategy changed since.
  const plan = position.exitPlan ?? info?.exit
  const { entryPrice, lastPrice, costUsd, tokens, tokensRemaining, peakPrice, openedAt } = position
  const move = (lastPrice / entryPrice - 1) * 100
  const best = (peakPrice / entryPrice - 1) * 100
  const stop = Math.min(plan?.stopPct ?? 10, desk.settings.hardStopPct)
  const next = plan?.takeProfits[position.takeProfitsHit]
  const target = next?.atPct ?? plan?.takeProfits.at(-1)?.atPct ?? 50
  const isTrailing = !!plan?.trail && best >= plan.trail.armPct
  const at = Math.max(0, Math.min(100, ((move + stop) / (target + stop)) * 100))
  const [result, left] = [worthOf(position) - costUsd, (tokensRemaining / tokens) * 100]
  const endsAt = openedAt + (plan?.maxHoldMinutes ?? 0) * MINUTE
  const facts: [string, string][] = [
    ['Paid', `${usd(costUsd)} at ${price(entryPrice)}`],
    ['Worth now', `${usd(costUsd + result)} at ${price(lastPrice)}`],
    ['Still held', `${Math.round(left)}% of the coins`],
    ['Best so far', pct(best)],
    ['Held for', span(now - openedAt)],
    ['Sold at the latest', endsAt > now ? `in ${span(endsAt - now)}` : 'now'],
    ['Next sale', next ? `${Math.round(next.sellFraction * 100)}% at +${next.atPct}%` : 'the rest'],
    [
      'Stop',
      isTrailing && plan.trail
        ? `follows ${plan.trail.trailPct}% below its best price`
        : `−${stop}% at ${price(entryPrice * (1 - stop / 100))}`,
    ],
    [
      'Chosen by',
      position.pickedBy === 'rule' && position.confidence === null
        ? 'the bot, by the rules'
        : CHOSEN_BY[position.pickedBy ?? 'rule'],
    ],
    [
      'Confidence',
      position.confidence === null ? 'not asked' : `${Math.round(position.confidence * 100)}%`,
    ],
    ...(position.entryMcapUsd === undefined
      ? []
      : [['Market cap when bought', big(position.entryMcapUsd)] as [string, string]]),
    ...(position.launchpadId === undefined
      ? []
      : [['Launchpad', nameOfLaunchpad(position.launchpadId)] as [string, string]]),
  ]
  return (
    <li className="border-t border-line px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0">
          <CoinIcon
            icon={position.icon}
            symbol={position.symbol}
            className="mr-2 inline-grid size-6 align-middle"
          />
          <b className="text-base">{position.symbol}</b>{' '}
          <b className="rounded-full bg-violet px-2 text-[13px] text-on-fill">
            {STRATEGY[position.strategy]}
          </b>
          {position.isPractice && <span className="text-[13px] text-soft"> half size</span>}
          {position.fitPct !== undefined && position.pickedBy !== 'user' && (
            <span className="text-[13px] text-soft">, met {position.fitPct}% of the rules</span>
          )}
        </span>
        <b className={`shrink-0 text-lg leading-none ${tone(result)}`}>
          {signed(result)} <span className="text-[13px]">({pct(move)})</span>
        </b>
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
        <span>bought here</span>
        <span>sell at +{target}%</span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[13px]">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-soft">{name}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <Expected {...(position.projection ? { projection: position.projection } : {})} />
      {info && position.strategy !== desk.pool.strategy && <Plan info={info} stopPct={stop} />}
      <Button
        className="pc-only mt-2"
        disabled={busy}
        onClick={() => void run(() => post('desk/close', { id: position.id }))}
      >
        Sell now
      </Button>
      <Problem>{error}</Problem>
    </li>
  )
}

/** What is held right now, what it is worth, and the rules that will sell it. */
export function OpenTrades({ desk }: { desk: DeskSnapshot }) {
  const { positions, pool, strategies, settings } = desk
  const info = strategies.find(({ id }) => id === pool.strategy)
  const inTrades = positions.reduce(
    (total, { tokensRemaining, lastPrice }) => total + tokensRemaining * lastPrice,
    0,
  )
  return (
    <>
      <div className="border-t border-line px-4 py-3">
        <p className="text-[13px] text-soft">Strategy in charge</p>
        <b className="text-base">{STRATEGY[pool.strategy]}</b>
        {info && <Plan info={info} stopPct={Math.min(info.exit.stopPct, settings.hardStopPct)} />}
      </div>
      <p className="border-t border-line px-4 py-2">
        {positions.length ? (
          <>
            Holding <b>{positions.length === 1 ? '1 coin' : `${positions.length} coins`}</b> worth{' '}
            <b>{usd(inTrades)}</b>, and <b>{usd(pool.cashUsd)}</b> in cash. Open result:{' '}
            <b className={tone(resultOf(positions))}>{signed(resultOf(positions))}</b> before costs.
          </>
        ) : (
          <>
            Holding nothing right now. All <b>{usd(pool.cashUsd)}</b> is in cash.
          </>
        )}
      </p>
      <ul>
        {positions.map((position) => (
          <Held key={position.id} position={position} desk={desk} />
        ))}
      </ul>
    </>
  )
}
