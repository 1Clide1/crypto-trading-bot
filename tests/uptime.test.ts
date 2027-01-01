import { expect, it } from 'vitest'
import { Uptime } from '../server/uptime.ts'

const MINUTE = 60_000
it('does not count the time in which the computer slept', () => {
  const saved = new Map<number, number>()
  const uptime = new Uptime((from, to) => void saved.set(from, to), 0)
  for (const minute of [1, 2, 3]) uptime.seen(minute * MINUTE)
  // Then it sleeps for eight hours.
  const awake = 3 * MINUTE + 8 * 60 * MINUTE
  uptime.seen(awake)
  uptime.seen(awake + MINUTE)
  // A busy minute is no sleep.
  uptime.seen(awake + 4 * MINUTE)
  expect([...saved]).toEqual([
    [0, 3 * MINUTE],
    [awake, awake + 4 * MINUTE],
  ])
})
