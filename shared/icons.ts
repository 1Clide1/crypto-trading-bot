/**
 * Only pictures that Jupiter keeps itself. One on a coin maker's own site would tell that person
 * who looks at the coin, and could be swapped at any time.
 */
export function trustedIcon(address: string | null): string | null {
  if (!address || !URL.canParse(address)) return null
  const { protocol, hostname, username, port } = new URL(address)
  const isJupiter = hostname === 'jup.ag' || hostname.endsWith('.jup.ag')
  return protocol === 'https:' && isJupiter && !username && !port ? address : null
}
