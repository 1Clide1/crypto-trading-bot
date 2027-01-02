import type { DeskSnapshot } from './types.ts'
import { NO_LOCAL } from './localModels.ts'

export interface PhoneState {
  /** What the QR code holds. It lets a phone in, so only the page on this computer gets it. */
  link: string | null
  /** How many phones are watching now. */
  watching: number
  problem: string | null
}

/** What a phone may read. Everything else, such as followed wallets and reports, stays on the computer. */
export const PHONE_READS = new Set([
  ...['stream', 'analytics', 'desk-history', 'decision-history', 'tests', 'result-versions'],
  ...['exams', 'improvements', 'periods', 'models', 'model-pairs', 'backtest', 'backtests'],
])

/** The desk as a phone sees it, without wallets, folders and sign-ins. */
export function forPhone(desk: DeskSnapshot): DeskSnapshot {
  const { settings, signIns, live } = desk
  const closed = (signIn: (typeof signIns)['claude']) => ({ ...signIn, url: null })
  return {
    ...desk,
    viewOnly: true,
    live: {
      ...{ enabled: live.enabled, resultUsd: live.resultUsd, limits: live.limits },
      ...{ address: null, balanceSol: null, holdings: [], trades: [], problem: null },
    },
    local: NO_LOCAL,
    signIns: {
      ...{ claude: closed(signIns.claude), grok: closed(signIns.grok) },
      ...{ openai: closed(signIns.openai), gemini: closed(signIns.gemini) },
      local: closed(signIns.local),
    },
    settings: {
      ...settings,
      ...{ localEngine: '', localFolders: [], walletChannels: [], hasSeenGuide: true },
      localModel: settings.localModel?.split(/[\\/]/).at(-1) ?? null,
    },
  }
}
