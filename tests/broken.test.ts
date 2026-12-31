import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { BROKEN } from './properties/broken.ts'

/** Breaking them all takes minutes. This shows at once when code moved and a rule is unguarded. */
it.each(BROKEN)('can still break: $rule', ({ file, from }) => {
  expect(readFileSync(file, 'utf8').split(from)).toHaveLength(2)
})
