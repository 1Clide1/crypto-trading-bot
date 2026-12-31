import { MIN_MCAP_USD } from '../shared/coinRules.ts'
import { LAUNCHPADS, isGone, sortLaunchpads } from '../shared/launchpads.ts'
import type { Launchpad } from '../shared/launchpads.ts'
import type { Candidate, GroupRecord, LaunchpadRow, Settings } from '../shared/types.ts'

const newlySeen = (id: string): Launchpad => ({
  id,
  name: id.replace(/^new:/, ''),
  jupiterLabel: id.replace(/^new:/, ''),
  firstRelease: null,
  dateNote: 'Newly reported by Jupiter. Its first day is not known.',
  sourceUrl: '',
  stillActive: true,
  defaultAccess: 'off',
})

/** Every launchpad the app knows or has just met, oldest first, with its coins and results. */
export function launchpadRows(
  coins: Candidate[],
  records: GroupRecord[],
  settings: Settings,
): LaunchpadRow[] {
  const known = new Set(LAUNCHPADS.map(({ id }) => id))
  const met = [
    ...coins.flatMap(({ launchpadId }) => launchpadId ?? []),
    ...Object.keys(settings.launchpads),
  ]
  const added = [...new Set(met)].filter((id) => !known.has(id) && !isGone(id)).map(newlySeen)
  return sortLaunchpads([...LAUNCHPADS, ...added]).map((entry) => {
    const record = records.find(({ label }) => label === entry.name)
    return {
      id: entry.id,
      name: entry.name,
      firstRelease: entry.firstRelease,
      dateNote: entry.dateNote,
      sourceUrl: entry.sourceUrl || null,
      stillActive: entry.stillActive,
      access: settings.launchpads[entry.id] ?? 'off',
      coinsNow: coins.filter(
        ({ launchpadId, mcapUsd }) => launchpadId === entry.id && mcapUsd >= MIN_MCAP_USD,
      ).length,
      measured: record?.measured ?? 0,
      avgPct: record?.avgPct ?? null,
      wonPct: record?.wonPct ?? null,
    }
  })
}
