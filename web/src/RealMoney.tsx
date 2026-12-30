import { useEffect, useState } from 'react'
import type { DeskReport, DeskSnapshot, StrategyId } from '../../shared/types.ts'
import { Button, Problem, STRATEGY, get, post, signed, tone, usd, useAction, when } from './lib.tsx'

const PHRASE = 'TRADE REAL MONEY'
const TEST_PHRASE = 'TEST TRADE'
const FIELD = 'min-h-10 w-full rounded-md border border-line bg-well px-3 text-base'

function Key() {
  const { error, busy, run } = useAction()
  const [secret, setSecret] = useState('')
  return (
    <form
      className="max-w-xl"
      onSubmit={(event) => {
        event.preventDefault()
        void run(() => post('live/connect', { secret })).finally(() => setSecret(''))
      }}
    >
      <label className="block">
        <span className="font-medium">Private key of one Solana account</span>
        <input
          id="wallet-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          className={`${FIELD} mt-1`}
        />
      </label>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-soft">
        <li>
          A key entered here is kept in memory until the app closes. It is never shown or sent.
        </li>
        <li>
          To skip this step, put the key in the <code>.env</code> file. The app then connects the
          wallet at every start, with real money off.
        </li>
        <li>
          Whoever has this key controls everything in the account, so use one with little in it.
        </li>
        <li>Never enter a recovery phrase, here or anywhere else.</li>
      </ul>
      <Button type="submit" look="main" className="mt-3" disabled={busy || !secret}>
        {busy ? 'Connecting' : 'Connect wallet'}
      </Button>
      <Problem>{error}</Problem>
    </form>
  )
}

/** One real buy and sell, to see that the connection works. */
function TestTrade() {
  const { error, busy, run } = useAction()
  const [phrase, setPhrase] = useState('')
  return (
    <form
      className="max-w-2xl"
      onSubmit={(event) => {
        event.preventDefault()
        void run(() => post('live/test', { confirmation: phrase })).finally(() => setPhrase(''))
      }}
    >
      <h3 className="text-lg font-semibold">Make one real test trade</h3>
      <p className="mt-1">
        Buys BONK with 15% of the SOL in this wallet, $5 at most, and sells it again at once. Expect
        to lose about $0.05, mostly a deposit Solana takes for holding a new coin. It can take a
        minute, and shows below with links to both transactions.
      </p>
      <label className="mt-4 block max-w-sm">
        <span className="font-medium">Type {TEST_PHRASE}</span>
        <input
          id="test-phrase"
          autoComplete="off"
          value={phrase}
          onChange={(event) => setPhrase(event.target.value)}
          className={`${FIELD} mt-1`}
        />
      </label>
      <Button type="submit" look="main" className="mt-4" disabled={busy || phrase !== TEST_PHRASE}>
        {busy ? 'Buying and selling' : 'Make the test trade'}
      </Button>
      <Problem>{error}</Problem>
    </form>
  )
}

/** Solana's public record of a swap. */
function Proof({ signature, children }: { signature: string | null; children: string }) {
  if (!signature) return null
  return (
    <a
      href={`https://solscan.io/tx/${signature}`}
      target="_blank"
      rel="noreferrer"
      className="ml-2 underline"
    >
      {children}
    </a>
  )
}

function SwitchOn({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const [report, setReport] = useState<DeskReport | null>(null)
  const [strategy, setStrategy] = useState<StrategyId>('pullback')
  const [tradeUsd, setTradeUsd] = useState('')
  const [maxLossUsd, setMaxLossUsd] = useState('')
  const [phrase, setPhrase] = useState('')
  useEffect(() => {
    void get<DeskReport>('analytics').then(setReport, () => null)
  }, [])
  const stats = report?.strategies.find((entry) => entry.strategy === strategy)
  const sure = stats?.confidenceProfitablePct ?? null
  if (!report?.readiness.ready) {
    const checks = report?.readiness.checks ?? []
    return (
      <section className="max-w-2xl">
        <h3 className="text-lg font-semibold">Real money is locked</h3>
        <p className="mt-1">
          It unlocks once paper trading has proven that a strategy makes money.{' '}
          {checks.length > 0 &&
            `${checks.filter((check) => check.passed).length} of ${checks.length} checks passed.`}
        </p>
        <ul className="mt-3">
          {checks.map((check) => (
            <li key={check.key} className="flex gap-3 border-t border-line py-1.5">
              <b className={`w-14 shrink-0 ${check.passed ? 'text-up' : 'text-soft'}`}>
                {check.passed ? 'Pass' : 'Not yet'}
              </b>
              <span>
                {check.label} <span className="text-soft">{check.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    )
  }
  return (
    <form
      className="max-w-2xl"
      onSubmit={(event) => {
        event.preventDefault()
        const limits = { strategy, tradeUsd: Number(tradeUsd), maxLossUsd: Number(maxLossUsd) }
        void run(() => post('live/enable', { ...limits, confirmation: phrase }))
      }}
    >
      <h3 className="text-lg font-semibold">Turn on real money</h3>
      <p className="mt-1">
        {!stats?.trades
          ? `${STRATEGY[strategy]} has no finished paper trades, so nothing shows it makes money.`
          : `${STRATEGY[strategy]} has ${stats.trades} finished paper trades, ${signed(stats.netPnlUsd)} in total. ${sure === null ? 'That is too few to judge.' : `It is ${sure.toFixed(0)}% certain to be profitable on average.`}`}
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <label>
          <span className="font-medium">Strategy to follow</span>
          <select
            id="live-strategy"
            value={strategy}
            onChange={(event) => setStrategy(event.target.value as StrategyId)}
            className={`${FIELD} mt-1`}
          >
            {desk.strategies.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {STRATEGY[entry.id]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="font-medium">Each trade, in dollars</span>
          <input
            id="live-trade"
            type="number"
            min={1}
            max={100}
            step="any"
            required
            value={tradeUsd}
            onChange={(event) => setTradeUsd(event.target.value)}
            className={`${FIELD} mt-1`}
          />
        </label>
        <label>
          <span className="font-medium">Most to lose in total</span>
          <input
            id="live-loss"
            type="number"
            min={1}
            max={500}
            step="any"
            required
            value={maxLossUsd}
            onChange={(event) => setMaxLossUsd(event.target.value)}
            className={`${FIELD} mt-1`}
          />
        </label>
      </div>
      <label className="mt-4 block max-w-sm">
        <span className="font-medium">Type {PHRASE}</span>
        <input
          id="live-phrase"
          autoComplete="off"
          value={phrase}
          onChange={(event) => setPhrase(event.target.value)}
          className={`${FIELD} mt-1`}
        />
      </label>
      <Button type="submit" look="danger" className="mt-4" disabled={busy || phrase !== PHRASE}>
        Turn on real money
      </Button>
      <Problem>{error}</Problem>
    </form>
  )
}

/** Connecting a wallet, the limits, and everything done with real money. */
export function RealMoney({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const { live } = desk
  return (
    <div className="space-y-8">
      <section>
        <h2 className="text-2xl leading-tight font-semibold">
          {live.enabled ? 'Real money is on' : 'Real money is off'}
        </h2>
        <p className="mt-1 max-w-prose text-soft">
          When on, real swaps on Solana through Jupiter copy one strategy’s paper trades. The agents
          cannot turn it on, raise a limit or see the key. It is off every time the app starts.
        </p>
        {live.problem && (
          <p role="alert" className="mt-3 rounded-2xl bg-pink px-4 py-2 font-semibold text-on-fill">
            {live.problem}
          </p>
        )}
      </section>
      {live.address === null ? (
        <Key />
      ) : (
        <section>
          <p className="break-all">
            <b>Wallet</b> {live.address}
          </p>
          <p>
            <b>Balance</b>{' '}
            {live.balanceSol === null ? 'unknown' : `${live.balanceSol.toFixed(4)} SOL`}
          </p>
          {live.limits && (
            <p>
              <b>Limits</b> {STRATEGY[live.limits.strategy]}, {usd(live.limits.tradeUsd)} a trade,
              at most {usd(live.limits.maxLossUsd)} lost in total
            </p>
          )}
          <p>
            <b>Result so far</b>{' '}
            <span className={tone(live.resultUsd)}>{signed(live.resultUsd)}</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {live.enabled && (
              <Button
                look="main"
                disabled={busy}
                onClick={() => void run(() => post('live/disable'))}
              >
                Turn off real money
              </Button>
            )}
            {live.holdings.length > 0 && (
              <Button
                look="danger"
                disabled={busy}
                onClick={() => void run(() => post('live/sell'))}
              >
                Sell every real coin now
              </Button>
            )}
            {!live.enabled && !live.holdings.length && (
              <Button disabled={busy} onClick={() => void run(() => post('live/disconnect'))}>
                Forget this wallet
              </Button>
            )}
          </div>
          <Problem>{error}</Problem>
        </section>
      )}
      {live.address !== null && !live.enabled && !live.holdings.length && <TestTrade />}
      {live.address !== null && !live.enabled && <SwitchOn desk={desk} />}
      {live.holdings.length + live.trades.length > 0 && (
        <section>
          <h3 className="text-lg font-semibold">Real trades</h3>
          <ul className="mt-2">
            {live.holdings.map((held) => (
              <li
                key={held.positionId}
                className="flex justify-between border-t border-line py-1.5"
              >
                <b>{held.symbol}</b>
                <span>holding, {usd(held.costUsd)} paid</span>
              </li>
            ))}
            {live.trades.map((trade) => (
              <li
                key={`${trade.mint}${trade.closedAt}`}
                className="flex justify-between gap-3 border-t border-line py-1.5"
              >
                <span>
                  <b>{trade.symbol}</b> <span className="text-soft">{when(trade.closedAt)}</span>
                  <Proof signature={trade.buySignature}>Buy</Proof>
                  <Proof signature={trade.signature}>Sell</Proof>
                </span>
                <span className={tone(trade.resultUsd)}>{signed(trade.resultUsd)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
