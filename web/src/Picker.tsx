import { useId, useRef } from 'react'
import type { ReactNode } from 'react'
import { Button } from './lib.tsx'

interface Option<Value extends string> {
  value: Value
  label: string
  icon?: ReactNode
}
/**
 * A choice from a list, in a window of its own in the middle of the screen. The menu of the browser
 * looks different on every computer, and can open outside of a small window.
 */
export function Picker<Value extends string>({
  title,
  value,
  options,
  onPick,
  disabled = false,
  className = '',
}: {
  title: string
  value: Value
  options: readonly Option<Value>[]
  onPick: (value: Value) => void
  disabled?: boolean
  className?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const chosen = options.find((option) => option.value === value)
  const close = () => dialog.current?.close()
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-label={`${title}: ${chosen?.label ?? 'nothing chosen'}`}
        disabled={disabled}
        className={`max-w-full justify-between ${className}`}
        onClick={() => dialog.current?.showModal()}
      >
        <span className="flex min-w-0 items-center gap-2">
          {chosen?.icon}
          <span className="truncate">{chosen?.label ?? 'Choose'}</span>
        </span>
        <span aria-hidden="true" className="text-soft">
          ▾
        </span>
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={heading}
        // React passes this on to a window behind it, which would then close as well.
        onClose={(event) => event.stopPropagation()}
        // The window itself is only hit outside of what it holds, so that is a click beside it.
        onClick={(event) => event.target === event.currentTarget && close()}
        className="glass-solid m-auto max-h-[min(80dvh,34rem)] w-[min(92vw,24rem)] rounded-2xl p-0 text-ink backdrop:bg-black/50 open:flex open:flex-col"
      >
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 id={heading} className="text-base font-semibold">
            {title}
          </h2>
          <Button onClick={close}>Close</Button>
        </header>
        <ul className="min-h-0 overflow-y-auto p-2">
          {options.map((option) => (
            <li key={option.value}>
              <button
                type="button"
                autoFocus={option.value === value}
                aria-pressed={option.value === value}
                className={`flex min-h-11 w-full items-center gap-3 px-3 text-left font-medium ${option.value === value ? 'bg-violet text-on-fill' : 'hover:bg-well'}`}
                onClick={() => {
                  close()
                  if (option.value !== value) onPick(option.value)
                }}
              >
                {option.icon}
                <span className="min-w-0 flex-1">{option.label}</span>
                {option.value === value && <span aria-hidden="true">✓</span>}
              </button>
            </li>
          ))}
        </ul>
      </dialog>
    </>
  )
}
