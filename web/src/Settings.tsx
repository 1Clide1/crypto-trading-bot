import { LocalModels } from './LocalModels.tsx'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  DeskSnapshot,
  ProviderUsage,
  SearchSettings,
  Settings as Values,
  SignIn,
} from '../../shared/types.ts'
import { describePlan, playbook } from '../../shared/playbook.ts'
import { Analytics } from './Analytics.tsx'
import { Launchpads } from './Launchpads.tsx'
import { RealMoney } from './RealMoney.tsx'
import { Wallets } from './Wallets.tsx'
import { Button, MODEL, Problem, STRATEGY, post, useAction } from './lib.tsx'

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

function SignInCard({ usage, signIn }: { usage: ProviderUsage; signIn: SignIn }) {
  const { error, busy, run } = useAction()
  const { provider, configured } = usage
  const name = MODEL[provider]
  const { waiting, url, check } = signIn
  const status = !configured
    ? waiting
      ? 'Waiting for you to approve it in your browser.'
      : `Not connected. ${usage.lastError ?? ''}`
    : check === 'testing'
      ? 'Signed in. Asking a test question.'
      : check === null
        ? 'Signed in.'
        : check.ok
          ? `Working. ${check.detail}`
          : `Signed in, but the test question failed. ${check.detail}`
  const working = configured && check !== null && check !== 'testing' && check.ok
  return (
    <section>
      <h3 className="text-lg font-semibold">{name}</h3>
      <p className={working ? 'text-up' : 'text-soft'}>{status}</p>
      <p className="text-soft">
        Today: {usage.calls} questions, {usage.tokens.toLocaleString()} tokens
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {configured ? (
          <Button
            disabled={busy || check === 'testing'}
            onClick={() => void run(() => post('models/test', { provider }))}
          >
            Test {name}
          </Button>
        ) : (
          <Button
            look="main"
            disabled={busy || waiting}
            onClick={() => void run(() => post('models/sign-in', { provider }))}
          >
            {waiting ? 'Waiting for approval' : `Sign in to ${name}`}
          </Button>
        )}
      </div>
      {waiting && url && (
        <p className="mt-2 text-[13px]">
          Nothing opened?{' '}
          <a href={url} target="_blank" rel="noreferrer" className="underline">
            Open the sign-in page
          </a>{' '}
          or{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void navigator.clipboard.writeText(url)}
          >
            copy the link
          </button>{' '}
          and paste it into a browser where you are already signed in.
        </p>
      )}
      <Problem>{error ?? signIn.error}</Problem>
    </section>
  )
}

function Models({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const save = (changes: Partial<Values>) => void run(() => post('settings', changes))
  const tight = desk.usage.filter((usage) => usage.sustainableSeats !== null)
  return (
    <div className="space-y-8">
      <section>
        <h2 className="text-xl font-semibold">Cloud models</h2>
        <p className="mb-3 max-w-prose text-soft">
          The strongest ones. They run at Anthropic and Cursor and use the limits of your plan.
        </p>
        <div className="grid gap-6 sm:grid-cols-2">
          {desk.usage
            .filter(({ provider }) => provider !== 'local')
            .map((usage) => (
              <SignInCard
                key={usage.provider}
                usage={usage}
                signIn={desk.signIns[usage.provider]}
              />
            ))}
        </div>
      </section>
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
        {tight.map((usage) => (
          <p key={usage.provider} className="mt-1">
            At the current pace, {MODEL[usage.provider]} can keep {usage.sustainableSeats} running
            until it resets.
          </p>
        ))}
      </div>
      <Choice
        name="claude-judge-model"
        legend="Claude model for judging coins and strategies"
        value={desk.settings.claudeJudgeModel}
        options={[
          { value: 'haiku', label: 'Haiku (least usage)' },
          { value: 'sonnet', label: 'Sonnet (stronger)' },
          { value: 'opus', label: 'Opus (most usage)' },
        ]}
        onPick={(claudeJudgeModel) => save({ claudeJudgeModel })}
      />
      <Choice
        name="claude-model"
        legend="Claude model for simple work: the screen and the feed"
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
                {MODEL[step.provider]}: {step.text}.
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
            <b>{MODEL[tuning.provider]}:</b> {tuning.reason}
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

function Trading({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const [sure, setSure] = useState(false)
  return (
    <div className="space-y-8">
      <AgentPilot desk={desk} />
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
          kept.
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
] as const
export type Tab = (typeof TABS)[number]

export function Settings(props: {
  desk: DeskSnapshot
  theme: string
  tab: Tab
  onTab: (tab: Tab) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  const body: Record<Tab, ReactNode> = {
    Analytics: <Analytics desk={props.desk} theme={props.theme} />,
    Playbook: <Playbook desk={props.desk} />,
    Launchpads: <Launchpads desk={props.desk} />,
    Wallets: <Wallets desk={props.desk} />,
    Trading: <Trading desk={props.desk} />,
    'Agents and usage': <Models desk={props.desk} />,
    'Real money': <RealMoney desk={props.desk} />,
  }
  return (
    <dialog
      ref={ref}
      onClose={props.onClose}
      aria-label="Settings"
      className="glass-solid m-auto h-[min(92dvh,900px)] w-[min(96vw,1080px)] max-w-none rounded-2xl p-0 text-ink backdrop:bg-black/50 open:flex open:flex-col"
    >
      <header className="flex flex-wrap items-center gap-1 border-b border-line px-4 py-2">
        <div role="tablist" className="flex flex-1 flex-wrap gap-1">
          {TABS.map((tabName) => (
            <button
              key={tabName}
              type="button"
              role="tab"
              aria-selected={tabName === props.tab}
              onClick={() => props.onTab(tabName)}
              className={`min-h-10 rounded-md px-3 font-medium ${tabName === props.tab ? 'bg-violet text-on-fill' : 'text-soft hover:bg-well'}`}
            >
              {tabName}
            </button>
          ))}
        </div>
        <Button onClick={() => ref.current?.close()}>Close</Button>
      </header>
      <div
        role="tabpanel"
        aria-label={props.tab}
        className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6"
      >
        {body[props.tab]}
      </div>
    </dialog>
  )
}
