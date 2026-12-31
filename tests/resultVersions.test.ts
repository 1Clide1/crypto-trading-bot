import * as fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resultVersions, saveVersion } from '../server/db/resultVersions.ts'
import { Store } from '../server/store.ts'
import { RULES } from '../shared/playbook.ts'
import { resultsNow } from '../shared/resultVersions.ts'
import type { GroupRecord, OriginRecord } from '../shared/types.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { between, holds } from './properties/check.ts'

const record = (label: string, measured: number, avgPct: number | null): GroupRecord => ({
  ...{ label, measured, avgPct, following: 0, wonPct: avgPct === null ? null : 50 },
})
const launchpadsOf = (launchpads: GroupRecord[]) => {
  const origins: OriginRecord = { launchpads, bundles: [], listings: [], newListings: [] }
  return resultsNow([], origins, String).find(({ title }) => title === 'Launchpads')!.rows
}

describe('what works and what does not', () => {
  it('says so only when enough was measured, and never takes unknown for zero', () => {
    const enough = RULES.enoughCoins
    const rows = launchpadsOf([
      ...[record('Lucky', enough - 1, 90), record('Loses', enough, -2)],
      ...[record('Unknown', enough, null), record('Works', enough, 1), record('Better', 40, 3)],
    ])
    expect(rows.map(({ name, verdict }) => [name, verdict])).toEqual([
      ...[
        ['Better', 'makes money'],
        ['Works', 'makes money'],
        ['Loses', 'loses money'],
      ],
      ...[
        ['Unknown', 'needs more data'],
        ['Lucky', 'needs more data'],
      ],
    ])
    expect(rows.find(({ name }) => name === 'Unknown')?.averagePct).toBeNull()
  })
  it('every group is in the list once, whatever its results', () =>
    holds(
      fc.array(
        fc.record({ measured: fc.integer({ min: 0, max: 60 }), avgPct: between(-100, 100) }),
        { maxLength: 12 },
      ),
      (groups) => {
        const rows = launchpadsOf(
          groups.map(({ measured, avgPct }, index) => record(`Pad${index}`, measured, avgPct)),
        )
        expect(new Set(rows.map(({ name }) => name)).size).toBe(groups.length)
        for (const { measured, averagePct, verdict } of rows)
          expect(verdict === 'needs more data').toBe(
            measured < RULES.enoughCoins || averagePct === null,
          )
      },
    ))
})

describe('results of every version', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('keeps the last day of each version, and leaves the settings of the user alone', async () => {
    const { database } = postgres.connect()
    const groups = (measured: number) => [
      { title: 'Launchpads', rows: launchpadsOf([record('Pad', measured, 1)]) },
    ]
    const day = 24 * 60 * 60_000
    const save = (version: string, at: number, measured: number) =>
      saveVersion(database, { version, at, groups: groups(measured) })
    await save('0.16.0', day, 5)
    await save('0.16.0', 2 * day, 25)
    await save('0.17.0', 3 * day, 30)
    await postgres.run(`insert into settings values ('results-broken', '"x"', now())`)
    const found = await resultVersions(database)
    expect(found.map(({ version, at }) => [version, at / day])).toEqual([
      ...[
        ['0.17.0', 3],
        ['0.16.0', 2],
      ],
    ])
    expect(found[1]!.groups[0]!.rows[0]).toMatchObject({ measured: 25, verdict: 'makes money' })
    const store = new Store(':memory:', { database })
    await store.open()
    expect(store.settings().poolStartUsd).toBe(100)
    await store.close()
  })
})
