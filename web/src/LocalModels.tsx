import { JOBS } from '../../shared/exams.ts'
import type { ExamJob } from '../../shared/exams.ts'
import { useState } from 'react'
import type { FoundModel, LocalModel, ModelDownload } from '../../shared/localModels.ts'
import type { DeskSnapshot, Settings } from '../../shared/types.ts'
import { ModelIcon } from './ModelIcon.tsx'
import { Button, Problem, get, post, useAction } from './lib.tsx'

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`
const VERDICT = {
  testing: { name: 'Being tested', look: '' },
  useful: { name: 'Useful', look: 'text-up' },
  refused: { name: 'Not good enough', look: 'text-down' },
}

function Progress({ download }: { download: ModelDownload }) {
  const { run } = useAction()
  const { name, state, receivedBytes, totalBytes, error } = download
  const share = totalBytes ? (receivedBytes / totalBytes) * 100 : 0
  if (state === 'done') return <p className="mt-2 text-up">{name} is downloaded and checked.</p>
  if (state !== 'running')
    return (
      <p className="mt-2 text-soft">
        {name}: {state === 'cancelled' ? 'cancelled' : error}
      </p>
    )
  return (
    <div className="mt-2 max-w-xl">
      <p>
        {name}: {gb(receivedBytes)} of {gb(totalBytes)}
      </p>
      <div
        role="progressbar"
        aria-valuenow={Math.round(share)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="my-1 h-2.5 overflow-hidden rounded-sm bg-well"
      >
        <div className="h-full bg-violet" style={{ width: `${share}%` }} />
      </div>
      <Button onClick={() => void run(() => post('local/cancel'))}>Cancel</Button>
    </div>
  )
}

/** Moving and deleting. Both ask once more, because other programs may use the same file. */
function Manage({ model: { id, bytes, isOwn } }: { model: LocalModel }) {
  const { error, busy, run } = useAction()
  const [doing, setDoing] = useState<'move' | 'delete' | null>(null)
  const [folder, setFolder] = useState('')
  const warning = isOwn
    ? ''
    : ' It is not in the folder of this app, so other programs lose it too.'
  if (!doing)
    return (
      <span className="flex gap-1">
        <Button onClick={() => setDoing('move')}>Move</Button>
        <Button onClick={() => setDoing('delete')}>Delete</Button>
      </span>
    )
  const act = () =>
    void run(async () => {
      await (doing === 'move' ? post('local/move', { id, folder }) : post('local/delete', { id }))
      setDoing(null)
    })
  return (
    <div className="w-full rounded-2xl bg-well p-3">
      {doing === 'move' ? (
        <label className="block">
          Move it to this folder, for example on another drive.{warning}
          <input
            id={`move-${id}`}
            value={folder}
            placeholder="D:\\Local models"
            onChange={(event) => setFolder(event.target.value)}
            className="mt-1 block min-h-10 w-full max-w-xl rounded-xl bg-panel px-3"
          />
        </label>
      ) : (
        <p>
          Delete {id}? It goes into the recycle bin, and frees {gb(bytes)} once you empty it.
          {warning}
        </p>
      )}
      <div className="mt-2 flex gap-2">
        <Button look="main" disabled={busy || (doing === 'move' && !folder.trim())} onClick={act}>
          {busy ? 'Working' : doing === 'move' ? 'Move it' : 'Delete it'}
        </Button>
        <Button disabled={busy} onClick={() => setDoing(null)}>
          Keep it
        </Button>
      </div>
      <Problem>{error}</Problem>
    </div>
  )
}

function Row({
  model,
  isChosen,
  isLoaded,
  isBest,
  onChoose,
}: {
  model: LocalModel
  isChosen: boolean
  isLoaded: boolean
  isBest: boolean
  onChoose: () => void
}) {
  const { id, bytes, canRun, seats, verdict, why, drive, exam } = model
  const canChoose = canRun && verdict !== 'refused'
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line py-2">
      <label className={`flex flex-1 items-center gap-3 ${canChoose ? 'cursor-pointer' : ''}`}>
        <input
          id={`local-${id}`}
          type="radio"
          name="local-model"
          className="size-5 shrink-0 accent-violet"
          checked={isChosen}
          disabled={!canChoose}
          onChange={onChoose}
        />
        <ModelIcon model={id} />
        <span className={canChoose ? '' : 'text-soft'}>
          <b>{id}</b> {isLoaded && <span className="text-up">loaded</span>}{' '}
          {isBest && (
            <b className="rounded-full bg-mint px-2 text-[13px] text-on-fill">Recommended</b>
          )}
          <span className="block text-[13px] text-soft">
            {gb(bytes)} on {drive},{' '}
            {canRun
              ? seats > 1
                ? `up to ${seats} agents at once`
                : 'one agent, which does everything'
              : 'too large for this computer'}
          </span>
          {exam && (
            <span className="block text-[13px] text-soft">
              Passed {exam.taken - exam.failed.length} of {JOBS.length} jobs of an agent,{' '}
              {Math.round(exam.rightPct)}% right, {(exam.usualMs / 1000).toFixed(1)} s an answer
              {exam.failed.length > 0 &&
                `. Not yet: ${exam.failed.map((job) => JOB[job]).join(', ')}`}
            </span>
          )}
        </span>
      </label>
      <span className="text-right">
        <b className={VERDICT[verdict].look}>{VERDICT[verdict].name}</b>
        <span className="block text-[13px] text-soft">{why}</span>
      </span>
      <Manage model={model} />
    </li>
  )
}

const JOB: Record<ExamJob, string> = {
  ...{ judge: 'judging coins', check: 'checking for tricks', pick: 'picking coins' },
  ...{ strategy: 'choosing a strategy', feed: 'running the feed', screen: 'working the screen' },
  ideas: 'ideas for the loop',
}

function Place({
  label,
  hint,
  value,
  onSave,
}: {
  label: string
  hint: string
  value: string
  onSave: (value: string) => void
}) {
  const [text, setText] = useState(value)
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(text.trim())
      }}
    >
      <label className="min-w-64 flex-1">
        <span className="font-medium">{label}</span>
        <span className="block text-[13px] text-soft">{hint}</span>
        <input
          className="mt-1 min-h-10 w-full rounded-xl bg-well px-3"
          value={text}
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <Button disabled={text.trim() === value}>Save</Button>
    </form>
  )
}

function Search({ isBusy }: { isBusy: boolean }) {
  const { error, busy, run } = useAction()
  const [words, setWords] = useState('')
  const [found, setFound] = useState<FoundModel[] | null>(null)
  const search = () =>
    void run(async () => {
      setFound(await get<FoundModel[]>(`local/search?words=${encodeURIComponent(words)}`))
    })
  return (
    <div>
      <h4 className="font-semibold">Find more models</h4>
      <p className="max-w-prose text-[13px] text-soft">
        Searches Hugging Face for free models that fit on your graphics card. Every download is
        checked, and only kept when it arrived undamaged.
      </p>
      <form
        className="mt-2 flex max-w-xl gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          search()
        }}
      >
        <input
          aria-label="Search for models"
          placeholder="Such as finance, or qwen 9b"
          className="min-h-10 flex-1 rounded-xl bg-well px-3"
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
        <Button disabled={busy}>{busy ? 'Searching' : 'Search'}</Button>
      </form>
      <Problem>{error}</Problem>
      {found?.length === 0 && <p className="mt-2 text-soft">Nothing that fits. Try other words.</p>}
      <ul className="mt-2">
        {found?.map(({ repo, file, bytes, downloads, page, license }) => (
          <li key={repo} className="flex flex-wrap items-center gap-3 border-t border-line py-2">
            <span className="min-w-0 flex-1">
              <a href={page} target="_blank" rel="noreferrer" className="font-semibold underline">
                {repo}
              </a>
              <span className="block text-[13px] text-soft">
                {gb(bytes)}, {downloads.toLocaleString()} downloads, license {license ?? 'unknown'}
              </span>
            </span>
            <Button
              disabled={busy || isBusy}
              onClick={() => void run(() => post('local/download', { repo, file }))}
            >
              Download
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Models that run on this computer: choose, compare, find and download. */
export function LocalModels({ desk }: { desk: DeskSnapshot }) {
  const { error, run } = useAction()
  const { local, settings } = desk
  const save = (changes: Partial<Settings>) => void run(() => post('settings', changes))
  const isWorking = settings.providers.local && !local.problem
  return (
    <section data-guide="local" className="space-y-5">
      <div>
        <h3 className="text-lg font-semibold">Local AI, on this computer</h3>
        <p className={isWorking ? 'text-up' : 'text-soft'}>
          {!settings.providers.local
            ? 'Switched off. Turn it on above the trading screen.'
            : (local.problem ??
              (local.loading
                ? `Loading ${local.loading}.`
                : 'Ready. It works by itself and never asks for permission.'))}
        </p>
        <p className="mt-1 max-w-prose text-soft">
          Uses none of your Claude or Grok limit. It runs the screen and the feed, gives a second
          opinion, and does everything when no other model is on. A model that turns out not to be
          good enough can no longer be chosen.
        </p>
      </div>
      {local.best && (
        <p>
          Recommended: <b>{local.best.id}</b>, {local.best.why}.
        </p>
      )}
      <label className="flex cursor-pointer items-center gap-3">
        <input
          id="local-auto"
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.localModelAuto}
          onChange={(event) =>
            void run(() =>
              post('local/choose', { id: event.target.checked ? null : settings.localModel }),
            )
          }
        />
        <span>
          <b>Choose for me</b>
          <span className="block text-[13px] text-soft">
            Every model below is tested on the same questions. The one that does best works, and
            changes when another one has proven to be better.
          </span>
        </span>
      </label>
      <ul>
        {local.models.map((model) => (
          <Row
            key={model.id}
            model={model}
            isChosen={settings.localModel === model.id}
            isLoaded={local.loaded === model.id}
            isBest={local.best?.id === model.id}
            onChoose={() => void run(() => post('local/choose', { id: model.id }))}
          />
        ))}
      </ul>
      {!local.models.length && <p className="text-soft">No models were found yet.</p>}
      <Problem>{error}</Problem>
      <p className="text-soft">
        New models are saved in the folder <b>local models</b> of this app.
      </p>
      {[...settings.localFolders, ''].slice(0, 5).map((known) => (
        <Place
          key={`folder ${known}`}
          label={known ? 'Folder with models' : 'Another folder with models you already have'}
          hint="The app changes nothing in it unless you move or delete a model above. Empty it to stop looking there."
          value={known}
          onSave={(folder) =>
            save({
              localFolders: [
                ...new Set([
                  ...settings.localFolders.map((other) => (other === known ? folder : other)),
                  folder,
                ]),
              ].filter(Boolean),
            })
          }
        />
      ))}
      <Place
        key={`engine ${settings.localEngine}`}
        label="Program that runs them"
        hint="The full path of llama-server.exe, from llama.cpp or an app that uses it."
        value={settings.localEngine}
        onSave={(localEngine) => save({ localEngine })}
      />
      <Search isBusy={local.download?.state === 'running'} />
      {local.download && <Progress download={local.download} />}
    </section>
  )
}
