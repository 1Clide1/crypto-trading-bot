import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PAPER_DAYS, TRIAL_DAYS, trialDay, verdictOf } from '../shared/trial.ts'
import type { TrialFacts } from '../shared/trial.ts'
import type { ResultGroup } from '../shared/resultVersions.ts'
import type { Improvement, Trade } from '../shared/types.ts'

/** Everything a report says. All of it was measured; what is unknown is called unknown. */
export interface ReportFacts {
  trial: TrialFacts
  version: string
  trades: Pick<Trade, 'symbol' | 'strategy' | 'pnlUsd' | 'pnlPct' | 'closedAt' | 'exitReason'>[]
  groups: ResultGroup[]
  changes: Improvement[]
}

const NAMES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
/** Coin names are written by strangers, so nothing of them may become part of the page. */
const safe = (text: string) => text.replace(/[&<>"]/g, (sign) => NAMES[sign]!)
const money = (usd: number) => `${usd < 0 ? '−' : '+'}$${Math.abs(usd).toFixed(2)}`
const percent = (value: number | null, digits = 1) =>
  value === null ? 'unknown' : `${value.toFixed(digits).replace('-', '−')}%`
const day = (at: number) =>
  new Date(at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
const table = (head: string[], rows: string[][]) =>
  rows.length
    ? `<table><tr>${head.map((name) => `<th>${name}</th>`).join('')}</tr>${rows
        .map((row) => `<tr>${row.map((cell) => `<td>${safe(cell)}</td>`).join('')}</tr>`)
        .join('')}</table>`
    : '<p>Nothing yet.</p>'

const STYLE = `
  @page { size: A4; margin: 16mm }
  body { font: 11pt/1.45 "Segoe UI", system-ui, sans-serif; color: #17131f; margin: 0 }
  h1 { font-size: 22pt; margin: 0 } h2 { font-size: 13pt; margin: 9mm 0 2mm; break-after: avoid }
  p { margin: 1.5mm 0 } .soft { color: #6a6476 }
  .verdict { border-left: 4px solid #8a5cf6; padding: 3mm 5mm; margin: 6mm 0; background: #f5f2fc }
  .verdict b { font-size: 15pt; display: block }
  .numbers { display: flex; flex-wrap: wrap; gap: 4mm 10mm }
  .numbers div { min-width: 28mm } .numbers b { display: block; font-size: 14pt }
  table { border-collapse: collapse; width: 100% } tr { break-inside: avoid }
  th, td { text-align: left; padding: 1.4mm 3mm 1.4mm 0; border-bottom: 1px solid #ddd8e8 }
  th { font-weight: 600; color: #6a6476 }`

/** The last day that is in it: a report made when a week is over is about day 7. */
const dayOf = ({ startedAt, until }: TrialFacts) => trialDay(startedAt, until - 1) ?? 1

const TITLES = {
  ...{ 'too early': 'Too early to say', working: 'It is working so far' },
  ...{ 'not working': 'It is not working', 'not good enough': 'Not good enough yet' },
} as const

/** One page that also prints well. It loads nothing from outside. */
export function reportHtml({ trial, version, trades, groups, changes }: ReportFacts): string {
  const { verdict, why } = verdictOf(trial)
  const today = dayOf(trial)
  const phase =
    today <= PAPER_DAYS
      ? `Day ${today} of ${TRIAL_DAYS}: a week with play money`
      : today <= TRIAL_DAYS
        ? `Day ${today} of ${TRIAL_DAYS}: the second week`
        : `Day ${today}. The trial of ${TRIAL_DAYS} days is over, and trading on paper goes on`
  const numbers: [string, string][] = [
    ['Result after costs', money(trial.netUsd)],
    ['Of the pool', percent(trial.netPct)],
    ['Finished trades', String(trial.trades)],
    ['Won', percent(trial.wonPct, 0)],
    ['By the rules', `${money(trial.byTheRules.netUsd)} in ${trial.byTheRules.trades}`],
    [
      'Still open',
      trial.open.trades ? `${trial.open.trades}, ${money(trial.open.gainUsd)}` : 'none',
    ],
    ['Money ran out', trial.refills === 0 ? 'never' : `${trial.refills} times`],
    ['App was running', percent(trial.uptimePct, 0)],
  ]
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Trading desk report</title><style>${STYLE}</style></head><body>
<h1>Trading desk</h1>
<p class="soft">${phase}. ${day(trial.startedAt)} to ${day(trial.until)}, version ${safe(version)}.</p>
<div class="verdict"><b>${TITLES[verdict]}</b>${safe(why)}</div>
<div class="numbers">${numbers.map(([name, value]) => `<div>${name}<b>${value}</b></div>`).join('')}</div>
<p class="soft">The result is what the pool made with every finished trade of the desk. By the rules: only coins that met every rule. Still open: not in the result, with what they would add if sold now.</p>
${groups
  .map(
    ({ title, rows }) =>
      `<h2>${safe(title)}</h2>${table(
        ['', 'Coins', 'Average', 'Won', 'So far'],
        rows.map((row) => [
          ...[row.name, String(row.measured), percent(row.averagePct), percent(row.wonPct, 0)],
          row.verdict,
        ]),
      )}`,
  )
  .join('')}
<h2>What the learning loop tried</h2>${table(
    ['Strategy', 'Change', 'Result', 'Why'],
    changes.map(({ strategy, idea, status, why: reason }) => [strategy, idea, status, reason]),
  )}
<h2>Finished trades</h2>${table(
    ['Coin', 'Strategy', 'Closed', 'Sold by', 'Result'],
    trades.map(({ symbol, strategy, closedAt, exitReason, pnlUsd, pnlPct }) => [
      ...[symbol, strategy, day(closedAt), exitReason, `${money(pnlUsd)} (${percent(pnlPct)})`],
    ]),
  )}
<p class="soft">Everything above is play money. The average of a group counts every coin a strategy wanted, bought or not. Under 20 coins, a result is mostly luck.</p>
</body></html>`
}

/** Programs that can turn a page into a PDF. One of them is on every Windows computer. */
const PRINTERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]
export type Print = (page: string, pdf: string) => Promise<void>
const printWithBrowser: Print = async (page, pdf) => {
  const program = PRINTERS.find((file) => existsSync(file))
  if (!program) throw new Error('No browser was found that can make a PDF.')
  // With a profile of its own, so it never touches the browser of the user.
  const profile = await mkdtemp(path.join(tmpdir(), 'desk-report-'))
  try {
    await new Promise<void>((resolve, reject) =>
      execFile(
        program,
        [
          ...['--headless=new', '--disable-gpu', '--no-first-run', '--no-pdf-header-footer'],
          ...[`--user-data-dir=${profile}`, `--print-to-pdf=${pdf}`, pathToFileURL(page).href],
        ],
        { timeout: 60_000, windowsHide: true },
        (error) => (error ? reject(new Error('The PDF could not be made.')) : resolve()),
      ),
    )
  } finally {
    await rm(profile, { recursive: true, force: true }).catch(() => {})
  }
}

export const REPORTS_FOLDER = path.resolve('data/reports')
const NAME = /^report-day-\d{1,4}\.(pdf|html)$/
/** Only a name this app gave itself, so nobody can ask for another file. */
export const reportFile = (name: string, folder = REPORTS_FOLDER): string | null =>
  NAME.test(name) ? path.join(folder, name) : null

/** Writes the page and the PDF. When no PDF can be made, the page is still there. */
export async function makeReport(
  facts: ReportFacts,
  folder = REPORTS_FOLDER,
  print: Print = printWithBrowser,
): Promise<string> {
  await mkdir(folder, { recursive: true })
  const today = dayOf(facts.trial)
  const page = path.join(folder, `report-day-${today}.html`)
  const pdf = path.join(folder, `report-day-${today}.pdf`)
  await writeFile(page, reportHtml(facts), 'utf8')
  await print(page, pdf)
  return path.basename(pdf)
}

/** The newest first. */
export async function listReports(
  folder = REPORTS_FOLDER,
): Promise<{ name: string; at: number }[]> {
  const names = (await readdir(folder).catch(() => [])).filter((name) => NAME.test(name))
  const found = await Promise.all(
    names.map(async (name) => ({ name, at: (await stat(path.join(folder, name))).mtimeMs })),
  )
  return found.toSorted((left, right) => right.at - left.at)
}
