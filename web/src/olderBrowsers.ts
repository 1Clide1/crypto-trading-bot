/**
 * What the page uses and older phones do not have yet. An iPhone before iOS 17.4 showed nothing at
 * all, because one missing function takes the whole page down. Has to be loaded before the rest.
 */
function groupBy<Item, Key>(
  items: Iterable<Item>,
  keyOf: (item: Item, index: number) => Key,
): Map<Key, Item[]> {
  const groups = new Map<Key, Item[]>()
  for (const [index, item] of [...items].entries()) {
    const key = keyOf(item, index)
    const own = groups.get(key)
    if (own) own.push(item)
    else groups.set(key, [item])
  }
  return groups
}
type Compare = (left: unknown, right: unknown) => number
type Test = (item: unknown, index: number, all: unknown[]) => unknown
export const REPLACEMENTS = {
  toSorted(this: unknown[], compare?: Compare) {
    return [...this].sort(compare)
  },
  toReversed(this: unknown[]) {
    return [...this].reverse()
  },
  findLast(this: unknown[], test: Test) {
    const index = this.reduceRight<number>(
      (found, item, at) => (found === -1 && test(item, at, this) ? at : found),
      -1,
    )
    return index === -1 ? undefined : this[index]
  },
  groupBy,
}

/** Only fills in what is missing. */
export function fillIn(map: object, list: object) {
  const add = (to: object, name: keyof typeof REPLACEMENTS) => {
    if (!(name in to))
      Object.defineProperty(to, name, {
        ...{
          value: Reflect.get(REPLACEMENTS, name) as unknown,
          writable: true,
          configurable: true,
        },
      })
  }
  add(map, 'groupBy')
  for (const name of ['toSorted', 'toReversed', 'findLast'] as const) add(list, name)
}
fillIn(Map, Array.prototype)
