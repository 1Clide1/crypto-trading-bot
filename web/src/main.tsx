import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { DeskMode, DeskSnapshot } from '../../shared/types.ts'
import { AgentTeam } from './Agents.tsx'
import { Connection } from './Connection.tsx'
import { Coins, Feed, Judges, Trades } from './Desk.tsx'
import { LiveFeed } from './LiveFeed.tsx'
import { Settings } from './Settings.tsx'
import type { Tab } from './Settings.tsx'
import { Usage } from './Usage.tsx'
import { View } from './View.tsx'
import {
  Button,
  MODEL,
  Problem,
  STRATEGY,
  post,
  signed,
  tone,
  usd,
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
    for (const usage of desk?.usage ?? []) {
      const key = `${usage.provider}${usage.resetsAt}`
      if (usage.level !== 'stop' || told.current.has(key)) continue
      told.current.add(key)
      if ('Notification' in window && Notification.permission === 'granted')
        new Notification(`${MODEL[usage.provider]} is out of usage`, {
          body:
            usage.resetsAt === null
              ? (desk?.routing.detail ?? '')
              : `Resets ${when(usage.resetsAt)}. ${desk?.routing.detail}`,
        })
    }
  }, [desk])
}

/** Calls the user back when Axiom needs them, such as after being signed out. */
function useSignInAlert(desk: DeskSnapshot | null) {
  const state = desk?.axiom.state
  const detail = desk?.axiom.detail ?? ''
  useEffect(() => {
    if (state !== 'waiting-for-sign-in' || !document.hidden) return
    if ('Notification' in window && Notification.permission === 'granted')
      new Notification('Axiom needs you', { body: detail })
  }, [state, detail])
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
  const signedIn = desk.axiom.state === 'signed-in'
  const next = desk.nextScanAt === null ? null : Math.ceil((desk.nextScanAt - now) / 1000)
  const begin = (practice: boolean) => {
    if ('Notification' in window && Notification.permission === 'default')
      void Notification.requestPermission()
    void run(() => post('desk/start', { practice }))
  }
  return (
    <header className="glass flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl px-4 py-3">
      <h1 className="sr-only">Trading desk, paper money</h1>
      <dl className="flex flex-wrap gap-x-7 gap-y-2">
        {desk.accounts.map((account) => (
          <div key={account.strategy}>
            <dt className="text-[13px] text-soft">{STRATEGY[account.strategy]}</dt>
            <dd className="flex items-baseline gap-2">
              <b className="text-2xl leading-none font-semibold">{usd(account.equityUsd)}</b>
              <span className={tone(account.equityUsd - account.startUsd)}>
                {signed(account.equityUsd - account.startUsd)}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-semibold">
          {MODE[desk.mode]}
          {desk.running &&
            desk.mode === 'scanning' &&
            next !== null &&
            next > 0 &&
            `, next look in ${next}s`}
        </p>
        <p className="text-soft">{desk.modeDetail}</p>
        <Problem>{error}</Problem>
      </div>
      <div className="flex flex-wrap gap-2">
        {desk.running ? (
          <Button disabled={busy} onClick={() => void run(() => post('desk/stop'))}>
            Stop
          </Button>
        ) : (
          <>
            <Button
              look="main"
              disabled={busy || !signedIn}
              title={signedIn ? '' : 'Sign in to Axiom first'}
              onClick={() => begin(false)}
            >
              Start agents
            </Button>
            {!signedIn && (
              <Button disabled={busy} onClick={() => begin(true)}>
                Practice without Axiom
              </Button>
            )}
          </>
        )}
        {desk.positions.length > 0 && (
          <Button look="danger" disabled={busy} onClick={() => void run(() => post('desk/kill'))}>
            Close everything
          </Button>
        )}
        <Button onClick={onTheme}>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</Button>
        <Button onClick={onSettings}>Settings</Button>
      </div>
    </header>
  )
}

function App() {
  const { desk, online } = useDesk()
  const [theme, setTheme] = useState(document.documentElement.dataset['theme'] ?? 'dark')
  const [tab, setTab] = useState<Tab | null>(null)
  useUsageAlerts(desk)
  useSignInAlert(desk)
  if (!desk)
    return (
      <p className="p-6">
        {online ? 'Connecting to the desk.' : 'The desk is not running. Start it with "npm start".'}
      </p>
    )
  const connected = desk.axiom.state === 'waiting-for-sign-in' || desk.axiom.state === 'signed-in'
  const flip = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset['theme'] = next
    localStorage['theme'] = next
    setTheme(next)
  }
  return (
    <main className="mx-auto flex min-h-full max-w-[1800px] flex-col gap-3 p-3">
      {!online && (
        <p role="alert" className="rounded-2xl bg-pink px-4 py-2 font-semibold text-on-fill">
          Lost contact with the desk. Figures below are out of date.
        </p>
      )}
      <Bar desk={desk} theme={theme} onTheme={flip} onSettings={() => setTab('Analytics')} />
      <Usage desk={desk} />
      <div className="grid gap-3 xl:grid-cols-[13.5rem_minmax(0,1fr)_13.5rem]">
        <AgentTeam provider="claude" desk={desk} />
        <div className="flex min-w-0 max-xl:order-first">
          <View desk={desk} />
        </div>
        <AgentTeam provider="grok" desk={desk} />
      </div>
      {connected && <Connection desk={desk} />}
      <div className="grid gap-3 *:max-h-[34rem] *:min-h-72 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
        <Coins desk={desk} />
        <Judges desk={desk} />
        <Trades desk={desk} />
        <Feed desk={desk} />
        <LiveFeed desk={desk} />
      </div>
      {tab && (
        <Settings desk={desk} theme={theme} tab={tab} onTab={setTab} onClose={() => setTab(null)} />
      )}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
