import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserInfo } from '../../shared/types.ts'

const run = promisify(execFile)
const FIREFOX = /^(firefox|floorp|zen|librewolf|waterfox)(-bin)?(\.exe)?$/i
const CHROMIUM =
  /^(chrome|google chrome|google-chrome(-stable)?|chromium(-browser)?|msedge|microsoft edge|microsoft-edge(-stable)?|brave|brave browser|brave-browser|vivaldi|opera)(\.exe)?$/i

const UNIX = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Firefox.app/Contents/MacOS/firefox',
  '/Applications/Floorp.app/Contents/MacOS/floorp',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/microsoft-edge',
  '/usr/bin/brave-browser',
  '/usr/bin/firefox',
  '/usr/bin/floorp',
]
const TITLE: Record<string, string> = {
  msedge: 'Microsoft Edge',
  chrome: 'Google Chrome',
  brave: 'Brave',
  floorp: 'Floorp',
  firefox: 'Firefox',
  zen: 'Zen',
  librewolf: 'LibreWolf',
  waterfox: 'Waterfox',
  vivaldi: 'Vivaldi',
  opera: 'Opera',
}

export function toBrowser(path: string): BrowserInfo | null {
  const file = basename(path.replaceAll('\\', '/'))
  const engine = FIREFOX.test(file) ? 'firefox' : CHROMIUM.test(file) ? 'chromium' : null
  if (!engine) return null
  const key = file.replace(/\.exe$/i, '').toLowerCase()
  return {
    id: key.replaceAll(' ', '-'),
    name: TITLE[key] ?? file.replace(/\.exe$/i, ''),
    engine,
    path,
  }
}

/** The list of browsers Windows itself keeps. */
async function windowsPaths(): Promise<string[]> {
  const found = await Promise.all(
    ['HKLM', 'HKCU'].map((hive) =>
      run('reg', ['query', `${hive}\\SOFTWARE\\Clients\\StartMenuInternet`, '/s', '/ve'], {
        windowsHide: true,
        timeout: 5000,
      }).then(
        (result) => result.stdout,
        () => '',
      ),
    ),
  )
  return [...found.join('\n').matchAll(/REG_SZ\s+"?([A-Z]:\\[^"\r\n]+?\.exe)"?/gi)].map(
    (match) => match[1]!,
  )
}

/** Browsers installed on this machine. */
export async function detectBrowsers(): Promise<BrowserInfo[]> {
  const paths = process.platform === 'win32' ? await windowsPaths() : UNIX
  const list = new Map<string, BrowserInfo>()
  for (const path of paths) {
    const browser = existsSync(path) ? toBrowser(path) : null
    if (browser && !list.has(browser.id)) list.set(browser.id, browser)
  }
  return [...list.values()]
}
