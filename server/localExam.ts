import { ENOUGH_ANSWERS, JOBS } from '../shared/exams.ts'
import type { ExamJob, ExamResult } from '../shared/exams.ts'
import type { Ask, Reply } from './agents/judges.ts'
import { sitExam } from './exam.ts'
import { BusyComputer } from './local/cost.ts'

const PAUSE_MS = 60_000
/** Prompts and the app change, so what a model could do a month ago is asked again. */
const VALID_MS = 30 * 24 * 60 * 60_000

interface ExamDeps {
  /** The model that works, and how many jobs it gets at once. null: none is on. */
  chosen: () => { id: string; seats: number } | null
  /** null: they were not read yet. */
  results: () => ExamResult[] | null
  ask: (request: Ask) => Promise<Reply>
  save: (result: ExamResult) => Promise<void>
  /** False while an agent needs the model. */
  isFree: () => boolean
  now?: () => number
}

/**
 * Examines the local model that works, one job at a time and only while nobody needs it. Then the app
 * knows by itself what a model can do, also on a computer nobody tested before.
 */
export class LocalExam {
  /** The job it is examined in right now. */
  sitting: ExamJob | null = null
  #deps: ExamDeps
  #restsUntil = 0
  constructor(deps: ExamDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** The first job of which nobody knows whether the model can do it. */
  #open(id: string, results: ExamResult[]): ExamJob | undefined {
    const since = this.#now() - VALID_MS
    return JOBS.find(
      (job) =>
        !results.some(
          (own) =>
            own.model === id && own.job === job && own.asked >= ENOUGH_ANSWERS && own.at >= since,
        ),
    )
  }
  async work(): Promise<void> {
    const { chosen, results, ask, save, isFree } = this.#deps
    const [model, known] = [chosen(), results()]
    if (this.sitting || !model || !known || this.#now() < this.#restsUntil || !isFree()) return
    const job = this.#open(model.id, known)
    if (!job) return
    this.sitting = job
    const state = { wasBusy: false }
    try {
      const result = await sitExam(
        (request) =>
          ask(request).catch((error: unknown) => {
            if (error instanceof BusyComputer) state.wasBusy = true
            throw error
          }),
        model.id,
        job,
        { questions: ENOUGH_ANSWERS, together: model.seats },
      )
      // That the computer had no room says nothing about the model.
      if (!state.wasBusy && chosen()?.id === model.id) await save(result)
    } finally {
      this.sitting = null
      this.#restsUntil = this.#now() + (state.wasBusy ? 10 : 1) * PAUSE_MS
    }
  }
}
