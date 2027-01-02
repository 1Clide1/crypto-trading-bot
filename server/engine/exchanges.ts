import { WATCHED } from '../../shared/market.ts'
import type { MarketStrip, StripCoin } from '../../shared/market.ts'
import { asRecord, fetchJson, num, str } from './http.ts'

const sources = {
  Coinbase: 'https://api.coinbase.com/v2/exchange-rates?currency=USD',
  Kraken: 'https://api.kraken.com/0/public/Ticker',
  Gemini: 'https://api.gemini.com/v1/pricefeed',
  'Binance.US': 'https://api.binance.us/api/v3/ticker/24hr',
}
const markets =
  'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250'
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const aliases = new Map([
  ['XXBT', 'BTC'],
  ['XBT', 'BTC'],
  ['XETH', 'ETH'],
  ['XXRP', 'XRP'],
  ['XDG', 'DOGE'],
  ['XXDG', 'DOGE'],
  ['XLTC', 'LTC'],
  ['XZEC', 'ZEC'],
  ['XXLM', 'XLM'],
  ['XETC', 'ETC'],
  ['XXMR', 'XMR'],
])

function quotes(source: string, answer: unknown, now: number) {
  const prices = new Map<string, number>()
  const add = (symbol: string, raw: unknown, inverse = false) => {
    const value = Number(str(raw) ?? num(raw))
    const amount = inverse ? 1 / value : value
    if (amount > 0 && Number.isFinite(amount)) prices.set(symbol, amount)
  }
  if (source === 'Coinbase') {
    const data = asRecord(asRecord(answer)?.['data'])
    if (data?.['currency'] === 'USD')
      for (const [symbol, rate] of Object.entries(asRecord(data['rates']) ?? {}))
        add(symbol, rate, true)
  } else if (source === 'Kraken') {
    for (const [pair, ticker] of Object.entries(asRecord(asRecord(answer)?.['result']) ?? {})) {
      if (!pair.endsWith('USD')) continue
      const base = pair.slice(0, -3)
      const symbol = aliases.get(base.slice(0, -1))
      add(
        base.endsWith('Z') && symbol ? symbol : (aliases.get(base) ?? base),
        list(asRecord(ticker)?.['c'])[0],
      )
    }
  } else
    for (const entry of list(answer)) {
      const row = asRecord(entry)
      const gemini = source === 'Gemini'
      const pair = str(row?.[gemini ? 'pair' : 'symbol'])
      if (!pair?.endsWith('USD')) continue
      const close = num(row?.['closeTime'])
      if (!gemini && (close === null || Math.abs(now - close) > 120000)) continue
      add(pair.slice(0, -3), row?.[gemini ? 'price' : 'lastPrice'])
    }
  return { source, prices }
}

/** Exchanges only give letters, and two coins can have the same. Then their prices are far apart. */
const FAR_APART = 1.5
const isSameCoin = (quoted: number, ranked: number) =>
  quoted < ranked * FAR_APART && quoted > ranked / FAR_APART

const excluded =
  /wrapped|staked|bridged|restaked|pegged|stablecoin|\b(?:dollar|tether|dai|usds|euro|pax gold)\b|liquid staking|bitcoin on|tokenized|synthetic bitcoin|\bfund\b|\bheloc\b|\busyc\b|fasanara/i
const stable =
  /^(?:USD|USDT|USDC|USDe|DAI|GHO|FRAX|LUSD|PYUSD|FDUSD|RLUSD|USDD|TUSD|BUSD|EURC|EURT|CUSD|SUSD|USDP|USDX|USDA|USDB|USDG|USDF|USD1|USDT0|USUALUSD|USDC\.E|[A-Z]*USD[A-Z0-9]?)$/i

export function rankedCoins(answer: unknown, stableIds = new Set<string>()) {
  const seen = new Set<string>()
  const coins = list(answer).flatMap((entry) => {
    const row = asRecord(entry)
    const id = str(row?.['id'])
    const symbol = str(row?.['symbol'])?.toUpperCase()
    const name = str(row?.['name'])
    const priceUsd = num(row?.['current_price'])
    const image = str(row?.['image'])
    if (
      !id ||
      !symbol ||
      !name ||
      priceUsd === null ||
      priceUsd <= 0 ||
      seen.has(id) ||
      stableIds.has(id) ||
      excluded.test(name) ||
      stable.test(symbol)
    )
      return []
    seen.add(id)
    return [
      {
        id,
        symbol,
        name,
        priceUsd,
        dayPct: num(row?.['price_change_percentage_24h']),
        icon: image?.match(/^https:\/\/(?:coin-images|assets)\.coingecko\.com\/coins\/images\//)
          ? image
          : null,
      },
    ]
  })
  const front = Object.keys(WATCHED).flatMap((id) => coins.find((coin) => coin.id === id) ?? [])
  return [...front, ...coins.slice(0, 100).filter((coin) => !Object.hasOwn(WATCHED, coin.id))]
}

export function stripReader(
  read: (url: string) => Promise<unknown> = (url) =>
    fetchJson(url, { priority: 'low', timeoutMs: 8000 }),
) {
  const refused = new Set<string>()
  const stableIds = new Set<string>()
  const cache = { next: 0 }
  return async (now: number): Promise<MarketStrip> => {
    const ask = async (source: string, url: string) => {
      if (refused.has(source)) return null
      try {
        return await read(url)
      } catch (error) {
        if (error instanceof Error && /^HTTP (401|403|418|451)\b/.test(error.message))
          refused.add(source)
        return null
      }
    }
    const [ranking, books] = await Promise.all([
      ask('CoinGecko', markets),
      Promise.all(
        Object.entries(sources).map(async ([source, url]) =>
          quotes(source, await ask(source, url), now),
        ),
      ),
    ])
    if (now >= cache.next && !refused.has('CoinGecko')) {
      const category = await ask('CoinGecko', markets + '&category=stablecoins')
      const ids = list(category).flatMap((entry) => str(asRecord(entry)?.['id']) ?? [])
      if (ids.length) {
        stableIds.clear()
        for (const id of ids) stableIds.add(id)
        cache.next = now + 3600000
      }
    }
    const ranked = rankedCoins(ranking, stableIds)
    const unavailable = books.filter((book) => !book.prices.size).map((book) => book.source)
    if (!ranked.length) unavailable.push('CoinGecko')
    if (!stableIds.size) unavailable.push('Stablecoin list')
    const coins = ranked.map((coin): StripCoin => {
      const unique = ranked.filter((other) => other.symbol === coin.symbol).length === 1
      const offers = unique
        ? books
            .flatMap(({ source, prices }) => {
              const priceUsd = prices.get(coin.symbol)
              return priceUsd && isSameCoin(priceUsd, coin.priceUsd) ? [{ source, priceUsd }] : []
            })
            .sort((left, right) => left.priceUsd - right.priceUsd)
        : []
      const middle = Math.floor(offers.length / 2)
      const priceUsd =
        offers.length === 0
          ? coin.priceUsd
          : offers.length % 2
            ? offers[middle]!.priceUsd
            : offers[middle - 1]!.priceUsd / 2 + offers[middle]!.priceUsd / 2
      return {
        ...coin,
        priceUsd,
        offers,
        unsure: offers.length > 1 && offers.at(-1)!.priceUsd > offers[0]!.priceUsd * 1.02,
      }
    })
    return { at: now, coins, unavailable }
  }
}
