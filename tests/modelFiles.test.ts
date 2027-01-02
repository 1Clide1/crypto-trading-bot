import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { LocalEngine } from '../server/local/engine.ts'
import { moveFiles } from '../server/local/files.ts'
import { Locals } from '../server/local/locals.ts'

const root = mkdtempSync(join(tmpdir(), 'desk-files-'))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
const model = (name: string) => {
  const from = join(root, name)
  mkdirSync(from)
  const files = ['1', '2'].map((part) => join(from, `Big-0000${part}-of-00002.gguf`))
  for (const file of files) writeFileSync(file, `part of ${file}`)
  return { from, files }
}

describe('moving a model', () => {
  it('takes all its parts to the new folder', async () => {
    const { from, files } = model('whole')
    const to = join(root, 'new', 'place')
    await moveFiles(files, to)
    expect(readdirSync(from)).toEqual([])
    expect(readdirSync(to)).toHaveLength(2)
  })
  it('never writes over a model, and then moves nothing', async () => {
    const { from, files } = model('first')
    const to = join(root, 'taken')
    mkdirSync(to)
    writeFileSync(join(to, 'Big-00002-of-00002.gguf'), 'another one')
    await expect(moveFiles(files, to)).rejects.toThrow('already has a model')
    expect(readdirSync(from)).toHaveLength(2)
    expect(readFileSync(join(to, 'Big-00002-of-00002.gguf'), 'utf8')).toBe('another one')
  })
  it('refuses a folder that is not a whole path', async () => {
    const { from, files } = model('vague')
    await expect(moveFiles(files, 'somewhere')).rejects.toThrow('whole path')
    expect(readdirSync(from)).toHaveLength(2)
  })
})

describe('a model that is in use', () => {
  const setup = (loaded: string | null) => {
    const steps: string[] = []
    const engine = new LocalEngine()
    engine.loaded = loaded
    vi.spyOn(engine, 'stop').mockImplementation(async () => {
      steps.push('let go')
      engine.loaded = null
    })
    const locals = new Locals({
      ...{ engine, scores: () => [], onChange: () => {}, hasRam: () => true },
      settings: () => ({
        ...{ localEngine: 'x', localFolders: [], localModel: 'big', localModelAuto: false },
        providers: { claude: true, grok: true, openai: false, gemini: false, local: true },
      }),
      card: () => Promise.resolve(null),
      files: () =>
        Promise.resolve([
          {
            ...{
              id: 'big',
              path: 'C:\\models\\1.gguf',
              bytes: 1,
              isGuessingAhead: false,
              isMixture: false,
            },
            files: ['C:\\models\\1.gguf', 'C:\\models\\2.gguf'],
          },
        ]),
      recycle: async (files) => void steps.push(`recycled ${files.length}`),
      move: async (files, folder) => void steps.push(`moved ${files.length} to ${folder}`),
    })
    return { steps, engine, locals }
  }
  it('is let go of before it is deleted or moved, with all its parts', async () => {
    const { steps, engine, locals } = setup('big')
    await locals.look()
    await locals.remove('big')
    engine.loaded = 'big'
    await locals.move('big', 'D:\\Models')
    expect(steps).toEqual(['let go', 'recycled 2', 'let go', 'moved 2 to D:\\Models'])
  })
  it('stays loaded when another one is deleted, and an unknown one is refused', async () => {
    const { steps, locals } = setup('other')
    await locals.look()
    await locals.remove('big')
    expect(steps).toEqual(['recycled 2'])
    await expect(locals.remove('..\\..\\private')).rejects.toThrow('not on this computer')
  })
  it('says when a model belongs to another program as well', async () => {
    const { locals } = setup(null)
    await locals.look()
    expect(locals.state.models[0]).toMatchObject({ drive: 'C:', isOwn: false })
  })
})
