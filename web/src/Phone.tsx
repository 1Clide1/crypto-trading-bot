import { useCallback, useEffect, useState } from 'react'
import { encode } from 'uqr'
import type { PhoneState } from '../../shared/phone.ts'
import { Button, Problem, get, post, useAction } from './lib.tsx'

/** Always dark on white, because many cameras cannot read a code the other way round. */
export function QrCode({ text }: { text: string }) {
  const { size, data } = encode(text, { ecc: 'M', border: 4 })
  const dots = data.flatMap((row, y) =>
    row.flatMap((isDark, x) => (isDark ? [`M${x} ${y}h1v1h-1z`] : [])),
  )
  return (
    <svg
      role="img"
      aria-label="QR code that opens the desk on your phone"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="w-full max-w-72 rounded-xl"
    >
      <path fill="#fff" d={`M0 0h${size}v${size}H0z`} />
      <path fill="#000" d={dots.join('')} />
    </svg>
  )
}

const LOOK_EVERY_MS = 3_000
/** Lets a phone on the same Wi-Fi look at the desk. */
export function Phone() {
  const { error, busy, run } = useAction()
  const [phone, setPhone] = useState<PhoneState | null>(null)
  const look = useCallback(() => get<PhoneState>('phone').then(setPhone, () => setPhone(null)), [])
  useEffect(() => {
    void look()
    const timer = setInterval(() => void look(), LOOK_EVERY_MS)
    return () => clearInterval(timer)
  }, [look])
  const isOpen = phone !== null && (phone.link !== null || phone.problem !== null)
  const flip = () => void run(() => post(isOpen ? 'phone/close' : 'phone/open').then(look))
  return (
    <div className="space-y-5">
      <section>
        <h2 className="text-xl font-semibold">Watch the desk on your phone</h2>
        <p className="max-w-prose text-soft">
          Your phone has to be on the same Wi-Fi as this computer. It can look at everything on the
          main screen and in Analytics, but it cannot buy, sell or change anything.
        </p>
      </section>
      <label className="flex min-h-10 cursor-pointer items-center gap-3 font-medium">
        <input
          id="phone-view"
          type="checkbox"
          role="switch"
          className="switch"
          checked={isOpen}
          disabled={busy || phone === null}
          onChange={flip}
        />
        Let a phone watch
      </label>
      <Problem>{error ?? phone?.problem}</Problem>
      {phone?.link && (
        <div className="flex flex-wrap items-start gap-6">
          <QrCode text={phone.link} />
          <div className="min-w-0 flex-1 basis-64 space-y-3">
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>Open the camera of your phone and point it at the code.</li>
              <li>Tap the link that appears.</li>
            </ol>
            <p role="status" className={phone.watching ? 'text-up' : 'text-soft'}>
              {phone.watching === 0
                ? 'No phone is watching yet.'
                : phone.watching === 1
                  ? '1 phone is watching.'
                  : `${phone.watching} phones are watching.`}
            </p>
            <p className="text-soft">
              The page does not open? Windows may have asked whether Node.js may use your network.
              Allow it for private networks only.
            </p>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await post('phone/close')
                  await post('phone/open')
                  await look()
                })
              }
            >
              New code, and cut off every phone
            </Button>
          </div>
        </div>
      )}
      <p className="max-w-prose text-[13px] text-soft">
        Use this only on your own Wi-Fi, and do not share the code: whoever scans it can watch too.
        Followed wallets, your real wallet, folders and sign-ins are never sent to a phone. It is
        off each time the app starts.
      </p>
    </div>
  )
}
