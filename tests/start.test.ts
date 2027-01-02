import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DeskSnapshot } from '../shared/types.ts'
import { forPhone } from '../shared/phone.ts'

const folder = mkdtempSync(join(tmpdir(), 'desk-start-'))
const running: ReturnType<typeof spawn>[] = []
afterEach(async () => {
  await Promise.all(
    running.splice(0).map(
      (app) =>
        new Promise((resolve) => {
          app.on('close', resolve)
          app.kill()
        }),
    ),
  )
  rmSync(folder, { recursive: true, force: true })
})

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })

const login = { user: 'nobody', password: randomUUID() }
/** Any request to the internet fails, as it does without a connection. */
const OFFLINE = `data:text/javascript,globalThis.fetch=()=>Promise.reject(new Error('offline'))`

describe('starting the app', () => {
  it('starts and answers with the database and the internet away, and buys nothing', async () => {
    const [port, closedPort] = await Promise.all([freePort(), freePort()])
    const settings = join(folder, 'database.json')
    writeFileSync(
      settings,
      JSON.stringify({
        host: '127.0.0.1',
        port: closedPort,
        admin: login,
        app: login,
        agents: login,
        test: login,
      }),
    )
    const app = spawn(process.execPath, ['--import', OFFLINE, 'server/index.ts', '--built'], {
      // Nobody is signed in here: no home folder, no programs and no wallet.
      env: {
        SystemRoot: process.env['SystemRoot'],
        TEMP: folder,
        TMP: folder,
        USERPROFILE: folder,
        HOME: folder,
        PATH: '',
        PORT: String(port),
        DESK_DATABASE: settings,
        DESK_LOCAL: join(folder, 'local.db'),
        DESK_ENV: join(folder, 'no-such.env'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    running.push(app)
    const output: string[] = []
    await new Promise<void>((resolve, reject) => {
      const read = (part: Buffer) => {
        output.push(part.toString())
        if (output.join('').includes(`http://localhost:${port}`)) resolve()
      }
      app.stdout.on('data', read)
      app.stderr.on('data', read)
      app.on('close', () => reject(new Error(output.join('').slice(0, 1500))))
    })
    const answer = await fetch(`http://localhost:${port}/api/stream`)
    const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader()
    const readMessage = async (text: string): Promise<string> =>
      text.includes('\n\n') ? text : readMessage(text + ((await reader.read()).value ?? ''))
    const message = await readMessage('')
    void reader.cancel()
    const desk = JSON.parse(message.slice('data: '.length)) as DeskSnapshot

    const secret = 'only-for-this-computer'
    const shown = forPhone({
      ...desk,
      live: { ...desk.live, address: secret, problem: secret },
      local: { ...desk.local, problem: secret, loaded: secret },
      signIns: { ...desk.signIns, grok: { ...desk.signIns.grok, url: secret } },
      settings: {
        ...desk.settings,
        ...{ localEngine: secret, localFolders: [secret], walletChannels: [secret] },
        localModel: `C:\\${secret}\\model.gguf`,
      },
    })
    expect(JSON.stringify(shown)).not.toContain(secret)
    expect(shown).toMatchObject({ viewOnly: true, settings: { localModel: 'model.gguf' } })
    expect(desk.viewOnly).toBe(false)
    expect(desk.database).toMatchObject({ isUp: false })
    expect(desk.database.problem).toBeTruthy()
    expect(desk.live).toMatchObject({ enabled: false, address: null })
    expect(desk.positions).toEqual([])
  }, 30_000)
})
