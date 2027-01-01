import { useEffect, useState } from 'react'
import { ENOUGH_ANSWERS, JOBS, hasPassed, markOf } from '../../shared/exams.ts'
import type { ExamJob, ExamResult } from '../../shared/exams.ts'
import { ModelLabel } from './ModelIcon.tsx'
import { get } from './lib.tsx'

const JOB: Record<ExamJob, string> = {
  ...{ judge: 'Judge', check: 'Check', pick: 'Pick', strategy: 'Strategy', feed: 'Feed' },
  ...{ screen: 'Screen', ideas: 'Ideas' },
}
const newestOf = (results: ExamResult[], model: string, job: ExamJob) =>
  results
    .filter((own) => own.model === model && own.job === job)
    .toSorted((left, right) => right.at - left.at)[0]

function Mark({ result }: { result: ExamResult | undefined }) {
  if (!result) return <span className="text-soft">not yet</span>
  const { right, asked, unusable, usualMs, example } = result
  const isPassed = asked >= ENOUGH_ANSWERS && hasPassed(result)
  const lost = unusable ? `${unusable} answers could not be used. ` : ''
  return (
    <span title={`${lost}${example ? `First mistake: ${example}` : 'No mistake.'}`}>
      <b className={isPassed ? 'text-up' : 'text-down'}>
        {isPassed ? '✓' : '✕'} {right}/{asked}
      </b>
      <span className="block text-[13px] text-soft">
        {usualMs === null ? 'no answer' : `${(usualMs / 1000).toFixed(1)} s`}
      </span>
    </span>
  )
}

export function Exams({
  results,
  isLocal,
}: {
  results: ExamResult[]
  isLocal: (model: string) => boolean
}) {
  if (!results.length)
    return <p className="text-soft">No model was examined yet. A local one is, once it works.</p>
  const models = [...new Set(results.map(({ model }) => model))]
    .map((model) => ({ model, mark: markOf(results, model) }))
    .toSorted((left, right) => (right.mark?.rightPct ?? 0) - (left.mark?.rightPct ?? 0))
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead className="text-[13px] text-soft">
          <tr>
            {['Model', 'All', ...JOBS.map((job) => JOB[job])].map((name) => (
              <th key={name} className="py-1.5 pr-4 font-medium">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        {[false, true].map((local) => (
          <tbody key={String(local)}>
            {models
              .filter(({ model }) => isLocal(model) === local)
              .map(({ model, mark }) => (
                <tr key={model} className="border-t border-line align-top">
                  <td className="py-1.5 pr-4 font-semibold whitespace-nowrap">
                    <ModelLabel
                      model={
                        /^(sonnet|haiku|opus)(-|$)/i.test(model)
                          ? `claude-${model.toLowerCase()}`
                          : model
                      }
                    />
                    <span className="block text-[13px] font-normal text-soft">
                      {local ? 'on this computer' : 'cloud'}
                    </span>
                  </td>
                  <td className="py-1.5 pr-4 whitespace-nowrap">
                    {mark ? `${Math.round(mark.rightPct)}%` : 'too few'}
                  </td>
                  {JOBS.map((job) => (
                    <td key={job} className="py-1.5 pr-4 whitespace-nowrap">
                      <Mark result={newestOf(results, model, job)} />
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        ))}
      </table>
    </div>
  )
}

/** Read when Analytics opens. An exam takes minutes, so nothing changes while someone looks. */
export function ExamTable({ isLocal }: { isLocal: (model: string) => boolean }) {
  const [results, setResults] = useState<ExamResult[] | null>()
  useEffect(() => {
    const request = { active: true }
    void get<ExamResult[]>('exams').then(
      (found) => request.active && setResults(found),
      () => request.active && setResults(null),
    )
    return () => {
      request.active = false
    }
  }, [])
  if (results === undefined) return <p className="text-soft">Loading the exams.</p>
  if (results === null) return <p className="text-soft">The exams could not be loaded.</p>
  return <Exams results={results} isLocal={isLocal} />
}
