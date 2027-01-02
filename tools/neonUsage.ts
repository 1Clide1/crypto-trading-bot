import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)

export interface NeonQuotaWindow {
  label: string
  usedPct: number | null
  resetsAt: string | null
}

export interface NeonUsageReport {
  readAt: string
  available: boolean
  windows: NeonQuotaWindow[]
  note: string | null
}

const rawWindow = z.looseObject({
  label: z.string().optional(),
  name: z.string().optional(),
  window: z.string().optional(),
  usedPct: z.number().optional(),
  usedPercent: z.number().optional(),
  used_percent: z.number().optional(),
  remainingPercent: z.number().optional(),
  remaining_percent: z.number().optional(),
  resetsAt: z.union([z.string(), z.number()]).optional(),
  resets_at: z.union([z.string(), z.number()]).optional(),
  resetTime: z.union([z.string(), z.number()]).optional(),
})

function normalizeReset(value: string | number | undefined): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000
    return new Date(ms).toISOString()
  }
  return null
}

function normalizeUsedPct(entry: z.infer<typeof rawWindow>): number | null {
  const used = entry.usedPct ?? entry.usedPercent ?? entry.used_percent
  if (typeof used === 'number' && Number.isFinite(used)) return Math.round(used * 10) / 10
  const remaining = entry.remainingPercent ?? entry.remaining_percent
  if (typeof remaining === 'number' && Number.isFinite(remaining))
    return Math.round((100 - remaining) * 10) / 10
  return null
}

/** Parses official JSON output from `agy usage --json`. Unknown values stay null. */
export function parseAgyUsage(raw: string, readAt = new Date().toISOString()): NeonUsageReport {
  const parsed = (() => {
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return null
    }
  })()
  if (!parsed || typeof parsed !== 'object')
    return { readAt, available: false, windows: [], note: 'Could not read agy usage JSON.' }
  const record = parsed as Record<string, unknown>
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(record['windows'])
      ? record['windows']
      : Array.isArray(record['quotas'])
        ? record['quotas']
        : Array.isArray(record['limits'])
          ? record['limits']
          : []
  const windows = list.flatMap((item): NeonQuotaWindow[] => {
    const checked = rawWindow.safeParse(item)
    if (!checked.success) return []
    const label = checked.data.label ?? checked.data.name ?? checked.data.window ?? 'plan limit'
    return [
      {
        label,
        usedPct: normalizeUsedPct(checked.data),
        resetsAt: normalizeReset(
          checked.data.resetsAt ?? checked.data.resets_at ?? checked.data.resetTime,
        ),
      },
    ]
  })
  return {
    readAt,
    available: windows.length > 0,
    windows,
    note: windows.length ? null : 'agy usage --json returned no quota windows.',
  }
}

/** Reads Gemini 4 Neon quota using only the official `agy usage --json` command. */
export async function readNeonUsage(): Promise<NeonUsageReport> {
  const readAt = new Date().toISOString()
  try {
    const { stdout } = await run('agy', ['usage', '--json'], { timeout: 10_000, windowsHide: true })
    return parseAgyUsage(stdout, readAt)
  } catch (error: unknown) {
    const rawStderr =
      typeof error === 'object' && error !== null && 'stderr' in error
        ? (error as { stderr?: unknown }).stderr
        : null
    const stderr = typeof rawStderr === 'string' ? rawStderr.trim() : ''
    const message = stderr || (error instanceof Error ? error.message : String(error))
    return {
      readAt,
      available: false,
      windows: [],
      note: message.split('\n')[0]?.slice(0, 200) || 'agy usage --json is unavailable.',
    }
  }
}

if (import.meta.main) {
  const report = await readNeonUsage()
  if (process.argv.includes('--json')) {
    console.info(JSON.stringify(report, null, 2))
  } else if (!report.available) {
    console.info(`Gemini 4 Neon usage (${report.readAt}): unknown (${report.note})`)
  } else {
    console.info(`Gemini 4 Neon usage (${report.readAt}):`)
    for (const window of report.windows) {
      const pct = window.usedPct === null ? 'unknown' : `${window.usedPct}%`
      const reset = window.resetsAt ?? 'unknown'
      console.info(`- ${window.label}: ${pct} (resets ${reset})`)
    }
  }
}
