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
}

const PART = /-(\d{5})-of-(\d{5})\.gguf$/i
/** Helpers of another model, which cannot answer anything themselves. */
const HELPER = /^(mmproj|mtp|dflash|dspark|imatrix)/i
/** Models for pictures and videos, and what they need. */
const NOT_FOR_TEXT = 'media'
const DEPTH = 4

async function filesIn(folder: string, depth = DEPTH): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory())
        return depth > 0 && entry.name !== NOT_FOR_TEXT ? await filesIn(full, depth - 1) : []
      return /\.gguf$/i.test(entry.name) ? [full] : []
    }),
  )
  return found.flat()
}

const HEAD_BYTES = 1024 ** 2
const GUESSING = '.nextn_predict_layers'
/** A whole number of four bytes, as model files write it. */
const WHOLE_NUMBER = 4
/** Read from the start of the file, where a model describes itself. */
async function guessesAhead(file: string): Promise<boolean> {
  const handle = await open(file)
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0)
    const at = buffer.subarray(0, bytesRead).indexOf(GUESSING)
    const value = at + GUESSING.length
    if (at < 0 || value + 8 > bytesRead) return false
    return buffer.readUInt32LE(value) === WHOLE_NUMBER && buffer.readUInt32LE(value + 4) > 0
  } finally {
    await handle.close()
  }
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
      const isGuessingAhead = await guessesAhead(file)
      return {
        ...{ id: path.basename(start, '.gguf'), path: file, files: parts.toSorted() },
        ...{ bytes, isGuessingAhead },
      }
    }),
  )
  const known = new Map(models.flatMap((model) => (model ? [[model.id, model] as const] : [])))
  return [...known.values()].toSorted((left, right) => left.bytes - right.bytes)
}
