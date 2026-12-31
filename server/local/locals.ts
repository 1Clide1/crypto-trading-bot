import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Ask, Reply } from '../agents/judges.ts'
import { autoChoice, bestLocal, judgeLocal } from '../../shared/localModels.ts'
import type { FoundModel, LocalModel, LocalState } from '../../shared/localModels.ts'
import type { Settings, TrialScore } from '../../shared/types.ts'
import { hasPassed, markOf, mayDo } from '../../shared/exams.ts'
import type { ExamJob, ExamResult } from '../../shared/exams.ts'
import {
  LocalEngine,
  ROOM_BYTES,
  SHARED_CARD_BYTES,
  canShare,
  fitsCard,
  readCard,
  seatsFor,
} from './engine.ts'
import type { Card } from './engine.ts'
import { moveFiles, recycle } from './files.ts'
import { Downloads, lookUpFile, searchHub } from './hub.ts'
import { hasRamFor } from './cost.ts'
import { findLocalModels } from './library.ts'
import type { LocalFile } from './library.ts'

const LOOK_AGAIN_MS = 30_000
const GIB = 1024 ** 3
/** Where this app puts what it downloads. The folders of other apps are only read. */
export const OWN_FOLDER = path.resolve('local models')

const isInside = (file: string, folder: string) =>
  !path.relative(folder, file).startsWith('..') && !path.isAbsolute(path.relative(folder, file))

type LocalSettings = Pick<
  Settings,
  'localEngine' | 'localFolders' | 'localModel' | 'localModelAuto' | 'providers'
>
interface LocalDeps {
  settings: () => LocalSettings
  scores: () => TrialScore[]
  /** What each model reached in the jobs of an agent. */
  exams?: () => ExamResult[]
  onChange: () => void
  /** Called when the app itself changes the model that works. */
  choose?: (id: string | null) => void
  engine?: LocalEngine
  card?: () => Promise<Card | null>
  /** Whether there is enough RAM next to everything else that runs. */
  hasRam?: () => boolean
  files?: (folders: string[]) => Promise<LocalFile[]>
  recycle?: (files: string[]) => Promise<void>
  move?: (files: string[], folder: string) => Promise<void>
}

/** The AI models on this computer: which there are, which may be used, and the one that is loaded. */
export class Locals {
  downloads = new Downloads()
  #deps: LocalDeps
  #engine: LocalEngine
  #files: LocalFile[] = []
  #card: Card | null = null
  #lookedAt = 0
  /** Which other model is compared next, so each gets its turn. */
  #turn = 0
  constructor(deps: LocalDeps) {
    this.#deps = deps
    this.#engine = deps.engine ?? new LocalEngine()
  }

  #canRun = (file: Pick<LocalFile, 'bytes' | 'isMixture'>) =>
    fitsCard(file.bytes, this.#card) || canShare(file, this.#card)
  /** As many as fit, unless the exam showed that it cannot do several jobs at the same time. */
  #seatsOf(id: string, bytes: number): number {
    const most = this.#card ? seatsFor(bytes, this.#card) : 1
    const several = (this.#deps.exams?.() ?? []).filter(
      ({ model, together }) => model === id && together > 1,
    )
    return several.length && !several.every(hasPassed) && this.#canDoAlone(id) ? 1 : most
  }
  /** It does better one job at a time, so that several at once are the problem. */
  #canDoAlone = (id: string) =>
    (this.#deps.exams?.() ?? []).some((own) => own.model === id && own.together === 1)
  /** False when the chosen model failed the exam for this job. Not examined yet counts as able. */
  mayDo(job: ExamJob): boolean {
    const { localModel } = this.#deps.settings()
    return localModel === null || mayDo(this.#deps.exams?.() ?? [], localModel, job) !== false
  }
  get #models(): LocalModel[] {
    const scores = this.#deps.scores()
    const exams = this.#deps.exams?.() ?? []
    const examOf = (id: string) => {
      const exam = markOf(exams, id)
      return exam ? { exam } : {}
    }
    return this.#files.map(({ id, bytes, isMixture, path: file }) => ({
      ...examOf(id),
      ...{ id, bytes, canRun: this.#canRun({ bytes, isMixture }) },
      ...{ seats: this.#seatsOf(id, bytes) },
      ...judgeLocal(scores.find(({ model }) => model === id)),
      ...{ drive: path.parse(file).root.slice(0, 2), isOwn: isInside(file, OWN_FOLDER) },
    }))
  }
  get state(): LocalState {
    const models = this.#models
    return {
      ...{ problem: this.#problem(), models, download: this.downloads.status },
      ...{ cost: this.#engine.cost, best: bestLocal(models, this.#deps.scores()) },
      ...{ loaded: this.#engine.loaded, loading: this.#engine.loading },
    }
  }

  /** Why the chosen model cannot work now, or null when it can. */
  #problem(): string | null {
    const { localEngine, localModel } = this.#deps.settings()
    if (!localEngine) return 'Choose the program that runs the models first.'
    if (!existsSync(localEngine)) return 'The program that runs the models is not there any more.'
    if (!localModel) return 'No local model is chosen.'
    const model = this.#models.find(({ id }) => id === localModel)
    if (!model) return `${localModel} is not on this computer any more.`
    if (model.verdict === 'refused') return `${localModel} is not good enough: ${model.why}.`
    if (!this.#card) return 'No graphics card was found.'
    if (!model.canRun) return `${localModel} is too large for this computer.`
    if (this.#engine.loaded || this.#engine.loading) return null
    if (!(this.#deps.hasRam ?? hasRamFor)())
      return 'Too little RAM is free. The model waits, so that nothing else gets slow.'
    const freeGb = this.#card.freeBytes / GIB
    const onCard = fitsCard(model.bytes, this.#card) ? model.bytes : SHARED_CARD_BYTES
    const neededGb = (onCard + ROOM_BYTES) / GIB
    return freeGb >= neededGb
      ? null
      : `Another program uses the graphics card. ${localModel} needs ${neededGb.toFixed(1)} GB, and ${freeGb.toFixed(1)} GB is free.`
  }

  /** Looks at the folders and the graphics card. Called often, and only looks now and then. */
  async look(isForced = false): Promise<void> {
    // Switched off: the graphics card belongs to other programs again, at once.
    if (!this.#deps.settings().providers.local && this.#engine.loaded) await this.#engine.stop()
    if (!isForced && Date.now() - this.#lookedAt < LOOK_AGAIN_MS) return
    this.#lookedAt = Date.now()
    const { localFolders } = this.#deps.settings()
    const read = this.#deps.files ?? findLocalModels
    this.#files = await read([OWN_FOLDER, ...localFolders])
    this.#card = await (this.#deps.card ?? readCard)()
    const { localModel, localModelAuto } = this.#deps.settings()
    if (localModelAuto && this.#files.length) {
      const choice = autoChoice(this.#models, this.#deps.scores(), localModel)
      if (choice !== localModel) this.#deps.choose?.(choice)
    }
    await this.#engine.rest()
    await this.#engine.measure()
    this.#deps.onChange()
  }
  async isReady(): Promise<{ ok: boolean; error: string | null }> {
    await this.look()
    const problem = this.#problem()
    return { ok: problem === null, error: problem }
  }

  /** How many agents the chosen model can be at the same time. */
  get seats(): number {
    const { localModel } = this.#deps.settings()
    return this.#models.find(({ id }) => id === localModel)?.seats ?? 1
  }
  /**
   * Which others may take turns with the chosen one. Loading a model that is larger than the card
   * takes half a minute and most of the RAM, so it is never swapped in or out for a comparison.
   */
  get #others(): string[] {
    const { localModel } = this.#deps.settings()
    const isOnCard = ({ bytes }: LocalModel) => fitsCard(bytes, this.#card)
    const own = this.#models.find(({ id }) => id === localModel)
    if (own && !isOnCard(own)) return []
    return this.#models
      .filter((model) => isOnCard(model) && model.verdict !== 'refused' && model.id !== localModel)
      .map(({ id }) => id)
  }
  /** The models that are compared this time: another one first, and the chosen one last, so it stays. */
  get rivals(): string[] {
    const { localModel } = this.#deps.settings()
    const others = this.#others
    const other = others[this.#turn++ % Math.max(1, others.length)]
    return [...(other ? [other] : []), ...(localModel ? [localModel] : [])]
  }

  async ask(request: Ask): Promise<Reply> {
    const file = this.#files.find(({ id }) => id === request.model)
    const model = this.#models.find(({ id }) => id === request.model)
    if (!file || !model) throw new Error(`${request.model} is not on this computer.`)
    if (model.verdict === 'refused') throw new Error(`${model.id} may not be used: ${model.why}.`)
    const reply = this.#engine.ask(this.#deps.settings().localEngine, file, model.seats, request)
    this.#deps.onChange()
    return reply.finally(this.#deps.onChange)
  }

  /** Every model that can still prove itself, with the chosen one last. */
  get candidates(): string[] {
    const { localModel } = this.#deps.settings()
    const own = this.#models.find(({ id }) => id === localModel)
    const isAble = own?.canRun && own.verdict !== 'refused'
    return [...this.#others, ...(isAble ? [own.id] : [])]
  }
  /** Loads the chosen model again after others had their turn. */
  async prepare(): Promise<void> {
    const { localEngine, localModel, providers } = this.#deps.settings()
    const file = this.#files.find(({ id }) => id === localModel)
    if (file && providers.local && this.#problem() === null)
      await this.#engine.prepare(localEngine, file, this.seats)
  }

  /** What may be chosen. Refused models stay in the list, with the reason, and cannot be. */
  check(id: string) {
    const model = this.#models.find((known) => known.id === id)
    if (!model) throw new Error('That model is not on this computer.')
    if (model.verdict === 'refused') throw new Error(`${id} may not be used: ${model.why}.`)
    if (!model.canRun) throw new Error(`${id} is too large for this computer.`)
  }
  async search(words: string): Promise<FoundModel[]> {
    await this.look()
    if (!this.#card)
      throw new Error('No graphics card was found, so no model would be quick enough.')
    const known = new Set(this.#files.map(({ id }) => id.toLowerCase()))
    const found = await searchHub(words, this.#card.totalBytes)
    return found.filter(
      ({ file }) => !known.has(path.posix.basename(file).slice(0, -'.gguf'.length).toLowerCase()),
    )
  }
  async download(repo: string, file: string): Promise<void> {
    if (this.downloads.isBusy) throw new Error('Another model is still being downloaded.')
    const found = await lookUpFile(repo, file)
    if (!fitsCard(found.bytes, this.#card))
      throw new Error('That model is too large for the graphics card.')
    void this.downloads.start(found, OWN_FOLDER).then(() => this.look(true))
  }
  /** A model that is being used is let go of first. Only the user's own click gets here. */
  async #release(id: string): Promise<string[]> {
    const file = this.#files.find((known) => known.id === id)
    if (!file) throw new Error('That model is not on this computer.')
    if (this.#engine.loading === id) throw new Error('It is just being loaded. Try again soon.')
    if (this.#engine.loaded === id) await this.#engine.stop()
    return file.files
  }
  /** Into the recycle bin, so it can be put back. */
  async remove(id: string): Promise<void> {
    await (this.#deps.recycle ?? recycle)(await this.#release(id))
    await this.look(true)
  }
  /** To another folder or drive. The folder has to be one the app looks at, which the caller sees to. */
  async move(id: string, folder: string): Promise<void> {
    await (this.#deps.move ?? moveFiles)(await this.#release(id), folder)
  }
  stop(): Promise<void> {
    this.downloads.cancel()
    return this.#engine.stop()
  }
}
