import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

/**
 * The wallet key from the user's own .env file, or null. It is deliberately not put in
 * process.env, because the programs this app starts would inherit it.
 */
export function savedKey(file: string): string | null {
  try {
    return parseEnv(readFileSync(file, 'utf8'))['SOLANA_PRIVATE_KEY']?.trim() || null
  } catch {
    return null
  }
}
