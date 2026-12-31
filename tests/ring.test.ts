import { describe, expect, it } from 'vitest'
import { placesAround } from '../web/src/Agents.tsx'

/** Every cell a place covers, as "column,row". */
const cellsOf = ({ column, row }: { column: string; row: string }) => {
  const [from, span] = column.split(' / span ').map(Number)
  return Array.from({ length: span ?? 1 }, (_, index) => `${from! + index},${row}`)
}

describe('agents around the feed', () => {
  it('get a place each, however many there are', () => {
    for (const count of Array(16).keys()) {
      const places = placesAround(count)
      expect(places).toHaveLength(count)
      const cells = places.flatMap(cellsOf)
      expect(new Set(cells).size).toBe(cells.length)
    }
  })
  it('stand left, right and under it: one Claude team wraps around all three sides', () => {
    expect(placesAround(3)).toEqual([
      { column: '1', row: '1' },
      { column: '-2', row: '1' },
      { column: '2 / span 6', row: '2' },
    ])
    const sides = placesAround(6).map(({ column }) => column)
    expect(sides).toEqual(['1', '-2', '1', '-2', '2 / span 3', '5 / span 3'])
  })
  it('never fill less than the whole width under the feed unevenly', () => {
    for (const count of [3, 6, 9]) {
      const under = placesAround(count).filter(({ column }) => column.includes('span'))
      expect(under.flatMap(cellsOf)).toHaveLength(6)
    }
  })
})
