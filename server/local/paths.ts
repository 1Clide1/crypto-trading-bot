import { existsSync } from 'node:fs'
import type { Settings } from '../../shared/types.ts'

type Paths = Pick<Settings, 'localEngine' | 'localFolders'>
/**
 * Why these places cannot be used, or null. Only what is new is looked at: when a drive is
 * unplugged, the old places are gone for a while, and limits and switches still have to be saved.
 */
export function whyNotPaths(
  before: Paths,
  after: Paths,
  isThere: (path: string) => boolean = existsSync,
): string | null {
  const { localEngine: engine, localFolders: folders } = after
  if (engine !== before.localEngine && engine !== '')
    if (!/llama-server(\.exe)?$/i.test(engine) || !isThere(engine))
      return 'That is not the llama-server program.'
  const fresh = folders.filter((folder) => !before.localFolders.includes(folder))
  return fresh.every(isThere) ? null : 'That folder is not there.'
}
