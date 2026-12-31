import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { headsUps } from '../../shared/headsUp.ts'
import type { DeskMode, DeskSnapshot } from '../../shared/types.ts'
import { AgentRing } from './Agents.tsx'
import { Coins, Feed, Judges, Trades } from './Desk.tsx'
import { CoinIcon } from './CoinIcon.tsx'
import { PoolBar, PoolHistory, StrategyNews } from './Pool.tsx'
import { Guide } from './Guide.tsx'
import { Settings } from './Settings.tsx'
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
  useAction,
  useDesk,
  useNow,
  when,
} from './lib.tsx'
import './style.css'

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
  return (
    <header className="glass flex flex-wrap items-center gap-x-8 gap-y-3 rounded-2xl px-4 py-3">
      <h1 className="sr-only">Trading desk, paper money</h1>
      <div data-guide="pool" className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <PoolBar desk={desk} />
      </div>
      <Stat
        className="flex-1 basis-56"
        label={
          desk.running && desk.mode === 'scanning' && next !== null && next > 0
            ? `${MODE[desk.mode]}, next look in ${next}s`
            : MODE[desk.mode]
        }
      >
        <span className="min-w-0">{desk.modeDetail}</span>
      </Stat>
      <Stat label="Holding now">
        {desk.positions.length === 0 ? (
          'nothing'
        ) : (
          <button
            type="button"
            title="Show what is held, and what will sell it"
            className="flex flex-wrap items-center gap-x-3 underline decoration-line underline-offset-4 hover:decoration-ink"
            onClick={() => document.getElementById('holding')?.scrollIntoView({ block: 'center' })}
          >
            {desk.positions.map(({ id, icon, symbol }) => (
              <span key={id} className="flex items-center gap-1.5">
                <CoinIcon icon={icon} symbol={symbol} className="size-5" />
                {symbol}
              </span>
            ))}
          </button>
        )}
      </Stat>
      {desk.live.enabled && (
        <b className="rounded-full bg-pink px-4 py-2 text-on-fill">
          Real money on, {signed(desk.live.resultUsd)}
        </b>
      )}
      <div className="flex flex-wrap gap-2">
        {desk.running ? (
          <Button disabled={busy} onClick={() => void run(() => post('desk/stop'))}>
            Stop
          </Button>
        ) : (
          <Button look="main" disabled={busy} onClick={begin}>
            Start agents
          </Button>
        )}
        {desk.positions.length > 0 && (
          <Button look="danger" disabled={busy} onClick={() => void run(() => post('desk/kill'))}>
            Close everything
          </Button>
        )}
        <Button onClick={onTheme}>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</Button>
        <Button onClick={onSettings}>Settings</Button>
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
      <p className="p-6">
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
    <main className="mx-auto flex min-h-full max-w-[1800px] flex-col gap-3 overflow-x-clip p-3">
      {!online && (
        <p role="alert" className="rounded-2xl bg-pink px-4 py-2 font-semibold text-on-fill">
          Lost contact with the desk. Figures below are out of date.
        </p>
      )}
      <Bar desk={desk} theme={theme} onTheme={flip} onSettings={() => setTab('Analytics')} />
      <StrategyNews desk={desk} />
      <Usage desk={desk} />
      <MarketBar mood={desk.mood} />
      <AgentRing desk={desk}>
        <View desk={desk} theme={theme} />
      </AgentRing>
      <div className="grid gap-3 *:max-h-[34rem] *:min-h-72 md:grid-cols-2 2xl:grid-cols-5">
        <PoolHistory desk={desk} />
        <Coins desk={desk} />
        <Judges desk={desk} />
        <Trades desk={desk} />
        <Feed desk={desk} />
      </div>
      {tab && (
        <Settings desk={desk} theme={theme} tab={tab} onTab={setTab} onClose={() => setTab(null)} />
      )}
      {!desk.settings.hasSeenGuide && <Guide desk={desk} tab={tab} onTab={setTab} />}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
