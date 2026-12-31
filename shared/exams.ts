/** Every job an agent has. A local model has to manage all of them, because it may be the only one. */
export const JOBS = ['judge', 'check', 'pick', 'strategy', 'feed', 'screen', 'ideas'] as const
export type ExamJob = (typeof JOBS)[number]
export interface ExamResult {
  model: string
  job: ExamJob
  /** How many of these it worked on at the same time. */
  together: number
  asked: number
  right: number
  /** No answer, or one that code could not use. */
  unusable: number
  usualMs: number | null
  slowMs: number | null
  at: number
  /** The first thing that went wrong, to see what to improve. */
  example: string | null
}

/** With fewer answers, a mark says more about luck. */
export const ENOUGH_ANSWERS = 20
const LEAST_RIGHT = 0.7
export const MOST_UNUSABLE = 0.1
export const hasPassed = ({ asked, right, unusable }: ExamResult): boolean =>
  right >= asked * LEAST_RIGHT && unusable <= asked * MOST_UNUSABLE

/**
 * Whether a model may do a job. null: it was not examined yet, so nobody knows. The newest exam
 * counts, because the way models are asked gets better.
 */
export function mayDo(results: ExamResult[], model: string, job: ExamJob): boolean | null {
  const [newest] = results
    .filter((own) => own.model === model && own.job === job && own.asked >= ENOUGH_ANSWERS)
    .toSorted((left, right) => right.at - left.at)
  return newest ? hasPassed(newest) : null
}

/** What a model reached in all jobs together, from its newest exam in each. */
export interface ExamMark {
  taken: number
  failed: ExamJob[]
  rightPct: number
  /** How long an answer usually takes, over all jobs. */
  usualMs: number
}
export function markOf(results: ExamResult[], model: string): ExamMark | null {
  const newest = JOBS.flatMap((job) => {
    const [own] = results
      .filter((one) => one.model === model && one.job === job && one.asked >= ENOUGH_ANSWERS)
      .toSorted((left, right) => right.at - left.at)
    return own ? [own] : []
  })
  if (!newest.length) return null
  const sumOf = (value: (own: ExamResult) => number) =>
    newest.reduce((total, own) => total + value(own), 0)
  return {
    taken: newest.length,
    failed: newest.filter((own) => !hasPassed(own)).map(({ job }) => job),
    rightPct: (sumOf(({ right }) => right) / sumOf(({ asked }) => asked)) * 100,
    usualMs: sumOf(({ usualMs }) => usualMs ?? 0) / newest.length,
  }
}
