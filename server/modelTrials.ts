import type { ModelPair } from '../shared/modelAdvice.ts'
import type { BriefingScore, TrialScore } from '../shared/types.ts'
import type { TrialAnswer, TrialQuestion } from './agents/judges.ts'
import type { CoinLooks } from './coinLooks.ts'
import type { Store } from './store.ts'
import type { Candidate, RankedCoin } from '../shared/types.ts'

const EVERY_MS = 10 * 60_000
const REFRESH_MS = 5 * 60_000
const EXAM_EVERY_MS = 5 * 60_000
/** Few at a time, because loading another model keeps the one that works waiting. */
const EXAM_QUESTIONS = 10

/** Models on this computer answer older questions too. That costs no limit and gives results sooner. */
interface Exam {
  /** Which can take part now, with the one that works last. */
  models: () => string[]
  ask: (model: string, prompt: string) => Promise<TrialAnswer | null>
  /** False while the desk needs the model itself. */
  isFree: () => boolean
  /** Afterwards the model that works is loaded again. */
  done: () => Promise<void>
}
interface TrialDeps {
  store: Pick<
    Store,
    | 'saveTrial'
    | 'saveQuestion'
    | 'openQuestions'
    | 'trialScores'
    | 'briefingScore'
    | 'modelPairs'
    | 'health'
  >
  looks: Pick<CoinLooks, 'startTrial'>
  /** What is on the feed now, best first. */
  coins: () => Pick<RankedCoin, 'coin' | 'status'>[]
  /** The same question to every model that takes part. Empty when usage is short. */
  ask: (coin: Candidate, onAsked: (prompt: string) => void) => Promise<TrialAnswer[]>
  /** How every two models did on the same questions, each time it is read again. */
  onPairs?: (pairs: ModelPair[]) => void
  exam?: Exam
  isOn: () => boolean
  now?: () => number
}

/**
 * Asks several models the same question about the same coin, now and then. Nothing is traded on the
 * answers. What the coin does next shows which model is right most often, and how long each takes.
 */
export class ModelTrials {
  scores: TrialScore[] = []
  /** Whether the desk's own results help. null: not read yet. */
  briefing: BriefingScore | null = null
  #deps: TrialDeps
  #askedAt = 0
  #readAt = 0
  #examAt = 0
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
        this.briefing = await store.briefingScore()
        if (this.#deps.onPairs) this.#deps.onPairs((await store.modelPairs()).pairs)
      } else if (isOn()) {
        if (now - this.#askedAt >= EVERY_MS && (await this.#ask(now))) return
        if (now - this.#examAt >= EXAM_EVERY_MS) await this.#sitExam(now)
      }
    } finally {
      this.#isBusy = false
    }
  }

  /** False when no coin on the feed can be asked about now. */
  async #ask(now: number): Promise<boolean> {
    const { store, looks, coins, ask } = this.#deps
    // A coin that was asked about shortly before gives the same answer again, not a new one.
    const chosen = coins().find(
      ({ coin, status }) =>
        ['ready', 'close', 'waiting'].includes(status) && looks.startTrial(coin, now),
    )
    if (!chosen) return false
    this.#askedAt = now
    const { mint } = chosen.coin
    const answers = await ask(chosen.coin, (prompt) =>
      store.saveQuestion({ mint, at: now, prompt }),
    )
    for (const answer of answers) store.saveTrial({ mint, at: now, ...answer, isLater: false })
    return true
  }

  /**
   * One model a time answers questions it was never asked, when it is known by now what the coin
   * did. The question is the old one, word for word, so nothing in it gives the answer away.
   */
  async #sitExam(now: number) {
    const { store, exam } = this.#deps
    this.#examAt = now
    if (!exam?.isFree()) return
    for (const model of exam.models()) {
      const questions = await store.openQuestions(model, EXAM_QUESTIONS)
      if (!questions.length) continue
      await this.#answer(model, questions, exam)
      return exam.done()
    }
  }
  async #answer(model: string, questions: TrialQuestion[], exam: Exam) {
    for (const { mint, at, prompt } of questions) {
      if (!exam.isFree()) return
      const answer = await exam.ask(model, prompt)
      if (!answer) return
      this.#deps.store.saveTrial({ mint, at, ...answer, isLater: true })
    }
  }
}
