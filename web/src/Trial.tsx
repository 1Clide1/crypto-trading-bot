import { useEffect, useState } from 'react'
import { PAPER_DAYS, TRIAL_DAYS, trialDay } from '../../shared/trial.ts'
import type { DeskSnapshot } from '../../shared/types.ts'
import { Button, Problem, get, post, useAction, useNow, when } from './lib.tsx'

const titleOf = (name: string) => {
  const [, day = '?', kind = ''] = /^report-day-(\d+)\.(\w+)$/.exec(name) ?? []
  return `Day ${day}, ${kind === 'pdf' ? 'PDF' : 'web page'}`
}

/** Two weeks that show whether the desk earns anything, with a report that says so plainly. */
export function Trial({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const [reports, setReports] = useState<{ name: string; at: number }[]>([])
  const now = useNow()
  const { trialStartedAt } = desk.settings
  const day = trialDay(trialStartedAt, now)
  const load = () => void get<typeof reports>('reports').then(setReports, () => {})
  useEffect(load, [])
  return (
    <div className="space-y-3">
      <p className="max-w-prose">
        {day === null
          ? `Two weeks: ${PAPER_DAYS} days with play money, then ${TRIAL_DAYS - PAPER_DAYS} more in which you may turn on real money yourself. A report comes after each week and says plainly whether it works.`
          : day > TRIAL_DAYS
            ? `The trial is over. Trading on paper goes on, with a report every week.`
            : `Day ${day} of ${TRIAL_DAYS}. ${day <= PAPER_DAYS ? 'Play money only.' : 'The second week. Real money stays off unless you turn it on yourself.'}`}
      </p>
      <div className="pc-only flex flex-wrap gap-2">
        {day === null ? (
          <Button
            look="main"
            disabled={busy}
            onClick={() => void run(() => post('settings', { trialStartedAt: Date.now() }))}
          >
            Start the trial
          </Button>
        ) : (
          <Button
            look="main"
            disabled={busy}
            onClick={() => void run(() => post('report/make')).then(load)}
          >
            {busy ? 'Writing the report' : 'Make a report now'}
          </Button>
        )}
      </div>
      <Problem>{error}</Problem>
      {reports.length > 0 && (
        <ul>
          {reports.map(({ name, at }) => (
            <li key={name} className="flex flex-wrap gap-x-4 border-t border-line py-1.5">
              <a
                className="font-medium underline underline-offset-4"
                href={`/api/report?name=${name}`}
                target="_blank"
                rel="noreferrer"
              >
                {titleOf(name)}
              </a>
              <span className="text-soft">{when(at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
