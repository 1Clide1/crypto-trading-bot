import { request } from 'node:http'
import { afterAll, beforeAll, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { PhoneDoor, homeAddress } from '../../server/phone.ts'
import { PHONE_READS } from '../../shared/phone.ts'
import { phoneViewMessage } from '../../web/src/Terminal.tsx'
import { holds } from './check.ts'

const reached: string[] = []
const here = { isOurs: true }
const door = new PhoneDoor({
  ...{ port: 0, watching: () => 0 },
  address: () => Promise.resolve('127.0.0.1'),
  isStillOurs: () => here.isOurs,
  answer: (req, res) => {
    reached.push(`${req.method} ${req.url}`)
    res.end('desk')
  },
})
interface Asked {
  path: string
  method?: string
  cookie?: string
  host?: string
}
const linkNow = () => new URL(door.state.link ?? 'http://closed')
/** Node's own client, because fetch does not let a test choose the host name. */
const ask = ({ path, method = 'GET', cookie = '', host = linkNow().host }: Asked, at = linkNow()) =>
  new Promise<{ status: number; cookie: string }>((resolve, reject) => {
    const sent = request(
      {
        ...{ hostname: at.hostname, port: at.port, path, method, agent: false },
        headers: { host, cookie },
      },
      (reply) => {
        reply.resume()
        reply.on('end', () =>
          resolve({
            status: reply.statusCode ?? 0,
            cookie: reply.headers['set-cookie']?.[0]?.split(';')[0] ?? '',
          }),
        )
      },
    )
    sent.on('error', reject)
    sent.end()
  })
const pair = () => ask({ path: linkNow().pathname + linkNow().search })

const phone = { cookie: '' }
beforeAll(async () => {
  await door.open()
  phone.cookie = (await pair()).cookie
})
afterAll(() => door.close())

const OPEN = [...PHONE_READS].map((name) => `/api/${name}`)
const CLOSED = [
  ...['wallets', 'reports', 'report?name=x', 'phone', 'local/search?words=x', 'desk/buy'],
  ...['desk/kill', 'live/enable', 'live/connect', 'settings', 'phone/close', 'phone/open'],
].map((name) => `/api/${name}`)
const path = fc.constantFrom('/', '/assets/index.js', ...OPEN, ...CLOSED)

it('lets a phone with the code read the page and the results', async () => {
  for (const open of ['/', ...OPEN])
    expect([open, (await ask({ path: open, cookie: phone.cookie })).status]).toEqual([open, 200])
})

it('refuses a phone whatever changes something or stays on the computer', async () => {
  const method = fc.constantFrom('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD')
  const seen = { refused: 0 }
  await holds(
    fc.record({ path, method }),
    async (asked) => {
      const before = reached.length
      const { status } = await ask({ ...asked, cookie: phone.cookie })
      const mayRead = asked.method === 'GET' && !CLOSED.includes(asked.path)
      if (!mayRead) seen.refused++
      expect(status < 400).toBe(mayRead)
      expect(reached.length - before).toBe(mayRead ? 1 : 0)
    },
    150,
  )
  expect(seen.refused).toBeGreaterThan(50)
})

it('shows nothing without the code, with a wrong one, or under another host name', async () => {
  const bad = fc.oneof(
    fc.constant(''),
    fc.string({ unit: fc.constantFrom('a', 'Z', '0', '-', '_'), maxLength: 50 }),
    fc.constant(linkNow().searchParams.get('code') ?? ''),
  )
  await holds(
    fc.record({ path, pass: bad }),
    async ({ path: asked, pass }) => {
      const before = reached.length
      expect((await ask({ path: asked, cookie: `desk_phone=${pass}` })).status).toBe(403)
      expect(reached.length).toBe(before)
    },
    100,
  )
  const wrong = await ask({ path: '/pair?code=wrong' })
  expect([wrong.status, wrong.cookie]).toEqual([403, ''])
  expect((await ask({ path: '/', cookie: phone.cookie, host: 'evil.example' })).status).toBe(403)
})

it('cuts off every phone when it is closed, and never takes the old code again', async () => {
  const old = linkNow()
  await door.close()
  expect(door.state.link).toBeNull()
  await expect(ask({ path: '/' }, old)).rejects.toThrow()
  await Promise.all([door.open(), door.open()])
  expect((await ask({ path: '/', cookie: phone.cookie })).status).toBe(403)
  expect((await ask({ path: old.pathname + old.search })).status).toBe(403)
  phone.cookie = (await pair()).cookie
  expect((await ask({ path: '/', cookie: phone.cookie })).status).toBe(200)
})

it('shows no code for an address that is no longer ours', () => {
  here.isOurs = false
  expect(door.state.link).toBeNull()
  expect(door.state.problem).toContain('new address')
  here.isOurs = true
})

it('never opens on an address that the internet can reach', async () => {
  const part = fc.nat(255)
  const ip = fc.tuple(
    fc.constantFrom(10, 172, 192, 8, 100),
    fc.constantFrom(16, 31, 32, 168, 64),
    part,
    part,
  )
  const isHome = ([first, second]: number[]) =>
    first === 10 ||
    (first === 172 && second! >= 16 && second! <= 31) ||
    (first === 192 && second === 168)
  await holds(fc.tuple(fc.array(ip, { maxLength: 4 }), ip), ([list, usual]) => {
    const home = homeAddress(
      list.map((own) => own.join('.')),
      usual.join('.'),
    )
    const homes = list.filter(isHome).map((own) => own.join('.'))
    if (home === null) expect(homes).toEqual([])
    else expect(homes).toContain(home)
  })
  expect(homeAddress(['172.20.0.1', '192.168.1.5'], '192.168.1.5')).toBe('192.168.1.5')
})

it('tells a phone user in plain words that coins are chosen on the computer', () => {
  expect(phoneViewMessage('open')).toMatch(/coin.*chosen on the computer/i)
  expect(phoneViewMessage('feed')).toMatch(/computer/i)
})
