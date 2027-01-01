import { useEffect, useState } from 'react'
import { RULES } from '../../shared/playbook.ts'
import type { ResultRow, VersionResults } from '../../shared/resultVersions.ts'
import { get, pct, tone } from './lib.tsx'

export function comparison(results: VersionResults[], selected: string) {
  const versions = results.toSorted((left, right) => left.at - right.at)
  const titles = [...new Set(versions.flatMap(({ groups }) => groups.map((group) => group.title)))]
  const title = titles.includes(selected) ? selected : titles[0]
  const columns = versions.map(({ groups, version }) => {
    const rows = groups.find((group) => group.title === title)?.rows ?? []
    return { version, rows: new Map(rows.map((row) => [row.name, row])) }
  })
  const names = [...new Set(columns.flatMap((column) => [...column.rows.keys()]))]
  return { titles, title, columns, names }
}

export function resultCell(row: ResultRow | undefined) {
  const average = row?.averagePct ?? null
  const needsMore =
    row !== undefined && (row.measured < RULES.enoughCoins || row.verdict === 'needs more data')
  return {
    value: pct(average, 2),
    color: needsMore || average === null ? 'text-soft' : tone(average),
    count: row ? `${row.measured} ${row.measured === 1 ? 'coin' : 'coins'}` : null,
    needsMore,
  }
}

export function ResultVersions() {
  const [results, setResults] = useState<VersionResults[] | 'error' | null>(null)
  const [selected, select] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const load = () =>
      void get<VersionResults[]>('result-versions').then(
        (data) => {
          if (!controller.signal.aborted) setResults(data)
        },
        () => {
          if (!controller.signal.aborted) setResults('error')
        },
      )
    load()
    const timer = setInterval(load, 60000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])
  if (results === null) return <p role="status">Loading results…</p>
  if (results === 'error')
    return <p role="alert">Couldn’t load results. Trying again in a minute.</p>
  const { titles, title, columns, names } = comparison(results, selected)
  if (!titles.length) return <p>No results saved by version yet.</p>
  return (
    <>
      <div role="group" aria-label="Compare results by" className="flex flex-wrap gap-1">
        {titles.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={title === option}
            onClick={() => select(option)}
            className={`min-h-9 cursor-pointer rounded-full px-3 font-medium ${title === option ? 'bg-ink text-panel' : 'text-soft hover:text-ink'}`}
          >
            {option}
          </button>
        ))}
      </div>
      {!names.length ? (
        <p className="mt-3">No coins recorded for this group yet.</p>
      ) : (
        <>
          <p className="my-3 text-soft">
            Average gain or loss after costs. We need at least {RULES.enoughCoins} coins to judge a
            result.
          </p>
          <div className="overflow-x-auto">
            <table
              className="w-full bg-panel text-right tabular-nums"
              aria-label={`${title} by app version, oldest first`}
            >
              <thead>
                <tr className="text-soft">
                  <th scope="col" className="sticky left-0 bg-panel py-2 text-left">
                    {title}
                  </th>
                  {columns.map(({ version }) => (
                    <th scope="col" className="min-w-32 px-3" key={version}>
                      {version}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {names.map((name) => (
                  <tr className="border-t border-line" key={name}>
                    <th
                      scope="row"
                      className="sticky left-0 max-w-36 bg-panel py-3 pr-2 text-left wrap-anywhere"
                    >
                      {name}
                    </th>
                    {columns.map(({ version, rows }) => {
                      const cell = resultCell(rows.get(name))
                      return (
                        <td key={version} className="px-3 py-2">
                          <b className={cell.color}>{cell.value}</b>
                          <div className="text-xs text-soft">
                            {cell.count}
                            {cell.needsMore && <div>needs more data</div>}
                          </div>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}
