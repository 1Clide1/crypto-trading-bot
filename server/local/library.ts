import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

export interface LocalFile {
  /** The name of the file without its ending, the same in every program that uses it. */
  id: string
  path: string
  /** All its parts, with the first one first. */
  files: string[]
  bytes: number
  /** It holds a part that guesses the next words, which makes it quicker. */
  isGuessingAhead: boolean
  /** Made of many experts, of which only a few work on each word. The others can wait in the RAM. */
  isMixture: boolean
}

const PART = /-(\d{5})-of-(\d{5})\.gguf$/i
/** Helpers of another model, which cannot answer anything themselves. */
const HELPER = /^(mmproj|mtp|dflash|dspark|imatrix)/i
const DEPTH = 4

async function filesIn(folder: string, depth = DEPTH): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) return depth > 0 ? await filesIn(full, depth - 1) : []
      return /\.gguf$/i.test(entry.name) ? [full] : []
    }),
  )
  return found.flat()
}

const HEAD_BYTES = 1024 ** 2
const GUESSING = '.nextn_predict_layers'
const EXPERTS = '.expert_count'
/** A whole number of four bytes, as model files write it. */
const WHOLE_NUMBER = 4
/** How a model splits text. Models for pictures and videos have none. */
const SPLITS_TEXT = 'tokenizer.ggml.model'
/** They read text, but cannot answer. */
const ONLY_READS = /^(t5|bert)/i
interface Described {
  canChat: boolean
  isGuessingAhead: boolean
  isMixture: boolean
}
/** Read from the start of the file, where a model describes itself. */
async function describe(file: string): Promise<Described> {
  const handle = await open(file)
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0)
    const head = buffer.subarray(0, bytesRead)
    return {
      canChat: canChat(head),
      isGuessingAhead: hasSome(head, GUESSING),
      isMixture: hasSome(head, EXPERTS),
    }
  } finally {
    await handle.close()
  }
}
function canChat(head: Buffer): boolean {
  const at = head.indexOf(SPLITS_TEXT)
  // After the name come four bytes for the kind of value and eight for its length.
  const value = at + SPLITS_TEXT.length + 12
  return at >= 0 && !ONLY_READS.test(head.toString('latin1', value, value + 8))
}
/** Whether a number in the description is there and more than zero. */
function hasSome(head: Buffer, name: string): boolean {
  const at = head.indexOf(name)
  const value = at + name.length
  if (at < 0 || value + 8 > head.length) return false
  return head.readUInt32LE(value) === WHOLE_NUMBER && head.readUInt32LE(value + 4) > 0
}
/** Some programs call every file "model", and then only its folder has a name. */
function nameOf(file: string): string {
  const name = path.basename(file, '.gguf')
  return /^model$/i.test(name) ? path.basename(path.dirname(file)) : name
}

/** Every model for text in these folders, smallest first. This only reads. */
export async function findLocalModels(folders: string[]): Promise<LocalFile[]> {
  const files = [...new Set((await Promise.all(folders.map((folder) => filesIn(folder)))).flat())]
  const first = files.filter((file) => {
    const part = PART.exec(file)?.[1]
    return !HELPER.test(path.basename(file)) && (part === undefined || part === '00001')
  })
  const models = await Promise.all(
    first.map(async (file): Promise<LocalFile | null> => {
      const start = file.replace(PART, '')
      const parts = PART.test(file)
        ? files.filter((other) => PART.test(other) && other.replace(PART, '') === start)
        : [file]
      // Still being copied, or a part is missing.
      if (parts.length < Number(PART.exec(file)?.[2] ?? 1)) return null
      const sizes = await Promise.all(parts.map((part) => stat(part).then(({ size }) => size)))
      const bytes = sizes.reduce((total, size) => total + size, 0)
      const { canChat, isGuessingAhead, isMixture } = await describe(file)
      if (!canChat) return null
      return {
        ...{ id: nameOf(start), path: file, files: parts.toSorted() },
        ...{ bytes, isGuessingAhead, isMixture },
      }
    }),
  )
  const known = new Map(models.flatMap((model) => (model ? [[model.id, model] as const] : [])))
  return [...known.values()].toSorted(
    (left, right) => left.bytes - right.bytes || left.id.localeCompare(right.id),
  )
}
