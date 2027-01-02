import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { REPLACEMENTS, fillIn } from '../web/src/olderBrowsers.ts'
import { holds } from './properties/check.ts'

const numbers = fc.array(fc.integer({ min: -9, max: 9 }), { maxLength: 30 })
it('does the same as the real ones', async () => {
  await holds(numbers, (list) => {
    const byThree = (value: number) => Math.abs(value % 3)
    expect([...REPLACEMENTS.groupBy(list, byThree)]).toEqual([...Map.groupBy(list, byThree)])
    const order = (left: unknown, right: unknown) => Number(left) - Number(right)
    const before = [...list]
    expect(REPLACEMENTS.toSorted.call(list, order)).toEqual(list.toSorted(order))
    expect(REPLACEMENTS.toReversed.call(list)).toEqual(list.toReversed())
    const isEven = (value: unknown) => Number(value) % 2 === 0
    expect(REPLACEMENTS.findLast.call(list, isEven)).toBe(list.findLast(isEven))
    expect(list).toEqual(before)
  })
})
it('fills in only what is missing', () => {
  const own = () => 'own'
  const [map, list] = [{}, { toSorted: own }]
  fillIn(map, list)
  expect(Object.getOwnPropertyNames(map)).toEqual(['groupBy'])
  expect(list.toSorted).toBe(own)
  expect('findLast' in list && 'toReversed' in list).toBe(true)
})
it('is loaded before anything else on the page', () => {
  const [first] = readFileSync('web/src/main.tsx', 'utf8').split('\n')
  expect(first).toBe("import './olderBrowsers.ts'")
})
it('finds no newer function on the page that nothing fills in', () => {
  const newer =
    /Object\.groupBy|Promise\.(?:try|withResolvers)|URL\.parse|Iterator\.|randomUUID|\.(?:toSpliced|findLastIndex|union|intersection|difference|isSubsetOf)\(|\.(?:values|keys|entries)\(\)\s*\.(?:map|filter|toArray|some|find|reduce|flatMap|take)\(/
  const sources = ['web/src', 'shared'].flatMap((folder) =>
    readdirSync(folder).map((name) => `${folder}/${name}`),
  )
  const found = sources.filter((file) => newer.test(readFileSync(file, 'utf8')))
  expect(sources.length).toBeGreaterThan(40)
  expect(found).toEqual([])
})
