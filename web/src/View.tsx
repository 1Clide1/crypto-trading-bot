import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, WheelEvent } from 'react'
import type { DeskSnapshot } from '../../shared/types.ts'
import { Terminal } from './Terminal.tsx'
import { Button, MODEL, Problem, post, useAction } from './lib.tsx'

const KEYS = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
])

/** Choosing a browser and opening Axiom in it. */
export function Connect({ desk }: { desk: DeskSnapshot }) {
  const [id, setId] = useState(desk.settings.browserId ?? desk.browsers[0]?.id ?? '')
  const [copied, setCopied] = useState(false)
  const { error, busy, run } = useAction()
  const chosen = desk.browsers.find((browser) => browser.id === id)
  if (desk.axiom.state === 'signing-in')
    return (
      <div className="m-auto w-full max-w-xl p-6">
        <b className="rounded-full bg-pink px-2.5 py-0.5 text-on-fill">Your turn</b>
        <h2 className="mt-3 text-2xl leading-tight font-semibold">Sign in to Axiom</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5">
          <li>
            Sign in in the {chosen?.name} window that just opened. Google works there, because it is
            an ordinary window.
          </li>
          <li>
            When you see your Axiom account, <b>close that window</b>.
          </li>
          <li>It opens again by itself, signed in, and the agents take over.</li>
        </ol>
        <Button className="mt-4" onClick={() => void run(() => post('axiom/close'))}>
          Cancel
        </Button>
        <Problem>{error}</Problem>
      </div>
    )
  if (!desk.browsers.length)
    return <p className="p-6">No supported browser was found. Install Chrome, Edge or Floorp.</p>
  return (
    <div className="m-auto w-full max-w-xl p-6">
      <h2 className="text-2xl leading-tight font-semibold">Open Axiom to begin</h2>
      <p className="mt-1 text-soft">
        You sign in yourself in an ordinary window, then close it and the agents take over. The desk
        never sees your password, and each launch starts signed out.
      </p>
      <fieldset className="mt-3">
        <legend className="sr-only">Browser</legend>
        <div className="flex flex-wrap gap-2">
          {desk.browsers.map((browser) => (
            <label
              key={browser.id}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-line bg-well px-4 has-checked:border-ink has-checked:font-semibold has-focus-visible:outline-2"
            >
              <input
                type="radio"
                name="browser"
                className="accent-violet"
                checked={browser.id === id}
                onChange={() => setId(browser.id)}
              />
              {browser.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          look="main"
          className="min-h-11 px-5"
          disabled={busy || !chosen || desk.axiom.state === 'opening'}
          onClick={() => void run(() => post('axiom/open', { browserId: id }))}
        >
          {desk.axiom.state === 'opening' ? 'Opening' : `Open Axiom in ${chosen?.name ?? ''}`}
        </Button>
      </div>
      <Problem>{error ?? (desk.axiom.state === 'error' ? desk.axiom.detail : null)}</Problem>
      {chosen && (
        <details className="mt-3">
          <summary className="cursor-pointer font-medium">
            Use a browser I opened myself instead
          </summary>
          <p className="mt-2 text-soft">
            A browser only accepts control if it was started with remote control on. Close{' '}
            {chosen.name}, press Windows + R, paste this, and sign in to Axiom.
          </p>
          <code className="mt-2 block rounded-md bg-well p-3 text-[13px] break-all">
            {chosen.attachCommand}
          </code>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              onClick={() =>
                void navigator.clipboard.writeText(chosen.attachCommand).then(() => setCopied(true))
              }
            >
              {copied ? 'Copied' : 'Copy command'}
            </Button>
            <Button
              disabled={busy}
              onClick={() => void run(() => post('axiom/attach', { browserId: id }))}
            >
              Take over that browser
            </Button>
          </div>
        </details>
      )}
    </div>
  )
}

/** Live picture of the Axiom window. Clicks and keys pass through only while the user has control. */
function Live({ desk }: { desk: DeskSnapshot }) {
  const [src, setSrc] = useState<string | null>(null)
  const { error, run } = useAction()
  const box = useRef<HTMLDivElement>(null)
  const mine = desk.control === 'user'

  useEffect(() => {
    const alive = new AbortController()
    const loop = async (last: string | null): Promise<void> => {
      if (alive.signal.aborted) return
      const next = document.hidden
        ? null
        : await fetch('/api/view', { signal: alive.signal }).then(
            async (response) =>
              response.status === 200 ? URL.createObjectURL(await response.blob()) : null,
            () => null,
          )
      if (next) setSrc(next)
      if (next && last) URL.revokeObjectURL(last)
      await new Promise((done) => setTimeout(done, mine ? 200 : 700))
      return loop(next ?? last)
    }
    void loop(null)
    return () => alive.abort()
  }, [mine])

  const send = (input: unknown) => void run(() => post('view/input', input))
  const spot = (event: MouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return {
      x: (event.clientX - bounds.left) / bounds.width,
      y: (event.clientY - bounds.top) / bounds.height,
    }
  }
  const onKey = (event: KeyboardEvent) => {
    if (!mine || event.ctrlKey || event.metaKey || event.altKey) return
    if (KEYS.has(event.key)) send({ type: 'key', key: event.key })
    else if (event.key.length === 1) send({ type: 'text', text: event.key })
    else return
    event.preventDefault()
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={box}
        role={mine ? 'application' : 'img'}
        aria-label={mine ? 'Axiom, under your control' : 'Live view of Axiom'}
        tabIndex={mine ? 0 : undefined}
        onClick={(event) => {
          if (!mine) return
          box.current?.focus()
          send({ type: 'click', ...spot(event) })
        }}
        onWheel={(event: WheelEvent<HTMLDivElement>) => {
          if (mine)
            send({
              type: 'wheel',
              ...spot(event),
              dy: Math.max(-2000, Math.min(2000, event.deltaY)),
            })
        }}
        onKeyDown={onKey}
        className={`relative m-auto w-fit max-w-full ${mine ? 'cursor-crosshair ring-4 ring-pink' : ''}`}
      >
        {src ? (
          <img
            src={src}
            alt=""
            draggable={false}
            className="block max-h-[66vh] max-w-full select-none"
          />
        ) : (
          <p className="p-10 text-center text-soft">Waiting for the first picture of Axiom.</p>
        )}
        {src && !mine && desk.pointer && (
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="pointer-events-none absolute size-7 fill-pink stroke-on-fill drop-shadow-lg transition-all duration-500"
            style={{ left: `${desk.pointer.x * 100}%`, top: `${desk.pointer.y * 100}%` }}
          >
            <path
              d="M4 2 L4 19 L8.5 15 L11.5 21.5 L14.5 20 L11.5 13.8 L17.5 13.5 Z"
              strokeWidth="1.4"
            />
          </svg>
        )}
      </div>
      <Problem>{error}</Problem>
    </div>
  )
}

export function View({ desk, theme }: { desk: DeskSnapshot; theme: string }) {
  const { error, busy, run } = useAction()
  const { state, detail } = desk.axiom
  const open = state === 'waiting-for-sign-in' || state === 'signed-in'
  const connecting = state === 'opening' || state === 'signing-in'
  const mine = desk.control === 'user'
  const yourTurn = state === 'waiting-for-sign-in' && !mine
  return (
    <section
      aria-label="Trading screen"
      className="glass flex min-h-[26rem] w-full min-w-0 flex-col overflow-hidden rounded-3xl"
    >
      {open && (
        <header
          className={`flex flex-wrap items-center gap-2 px-4 py-2 ${mine ? 'bg-pink text-on-fill' : ''}`}
          role="status"
        >
          <p className="min-w-0 flex-1 basis-60 font-medium">
            {yourTurn && (
              <b className="mr-2 rounded-full bg-pink px-2.5 py-0.5 text-on-fill">Your turn</b>
            )}
            {state === 'signed-in' && !mine && /\/pulse/.test(desk.axiom.url ?? '') && (
              <b className="mr-2 rounded-full bg-mint px-2.5 py-0.5 text-on-fill">Live feed</b>
            )}
            {mine ? 'You are in control. The agents have stopped.' : detail}
          </p>
          <Button
            onClick={() => void run(() => post('view/focus'))}
            look={yourTurn ? 'main' : 'plain'}
            className={mine ? 'bg-panel text-ink' : ''}
          >
            {yourTurn ? 'Go to the sign-in window' : 'Show window'}
          </Button>
          {yourTurn && desk.axiom.browserId && (
            <Button
              onClick={() =>
                void run(() => post('axiom/open', { browserId: desk.axiom.browserId }))
              }
            >
              Sign in with Google
            </Button>
          )}
          {state === 'waiting-for-sign-in' && (
            <Button onClick={() => void run(() => post('axiom/confirm'))}>I am signed in</Button>
          )}
          <Button
            look={mine ? 'plain' : 'main'}
            disabled={busy}
            className={mine ? 'bg-panel text-ink' : ''}
            onClick={() => void run(() => post(mine ? 'desk/hand-back' : 'desk/take-over'))}
          >
            {mine ? 'Hand back to agents' : 'Take over'}
          </Button>
          <Problem>{error}</Problem>
        </header>
      )}
      {!open && !connecting && (
        <header
          className={`flex flex-wrap items-center gap-2 px-4 py-2 ${mine ? 'bg-pink text-on-fill' : ''}`}
        >
          <p className="min-w-0 flex-1 basis-60 font-medium">
            {mine
              ? 'You are in control. The agents have stopped.'
              : desk.running
                ? 'The agents are working this screen.'
                : 'Live market. Start the agents to watch them work.'}
          </p>
          <Button
            look={mine ? 'plain' : 'main'}
            disabled={busy || !desk.running}
            className={mine ? 'bg-panel text-ink' : ''}
            onClick={() => void run(() => post(mine ? 'desk/hand-back' : 'desk/take-over'))}
          >
            {mine ? 'Hand back to agents' : 'Take over'}
          </Button>
          <Problem>{error}</Problem>
        </header>
      )}
      {open ? (
        <Live desk={desk} />
      ) : connecting ? (
        <Connect desk={desk} />
      ) : (
        <Terminal desk={desk} theme={theme} />
      )}
      {desk.pilotSteps[0] && (
        <p className="border-t border-line px-4 py-2 text-[13px]" aria-live="polite">
          <b className={desk.pilotSteps[0].provider === 'claude' ? 'text-claude' : 'text-grok'}>
            {MODEL[desk.pilotSteps[0].provider]}
          </b>{' '}
          <b>{desk.pilotSteps[0].text}.</b> {desk.pilotSteps[0].reason}{' '}
          <span className="text-soft">{desk.pilotSteps[0].result}.</span>
        </p>
      )}
    </section>
  )
}
