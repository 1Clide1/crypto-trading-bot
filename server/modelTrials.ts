import type { TrialScore } from '../shared/types.ts'
import type { TrialAnswer } from './agents/judges.ts'
import type { CoinLooks } from './coinLooks.ts'
import type { Store } from './store.ts'
import type { Candidate, RankedCoin } from '../shared/types.ts'

const EVERY_MS = 10 * 60_000
const REFRESH_MS = 5 * 60_000

interface TrialDeps {
  store: Pick<Store, 'saveTrial' | 'trialScores' | 'health'>
  looks: Pick<CoinLooks, 'startTrial'>
  /** What is on the feed now, best first. */
  coins: () => Pick<RankedCoin, 'coin' | 'status'>[]
  /** The same question to every model that takes part. Empty when usage is short. */
  ask: (coin: Candidate) => Promise<TrialAnswer[]>
  isOn: () => boolean
  now?: () => number
}

/**
 * Asks several models the same question about the same coin, now and then. Nothing is traded on the
 * answers. What the coin does next shows which model is right most often, and how long each takes.
 */
export class ModelTrials {
  scores: TrialScore[] = []
  #deps: TrialDeps
  #askedAt = 0
  #readAt = 0
  #isBusy = false
  constructor(deps: TrialDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  async work(): Promise<void> {
    const { store, isOn } = this.#deps
    const now = this.#now()
    if (this.#isBusy || !store.health.isUp) return
    this.#isBusy = true
    try {
      if (now - this.#readAt >= REFRESH_MS) {
        this.#readAt = now
        this.scores = await store.trialScores()
      } else if (isOn() && now - this.#askedAt >= EVERY_MS) await this.#ask(now)
    } finally {
      this.#isBusy = false
    }
  }

  async #ask(now: number) {
    const { store, looks, coins, ask } = this.#deps
    // A coin that was asked about shortly before gives the same answer again, not a new one.
    const chosen = coins().find(
      ({ coin, status }) =>
        (status === 'ready' || status === 'waiting') && looks.startTrial(coin, now),
    )
    if (!chosen) return
    this.#askedAt = now
    for (const answer of await ask(chosen.coin))
      store.saveTrial({ mint: chosen.coin.mint, at: now, ...answer })
  }
}
