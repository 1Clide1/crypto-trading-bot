import { expect, test } from 'vitest'
import * as fc from 'fast-check'
import { RULES } from '../shared/playbook.ts'
import type { ResultRow } from '../shared/resultVersions.ts'
import { comparison, resultCell } from '../web/src/ResultVersions.tsx'
import { holds } from './properties/check.ts'

const row = (name: string, averagePct: number | null): ResultRow => ({
  name,
  averagePct,
  measured: RULES.enoughCoins,
  wonPct: null,
  verdict: averagePct === null ? 'needs more data' : averagePct > 0 ? 'makes money' : 'loses money',
})

test('matches names across changing ranks, missing groups and versions', () => {
  const earlier = {
    version: '1.9',
    at: 1,
    groups: [{ title: 'Strategies', rows: [row('First', 2), row('Second', 1)] }],
  }
  const later = {
    version: '1.10',
    at: 2,
    groups: [
      { title: 'Strategies', rows: [row('Second', 3), row('Third', 0)] },
      { title: 'Launchpads', rows: [row('First', -2)] },
    ],
  }
  const data = [later, earlier]
  const { columns, names } = comparison(data, '')
  expect(columns.map((column) => column.version)).toEqual(['1.9', '1.10'])
  expect(
    names.map((name) => columns.map((column) => resultCell(column.rows.get(name)).value)),
  ).toEqual([
    ['+2.00%', 'unknown'],
    ['+1.00%', '+3.00%'],
    ['unknown', '0.00%'],
  ])
  expect(
    comparison(data, 'Launchpads').columns.map(
      (column) => resultCell(column.rows.get('First')).value,
    ),
  ).toEqual(['unknown', '−2.00%'])
  expect(comparison([], '').names).toEqual([])
  expect(resultCell(undefined).count).toBeNull()
  expect(resultCell(row('First', null)).value).toBe('unknown')
})

test('only gives a gain or loss colour to a known result with enough coins', async () => {
  const cases = { small: 0, large: 0 }
  await holds(fc.integer({ min: 0, max: RULES.enoughCoins * 2 }), (measured) => {
    const small = measured < RULES.enoughCoins
    cases[small ? 'small' : 'large']++
    for (const average of [-1, 1]) {
      const cell = resultCell({ ...row('Example', average), measured })
      expect(cell.needsMore).toBe(small)
      expect(cell.color).toBe(small ? 'text-soft' : average > 0 ? 'text-up' : 'text-down')
    }
  })
  expect(Math.min(cases.small, cases.large)).toBeGreaterThan(50)
})
