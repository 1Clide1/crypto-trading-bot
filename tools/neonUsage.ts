import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)

export interface NeonQuotaWindow {
  window: string
  usedPct: number | null
  resetsAt: string | null
}

export interface NeonUsageReport {
  readAt: string
  available: boolean
  windows: NeonQuotaWindow[]
  note: string | null
}

const bucketSchema = z.looseObject({
  window: z.string(),
  remaining_fraction: z.number().min(0).max(1).optional(),
  reset_time: z.union([z.string(), z.number()]).optional(),
})

const groupSchema = z.looseObject({
  name: z.string().optional(),
  label: z.string().optional(),
  title: z.string().optional(),
  buckets: z.array(bucketSchema).optional(),
})

const agyUsageSchema = z.looseObject({
  command: z
    .looseObject({
      data: z
        .looseObject({
          groups: z.array(groupSchema).optional(),
        })
        .optional(),
    })
    .optional(),
})

function normalizeReset(value: string | number | undefined): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000
    return new Date(ms).toISOString()
  }
  return null
}

/**
 * Parses official JSON output from `agy usage --json`.
 * Reads only `command.data.groups[]` ("Gemini Models") `.buckets[]` (`window`, `remaining_fraction`,
 * `reset_time`) and discards every other field. Unknown values stay null.
 */
export function parseAgyUsage(raw: string, readAt = new Date().toISOString()): NeonUsageReport {
  const parsed = (() => {
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return null
    }
  })()
  const checked = agyUsageSchema.safeParse(parsed)
  if (!checked.success)
    return { readAt, available: false, windows: [], note: 'Could not read agy usage JSON.' }

  const groups = checked.data.command?.data?.groups ?? []
  const geminiGroup = groups.find(
    (group) => (group.name ?? group.label ?? group.title) === 'Gemini Models',
  )
  const buckets = geminiGroup?.buckets ?? []
  const windows: NeonQuotaWindow[] = buckets.map((bucket) => ({
    window: bucket.window,
    usedPct:
      typeof bucket.remaining_fraction === 'number' && Number.isFinite(bucket.remaining_fraction)
        ? Math.round((1 - bucket.remaining_fraction) * 1000) / 10
        : null,
    resetsAt: normalizeReset(bucket.reset_time),
  }))

  return {
    readAt,
    available: windows.length > 0,
    windows,
    note: windows.length ? null : 'No "Gemini Models" quota windows in agy usage --json.',
  }
}

/** Reads Gemini 4 Neon quota using only the official `agy usage --json` command. */
export async function readNeonUsage(): Promise<NeonUsageReport> {
  const readAt = new Date().toISOString()
  try {
    const { stdout } = await run('agy', ['usage', '--json'], {
      timeout: 10_000,
      windowsHide: true,
    })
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
    for (const entry of report.windows) {
      const pct = entry.usedPct === null ? 'unknown' : `${entry.usedPct}%`
      const reset = entry.resetsAt ?? 'unknown'
      console.info(`- ${entry.window}: ${pct} (resets ${reset})`)
    }
  }
}
