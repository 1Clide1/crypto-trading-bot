import { describe, expect, it } from 'vitest'
import { launchpadRows } from '../server/launchpadRows.ts'
import { LAUNCHPADS, idForLabel, nameOfLaunchpad } from '../shared/launchpads.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'

describe('the list of launchpads', () => {
  const rowsWith = (launchpads: Record<string, 'off' | 'test' | 'full'>, ids: string[] = []) =>
    launchpadRows(
      ids.map((launchpadId) => candidate({ mint: launchpadId, launchpadId })),
      [],
      { ...DEFAULT_SETTINGS, launchpads },
    ).map(({ id }) => id)
  it('has no second Raydium and no second Moonit, also when they were saved before', () => {
    const rows = rowsWith({ 'new:Raydium': 'off', 'new:moonit': 'off', 'new:ember': 'off' })
    expect(rows).toContain('raydium-launchlab')
    expect(rows).toContain('new:ember')
    expect(rows).not.toContain('new:Raydium')
    expect(rows).not.toContain('new:moonit')
    expect(new Set(rows).size).toBe(rows.length)
  })
  it('takes the new name of a launchpad for the same one, and Raydium alone for none', () => {
    expect(idForLabel('moonit')).toBe('moonshot')
    expect(idForLabel('Raydium')).toBeNull()
    expect(idForLabel('raydium-launchlab')).toBe('raydium-launchlab')
    expect(idForLabel('something else')).toBe('new:something else')
  })
  it('keeps other names out of the name, and still knows them', () => {
    for (const { name } of LAUNCHPADS) expect(name).not.toMatch(/[()]/)
    expect(LAUNCHPADS.find(({ id }) => id === 'letsbonk')).toMatchObject({
      ...{ name: 'Bonk', alsoKnownAs: 'Also known as letsbonk.fun' },
    })
    expect(nameOfLaunchpad('letsbonk.fun')).toBe('Bonk')
  })
})
