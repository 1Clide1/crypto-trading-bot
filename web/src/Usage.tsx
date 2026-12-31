import type { LocalCost } from '../../shared/localModels.ts'
import type { DeskSnapshot, ProviderId, ProviderUsage } from '../../shared/types.ts'
import {
  Button,
  MODEL,
  Problem,
  nameOf,
  post,
  span,
  time,
  useAction,
  useNow,
  when,
} from './lib.tsx'

const BAR: Record<ProviderId, string> = {
  claude: 'bg-violet',
  grok: 'bg-sky',
  openai: 'bg-apricot',
  local: 'bg-mint',
}

export function status(
  usage: ProviderUsage,
  now: number,
  warnPct: number,
): { text: string; short: string; tone: string } {
  if (!usage.enabled) return { text: 'Switched off', short: 'Switched off', tone: 'text-soft' }
  if (!usage.configured)
    return {
      text: usage.provider === 'local' ? 'Not ready' : 'Not connected',
      short: 'Not ready',
      tone: 'text-soft',
    }
  if (usage.provider === 'local' && usage.level === 'ok')
    return { text: 'Ready', short: 'Ready', tone: 'text-up' }
  const reset = usage.resetsAt === null ? '' : `, back in ${span(usage.resetsAt - now)}`
  if (usage.level === 'stop' && (usage.usedPct ?? 0) < warnPct)
    return { text: `Not answering${reset}`, short: 'Not answering', tone: 'text-down' }
  if (usage.level === 'stop')
    return { text: `Used up, asleep${reset}`, short: 'Used up', tone: 'text-down' }
  if (usage.projectedStopAt !== null)
    return {
      text: `Runs out in about ${span(usage.projectedStopAt - now)}`,
      short: `Runs out in ${span(usage.projectedStopAt - now)}`,
      tone: 'text-down',
    }
  if (usage.level === 'warn')
    return { text: 'Nearly used up, better stop', short: 'Nearly used up', tone: 'text-down' }
  if (usage.level === 'unknown')
    return { text: 'Known after the first answer', short: 'Signed in', tone: 'text-soft' }
  if ((usage.usedPct ?? 0) >= 75)
    return { text: 'Getting used up', short: 'Getting used up', tone: 'text-soft' }
  return { text: 'Plenty left', short: 'Plenty left', tone: 'text-up' }
}

/** Off: the model is never asked, and its agents leave the screen. */
export function Switch({
  usage: { provider, enabled },
  desk,
  isNameHidden = false,
}: {
  usage: ProviderUsage
  desk: DeskSnapshot
  isNameHidden?: boolean
}) {
  const { error, busy, run } = useAction()
  const { providers } = desk.settings
  return (
    <div>
      <label className="flex cursor-pointer items-center gap-2.5 font-semibold">
        <input
          id={`${isNameHidden ? 'set' : 'use'}-${provider}`}
          aria-label={nameOf(provider, desk)}
          type="checkbox"
          role="switch"
          className="switch"
          checked={enabled}
          disabled={busy}
          onChange={(event) =>
            void run(() =>
              post('settings', { providers: { ...providers, [provider]: event.target.checked } }),
            )
          }
        />
        {!isNameHidden && nameOf(provider, desk)}
      </label>
      <Problem>{error}</Problem>
    </div>
  )
}

function SignIn({ provider, desk }: { provider: ProviderId; desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const { waiting, error: refused } = desk.signIns[provider]
  return (
    <div className="mt-2">
      <Button
        look="main"
        disabled={busy || waiting}
        onClick={() => void run(() => post('models/sign-in', { provider }))}
      >
        {waiting ? 'Waiting for approval' : `Sign in to ${MODEL[provider]}`}
      </Button>
      <Problem>{error ?? refused}</Problem>
    </div>
  )
}

interface MeterProps {
  usage: ProviderUsage
  desk: DeskSnapshot
  stopPct: number
  now: number
}
/** Every limit the provider reports, with its reset. */
export function Limits({ usage, desk, stopPct, now }: MeterProps) {
  return usage.windows.map((window) => (
    <div key={window.label} className="mt-1.5">
      <div
        role="meter"
        aria-label={`${nameOf(usage.provider, desk)}, ${window.label}`}
        aria-valuenow={window.usedPct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="relative h-2.5 overflow-hidden rounded-sm bg-well"
      >
        <div
          className={`h-full ${BAR[usage.provider]}`}
          style={{ width: `${Math.min(100, window.usedPct)}%` }}
        />
        <div className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${stopPct}%` }} />
      </div>
      <div className="mt-0.5 flex flex-wrap justify-between gap-x-3 text-[13px] text-soft">
        <span>
          {window.usedPct.toFixed(window.usedPct < 10 ? 1 : 0)}% of {window.label}
        </span>
        <span>
          resets {when(window.resetsAt)} ({span(window.resetsAt - now)})
        </span>
      </div>
    </div>
  ))
}

function Meter({ usage, desk, stopPct, now }: MeterProps) {
  const condition = status(usage, now, desk.settings.usageWarnPct)
  return (
    <div className="min-w-0 flex-1 basis-64">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <Switch usage={usage} desk={desk} />
        <p className={`text-[13px] ${condition.tone}`}>{condition.text}</p>
      </div>
      {usage.enabled && usage.provider === 'local' && <LocalStatus desk={desk} />}
      {usage.enabled && !usage.configured && usage.provider !== 'local' && (
        <SignIn provider={usage.provider} desk={desk} />
      )}
      {/* Also while it is off here: other work can use up the same plan. */}
      {usage.configured && <Limits usage={usage} desk={desk} stopPct={stopPct} now={now} />}
      {usage.enabled &&
        usage.configured &&
        usage.provider !== 'local' &&
        usage.windows.length === 0 && (
          <div className="mt-1.5">
            <div className="h-2.5 rounded-sm bg-well" />
            <p className="mt-0.5 text-[13px] text-soft">No usage figure yet</p>
          </div>
        )}
      {usage.enabled && usage.configured && usage.provider !== 'local' && (
        <p className="mt-1 text-[13px] text-soft">
          Today: {usage.calls.toLocaleString()} questions, {usage.tokens.toLocaleString()} tokens.
          Counts again from midnight.
          {usage.toldAt !== null && (
            <span
              className="block"
              title="The limits come with each answer of the model. They cannot be looked up in between."
            >
              Limits as of {time(usage.toldAt)}, with its last answer.
            </span>
          )}
        </p>
      )}
    </div>
  )
}

const GROUPS = [
  { name: 'Cloud', hint: 'strongest, uses your limits', isLocal: false },
  { name: 'On this computer', hint: 'as good as the model you choose', isLocal: true },
]

const inGb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1)
function Part({ name, share, text }: { name: string; share: number; text: string }) {
  return (
    <div>
      <div className="flex justify-between gap-2">
        <span>{name}</span>
        <span>{text}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-sm bg-well">
        <div className="h-full bg-mint" style={{ width: `${Math.min(100, share)}%` }} />
      </div>
    </div>
  )
}
/** What the model takes from this computer, which is what it costs. */
function Cost({ cost }: { cost: LocalCost }) {
  const { contextTokens, lastTokens, mostTokens, compressed, questions, resets } = cost
  const { cardBytes, cardTotalBytes, ramBytes, ramTotalBytes, cpuPct, tokensPerSecond } = cost
  return (
    <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1.5">
      <Part
        name="Context"
        share={((lastTokens ?? 0) / contextTokens) * 100}
        text={
          lastTokens === null
            ? 'no question yet'
            : `${lastTokens.toLocaleString()} of ${contextTokens.toLocaleString()}`
        }
      />
      <Part
        name="Graphics memory"
        share={((cardBytes ?? 0) / cardTotalBytes) * 100}
        text={cardBytes === null ? 'unknown' : `${inGb(cardBytes)} of ${inGb(cardTotalBytes)} GB`}
      />
      <Part
        name="RAM"
        share={((ramBytes ?? 0) / ramTotalBytes) * 100}
        text={ramBytes === null ? 'measuring' : `${inGb(ramBytes)} of ${inGb(ramTotalBytes)} GB`}
      />
      <Part
        name="Processor"
        share={cpuPct ?? 0}
        text={cpuPct === null ? 'measuring' : `${cpuPct.toFixed(0)}%`}
      />
      <p className="col-span-2">
        {tokensPerSecond !== null && `${tokensPerSecond.toFixed(0)} tokens a second. `}
        {questions.toLocaleString()} questions
        {mostTokens !== null && `, the longest ${mostTokens.toLocaleString()} tokens`}. The context
        starts empty with every question.{' '}
        {compressed
          ? `${compressed} did not fit and were compressed.`
          : 'All fitted, none was compressed.'}
        {resets > 0 && ` ${resets} times the model wrote down what matters and began again.`}
      </p>
    </div>
  )
}

/** What the model on this computer is doing. It has no limit to show. */
function LocalStatus({ desk }: { desk: DeskSnapshot }) {
  const { problem, loaded, loading } = desk.local
  const text =
    problem ??
    (loading
      ? `Loading ${loading}`
      : loaded
        ? `${loaded} is loaded`
        : `${desk.settings.localModel} loads with the next question`)
  return (
    <div className="mt-1.5 text-[13px] text-soft">
      <p>{text}</p>
      {desk.local.cost && <Cost cost={desk.local.cost} />}
    </div>
  )
}

/** Always on screen: how much of each model is used, when it resets, and which one is in use. */
export function Usage({ desk }: { desk: DeskSnapshot }) {
  const now = useNow()
  const stopped = desk.usage.some(
    (usage) => usage.configured && usage.enabled && usage.level === 'stop',
  )
  return (
    <section aria-label="Model usage" className="glass rounded-2xl px-4 py-3">
      <div className="grid gap-x-8 gap-y-4 xl:grid-cols-[3fr_1fr]">
        {GROUPS.map(({ name, hint, isLocal }) => (
          <div key={name} className="min-w-0">
            <h2 className="font-semibold">
              {name} <span className="text-[13px] font-normal text-soft">{hint}</span>
            </h2>
            <div className="mt-1 flex flex-wrap gap-x-8 gap-y-3">
              {desk.usage
                .filter(({ provider }) => (provider === 'local') === isLocal)
                .map((usage) => (
                  <Meter
                    key={usage.provider}
                    usage={usage}
                    desk={desk}
                    stopPct={desk.settings.usageStopPct}
                    now={now}
                  />
                ))}
            </div>
          </div>
        ))}
      </div>
      <p
        role={stopped ? 'alert' : undefined}
        className={`mt-2 text-[13px] ${stopped ? 'font-semibold text-down' : 'text-soft'}`}
      >
        {desk.routing.detail}
      </p>
    </section>
  )
}
