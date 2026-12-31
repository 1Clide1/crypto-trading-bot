import type {
  LiveHolding,
  LiveLimits,
  LiveState,
  LiveTrade,
  Position,
  StrategyId,
} from '../../shared/types.ts'
import type { Store } from '../store.ts'
import { FEE_ROOM } from './checkSwap.ts'
import { SOL, jupiter, solPriceUsd } from './jupiter.ts'
import type { Order, SwapResult, SwapService } from './jupiter.ts'
import { impactPct } from '../engine/fills.ts'
import type { TradingWallet } from './wallet.ts'

export const CONFIRMATION = 'TRADE REAL MONEY'
export const TEST_CONFIRMATION = 'TEST TRADE'
/** One of the most traded coins, so the test shows the connection works and costs little else. */
const TEST_COIN = { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK (test)' }
const TEST_SHARE_PCT = 15
/** However full the wallet is, a test never spends more than this. */
const TEST_MAX_USD = 5
const LAMPORTS = 1e9
/** Kept back for network fees, so a coin can always be sold again. */
const RESERVE_SOL = 0.01
const MAX_ROUND_TRIP_PCT = 4
const RETRY_MS = 10_000
const SOL_PRICE_MS = 30_000
/** A sent swap that has not landed after this long never will. */
const LANDS_WITHIN_MS = 120_000
const FRACTION_UNITS = 1_000_000n

interface LiveDeps {
  store: Store
  /** The most a buy may cost more than its quote. */
  maxSlippagePct?: () => number
  /** Paper trades that are still open. A real coin without one has to be sold. */
  openPaperIds: () => string[]
  announce: (good: boolean, text: string) => void
  onChange: () => void
  /** Why this trade may not be copied with real money, or null when it may. */
  mayNotCopy: (position: Position) => string | null
  /** Why a strategy has not earned real money yet. null once its paper results have. */
  notProven: (strategy: StrategyId) => string | null
  service?: SwapService
  now?: () => number
  /** How long to wait before checking whether an unclear swap landed. */
  settleMs?: number
}

/** A buy that was sent but not confirmed yet. */
interface Buying {
  positionId: string
  mint: string
  symbol: string
  lamports: string
  balanceBefore: string
  at: number
}
/** The part that survives a restart. The key is never in it. */
export interface LiveLedger {
  address: string | null
  /** Saved before a buy is sent, so a crash cannot leave a coin nobody knows about. */
  buying: Buying | null
  holdings: LiveHolding[]
  trades: LiveTrade[]
}

interface Swap {
  from: string
  to: string
  amount: bigint
  order: Order
  /** How much of the coin the wallet had before, to see whether an unclear swap landed. */
  coinBefore: bigint
  /** The most it may bring less than its quote. */
  slippagePct: number
  /** Runs while the swap is checked. Nothing is sent unless it answers true. */
  isWanted?: () => Promise<boolean>
  onSend?: () => void
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const inSol = (lamports: bigint) => Number(lamports) / LAMPORTS
/** A stop may bring at most 3% less than its quote. Anything else is held to the user's own limit. */
const STOP_SLIPPAGE_PCT = 3
/** What trading the coin costs one way, as quoted when it was decided, without the push on the price. */
const feePctOf = ({ roundTripPct = 0, costUsd, liquidityUsd }: Position) =>
  Math.max(0, roundTripPct / 2 - impactPct(costUsd, liquidityUsd))
const leastOf = (quoted: bigint, slippagePct: number) =>
  (quoted * BigInt(Math.round((100 - slippagePct) * 100))) / 10_000n

/**
 * Repeats one strategy's paper trades with real money, inside limits only the user can set.
 * Off at every launch. Agents have no command that reaches this.
 */
export class LiveBroker {
  #deps: LiveDeps
  #service: SwapService
  #wallet: TradingWallet | null = null
  #limits: LiveLimits | null = null
  #ledger: LiveLedger
  #balanceSol: number | null = null
  #problem: string | null = null
  /** One swap at a time, in order, so limits are always checked against settled facts. */
  #queue: Promise<unknown> = Promise.resolve()
  /** Sales to try again, and how much of the coin should be left afterwards. */
  #owed = new Map<string, { keep: bigint; at: number }>()
  #checkedBuyAt = 0
  #solUsd: { value: number; at: number } | null = null

  constructor(deps: LiveDeps) {
    this.#deps = deps
    this.#service = deps.service ?? jupiter
    this.#ledger = deps.store.liveLedger()
  }
  #now = () => (this.#deps.now ?? Date.now)()

  get #slippagePct() {
    return Math.min(STOP_SLIPPAGE_PCT, this.#deps.maxSlippagePct?.() ?? STOP_SLIPPAGE_PCT)
  }
  /** Whether real money is in this trade, or on its way into it. */
  hasCopy(positionId: string): boolean {
    const { holdings, buying } = this.#ledger
    return [...holdings, buying].some((entry) => entry?.positionId === positionId)
  }
  get #isOpen() {
    return this.#ledger.holdings.length > 0 || this.#ledger.buying !== null
  }
  get state(): LiveState {
    const { holdings, trades } = this.#ledger
    return {
      address: this.#wallet?.address ?? null,
      balanceSol: this.#balanceSol,
      enabled: this.#limits !== null,
      limits: this.#limits,
      resultUsd: sum(trades.map((trade) => trade.resultUsd)),
      holdings,
      trades: trades.slice(-30).toReversed(),
      problem:
        this.#problem ??
        (this.#isOpen && !this.#wallet
          ? 'Real coins are open from last time and are not protected. Enter the key, or sell them in your wallet.'
          : null),
    }
  }

  /** Takes in what the database knows, when it was away at the start. */
  readHistory() {
    if (!this.#wallet && !this.#isOpen) this.#ledger = this.#deps.store.liveLedger()
  }

  async connect(wallet: TradingWallet) {
    if (!this.#deps.store.knowsBalances)
      throw new Error('The database is away, so open real coins are not known yet. Try again soon.')
    if (this.#limits) throw new Error('Turn real money off before changing the wallet.')
    const { address } = this.#ledger
    if (this.#isOpen && address && address !== wallet.address)
      throw new Error(`Real coins are still open in the wallet ${address}. Connect that one first.`)
    this.#wallet = wallet
    this.#problem = null
    this.#save({ ...this.#ledger, address: wallet.address })
    await this.#refreshBalance()
    await this.#inOrder(() => this.#recoverBuy())
  }
  disconnect() {
    if (this.#isOpen) throw new Error('Sell the open real coins first.')
    this.#limits = null
    this.#wallet = null
    this.#balanceSol = null
    this.#deps.onChange()
  }

  enable(limits: LiveLimits, confirmation: string) {
    if (confirmation !== CONFIRMATION) throw new Error(`Type ${CONFIRMATION} to turn this on.`)
    if (!this.#wallet) throw new Error('Connect the wallet first.')
    const problem = this.#deps.notProven(limits.strategy)
    if (problem) throw new Error(problem)
    if (limits.tradeUsd >= limits.maxLossUsd)
      throw new Error('The most you accept to lose has to be more than one trade plus its fees.')
    this.#limits = limits
    this.#problem = null
    this.#deps.announce(true, `Real money is ON, up to $${limits.maxLossUsd} of losses in total.`)
    this.#deps.onChange()
  }
  /** Stops buying. Coins already bought are still sold when their paper trade closes. */
  disable(why = 'You turned real money off.') {
    if (!this.#limits) return
    this.#limits = null
    this.#deps.announce(false, why)
    this.#deps.onChange()
  }

  /** The user's own check: one small real buy, sold again at once. */
  testTrade(confirmation: string): Promise<void> {
    if (confirmation !== TEST_CONFIRMATION)
      throw new Error(`Type ${TEST_CONFIRMATION} to make the test trade.`)
    if (!this.#wallet) throw new Error('Connect the wallet first.')
    if (this.#limits) throw new Error('Turn real money off before testing.')
    if (this.#isOpen) throw new Error('Sell the open real coins first.')
    return this.#inOrder(async () => {
      const [solUsd] = await Promise.all([this.#solPrice(), this.#refreshBalance()])
      const balance = this.#balanceSol ?? 0
      const spendSol = Math.min((balance * TEST_SHARE_PCT) / 100, TEST_MAX_USD / solUsd)
      if (balance < spendSol + RESERVE_SOL) throw new Error('The wallet has too little SOL.')
      const id = `test-${this.#now()}`
      const isBought = await this.#open({ id, ...TEST_COIN }, spendSol, solUsd, () => true)
      if (!isBought)
        throw new Error(`The wallet already holds ${TEST_COIN.symbol}, so no test was made.`)
      await this.#sellDownTo(id, 0n)
    })
  }

  /** decidedUsd: what the coin cost when it was decided. The real buy is held to that price as well. */
  paperBought(position: Position, decidedUsd: number): Promise<void> {
    // Checked here as well, because this is the last step before real money.
    if (this.#deps.mayNotCopy(position)) return Promise.resolve()
    return this.#inOrder(() => this.#buy(position, decidedUsd))
  }
  /**
   * fraction is of what the paper position still held; closed sells whatever is left. isCalm: taking
   * a profit, so the price matters more than the second. A stop never waits for a better price.
   */
  paperSold(positionId: string, fraction: number, closed: boolean, isCalm = false): Promise<void> {
    return this.#inOrder(async () => {
      const held = this.#ledger.holdings.find((entry) => entry.positionId === positionId)
      if (!held) return
      const rest = this.#owed.get(positionId)?.keep ?? BigInt(held.tokens)
      const slice = (rest * BigInt(Math.round(fraction * 1e6))) / FRACTION_UNITS
      await this.#sellDownTo(positionId, closed ? 0n : rest - slice, isCalm)
    })
  }
  async sellAll(): Promise<void> {
    this.disable()
    await Promise.all(this.#ledger.holdings.map((held) => this.paperSold(held.positionId, 1, true)))
  }
  /** Sells real coins whose paper trade is gone, and repeats whatever did not go through. */
  reconcile() {
    if (!this.#wallet) return
    const now = this.#now()
    if (this.#ledger.buying && now - this.#checkedBuyAt > RETRY_MS) {
      this.#checkedBuyAt = now
      void this.#inOrder(() => this.#recoverBuy())
    }
    const open = new Set(this.#deps.openPaperIds())
    for (const { positionId } of this.#ledger.holdings) {
      const owed = this.#owed.get(positionId)
      if (owed ? now - owed.at < RETRY_MS : open.has(positionId)) continue
      const keep = open.has(positionId) ? (owed?.keep ?? 0n) : 0n
      this.#owed.set(positionId, { keep, at: now })
      void this.#inOrder(() => this.#sellDownTo(positionId, keep))
    }
  }
  /** Resolves when every swap that was asked for has finished. */
  settle(): Promise<unknown> {
    return this.#queue
  }

  #inOrder(work: () => Promise<void>): Promise<void> {
    const next = this.#queue.then(work).catch((error: unknown) => {
      this.#problem = (error as Error).message
      this.#deps.announce(false, `Real money: ${this.#problem}`)
      this.#deps.onChange()
    })
    this.#queue = next
    return next
  }
  #save(ledger: LiveLedger) {
    this.#ledger = ledger
    this.#deps.store.saveLiveLedger(ledger)
    this.#deps.onChange()
  }
  async #refreshBalance() {
    this.#balanceSol = this.#wallet ? inSol(await this.#wallet.lamports()) : null
    this.#deps.onChange()
  }

  /**
   * Everything already lost plus everything still at risk, as if every open coin went to zero.
   * Counted in dollars and in SOL at today's price, whichever is worse.
   */
  #worstCaseUsd(solUsd: number): number {
    const { holdings, trades } = this.#ledger
    const lostUsd = -sum(trades.map((trade) => trade.resultUsd))
    const lostSol = -sum(trades.map((trade) => trade.resultSol))
    const riskUsd = sum(holdings.map((held) => held.costUsd))
    const riskSol = sum(holdings.map((held) => held.costSol))
    return Math.max(Math.max(0, lostUsd) + riskUsd, (Math.max(0, lostSol) + riskSol) * solUsd)
  }

  /** Checks, signs and sends. null when it turned out to be unwanted. */
  async #swap(swap: Swap): Promise<SwapResult | null> {
    const { from, to, amount, order, coinBefore, isWanted, onSend } = swap
    const wallet = this.#wallet
    if (!wallet) throw new Error('The wallet is not connected.')
    const atLeast = leastOf(order.outAmount, swap.slippagePct)
    if (order.inAmount !== amount)
      throw new Error('Jupiter changed the amount, so the swap was refused.')
    if (!order.transaction) throw new Error(order.problem ?? 'Jupiter could not make this swap.')
    const [signed, goAhead] = await Promise.all([
      wallet.sign(order.transaction, { from, to, amount, atLeast }),
      isWanted?.() ?? true,
    ])
    if (!goAhead) return null
    onSend?.()
    return this.#service.execute(signed, order.requestId).catch(async (error: unknown) => {
      // A swap can be reported as failed and still go through, so the wallet has the last word.
      await this.#wait(1)
      const coinNow = await wallet.tokens(from === SOL ? to : from)
      if (coinNow === coinBefore) throw error
      const received = from === SOL ? coinNow - coinBefore : order.outAmount
      return { spent: amount, received, signature: '' }
    })
  }
  async #solPrice(): Promise<number> {
    if (this.#solUsd && this.#now() - this.#solUsd.at < SOL_PRICE_MS) return this.#solUsd.value
    const value = await solPriceUsd(this.#service)
    this.#solUsd = { value, at: this.#now() }
    return value
  }
  #wait = (share: number) =>
    new Promise((resolve) => setTimeout(resolve, (this.#deps.settleMs ?? 15_000) * share))

  /**
   * What a swap really did to the wallet's SOL, with fees and deposits. Kept close to the
   * expected amount, so the user moving SOL at the same moment is not counted as a result.
   */
  async #solMoved(before: bigint, expected: bigint, tries = 25): Promise<number> {
    const moved = ((await this.#wallet?.lamports().catch(() => before)) ?? before) - before
    if (moved === 0n && tries > 1) {
      await this.#wait(0.03)
      return this.#solMoved(before, expected, tries - 1)
    }
    const isPlausible = moved >= expected - FEE_ROOM && moved <= expected + FEE_ROOM
    return inSol(isPlausible ? moved : expected - (moved === 0n ? 0n : FEE_ROOM))
  }

  async #buy(position: Position, decidedUsd: number) {
    const { id, strategy, mint, symbol } = position
    const limits = this.#limits
    const wallet = this.#wallet
    if (!limits || limits.strategy !== strategy || !wallet || this.#isOpen) return
    if (this.#ledger.trades.some((trade) => trade.mint === mint)) return
    const [solUsd] = await Promise.all([this.#solPrice(), this.#refreshBalance()])
    const roomUsd = inSol(FEE_ROOM) * solUsd
    if (this.#worstCaseUsd(solUsd) + limits.tradeUsd + roomUsd > limits.maxLossUsd)
      return this.disable(
        'Real money turned itself off: the next trade could pass your loss limit.',
      )

    const spendSol = limits.tradeUsd / solUsd
    if ((this.#balanceSol ?? 0) < spendSol + RESERVE_SOL)
      return this.disable('Real money turned itself off: the wallet has too little SOL.')
    const isWanted = () => this.#limits === limits && this.#deps.openPaperIds().includes(id)
    const mostUsd = decidedUsd * (1 + feePctOf(position) / 100) * (1 + this.#slippagePct / 100)
    await this.#open({ id, mint, symbol }, spendSol, solUsd, isWanted, mostUsd)
  }
  /**
   * An offer that brings at least this many coins, however the price moves until it lands. null when
   * the price rose too far already.
   */
  async #offerWithin(
    ask: (slippagePct: number) => Promise<Order>,
    least: bigint,
  ): Promise<{ order: Order; slippagePct: number } | null> {
    const first = await ask(this.#slippagePct)
    if (leastOf(first.outAmount, this.#slippagePct) >= least)
      return { order: first, slippagePct: this.#slippagePct }
    const roomPct = (1 - Number(least) / Number(first.outAmount)) * 100
    // Part of the room is kept, because the second offer is never quite the same as the first.
    const slippagePct = Math.floor(roomPct * 0.8 * 100) / 100
    if (slippagePct <= 0) return null
    const second = await ask(slippagePct)
    return leastOf(second.outAmount, slippagePct) >= least ? { order: second, slippagePct } : null
  }
  /** Checks the price of getting in and out, then buys. False when it was not bought. */
  async #open(
    { id, mint, symbol }: Pick<Position, 'id' | 'mint' | 'symbol'>,
    spendSol: number,
    solUsd: number,
    isWanted: () => boolean,
    /** The most one coin may cost with everything. null: the user's own test has no such price. */
    mostUsd: number | null = null,
  ): Promise<boolean> {
    const wallet = this.#wallet
    if (!wallet) return false
    const amount = BigInt(Math.floor(spendSol * LAMPORTS))
    const least =
      mostUsd === null
        ? 0n
        : BigInt(Math.ceil(((spendSol * solUsd) / mostUsd) * 10 ** (await wallet.decimals(mint))))
    const [offer, balanceBefore, coinBefore] = await Promise.all([
      this.#offerWithin(
        (slippagePct) => this.#service.order(SOL, mint, amount, wallet.address, false, slippagePct),
        least,
      ),
      wallet.lamports(),
      wallet.tokens(mint),
    ])
    // Owning it already would blur which coins are the user's and which are the app's.
    if (coinBefore > 0n) return false
    if (!offer) {
      this.#deps.announce(
        false,
        `Skipped ${symbol} with real money: it would cost more than ${this.#slippagePct}% over the price it was decided on.`,
      )
      return false
    }
    const { order, slippagePct } = offer
    // The price of getting straight back out is the honest cost of going in.
    const isCheap = async () => {
      const back = await this.#service.order(mint, SOL, order.outAmount, undefined, true)
      const costPct = (1 - Number(back.outAmount) / Number(amount)) * 100
      if (costPct <= MAX_ROUND_TRIP_PCT) return true
      this.#deps.announce(
        false,
        `Skipped ${symbol} with real money: buying and selling it would cost ${costPct.toFixed(1)}%.`,
      )
      return false
    }

    const buying: Buying = {
      positionId: id,
      mint,
      symbol,
      lamports: String(amount),
      balanceBefore: String(balanceBefore),
      at: this.#now(),
    }
    const swap = await this.#swap({
      from: SOL,
      to: mint,
      amount,
      order,
      coinBefore,
      slippagePct,
      // The user may switch it off, or the paper trade close, while prices are checked.
      isWanted: async () => (await isCheap()) && isWanted(),
      onSend: () => this.#save({ ...this.#ledger, buying }),
    })
    if (!swap) return false
    await this.#hold(buying, swap.received, solUsd, swap.signature)
    return true
  }
  /** After a crash or an unclear answer, the wallet shows whether the buy went through. */
  async #recoverBuy() {
    const { buying } = this.#ledger
    if (!buying || !this.#wallet) return
    const received = await this.#wallet.tokens(buying.mint)
    if (received > 0n) await this.#hold(buying, received, await this.#solPrice(), '')
    else if (this.#now() - buying.at > LANDS_WITHIN_MS)
      this.#save({ ...this.#ledger, buying: null })
  }
  async #hold(buying: Buying, received: bigint, solUsd: number, signature: string) {
    const { positionId, mint, symbol, lamports, balanceBefore } = buying
    const costSol = -(await this.#solMoved(BigInt(balanceBefore), -BigInt(lamports)))
    const held: LiveHolding = {
      positionId,
      mint,
      symbol,
      tokens: String(received),
      costUsd: costSol * solUsd,
      costSol,
      receivedUsd: 0,
      receivedSol: 0,
      openedAt: this.#now(),
      signature,
    }
    this.#problem = null
    this.#save({ ...this.#ledger, buying: null, holdings: [...this.#ledger.holdings, held] })
    this.#deps.announce(true, `REAL buy: ${symbol} for $${held.costUsd.toFixed(2)}.`)
    void this.#refreshBalance().catch(() => undefined)
  }

  async #sellDownTo(positionId: string, keep: bigint, isCalm = false) {
    // Only the first try is held to the user's limit. After that, being sold matters more.
    const limitPct = isCalm && !this.#owed.has(positionId) ? this.#slippagePct : undefined
    const slippagePct = limitPct ?? STOP_SLIPPAGE_PCT
    const held = this.#ledger.holdings.find((entry) => entry.positionId === positionId)
    if (!held) return
    try {
      const wallet = this.#wallet
      if (!wallet) throw new Error('The wallet is not connected: enter the key.')
      const known = BigInt(held.tokens)
      const wanted = known - keep
      const [coinBefore, solBefore, early] = await Promise.all([
        wallet.tokens(held.mint),
        wallet.lamports(),
        this.#service
          .order(held.mint, SOL, wanted, wallet.address, false, limitPct)
          .catch((error: unknown) => error),
      ])
      if (coinBefore === 0n && this.#now() - held.openedAt < LANDS_WITHIN_MS)
        throw new Error('The wallet does not show it yet.')
      // Never sells coins the user already owned: only what this app bought.
      const ours = coinBefore < known ? coinBefore : known
      const amount = ours - keep
      if (amount <= 0n) return this.#sold(held, ours, 0, 0, null)

      if (early instanceof Error) throw early
      const order =
        amount === wanted
          ? (early as Order)
          : await this.#service.order(held.mint, SOL, amount, wallet.address, false, limitPct)
      const swap = await this.#swap({
        ...{ from: held.mint, to: SOL, amount, order, coinBefore, slippagePct },
      })
      if (!swap) return
      const gotSol = await this.#solMoved(solBefore, swap.received)
      const gotUsd = gotSol * (await this.#solPrice().catch(() => held.costUsd / held.costSol))
      const part = keep === 0n ? 'all' : `${Math.round((Number(amount) / Number(ours)) * 100)}%`
      this.#deps.announce(true, `REAL sell: ${part} of ${held.symbol} for $${gotUsd.toFixed(2)}.`)
      this.#sold(held, keep, gotUsd, gotSol, swap.signature)
      void this.#refreshBalance().catch(() => undefined)
    } catch (error) {
      this.#owed.set(positionId, { keep, at: this.#now() })
      throw new Error(
        `${held.symbol} could not be sold yet. ${(error as Error).message} Trying again.`,
        { cause: error },
      )
    }
  }
  #sold(held: LiveHolding, left: bigint, gotUsd: number, gotSol: number, signature: string | null) {
    this.#owed.delete(held.positionId)
    this.#problem = null
    const receivedUsd = held.receivedUsd + gotUsd
    const receivedSol = held.receivedSol + gotSol
    const others = this.#ledger.holdings.filter((entry) => entry.positionId !== held.positionId)
    if (left > 0n)
      return this.#save({
        ...this.#ledger,
        holdings: [...others, { ...held, tokens: String(left), receivedUsd, receivedSol }],
      })
    const trade: LiveTrade = {
      mint: held.mint,
      symbol: held.symbol,
      costUsd: held.costUsd,
      resultUsd: receivedUsd - held.costUsd,
      resultSol: receivedSol - held.costSol,
      closedAt: this.#now(),
      buySignature: held.signature,
      signature,
    }
    this.#save({ ...this.#ledger, holdings: others, trades: [...this.#ledger.trades, trade] })
  }
}
