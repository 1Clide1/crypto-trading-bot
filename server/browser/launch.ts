import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'
import type { Browser } from 'puppeteer-core'
import type { BrowserInfo } from '../../shared/types.ts'

/** Wide enough for Axiom's desktop layout, and the shape of the in-app view. */
const WINDOW = { width: 1560, height: 1000 }

/** Skips first-run pages, and brings a session back when the same profile is opened again. */
const FIREFOX_PREFS = {
  'browser.startup.page': 3,
  'browser.aboutwelcome.enabled': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
}

export interface PlainWindow {
  /** Resolves when the user closes the window. */
  closed: Promise<void>
  /** Closes it for them, when they cancel or the app stops. */
  stop: () => void
}

/**
 * Opens an ordinary window without remote control. Google and others refuse sign-ins in a
 * remote-controlled one, so the user signs in here and the agents get the window afterwards.
 */
export async function openPlainWindow(
  { engine, path }: BrowserInfo,
  profile: string,
  url: string,
): Promise<PlainWindow> {
  if (engine === 'firefox') {
    const prefs = Object.entries(FIREFOX_PREFS).map(
      ([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`,
    )
    await writeFile(join(profile, 'user.js'), prefs.join('\n'))
  }
  const args =
    engine === 'firefox'
      ? ['-no-remote', '-wait-for-browser', '-profile', profile, url]
      : [
          `--user-data-dir=${profile}`,
          '--no-first-run',
          '--no-default-browser-check',
          `--window-size=${WINDOW.width},${WINDOW.height}`,
          url,
        ]
  const child = spawn(path, args, { stdio: 'ignore' })
  const closed = new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', () => resolve())
  })
  return { closed, stop: () => stopTree(child) }
}

function stopTree({ pid }: ChildProcess) {
  if (pid === undefined) return
  if (process.platform === 'win32')
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined)
  else process.kill(pid)
}

/** Opens the same profile again, this time under the app's control. */
export function openControlledWindow(
  { engine, path }: BrowserInfo,
  profile: string,
): Promise<Browser> {
  const isFirefox = engine === 'firefox'
  return puppeteer.launch({
    browser: isFirefox ? 'firefox' : 'chrome',
    executablePath: path,
    headless: false,
    args: isFirefox
      ? [`--width=${WINDOW.width}`, `--height=${WINDOW.height}`]
      : [`--window-size=${WINDOW.width},${WINDOW.height}`],
    ...(isFirefox ? { extraPrefsFirefox: FIREFOX_PREFS } : {}),
    userDataDir: profile,
    defaultViewport: null,
    timeout: 45_000,
  })
}
