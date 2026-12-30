import { useState } from 'react'
import type { Decision, DeskSnapshot, FeedEvent, Position } from '../../shared/types.ts'
import {
  Button,
  EXIT,
  Empty,
  MODEL,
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
        onSubmit={(e) => {
          e.preventDefault()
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
                onChange={(e) => setAddress(e.target.value)}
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
          {desk.candidates.map(({ candidate: c, score, signals }) => (
            <li key={c.mint} className="border-t border-line">
              <details className="group">
                <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 px-4 py-2 hover:bg-well">
                  <b className="truncate">{c.symbol}</b>
                  <span className={tone(c.m5.priceChangePct ?? 0)}>{pct(c.m5.priceChangePct)}</span>
                  <span className="w-8 text-right text-lg leading-none font-semibold">
                    {Math.round(score.total)}
                  </span>
                  <span className="col-span-3 truncate text-[13px] text-soft">
                    {big(c.mcapUsd)} cap, bundlers {share(c.bundlerPct)}
                    {signals.some((s) => s.enter) &&
                      `, ${signals
                        .filter((s) => s.enter)
                        .map((s) => STRATEGY[s.strategy])
                        .join(' + ')}`}
                  </span>
                </summary>
                <div className="px-4 pb-3 text-[13px]">
                  {score.parts.map((p) => (
                    <div key={p.key} className="mt-1.5">
                      <div className="flex justify-between">
                        <span>{p.label}</span>
                        <span className="text-soft">
                          {p.points.toFixed(1)} of {p.max}
                        </span>
                      </div>
                      <div className="h-1 bg-well">
                        <div
                          className="h-full bg-ink"
                          style={{ width: `${(p.points / p.max) * 100}%` }}
                        />
                      </div>
                      <p className="text-soft">{p.detail}</p>
                    </div>
                  ))}
                  <Button className="mt-3" onClick={() => void study(c.mint)}>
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
              {desk.rejections.slice(0, 60).map((r) => (
                <li key={`${r.mint}${r.at}${r.check}`} className="flex gap-2 py-0.5">
                  <b className="w-20 shrink-0 truncate">{r.symbol}</b>
                  <span className="min-w-0 text-soft">{r.detail}</span>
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
  const d = desk.decisions[0]
  return (
    <Panel title="What the agents think" side={d ? time(d.at) : undefined}>
      {d ? <Verdict d={d} /> : <Empty>Their first judgment appears here.</Empty>}
      {desk.decisions.length > 1 && (
        <ul className="min-h-0 flex-1 overflow-y-auto border-t border-line text-[13px]">
          {desk.decisions.slice(1).map((x) => (
            <li key={x.id} className="flex items-baseline gap-2 px-4 py-1.5">
              <b className="w-20 shrink-0 truncate">{x.symbol}</b>
              <span className="min-w-0 flex-1 text-soft">
                {x.action === 'buy' ? 'Bought' : x.reason}
              </span>
              <span
                className={x.outcome === null ? 'text-soft' : x.outcome ? 'text-up' : 'text-down'}
              >
                {x.outcome === null
                  ? x.resolvedAt
                    ? 'flat'
                    : 'open'
                  : x.outcome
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

function Verdict({ d }: { d: Decision }) {
  return (
    <div className="px-4 pb-3">
      <p className="text-lg leading-snug font-semibold">
        {d.symbol}:{' '}
        {d.action === 'buy'
          ? `bought (${d.strategies.map((s) => STRATEGY[s]).join(', ')})`
          : 'skipped'}
      </p>
      <p className="text-soft">{d.reason}</p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        {(['claude', 'grok'] as const).map((p) => {
          const mine = d.answers.filter((a) => a.provider === p)
          const failed = d.failures.find((f) => f.provider === p)
          return (
            <div key={p} className="min-w-0">
              <h3 className={`font-semibold ${p === 'claude' ? 'text-claude' : 'text-grok'}`}>
                {MODEL[p]}
              </h3>
              {mine.map((a) => (
                <div key={a.seat} className="mt-1">
                  <p>
                    <b className="text-2xl leading-none">{Math.round(a.pUpFirst * 100)}%</b>{' '}
                    <span className="text-[13px] text-soft">to gain 10% first</span>
                  </p>
                  <p className="mt-1 text-[13px]">{a.note}</p>
                  <p className="mt-0.5 text-[13px] text-soft">
                    {a.bestStrategy === 'none'
                      ? 'Would not trade it'
                      : `Suits ${STRATEGY[a.bestStrategy]}`}
                    . {a.seat}, {(a.latencyMs / 1000).toFixed(1)}s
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

function OpenPosition({ p, desk }: { p: Position; desk: DeskSnapshot }) {
  const { run, busy } = useAction()
  const plan = desk.strategies.find((s) => s.id === p.strategy)?.exit
  const move = (p.lastPrice / p.entryPrice - 1) * 100
  const stop = Math.min(plan?.stopPct ?? 10, desk.settings.hardStopPct)
  const target = plan?.takeProfits[p.takeProfitsHit]?.atPct ?? plan?.takeProfits.at(-1)?.atPct ?? 50
  const at = Math.max(0, Math.min(100, ((move + stop) / (target + stop)) * 100))
  return (
    <li className="border-t border-line px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate">
          <b>{p.symbol}</b> <span className="text-soft">{STRATEGY[p.strategy]}</span>
        </span>
        <b className={`text-lg leading-none ${tone(move)}`}>{pct(move)}</b>
      </div>
      <div className="relative mt-2 h-2 rounded-sm bg-well">
        <div
          className="absolute inset-y-0 w-px bg-soft"
          style={{ left: `${(stop / (target + stop)) * 100}%` }}
        />
        <div
          className={`absolute -top-0.5 h-3 w-1.5 -translate-x-1/2 rounded-sm ${move >= 0 ? 'bg-up' : 'bg-down'}`}
          style={{ left: `${at}%` }}
        />
      </div>
      <div className="mt-1 flex justify-between text-[13px] text-soft">
        <span>stop −{stop}%</span>
        <span>
          {usd(p.costUsd)} in at {price(p.entryPrice)}
        </span>
        <span>sell at +{target}%</span>
      </div>
      <Button
        className="mt-2"
        disabled={busy}
        onClick={() => void run(() => post('desk/close', { id: p.id }))}
      >
        Sell now
      </Button>
    </li>
  )
}

export function Trades({ desk }: { desk: DeskSnapshot }) {
  return (
    <Panel title="Paper trades" side="No real money">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!desk.positions.length && !desk.trades.length && <Empty>No trades yet.</Empty>}
        <ul>
          {desk.positions.map((p) => (
            <OpenPosition key={p.id} p={p} desk={desk} />
          ))}
        </ul>
        <ul className="text-[13px]">
          {desk.trades.map((t) => (
            <li
              key={t.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-line px-4 py-1.5"
            >
              <span className="truncate">
                <b>{t.symbol}</b>{' '}
                <span className="text-soft">
                  {STRATEGY[t.strategy]}, {EXIT[t.exitReason]}
                </span>
              </span>
              <span className={tone(t.pnlUsd)}>
                {signed(t.pnlUsd)} ({pct(t.pnlPct)})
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
  risk: 'Limits',
  broker: 'Trades',
  browser: 'Browser',
}
const WHO_TONE: Partial<Record<FeedEvent['who'], string>> = {
  claude: 'text-claude',
  grok: 'text-grok',
}
const LEVEL = { info: '', good: 'text-up', bad: 'text-down', warn: 'text-warn' }

export function Feed({ desk }: { desk: DeskSnapshot }) {
  return (
    <Panel title="Activity">
      {desk.feed.length === 0 && <Empty>Everything the agents do is logged here.</Empty>}
      <ol className="min-h-0 flex-1 overflow-y-auto pb-2 text-[13px]" aria-live="off">
        {desk.feed.map((f) => (
          <li
            key={f.id}
            className="grid grid-cols-[4.75rem_3.75rem_minmax(0,1fr)] gap-x-2 px-4 py-1"
          >
            <time className="text-soft">{time(f.at)}</time>
            <b className={WHO_TONE[f.who] ?? ''}>{WHO[f.who]}</b>
            <span className={LEVEL[f.level]}>{f.text}</span>
          </li>
        ))}
      </ol>
    </Panel>
  )
}
