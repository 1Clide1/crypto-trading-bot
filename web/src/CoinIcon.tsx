import { useState } from 'react'
import { trustedIcon } from '../../shared/icons.ts'

/** The coin's own picture. Without one, or when it does not load, the first letter of its name. */
export function CoinIcon({
  icon,
  symbol,
  className = 'size-9',
}: {
  icon: string | null | undefined
  symbol: string
  className?: string
}) {
  const [broken, setBroken] = useState<string | null>(null)
  const source = trustedIcon(icon ?? null)
  const look = `${className} shrink-0 rounded-full bg-well`
  return source && source !== broken ? (
    <img
      src={source}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className={`${look} object-cover`}
      onError={() => setBroken(source)}
    />
  ) : (
    <span aria-hidden="true" className={`${look} inline-grid place-items-center font-bold`}>
      {symbol
        .replace(/[^\p{L}\p{N}]/gu, '')
        .slice(0, 1)
        .toUpperCase() || '?'}
    </span>
  )
}
