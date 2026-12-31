import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { Plugin } from 'vite'

interface Broken {
  rule: string
  file: string
  from: string
  to: string
  /** The test file that has to notice. */
  test: string
}
const broken = (rule: string, file: string, from: string, to: string, test: string): Broken => ({
  rule,
  file,
  from,
  to,
  test: `tests/properties/${test}.test.ts`,
})

/** Each entry breaks one rule. A test that still passes does not protect that rule. */
export const BROKEN: Broken[] = [
  broken(
    'Results are after costs',
    'server/engine/paper.ts',
    'realizedUsd: position.realizedUsd + netUsd',
    'realizedUsd: position.realizedUsd + grossUsd',
    'money',
  ),
  broken(
    'A sale lowers the price it gets',
    'server/engine/fills.ts',
    'price: mid * (1 - impact / 100)',
    'price: mid * (1 + impact / 100)',
    'money',
  ),
  broken(
    'What is sold is gone',
    'server/engine/paper.ts',
    'tokensRemaining: closed ? 0 : remaining',
    'tokensRemaining: closed ? 0 : remaining + tokensSold / 2',
    'money',
  ),
  broken(
    'A trade never costs more than the cash',
    'server/engine/risk.ts',
    '    account.cashUsd,\n',
    '',
    'money',
  ),
  broken(
    'A stop follows the settings',
    'server/engine/paper.ts',
    'const stopPct = Math.min(plan.stopPct, settings.hardStopPct)',
    'const stopPct = plan.stopPct',
    'exits',
  ),
  broken(
    'A trade ends at its time limit',
    'server/engine/paper.ts',
    'if (heldMin >= plan.maxHoldMinutes) {',
    'if (heldMin >= plan.maxHoldMinutes + 5) {',
    'exits',
  ),
  broken(
    'An older price is ignored',
    'server/engine/paper.ts',
    'if (tick.mint !== position.mint || tick.at < position.lastPriceAt) return position',
    'if (tick.mint !== position.mint) return position',
    'exits',
  ),
  broken(
    'Each target is taken once',
    'server/engine/paper.ts',
    '? position.takeProfitsHit + 1',
    '? position.takeProfitsHit',
    'exits',
  ),
  broken(
    'One trade per strategy',
    'server/engine/risk.ts',
    'open.some((position) => position.strategy === strategy && position.tokensRemaining > 0)',
    'open.some(() => false)',
    'desk',
  ),
  broken(
    'A closed trade leaves the saved positions',
    'server/desk.ts',
    '      this.#deps.store.dropPosition(position.id)\n',
    '',
    'desk',
  ),
  broken(
    'An open trade is saved',
    'server/desk.ts',
    '    this.#deps.store.savePosition(position)\n    this.#account(strategy',
    '    this.#account(strategy',
    'desk',
  ),
  broken(
    'Taking over stops a decision that is on its way',
    'server/desk.ts',
    "    this.control = 'user'\n    this.#abort.abort()\n",
    "    this.control = 'user'\n",
    'deskStates',
  ),
  broken(
    'Out of usage closes every trade',
    'server/desk.ts',
    "      this.closeAll('usage-limit', 'No model has usage left, so the position was closed.')",
    '      void 0',
    'deskStates',
  ),
  broken(
    'Manipulated coins are blocked',
    'server/agents/judges.ts',
    '  if (manipulated > RULES.maxManipulated)\n',
    '  if (manipulated > 0.9)\n',
    'agents',
  ),
  broken(
    'Agents stay inside the allowed ranges',
    'server/agents/tuning.ts',
    'Math.min(highest, Math.max(lowest, wanted))',
    'Math.min(highest, wanted)',
    'agents',
  ),
  broken(
    'Agents act only on what they can see',
    'server/agents/pilot.ts',
    "return seen.view.page === 'coin'",
    'return seen.view.page !== null',
    'agents',
  ),
  broken(
    'An odds answer is a real probability',
    'server/agents/judges.ts',
    '!(value >= 0 && value <= 1)',
    '!(value >= 0)',
    'agents',
  ),
  broken(
    'Coins with too little liquidity are left out',
    'server/engine/funnel.ts',
    'if (coin.liquidityUsd < settings.minLiquidityUsd) {',
    'if (coin.liquidityUsd < 0) {',
    'agents',
  ),
  broken(
    'Coins held by linked wallets are left out',
    'server/engine/funnel.ts',
    'coin.bundledPct > settings.maxBundledPct',
    'coin.bundledPct > 90',
    'agents',
  ),
  broken(
    'An unknown figure stays null',
    'server/engine/map.ts',
    'topHoldersPct: num(audit?.topHoldersPercentage)',
    'topHoldersPct: num(audit?.topHoldersPercentage) ?? 0',
    'unknowns',
  ),
  broken(
    'Unknown authorities do not pass',
    'server/engine/funnel.ts',
    'if (coin.freezeAuthorityDisabled !== true) {',
    'if (coin.freezeAuthorityDisabled === false) {',
    'unknowns',
  ),
  broken(
    'Real money stays under the loss limit',
    'server/live/broker.ts',
    'if (this.#worstCaseUsd(solUsd) + limits.tradeUsd + roomUsd > limits.maxLossUsd)',
    'if (this.#worstCaseUsd(solUsd) + roomUsd > limits.maxLossUsd)',
    'live',
  ),
  broken(
    'A real buy is written down before it is sent',
    'server/live/broker.ts',
    'onSend: () => this.#save({ ...this.#ledger, buying }),',
    'onSend: () => undefined,',
    'live',
  ),
  broken(
    "The user's own coins are never touched",
    'server/live/broker.ts',
    '    if (coinBefore > 0n) return false\n',
    '',
    'live',
  ),
  broken(
    'A failed real sale is repeated',
    'server/live/broker.ts',
    'void this.#inOrder(() => this.#sellDownTo(positionId, keep))',
    'void keep',
    'live',
  ),
  broken(
    'The worst fall is measured from the peak',
    'server/engine/analytics.ts',
    'const peak = Math.max(acc.peak, point)',
    'const peak = acc.peak',
    'statistics',
  ),
  broken(
    'Certainty uses the right spread',
    'server/engine/analytics.ts',
    '(point - avg) ** 2, 0) / (xs.length - 1)',
    '(point - avg) ** 2, 0) / xs.length',
    'statistics',
  ),
  broken(
    'The feed is graded after costs',
    'server/pickRecord.ts',
    '[pick.changePct - costPct]',
    '[pick.changePct]',
    'statistics',
  ),
  broken(
    'A followed coin with a gap in its prices is not graded',
    'server/tryouts.ts',
    "        this.#finish(tryout, 'missed')\n        continue",
    '        continue',
    'statistics',
  ),
]

/** Breaks the rule numbered BREAK while the file is loaded. Nothing on disk changes. */
export const breakRule = (): Plugin => ({
  name: 'break-rule',
  enforce: 'pre',
  transform(code, id) {
    const chosen = BROKEN[Number(process.env['BREAK'] ?? NaN)]
    if (!chosen || !id.replaceAll('\\', '/').split('?')[0]!.endsWith(chosen.file)) return null
    return code.replace(chosen.from, () => chosen.to)
  },
})

const AT_ONCE = 4

function check({ rule, file, from, test }: Broken, index: number): Promise<string | null> {
  const found = readFileSync(file, 'utf8').split(from).length - 1
  if (found !== 1) return Promise.resolve(`${rule}: its code was found ${found} times in ${file}`)
  return new Promise((resolve) => {
    const run = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', test], {
      env: { ...process.env, BREAK: String(index) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const output: string[] = []
    for (const stream of [run.stdout, run.stderr])
      stream.on('data', (part: Buffer) => output.push(part.toString()))
    run.on('close', (code) => {
      // A crash while loading also fails, but proves nothing about the rule.
      const didNotice = code !== 0 && /AssertionError/.test(output.join(''))
      resolve(didNotice ? null : `${rule}: broken in ${file}, and ${test} did not notice`)
    })
  })
}

async function checkAll() {
  const problems: string[] = []
  const waiting = [...BROKEN.entries()]
  const work = async (): Promise<void> => {
    const next = waiting.shift()
    if (!next) return
    const problem = await check(next[1], next[0])
    if (problem) problems.push(problem)
    return work()
  }
  await Promise.all(Array.from({ length: AT_ONCE }, work))
  for (const problem of problems) console.error(problem)
  console.info(`${BROKEN.length - problems.length} of ${BROKEN.length} broken rules were noticed.`)
  process.exitCode = problems.length ? 1 : 0
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await checkAll()
