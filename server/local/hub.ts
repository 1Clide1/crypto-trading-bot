import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, rename, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import type { FoundModel, ModelDownload } from '../../shared/localModels.ts'
import { ROOM_BYTES } from './engine.ts'

const SITE = 'https://huggingface.co'
/** Names from the site become names of files and folders here, so only plain ones are accepted. */
const REPO = /^[\w-][\w.-]*\/[\w-][\w.-]*$/
const FILE = /^(?:[\w-][\w.+-]*\/)*[\w-][\w.+-]*\.gguf$/i
const PART = /-\d{5}-of-\d{5}\.gguf$/i
const HASH = /^[0-9a-f]{64}$/
/** Small enough to be quick and still nearly as good as the original. */
const GOOD = /[-_.](?:UD-)?(?:I?Q4_K_[MS]|IQ4_\w+|Q5_K_[MS]|Q6_K)\.gguf$/i
const HELPER = /(?:^|\/)(?:mmproj|mtp|dflash|dspark|imatrix)|mmproj|dflash/i
/** Changed to ignore their safety training, or made for role play. */
const UNWANTED =
  /\blora\b|un[cs]en[cs]u?o?red|heretic|unbound|derestrict|unrestrict|jailbr|abliterat|obliterat|nsfw|role-?play|\brp\b|ocr/i
/** Uploads that hardly anybody uses are often broken or not what their name says. */
const LEAST_DOWNLOADS = 200
const LEAST_CONTEXT = 8_192
const MOST_FOUND = 8
const KEPT_FREE_BYTES = 10e9
const TIMEOUT_MS = 20_000

const modelsSchema = z.array(
  z.object({
    id: z.string(),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    downloads: z.number().default(0),
    /** "auto" or "manual" when someone has to sign in first. */
    gated: z.union([z.boolean(), z.string()]).default(false),
    tags: z.array(z.string()).default([]),
    gguf: z.object({ context_length: z.number().default(0) }).nullish(),
  }),
)
const filesSchema = z.array(
  z.object({
    path: z.string(),
    size: z.number(),
    lfs: z.object({ oid: z.string().regex(HASH) }).optional(),
  }),
)
export interface HubFile {
  repo: string
  file: string
  /** One exact version, so what is downloaded cannot change after it was looked at. */
  url: string
  bytes: number
  sha256: string
}

const readJson = async (url: string): Promise<unknown> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (response.status === 429) throw new Error('Hugging Face is busy. Try again in a few minutes.')
  if (!response.ok) throw new Error(`Hugging Face answered with ${response.status}.`)
  return response.json()
}
type Read = (url: string) => Promise<unknown>

async function goodFiles(repo: string, revision: string, read: Read): Promise<HubFile[]> {
  const listing = await read(`${SITE}/api/models/${repo}/tree/${revision}?recursive=true`)
  return filesSchema.parse(listing).flatMap(({ path: file, size, lfs }) =>
    // Without a fingerprint nobody could tell whether it arrived undamaged.
    lfs && FILE.test(file) && GOOD.test(file) && !HELPER.test(file) && !PART.test(file)
      ? [
          {
            ...{ repo, file, bytes: size, sha256: lfs.oid },
            url: `${SITE}/${repo}/resolve/${revision}/${file}`,
          },
        ]
      : [],
  )
}

/** Who makes files that work. Unsloth first: its versions kept the most of a model at the same size. */
const MAKERS = [
  ['unsloth'],
  ['qwen', 'google', 'ibm-granite', 'liquidai', 'mistralai', 'nvidia', 'microsoft', 'openbmb'],
  ['bartowski', 'ggml-org', 'lmstudio-community'],
]
function makerRank(repo: string): number {
  const maker = repo.split('/')[0]!.toLowerCase()
  const rank = MAKERS.findIndex((names) => names.includes(maker))
  return rank === -1 ? MAKERS.length : rank
}
/** The model itself, whoever made the file smaller: "unsloth/Qwen3.5-4B-GGUF" is "qwen3.5-4b". */
const modelOf = (repo: string) =>
  repo
    .split('/')[1]!
    .toLowerCase()
    .replace(/[-_.]?gguf$/, '')
/** The best maker of each model only, and the best makers first. Within them the most used one. */
function bestMade<Found extends { id: string }>(found: Found[]): Found[] {
  const sorted = found.toSorted((left, right) => makerRank(left.id) - makerRank(right.id))
  return sorted.filter(
    ({ id }, index) => sorted.findIndex((other) => modelOf(other.id) === modelOf(id)) === index,
  )
}

/** Models for text that fit on the graphics card of this computer, from the best makers first. */
export async function searchHub(
  words: string,
  cardBytes: number,
  read: Read = readJson,
): Promise<FoundModel[]> {
  const parameters = new URLSearchParams({
    ...{ filter: 'gguf', sort: 'downloads', limit: '30', search: words.trim() || 'qwen instruct' },
  })
  for (const field of ['gguf', 'downloads', 'sha', 'gated', 'tags'])
    parameters.append('expand[]', field)
  const found = modelsSchema.parse(await read(`${SITE}/api/models?${parameters}`))
  const usable = found.filter(
    ({ id, gated, downloads, gguf }) =>
      REPO.test(id) &&
      gated === false &&
      downloads >= LEAST_DOWNLOADS &&
      (gguf?.context_length ?? 0) >= LEAST_CONTEXT &&
      !UNWANTED.test(id),
  )
  const best = await Promise.all(
    bestMade(usable)
      .slice(0, 2 * MOST_FOUND)
      .map(async ({ id, sha, downloads, tags }) => {
        const files = await goodFiles(id, sha, read).catch(() => [])
        const [largest] = files
          .filter(({ bytes }) => bytes + ROOM_BYTES <= cardBytes)
          .toSorted((left, right) => right.bytes - left.bytes)
        return largest
          ? [
              {
                ...{ repo: id, file: largest.file, bytes: largest.bytes, downloads },
                page: `${SITE}/${id}`,
                license: tags.find((tag) => tag.startsWith('license:'))?.slice(8) ?? null,
              },
            ]
          : []
      }),
  )
  return best.flat().slice(0, MOST_FOUND)
}

/** Looks the file up again, because only the site can say what its fingerprint is. */
export async function lookUpFile(
  repo: string,
  file: string,
  read: Read = readJson,
): Promise<HubFile> {
  if (!REPO.test(repo) || repo.includes('..')) throw new Error('That is not a model.')
  const { sha } = z
    .object({ sha: z.string().regex(/^[0-9a-f]{40}$/) })
    .parse(await read(`${SITE}/api/models/${repo}/revision/main?expand[]=sha`))
  const found = (await goodFiles(repo, sha, read)).find((entry) => entry.file === file)
  if (!found) throw new Error('That file is no longer there.')
  return found
}

const PAUSES_MS = [1_000, 5_000, 15_000, 30_000, 60_000]
/** Trying again would not help. */
class Damaged extends Error {}

/** Downloads one model at a time, goes on after a break, and keeps it only when it is undamaged. */
export class Downloads {
  status: ModelDownload | null = null
  #abort: AbortController | null = null
  #fetch: typeof fetch
  #pauses: number[]
  constructor(request: typeof fetch = fetch, pauses = PAUSES_MS) {
    this.#fetch = request
    this.#pauses = pauses
  }
  get isBusy(): boolean {
    return this.status?.state === 'running'
  }
  cancel() {
    this.#abort?.abort()
  }

  async start(file: HubFile, folder: string): Promise<void> {
    if (this.isBusy) throw new Error('Another model is still being downloaded.')
    const abort = new AbortController()
    this.#abort = abort
    const name = path.posix.basename(file.file)
    const status: ModelDownload = {
      ...{ name, state: 'running', receivedBytes: 0, totalBytes: file.bytes, error: null },
    }
    this.status = status
    const target = path.join(folder, path.posix.basename(file.repo), name)
    try {
      await mkdir(path.dirname(target), { recursive: true })
      if (existsSync(target)) throw new Error('It is on this computer already.')
      const { bavail, bsize } = await statfs(folder)
      if (bavail * bsize - file.bytes < KEPT_FREE_BYTES)
        throw new Error('There is too little room on the drive. At least 10 GB has to stay free.')
      await this.#receive(file, target, status, abort.signal)
      status.state = 'done'
    } catch (error) {
      status.state = abort.signal.aborted ? 'cancelled' : 'failed'
      status.error = abort.signal.aborted ? null : (error as Error).message
    }
  }

  async #receive(file: HubFile, target: string, status: ModelDownload, signal: AbortSignal) {
    // Nothing takes a file with this name for a model.
    const partial = `${target}.part`
    const hash = createHash('sha256')
    const part = async () => {
      const from = status.receivedBytes
      const response = await this.#fetch(file.url, {
        signal,
        ...(from ? { headers: { range: `bytes=${from}-` } } : {}),
      })
      if (response.status >= 400 && response.status < 500)
        throw new Damaged(`Hugging Face answered with ${response.status}.`)
      if (!response.ok || !response.body || (from > 0 && response.status !== 206))
        throw new Error('The download could not go on.')
      const output = await open(partial, from ? 'a' : 'w')
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          if (status.receivedBytes + chunk.length > file.bytes)
            throw new Damaged('The file is larger than it should be.')
          await output.writeFile(chunk)
          hash.update(chunk)
          status.receivedBytes += chunk.length
        }
      } finally {
        await output.close()
      }
      if (status.receivedBytes < file.bytes) throw new Error('The connection was lost.')
    }
    const tryAgain = async (failures: number): Promise<void> => {
      const before = status.receivedBytes
      try {
        await part()
      } catch (error) {
        const inRow = status.receivedBytes > before ? 0 : failures
        const pause = this.#pauses[inRow]
        if (signal.aborted || error instanceof Damaged || pause === undefined) throw error
        await sleep(pause, undefined, { signal })
        return tryAgain(inRow + 1)
      }
    }
    try {
      await tryAgain(0)
      if (hash.digest('hex') !== file.sha256)
        throw new Error('The file arrived damaged and was removed. Try again.')
      await rename(partial, target)
    } catch (error) {
      await rm(partial, { force: true })
      throw error
    }
  }
}
