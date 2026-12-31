import { useEffect, useState } from 'react'
import { nameOfLaunchpad } from '../../shared/launchpads.ts'
import { WALLET_RULES } from '../../shared/wallets.ts'
import type { WalletRow, WalletStatus } from '../../shared/wallets.ts'
import type { DeskSnapshot } from '../../shared/types.ts'
import { Button, Problem, get, post, signed, useAction, when } from './lib.tsx'

const STATUS: Record<WalletStatus, { name: string; look: string }> = {
  on: { name: 'Counts', look: 'bg-mint text-on-fill' },
  candidate: { name: 'Being checked', look: 'bg-well' },
  off: { name: 'Off', look: 'bg-well text-soft' },
  dropped: { name: 'Left out', look: 'bg-well text-soft' },
}
const PROFIT: Record<WalletRow['profit']['verdict'], { name: string; look: string }> = {
  confirmed: { name: 'Makes money, confirmed', look: 'text-up' },
  unknown: { name: 'Not proven yet', look: 'text-soft' },
  losing: { name: 'Loses money', look: 'text-down' },
}
const ORDER: WalletStatus[] = ['on', 'candidate', 'off', 'dropped']
const REFRESH_MS = 15_000
interface Answer {
  rows: WalletRow[]
  waiting: number
  problem: string | null
}

const isRow = (value: unknown): value is Answer =>
  typeof value === 'object' && value !== null && 'rows' in value && Array.isArray(value.rows)

function Row({ row, onChange }: { row: WalletRow; onChange: () => void }) {
  const { error, busy, run } = useAction()
  const { address, label, status, note, trades30d, split, lastTradeAt, graded, up } = row
  const { profit, sources } = row
  const isOff = status === 'off' || status === 'dropped'
  const parts = Object.entries(split).toSorted(([, left], [, right]) => right - left)
  return (
    <li className="grid items-center gap-x-4 gap-y-1 border-t border-line py-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.5fr)_minmax(0,1fr)_auto]">
      <span className="min-w-0">
        <b className="block truncate">{label}</b>
        <span className="text-[13px] text-soft">
          {address.slice(0, 4)}…{address.slice(-4)}, from{' '}
          {sources.map((source) => (source === 'user' ? 'your list' : source)).join(' and ')}
        </span>
      </span>
      <span>
        <b className={`rounded-full px-2 text-[13px] ${STATUS[status].look}`}>
          {STATUS[status].name}
        </b>
        <span className="block text-[13px] text-soft">{note}</span>
        <span className={`block text-[13px] ${PROFIT[profit.verdict].look}`}>
          {PROFIT[profit.verdict].name}
          {profit.coins > 0 &&
            `: ${signed(profit.netUsd)} on ${profit.coins} coins, ${profit.won} won${profit.forgotten ? `, ${profit.forgotten} never sold` : ''}`}
        </span>
      </span>
      <span className="text-[13px]">
        {trades30d} trades{lastTradeAt === null ? '' : `, last ${when(lastTradeAt)}`}
        <span className="block text-soft">
          {parts
            .slice(0, 3)
            .map(([id, pct]) => `${id === 'unknown' ? 'other' : nameOfLaunchpad(id)} ${pct}%`)
            .join(', ')}
        </span>
        <span className="block text-soft">
          {graded < WALLET_RULES.enoughGraded
            ? `${graded} of ${WALLET_RULES.enoughGraded} results known`
            : `${Math.round((up / graded) * 100)}% of ${graded} coins gained 10% first`}
        </span>
      </span>
      <Button
        disabled={busy}
        onClick={() =>
          void run(() => post('wallets/switch', { address, isOn: isOff })).then(onChange)
        }
      >
        {isOff ? 'Follow' : 'Stop following'}
      </Button>
      <Problem>{error}</Problem>
    </li>
  )
}

/** Wallets of well-known traders: who counts, what they trade, and whether following them would pay. */
export function Wallets({ desk }: { desk: DeskSnapshot }) {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [list, setList] = useState('')
  const [turn, setTurn] = useState(0)
  const [channels, setChannels] = useState(desk.settings.walletChannels.join(', '))
  const { error, busy, run } = useAction()
  const again = () => setTurn((before) => before + 1)
  useEffect(() => {
    const read = () =>
      void get('wallets').then(
        (value) => {
          if (isRow(value)) setAnswer(value)
        },
        () => {},
      )
    read()
    const timer = setInterval(read, REFRESH_MS)
    return () => clearInterval(timer)
  }, [turn])
  const rows = answer?.rows ?? []
  return (
    <section className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold">Tracked wallets</h3>
        <p className="max-w-prose text-soft">
          Coins these traders buy come into the feed and move up a little, when they pass every
          safety check. It is a clue, never a reason to buy by itself: well-known traders can sell
          to the people who follow them. Only trades the wallet signed and paid for count, not coins
          that strangers send. Somebody with several wallets counts once.
        </p>
        <p className="mt-2 max-w-prose text-soft">
          To read the trades, the app asks a public Solana server about these addresses. The names
          stay on this computer. Older trades are valued at today's price of SOL.
        </p>
        <p className="mt-2 max-w-prose text-soft">
          Whether somebody makes money is worked out here from their own trades on Solana, never
          from what a list or a channel says. Confirmed means at least 20 finished coins, half of
          them won and a profit in total. Coins that were never sold count as lost.
        </p>
        <p className="mt-1">
          <b>{rows.filter(({ profit }) => profit.verdict === 'confirmed').length}</b> confirmed to
          make money. <b>{rows.filter(({ status }) => status === 'on').length}</b> count now, of{' '}
          {rows.length}.
          {answer?.waiting
            ? ` ${answer.waiting.toLocaleString()} transactions still have to be read.`
            : ''}
        </p>
        <Problem>{answer?.problem}</Problem>
      </div>
      <details>
        <summary className="cursor-pointer font-semibold">Add wallets</summary>
        <label className="mt-2 block text-soft">
          Paste the export of a wallet tracker, or lines with an address and a name. The list stays
          on this computer.
          <textarea
            id="wallet-list"
            rows={5}
            value={list}
            onChange={(event) => setList(event.target.value)}
            className="mt-1 block w-full rounded-xl bg-well p-3 text-ink"
          />
        </label>
        <Button
          look="main"
          className="mt-2"
          disabled={busy || !list.trim()}
          onClick={() =>
            void run(() => post('wallets/add', { list })).then(() => {
              setList('')
              again()
            })
          }
        >
          Add them
        </Button>
        <Problem>{error}</Problem>
      </details>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const names = channels
            .split(/[\s,]+/)
            .map((name) => name.replace(/^.*t\.me\/(?:s\/)?/, ''))
          void run(() => post('settings', { walletChannels: names.filter(Boolean) }))
        }}
      >
        <label className="min-w-64 flex-1 text-soft">
          Public Telegram channels that name traders. Empty: none is read.
          <input
            id="wallet-channels"
            value={channels}
            onChange={(event) => setChannels(event.target.value)}
            className="mt-1 block min-h-10 w-full rounded-xl bg-well px-3 text-ink"
          />
        </label>
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </form>
      <ul>
        {ORDER.flatMap((status) =>
          rows
            .filter((row) => row.status === status)
            .toSorted(
              (left, right) =>
                Number(right.profit.verdict === 'confirmed') -
                  Number(left.profit.verdict === 'confirmed') || right.trades30d - left.trades30d,
            )
            .map((row) => <Row key={row.address} row={row} onChange={again} />),
        )}
      </ul>
    </section>
  )
}
