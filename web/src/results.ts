import type {
  DeskHistory,
  EquityPoint,
  GroupRecord,
  LaunchpadRow,
  PoolSummary,
  StrategySwitch,
} from '../../shared/types.ts'

export function poolResults(
  pools: Pick<PoolSummary, 'number' | 'startedAt' | 'startUsd' | 'valueUsd'>[],
  points: EquityPoint[],
  changes: Pick<StrategySwitch, 'pool' | 'at' | 'poolUsd'>[],
) {
  const offsets = new Map<number, number>()
  pools.reduce((prior, pool) => {
    offsets.set(pool.number, prior - pool.startUsd)
    return prior + pool.valueUsd - pool.startUsd
  }, 0)
  return [
    ...pools.map((pool) => ({ at: pool.startedAt, pool: pool.number, equityUsd: pool.startUsd })),
    ...changes.map((change) => ({ ...change, equityUsd: change.poolUsd })),
    ...points,
  ]
    .flatMap(({ at, pool, equityUsd }) => {
      const offset = offsets.get(pool)
      return offset === undefined ? [] : [{ at, value: equityUsd + offset }]
    })
    .sort((left, right) => left.at - right.at)
}

export function holdings(prices: DeskHistory['prices'], stake: number) {
  const start = prices.findIndex((row) => row.btc !== null && row.sol !== null)
  const first = prices[start]
  if (!first || first.btc === null || first.sol === null) return []
  const { btc: bitcoin, sol: solana } = first
  return prices.slice(start).map(({ at, btc, sol }) => ({
    at,
    btc: btc === null ? null : (stake * (btc - bitcoin)) / bitcoin,
    sol: sol === null ? null : (stake * (sol - solana)) / solana,
  }))
}

export function splitLaunchpads(
  groups: GroupRecord[],
  pads: Pick<LaunchpadRow, 'name' | 'access'>[],
) {
  const byName = new Map(groups.map((row) => [row.label, row]))
  const split: { full: GroupRecord[]; test: GroupRecord[]; other: GroupRecord[] } = {
    full: [],
    test: [],
    other: [],
  }
  for (const { name, access } of pads) {
    const row = byName.get(name)
    if (row && access !== 'off') {
      split[access].push(row)
      byName.delete(name)
    }
  }
  split.other.push(...byName.values())
  return split
}
