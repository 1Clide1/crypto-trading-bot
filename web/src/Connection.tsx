import { useState } from 'react'
import type { ConnectionCheck, DeskSnapshot } from '../../shared/types.ts'
import { Button, Problem, post, useAction } from './lib.tsx'

const MARK: Record<ConnectionCheck['status'], { text: string; tone: string }> = {
  waiting: { text: 'Waiting', tone: 'text-soft' },
  running: { text: 'Testing', tone: 'text-warn' },
  pass: { text: 'Pass', tone: 'text-up' },
  warn: { text: 'Partly', tone: 'text-warn' },
  fail: { text: 'Failed', tone: 'text-down' },
}

function summary({ connection, axiom }: DeskSnapshot): string {
  if (connection.running) return 'Testing the connection to Axiom.'
  if (axiom.state !== 'signed-in') return 'Sign in to Axiom, and the test runs by itself.'
  if (connection.checks.some((check) => check.status === 'fail'))
    return 'You are signed in, but the agents cannot read everything they need.'
  if (connection.checks.some((check) => check.status === 'warn'))
    return 'The agents can work, with some figures missing.'
  return connection.finishedAt === null ? 'Ready to test.' : 'The agents can use your Axiom window.'
}

/** Shows whether the user's sign-in works for the agents, step by step. */
export function Connection({ desk }: { desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const [copied, setCopied] = useState(false)
  const { connection, axiom } = desk
  const report = [
    ...connection.checks.map((check) => `${check.status}: ${check.label}. ${check.detail}`),
    ...(connection.report ? ['', 'Lines near the stats:', connection.report] : []),
  ].join('\n')
  return (
    <section aria-label="Axiom sign-in test" className="glass rounded-2xl p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 basis-64 text-[15px] font-semibold">{summary(desk)}</h2>
        <Button
          disabled={busy || connection.running || axiom.state !== 'signed-in'}
          onClick={() => void run(() => post('axiom/test'))}
        >
          {connection.finishedAt === null ? 'Test now' : 'Test again'}
        </Button>
        {connection.finishedAt !== null && (
          <Button
            onClick={() => void navigator.clipboard.writeText(report).then(() => setCopied(true))}
          >
            {copied ? 'Copied' : 'Copy results'}
          </Button>
        )}
      </div>
      <Problem>{error}</Problem>
      <ol className="mt-2 grid gap-x-6 sm:grid-cols-2 xl:grid-cols-4">
        {connection.checks.map((check) => (
          <li key={check.key} className="flex gap-3 border-t border-line py-2">
            <b className={`w-14 shrink-0 ${MARK[check.status].tone}`}>{MARK[check.status].text}</b>
            <span className="min-w-0">
              {check.label}
              {check.detail && (
                <span className="block text-[13px] break-words text-soft">{check.detail}</span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {connection.report && (
        <details className="mt-1 text-[13px]">
          <summary className="cursor-pointer text-soft">What the agents saw on the page</summary>
          <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-well p-3 whitespace-pre-wrap">
            {connection.report}
          </pre>
        </details>
      )}
    </section>
  )
}
