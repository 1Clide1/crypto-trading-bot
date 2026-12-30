import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { DeskSnapshot, Settings as Values } from '../../shared/types.ts'
import { Analytics } from './Analytics.tsx'
import { Button, MODEL, Problem, STRATEGY, post, useAction } from './lib.tsx'

type NumberKey = { [K in keyof Values]: Values[K] extends number ? K : never }[keyof Values]
interface Field {
  key: NumberKey
  label: string
  unit: string
  help?: string
}

const TRADING: Field[] = [
  {
    key: 'bankPerStrategyUsd',
    label: 'Paper money per strategy',
    unit: '$',
    help: 'Used after you clear results.',
  },
  { key: 'riskPerTradePct', label: 'Most to lose on one trade', unit: '% of balance' },
  { key: 'maxPositionPct', label: 'Largest single buy', unit: '% of balance' },
  {
    key: 'hardStopPct',
    label: 'Always sell at a loss of',
    unit: '%',
    help: 'At most 10. A sudden drop can still fill lower.',
  },
  { key: 'dailyLossLimitPct', label: 'Stop for the day after losing', unit: '%' },
  {
    key: 'minMcapUsd',
    label: 'Smallest market cap',
    unit: '$',
    help: 'Most new Pulse coins are far below $1M.',
  },
  { key: 'maxMcapUsd', label: 'Largest market cap', unit: '$' },
  { key: 'minLiquidityUsd', label: 'Smallest liquidity', unit: '$' },
  { key: 'maxBundlerPct', label: 'Highest bundler share', unit: '%' },
  { key: 'maxTopHoldersPct', label: 'Highest top-10 holder share', unit: '%' },
  { key: 'minScore', label: 'Lowest score to consider', unit: 'of 100' },
  { key: 'scanSeconds', label: 'Look for coins every', unit: 'seconds' },
  { key: 'feePct', label: 'Assumed fee each way', unit: '%' },
  { key: 'fixedFeeUsd', label: 'Assumed network cost each way', unit: '$' },
]
const USAGE: Field[] = [
  { key: 'usageWarnPct', label: 'Warn me at', unit: '% used' },
  { key: 'usageStopPct', label: 'Stop using a model at', unit: '% used' },
  {
    key: 'grokDailyTokenBudget',
    label: 'Grok daily budget',
    unit: 'tokens',
    help: 'Cursor does not report how much of your plan is left, so the Grok bar measures this budget.',
  },
]

function Numbers({ fields, desk }: { fields: Field[]; desk: DeskSnapshot }) {
  const [draft, setDraft] = useState<Partial<Record<NumberKey, string>>>({})
  const [saved, setSaved] = useState(false)
  const { error, busy, run } = useAction()
  const changed = Object.keys(draft).length > 0
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const values = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, Number(v)]))
        void run(() => post('settings', values)).then((ok) => {
          if (!ok) return
          setDraft({})
          setSaved(true)
        })
      }}
    >
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {fields.map((f) => (
          <label key={f.key} className="block">
            <span className="font-medium">{f.label}</span>
            <span className="mt-1 flex items-center gap-2">
              <input
                id={f.key}
                type="number"
                step="any"
                required
                className="min-h-10 w-36 rounded-md border border-line bg-well px-2 text-base"
                value={draft[f.key] ?? desk.settings[f.key]}
                onChange={(e) => {
                  setSaved(false)
                  setDraft({ ...draft, [f.key]: e.target.value })
                }}
              />
              <span className="text-soft">{f.unit}</span>
            </span>
            {f.help && <span className="mt-1 block text-[13px] text-soft">{f.help}</span>}
          </label>
        ))}
      </div>
      <div className="mt-5 flex items-center gap-3">
        <Button type="submit" look="main" disabled={!changed || busy}>
          Save changes
        </Button>
        {saved && !changed && <span className="text-up">Saved</span>}
        <Problem>{error}</Problem>
      </div>
    </form>
  )
}

function Choice<T extends string | number>(p: {
  name: string
  legend: string
  value: T
  options: { value: T; label: string }[]
  onPick: (v: T) => void
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 font-medium">{p.legend}</legend>
      <div className="flex flex-wrap gap-2">
        {p.options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-line px-3 has-checked:border-ink has-checked:font-semibold"
          >
            <input
              type="radio"
              name={p.name}
              className="accent-ink"
              checked={p.value === o.value}
              onChange={() => p.onPick(o.value)}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Models({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const grok = desk.usage.find((u) => u.provider === 'grok')
  const save = (v: Partial<Values>) => void run(() => post('settings', v))
  const tight = desk.usage.filter((u) => u.sustainableSeats !== null)
  return (
    <div className="space-y-8">
      <div className="grid gap-6 sm:grid-cols-2">
        {desk.usage.map((u) => (
          <div key={u.provider}>
            <h3 className="text-lg font-semibold">{MODEL[u.provider]}</h3>
            <p className="text-soft">
              {u.configured
                ? `Connected through your ${u.via}.`
                : (u.lastError ?? 'Not connected.')}
            </p>
            <p className="text-soft">
              Today: {u.calls} questions, {u.tokens.toLocaleString()} tokens
              {u.lastLatencyMs !== null && `, last answer ${(u.lastLatencyMs / 1000).toFixed(1)}s`}
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {!grok?.configured && (
          <Button
            look="main"
            disabled={busy}
            onClick={() => void run(() => post('models/grok-sign-in'))}
          >
            {busy ? 'Waiting for Cursor sign-in' : 'Connect Grok with Cursor'}
          </Button>
        )}
        <Button disabled={busy} onClick={() => void run(() => post('models/refresh'))}>
          Check connections
        </Button>
      </div>
      <Problem>{error}</Problem>
      <div>
        <Choice
          name="seats"
          legend="Agents per model"
          value={desk.settings.agentsPerProvider}
          options={[0, 1, 2, 3].map((n) => ({
            value: n,
            label: n === 0 ? 'Automatic (recommended)' : String(n),
          }))}
          onPick={(agentsPerProvider) => save({ agentsPerProvider })}
        />
        <p className="mt-2 max-w-prose text-soft">
          Automatic starts with one Claude and one Grok per coin, up to three coins at once. Four
          more agents join a coin only when the two disagree or the call is close, so at most 18 run
          at the same time. Always using more tends to repeat one opinion and multiply usage.
        </p>
        {tight.map((u) => (
          <p key={u.provider} className="mt-1">
            At the current pace, {MODEL[u.provider]} can keep {u.sustainableSeats} running until it
            resets.
          </p>
        ))}
      </div>
      <Choice
        name="claude-model"
        legend="Claude model"
        value={desk.settings.claudeModel}
        options={[
          { value: 'haiku', label: 'Haiku (fastest)' },
          { value: 'sonnet', label: 'Sonnet' },
          { value: 'opus', label: 'Opus (most usage)' },
        ]}
        onPick={(claudeModel) => save({ claudeModel })}
      />
      <Numbers fields={USAGE} desk={desk} />
    </div>
  )
}

function Trading({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const [sure, setSure] = useState(false)
  return (
    <div className="space-y-8">
      <Choice
        name="source"
        legend="Find coins from"
        value={desk.settings.coinSource}
        options={[
          { value: 'both', label: 'Axiom Pulse and trending' },
          { value: 'pulse', label: 'Axiom Pulse only' },
          { value: 'trending', label: 'Trending only' },
        ]}
        onPick={(coinSource) => void run(() => post('settings', { coinSource }))}
      />
      <Numbers fields={TRADING} desk={desk} />
      <div>
        <h3 className="text-lg font-semibold">Strategies being tested</h3>
        <ul className="mt-2 space-y-3">
          {desk.strategies.map((s) => (
            <li key={s.id}>
              <b>{STRATEGY[s.id]}.</b> {s.summary}
              <span className="block text-soft">
                Sells at −{Math.min(s.exit.stopPct, desk.settings.hardStopPct)}%, takes profit at{' '}
                {s.exit.takeProfits.map((t) => `+${t.atPct}%`).join(' and ')}, holds up to{' '}
                {s.exit.maxHoldMinutes} minutes.
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="text-lg font-semibold">Clear paper results</h3>
        <p className="max-w-prose text-soft">
          Deletes every paper trade, judgment and balance. This cannot be undone.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            look="danger"
            disabled={busy}
            onClick={() => {
              if (sure) void run(() => post('desk/reset'))
              setSure(!sure)
            }}
          >
            {sure ? 'Yes, delete all results' : 'Clear results'}
          </Button>
          {sure && <Button onClick={() => setSure(false)}>Keep them</Button>}
        </div>
        <Problem>{error}</Problem>
      </div>
    </div>
  )
}

const TABS = ['Analytics', 'Trading', 'Agents and usage'] as const
export type Tab = (typeof TABS)[number]

export function Settings(p: {
  desk: DeskSnapshot
  theme: string
  tab: Tab
  onTab: (t: Tab) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  const body: Record<Tab, ReactNode> = {
    Analytics: <Analytics desk={p.desk} theme={p.theme} />,
    Trading: <Trading desk={p.desk} />,
    'Agents and usage': <Models desk={p.desk} />,
  }
  return (
    <dialog
      ref={ref}
      onClose={p.onClose}
      aria-label="Settings"
      className="m-auto h-[min(92dvh,900px)] w-[min(96vw,1080px)] max-w-none rounded-xl bg-panel p-0 text-ink backdrop:bg-black/50 open:flex open:flex-col"
    >
      <header className="flex flex-wrap items-center gap-1 border-b border-line px-4 py-2">
        <div role="tablist" className="flex flex-1 flex-wrap gap-1">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={t === p.tab}
              onClick={() => p.onTab(t)}
              className={`min-h-10 rounded-md px-3 font-medium ${t === p.tab ? 'bg-ink text-panel' : 'text-soft hover:bg-well'}`}
            >
              {t}
            </button>
          ))}
        </div>
        <Button onClick={() => ref.current?.close()}>Close</Button>
      </header>
      <div role="tabpanel" aria-label={p.tab} className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
        {body[p.tab]}
      </div>
    </dialog>
  )
}
