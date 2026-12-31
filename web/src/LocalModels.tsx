import { useState } from 'react'
import type { FoundModel, LocalModel, ModelDownload } from '../../shared/localModels.ts'
import type { DeskSnapshot, Settings } from '../../shared/types.ts'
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
  const { id, bytes, fitsCard, seats, verdict, why } = model
  const canChoose = fitsCard && verdict !== 'refused'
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
        <span className={canChoose ? '' : 'text-soft'}>
          <b>{id}</b> {isLoaded && <span className="text-up">loaded</span>}{' '}
          {isBest && (
            <b className="rounded-full bg-mint px-2 text-[13px] text-on-fill">Recommended</b>
          )}
          <span className="block text-[13px] text-soft">
            {gb(bytes)},{' '}
            {fitsCard
              ? seats > 1
                ? `up to ${seats} agents at once`
                : 'one agent, which does everything'
              : 'too large for the graphics card'}
          </span>
        </span>
      </label>
      <span className="text-right">
        <b className={VERDICT[verdict].look}>{VERDICT[verdict].name}</b>
        <span className="block text-[13px] text-soft">{why}</span>
      </span>
    </li>
  )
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
    <section className="space-y-5">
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
          Costs nothing and uses none of your Claude or Grok limit. It runs the screen and the feed,
          gives a second opinion, and does everything when no other model is on. A model that turns
          out not to be good enough can no longer be chosen.
        </p>
      </div>
      {local.best && (
        <p>
          Recommended: <b>{local.best.id}</b>, {local.best.why}.
        </p>
      )}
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
      <Place
        key={`folder ${settings.localFolders.join()}`}
        label="Folder with models you already have"
        hint="Only read. Nothing in it is changed or moved."
        value={settings.localFolders[0] ?? ''}
        onSave={(folder) => save({ localFolders: folder ? [folder] : [] })}
      />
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
