import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getBase58Decoder } from '@solana/kit'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createServer as createPageServer } from 'vite'
import { databaseConfig } from '../server/db/connect.ts'
import { LiveBroker } from '../server/live/broker.ts'
import { openWallet } from '../server/live/wallet.ts'
import { Store } from '../server/store.ts'
import {
  isPrivateFile,
  problemsInCommits,
  problemsInFiles,
  rangesToPush,
  secretsIn,
} from '../tools/checkSecrets.ts'

const folder = mkdtempSync(join(tmpdir(), 'desk-secrets-'))
afterEach(() => vi.unstubAllGlobals())
afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** Made fresh each time, so this file never holds anything that looks like a real one. */
function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32)
  const open = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  const bytes = Uint8Array.from([...seed, ...open])
  return { text: getBase58Decoder().decode(bytes), numbers: JSON.stringify([...bytes]) }
}
const hex = (bytes: number) => randomBytes(bytes).toString('hex')

describe('finding secrets', () => {
  it('knows every kind the app uses, wherever it is on the line', () => {
    const { text, numbers } = newKey()
    const samples = [
      text,
      numbers,
      `0x${hex(32)}`,
      ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
      `sk-ant-${hex(20)}`,
      `sk-proj-${hex(20)}`,
      `xai-${hex(20)}`,
      `crsr_${hex(32)}`,
      `AIza${hex(20).slice(0, 35)}`,
      `ghp_${hex(18)}`,
      ['AKIA', 'A1B2C3D4E5F6G7H8'].join(''),
      `eyJ${hex(12)}.eyJ${hex(12)}.${hex(12)}`,
      `postgres://desk:${hex(8)}@127.0.0.1/trading_desk`,
      `password: '${hex(10)}'`,
      `"apiKey": "${hex(10)}"`,
    ]
    for (const sample of samples)
      expect(secretsIn(`const value = "x"; // ${sample} `), sample.slice(0, 8)).not.toEqual([])
  })
  it('leaves addresses, transactions ids and ordinary code alone', () => {
    const address = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
    for (const fine of [address, `password: config.password`, `{ user: 'nobody', password: '' }`])
      expect(secretsIn(fine)).toEqual([])
  })
  it('knows which files must stay on this PC', () => {
    for (const path of [
      '.env',
      'web/.env.local',
      'database.local.json',
      'data/desk.db',
      'wallet.json',
    ])
      expect(isPrivateFile(path), path).toBe(true)
    expect(isPrivateFile('.github/workflows/test.yml')).toBe(true)
    for (const path of ['.env.example', 'server/live/wallet.ts', 'package.json'])
      expect(isPrivateFile(path), path).toBe(false)
  })
  it('finds none in this project', () => expect(problemsInFiles()).toEqual([]))
})

describe('pushing', () => {
  const repo = join(folder, 'repo')
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      encoding: 'utf8',
    })
  it('stops a secret that was committed and deleted again, without repeating it', () => {
    mkdirSync(repo)
    git('init', '-q', '-b', 'main')
    const { text } = newKey()
    const commit = (name: string, content: string) => {
      writeFileSync(join(repo, name), content)
      git('add', '-A', '-f')
      git('commit', '-qm', 'change')
    }
    commit('notes.txt', 'hello\n')
    expect(problemsInCommits(['HEAD'], repo)).toEqual([])
    commit('notes.txt', `my key is ${text}\n`)
    commit('notes.txt', 'hello again\n')
    commit('database.local.json', '{}')
    expect(problemsInFiles(repo)).toEqual(['database.local.json must not be in git.'])
    const problems = problemsInCommits(['HEAD'], repo)
    expect(problems.join()).toMatch(/adds a Solana private key in notes.txt/)
    expect(problems.join()).toMatch(/adds database.local.json/)
    expect(problems.join()).not.toContain(text)
  })
  it('reads what git is about to send', () => {
    const [newest, zeros] = ['a'.repeat(40), '0'.repeat(40)]
    const lines = `refs/heads/x ${newest} refs/heads/x ${zeros}\n(delete) ${zeros} refs/heads/y ${newest}\n`
    expect(rangesToPush(lines)).toEqual([newest])
  })
  it('is checked by git before every push', () => {
    expect(readFileSync('.githooks/pre-push', 'utf8')).toMatch(/checkSecrets\.ts --push/)
    expect(readFileSync('package.json', 'utf8')).toMatch(/core\.hooksPath \.githooks/)
  })
})

describe('the running app', () => {
  it('never puts the wallet key in its state, its records or its messages', async () => {
    const key = newKey()
    const wallet = await openWallet(key.text)
    vi.stubGlobal('fetch', async () => Response.json({ error: { message: 'refused' } }))
    const file = join(folder, 'local.db')
    const store = new Store(file)
    const said: string[] = []
    const live = new LiveBroker({
      store,
      openPaperIds: () => [],
      announce: (_good, text) => said.push(text),
      onChange: () => undefined,
      mayNotCopy: () => null,
      notProven: () => 'Locked.',
    })
    const failures = [
      await live.connect(wallet).catch(String),
      await wallet.sign('AAAA', { from: 'a', to: 'b', amount: 1n, atLeast: 1n }).catch(String),
      await openWallet(`${key.text}!`).catch(String),
      await openWallet(key.text.slice(0, -4)).catch(String),
    ]
    const shown = JSON.stringify([failures, live.state, store.liveLedger(), said, wallet])
    await store.close()
    const saved = readdirSync(folder)
      .filter((name) => name.startsWith('local.db'))
      .map((name) => readFileSync(join(folder, name), 'latin1'))
      .join('')
    expect(saved).toContain(wallet.address)
    for (const part of [key.text, key.text.slice(0, 30), key.numbers.slice(1, 60)]) {
      expect(shown).not.toContain(part)
      expect(saved).not.toContain(part)
    }
  })
  it('does not repeat a password from a damaged settings file', () => {
    const file = join(folder, 'broken.json')
    const password = hex(10)
    writeFileSync(file, `{"app": {"password": "${password}" oops`)
    expect(() => databaseConfig(file)).toThrow(/could not be read/)
    try {
      databaseConfig(file)
    } catch (error) {
      expect(`${String(error)} ${(error as Error).stack}`).not.toContain(password)
    }
  })
  it('does not hand out private files through the page server', async () => {
    const root = process.cwd().replaceAll('\\', '/')
    const name = `test-${process.pid}.local.json`
    const password = hex(10)
    writeFileSync(name, JSON.stringify({ password }))
    const pages = await createPageServer({
      server: { middlewareMode: true, ws: false },
      logLevel: 'silent',
    })
    const server = createServer((request, response) => pages.middlewares(request, response))
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as AddressInfo
      const ask = async (path: string) => {
        const answer = await fetch(`http://127.0.0.1:${port}/@fs/${encodeURI(`${root}/${path}`)}`)
        return { isOk: answer.ok, text: await answer.text() }
      }
      expect(await ask('shared/types.ts')).toMatchObject({ isOk: true })
      for (const suffix of ['', '?raw', '?import&raw', '?url', '?import'])
        expect((await ask(`${name}${suffix}`)).text, suffix).not.toContain(password)
    } finally {
      rmSync(name)
      server.close()
      await pages.close()
    }
  }, 30_000)
})
