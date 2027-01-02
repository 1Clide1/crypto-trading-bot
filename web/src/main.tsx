import './olderBrowsers.ts'
import { StrictMode, Suspense, lazy, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { headsUps } from '../../shared/headsUp.ts'
import type { DeskMode, DeskSnapshot } from '../../shared/types.ts'
import { AgentRing } from './Agents.tsx'
import { Coins, Feed, Judges, Trades } from './Desk.tsx'
import { CoinIcon } from './CoinIcon.tsx'
import { Crash } from './Crash.tsx'
import { distances, resultOf } from './OpenTrades.tsx'
import { Balance, PoolBar, PoolHistory, StrategyNews } from './Pool.tsx'
import { Guide } from './Guide.tsx'
import type { Tab } from './Settings.tsx'
import { MarketBar } from './Market.tsx'
import { Usage } from './Usage.tsx'
import { View } from './View.tsx'
import {
  Button,
  MODEL,
  Problem,
  Stat,
  post,
  signed,
  tone,
  useAction,
  useDesk,
  useNow,
  when,
} from './lib.tsx'
import './style.css'

/** With Analytics and its charts, this is half of the page. The desk shows before it is there. */
const loadSettings = () => import('./Settings.tsx')
const Settings = lazy(async () => ({ default: (await loadSettings()).Settings }))
// Soon after, so the first click on Settings does not have to wait.
setTimeout(() => void loadSettings().catch(() => {}), 2_000)

const MODE: Record<DeskMode, string> = {
  idle: 'Stopped',
  'handed-over': 'You are in control',
  scanning: 'Looking',
  judging: 'Asking agents',
  holding: 'In a trade',
  paused: 'Paused',
  halted: 'Halted',
}

/** Tells the user outside the page too, when a model reaches its limit. */
function useUsageAlerts(desk: DeskSnapshot | null) {
  const told = useRef(new Set<string>())
  useEffect(() => {
    const canTell = 'Notification' in window && Notification.permission === 'granted'
    for (const usage of desk?.usage ?? []) {
      for (const { key, label, usedPct, resetsAt } of headsUps(usage)) {
        if (told.current.has(key)) continue
        told.current.add(key)
        if (canTell && usage.level !== 'stop')
          new Notification(
            `${MODEL[usage.provider]}: ${Math.floor(usedPct)}% of the ${label} used`,
            {
              body: `Resets ${when(resetsAt)}.`,
            },
          )
      }
      const key = `${usage.provider}${usage.resetsAt}`
      if (!usage.enabled || usage.level !== 'stop' || told.current.has(key)) continue
      told.current.add(key)
      if (canTell)
        new Notification(`${MODEL[usage.provider]} is out of usage`, {
          body:
            usage.resetsAt === null
              ? (desk?.routing.detail ?? '')
              : `Resets ${when(usage.resetsAt)}. ${desk?.routing.detail}`,
        })
    }
  }, [desk])
}

function Bar({
  desk,
  theme,
  onTheme,
  onSettings,
}: {
  desk: DeskSnapshot
  theme: string
  onTheme: () => void
  onSettings: () => void
}) {
  const now = useNow()
  const { error, busy, run } = useAction()
  const next = desk.nextScanAt === null ? null : Math.ceil((desk.nextScanAt - now) / 1000)
  const begin = () => {
    if ('Notification' in window && Notification.permission === 'default')
      void Notification.requestPermission()
    void run(() => post('desk/start'))
  }
  const modeLabel = theme === 'dark' ? 'Light mode' : 'Dark mode'
  return (
    <header className="overview glass rounded-2xl">
      <h1 className="desk-brand">
        <svg aria-hidden="true" viewBox="0 0 44 44" width="42" height="42">
          <circle cx="22" cy="24" r="17" fill="var(--accent)" />
          <path
            d="M22 10V2m-5 5 5-5 5 5"
            fill="none"
            stroke="var(--c-ink)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15 21v5m14-5v5"
            stroke="var(--on-fill)"
            strokeWidth="4.5"
            strokeLinecap="round"
          />
          <path
            d="M19 30q3 3 6 0"
            stroke="var(--on-fill)"
            strokeWidth="2"
            fill="none"
            strokeLinecap="round"
          />
        </svg>
        Trading desk<span className="sr-only">, paper money</span>
      </h1>
      <div data-guide="pool">
        <Balance desk={desk} />
      </div>
      <div className="pool-strip">
        <PoolBar desk={desk} />
      </div>
      <Stat
        className="desk-state"
        label={
          desk.running && desk.mode === 'scanning' && next !== null && next > 0
            ? `${MODE[desk.mode]}, next look in ${next}s`
            : MODE[desk.mode]
        }
      >
        <span className="min-w-0">{desk.modeDetail}</span>
      </Stat>
      <Stat className="desk-held" label="Holding now">
        {desk.positions.length === 0 ? (
          'nothing'
        ) : (
          <button
            type="button"
            title="Show what is held, and what will sell it. Results are before remaining sale costs. Percentages are moves from the last price."
            className="flex flex-wrap items-center gap-x-3 hover:underline"
            onClick={() => document.getElementById('holding')?.scrollIntoView({ block: 'center' })}
          >
            {desk.positions.map((position) => {
              const { id, icon, symbol, strategy, exitPlan } = position
              const result = resultOf([position])
              const distance = distances(
                position,
                exitPlan ??
                  desk.strategies.find((info) => info.id === strategy && !info.changed)?.exit,
                desk.settings.hardStopPct,
              )
              return (
                <span key={id} className="flex min-w-0 flex-col items-start">
                  <span className="flex max-w-full flex-wrap items-center gap-1.5 text-lg">
                    <CoinIcon icon={icon} symbol={symbol} className="size-5" />
                    {symbol} <b className={tone(result)}>{signed(result)}</b>
                  </span>
                  <span className="text-[13px] text-soft">
                    Stop {distance.stop} · Target {distance.target}
                  </span>
                </span>
              )
            })}
          </button>
        )}
      </Stat>
      {desk.live.enabled && (
        <b className="rounded-full bg-pink px-4 py-2 text-on-fill">
          Real money on, {signed(desk.live.resultUsd)}
        </b>
      )}
      <div className="desk-actions flex flex-wrap gap-2">
        {desk.running ? (
          <Button
            className="pc-only"
            disabled={busy}
            onClick={() => void run(() => post('desk/stop'))}
          >
            Stop
          </Button>
        ) : (
          <Button look="main" className="pc-only" disabled={busy} onClick={begin}>
            Start agents
          </Button>
        )}
        {desk.positions.length > 0 && (
          <Button
            look="danger"
            className="pc-only"
            disabled={busy}
            onClick={() => void run(() => post('desk/kill'))}
          >
            Close everything
          </Button>
        )}
        <Button className="theme-button" aria-label={modeLabel} title={modeLabel} onClick={onTheme}>
          <svg
            aria-hidden="true"
            className="shrink-0"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {theme === 'dark' ? (
              <>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
              </>
            ) : (
              <path d="M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10Z" />
            )}
          </svg>
        </Button>
        <Button onClick={onSettings}>{desk.viewOnly ? 'Analytics' : 'Settings'}</Button>
      </div>
      <Problem>{error}</Problem>
    </header>
  )
}

function App() {
  const { desk, online } = useDesk()
  const [theme, setTheme] = useState(document.documentElement.dataset['theme'] ?? 'dark')
  const [tab, setTab] = useState<Tab | null>(null)
  useUsageAlerts(desk)
  if (!desk)
    return (
      <p role="status" className="glass mx-auto mt-12 max-w-md rounded-2xl p-6 text-center">
        {online ? 'Connecting to the desk.' : 'The desk is not running. Start it with "npm start".'}
      </p>
    )
  const flip = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset['theme'] = next
    localStorage['theme'] = next
    setTheme(next)
  }
  return (
    <main
      data-view-only={desk.viewOnly || undefined}
      className="mx-auto flex min-h-full max-w-[1800px] flex-col gap-2 overflow-x-clip p-3"
    >
      <a
        href="#live-market"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-panel focus:px-3 focus:py-2 focus:font-semibold focus:text-ink"
      >
        Skip to live market
      </a>
      {!online && (
        <p role="alert" className="rounded-2xl bg-pink px-4 py-2 font-semibold text-on-fill">
          Lost contact with the desk. Figures below are out of date.
        </p>
      )}
      {desk.viewOnly && (
        <p className="rounded-2xl bg-well px-4 py-2">
          You are watching from a phone. Trades and settings are changed on the computer.
        </p>
      )}
      <Bar desk={desk} theme={theme} onTheme={flip} onSettings={() => setTab('Analytics')} />
      <StrategyNews desk={desk} />
      <Usage desk={desk} />
      <MarketBar mood={desk.mood} />
      <div id="live-market" tabIndex={-1}>
        <AgentRing desk={desk}>
          <View desk={desk} theme={theme} />
        </AgentRing>
      </div>
      <div className="grid gap-3 *:max-h-[34rem] *:min-h-72 md:grid-cols-2 2xl:grid-cols-5">
        <PoolHistory desk={desk} />
        <Coins desk={desk} />
        <Judges desk={desk} />
        <Trades desk={desk} />
        <Feed desk={desk} />
      </div>
      {tab && (
        <Suspense fallback={null}>
          <Settings
            desk={desk}
            theme={theme}
            tab={tab}
            onTab={setTab}
            onClose={() => setTab(null)}
          />
        </Suspense>
      )}
      {!desk.settings.hasSeenGuide && <Guide desk={desk} tab={tab} onTab={setTab} />}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Crash>
      <App />
    </Crash>
  </StrictMode>,
)
