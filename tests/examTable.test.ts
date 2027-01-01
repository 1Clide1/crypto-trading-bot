import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { expect, it } from 'vitest'
import { JOBS } from '../shared/exams.ts'
import type { ExamResult } from '../shared/exams.ts'
import { Exams } from '../web/src/Exams.tsx'

const result = (over: Partial<ExamResult>): ExamResult => ({
  ...{ model: 'Qwen3.5-4B', job: 'judge', together: 1, asked: 20, right: 18, unusable: 0 },
  ...{ usualMs: 1_500, slowMs: 2_000, at: 1, example: null, ...over },
})
const show = (results: ExamResult[]) =>
  renderToStaticMarkup(
    createElement(Exams, { results, isLocal: (model: string) => model.startsWith('Qwen') }),
  )

it('shows each job as passed, failed or not examined yet, never as zero', () => {
  const page = show([result({}), result({ job: 'screen', right: 5, example: 'wait' })])
  expect(page).toContain('✓ 18/20')
  expect(page).toContain('✕ 5/20')
  expect(page).toContain('First mistake: wait')
  expect(page.split('not yet')).toHaveLength(JOBS.length - 2 + 1)
})
it('keeps cloud and local models apart, and uses the newest exam', () => {
  const page = show([
    ...[result({ right: 20 }), result({ model: 'claude-sonnet-5-6', right: 15 })],
    result({ right: 6, at: 2 }),
  ])
  expect(page.indexOf('Claude Sonnet')).toBeLessThan(page.indexOf('Qwen3.5 4B'))
  expect(page).toContain('6/20')
  expect(page).not.toContain('20/20')
})
it('says when there is nothing yet', () => {
  expect(show([])).toContain('No model was examined yet')
})

it.each(['sonnet', 'haiku', 'opus'])('names Claude and draws its rays for %s', (model) => {
  const page = show([result({ model })])
  expect(page).toContain('Claude ' + model.charAt(0).toUpperCase() + model.slice(1))
  expect(page).toContain('rotate(45')
})
