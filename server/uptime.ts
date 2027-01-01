/** The app looks at the clock every minute. After a longer gap, the computer was asleep. */
const LONGEST_GAP_MS = 5 * 60_000

type Save = (from: number, to: number, endReason: string | null) => void

/** When the app really ran. The time a computer sleeps is none of it. */
export class Uptime {
  #save: Save
  #from: number
  #last: number
  constructor(save: Save, startedAt: number) {
    this.#save = save
    this.#from = startedAt
    this.#last = startedAt
    save(startedAt, startedAt, null)
  }
  seen(now: number, endReason: string | null = null): void {
    if (now - this.#last > LONGEST_GAP_MS) this.#from = now
    this.#last = now
    this.#save(this.#from, now, endReason)
  }
}
