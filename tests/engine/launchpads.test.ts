import { describe, expect, it } from 'vitest'
import { LAUNCHPADS, sortLaunchpads } from '../../shared/launchpads.ts'

describe('launchpads', () => {
  it('sorts from oldest to newest and leaves unknown dates last', () => {
    const sorted = sortLaunchpads(LAUNCHPADS)
    const dated = sorted.filter((row) => row.firstRelease !== null)
    const unknown = sorted.filter((row) => row.firstRelease === null)
    expect(sorted.slice(0, dated.length)).toEqual(dated)
    expect(sorted.slice(dated.length)).toEqual(unknown)
    expect(dated.map((row) => row.firstRelease)).toEqual(
      [...dated.map((row) => row.firstRelease)].sort(),
    )
    expect(unknown.map((row) => row.id)).toEqual(
      LAUNCHPADS.filter((row) => row.firstRelease === null).map((row) => row.id),
    )
  })

  it('keeps the starting defaults and confirmed Jupiter labels', () => {
    const byId = Object.fromEntries(LAUNCHPADS.map((row) => [row.id, row]))
    expect(byId['pump-fun']?.defaultAccess).toBe('full')
    expect(byId['letsbonk']?.defaultAccess).toBe('test')
    expect(byId['bags']?.jupiterLabel).toBe('bags.fun')
    expect(byId['believe']?.jupiterLabel).toBe('Believe')
    expect(byId['boop']?.jupiterLabel).toBeNull()
    expect(byId['heaven']?.firstRelease).toBe('2025-08-15')
  })
})
