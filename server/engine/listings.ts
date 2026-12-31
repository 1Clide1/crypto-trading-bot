import { asRecord, fetchJson, str } from './http.ts'

const SOURCE = 'https://api.coingecko.com/api/v3'
/**
 * Exchanges run by a company, which decide themselves what they list. Pools on Solana are left out,
 * because anyone can open one. The names are CoinGecko's.
 */
export const EXCHANGES: Record<string, string> = {
  gdax: 'Coinbase',
  kraken: 'Kraken',
  binance: 'Binance',
  binance_us: 'Binance US',
  bybit_spot: 'Bybit',
  okex: 'OKX',
  kucoin: 'KuCoin',
  gate: 'Gate',
  mxc: 'MEXC',
  crypto_com: 'Crypto.com',
  bitget: 'Bitget',
  huobi: 'HTX',
  upbit: 'Upbit',
  bithumb: 'Bithumb',
  bitstamp: 'Bitstamp',
  bitfinex: 'Bitfinex',
  gemini: 'Gemini',
  bitvavo: 'Bitvavo',
  bingx: 'BingX',
  lbank: 'LBank',
}

/** CoinGecko's name for every Solana coin it knows, by the address of the coin. */
export async function knownCoins(read = fetchJson): Promise<Map<string, string>> {
  const list = await read(`${SOURCE}/coins/list?include_platform=true`, { timeoutMs: 20_000 })
  if (!Array.isArray(list) || !list.length) throw new Error('CoinGecko did not list its coins.')
  return new Map(
    list.flatMap((entry) => {
      const coin = asRecord(entry)
      const [id, mint] = [str(coin?.['id']), str(asRecord(coin?.['platforms'])?.['solana'])]
      return id && mint ? [[mint, id] as const] : []
    }),
  )
}

/** The exchanges from our list that trade a coin now. Throws when that could not be read. */
export async function exchangesOf(coinId: string, read = fetchJson): Promise<string[]> {
  const url = `${SOURCE}/coins/${encodeURIComponent(coinId)}/tickers?include_exchange_logo=false`
  const tickers = asRecord(await read(url, { timeoutMs: 15_000 }))?.['tickers']
  if (!Array.isArray(tickers)) throw new Error('CoinGecko did not say where the coin trades.')
  const names = tickers.flatMap((ticker) => {
    const market = str(asRecord(asRecord(ticker)?.['market'])?.['identifier'])
    return market && Object.hasOwn(EXCHANGES, market) ? [EXCHANGES[market]!] : []
  })
  return [...new Set(names)].toSorted()
}
