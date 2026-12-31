import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeskWorld, answer } from './deskWorld.ts'

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => void vi.useRealTimers())

/** What the desk should be, written down as simply as possible. One coin, no prices or money. */
interface Model {
  running: boolean
  control: 'agents' | 'user'
  hasModels: boolean
  paused: boolean
  /** Questions the judges have not answered. A stale one was asked before a stop or takeover. */
  asked: ('fresh' | 'stale')[]
  coin: 'new' | 'refused' | 'held' | 'sold'
}
const ACTIONS = [
  'start',
  'stop',
  'takeOver',
  'handBack',
  'kill',
  'scan',
  'approve',
  'refuse',
  'steadyPrice',
  'crashingPrice',
  'modelsOut',
  'modelsBack',
  'restart',
] as const
type Action = (typeof ACTIONS)[number]
const MOST_ASKED = 2

const NEW: Model = {
  running: false,
  control: 'agents',
  hasModels: true,
  paused: false,
  asked: [],
  coin: 'new',
}
const stale = ({ asked }: Model): Model['asked'] => asked.map(() => 'stale')
const sold = ({ coin }: Model): Model['coin'] => (coin === 'held' ? 'sold' : coin)
/** Every look at the usage: without a model, everything is sold and the desk waits. */
const lookAtUsage = (model: Model): Model =>
  model.hasModels
    ? { ...model, paused: false }
    : {
        ...model,
        coin: sold(model),
        paused: model.paused || (model.running && model.control === 'agents'),
      }

/** null = the action is not possible, or means nothing, in this state. */
function step(model: Model, action: Action): Model | null {
  switch (action) {
    case 'start':
      if (model.running || !model.hasModels) return null
      return { ...model, running: true, control: 'agents', paused: false }
    case 'stop':
      return { ...model, running: false, paused: false, asked: stale(model) }
    case 'takeOver':
      return { ...model, control: 'user', asked: stale(model) }
    case 'handBack':
      return { ...model, control: 'agents' }
    case 'kill':
      return { ...model, running: false, paused: false, asked: stale(model), coin: sold(model) }
    case 'scan': {
      if (!model.running || model.control === 'user' || model.asked.includes('fresh')) return model
      const looked = lookAtUsage(model)
      if (!looked.hasModels || looked.coin !== 'new') return looked
      return model.asked.length < MOST_ASKED
        ? { ...looked, asked: [...looked.asked, 'fresh'] }
        : null
    }
    case 'approve':
    case 'refuse': {
      const [answered, ...asked] = model.asked
      if (!answered) return null
      if (answered === 'stale') return { ...model, asked }
      // Open finding: an approval still buys while the desk is paused. See findings.test.ts.
      if (model.paused) return null
      return { ...model, asked, coin: action === 'approve' ? 'held' : 'refused' }
    }
    case 'steadyPrice':
      return lookAtUsage(model)
    case 'crashingPrice':
      return lookAtUsage({ ...model, coin: sold(model) })
    case 'modelsOut':
      return { ...model, hasModels: false }
    case 'modelsBack':
      return { ...model, hasModels: true }
    case 'restart':
      return { ...model, running: false, control: 'agents', paused: false, asked: [] }
  }
}

async function act(world: DeskWorld, action: Action) {
  const { desk } = world
  switch (action) {
    case 'start':
      return desk.start()
    case 'stop':
      return desk.stop()
    case 'takeOver':
      return desk.takeOver()
    case 'handBack':
      return desk.handBack()
    case 'kill':
      return desk.kill()
    case 'scan':
      return world.scan()
    case 'approve':
      return world.reply([answer('claude'), answer('grok')])
    case 'refuse':
      return world.reply([answer('claude', 0.8, 0.9), answer('grok')])
    case 'steadyPrice':
    case 'crashingPrice':
      world.prices.set('CoinA', action === 'steadyPrice' ? 1 : 0.5)
      await world.tick()
      world.prices.set('CoinA', 1)
      return
    case 'modelsOut':
      return world.setModels(false)
    case 'modelsBack':
      return world.setModels(true)
    case 'restart':
      return world.crash()
  }
}
const seen = ({ desk, store, asked }: DeskWorld) => ({
  running: desk.running,
  control: desk.control,
  paused: desk.pausedUntil !== null,
  asked: asked.length,
  held: desk.positions.length,
  sold: store.trades().length,
})
const expected = ({ running, control, paused, asked, coin }: Model) => ({
  running,
  control,
  paused,
  asked: asked.length,
  held: Number(coin === 'held'),
  sold: Number(coin === 'sold'),
})

describe('every state the desk can reach', () => {
  it('is the state the model says, however it got there', async () => {
    const paths = new Map<string, Action[]>([[JSON.stringify(NEW), []]])
    const visits = { steps: 0 }
    // New states are added to the map while it is walked, so this ends when none are left.
    for (const [key, path] of paths) {
      const model = JSON.parse(key) as Model
      for (const action of ACTIONS) {
        const next = step(model, action)
        if (!next) continue
        const world = new DeskWorld()
        world.listed = ['CoinA']
        for (const earlier of path) await act(world, earlier)
        await act(world, action)
        const route = [...path, action]
        expect(seen(world), route.join(' > ')).toEqual(expected(next))
        world.store.close()
        visits.steps++
        const nextKey = JSON.stringify(next)
        if (!paths.has(nextKey)) paths.set(nextKey, route)
      }
    }
    expect(paths.size).toBeGreaterThan(70)
  }, 60_000)
})
