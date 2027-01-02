import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { PHONE_READS } from '../shared/phone.ts'
import type { PhoneState } from '../shared/phone.ts'

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
const COOKIE = 'desk_phone'

/** This computer's address at home. One that the internet can reach is never used. */
export function homeAddress(addresses: string[], usual: string | null): string | null {
  const own = addresses.filter((address) => PRIVATE.test(address))
  return own.find((address) => address === usual) ?? own[0] ?? null
}
const ownAddresses = () =>
  Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ family, internal }) => family === 'IPv4' && !internal)
    .map(({ address }) => address)
/** The address that the way to the internet starts from. Connecting this socket sends nothing. */
const usualAddress = () =>
  new Promise<string | null>((resolve) => {
    const socket = createSocket('udp4')
    const done = (address: string | null) => {
      socket.close()
      resolve(address)
    }
    socket.once('error', () => done(null))
    socket.connect(53, '192.0.2.1', () => done(socket.address().address))
  })

const newCode = () => randomBytes(32).toString('base64url')
const digest = (text: string) => createHash('sha256').update(text).digest()
const isSame = (given: string, right: string) => timingSafeEqual(digest(given), digest(right))

interface PhoneDeps {
  port: number
  /** Answers a phone that was let in. */
  answer: (req: IncomingMessage, res: ServerResponse) => void
  watching: () => number
  address?: () => Promise<string | null>
  isStillOurs?: (address: string) => boolean
}
interface Open {
  server: Server
  address: string
  host: string
  code: string
  /** One for each phone that came with the code. */
  passes: Set<string>
}

/**
 * Lets phones on the same Wi-Fi look at the desk. It is a second way in, next to the one for this
 * computer. It is closed at every start, and a phone can only look: nothing but reading gets past it.
 */
export class PhoneDoor {
  #deps: PhoneDeps
  #open: Open | null = null
  #opening: Promise<void> | null = null

  constructor(deps: PhoneDeps) {
    this.#deps = deps
  }

  get state(): PhoneState {
    const open = this.#open
    const isStillOurs =
      this.#deps.isStillOurs ?? ((address: string) => ownAddresses().includes(address))
    const hasMoved = open !== null && !isStillOurs(open.address)
    return {
      link: open && !hasMoved ? `http://${open.host}/pair?code=${open.code}` : null,
      watching: this.#deps.watching(),
      problem: hasMoved
        ? 'This computer got a new address. Switch it off and on again for a new code.'
        : null,
    }
  }

  async open(): Promise<void> {
    if (this.#open) return
    this.#opening ??= this.#listen().finally(() => {
      this.#opening = null
    })
    return this.#opening
  }

  async #listen(): Promise<void> {
    const address = await (
      this.#deps.address ?? (async () => homeAddress(ownAddresses(), await usualAddress()))
    )()
    if (!address) throw new Error('This computer is not connected to a home network.')
    const server = createServer((req, res) => this.#meet(req, res))
    await new Promise<void>((resolve, reject) => {
      server.once('error', () =>
        reject(new Error(`The way in for phones could not be opened (port ${this.#deps.port}).`)),
      )
      server.listen(this.#deps.port, address, resolve)
    })
    const bound = server.address()
    const port = typeof bound === 'object' && bound ? bound.port : this.#deps.port
    const host = `${address}:${port}`
    this.#open = { server, address, host, code: newCode(), passes: new Set() }
  }

  /** Every phone is cut off at once, and the old code never works again. */
  async close(): Promise<void> {
    await this.#opening?.catch(() => {})
    const open = this.#open
    this.#open = null
    if (!open) return
    await new Promise<void>((resolve) => {
      open.server.close(() => resolve())
      open.server.closeAllConnections()
    })
  }

  #meet(req: IncomingMessage, res: ServerResponse): void {
    const open = this.#open
    const refuse = (status: number, text: string) =>
      void res
        .writeHead(status, {
          ...{ 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
          connection: 'close',
        })
        .end(text)
    // Another name for this address would let a website in the phone's browser read the desk.
    if (!open || req.headers.host !== open.host) return refuse(403, 'Not allowed.')
    if (req.method !== 'GET') return refuse(405, 'A phone can only look.')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('x-frame-options', 'DENY')
    const url = URL.parse(req.url ?? '/', `http://${open.host}`)
    if (!url) return refuse(400, 'Not a page.')
    if (url.pathname === '/pair') {
      if (!isSame(url.searchParams.get('code') ?? '', open.code))
        return refuse(403, 'This code is old. Scan the one that the desk shows now.')
      const pass = newCode()
      open.passes.add(pass)
      return void res
        .writeHead(303, {
          ...{ location: '/', 'cache-control': 'no-store' },
          'set-cookie': `${COOKIE}=${pass}; HttpOnly; SameSite=Lax; Path=/`,
        })
        .end()
    }
    const passes = (req.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim().split('='))
      .filter(([name]) => name === COOKIE)
    if (!passes.some(([, pass]) => pass !== undefined && open.passes.has(pass)))
      return refuse(403, 'Scan the QR code under Settings, Phone on the computer.')
    if (url.pathname.startsWith('/api/') && !PHONE_READS.has(url.pathname.slice(5)))
      return refuse(403, 'This stays on the computer.')
    this.#deps.answer(req, res)
  }
}
