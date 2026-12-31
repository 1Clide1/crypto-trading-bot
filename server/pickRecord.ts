import type {
  Candidate,
  FeedPick,
  PickFacts,
  PickGroup,
  PickResult,
  PriceTick,
  RankedCoin,
} from '../shared/types.ts'
import type { Store } from './store.ts'

const HOUR = 60 * 60_000
/** A price found later than this says nothing about the first hour. */
const LATEST_MS = 1.25 * HOUR
const NOTE_AGAIN_MS = 6 * HOUR
const CHECK_EVERY_MS = 60_000
const TOP = 10
const GROUPS: PickGroup[] = ['ready', 'top', 'rest']

function factsOf({ m5, h1, h6, h24, ...coin }: Candidate): PickFacts {
  const volume = m5.buyVolumeUsd + m5.sellVolumeUsd
  return {
    m5Pct: m5.priceChangePct,
    h1Pct: h1.priceChangePct,
    h6Pct: h6.priceChangePct,
    h24Pct: h24.priceChangePct,
    buySharePct: volume > 0 ? (m5.buyVolumeUsd / volume) * 100 : null,
    traders: m5.traders,
    organicScore: coin.organicScore,
    topHoldersPct: coin.topHoldersPct,
    liquidityUsd: coin.liquidityUsd,
    mcapUsd: coin.mcapUsd,
    ageMinutes: coin.ageMinutes,
    launchpad: coin.launchpad,
  }
}

interface RecordDeps {
  store: Store
  prices: (mints: string[]) => Promise<PriceTick[]>
  /** What buying and selling again is expected to cost, in percent. */
  costPct: () => number
  now?: () => number
}

/**
 * Tests the order of the feed: what each coin would have made an hour after it was listed,
 * whether or not it was bought. If the order works, "ready" beats "top", and "top" beats "rest".
 */
export class PickRecord {
  #deps: RecordDeps
  #picks: FeedPick[]
  #checkedAt = 0
  #isChecking = false
  constructor(deps: RecordDeps) {
    this.#deps = deps
    this.#picks = deps.store.picks()
  }
  /** Takes in results the database had, once it can be read. */
  readHistory() {
    const keyOf = ({ group, mint, at }: FeedPick) => [group, mint, at].join(':')
    const own = new Map(this.#picks.map((pick) => [keyOf(pick), pick]))
    this.#picks = this.#deps.store.picks().map((pick) => own.get(keyOf(pick)) ?? pick)
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** Writes down where each coin stands. A coin counts once per group in six hours. */
  note(ranked: RankedCoin[]) {
    const at = this.#now()
    const recent = new Set(
      this.#picks
        .filter((pick) => at - pick.at < NOTE_AGAIN_MS)
        .map((pick) => `${pick.group}:${pick.mint}`),
    )
    const usable = ranked.filter(({ status }) => status !== 'small')
    for (const [index, { coin, status, wantedBy }] of usable.entries()) {
      const isWanted = wantedBy.length > 0
      if (status === 'done' && !isWanted) continue
      const group = isWanted ? 'ready' : index < TOP ? 'top' : 'rest'
      if (recent.has(`${group}:${coin.mint}`)) continue
      const pick: FeedPick = {
        mint: coin.mint,
        group,
        at,
        priceUsd: coin.priceUsd,
        outcome: 'pending',
        changePct: null,
        facts: factsOf(coin),
      }
      this.#picks.push(pick)
      this.#deps.store.savePick(pick)
    }
  }

  /** Looks up the price of every coin that was listed an hour ago. */
  async check() {
    const now = this.#now()
    if (this.#isChecking || now - this.#checkedAt < CHECK_EVERY_MS) return
    const due = this.#picks.filter((pick) => pick.outcome === 'pending' && now - pick.at >= HOUR)
    if (!due.length) return
    this.#checkedAt = now
    this.#isChecking = true
    try {
      const ticks = await this.#deps.prices([...new Set(due.map((pick) => pick.mint))])
      const priceOf = new Map(ticks.map((tick) => [tick.mint, tick.priceUsd]))
      for (const pick of due) {
        const price = priceOf.get(pick.mint)
        const isLate = now - pick.at > LATEST_MS
        if (!isLate && price === undefined) continue
        Object.assign(
          pick,
          isLate || price === undefined
            ? { outcome: 'missed' }
            : { outcome: 'known', changePct: (price / pick.priceUsd - 1) * 100 },
        )
        this.#deps.store.savePick(pick)
      }
    } finally {
      this.#isChecking = false
    }
  }

  clear() {
    this.#picks = []
  }

  get results(): PickResult[] {
    const costPct = this.#deps.costPct()
    return GROUPS.map((group) => {
      const picks = this.#picks.filter((pick) => pick.group === group)
      const nets = picks.flatMap((pick) =>
        pick.changePct === null ? [] : [pick.changePct - costPct],
      )
      const count = (outcome: FeedPick['outcome']) =>
        picks.filter((pick) => pick.outcome === outcome).length
      return {
        group,
        known: nets.length,
        pending: count('pending'),
        missed: count('missed'),
        avgPct: nets.length ? nets.reduce((total, net) => total + net, 0) / nets.length : null,
        wonPct: nets.length ? (nets.filter((net) => net > 0).length / nets.length) * 100 : null,
      }
    })
  }
}
