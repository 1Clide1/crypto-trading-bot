import { useEffect, useState } from 'react'
import { PERIOD_UNITS, daysCovered } from '../../shared/periods.ts'
import type { PeriodResult, PeriodSource, PeriodUnit } from '../../shared/periods.ts'
import { ColumnChart } from './Charts.tsx'
import { get, pct, share, signed, tone } from './lib.tsx'

const UNIT: Record<PeriodUnit, string> = {
  hour: 'Hour',
  day: 'Day',
  month: 'Month',
  year: 'Year',
  all: 'All time',
}
const SOURCE: Record<PeriodSource, string> = {
  pool: 'Paper trades with the pool',
  followed: 'Coins followed without money',
}
const FORMAT: Record<Exclude<PeriodUnit, 'all'>, Intl.DateTimeFormatOptions> = {
  hour: { weekday: 'short', hour: 'numeric' },
  day: { month: 'short', day: 'numeric' },
  month: { month: 'short', year: 'numeric' },
  year: { year: 'numeric' },
}
const nameOf = ({ unit, startsAt }: PeriodResult) =>
  unit === 'all' ? 'All time' : new Date(startsAt).toLocaleString([], FORMAT[unit])

function Total({ result }: { result: PeriodResult }) {
  const days = daysCovered(result)
  return (
    <p className="mt-1">
      <b className={tone(result.averagePct)}>{pct(result.averagePct, 2)}</b> per trade,{' '}
      {share((result.won / result.trades) * 100)} won, {result.trades} trades
      {result.netUsd !== null && (
        <>
          , <b className={tone(result.netUsd)}>{signed(result.netUsd)}</b>
        </>
      )}
      <span className="text-soft">
        {' '}
        based on {days} {days === 1 ? 'day' : 'days'}
      </span>
    </p>
  )
}

/** Results per hour, day, month and year. The two kinds are shown apart and never added up. */
export function Periods() {
  const [results, setResults] = useState<PeriodResult[]>([])
  const [unit, setUnit] = useState<PeriodUnit>('day')
  useEffect(() => {
    const load = () => void get<PeriodResult[]>('periods').then(setResults, () => null)
    load()
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div>
      <div role="group" aria-label="Show results per" className="flex flex-wrap gap-1">
        {PERIOD_UNITS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={unit === option}
            onClick={() => setUnit(option)}
            className={`min-h-9 cursor-pointer rounded-full px-3 font-medium ${
              unit === option ? 'bg-ink text-panel' : 'text-soft hover:text-ink'
            }`}
          >
            {UNIT[option]}
          </button>
        ))}
      </div>
      {(['pool', 'followed'] as const).map((source) => {
        const own = results
          .filter((result) => result.source === source && result.unit === unit)
          .toReversed()
        const latest = own.at(-1)
        return (
          <div key={source} className="mt-4">
            <h4 className="font-semibold">{SOURCE[source]}</h4>
            {!latest && <p className="text-soft">None finished yet.</p>}
            {latest && unit === 'all' && <Total result={latest} />}
            {latest && unit !== 'all' && (
              <ColumnChart
                label={`${SOURCE[source]}, per ${unit}`}
                hint="The average result of a trade, after costs. Point at a column for more."
                columns={own.map((result) => ({
                  key: String(result.startsAt),
                  name: nameOf(result),
                  value: result.averagePct,
                  text: `${nameOf(result)}: ${pct(result.averagePct, 2)} per trade, ${result.won} of ${result.trades} won${
                    result.netUsd === null ? '' : `, ${signed(result.netUsd)}`
                  }${unit === 'year' ? `, based on ${daysCovered(result)} days` : ''}.`,
                }))}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
