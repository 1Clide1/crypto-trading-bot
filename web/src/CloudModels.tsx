import { useState } from 'react'
import type { ReactNode } from 'react'
import type { DeskSnapshot, ProviderUsage, Settings, SignIn } from '../../shared/types.ts'
import { CLAUDE_SIZES, sizeName } from '../../shared/modelAdvice.ts'
import { ModelIcon } from './ModelIcon.tsx'
import { Picker } from './Picker.tsx'
import { Limits, Switch, status } from './Usage.tsx'
import { Button, MODEL, Problem, post, useAction, useNow } from './lib.tsx'

const RUNS_AT = {
  claude: 'Anthropic',
  grok: 'Cursor',
  openai: 'OpenAI',
  gemini: 'Google AI Studio (free tier)',
  local: 'this computer',
}

function Row({ title, help, children }: { title: string; help: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line px-5 py-3.5">
      <div className="min-w-0 flex-1 basis-56">
        <h4 className="font-semibold">{title}</h4>
        <div className="text-[13px] text-soft">{help}</div>
      </div>
      {children}
    </div>
  )
}

function Account({ usage, signIn }: { usage: ProviderUsage; signIn: SignIn }) {
  const { error, busy, run } = useAction()
  const { provider, configured, lastError } = usage
  const { waiting, url, check } = signIn
  const help = !configured
    ? waiting
      ? 'Waiting for you to approve it in your browser.'
      : `Not signed in. ${lastError ?? ''}`
    : check === null
      ? 'Signed in.'
      : check === 'testing'
        ? 'Signed in. Asking a test question.'
        : check.ok
          ? `Signed in and working. ${check.detail}`
          : `Signed in, but the test question failed. ${check.detail}`
  return (
    <Row
      title="Account"
      help={
        <>
          <p>{help}</p>
          {waiting && url && (
            <p>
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
        </>
      }
    >
      {configured ? (
        <Button
          disabled={busy || check === 'testing'}
          onClick={() => void run(() => post('models/test', { provider }))}
        >
          Ask a test question
        </Button>
      ) : (
        <Button
          look="main"
          disabled={busy || waiting}
          onClick={() => void run(() => post('models/sign-in', { provider }))}
        >
          {waiting ? 'Waiting for approval' : 'Sign in'}
        </Button>
      )}
    </Row>
  )
}

/** The app takes the size that its own results call worth the price. */
const AUTO = 'auto'
const CLAUDE_CHOICES = [
  {
    key: 'claudeJudgeModel',
    title: 'Model for coins and strategies',
    help: 'Judges every buy and early sale. Automatic takes a dearer one only when it is clearly right more often on the same coins, and a cheaper one once it is proven as good.',
    options: { haiku: 'Haiku, least usage', sonnet: 'Sonnet, stronger', opus: 'Opus, most usage' },
  },
  {
    key: 'claudeModel',
    title: 'Model for simple work',
    help: 'Works the screen and orders the feed.',
    options: { haiku: 'Haiku, fastest', sonnet: 'Sonnet', opus: 'Opus, most usage' },
  },
] as const

function ClaudeModels({ settings }: { settings: Settings }) {
  const { error, busy, run } = useAction()
  return (
    <>
      {CLAUDE_CHOICES.map(({ key, title, help, options }) => (
        <Row key={key} title={title} help={help}>
          <Picker
            title={title}
            value={key === 'claudeJudgeModel' && settings.claudeJudgeAuto ? AUTO : settings[key]}
            disabled={busy}
            className="w-56"
            options={[
              ...(key === 'claudeJudgeModel'
                ? [
                    {
                      value: AUTO,
                      label: `Automatic, now ${sizeName(settings[key])}`,
                    },
                  ]
                : []),
              ...CLAUDE_SIZES.map((size) => ({ value: size, label: options[size] })),
            ]}
            onPick={(picked) =>
              void run(() =>
                post(
                  'settings',
                  key === 'claudeModel'
                    ? { [key]: picked }
                    : picked === AUTO
                      ? { claudeJudgeAuto: true }
                      : { [key]: picked },
                ),
              )
            }
          />
        </Row>
      ))}
      <Problem>{error}</Problem>
    </>
  )
}

function GrokBudget({ tokens }: { tokens: number }) {
  const { error, busy, run } = useAction()
  const [typed, setTyped] = useState<string | null>(null)
  return (
    <Row
      title="Daily budget"
      help={
        <>
          <p>Cursor does not tell how much of your plan is left, so this is your own limit.</p>
          <Problem>{error}</Problem>
        </>
      }
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void run(() => post('settings', { grokDailyTokenBudget: Number(typed) })).then((ok) => {
            if (ok) setTyped(null)
          })
        }}
      >
        <input
          id="grokDailyTokenBudget"
          aria-label="Daily budget in tokens"
          type="number"
          step="any"
          required
          className="min-h-10 w-32 rounded-md border border-line bg-well px-2"
          value={typed ?? tokens}
          onChange={(event) => setTyped(event.target.value)}
        />
        <span className="text-soft">tokens</span>
        {typed !== null && (
          <Button type="submit" look="main" disabled={busy}>
            Save
          </Button>
        )}
      </form>
    </Row>
  )
}

const GEMINI_CHOICES = [
  {
    value: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite — fastest, higher free limit, fewer slowdowns',
  },
  {
    value: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash — strongest free model, may hit temporary slowdowns',
  },
] as const

function GeminiModel({ model }: { model: string }) {
  const { error, busy, run } = useAction()
  return (
    <>
      <Row
        title="Free-tier model"
        help="Best available free-tier model is Gemini 3.6 Flash; Flash Lite is faster with higher free rate limits. Uses its own Google AI Studio free quota, not your Antigravity or Neon plan."
      >
        <Picker
          title="Free-tier model"
          value={model}
          disabled={busy}
          className="w-64"
          options={GEMINI_CHOICES}
          onPick={(picked) => void run(() => post('settings', { geminiModel: picked }))}
        />
      </Row>
      <Problem>{error}</Problem>
    </>
  )
}

function GeminiKey({ usage, signIn }: { usage: ProviderUsage; signIn: SignIn }) {
  const { error, busy, run } = useAction()
  const [typed, setTyped] = useState('')
  const { configured } = usage
  const { check } = signIn
  const help = !configured
    ? 'Google forbids using Antigravity or Gemini CLI sign-in as a raw model proxy for another app. Enter a free-tier API key from Google AI Studio (no paid plan, separate from your Antigravity quota). On the free tier, Google may use prompts to improve its products; this app only sends public coin numbers and never counts Gemini for real money.'
    : check === null
      ? 'Free-tier API key saved on this computer (separate from your Antigravity quota). Never counts for real money.'
      : check === 'testing'
        ? 'Asking a test question.'
        : check.ok
          ? `Key saved and working. ${check.detail}`
          : `Key saved, but the test question failed. ${check.detail}`
  return (
    <Row
      title="Free-tier API key"
      help={
        <>
          <p>{help}</p>
          <Problem>{error ?? signIn.error}</Problem>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const key = typed
            void run(() => post('models/gemini-key', { key })).then((ok) => {
              if (ok) setTyped('')
            })
          }}
        >
          <input
            id="geminiApiKey"
            aria-label="Gemini free-tier API key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={configured ? 'Replace key' : 'Paste free-tier key'}
            required
            className="pc-only min-h-10 w-52 rounded-md border border-line bg-well px-2.5"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          <Button type="submit" look="main" className="pc-only" disabled={busy || !typed.trim()}>
            Save key
          </Button>
        </form>
        {configured && (
          <>
            <Button
              disabled={busy || check === 'testing'}
              onClick={() => void run(() => post('models/test', { provider: 'gemini' }))}
            >
              Ask a test question
            </Button>
            <Button
              className="pc-only"
              disabled={busy}
              onClick={() => void run(() => post('models/gemini-key/clear'))}
            >
              Remove key
            </Button>
          </>
        )}
      </div>
    </Row>
  )
}

/** The providers on the left, and everything about the chosen one on the right. */
export function CloudModels({ desk }: { desk: DeskSnapshot }) {
  const now = useNow()
  const [picked, setPicked] = useState<ProviderUsage['provider']>('claude')
  const clouds = desk.usage.filter(({ provider }) => provider !== 'local')
  const usage = clouds.find(({ provider }) => provider === picked) ?? clouds[0]
  if (!usage) return null
  const { provider, configured } = usage
  const { warnPct, stopPct } = {
    warnPct: desk.settings.usageWarnPct,
    stopPct: desk.settings.usageStopPct,
  }
  return (
    <section data-guide="cloud">
      <h2 className="text-xl font-semibold">Cloud models</h2>
      <p className="mb-3 max-w-prose text-soft">
        The strongest ones. They use the limits of your own plans.
      </p>
      <div className="grid overflow-hidden rounded-2xl border border-line sm:grid-cols-[15rem_1fr]">
        <div
          role="tablist"
          aria-label="Cloud models"
          className="flex flex-wrap gap-1 border-line p-2 max-sm:border-b sm:flex-col sm:border-r"
          onKeyDown={(event) => {
            const index = clouds.findIndex((cloud) => cloud.provider === provider)
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? clouds.length - 1
                  : event.key === 'ArrowRight' || event.key === 'ArrowDown'
                    ? (index + 1) % clouds.length
                    : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                      ? (index - 1 + clouds.length) % clouds.length
                      : null
            if (next === null) return
            event.preventDefault()
            setPicked(clouds[next]!.provider)
            event.currentTarget.querySelectorAll('button')[next]?.focus()
          }}
        >
          {clouds.map((cloud) => {
            const condition = status(cloud, now, warnPct)
            return (
              <button
                key={cloud.provider}
                type="button"
                role="tab"
                tabIndex={cloud.provider === provider ? 0 : -1}
                aria-controls="cloud-model-panel"
                aria-selected={cloud.provider === provider}
                onClick={() => setPicked(cloud.provider)}
                className={`flex min-w-0 items-center gap-3 rounded-xl px-3 py-2 text-left max-sm:flex-1 max-sm:flex-col max-sm:gap-1 max-sm:px-1 max-sm:text-center ${cloud.provider === provider ? 'bg-well' : 'hover:bg-well/60'}`}
              >
                <ModelIcon model={cloud.provider} />
                <span className="min-w-0">
                  <span className="block font-semibold">{MODEL[cloud.provider]}</span>
                  <span className="flex items-center gap-1.5 text-[13px] text-soft">
                    <span className={condition.tone} aria-hidden="true">
                      ●
                    </span>
                    {cloud.configured ? condition.short : 'Not signed in'}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
        <div
          id="cloud-model-panel"
          role="tabpanel"
          aria-label={MODEL[provider]}
          className="min-w-0"
        >
          <div className="flex items-center gap-3 px-5 py-4">
            <ModelIcon model={provider} />
            <div className="min-w-0 flex-1">
              <h3 className="text-lg leading-tight font-semibold">{MODEL[provider]}</h3>
              <p className="text-[13px] text-soft">
                Runs at {RUNS_AT[provider]}. {status(usage, now, warnPct).text}
              </p>
            </div>
            <Switch usage={usage} desk={desk} isNameHidden />
          </div>
          {provider === 'gemini' ? (
            <GeminiKey usage={usage} signIn={desk.signIns[provider]} />
          ) : (
            <Account usage={usage} signIn={desk.signIns[provider]} />
          )}
          <Row
            title="Usage"
            help={`Today ${usage.calls.toLocaleString()} questions and ${usage.tokens.toLocaleString()} tokens.`}
          >
            {configured && usage.windows.length > 0 && (
              <div className="w-full sm:w-96">
                <Limits usage={usage} desk={desk} stopPct={stopPct} now={now} />
              </div>
            )}
          </Row>
          {provider === 'claude' && <ClaudeModels settings={desk.settings} />}
          {provider === 'grok' && <GrokBudget tokens={desk.settings.grokDailyTokenBudget} />}
          {provider === 'gemini' && <GeminiModel model={desk.settings.geminiModel} />}
          {usage.sustainableSeats !== null && (
            <Row
              title="Pace"
              help={
                usage.sustainableSeats === 0
                  ? 'As it goes now, it runs out before its limit resets.'
                  : `As it goes now, it can keep ${usage.sustainableSeats} agents running until it resets.`
              }
            />
          )}
        </div>
      </div>
    </section>
  )
}
