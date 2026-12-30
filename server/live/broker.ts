import type { LiveHolding, LiveLimits, LiveState, LiveTrade, Position } from '../../shared/types.ts'
import type { Store } from '../store.ts'
import { FEE_ROOM } from './checkSwap.ts'
import { SOL, jupiter, solPriceUsd } from './jupiter.ts'
import type { SwapResult, SwapService } from './jupiter.ts'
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
/** A sent swap that has not landed after this long never will. */
const LANDS_WITHIN_MS = 120_000
const FRACTION_UNITS = 1_000_000n

interface LiveDeps {
  store: Store
  /** Paper trades that are still open. A real coin without one has to be sold. */
  openPaperIds: () => string[]
  announce: (good: boolean, text: string) => void
  onChange: () => void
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
  /** What the last price check said would arrive. */
  quoted: bigint
  /** How much of the coin the wallet had before, to see whether an unclear swap landed. */
  coinBefore: bigint
  onSend?: () => void
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const inSol = (lamports: bigint) => Number(lamports) / LAMPORTS
/** A swap may bring at most 3% less than the price that was just checked. */
const leastOf = (quoted: bigint) => (quoted * 97n) / 100n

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

  constructor(deps: LiveDeps) {
    this.#deps = deps
    this.#service = deps.service ?? jupiter
    this.#ledger = deps.store.liveLedger()
  }
  #now = () => (this.#deps.now ?? Date.now)()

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

  async connect(wallet: TradingWallet) {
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
      const solUsd = await solPriceUsd(this.#service)
      await this.#refreshBalance()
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

  paperBought(position: Position): Promise<void> {
    return this.#inOrder(() => this.#buy(position))
  }
  /** fraction is of what the paper position still held; closed sells whatever is left. */
  paperSold(positionId: string, fraction: number, closed: boolean): Promise<void> {
    return this.#inOrder(async () => {
      const held = this.#ledger.holdings.find((entry) => entry.positionId === positionId)
      if (!held) return
      const rest = this.#owed.get(positionId)?.keep ?? BigInt(held.tokens)
      const slice = (rest * BigInt(Math.round(fraction * 1e6))) / FRACTION_UNITS
      await this.#sellDownTo(positionId, closed ? 0n : rest - slice)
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

  async #swap({ from, to, amount, quoted, coinBefore, onSend }: Swap): Promise<SwapResult> {
    const wallet = this.#wallet
    if (!wallet) throw new Error('The wallet is not connected.')
    const atLeast = leastOf(quoted)
    const order = await this.#service.order(from, to, amount, wallet.address)
    if (order.inAmount !== amount || order.outAmount < atLeast)
      throw new Error('The price changed too much, so the swap was refused.')
    if (!order.transaction) throw new Error(order.problem ?? 'Jupiter could not make this swap.')
    const signed = await wallet.sign(order.transaction, { from, to, amount, atLeast })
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
  #wait = (share: number) =>
    new Promise((resolve) => setTimeout(resolve, (this.#deps.settleMs ?? 15_000) * share))

  /**
   * What a swap really did to the wallet's SOL, with fees and deposits. Kept close to the
   * expected amount, so the user moving SOL at the same moment is not counted as a result.
   */
  async #solMoved(before: bigint, expected: bigint, tries = 8): Promise<number> {
    const moved = ((await this.#wallet?.lamports().catch(() => before)) ?? before) - before
    if (moved === 0n && tries > 1) {
      await this.#wait(0.1)
      return this.#solMoved(before, expected, tries - 1)
    }
    const isPlausible = moved >= expected - FEE_ROOM && moved <= expected + FEE_ROOM
    return inSol(isPlausible ? moved : expected - (moved === 0n ? 0n : FEE_ROOM))
  }

  async #buy({ id, strategy, mint, symbol }: Position) {
    const limits = this.#limits
    const wallet = this.#wallet
    if (!limits || limits.strategy !== strategy || !wallet || this.#isOpen) return
    if (this.#ledger.trades.some((trade) => trade.mint === mint)) return
    const solUsd = await solPriceUsd(this.#service)
    const roomUsd = inSol(FEE_ROOM) * solUsd
    if (this.#worstCaseUsd(solUsd) + limits.tradeUsd + roomUsd > limits.maxLossUsd)
      return this.disable(
        'Real money turned itself off: the next trade could pass your loss limit.',
      )

    await this.#refreshBalance()
    const spendSol = limits.tradeUsd / solUsd
    if ((this.#balanceSol ?? 0) < spendSol + RESERVE_SOL)
      return this.disable('Real money turned itself off: the wallet has too little SOL.')
    const isWanted = () => this.#limits === limits && this.#deps.openPaperIds().includes(id)
    await this.#open({ id, mint, symbol }, spendSol, solUsd, isWanted)
  }
  /** Checks the price of getting in and out, then buys. False when it was not bought. */
  async #open(
    { id, mint, symbol }: Pick<Position, 'id' | 'mint' | 'symbol'>,
    spendSol: number,
    solUsd: number,
    isWanted: () => boolean,
  ): Promise<boolean> {
    const wallet = this.#wallet
    if (!wallet) return false
    const amount = BigInt(Math.floor(spendSol * LAMPORTS))
    // The price of getting straight back out is the honest cost of going in.
    const there = await this.#service.order(SOL, mint, amount)
    const back = await this.#service.order(mint, SOL, there.outAmount)
    const costPct = (1 - Number(back.outAmount) / Number(amount)) * 100
    if (costPct > MAX_ROUND_TRIP_PCT) {
      this.#deps.announce(
        false,
        `Skipped ${symbol} with real money: buying and selling it would cost ${costPct.toFixed(1)}%.`,
      )
      return false
    }
    // Owning it already would blur which coins are the user's and which are the app's.
    if ((await wallet.tokens(mint)) > 0n) return false
    const balanceBefore = await wallet.lamports()
    // The user may have switched it off, or the paper trade closed, while prices were checked.
    if (!isWanted()) return false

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
      quoted: there.outAmount,
      coinBefore: 0n,
      onSend: () => this.#save({ ...this.#ledger, buying }),
    })
    await this.#hold(buying, swap.received, solUsd, swap.signature)
    return true
  }
  /** After a crash or an unclear answer, the wallet shows whether the buy went through. */
  async #recoverBuy() {
    const { buying } = this.#ledger
    if (!buying || !this.#wallet) return
    const received = await this.#wallet.tokens(buying.mint)
    if (received > 0n) await this.#hold(buying, received, await solPriceUsd(this.#service), '')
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

  async #sellDownTo(positionId: string, keep: bigint) {
    const held = this.#ledger.holdings.find((entry) => entry.positionId === positionId)
    if (!held) return
    try {
      const wallet = this.#wallet
      if (!wallet) throw new Error('The wallet is not connected: enter the key.')
      const coinBefore = await wallet.tokens(held.mint)
      if (coinBefore === 0n && this.#now() - held.openedAt < LANDS_WITHIN_MS)
        throw new Error('The wallet does not show it yet.')
      // Never sells coins the user already owned: only what this app bought.
      const known = BigInt(held.tokens)
      const ours = coinBefore < known ? coinBefore : known
      const amount = ours - keep
      if (amount <= 0n) return this.#sold(held, ours, 0, 0, null)

      const { outAmount: quoted } = await this.#service.order(held.mint, SOL, amount)
      const solBefore = await wallet.lamports()
      const swap = await this.#swap({ from: held.mint, to: SOL, amount, quoted, coinBefore })
      const gotSol = await this.#solMoved(solBefore, swap.received)
      const gotUsd =
        gotSol * (await solPriceUsd(this.#service).catch(() => held.costUsd / held.costSol))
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
