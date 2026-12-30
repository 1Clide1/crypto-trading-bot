import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, WheelEvent } from 'react'
import type { DeskSnapshot } from '../../shared/types.ts'
import { Button, Problem, post, useAction } from './lib.tsx'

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
function Connect({ desk }: { desk: DeskSnapshot }) {
  const [id, setId] = useState(desk.settings.browserId ?? desk.browsers[0]?.id ?? '')
  const [copied, setCopied] = useState(false)
  const { error, busy, run } = useAction()
  const chosen = desk.browsers.find((b) => b.id === id)
  if (!desk.browsers.length)
    return <p className="p-6">No supported browser was found. Install Chrome, Edge or Floorp.</p>
  return (
    <div className="m-auto w-full max-w-xl p-6">
      <h2 className="text-2xl leading-tight font-semibold">Open Axiom to begin</h2>
      <p className="mt-1 text-soft">
        You sign in yourself, in the browser window. The desk never sees your password, and each
        launch starts signed out.
      </p>
      <fieldset className="mt-5">
        <legend className="mb-2 font-medium">Browser</legend>
        <div className="flex flex-wrap gap-2">
          {desk.browsers.map((b) => (
            <label
              key={b.id}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-line bg-panel px-4 has-checked:border-ink has-checked:font-semibold has-focus-visible:outline-2"
            >
              <input
                type="radio"
                name="browser"
                className="accent-ink"
                checked={b.id === id}
                onChange={() => setId(b.id)}
              />
              {b.name}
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
        <details className="mt-5">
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
            async (r) => (r.status === 200 ? URL.createObjectURL(await r.blob()) : null),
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
  const spot = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  const onKey = (e: KeyboardEvent) => {
    if (!mine || e.ctrlKey || e.metaKey || e.altKey) return
    if (KEYS.has(e.key)) send({ type: 'key', key: e.key })
    else if (e.key.length === 1) send({ type: 'text', text: e.key })
    else return
    e.preventDefault()
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={box}
        role={mine ? 'application' : 'img'}
        aria-label={mine ? 'Axiom, under your control' : 'Live view of Axiom'}
        tabIndex={mine ? 0 : undefined}
        onClick={(e) => {
          if (!mine) return
          box.current?.focus()
          send({ type: 'click', ...spot(e) })
        }}
        onWheel={(e: WheelEvent<HTMLDivElement>) => {
          if (mine)
            send({ type: 'wheel', ...spot(e), dy: Math.max(-2000, Math.min(2000, e.deltaY)) })
        }}
        onKeyDown={onKey}
        className={`relative m-auto w-full ${mine ? 'cursor-crosshair ring-4 ring-warn' : ''}`}
      >
        {src ? (
          <img src={src} alt="" draggable={false} className="block w-full select-none" />
        ) : (
          <p className="p-10 text-center text-soft">Waiting for the first picture of Axiom.</p>
        )}
      </div>
      <Problem>{error}</Problem>
    </div>
  )
}

export function View({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const { state, detail } = desk.axiom
  const open = state === 'waiting-for-sign-in' || state === 'signed-in'
  const mine = desk.control === 'user'
  return (
    <section
      aria-label="Axiom"
      className="flex min-h-96 min-w-0 flex-col overflow-hidden rounded-lg bg-panel"
    >
      {open && (
        <header
          className={`flex flex-wrap items-center gap-2 px-4 py-2 ${mine ? 'bg-warn text-panel' : ''}`}
        >
          <p className="min-w-0 flex-1 basis-60 font-medium">
            {mine ? 'You are in control. The agents have stopped.' : detail}
          </p>
          <Button onClick={() => void run(() => post('view/focus'))} className="text-ink">
            Show window
          </Button>
          {state === 'waiting-for-sign-in' && (
            <Button className="text-ink" onClick={() => void run(() => post('axiom/confirm'))}>
              I am signed in
            </Button>
          )}
          <Button
            look={mine ? 'plain' : 'main'}
            disabled={busy}
            className={mine ? 'text-ink' : ''}
            onClick={() => void run(() => post(mine ? 'desk/hand-back' : 'desk/take-over'))}
          >
            {mine ? 'Hand back to agents' : 'Take over'}
          </Button>
          <Problem>{error}</Problem>
        </header>
      )}
      {open ? <Live desk={desk} /> : <Connect desk={desk} />}
    </section>
  )
}
