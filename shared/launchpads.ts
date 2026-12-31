import type { LaunchpadAccess } from './types.ts'

export type Launchpad = {
  id: string
  name: string
  /** Another name it is or was known by, shown when someone points at the name. */
  alsoKnownAs?: string
  /** Exact Jupiter token `launchpad` string, or null when that string was not confirmed. */
  jupiterLabel: string | null
  /** ISO date, or null when the first release day could not be confirmed. */
  firstRelease: string | null
  dateNote: string
  sourceUrl: string
  stillActive: boolean | null
  defaultAccess: LaunchpadAccess
}

export const LAUNCHPADS: Launchpad[] = [
  {
    id: 'pump-fun',
    name: 'pump.fun',
    jupiterLabel: 'pump.fun',
    firstRelease: '2024-01-19',
    dateNote: 'Launch day announced by pump.fun.',
    sourceUrl: 'https://en.wikipedia.org/wiki/Pump.fun',
    stillActive: true,
    defaultAccess: 'full',
  },
  {
    id: 'moonshot',
    name: 'Moonit',
    alsoKnownAs: 'First called Moonshot',
    jupiterLabel: 'moonshot',
    firstRelease: '2024-06-24',
    dateNote: 'DEX Screener launched Moonshot on this day. Later renamed Moonit.',
    sourceUrl:
      'https://www.theblock.co/news/ecosystems/2024-06-25-dexscreener-released-a-pump-fun-competitor-moonshot-301748',
    stillActive: false,
    defaultAccess: 'off',
  },
  {
    id: 'believe',
    name: 'Believe',
    alsoKnownAs: 'First called Clout',
    jupiterLabel: 'Believe',
    firstRelease: null,
    dateNote: 'January 2025 is reported, but sources disagree on the day.',
    sourceUrl: 'https://cryptonews.com/exclusives/launchcoin-believe-future-of-meme-coins/',
    stillActive: null,
    defaultAccess: 'off',
  },
  {
    id: 'raydium-launchlab',
    name: 'Raydium LaunchLab',
    jupiterLabel: 'raydium-launchlab',
    firstRelease: '2025-04-16',
    dateNote: 'Raydium docs: LaunchLab opened to token creators on this day.',
    sourceUrl: 'https://docs.raydium.io/introduction/history-and-milestones',
    stillActive: true,
    defaultAccess: 'off',
  },
  {
    id: 'letsbonk',
    name: 'Bonk',
    alsoKnownAs: 'Also known as letsbonk.fun',
    jupiterLabel: 'letsbonk.fun',
    firstRelease: '2025-04-25',
    dateNote: 'letsbonk.fun announced the launch on this day.',
    sourceUrl:
      'https://www.coindesk.com/markets/2025/04/29/bonk-bets-gain-favor-as-new-token-issuance-platform-nets-800k-in-3-days',
    stillActive: null,
    defaultAccess: 'test',
  },
  {
    id: 'met-dbc',
    name: 'Meteora',
    alsoKnownAs: 'Its bonding curve, also known as DBC',
    jupiterLabel: 'met-dbc',
    firstRelease: '2025-04-24',
    dateNote:
      'Meteora says its bonding curve launched in April 2025. The day was given by the owner of this app.',
    sourceUrl: 'https://meteoraag.medium.com/meteora-genesis-summary-21-october-2025-3a9d914c437f',
    stillActive: true,
    defaultAccess: 'test',
  },
  {
    id: 'boop',
    name: 'Boop',
    jupiterLabel: null,
    firstRelease: '2025-05-01',
    dateNote: 'Decrypt reported the launch on this day. Jupiter token label not seen.',
    sourceUrl: 'https://decrypt.co/317452/crypto-influencers-350k-airdrop-solana-meme-coins',
    stillActive: null,
    defaultAccess: 'off',
  },
  {
    id: 'bags',
    name: 'Bags',
    jupiterLabel: 'bags.fun',
    firstRelease: '2025-05-21',
    dateNote: 'May 2025 is reported. The day was given by the owner of this app.',
    sourceUrl: 'https://solanacompass.com/projects/bags',
    stillActive: null,
    defaultAccess: 'full',
  },
  {
    id: 'jup-studio',
    name: 'Jupiter Studio',
    jupiterLabel: 'jup-studio',
    firstRelease: '2025-07-03',
    dateNote: 'Jupiter Studio announced it was live on this day.',
    sourceUrl: 'https://www.panews.io/articles/wb3x56ug',
    stillActive: null,
    defaultAccess: 'off',
  },
  {
    id: 'heaven',
    name: 'Heaven',
    jupiterLabel: null,
    firstRelease: '2025-08-15',
    dateNote: 'The Block reported the launch on this day. Jupiter token label not seen.',
    sourceUrl:
      'https://www.theblock.co/news/ecosystems/2025-08-28-new-solana-launchpad-heaven-grabs-15-market-share-outpaces-rivals-with-god-flywheel-model-368668',
    stillActive: null,
    defaultAccess: 'off',
  },
  {
    id: 'stonkfun',
    name: 'StonkFun',
    jupiterLabel: 'stonkfun',
    firstRelease: '2026-08-03',
    dateNote:
      'Several reports say the launchpad opened on this day. The day is not from StonkFun itself.',
    sourceUrl: 'https://blog.web3wagmi.com/stonkfun-guide',
    stillActive: null,
    defaultAccess: 'full',
  },
  {
    id: 'purps',
    name: 'Purps',
    jupiterLabel: 'purps',
    firstRelease: null,
    dateNote: 'First release day not confirmed.',
    sourceUrl: 'https://docs.jup.ag/user-docs/trade/spot/launchpad-screener-and-runners',
    stillActive: null,
    defaultAccess: 'off',
  },
  {
    id: 'perpspad',
    name: 'Perpspad',
    jupiterLabel: 'perpspad',
    firstRelease: null,
    dateNote: 'First release day not confirmed.',
    sourceUrl: 'https://docs.jup.ag/user-docs/trade/spot/launchpad-screener-and-runners',
    stillActive: null,
    defaultAccess: 'off',
  },
  {
    id: 'otc',
    name: 'OTC',
    jupiterLabel: null,
    firstRelease: null,
    dateNote: 'Jupiter lists an OTC screener. The token label and first day were not confirmed.',
    sourceUrl: 'https://jup.ag/spot/launchpads/otc',
    stillActive: null,
    defaultAccess: 'off',
  },
]

/** Labels that are another name of a launchpad above. */
const SAME: Record<string, string> = { moonit: 'moonshot' }
/** Labels that are no launchpad: Raydium's own is LaunchLab, and nothing is known about this one. */
const NOT_ONE = new Set(['Raydium'])

/** Jupiter's label as our own name for the launchpad. A label we do not know yet gets its own. */
export function idForLabel(label: string | null): string | null {
  if (!label || NOT_ONE.has(label)) return null
  if (SAME[label]) return SAME[label]
  const known = LAUNCHPADS.find(({ jupiterLabel }) => jupiterLabel === label)
  return known?.id ?? `new:${label.slice(0, 40)}`
}

/** Saved under a label that has no place of its own in the list any more. */
export const isGone = (id: string): boolean =>
  id.startsWith('new:') && idForLabel(id.slice('new:'.length)) !== id

/** By our own id, or by Jupiter's label, which older records hold. */
export const nameOfLaunchpad = (saved: string): string =>
  LAUNCHPADS.find(({ id, jupiterLabel }) => id === saved || jupiterLabel === saved)?.name ??
  saved.replace(/^new:/, '')

/** Oldest first. Unknown dates stay last, in the order they were listed. */
export function sortLaunchpads(rows: readonly Launchpad[]): Launchpad[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      if (left.row.firstRelease === null && right.row.firstRelease === null)
        return left.index - right.index
      if (left.row.firstRelease === null) return 1
      if (right.row.firstRelease === null) return -1
      const byDate = left.row.firstRelease.localeCompare(right.row.firstRelease)
      return byDate === 0 ? left.index - right.index : byDate
    })
    .map((entry) => entry.row)
}
