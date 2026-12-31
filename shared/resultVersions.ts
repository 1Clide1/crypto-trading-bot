import { RULES } from './playbook.ts'
import type { GroupRecord, OriginRecord, StrategyRecord } from './types.ts'

/** What is known about one group of coins or trades, after costs. */
export type Verdict = 'makes money' | 'loses money' | 'needs more data'
export interface ResultRow {
  name: string
  measured: number
  averagePct: number | null
  wonPct: number | null
  verdict: Verdict
}
export interface ResultGroup {
  title: string
  rows: ResultRow[]
}
/** Everything the desk had measured by the last day of one version of the app. */
export interface VersionResults {
  version: string
  at: number
  groups: ResultGroup[]
}

function rowOf(
  name: string,
  { measured, avgPct, wonPct }: Pick<GroupRecord, 'measured' | 'avgPct' | 'wonPct'>,
): ResultRow {
  const isKnown = measured >= RULES.enoughCoins && avgPct !== null
  return {
    ...{ name, measured, averagePct: avgPct, wonPct },
    verdict: !isKnown ? 'needs more data' : avgPct > 0 ? 'makes money' : 'loses money',
  }
}

/** The best known ones first, and what is not known yet at the end, whatever it seems to make. */
const ORDER: Verdict[] = ['makes money', 'loses money', 'needs more data']
const inOrder = (rows: ResultRow[]) =>
  rows.toSorted(
    (left, right) =>
      ORDER.indexOf(left.verdict) - ORDER.indexOf(right.verdict) ||
      (left.verdict === 'needs more data'
        ? right.measured - left.measured
        : (right.averagePct ?? 0) - (left.averagePct ?? 0)),
  )

export function resultsNow(
  strategies: StrategyRecord[],
  { launchpads, bundles, listings }: OriginRecord,
  nameOf: (strategy: StrategyRecord['strategy']) => string,
): ResultGroup[] {
  const group = (title: string, records: GroupRecord[]) => ({
    title,
    rows: inOrder(records.map((record) => rowOf(record.label, record))),
  })
  return [
    {
      title: 'Strategies',
      rows: inOrder(strategies.map((record) => rowOf(nameOf(record.strategy), record))),
    },
    group('Launchpads', launchpads),
    group('Held by linked wallets', bundles),
    group('Exchange listings', listings),
  ]
}
