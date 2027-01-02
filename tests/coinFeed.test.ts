import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fairShare } from '../server/marketFeed.ts'
import { Store } from '../server/store.ts'
import type { RankedCoin } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const address = (letter: string) => letter.repeat(40)
const row = (id: string) => ({
  id,
  symbol: id[0],
  name: id[0],
  usdPrice: 1,
  mcap: 2e6,
  liquidity: 1e5,
})

describe('coins the app has met', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.resetModules()
  })
  /** The lists name coin A. Everything else has to be asked for by name. */
  const setup = async (search: () => Response) => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url)
      return url.includes('/search?') ? search() : new Response(JSON.stringify([row(address('A'))]))
    })
    const feed = await import('../server/coinFeed.ts')
    const load = async () => {
      const coins = feed.latestCoins(0)
      await vi.advanceTimersByTimeAsync(30_000)
      return (await coins).map(({ mint }) => mint[0]).join('')
    }
    return { asked, feed, load }
  }
  it('stay in the feed with new figures when no list names them', async () => {
    const { asked, feed, load } = await setup(
      () => new Response(JSON.stringify([row(address('B'))])),
    )
    feed.alsoFollow(() => [address('A'), address('B')])
    expect(await load()).toBe('AB')
    const [question] = asked.filter((url) => url.includes('/search?'))
    // A is in the lists already, so it is not asked for again.
    expect(question).toContain(address('B'))
    expect(question).not.toContain(address('A'))
  })
  it('keep their pictures, only for the coins that are asked about', async () => {
    const icon = 'https://static.datapi.jup.ag/b'
    const { feed, load } = await setup(
      () => new Response(JSON.stringify([{ ...row(address('B')), icon }])),
    )
    feed.alsoFollow(() => [address('B')])
    await load()
    // A has none, and C was never seen.
    const asked = [address('A'), address('B'), address('C')]
    expect(feed.picturesOf(asked)).toEqual({ [address('B')]: icon })
    expect(feed.picturesOf([address('A')])).toEqual({})
  })
  it('that left the lists are looked up once for their picture', async () => {
    const icon = 'https://static.datapi.jup.ag/b'
    const { asked, feed } = await setup(
      () => new Response(JSON.stringify([{ ...row(address('B')), icon }])),
    )
    const named = [address('B'), address('C')]
    await feed.findPictures(named)
    // C has none, which is no reason to ask every minute.
    await feed.findPictures(named)
    expect(asked).toHaveLength(1)
    expect(feed.picturesOf(named)).toEqual({ [address('B')]: icon })
  })
  it('do not take the lists along when they cannot be read', async () => {
    const { feed, load } = await setup(() => new Response('busy', { status: 500 }))
    feed.alsoFollow(() => [address('B')])
    expect(await load()).toBe('A')
  })
  it('come from another list of a whole day every round', async () => {
    const { asked, load } = await setup(() => new Response('[]'))
    await load()
    await load()
    await load()
    const days = asked.flatMap((url) => /tokens\/v2\/(\w+\/24h)/.exec(url)?.[1] ?? [])
    expect(new Set(days).size).toBe(3)
  })
})

describe('the places in the feed', () => {
  const entry = (launchpadId: string, priority: number): RankedCoin => ({
    ...{ coin: candidate({ mint: `${launchpadId}${priority}`, launchpadId }), priority },
    ...{ status: 'waiting', wantedBy: [], isTest: false, fitPct: 100, why: '' },
  })
  it('go to the best coins, but every launchpad keeps five', () => {
    const many = Array.from({ length: 50 }, (_, index) => entry('many', 100 - index))
    const few = Array.from({ length: 7 }, (_, index) => entry('few', 9 - index))
    const shown = fairShare([...many, ...few], 40)
    expect(shown).toHaveLength(40)
    expect(shown.filter(({ coin }) => coin.launchpadId === 'few')).toEqual(few.slice(0, 5))
    // Still best first.
    expect(shown).toEqual(shown.toSorted((left, right) => right.priority - left.priority))
    expect(fairShare(few)).toEqual(few)
  })
})

describe('which coins are worth following', () => {
  const postgres = new MemoryDatabase()
  beforeAll(async () => {
    await postgres.start()
  }, 60_000)
  afterAll(() => postgres.stop())
  it('are worth $1M now, from launchpads that are on, and no launchpad crowds out another', async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    await postgres.run(`
      insert into launchpads (id, name, access)
        values ('many', 'Many', 'full'), ('few', 'Few', 'test'), ('off', 'Off', 'off')`)
    const add = (mint: string, launchpad: string, before: number, now: number) =>
      postgres.run(`
        insert into coins (mint, launchpad_id) values ('${mint}', '${launchpad}');
        insert into prices (mint, at, source, price_usd, mcap_usd) values
          ('${mint}', now() - interval '2 hours', 'jupiter', 1, ${before}),
          ('${mint}', now() - interval '1 hour', 'jupiter', 1, ${now})`)
    await add('ManyA', 'many', 1e6, 9e6)
    await add('ManyB', 'many', 1e6, 8e6)
    await add('FewA', 'few', 1e6, 2e6)
    await add('Fell', 'few', 5e6, 5e5)
    await add('Hidden', 'off', 5e6, 5e6)
    await add('Scam', 'few', 5e6, 5e6)
    await postgres.run(`update coins set early_rise = 'jumped', created_at = now(),
      early_peak_usd = 2000000, early_checked_at = now() where mint = 'Scam'`)
    const day = Date.now() - 24 * 60 * 60_000
    expect(await store.coinsWorthFollowing(day)).toEqual(['ManyA', 'FewA', 'ManyB'])
    // Nothing is known about coins that nobody saw lately.
    expect(await store.coinsWorthFollowing(Date.now())).toEqual([])
    await store.close()
  })
})
