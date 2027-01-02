import { LocalModels } from './LocalModels.tsx'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { DeskSnapshot, SearchSettings, Settings as Values } from '../../shared/types.ts'
import { describePlan, playbook } from '../../shared/playbook.ts'
import { Analytics, TraderResults } from './Analytics.tsx'
import { CloudModels } from './CloudModels.tsx'
import { Launchpads } from './Launchpads.tsx'
import { Phone } from './Phone.tsx'
import { RealMoney } from './RealMoney.tsx'
import { SystemCheck } from './SystemCheck.tsx'
import { Wallets } from './Wallets.tsx'
import { Button, Problem, STRATEGY, nameOf, post, useAction } from './lib.tsx'

type NumberKey = { [Key in keyof Values]: Values[Key] extends number ? Key : never }[keyof Values]
interface Field {
  key: NumberKey
  label: string
  unit: string
  help?: string
}

const TRADING: Field[] = [
  {
    key: 'poolStartUsd',
    label: 'A new pool starts with',
    unit: '$',
    help: 'Used when the pool runs empty or you start again.',
  },
  { key: 'riskPerTradePct', label: 'Most to lose on one trade', unit: '% of the pool' },
  { key: 'maxCoinPct', label: 'Most in one coin', unit: '% of the pool' },
  { key: 'maxOpenCoins', label: 'Most coins at once', unit: 'coins' },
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
    help: 'Most new coins are far below $1M.',
  },
  { key: 'maxMcapUsd', label: 'Largest market cap', unit: '$' },
  { key: 'minLiquidityUsd', label: 'Smallest liquidity', unit: '$' },
  { key: 'maxTopHoldersPct', label: 'Highest top-10 holder share', unit: '%' },
  {
    key: 'maxBundledPct',
    label: 'Most held by linked wallets',
    unit: '%',
    help: 'Wallets that sent the coin to each other, as on a bubble map.',
  },
  { key: 'minScore', label: 'Lowest score to consider', unit: 'of 100' },
  { key: 'pilotSeconds', label: 'Agents steer every', unit: 'seconds' },
  { key: 'scanSeconds', label: 'Look for coins every', unit: 'seconds' },
  { key: 'feePct', label: 'Fee when there is no live quote', unit: '%' },
  { key: 'fixedFeeUsd', label: 'Network cost when there is no live quote', unit: '$' },
]
const USAGE: Field[] = [
  { key: 'usageWarnPct', label: 'Warn me at', unit: '% used' },
  { key: 'usageStopPct', label: 'Stop using a model at', unit: '% used' },
]

function Numbers({ fields, desk }: { fields: Field[]; desk: DeskSnapshot }) {
  const [draft, setDraft] = useState<Partial<Record<NumberKey, string>>>({})
  const [saved, setSaved] = useState(false)
  const { error, busy, run } = useAction()
  const changed = Object.keys(draft).length > 0
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        const values = Object.fromEntries(
          Object.entries(draft).map(([key, typed]) => [key, Number(typed)]),
        )
        void run(() => post('settings', values)).then((ok) => {
          if (!ok) return
          setDraft({})
          setSaved(true)
        })
      }}
    >
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {fields.map((field) => (
          <label key={field.key} className="block">
            <span className="font-medium">{field.label}</span>
            <span className="mt-1 flex items-center gap-2">
              <input
                id={field.key}
                type="number"
                step="any"
                required
                className="min-h-10 w-36 rounded-md border border-line bg-well px-2 text-base"
                value={draft[field.key] ?? desk.settings[field.key]}
                onChange={(event) => {
                  setSaved(false)
                  setDraft({ ...draft, [field.key]: event.target.value })
                }}
              />
              <span className="text-soft">{field.unit}</span>
            </span>
            {field.help && <span className="mt-1 block text-[13px] text-soft">{field.help}</span>}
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

const SLIPPAGE = { least: 0.1, most: 3, recommended: 2 }
/** Saved when the handle is let go, so that dragging does not save every step on the way. */
function Slippage({ desk }: { desk: DeskSnapshot }) {
  const { error, run } = useAction()
  const saved = desk.settings.maxSlippagePct
  const [draft, setDraft] = useState<number | null>(null)
  const value = draft ?? saved
  const save = () => {
    if (draft === null || draft === saved) return setDraft(null)
    void run(() => post('settings', { maxSlippagePct: draft })).then(() => setDraft(null))
  }
  const place = (at: number) => ((at - SLIPPAGE.least) / (SLIPPAGE.most - SLIPPAGE.least)) * 100
  const isHigh = value > SLIPPAGE.recommended
  return (
    <div className="mb-6 max-w-xl">
      <label htmlFor="slippage" className="flex items-baseline justify-between gap-3 font-medium">
        Most slippage
        <b className={`text-xl leading-none ${isHigh ? 'text-down' : 'text-up'}`}>
          {value.toFixed(1)}%
        </b>
      </label>
      <input
        id="slippage"
        type="range"
        min={SLIPPAGE.least}
        max={SLIPPAGE.most}
        step={0.1}
        value={value}
        aria-describedby="slippage-help"
        className="mt-2 h-8 w-full accent-violet"
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={save}
        onKeyUp={save}
        onBlur={save}
      />
      <div className="relative h-5 text-[13px] text-soft">
        <span className="absolute left-0">{SLIPPAGE.least}% exact</span>
        <span
          className="absolute -translate-x-1/2"
          style={{ left: `${place(SLIPPAGE.recommended)}%` }}
        >
          {SLIPPAGE.recommended}% or lower is best
        </span>
        <span className="absolute right-0">{SLIPPAGE.most}%</span>
      </div>
      <p id="slippage-help" className="mt-2 text-[13px] text-soft">
        How much worse than the price you or the agents decided on a trade may be. Lower is more
        exact, but more buys are refused while a price moves fast. It counts for buying and for
        taking a profit. A stop always goes through, because a late sale costs more than a poor
        price.
      </p>
      {isHigh && (
        <p className="mt-1 text-[13px] text-down">
          That is more than recommended. You may pay clearly more than the price you saw.
        </p>
      )}
      <Problem>{error}</Problem>
    </div>
  )
}

function Choice<Value extends string | number>(props: {
  name: string
  legend: string
  value: Value
  options: { value: Value; label: string }[]
  onPick: (value: Value) => void
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 font-medium">{props.legend}</legend>
      <div className="flex flex-wrap gap-2">
        {props.options.map((option) => (
          <label
            key={option.value}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-line px-3 has-checked:border-ink has-checked:font-semibold"
          >
            <input
              type="radio"
              name={props.name}
              className="accent-violet"
              checked={props.value === option.value}
              onChange={() => props.onPick(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Models({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const save = (changes: Partial<Values>) => void run(() => post('settings', changes))
  return (
    <div className="space-y-8">
      <CloudModels desk={desk} />
      <LocalModels desk={desk} />
      <label className="flex min-h-10 cursor-pointer items-center gap-3">
        <input
          id="auto-start"
          type="checkbox"
          className="size-5 accent-violet"
          checked={desk.settings.autoStart}
          disabled={busy}
          onChange={(event) => save({ autoStart: event.target.checked })}
        />
        Start the agents by themselves once a model is signed in
      </label>
      <Problem>{error}</Problem>
      <div>
        <Choice
          name="seats"
          legend="Agents per model"
          value={desk.settings.agentsPerProvider}
          options={[0, 1, 2, 3].map((count) => ({
            value: count,
            label: count === 0 ? 'Automatic (recommended)' : String(count),
          }))}
          onPick={(agentsPerProvider) => save({ agentsPerProvider })}
        />
        <p className="mt-2 max-w-prose text-soft">
          Automatic starts with one Claude and one Grok per coin, up to three coins at once. Two
          more Claude agents join a coin only when the call is close, so at most 12 run at the same
          time. Always using more tends to repeat one opinion and multiply usage.
        </p>
      </div>
      <Numbers fields={USAGE} desk={desk} />
      <div>
        <Button onClick={() => save({ hasSeenGuide: false })}>Show the tour again</Button>
        <p className="mt-1 text-soft">The agents go on working while you look around.</p>
      </div>
    </div>
  )
}

const FILTER_NAMES: Record<keyof SearchSettings, string> = {
  minMcapUsd: 'Smallest market cap',
  maxMcapUsd: 'Largest market cap',
  minLiquidityUsd: 'Smallest liquidity',
  maxTopHoldersPct: 'Highest top-10 holder share',
  maxBundledPct: 'Most held by linked wallets',
  minScore: 'Lowest score',
  scanSeconds: 'Seconds between looks',
}

function AgentPilot({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  return (
    <section>
      <label className="flex min-h-10 cursor-pointer items-center gap-3 font-medium">
        <input
          id="agent-pilot"
          type="checkbox"
          className="size-5 accent-violet"
          checked={desk.settings.agentPilot}
          disabled={busy}
          onChange={(event) =>
            void run(() => post('settings', { agentPilot: event.target.checked }))
          }
        />
        Let the agents work the screen
      </label>
      <p className="max-w-prose text-soft">
        They choose what the feed puts first, scroll, open coins, and ask to buy or sell with paper
        money.
      </p>
      {desk.pilotSteps.length > 0 && (
        <ol className="mt-3 max-h-64 space-y-1 overflow-y-auto rounded-2xl bg-well p-4 text-[13px]">
          {desk.pilotSteps.map((step) => (
            <li key={step.at}>
              <b>
                {nameOf(step.provider, desk)}: {step.text}.
              </b>{' '}
              {step.reason} <span className="text-soft">{step.result}.</span>
            </li>
          ))}
        </ol>
      )}
      <Problem>{error}</Problem>
    </section>
  )
}

function Playbook({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  return (
    <div className="space-y-6">
      <p className="max-w-prose text-soft">
        The agents get these rules with every decision. The code enforces the limits, so an agent
        cannot break them. The numbers follow your settings.
      </p>
      {playbook(desk.settings).map(({ title, rules }) => (
        <section key={title}>
          <h3 className="text-lg font-semibold">{title}</h3>
          <ul className="mt-1 max-w-prose list-disc space-y-1.5 pl-5">
            {rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </section>
      ))}
      <section>
        <label className="flex min-h-10 cursor-pointer items-center gap-3 font-medium">
          <input
            id="practice-buys"
            type="checkbox"
            className="size-5 accent-violet"
            checked={desk.settings.practiceBuys}
            disabled={busy}
            onChange={(event) =>
              void run(() => post('settings', { practiceBuys: event.target.checked }))
            }
          />
          Let strategies that are not proven buy at a lower bar, to learn from
        </label>
        <Problem>{error}</Problem>
      </section>
    </div>
  )
}

function AgentTuning({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const { tuning, settings } = desk
  const changes = Object.entries(tuning?.changes ?? {}) as [keyof SearchSettings, number][]
  return (
    <section>
      <label className="flex min-h-10 cursor-pointer items-center gap-3 font-medium">
        <input
          id="agent-tuning"
          type="checkbox"
          className="size-5 accent-violet"
          checked={settings.agentTuning}
          disabled={busy}
          onChange={(event) =>
            void run(() => post('settings', { agentTuning: event.target.checked }))
          }
        />
        Let the agents change the feed and its filters
      </label>
      <p className="max-w-prose text-soft">
        They choose which traits and launchpad come first, and review it every 10 minutes. They can
        be stricter than you about safety, never looser, and cannot change stops, trade sizes, loss
        limits or confidence.
      </p>
      {tuning && (
        <div className="mt-3 rounded-2xl bg-well p-4">
          <p>
            <b>{nameOf(tuning.provider, desk)}:</b> {tuning.reason}
          </p>
          <ul className="mt-2">
            <li>
              Looking for <b>{describePlan(tuning)}</b>
            </li>
            {changes.map(([key, value]) => (
              <li key={key}>
                {FILTER_NAMES[key]}: {settings[key].toLocaleString()} →{' '}
                <b>{value.toLocaleString()}</b>
              </li>
            ))}
          </ul>
          <Button
            className="mt-3"
            disabled={busy}
            onClick={() => void run(() => post('desk/reset-tuning'))}
          >
            Go back to my settings
          </Button>
        </div>
      )}
      <Problem>{error}</Problem>
    </section>
  )
}

export function TraderChoice({
  trader,
  traders,
}: {
  trader: Values['trader']
  traders: DeskSnapshot['traders']
}) {
  const { busy, error, run } = useAction()
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <fieldset className="min-w-0 space-y-2" disabled={busy}>
        <legend className="mb-2 text-lg font-semibold">Who buys and sells</legend>
        {(['bot', 'ai'] as const).map((choice) => (
          <label
            key={choice}
            className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 has-checked:bg-well"
          >
            <input
              className="mt-1 size-5 shrink-0 accent-violet"
              type="radio"
              name="trader"
              value={choice}
              checked={trader === choice}
              onChange={() => void run(() => post('settings', { trader: choice }))}
            />
            <span>
              <b>{choice === 'bot' ? 'AI chooses, the bot trades' : 'AI decides every trade'}</b>
              <span className="block text-sm text-soft">
                {choice === 'bot'
                  ? 'The AI looks for good coins and chooses the strategy. The bot buys and sells them exactly at its rules, targets and stop. Needs less usage.'
                  : 'The AI is asked about each coin before it is bought, and may sell early. Needs more usage.'}
              </span>
            </span>
          </label>
        ))}
        <Problem>{error}</Problem>
      </fieldset>
      <div className="min-w-0 rounded-xl bg-well p-4">
        <TraderResults traders={traders} />
      </div>
    </div>
  )
}

function Trading({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const [sure, setSure] = useState(false)
  return (
    <div className="space-y-8">
      <TraderChoice trader={desk.settings.trader} traders={desk.traders} />
      {desk.settings.trader === 'ai' && <AgentPilot desk={desk} />}
      <AgentTuning desk={desk} />
      <Slippage desk={desk} />
      <Numbers fields={TRADING} desk={desk} />
      <div>
        <h3 className="text-lg font-semibold">Strategies being tested</h3>
        <ul className="mt-2 space-y-3">
          {desk.strategies.map((strategy) => (
            <li key={strategy.id}>
              <b>{STRATEGY[strategy.id]}.</b> {strategy.summary}
              <span className="block text-soft">
                Sells at −{Math.min(strategy.exit.stopPct, desk.settings.hardStopPct)}%, takes
                profit at{' '}
                {strategy.exit.takeProfits
                  .map((takeProfit) => `+${takeProfit.atPct}%`)
                  .join(' and ')}
                , holds up to {strategy.exit.maxHoldMinutes} minutes.
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="text-lg font-semibold">Start again</h3>
        <p className="max-w-prose text-soft">
          Ends this pool and starts a new one. Earlier trades and everything the app learned are
          kept.{desk.settings.trialStartedAt !== null && ' The trial that is running ends as well.'}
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
            {sure ? 'Yes, start again' : 'Start again'}
          </Button>
          {sure && <Button onClick={() => setSure(false)}>Cancel</Button>}
        </div>
        <Problem>{error}</Problem>
      </div>
    </div>
  )
}

const TABS = [
  'Analytics',
  'Playbook',
  'Launchpads',
  'Wallets',
  'Trading',
  'Agents and usage',
  'Real money',
  'Phone',
  'System check',
] as const
export type Tab = (typeof TABS)[number]
/** The other pages are for changing things, or show what stays on the computer. */
const PHONE_TABS: readonly Tab[] = ['Analytics']
/** Pages that the tour of the first start shows as a whole. */
const GUIDED: Partial<Record<Tab, string>> = {
  ...{ Launchpads: 'launchpads', Trading: 'trading', 'Real money': 'real-money' },
}

export function Settings(props: {
  desk: DeskSnapshot
  theme: string
  tab: Tab
  onTab: (tab: Tab) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const tabs = props.desk.viewOnly ? PHONE_TABS : TABS
  useEffect(() => ref.current?.showModal(), [])
  useEffect(() => {
    ref.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [props.tab])
  const body: Record<Tab, ReactNode> = {
    Analytics: <Analytics desk={props.desk} theme={props.theme} />,
    Playbook: <Playbook desk={props.desk} />,
    Launchpads: <Launchpads desk={props.desk} />,
    Wallets: <Wallets desk={props.desk} />,
    Trading: <Trading desk={props.desk} />,
    'Agents and usage': <Models desk={props.desk} />,
    'Real money': <RealMoney desk={props.desk} />,
    Phone: <Phone />,
    'System check': <SystemCheck desk={props.desk} />,
  }
  return (
    <dialog
      ref={ref}
      onClose={props.onClose}
      aria-label="Settings"
      className="glass-solid m-auto h-[min(92dvh,900px)] w-[min(96vw,1080px)] max-w-none rounded-2xl p-0 text-ink backdrop:bg-black/50 open:flex open:flex-col"
    >
      <header
        inert={!props.desk.settings.hasSeenGuide}
        className="flex items-center gap-1 border-b border-line px-2 py-2 sm:px-4"
      >
        <div
          role="tablist"
          aria-label="Settings"
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto p-1"
          onKeyDown={(event) => {
            const index = tabs.indexOf(props.tab)
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? tabs.length - 1
                  : event.key === 'ArrowRight'
                    ? (index + 1) % tabs.length
                    : event.key === 'ArrowLeft'
                      ? (index + tabs.length - 1) % tabs.length
                      : null
            if (next === null) return
            event.preventDefault()
            props.onTab(tabs[next]!)
            event.currentTarget.querySelectorAll('button')[next]?.focus()
          }}
        >
          {tabs.map((tabName) => (
            <button
              key={tabName}
              type="button"
              role="tab"
              tabIndex={tabName === props.tab ? 0 : -1}
              aria-controls="settings-page"
              aria-selected={tabName === props.tab}
              onClick={() => props.onTab(tabName)}
              className={`min-h-10 shrink-0 rounded-md px-3 font-medium ${tabName === props.tab ? 'bg-violet text-on-fill' : 'text-soft hover:bg-well'}`}
            >
              {tabName}
            </button>
          ))}
        </div>
        <Button onClick={() => ref.current?.close()}>Close</Button>
      </header>
      <div
        key={props.tab}
        id="settings-page"
        role="tabpanel"
        tabIndex={0}
        inert={!props.desk.settings.hasSeenGuide}
        aria-label={props.tab}
        data-guide={GUIDED[props.tab]}
        className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-6"
      >
        {body[props.tab]}
      </div>
    </dialog>
  )
}
