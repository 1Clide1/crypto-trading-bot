import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, expect } from 'vitest'
import type { Improvement } from '../shared/types.ts'
import { Changes } from '../web/src/Changes.tsx'

const render = (rows: Improvement[]) => renderToStaticMarkup(createElement(Changes, { rows }))

it('distinguishes missing history from an empty result and a failed request', () => {
  expect(render([])).toMatch(/price history/)
  expect(renderToStaticMarkup(createElement(Changes, { rows: null }))).toContain('unavailable')
  expect(renderToStaticMarkup(createElement(Changes, { rows: undefined }))).toContain('Loading')
})
it('shows each attempt newest first, preserving its reason and unknown results', () => {
  const rows: Improvement[] = (['kept', 'undone', 'rejected'] as const).map((status, index) => ({
    id: status,
    at: index * 1000,
    strategy: 'Paper',
    idea: `Trial ${index}`,
    status,
    why: `Reason ${index}`,
    beforePct: index === 0 ? 0 : null,
    averagePct: index === 1 ? -1.25 : 2.5,
  }))
  const page = render(rows)
  expect(page.indexOf('Trial 2')).toBeLessThan(page.indexOf('Trial 1'))
  expect(page.indexOf('Trial 1')).toBeLessThan(page.indexOf('Trial 0'))
  for (const row of rows) {
    expect(page).toContain(row.idea)
    expect(page).toContain(row.why)
    expect(page.toLowerCase()).toContain(row.status)
  }
  expect(page.match(/Unknown/g)).toHaveLength(2)
  expect(page).toContain('0.00%')
  expect(page).toContain('−1.25%')
  expect(page).toContain('+2.50%')
  expect(rows[0]?.status).toBe('kept')
})
