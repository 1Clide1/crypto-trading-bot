import type { CheckStatus, DeskSnapshot } from '../../shared/types.ts'
import { Button, Problem, post, useAction, when } from './lib.tsx'

const GROUPS: Record<CheckStatus, { title: string; tone: string; mark: string }> = {
  'not-working': { title: 'Not working', tone: 'text-down', mark: '✕' },
  'not-enough-data': { title: 'Resting, or too early to say', tone: 'text-soft', mark: '–' },
  working: { title: 'Working', tone: 'text-up', mark: '✓' },
}

/** Whether every part of the app does what it should. What does not comes first. */
export function SystemCheck({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const { at, isRunning, parts } = desk.systemCheck
  const broken = parts.filter(({ status }) => status === 'not-working').length
  const headline = isRunning
    ? 'Checking every part'
    : at === null
      ? 'Not checked since the start'
      : broken
        ? `${broken} of ${parts.length} parts ${broken === 1 ? 'does' : 'do'} not work`
        : 'Every part that can be checked works'
  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-xl font-semibold">{headline}</h2>
          <p className="max-w-prose text-soft">
            Runs a few minutes after every start and once a day. It buys and sells on a made-up
            market with a memory of its own and the usual settings, so nothing of it counts in your
            results. No model is asked, and no money is used.
          </p>
          {at !== null && <p className="mt-1 text-[13px] text-soft">Last check: {when(at)}</p>}
        </div>
        <Button
          look="main"
          disabled={busy || isRunning}
          onClick={() => void run(() => post('system/check'))}
        >
          {isRunning ? 'Checking' : 'Check now'}
        </Button>
      </section>
      <Problem>{error}</Problem>
      {(Object.keys(GROUPS) as CheckStatus[]).map((status) => {
        const own = parts.filter((part) => part.status === status)
        const { title, tone, mark } = GROUPS[status]
        return own.length ? (
          <section key={status}>
            <h3 className={`text-lg font-semibold ${tone}`}>
              {title} ({own.length})
            </h3>
            <ul>
              {own.map(({ part, reason }) => (
                <li key={part} className="flex gap-3 border-t border-line py-2">
                  <b aria-hidden="true" className={`w-4 shrink-0 text-center ${tone}`}>
                    {mark}
                  </b>
                  <span className="min-w-0">
                    <b>{part}</b>
                    <span className="block text-[13px] text-soft">{reason}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null
      })}
    </div>
  )
}
