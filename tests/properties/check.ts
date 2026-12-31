import * as fc from 'fast-check'

const isLong = import.meta.env.MODE === 'long'
/** What a failure prints: "seed:path". */
const [replaySeed, ...replayPath] = (process.env['REPLAY'] ?? '').split(':')
const LONG_FACTOR = 50

const optionsFor = (runs: number) => ({
  seed: replaySeed ? Number(replaySeed) : isLong ? Date.now() % 2 ** 31 : 20_261_230,
  numRuns: isLong ? runs * LONG_FACTOR : runs,
  ...(replayPath.length ? { path: replayPath.join(':'), endOnFailure: true } : {}),
})

/** Runs a rule on many made-up inputs. A failure is shrunk to the smallest input that breaks it. */
export async function holds<Input>(
  input: fc.Arbitrary<Input>,
  rule: (value: Input) => void | Promise<void>,
  runs = 300,
) {
  await fc.assert(fc.property(input, rule), optionsFor(runs)).catch((failure: unknown) => {
    const { message } = failure as Error
    const [, seed, path] = /seed: (-?\d+), path: "([\d:]*)"/.exec(message) ?? []
    throw new Error(`${message}\n\nReplay only this case: REPLAY=${seed}:${path}`, {
      cause: failure,
    })
  })
}

const STEPS = 1_000_000
/** Half evenly spread, half close to the edges, where rules usually break. */
export const between = (min: number, max: number) =>
  fc.oneof(
    fc.nat(STEPS).map((step) => min + ((max - min) * step) / STEPS),
    fc.double({ min, max, noNaN: true, noDefaultInfinity: true }),
  )
/** Evenly spread over sizes, so tiny and huge numbers are both tried. */
export const anySize = (min: number, max: number) =>
  between(Math.log10(min), Math.log10(max)).map((power) => 10 ** power)
