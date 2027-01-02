import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

const KEY_NAME = 'GEMINI_API_KEY'
const DEFAULT_FILE = join(process.cwd(), '.env.gemini')

/**
 * Keeps the user's free-tier Gemini API key in memory, never in process.env.
 * Optionally persists to .env.gemini (gitignored and blocked by tools/checkSecrets.ts).
 */
const memory = { key: null as string | null, loaded: false }

function cleanKey(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('Enter a Gemini API key first.')
  if (/[\r\n\s]/.test(trimmed)) throw new Error('A Gemini API key cannot contain spaces or lines.')
  return trimmed
}

/** Reads the key from .env.gemini once if nothing is in memory yet. */
export function readGeminiKey(file = DEFAULT_FILE): string | null {
  if (memory.key) return memory.key
  if (memory.loaded && file === DEFAULT_FILE) return null
  if (file === DEFAULT_FILE) memory.loaded = true
  try {
    const found = parseEnv(readFileSync(file, 'utf8'))[KEY_NAME]?.trim() || null
    if (found && file === DEFAULT_FILE) memory.key = found
    return found
  } catch {
    return null
  }
}

export function setGeminiKey(raw: string, file: string | null = DEFAULT_FILE): void {
  const key = cleanKey(raw)
  memory.key = key
  memory.loaded = true
  if (file !== null) writeFileSync(file, `${KEY_NAME}=${key}\n`, { mode: 0o600 })
}

export function clearGeminiKey(file: string | null = DEFAULT_FILE): void {
  memory.key = null
  memory.loaded = true
  if (file !== null) rmSync(file, { force: true })
}

export function hasGeminiKey(file = DEFAULT_FILE): boolean {
  return readGeminiKey(file) !== null
}

/** Removes any trace of the API key before text can reach an error, log, state or record. */
export function redactGeminiKey(text: string, key: string | null = memory.key): string {
  const withoutGoogleKeys = text.replace(/\bAIza[\w-]{20,}/g, '[redacted]')
  if (!key) return withoutGoogleKeys
  return withoutGoogleKeys.replaceAll(key, '[redacted]')
}
