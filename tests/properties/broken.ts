import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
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
  // A name with a folder in it is a test outside this one.
  test: test.includes('/') ? `${test}.test.ts` : `tests/properties/${test}.test.ts`,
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
    `    pool.cashUsd,
`,
    ``,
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
    'if (tick.mint !== old.mint || tick.at < old.lastPriceAt) return old',
    'if (tick.mint !== old.mint) return old',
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
    'At most three coins are open at once',
    'server/engine/risk.ts',
    `open.length >= settings.maxOpenCoins`,
    `open.length >= 99`,
    'tests/engine/risk',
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
    "      this.#deps.store.savePosition(position)\n      this.#saveCost(position, 'buy', fill)",
    '',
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
    'Trades in the hands of the user go on without a model',
    'server/desk.ts',
    "if (this.positions.length && this.control === 'agents')",
    'if (this.positions.length)',
    'deskStates',
  ),
  broken(
    'The user buys by hand only after taking over',
    'server/desk.ts',
    "if (this.control !== 'user') throw new Error('Press Take over first.')",
    '',
    'tests/byHand',
  ),
  broken(
    'Buying by hand keeps every safety rule',
    'server/desk.ts',
    'if (refused) throw new Error(refused)',
    '',
    'tests/byHand',
  ),
  broken(
    'What the user bought is no result of a strategy',
    'shared/types.ts',
    "pickedBy !== 'user'",
    'pickedBy !== undefined || pickedBy === undefined',
    'tests/byHand',
  ),
  broken(
    'Moving a model never writes over another',
    'server/local/files.ts',
    'if (targets.some(({ to }) => existsSync(to)))',
    'if (false as boolean)',
    'tests/modelFiles',
  ),
  broken(
    'A model in use is let go of before its file is touched',
    'server/local/locals.ts',
    'if (this.#engine.loaded === id) await this.#engine.stop()',
    '',
    'tests/modelFiles',
  ),
  broken(
    'A high win rate that loses money is not profitable',
    'shared/profit.ts',
    "return makesMoney ? 'profitable' : 'losses too large'",
    "return 'profitable'",
    'tests/profit',
  ),
  broken(
    'A coin that a stranger sent is no trade of a wallet',
    'server/engine/walletTrades.ts',
    "accounts[place]?.['signer'] !== true",
    '(false as boolean)',
    'tests/wallets',
  ),
  broken(
    'A local model never sells a real coin early',
    'server/desk.ts',
    `if (provider === 'local' && this.#mayBeReal(position))`,
    `if (false as boolean)`,
    'eleventhReview',
  ),
  broken(
    'Losses by hand never make a strategy fail',
    'server/engine/pool.ts',
    `const ownUsd = pool.equityUsd - byHandUsd`,
    `const ownUsd = pool.equityUsd`,
    'eleventhReview',
  ),
  broken(
    'A buy by hand uses the price of now',
    'server/desk.ts',
    `if (problem) throw new Error(`,
    `if (problem && !coin) throw new Error(`,
    'eleventhReview',
  ),
  broken(
    'A look at a wallet that failed is not taken for a quiet wallet',
    'server/walletWatch.ts',
    `if (!Array.isArray(answer)) return`,
    ``,
    'eleventhReview',
  ),
  broken(
    'Near misses never count as a result of the strategy',
    'shared/types.ts',
    `isDeskTrade(trade) && (trade.fitPct ?? 100) >= 100`,
    `isDeskTrade(trade)`,
    'eleventhReview',
  ),
  broken(
    'Settings can be saved while a drive is unplugged',
    'server/local/paths.ts',
    `folders.filter((folder) => !before.localFolders.includes(folder))`,
    `folders`,
    'eleventhReview',
  ),
  broken(
    'What was won by hand before does not count against the next strategy',
    'server/engine/pool.ts',
    `- (pool.byHandAtStartUsd ?? 0)`,
    ``,
    'twelfthReview',
  ),
  broken(
    'A model that was not compared yet is not called useful',
    'shared/localModels.ts',
    `if (isGuessing && shared < LOCAL_GRADED)`,
    `if (false as boolean)`,
    'twelfthReview',
  ),
  broken(
    'Sales nobody saw are unknown',
    'shared/walletProfit.ts',
    `if (gaps.some((gap) => heldAt(trades, gap))) return null`,
    ``,
    'twelfthReview',
  ),
  broken(
    'A buy by hand is held to the price the user saw',
    'server/desk.ts',
    `if (morePct > this.settings.maxSlippagePct)`,
    `if (false as boolean)`,
    'tests/byHand',
  ),
  broken(
    'A buy is held to the price it was decided on',
    'server/engine/fills.ts',
    `Math.min(decidedUsd, coin.priceUsd)`,
    `Math.max(coin.priceUsd, coin.priceUsd)`,
    'tests/byHand',
  ),
  broken(
    'The models decide at the price they were asked about',
    'server/desk.ts',
    `        before.priceUsd,\n      )`,
    `        coin.priceUsd,\n      )`,
    'tests/learning',
  ),
  broken(
    'A real buy is held to the price it was decided on',
    'server/live/broker.ts',
    `if (leastOf(first.outAmount, this.#slippagePct) >= least)`,
    `if (first.outAmount > 0n)`,
    'tests/live',
  ),
  broken(
    'A second offer is held to that price as well',
    'server/live/broker.ts',
    `return leastOf(second.outAmount, slippagePct) >= least ?`,
    `return second.outAmount > 0n ?`,
    'tests/live',
  ),
  broken(
    'One wrong candle is no profit',
    'server/engine/downtime.ts',
    `top < known.price * JUMP ||`,
    `top > 0 ||`,
    'thirteenthReview',
  ),
  broken(
    'The feed only gets prices that were believed',
    'server/engine/universe.ts',
    `for (const tick of [...usable, ...rode]) riders`,
    `for (const tick of answers) riders`,
    'fourteenthReview',
  ),
  broken(
    'A briefing never tells a result that rests on too few coins',
    'server/agents/briefing.ts',
    `count < RULES.enoughCoins || avgPct === null`,
    `avgPct === null`,
    'tests/briefing',
  ),
  broken(
    'A stop passed right after the last price is found',
    'server/engine/downtime.ts',
    `isStopped: isLow && isKnown`,
    `isStopped: false`,
    'tests/downtime',
  ),
  broken(
    'A longer strategy is not called profitable while it may be luck',
    'shared/profit.ts',
    `(confidenceProfitablePct ?? 0) >= SURE_PCT`,
    `(confidenceProfitablePct ?? 0) >= 0`,
    'tests/profit',
  ),
  broken(
    'A longer strategy needs its tests before real money',
    'server/engine/analytics.ts',
    `passed: passedTests.includes(stats.strategy)`,
    `passed: true`,
    'tests/engine/analytics',
  ),
  broken(
    'Too few similar coins say nothing',
    'server/tradeProjection.ts',
    `coins.length >= RULES.enoughCoins)`,
    `coins.length >= 1)`,
    'tests/tradeProjection',
  ),
  broken(
    'A proven strategy leaves coins whose kind made too little',
    'server/desk.ts',
    `if (tooLow) return tooLow`,
    ``,
    'tests/learning',
  ),
  broken(
    'No buy with more slippage than allowed',
    'server/desk.ts',
    `return slippagePct > maxSlippagePct`,
    `return slippagePct > 100`,
    'tests/byHand',
  ),
  broken(
    'The cloud decides early sales while it is there',
    'server/agents/pilot.ts',
    `!!this.#deps.hasCloud?.()`,
    `false`,
    'tests/nearFits',
  ),
  broken(
    'A stop never waits for a better price',
    'server/live/broker.ts',
    `isCalm && !this.#owed.has(positionId)`,
    `(true as boolean)`,
    'tests/live',
  ),
  broken(
    'A stop that was passed while the app was off still counts',
    'server/desk.ts',
    `if (tick && this.#hasGap(position, tick)) {`,
    `if (tick && (false as boolean)) {`,
    'tests/downtime',
  ),
  broken(
    'A price under the stop does not wait for candles',
    'server/desk.ts',
    `this.settings, now)?.reason === 'stop')`,
    `this.settings, now)?.reason === 'time')`,
    'tests/downtime',
  ),
  broken(
    'Coins a trader never sold count as lost',
    'shared/walletProfit.ts',
    'if (!isSold && now - lastAt < FORGOTTEN_MS) return null',
    'if (!isSold) return null',
    'tests/walletProfit',
  ),
  broken(
    'Nobody who loses money is followed',
    'shared/wallets.ts',
    "verdictOf(wallet) !== 'losing'",
    '(true as boolean)',
    'tests/walletProfit',
  ),
  broken(
    'Several wallets of one person count once',
    'shared/wallets.ts',
    'personOf(wallets.get(wallet)!)',
    'wallet',
    'tests/wallets',
  ),
  broken(
    'A coin near the rules is never copied with real money',
    'server/desk.ts',
    'const isPractice = isNear ||',
    'const isPractice =',
    'tests/learning',
  ),
  broken(
    'A used-up limit is shown as used up',
    'server/agents/usage.ts',
    'usedPct: 100, resetsAt: blockedUntil }',
    'usedPct: 0, resetsAt: blockedUntil }',
    'tests/usage',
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
    'Math.min(highest, Math.max(lowest, value))',
    'Math.min(highest, value)',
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
  broken(
    'A rise needs a second source',
    'server/engine/priceGuard.ts',
    'return !second && doubt.readings',
    'return doubt.readings',
    'tests/engine/priceGuard',
  ),
  broken(
    'A single low reading is not a fall yet',
    'server/engine/priceGuard.ts',
    'if (isFall) return isSame && now - before.lastAt <= FALL_MS',
    'if (isFall) return true',
    'tests/engine/priceGuard',
  ),
  broken(
    'Nothing is sold at an old price',
    'server/engine/paper.ts',
    'if (now - position.lastPriceAt >= STALE_MS) return null',
    '',
    'exits',
  ),
  broken(
    'A coin without a cost quote is not bought',
    'server/desk.ts',
    'if (this.#deps.costPct && costPct === undefined)',
    'if (costPct === null)',
    'findings',
  ),
  broken(
    'A paused desk buys nothing',
    'server/desk.ts',
    'if (this.#interrupted(signal) || this.pausedUntil !== null) return',
    'if (this.#interrupted(signal)) return',
    'findings',
  ),
  broken(
    'Nothing is bought while the database is away',
    'server/desk.ts',
    "if (!this.#deps.store.canBuy) return 'The database is away, so nothing new is bought.'",
    '',
    'tests/desk',
  ),
  broken(
    'A record that fails the first check is not used',
    'server/store.ts',
    'if (!checked.success) {',
    'if (checked.error && kind === "live") {',
    'tests/database',
  ),
  broken(
    'A record the database refuses is not used',
    'server/store.ts',
    'this.#forget(waiting)\n',
    '\n',
    'tests/database',
  ),
  broken(
    'A late copy cannot reopen a finished trade',
    'server/db/records.ts',
    "conflict.column('id').doUpdateSet(row).where('trades.status', '=', 'open'),",
    "conflict.column('id').doUpdateSet(row),",
    'tests/database',
  ),
  broken(
    'The agents cannot see blind tests',
    'server/db/migrations/0001_records.ts',
    'grant usage on schema public to desk_agents;',
    'grant usage on schema public, blind to desk_agents; grant select on blind.candles to desk_agents;',
    'tests/database',
  ),
  broken(
    'A balance is its start plus its trades',
    'server/db/care.ts',
    '    )) > 0.0001',
    '    )) > 1000000',
    'tests/database',
  ),
  broken(
    'A fault of the database never costs a record',
    'server/store.ts',
    'if (!isRefusal(error)) throw error',
    '',
    'store',
  ),
  broken(
    'A sale never brings less than nothing',
    'server/engine/paper.ts',
    'Math.min(grossUsd, feeUsd(grossUsd, settings.feePct, settings.fixedFeeUsd))',
    'feeUsd(grossUsd, settings.feePct, settings.fixedFeeUsd)',
    'findings',
  ),
  broken(
    'One reading of an empty pool is not believed',
    'server/engine/paper.ts',
    'const isDoubtful = seemsDrained && doesPriceHold && !old.doubtsLiquidity',
    'const isDoubtful = false',
    'findings',
  ),
  broken(
    'Only time spent asking writes a coin off',
    'server/desk.ts',
    'ticks.length ? Math.min(ROUND_MS, now - this.#askedAt) : 0',
    'now - this.#askedAt',
    'findings',
  ),
  broken(
    'Unread balances are not replaced',
    'server/desk.ts',
    `    if (!this.#knowsPool()) return pool
`,
    ``,
    'tests/desk',
  ),
  broken(
    'Close everything reaches real coins without a paper price',
    'server/desk.ts',
    'void this.#deps.live?.paperSold(position.id, exit.sellFraction, exit.sellFraction >= 1)',
    '',
    'findings',
  ),
  broken(
    'One reading seen twice is one reading',
    'server/engine/priceGuard.ts',
    'if (isSame && now - before.lastAt < APART_MS) return false',
    '',
    'tests/engine/priceGuard',
  ),
  broken(
    'A secret in the code is found',
    'tools/checkSecrets.ts',
    'isReal?.(found) ?? true',
    'false',
    'tests/secrets',
  ),
  broken(
    'A deleted secret is still found before a push',
    'tools/checkSecrets.ts',
    "if (!line.startsWith('+') || at.path === LOCK_FILE) return []",
    'if (at.path) return []',
    'tests/secrets',
  ),
  broken(
    'A coin from a launchpad that is off or unknown is nowhere',
    'shared/coinRules.ts',
    `return accessOf(coin, rules) === 'off' ? 'its launchpad is switched off' : null`,
    `return null`,
    'tests/launchpadRules',
  ),
  broken(
    'No coin under $1M is used',
    'shared/coinRules.ts',
    `  coin.mcapUsd >= MIN_MCAP_USD ? whyNotShown(coin, rules)`,
    `  coin.mcapUsd ? whyNotShown(coin, rules)`,
    'tests/launchpadRules',
  ),
  broken(
    'A coin without a known launchpad stays out',
    'shared/coinRules.ts',
    `    : 'off'`,
    `    : 'full'`,
    'tests/launchpadRules',
  ),
  broken(
    'Test coins never use the pool',
    'shared/coinRules.ts',
    `(accessOf(coin, rules) !== 'full'`,
    `((false as boolean)`,
    'tests/launchpadRules',
  ),
  broken(
    'A switch turned off while the judges think still counts',
    'server/desk.ts',
    `    if (refused) return \`Not bought: \${refused}.\`
`,
    ``,
    'tests/launchpadRules',
  ),
  broken(
    'Study mode follows the launchpad switches',
    'server/desk.ts',
    'if (hidden) throw new Error(`${coin.symbol} cannot be studied: ${hidden}.`)',
    '',
    'tests/launchpadRules',
  ),
  broken(
    'What a coin takes from transfers is part of its cost',
    'server/engine/fills.ts',
    'null : 2 * coin.transferFeePct',
    'null : 0 * coin.transferFeePct',
    'tests/launchpadRules',
  ),
  broken(
    'A coin joins the feed a little above the minimum',
    'server/engine/priority.ts',
    `isJoining ? JOIN_MCAP_USD : MIN_MCAP_USD`,
    `isJoining ? MIN_MCAP_USD : MIN_MCAP_USD`,
    'tests/launchpadRules',
  ),
  broken(
    'The database refuses a buy from a launchpad that is not full',
    'server/db/migrations/0002_launchpad_rules.ts',
    `if launchpad_access <> 'full' then`,
    `if false then`,
    'store',
  ),
  broken(
    'The database refuses a buy under $1M',
    'server/db/migrations/0002_launchpad_rules.ts',
    `if new.entry_mcap_usd is null or new.entry_mcap_usd < 1000000 then`,
    `if false then`,
    'store',
  ),
  broken(
    'A late buy is judged by the switch at that moment',
    'server/db/migrations/0002_launchpad_rules.ts',
    `at <= new.opened_at order by`,
    `true order by`,
    'store',
  ),
  broken(
    'An open trade is still saved after a switch goes off',
    'server/db/migrations/0002_launchpad_rules.ts',
    `if exists (select 1 from trades where id = new.id) then`,
    `if false then`,
    'store',
  ),
  broken(
    'A guessed balance is never on the chart',
    'server/desk.ts',
    'if (this.running && !this.#hasGuessedBalances &&',
    'if (this.running &&',
    'store',
  ),
  broken(
    'No variable has the type any',
    'tools/noHiddenAny.ts',
    'if (isAny(type)) return true',
    'if (isAny(type)) return false',
    'tests/types',
  ),
  broken(
    'A trade whose buy was refused is not counted',
    'server/store.ts',
    `if (waiting.kind === 'trade' && this.#refusedBuys.has(waiting.id))`,
    `if (false as boolean)`,
    'thirdReview',
  ),
  broken(
    'A coin with an unknown transfer fee is not bought',
    'server/engine/fills.ts',
    'coin.transferFeePct == null ? null',
    'coin.transferFeePct == null ? 0',
    'thirdReview',
  ),
  broken(
    'The market cap moves along with the price',
    'shared/coinRules.ts',
    `mcapUsd: coin.mcapUsd * (priceUsd / coin.priceUsd),`,
    `mcapUsd: coin.mcapUsd,`,
    'thirdReview',
  ),
  broken(
    'Settings that were not read yet are not written over',
    'server/desk.ts',
    `    if (this.#hasGuessedBalances) throw new Error(SETTINGS_UNKNOWN)
    const was`,
    `    const was`,
    'thirdReview',
  ),
  broken(
    'A coin worth $1M about an hour after it was made is never shown',
    'shared/coinRules.ts',
    `  if (coin.earlyRise === 'jumped')`,
    `  if (false as boolean)`,
    'tests/launchpadRules',
  ),
  broken(
    'A coin is not bought before its early rise is checked',
    'shared/coinRules.ts',
    `  earlyRise === 'fine' || earlyRise === 'old'`,
    `  earlyRise !== 'jumped'`,
    'tests/launchpadRules',
  ),
  broken(
    'The database refuses a coin that rose too fast',
    'server/db/migrations/0004_early_rise.ts',
    `early_rise = 'jumped' and`,
    `false and`,
    'store',
  ),
  broken(
    'A coin under $1M is never wanted',
    'server/engine/priority.ts',
    `  status: 'small',
  wantedBy: [],`,
    `  status: 'ready',
  wantedBy: ['scalp'],`,
    'tests/launchpadRules',
  ),
  broken(
    'A scam stays a scam in the database',
    'server/db/records.ts',
    `      .where('early_rise', 'is distinct from', 'jumped')
`,
    ``,
    'store',
  ),
  broken(
    'Missing first candles are not taken for a small coin',
    'server/engine/earlyRise.ts',
    `if (!isWhole) return null`,
    ``,
    'fourthReview',
  ),
  broken(
    'Nothing is checked before the history is read',
    'server/earlyRises.ts',
    `isDue && this.#deps.store.hasReadHistory`,
    `isDue`,
    'tests/launchpadRules',
  ),
  broken(
    'One wrong price does not decide about a scam',
    'server/earlyRises.ts',
    `    return before.isConfirmed`,
    `    return true`,
    'tests/launchpadRules',
  ),
  broken(
    'Only the strategy in charge spends the pool',
    'server/engine/risk.ts',
    `if (pool.strategy !== strategy)`,
    `if (false as boolean)`,
    'tests/engine/risk',
  ),
  broken(
    'Only coins of the strategy in charge are judged',
    'server/desk.ts',
    `fitPctOf(scored, settings, this.pool.strategy)`,
    `fitPctOf(scored, settings, 'any')`,
    'tests/pool',
  ),
  broken(
    'Nothing is bought from an empty pool',
    'server/engine/risk.ts',
    `if (isEmpty(pool, settings))`,
    `if (false as boolean)`,
    'tests/engine/risk',
  ),
  broken(
    'A trade is never smaller than $5',
    'server/engine/risk.ts',
    `if (!(sizeUsd >= RULES.smallestTradeUsd))`,
    `if (!(sizeUsd > 0))`,
    'tests/engine/risk',
  ),
  broken(
    'An unproven strategy trades at half size',
    'server/engine/risk.ts',
    `(isProven ? 1 : RULES.unprovenSize)`,
    `1`,
    'tests/engine/risk',
  ),
  broken(
    'Real money never copies an unproven strategy',
    'server/desk.ts',
    `if (!isPractice && checkedBy.size > 1`,
    `if (checkedBy.size > 1`,
    'tests/learning',
  ),
  broken(
    'A failing strategy is replaced',
    'server/engine/pool.ts',
    `pct === null || count < RULES.switchAfterTrades || pct <= limitPct`,
    `pct === null || count >= 0 || pct <= limitPct`,
    'tests/engine/pool',
  ),
  broken(
    'A strategy needs ten trades before its failures count',
    'server/engine/pool.ts',
    ` || count < RULES.switchAfterTrades`,
    ``,
    'tests/engine/pool',
  ),
  broken(
    'Nothing is bought while the strategy changes',
    'server/desk.ts',
    `      if (this.#changing) return this.#set('scanning', 'Choosing the next strategy.')
`,
    ``,
    'tests/pool',
  ),
  broken(
    'An agent chooses only from what code allows',
    'server/desk.ts',
    `options.find((option) => option === asked?.strategy) ?? options[0]!`,
    `asked?.strategy ?? options[0]!`,
    'tests/pool',
  ),
  broken(
    'The pool is never refilled during a trade',
    'server/desk.ts',
    `if (!this.positions.length) this.#refill()`,
    `this.#refill()`,
    'tests/pool',
  ),
  broken(
    'A pool that ended cannot be opened again',
    'server/db/records.ts',
    `.doUpdateSet(values).where('pools.status', '<>', 'closed')`,
    `.doUpdateSet(values)`,
    'tests/database',
  ),
  broken(
    'The daily loss limit sells everything',
    'server/desk.ts',
    `this.pool.equityUsd <= this.pool.dayStartEquityUsd * (1 - dailyLossLimitPct / 100)`,
    `false as boolean`,
    'tests/pool',
  ),
  broken(
    'A model that is switched off is not asked',
    'server/agents/usage.ts',
    `usage.configured && usage.enabled`,
    `usage.configured`,
    'tests/pool',
  ),
  broken(
    'A sale is saved as one step',
    'server/store.ts',
    `      this.#local.together(work)
    } finally {
      this.#saved = null
    }
    for (const change of saved) change()`,
    `      this.#local.together(work)
    } finally {
      this.#saved = null
      for (const change of saved) change()
    }`,
    'fifthReview',
  ),
  broken(
    'Starting again never closes the pool after it',
    'server/db/records.ts',
    `      .where('number', '<=', lastPool)
`,
    ``,
    'fifthReview',
  ),
  broken(
    'No strategy is replaced on unread results',
    'server/desk.ts',
    ` || !this.#deps.store.hasReadHistory) return`,
    `) return`,
    'fifthReview',
  ),
  broken(
    'A model that is off gets no test question',
    'server/agents/signIn.ts',
    `if (ok && isOn &&`,
    `if (ok &&`,
    'fifthReview',
  ),
  broken(
    'A trade without a pool is not paid by the one in use',
    'server/db/records.ts',
    `    .where('number', '=', number ?? null)
`,
    `    .where('status', '<>', 'closed')
`,
    'fifthReview',
  ),
  broken(
    'A balance that cannot be read is unknown, never zero',
    'server/engine/bundlers.ts',
    "if (typeof encoded !== 'string')\n    throw new Error('The balance of a linked wallet is not readable.')",
    "if (typeof encoded !== 'string') return 0n",
    'tests/bundlers',
  ),
  broken(
    'An old scan does not count',
    'server/bundlerScans.ts',
    `bundledPct: isOld ? null : check.heldPct`,
    `bundledPct: check.heldPct`,
    'tests/bundlers',
  ),
  broken(
    'Linked wallets over the limit block a buy',
    'server/engine/funnel.ts',
    `coin.bundledPct === null || coin.bundledPct > settings.maxBundledPct`,
    `coin.bundledPct === null`,
    'tests/bundlers',
  ),
  broken(
    "A curve is nobody's wallet",
    'server/engine/bundlers.ts',
    `if (wallet !== curve) bought`,
    `bought`,
    'tests/bundlers',
  ),
  broken(
    'Only exchanges that choose what they list are counted',
    'server/engine/listings.ts',
    `market && Object.hasOwn(EXCHANGES, market) ? [EXCHANGES[market]!] : []`,
    `market ? [EXCHANGES[market] ?? market] : []`,
    'tests/listings',
  ),
  broken(
    'A listing seen at the first look is not called new',
    'server/listings.ts',
    `isNew: before !== undefined`,
    `isNew: true`,
    'tests/listings',
  ),
  broken(
    'A setting never ends the pool in use',
    'server/desk.ts',
    `if (isEmpty(this.pool, settings) && !isEmpty(this.pool, this.settings))`,
    `if (false as boolean)`,
    'fifthReview',
  ),
  broken(
    'A real coin is sold when a sale cannot be saved',
    'server/desk.ts',
    `      if (trade) void this.#deps.live?.paperSold(position.id, exit.sellFraction, true)
`,
    ``,
    'fifthReview',
  ),
  broken(
    'A safety report that was not read blocks a buy',
    'server/engine/funnel.ts',
    `if (coin.rugRisks === null)`,
    `if (coin.rugRisks === null) return null
  if (coin.rugRisks === null)`,
    'sixthReview',
  ),
  broken(
    'A group that cannot be read is not left out',
    'server/engine/bundlers.ts',
    `    if (!Array.isArray(nodes)) throw unreadable()
`,
    `    if (!Array.isArray(nodes)) return []
`,
    'sixthReview',
  ),
  broken(
    'A listing that comes back is not new',
    'server/listings.ts',
    `on: [...listed, ...gone] }`,
    `on: listed }`,
    'sixthReview',
  ),
  broken(
    'A coin that is followed is decided only when its time is over',
    'server/db/looks.ts',
    `outcome = 'pending' and at <= \${over}`,
    `outcome = 'pending'`,
    'tests/looks',
  ),
  broken(
    'One wrong price does not decide what became of a coin',
    'server/db/looks.ts',
    `least(price_usd, next_usd) >=`,
    `price_usd >=`,
    'tests/looks',
  ),
  broken(
    'After a silence nothing is known, also not for coins that moved before it',
    'server/db/looks.ts',
    `when gap_at is not null or last_at is null`,
    `when last_at is null`,
    'tests/looks',
  ),
  broken(
    'A coin that was passed over is still followed',
    'server/priceLog.ts',
    `[...this.#lastSeen.keys(), ...looks]`,
    `[...this.#lastSeen.keys()]`,
    'tests/looks',
  ),
  broken(
    'The newest candles are hidden from the agents',
    'server/db/candles.ts',
    `rows.filter(({ at }) => at < hiddenFrom)`,
    `rows`,
    'tests/candleLog',
  ),
  broken(
    'A candle that is not finished is not saved',
    'server/candleLog.ts',
    `startedAt + BAR_MS[size] <= askedAt`,
    `startedAt <= askedAt`,
    'eighthReview',
  ),
  broken(
    'A history counts as read only when it was read to the start',
    'server/candleLog.ts',
    `isLast ? 'read to the start' : null`,
    `'read to the start'`,
    'tests/candleLog',
  ),
  broken(
    'A model is compared with another on the same questions only',
    'server/db/models.ts',
    `on rival.mint = graded.mint and rival.at = graded.at
        and rival.full_model`,
    `on rival.full_model`,
    'tests/modelTrials',
  ),
  broken(
    'A local model is examined only on coins whose result is known',
    'server/db/models.ts',
    `.where('look.outcome', 'in', ['up', 'down'])`,
    ``,
    'tests/modelTrials',
  ),
  broken(
    'A busy computer is no failure of a model',
    'server/agents/judges.ts',
    `if (failure instanceof BusyComputer) return null`,
    ``,
    'tests/modelTrials',
  ),
  broken(
    'A local model leaves RAM for everything else',
    'server/local/engine.ts',
    `if (!(this.#deps.hasRam ?? hasRamFor)())`,
    `if (false as boolean)`,
    'tests/localModels',
  ),
  broken(
    'Notes about one kind of question do not reach another',
    'server/local/notes.ts',
    `.update(kind)`,
    `.update('')`,
    'tests/localModels',
  ),
  broken(
    'Models are not compared when usage is short',
    'server/agents/judges.ts',
    `level === 'ok' && (usedPct ?? 0) <= MOST_USED_FOR_TRIALS`,
    `level === 'ok' && usedPct !== null`,
    'tests/modelTrials',
  ),
  broken(
    'Income belongs to the coin with that address',
    'server/engine/market.ts',
    `if (!address?.startsWith(SOLANA) || project === null) continue`,
    `if (!address || project === null) continue`,
    'tests/market',
  ),
  broken(
    'Made-up records are found',
    'server/db/care.ts',
    `Number(count) ?`,
    `Number(count) > 1 ?`,
    'tests/models',
  ),
  broken(
    'The backtester sees nothing from after its period',
    'server/engine/lab.ts',
    `.filter(({ t: at }) => at < period.to)`,
    ``,
    'engine/lab',
  ),
  broken(
    'A strategy that knows the future does not pass',
    'server/engine/lab.ts',
    `looksAhead(strategy, series)`,
    `(false as boolean)`,
    'engine/lab',
  ),
  broken(
    'A failed comparison never stops the model that trades',
    'server/agents/usage.ts',
    `if (call.job === 'trial') return`,
    ``,
    'seventhReview',
  ),
  broken(
    'What a project gives back expires when it is no longer reported',
    'server/marketWatch.ts',
    `this.#now() - earnings.checkedAt < EARNINGS_KEPT_MS`,
    `(true as boolean)`,
    'seventhReview',
  ),
  broken(
    'Nothing is removed without a backup that works',
    'server/db/care.ts',
    `purged: isEmpty ? [] : await purgeWrong(database)`,
    `purged: await purgeWrong(database)`,
    'tests/models',
  ),
  broken(
    'Every launchpad that is on keeps places in the feed',
    'server/marketFeed.ts',
    `return place < SURE_PLACES`,
    `return true`,
    'tests/coinFeed',
  ),
  broken(
    'A version gets one try at the blind test',
    'server/db/labResults.ts',
    `if (before) return`,
    `if (before && (false as boolean)) return`,
    'tests/blindTest',
  ),
  broken(
    'Only what passed both backtests may take the blind test',
    'server/db/labResults.ts',
    `if (!hasPassed('backtest-1') || !hasPassed('backtest-2'))`,
    `if (!hasPassed('backtest-1'))`,
    'tests/blindTest',
  ),
  broken(
    'A blind test may not do worse than was written down',
    'server/db/labResults.ts',
    `result.averagePct >= lowPct`,
    `(true as boolean)`,
    'tests/blindTest',
  ),
  broken(
    'The hidden prices wear out',
    'server/db/labResults.ts',
    `if (block.versions_tested >= MOST_VERSIONS)`,
    `if (false as boolean)`,
    'tests/blindTest',
  ),
  broken(
    'Paper trades and followed coins are never added together',
    'server/db/periods.ts',
    `from placed group by source, unit, start`,
    `from placed group by unit, start, source having source = 'pool'`,
    'tests/periods',
  ),
  broken(
    'New hidden prices cover as much time as the old ones',
    'server/db/labResults.ts',
    `if (now - to < to - from) return false`,
    `if (now <= to) return false`,
    'ninthReview',
  ),
  broken(
    'A refused local model cannot be used',
    'server/local/locals.ts',
    `if (model.verdict === 'refused') throw new Error(\`\${model.id} may`,
    `if (false as boolean) throw new Error(\`\${model.id} may`,
    'tests/localModels',
  ),
  broken(
    'A local model never pushes another program off the graphics card',
    'server/local/engine.ts',
    `if (bytes + ROOM_BYTES > card.freeBytes)`,
    `if (false as boolean)`,
    'tests/localModels',
  ),
  broken(
    'A damaged download is not kept',
    'server/local/hub.ts',
    `if (hash.digest('hex') !== file.sha256)`,
    `if (false as boolean)`,
    'tests/localModels',
  ),
  broken(
    'The version of a strategy knows collapses',
    'server/lab.ts',
    `random() < 0.01 ? (random() - 0.6) * 1.2 : 0`,
    `0`,
    'tenthReview',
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

/** Two, with one worker each, so the computer stays usable. */
const AT_ONCE = 2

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
      const said = output.join('')
      const problem = !/Tests\s+\S*\d/.test(stripVTControlCharacters(said))
        ? `${test} did not run, so nothing is known`
        : `broken in ${file}, and ${test} did not notice`
      const didNotice = code !== 0 && said.includes('AssertionError')
      resolve(didNotice ? null : `${rule}: ${problem}`)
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
