import { useEffect, useState } from 'react'
import type { Improvement } from '../../shared/types.ts'
import { get, pct, tone } from './lib.tsx'

const decisions = { kept: 'Kept', rejected: 'Rejected', undone: 'Undone' } as const
const result = (value: number | null) =>
  value === null ? 'Unknown' : <span className={tone(value)}>{pct(value, 2)}</span>

export function Changes({ rows }: { rows: Improvement[] | null | undefined }) {
  if (rows === undefined) return <p className="text-soft">Loading changes.</p>
  if (rows === null) return <p className="text-soft">Change history unavailable.</p>
  if (!rows.length)
    return (
      <p className="text-soft">
        No changes tried yet. The desk needs enough price history to compare selling rules.
      </p>
    )
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full text-left">
        <thead className="text-[13px] text-soft">
          <tr>
            {['Strategy', 'Change tried', 'Before', 'After', 'Decision and reason'].map((label) => (
              <th key={label} className="py-2 pr-4 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows
            .toSorted((left, right) => right.at - left.at)
            .map((row) => (
              <tr key={row.id} className="border-t border-line align-top">
                <td className="py-2 pr-4">
                  <b>{row.strategy}</b>
                  <span className="block text-[13px] text-soft">
                    {new Date(row.at).toLocaleString()}
                  </span>
                </td>
                <td className="min-w-40 py-2 pr-4">{row.idea}</td>
                <td className="py-2 pr-4 whitespace-nowrap">{result(row.beforePct)}</td>
                <td className="py-2 pr-4 whitespace-nowrap">{result(row.averagePct)}</td>
                <td className="min-w-48 py-2">
                  <b>{decisions[row.status]}</b>
                  <span className="block text-[13px] text-soft">{row.why}</span>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  )
}

export function ChangeHistory({ connected }: { connected: boolean }) {
  const [rows, setRows] = useState<Improvement[] | null>()
  useEffect(() => {
    if (!connected) return
    const request = { active: true }
    const load = () =>
      void get<Improvement[]>('improvements').then(
        (data) => {
          if (request.active) setRows(data)
        },
        () => {
          if (request.active) setRows(null)
        },
      )
    load()
    const timer = setInterval(load, 60000)
    return () => {
      request.active = false
      clearInterval(timer)
    }
  }, [connected])
  return <Changes rows={connected ? rows : null} />
}
