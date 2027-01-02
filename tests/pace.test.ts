import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { paceAfter } from '../server/engine/http.ts'
import { holds } from './properties/check.ts'

it('asks slower after a refusal, never faster than usual, and never stops asking', async () => {
  await holds(fc.array(fc.boolean(), { maxLength: 200 }), (refusals) => {
    const state = { pace: 1 }
    for (const isRefused of refusals) {
      const before = state.pace
      state.pace = paceAfter(before, isRefused)
      expect(state.pace).toBeGreaterThanOrEqual(1)
      expect(state.pace).toBeLessThanOrEqual(4)
      if (isRefused && before < 4) expect(state.pace).toBeGreaterThan(before)
      if (!isRefused) expect(state.pace).toBeLessThanOrEqual(before)
    }
  })
})
it('finds a pace that a source allows, and is then hardly ever refused', () => {
  const allowed = 2.2
  const state = { pace: 1, refused: 0 }
  for (const turn of Array.from({ length: 400 }).keys()) {
    const isRefused = state.pace < allowed
    if (isRefused && turn > 20) state.refused++
    state.pace = paceAfter(state.pace, isRefused)
  }
  expect(state.refused / 380).toBeLessThan(0.1)
})
