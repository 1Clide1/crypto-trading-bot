import type { DeskSnapshot } from '../../shared/types.ts'
import { currentStep, STEPS } from './activity.ts'
import { boughtByBot } from './boughtByBot.ts'
import { TraderBadge } from './Agents.tsx'
import { Terminal } from './Terminal.tsx'
import { Button, TINT, Problem, nameOf, post, useAction, useNow } from './lib.tsx'

/** The trading screen, who is working it, and the last thing an agent did. */
export function View({ desk, theme }: { desk: DeskSnapshot; theme: string }) {
  const { error, busy, run } = useAction()
  const mine = desk.control === 'user'
  const step = desk.pilotSteps[0]
  const current = currentStep(desk, useNow())
  const [decision] = desk.decisions
  const detail =
    current.step === 'Buying or skipping' && decision && boughtByBot(decision)
      ? `${decision.symbol} / Bought by the bot. ${decision.reason}`
      : current.detail
  return (
    <section
      aria-label="Trading screen"
      data-guide="feed"
      className="terminal glass flex w-full min-w-0 flex-col overflow-hidden rounded-2xl max-xl:min-h-[26rem]"
    >
      <header
        role="status"
        className={`flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 ${mine ? 'bg-pink text-on-fill' : ''}`}
      >
        <TraderBadge mine={mine} trader={desk.settings.trader} />
        <div className="min-w-0 flex-1 basis-64">
          <ol
            className="flex flex-wrap items-center gap-x-1 gap-y-1 text-[13px] font-medium"
            aria-label="Current step"
          >
            {STEPS.map((label, index) => (
              <li key={label} className="flex items-center gap-1">
                {index > 0 && (
                  <span aria-hidden="true" className="opacity-50">
                    ›
                  </span>
                )}
                <span
                  aria-current={current.step === label ? 'step' : undefined}
                  className={
                    current.step === label
                      ? 'rounded-md bg-violet px-2 py-1 text-on-fill'
                      : mine
                        ? ''
                        : 'text-soft'
                  }
                >
                  {label}
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-1 text-sm font-medium">
            {desk.settings.trader === 'bot' && current.step === 'Checking'
              ? 'Checking the strategy rules and coin facts.'
              : detail}
          </p>
        </div>
        <span data-guide="take-over" className="pc-only">
          <Button
            look={mine ? 'solid' : 'main'}
            disabled={busy || !desk.running}
            onClick={() => void run(() => post(mine ? 'desk/hand-back' : 'desk/take-over'))}
          >
            {mine
              ? desk.settings.trader === 'bot'
                ? 'Hand back to bot'
                : 'Hand back to agents'
              : 'Take over'}
          </Button>
        </span>
        <Problem>{error}</Problem>
      </header>
      <Terminal desk={desk} theme={theme} />
      {step && (
        <p className="terminal-event border-t border-line px-4 py-2 text-[13px]" aria-live="polite">
          <b className={TINT[step.provider]}>{nameOf(step.provider, desk)}</b> <b>{step.text}.</b>{' '}
          {step.reason} <span className="text-soft">{step.result}.</span>
        </p>
      )}
    </section>
  )
}
