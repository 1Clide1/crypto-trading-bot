import { useState } from 'react'
import type { DeskSnapshot, LaunchpadAccess, LaunchpadRow } from '../../shared/types.ts'
import { LaunchpadName } from './LaunchpadIcon.tsx'
import { Button, Problem, pct, post, share, tone, useAction } from './lib.tsx'

const ACCESS: Record<LaunchpadAccess, string> = { off: 'Off', test: 'Test', full: 'Full' }
const YEAR_DAYS = 365.25
const DAY_MS = 86_400_000

function ageOf(firstRelease: string): string {
  const days = Math.floor((Date.now() - Date.parse(firstRelease)) / DAY_MS)
  return days >= YEAR_DAYS ? `${(days / YEAR_DAYS).toFixed(1)} years` : `${days} days`
}
const dateOf = (firstRelease: string) =>
  new Date(`${firstRelease}T12:00:00Z`).toLocaleDateString([], { dateStyle: 'medium' })

function Row({ row }: { row: LaunchpadRow }) {
  const { error, busy, run } = useAction()
  const [isAsking, setIsAsking] = useState(false)
  const set = (access: LaunchpadAccess) =>
    void run(() => post('launchpads/access', { id: row.id, access })).then(() => setIsAsking(false))
  const choose = (access: LaunchpadAccess) => (access === 'full' ? setIsAsking(true) : set(access))
  return (
    <li className="border-t border-line py-3">
      <div className="grid items-center gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div className="min-w-0">
          <LaunchpadName id={row.id} name={row.name} />
          <p className="text-[13px] text-soft">
            {row.stillActive === null
              ? 'Not known whether it is still active'
              : row.stillActive
                ? 'Active'
                : 'No longer active'}
          </p>
        </div>
        <div>
          {row.firstRelease ? (
            <>
              <span title={row.dateNote}>{dateOf(row.firstRelease)}</span>
              <p className="text-[13px] text-soft">{ageOf(row.firstRelease)} old</p>
            </>
          ) : (
            <span title={row.dateNote}>Date unknown</span>
          )}
          {row.sourceUrl && (
            <a
              href={row.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[13px] underline"
            >
              Source
            </a>
          )}
        </div>
        <div>
          <span>
            <b>{row.coinsNow}</b> coins over $1M now
          </span>
          <p className="text-[13px] text-soft">
            {row.avgPct === null ? (
              'No results yet'
            ) : (
              <>
                <span className={tone(row.avgPct)}>{pct(row.avgPct)}</span> on average,{' '}
                {share(row.wonPct)} won, {row.measured} coins
              </>
            )}
          </p>
        </div>
        <div role="group" aria-label={`${row.name}: which coins to use`} className="flex gap-1">
          {(Object.keys(ACCESS) as LaunchpadAccess[]).map((access) => (
            <button
              key={access}
              type="button"
              aria-pressed={row.access === access}
              disabled={busy}
              onClick={() => row.access !== access && choose(access)}
              className={`min-h-10 rounded-full px-4 font-medium ${row.access === access ? (access === 'off' ? 'bg-well text-ink' : access === 'test' ? 'bg-sky text-on-fill' : 'bg-mint text-on-fill') : 'text-soft hover:bg-well'}`}
            >
              {ACCESS[access]}
            </button>
          ))}
        </div>
      </div>
      {isAsking && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl bg-well px-4 py-3">
          <p className="min-w-0 flex-1 basis-64">
            Use coins from <b>{row.name}</b> with the paper balance, and with real money once that
            is unlocked?
          </p>
          <Button look="main" disabled={busy} onClick={() => set('full')}>
            Yes, switch to Full
          </Button>
          <Button onClick={() => setIsAsking(false)}>Cancel</Button>
        </div>
      )}
      <Problem>{error}</Problem>
    </li>
  )
}

/** Which launchpads the agents may use. Only the user changes these switches. */
export function Launchpads({ desk }: { desk: DeskSnapshot }) {
  return (
    <div>
      <h2 className="text-2xl leading-tight font-semibold">Launchpads</h2>
      <p className="mt-2 max-w-prose">
        Older launchpads have a longer track record. That does not make their coins safe.
      </p>
      <ul className="mt-3 max-w-prose list-disc space-y-1 pl-5 text-soft">
        <li>
          <b className="text-ink">Off:</b> its coins are never shown, judged, followed or bought.
        </li>
        <li>
          <b className="text-ink">Test:</b> shown with the label “Watch only” and followed without
          money.
        </li>
        <li>
          <b className="text-ink">Full:</b> may be bought with the paper balance.
        </li>
      </ul>
      <p className="mt-3 max-w-prose text-soft">
        Switching one off stops new buys at once. Open trades keep their stops. No coin under
        $1,000,000 is ever bought, and a coin stays out until its launchpad is known.
      </p>
      <ul className="mt-5">
        {desk.launchpads.map((row) => (
          <Row key={row.id} row={row} />
        ))}
      </ul>
    </div>
  )
}
