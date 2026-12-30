import type { DeskSnapshot } from '../../shared/types.ts'
import { Terminal } from './Terminal.tsx'
import { Button, MODEL, Problem, post, useAction } from './lib.tsx'

/** The trading screen, who is working it, and the last thing an agent did. */
export function View({ desk, theme }: { desk: DeskSnapshot; theme: string }) {
  const { error, busy, run } = useAction()
  const mine = desk.control === 'user'
  const step = desk.pilotSteps[0]
  return (
    <section
      aria-label="Trading screen"
      className="glass flex min-h-[26rem] w-full min-w-0 flex-col overflow-hidden rounded-3xl"
    >
      <header
        role="status"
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
      <Terminal desk={desk} theme={theme} />
      {step && (
        <p className="border-t border-line px-4 py-2 text-[13px]" aria-live="polite">
          <b className={step.provider === 'claude' ? 'text-claude' : 'text-grok'}>
            {MODEL[step.provider]}
          </b>{' '}
          <b>{step.text}.</b> {step.reason} <span className="text-soft">{step.result}.</span>
        </p>
      )}
    </section>
  )
}
