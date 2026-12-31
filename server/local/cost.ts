import { execFile } from 'node:child_process'
import { availableParallelism, freemem, totalmem } from 'node:os'

const GIB = 1024 ** 3
/**
 * RAM that stays free for the browser and everything else: 5 GB of 32, 10 of 64, 3 of 16 and 2 of 8.
 * The user's own Local AI Agent found these to keep a computer stable.
 */
export function keptRamBytes(total = totalmem()): number {
  const gb = total / GIB
  return Math.max(Math.min(5, Math.max(gb * 0.2, Math.min(2, gb * 0.25))), gb * 0.155) * GIB
}
/** What the engine takes there itself. The model is on the graphics card. Measured: 1.5 GB. */
const ENGINE_RAM_BYTES = 2 * GIB
/** Whether everything else would still run smoothly with a model next to it. */
export const hasRamFor = (free = freemem(), total = totalmem()): boolean =>
  free - ENGINE_RAM_BYTES >= keptRamBytes(total)

/** The computer is in use, which says nothing about the model. */
export class BusyComputer extends Error {}

export interface ProcessCost {
  ramBytes: number
  /** Since it started. */
  cpuSeconds: number
}
/** What one program takes. null: it could not be read. */
export function readProcess(id: number): Promise<ProcessCost | null> {
  const ask = `$one = Get-Process -Id ${Math.trunc(id)}; "$($one.WorkingSet64) $($one.TotalProcessorTime.TotalSeconds)"`
  return new Promise((resolve) =>
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', ask],
      { windowsHide: true, timeout: 10_000 },
      (error, out) => {
        // Some languages write a comma in a number.
        const [ram, seconds] = out.trim().replaceAll(',', '.').split(' ').map(Number)
        resolve(
          error || !ram || seconds === undefined || !Number.isFinite(seconds)
            ? null
            : { ramBytes: ram, cpuSeconds: seconds },
        )
      },
    ),
  )
}
/** The share of the whole processor that was used between two looks. */
export const cpuPct = (before: ProcessCost, now: ProcessCost, seconds: number): number =>
  Math.max(
    0,
    Math.min(100, ((now.cpuSeconds - before.cpuSeconds) / seconds / availableParallelism()) * 100),
  )
