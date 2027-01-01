import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { createPortal } from 'react-dom'
import type { DeskSnapshot } from '../../shared/types.ts'
import { Character } from './Agents.tsx'
import type { Tab } from './Settings.tsx'
import { guideSteps } from './guideSteps.ts'
import { Button, Problem, post, useAction } from './lib.tsx'

const HOST = {
  ...{ provider: 'claude' as const, seat: 'Momentum', thinkingAbout: [] },
  ...{ said: null, problem: null },
}
const FRIEND = { ...HOST, provider: 'grok' as const, seat: 'Safety' }

function Splash({
  onStart,
  onSkip,
  error,
  busy,
}: {
  onStart: () => void
  onSkip: () => void
  error: string | null
  busy: boolean
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="splash-title"
      className="splash fixed inset-0 z-50 grid place-items-center overflow-x-hidden overflow-y-auto p-4 text-center"
    >
      <div>
        <div className="splash-pair flex justify-center gap-6">
          <div className="splash-one">
            <Character agent={HOST} mood="keen" model="Your guide" />
          </div>
          <div className="splash-two">
            <Character agent={FRIEND} mood="keen" model="Another agent" />
          </div>
        </div>
        <h1 id="splash-title" className="splash-title mt-8 text-4xl font-semibold sm:text-6xl">
          The trading desk
        </h1>
        <p className="splash-text mx-auto mt-3 max-w-md text-lg text-soft">
          AI agents that hunt for crypto coins, with play money. They learn from every trade.
        </p>
        <div className="splash-text mt-7 flex flex-wrap justify-center gap-3">
          <Button autoFocus disabled={busy} look="main" onClick={onStart}>
            Show me around
          </Button>
          <Button disabled={busy} onClick={onSkip}>
            Skip the tour
          </Button>
        </div>
        <Problem>{error}</Problem>
      </div>
    </div>
  )
}

interface Place {
  left: number
  top: number
  width: number
  height: number
}
/** Where the thing it talks about is, measured from the layer that lies over everything. */
function usePlace(target: string | undefined, layer: HTMLElement | null) {
  const [place, setPlace] = useState<Place | null>(null)
  useLayoutEffect(() => {
    if (!layer) return
    const find = () =>
      target ? document.querySelector<HTMLElement>(`[data-guide="${target}"]`) : null
    const subject = find()
    subject?.scrollIntoView({
      block: subject.offsetHeight > layer.clientHeight * 0.6 ? 'start' : 'center',
      behavior: 'instant',
    })
    const look = () => {
      const found = find()?.getBoundingClientRect()
      const own = layer.getBoundingClientRect()
      const left = Math.max(4, (found?.left ?? 0) - own.left - 6)
      const top = Math.max(4, (found?.top ?? 0) - own.top - 6)
      const next = found && {
        left,
        top,
        width: Math.max(0, Math.min(own.width - 4, found.right - own.left + 6) - left),
        height: Math.max(0, Math.min(own.height - 4, found.bottom - own.top + 6) - top),
      }
      setPlace((before) =>
        JSON.stringify(before) === JSON.stringify(next ?? null) ? before : (next ?? null),
      )
    }
    look()
    // The page moves while it loads, and when the window changes.
    const timer = setInterval(look, 250)
    return () => clearInterval(timer)
  }, [target, layer])
  return place
}

/** The tour of the first start: a character that points at things and explains them. */
export function Guide({
  desk,
  tab,
  onTab,
}: {
  desk: DeskSnapshot
  tab: Tab | null
  onTab: (tab: Tab | null) => void
}) {
  const [index, setIndex] = useState(-1)
  const [layer, setLayer] = useState<HTMLElement | null>(null)
  const [parent, setParent] = useState<Element>(document.body)
  const { error, busy, run } = useAction()
  const card = useRef<HTMLDivElement>(null)
  const steps = guideSteps(desk)
  const step = steps[index]
  const wanted = step?.tab ?? null
  const place = usePlace(step?.target, layer)

  useEffect(() => {
    if (tab !== wanted) onTab(wanted)
  }, [tab, wanted, onTab])
  useEffect(() => {
    // Settings are a window of their own, and nothing outside of it can be pressed.
    const frame = requestAnimationFrame(() =>
      setParent((wanted && document.querySelector('dialog[open]')) || document.body),
    )
    return () => cancelAnimationFrame(frame)
  }, [wanted, tab])
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    if (!root) return
    root.inert = true
    return () => {
      root.inert = false
    }
  }, [])
  useEffect(() => card.current?.focus({ preventScroll: true }), [index, parent])

  const finish = () => {
    onTab(null)
    void run(() => post('settings', { hasSeenGuide: true }))
  }
  if (index < 0 && tab) return null
  if (index < 0)
    return createPortal(
      <Splash onStart={() => setIndex(0)} onSkip={finish} error={error} busy={busy} />,
      document.body,
    )
  if (!step) return null
  const isLast = index === steps.length - 1
  // The card goes where the thing it talks about is not.
  const isLarge = place !== null && layer !== null && place.height > layer.clientHeight * 0.6
  const isAbove =
    place !== null && layer !== null && place.top + place.height / 2 < layer.clientHeight / 2
  const isLow = isLarge || isAbove
  return createPortal(
    <div ref={setLayer} className="guide pointer-events-none fixed inset-0 z-50 overflow-hidden">
      {place ? (
        <div className="guide-hole absolute rounded-2xl" style={place} />
      ) : (
        <div className="absolute inset-0 bg-black/60" />
      )}
      {place && (
        <svg
          key={step.id}
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="guide-pointer absolute size-9"
          style={{
            left: place.left + Math.min(place.width * 0.5, 260),
            top: place.top + Math.min(place.height * 0.5, 120),
          }}
        >
          <path
            d="M4 2 20 11 12.500 13 9.500 20.500Z"
            fill="var(--accent)"
            stroke="white"
            strokeWidth="1.500"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <div
        className={`absolute inset-x-0 flex justify-center p-4 ${place ? (isLow ? 'bottom-0' : 'top-0') : 'inset-y-0 items-center'}`}
      >
        <div
          ref={card}
          key={step.id}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="guide-title"
          aria-describedby="guide-text"
          className="guide-card glass-solid pointer-events-auto relative flex max-w-2xl flex-wrap items-center gap-x-5 rounded-3xl p-4 outline-none sm:flex-nowrap sm:p-5"
        >
          <div className="guide-host">
            <Character agent={HOST} mood={isLast ? 'keen' : 'resting'} model="Your guide" />
          </div>
          <div className="min-w-0 flex-1 basis-64">
            <div className="mb-2 flex items-center gap-3">
              <p className="eyebrow">
                {index + 1} of {steps.length}
              </p>
              <div aria-hidden="true" className="flex flex-1 gap-1">
                {steps.map((item, number) => (
                  <span
                    key={item.id}
                    className={`h-1 flex-1 rounded-sm ${number <= index ? 'bg-violet' : 'bg-well'}`}
                  />
                ))}
              </div>
            </div>
            <h2 id="guide-title" className="text-xl leading-tight font-semibold">
              {step.title}
            </h2>
            <p id="guide-text" className="mt-1.5">
              {step.text}
            </p>
            <Problem>{error}</Problem>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                look="main"
                disabled={busy}
                onClick={() => (isLast ? finish() : setIndex(index + 1))}
              >
                {isLast ? 'Start trading on paper' : 'Next'}
              </Button>
              {index > 0 && <Button onClick={() => setIndex(index - 1)}>Back</Button>}
              {!isLast && (
                <Button disabled={busy} onClick={finish}>
                  Skip
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    parent,
  )
}
