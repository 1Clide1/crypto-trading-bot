import type { AxiomState, AxiomStats } from '../../shared/types.ts'

export interface PageFacts {
  title: string
  text: string
  url: string
  /** Names of the buttons and links on the page. */
  buttons?: string[]
}

const HUMAN_CHECK = /just a moment|performing security verification|checking your browser/i

/** Decides what the user needs to do, from what the page shows. */
export function readState(facts: PageFacts): { state: AxiomState; detail: string } {
  if (HUMAN_CHECK.test(`${facts.title}\n${facts.text.slice(0, 600)}`))
    return {
      state: 'waiting-for-sign-in',
      detail: 'Axiom is checking that you are human. Complete the check in the browser window.',
    }
  const names = [...linesOf(facts.text), ...(facts.buttons ?? [])].map((name) => name.toLowerCase())
  if (names.some((name) => name === 'log in' || name === 'login' || name === 'sign up'))
    return { state: 'waiting-for-sign-in', detail: 'Sign in to Axiom in the browser window.' }
  if (names.includes('deposit'))
    return { state: 'signed-in', detail: 'Signed in. The desk is driving this window.' }
  return {
    state: 'waiting-for-sign-in',
    detail: 'Waiting for Axiom to finish loading. If you are already signed in, confirm it here.',
  }
}

const linesOf = (text: string) =>
  text
    .split(/[\n\t]+/)
    .map((line) => line.trim())
    .filter(Boolean)

/** A family of labels that sit side by side on the page, and how their values look. */
interface Family {
  label: RegExp
  value: RegExp
  parse: (match: RegExpExecArray) => number | null
}
const HOLDERS: Family = {
  label:
    /^(top \d+|dev|snipers?|insiders?|bundle(?:rs?|d)?|lp|pro|bots?|fresh|phishing)\b[^%\d]*(\d+ h\.?|h\.?)?$/i,
  value: /^<?\s*(\d+(?:\.\d+)?)\s*%$/,
  parse: (match) => {
    const percent = Number(match[1])
    return percent >= 0 && percent <= 100 ? percent : null
  },
}
const UNITS: Record<string, number> = { '': 1, k: 1e3, m: 1e6, b: 1e9 }
const MONEY: Family = {
  label: /^(mc|mcap|market cap|liq|liquidity|price|supply|volume|vol|fdv)\b[^$\d]*$/i,
  value: /^\$\s*([\d,]+(?:\.\d+)?)\s*([kmb]?)$/i,
  parse: (match) =>
    Number(match[1]!.replaceAll(',', '')) * (UNITS[match[2]!.toLowerCase()] ?? Number.NaN) || null,
}

const FIELDS: Record<keyof AxiomStats, { label: string; family: Family }> = {
  top10Pct: { label: 'top 10', family: HOLDERS },
  devPct: { label: 'dev', family: HOLDERS },
  snipersPct: { label: 'snipers?', family: HOLDERS },
  insidersPct: { label: 'insiders?', family: HOLDERS },
  bundlersPct: { label: 'bundle(?:rs?|d)?', family: HOLDERS },
  lpBurnedPct: { label: 'lp burned', family: HOLDERS },
  mcapUsd: { label: '(?:mc|mcap|market cap)', family: MONEY },
  liquidityUsd: { label: '(?:liq|liquidity)', family: MONEY },
}

/**
 * Finds the value that belongs to a label. Several labels and values can alternate, so the
 * neighbouring number may belong to another label; where the list starts shows which way round
 * it goes. Unclear means null.
 */
function readField(lines: string[], label: string, family: Family): number | null {
  const starts = new RegExp(`^${label}\\b`, 'i')
  const inline = lines
    .filter((line) => starts.test(line))
    .map((line) => family.value.exec(line.replace(starts, '').replace(/^[\s:h.]+/i, '')))
    .find((match) => match !== null)
  if (inline) return family.parse(inline)

  const at = lines.findIndex((line) => starts.test(line) && family.label.test(line))
  if (at < 0) return null
  const before = family.value.exec(lines[at - 1] ?? '')
  const after = family.value.exec(lines[at + 1] ?? '')
  if (!before || !after) {
    const only = before ?? after
    return only ? family.parse(only) : null
  }
  const isValue = (index: number) => family.value.test(lines[index]!)
  const continues = (index: number) =>
    index > 0 && (isValue(index) ? family.label : family.value).test(lines[index - 1]!)
  const firstOf = (index: number): number => (continues(index) ? firstOf(index - 1) : index)
  return family.parse(isValue(firstOf(at)) ? before : after)
}

export function parseStats(text: string): AxiomStats {
  const lines = linesOf(text)
  return Object.fromEntries(
    Object.entries(FIELDS).map(([field, { label, family }]) => [
      field,
      readField(lines, label, family),
    ]),
  ) as unknown as AxiomStats
}
export const parseBundlers = (text: string) => parseStats(text).bundlersPct

const PERCENT_LINE = /^<?\s*[\d.,]+\s*%$/
const MONEY_LINE = /^\$\s*[\d.,]+\s*[kmbt]?$/i

/**
 * Known labels with the figures beside them, and nothing else, so a report never carries names,
 * balances or account details. Money only counts after its label: a balance could sit before it.
 */
export function excerptOf(text: string): string {
  const lines = linesOf(text)
  const labels = Object.values(FIELDS).map(({ label }) => new RegExp(`^${label}\\b`, 'i'))
  return lines
    .flatMap((line, index) => {
      const label = labels.map((known) => known.exec(line)?.[0]).find(Boolean)
      if (!label) return []
      const rest = line.slice(label.length).replace(/^[\s:h.]+/i, '')
      const [before = '', after = ''] = [lines[index - 1], lines[index + 1]]
      const figures = [
        PERCENT_LINE.test(before) ? `before ${before}` : '',
        PERCENT_LINE.test(rest) || MONEY_LINE.test(rest) ? `same line ${rest}` : '',
        PERCENT_LINE.test(after) || MONEY_LINE.test(after) ? `after ${after}` : '',
      ].filter(Boolean)
      return [`${label}: ${figures.join(', ') || 'no figure beside it'}`]
    })
    .slice(0, 30)
    .join('\n')
}
