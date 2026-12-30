/** Drop stables, wrapped SOL, liquid staking tokens, tokenized stocks, and other non-meme majors. */

const EXCLUDED_MINTS = new Set<string>([
  'So11111111111111111111111111111111111111112', // wrapped SOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'USDH1SM1ojwWUga67PGrgFWUHibbjqMvuMaDkRJTgkX', // USDH
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', // bSOL
  'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', // JupSOL
  '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', // INF
  'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A', // hSOL
  'vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7', // vSOL
  '7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj', // stSOL
  'LSTxxxnJzKDFSLr4dUkPcmCf5VyryEqzPLz5j4bpxFp', // LST
  'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', // cbBTC
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', // WBTC Portal
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', // ETH Portal
])

const EXCLUDED_TAGS = new Set([
  'stable',
  'stocks',
  'xstocks',
  'equities',
  'rwa',
  'commodities',
  'major',
  'lst',
])

const LST_SYMBOLS = new Set([
  'SOL',
  'WSOL',
  'MSOL',
  'JITOSOL',
  'BSOL',
  'JUPSOL',
  'INF',
  'HSOL',
  'VSOL',
  'STSOL',
  'BNSOL',
  'JSOL',
  'LST',
])

const STABLE_SYMBOLS = new Set([
  'USDC',
  'USDT',
  'USDH',
  'USDS',
  'PYUSD',
  'USD1',
  'UXD',
  'DAI',
  'FDUSD',
  'USDE',
  'CASH',
  'JUPUSD',
])

export function isExcludedToken(token: {
  mint: string
  symbol: string
  name: string
  tags?: string[]
}): boolean {
  if (EXCLUDED_MINTS.has(token.mint)) return true
  const tags = token.tags ?? []
  if (tags.some((tag) => EXCLUDED_TAGS.has(tag.toLowerCase()))) return true
  const symbol = token.symbol.replace(/^\$/, '').toUpperCase()
  if (LST_SYMBOLS.has(symbol) || STABLE_SYMBOLS.has(symbol)) return true
  const name = token.name.toLowerCase()
  if (
    name.includes('wrapped sol') ||
    name.includes('liquid stak') ||
    name.includes('solana classic')
  ) {
    return true
  }
  if (/\bxstock\b/i.test(token.name) || /\bstock\b/i.test(token.symbol)) return true
  return false
}
