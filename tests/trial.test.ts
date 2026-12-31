import * as fc from 'fast-check'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { uptimePct } from '../server/db/history.ts'
import { listReports, makeReport, reportFile, reportHtml } from '../server/report.ts'
import type { ReportFacts } from '../server/report.ts'
import { reportDue, trialDay, trialFacts, verdictOf } from '../shared/trial.ts'
import type { TrialFacts } from '../shared/trial.ts'
import type { Trade } from '../shared/types.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { between, holds } from './properties/check.ts'

const DAY = 24 * 60 * 60_000
const START = Date.UTC(2027, 0, 10)
const facts = (over: Partial<TrialFacts> = {}): TrialFacts => ({
  ...{ startedAt: START, until: START + 14 * DAY, trades: 60, wonPct: 58, netUsd: 8, netPct: 8 },
  ...{ refills: 0, uptimePct: 97, byTheRules: { trades: 60, netUsd: 8 } },
  ...{ open: { trades: 0, gainUsd: 0 }, ...over },
})

describe('the trial', () => {
  it('has a day, and a report after each week', () => {
    expect(trialDay(null, START)).toBeNull()
    expect([0, DAY - 1, DAY, 13.5 * DAY].map((ms) => trialDay(START, START + ms))).toEqual([
      ...[1, 1, 2, 14],
    ])
    expect(
      [0, 6.9, 7, 13.9, 14, 21, 30].map((days) => reportDue(START, START + days * DAY)),
    ).toEqual([null, null, 7, 7, 14, 21, 28])
    expect(reportDue(null, START)).toBeNull()
  })
  it('counts what the pool paid for, opened and closed in it, and tells apart what met the rules', () => {
    const trade = (over: Partial<Trade>) =>
      ({ pnlUsd: 1, openedAt: START + 1, closedAt: START + 2, ...over }) as Trade
    const trades = [
      ...[
        trade({}),
        trade({ fitPct: 90, pnlUsd: -4 }),
        trade({ pnlUsd: -3 }),
        trade({ openedAt: START - 1, pnlUsd: 50 }),
      ],
      ...[
        trade({ pickedBy: 'user', pnlUsd: 50 }),
        trade({ closedAt: START + 90 * DAY, pnlUsd: 50 }),
      ],
    ]
    const waiting = (over: Pick<Partial<Trade>, 'pickedBy'>) => ({
      ...{ openedAt: START + 3, costUsd: 10, realizedUsd: 4, worthUsd: 4.5, ...over },
    })
    const pools = [
      { startedAt: START - DAY, startUsd: 100 },
      { startedAt: START + DAY, startUsd: 100 },
    ]
    expect(
      trialFacts({ startedAt: START, until: START + 14 * DAY }, trades, pools, {
        ...{ uptimePct: 95, open: [waiting({}), waiting({ pickedBy: 'user' })] },
      }),
    ).toMatchObject({
      ...{ trades: 3, netUsd: -6, netPct: -6, refills: 1, open: { trades: 1, gainUsd: -1.5 } },
      byTheRules: { trades: 2, netUsd: -2 },
    })
  })
})

describe('the verdict', () => {
  it.each<[string, Partial<TrialFacts>, string]>([
    ['few trades', { trades: 19 }, 'too early'],
    ['a loss', { netUsd: -1, netPct: -1 }, 'not working'],
    ['a refill, however good the rest', { refills: 1 }, 'not working'],
    ['too few wins', { wonPct: 45 }, 'not good enough'],
    ['too slow', { netUsd: 2, netPct: 2 }, 'not good enough'],
    ['a PC that was off', { uptimePct: 40 }, 'not good enough'],
    ['an unknown running time', { uptimePct: null }, 'not good enough'],
    ['a good result', {}, 'working'],
  ])('with %s', (_what, over, expected) => {
    expect(verdictOf(facts(over)).verdict).toBe(expected)
  })
  it('never calls a loss or a refill anything good', () =>
    holds(
      fc.record({
        ...{ trades: fc.integer({ min: 0, max: 400 }), wonPct: between(0, 100) },
        ...{ netUsd: between(-100, 100), refills: fc.integer({ min: 0, max: 3 }) },
        uptimePct: between(0, 100),
      }),
      (over) => {
        const { verdict } = verdictOf(facts({ ...over, netPct: over.netUsd }))
        if (over.netUsd <= 0 || over.refills > 0) expect(verdict).not.toBe('working')
        if (over.netUsd <= 0 || over.refills > 0) expect(verdict).not.toBe('not good enough')
      },
    ))
})

describe('the report', () => {
  const own: ReportFacts = {
    ...{ trial: facts({ netUsd: -4.2, netPct: -4.2 }), version: '1.2.3', changes: [], groups: [] },
    trades: [
      {
        ...{ symbol: '<script>alert(1)</script>', strategy: 'scalp', pnlUsd: -1, pnlPct: -10 },
        ...{ closedAt: START, exitReason: 'stop' },
      },
    ],
  }
  it('says bad news first and plainly, and lets no coin name into the page', () => {
    const page = reportHtml(own)
    expect(page).toContain('It is not working')
    expect(page).toContain('Do not use real money.')
    expect(page).toContain('−$4.20')
    expect(page).not.toContain('<script>')
    expect(page).toContain('&lt;script&gt;')
    // It has to be readable without internet, and tell nobody that it was opened.
    expect(page).not.toMatch(/https?:/)
  })
  it('is written as a page and as a PDF, and only its own files can be opened', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'report-'))
    const name = await makeReport(own, folder, (_page, pdf) =>
      Promise.resolve(writeFileSync(pdf, 'PDF')),
    )
    expect(name).toBe('report-day-14.pdf')
    expect(readFileSync(join(folder, 'report-day-14.html'), 'utf8')).toContain('Trading desk')
    writeFileSync(join(folder, 'other.txt'), 'x')
    expect((await listReports(folder)).map((report) => report.name).toSorted()).toEqual([
      ...['report-day-14.html', 'report-day-14.pdf'],
    ])
    expect(await listReports(join(folder, 'missing'))).toEqual([])
    for (const bad of ['../.env', 'report-day-1.pdf/../../.env', 'other.txt', ''])
      expect(reportFile(bad, folder)).toBeNull()
  })
})

describe('how long the app ran', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('counts time once, inside the trial only, and is unknown without a record', async () => {
    const { database } = postgres.connect()
    const to = START + 10 * DAY
    expect(await uptimePct(database, START, to)).toBeNull()
    const ran = (from: number, until: number) =>
      postgres.run(`insert into uptime (started_at, last_seen_at) values
        ('${new Date(START + from * DAY).toISOString()}', '${new Date(START + until * DAY).toISOString()}')`)
    await ran(-5, 2)
    await ran(1, 4)
    await ran(9, 30)
    expect(await uptimePct(database, START, to)).toBeCloseTo(50)
  })
})
