import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { getBase58Encoder } from '@solana/kit'

const WORD = /(?<![\w+/=-])[1-9A-HJ-NP-Za-km-z]{80,90}(?![\w+/=-])/g
const isSolanaKey = (text: string) => getBase58Encoder().encode(text).length === 64
const LONG_LIST = /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*,?\s*\]/g

/** What must never be in the code, by name. Add a line for every new service the app signs in to. */
const KINDS: { kind: string; pattern: RegExp; isReal?: (found: string) => boolean }[] = [
  { kind: 'a Solana private key', pattern: WORD, isReal: isSolanaKey },
  { kind: 'a Solana private key as numbers', pattern: LONG_LIST },
  { kind: 'an Ethereum private key', pattern: /\b0x[0-9a-fA-F]{64}\b/g },
  { kind: 'a private key file', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'an Anthropic key', pattern: /\bsk-ant-[\w-]{20,}/g },
  { kind: 'an OpenAI key', pattern: /\bsk-(?!ant-)(?:proj-|svcacct-)?[\w-]{32,}/g },
  { kind: 'an xAI key', pattern: /\bxai-[\w-]{20,}/g },
  { kind: 'a Cursor key', pattern: /\b(?:crsr|key)_[0-9a-f]{40,}/g },
  { kind: 'a Google key', pattern: /\bAIza[\w-]{35}/g },
  { kind: 'a GitHub token', pattern: /\b(?:gh[oprsu]_\w{30,}|github_pat_\w{30,})/g },
  { kind: 'an Amazon key', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'a sign-in token', pattern: /\beyJ[\w-]{15,}\.eyJ[\w-]{15,}\.[\w-]{10,}/g },
  {
    kind: 'an address with a password in it',
    pattern: /\b[a-z+]+:\/\/[^\s:/@'"`$]+:[^\s/@'"`$]+@/g,
  },
  {
    kind: 'a written-out password or key',
    pattern:
      /(?:password|passwd|secret|private_?key|api_?key|access_?token)["']?\s*[:=]\s*(["'`])(?=[^"'`]*\d)(?=[^"'`]*[a-z])[^"'`\s$]{12,}\1/gi,
  },
]

/** Files that hold secrets, records or sign-ins, or that would run on GitHub. */
const PRIVATE_FILES = [
  /(^|\/)\.env(?!\.example$)(\..*)?$/,
  /\.local\.json$/,
  /\.(pem|key|p12|pfx|db|db-wal|db-shm|sqlite|dump)$/,
  /(^|\/)(id_rsa|id_ed25519|credentials|secrets|keypair|wallet|auth)[^/]*(\.json)?$/i,
  /(^|\/)\.npmrc$/,
  /^data\//,
  /^trading-desk-/,
  /^\.github\/workflows\//,
]
const CODE = /\.(ts|tsx|js|mjs)$/
export const isPrivateFile = (path: string) =>
  !CODE.test(path) && PRIVATE_FILES.some((pattern) => pattern.test(path))

/** The kinds of secrets in a text. The secret itself is never returned, so it cannot be printed. */
export const secretsIn = (text: string): string[] =>
  KINDS.filter(({ pattern, isReal }) =>
    [...text.matchAll(pattern)].some(([found]) => isReal?.(found) ?? true),
  ).map(({ kind }) => kind)

const git = (folder: string, ...args: string[]) =>
  execFileSync('git', args, { cwd: folder, encoding: 'utf8', maxBuffer: 2 ** 30 })
const LOCK_FILE = 'package-lock.json'
const MOST_BYTES = 5_000_000

/** Every file git has, or would add. Ignored files are never opened. */
export function problemsInFiles(folder = '.'): string[] {
  const listed = git(folder, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')
  const paths = [...new Set(listed.split('\0').filter(Boolean))]
  return paths.flatMap((path) => {
    if (isPrivateFile(path)) return [`${path} must not be in git.`]
    const file = `${folder}/${path}`
    const size = statSync(file, { throwIfNoEntry: false })?.size
    if (path === LOCK_FILE || size === undefined || size > MOST_BYTES) return []
    return readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        secretsIn(line).map((kind) => `${path}:${index + 1} holds ${kind}.`),
      )
  })
}

/** Every line and file name these commits add, also when a later commit takes it out again. */
export function problemsInCommits(range: string[], folder = '.'): string[] {
  const log = git(
    folder,
    'log',
    '-p',
    '--no-color',
    '--no-ext-diff',
    '-m',
    '--format=commit %h',
    ...range,
  )
  const at = { commit: '', path: '' }
  const problems = log.split('\n').flatMap((line) => {
    if (line.startsWith('commit ')) at.commit = line.slice('commit '.length)
    const path =
      /^\+\+\+ b\/(.*?)\t?$/.exec(line)?.[1] ??
      /^Binary files .* and b\/(.*) differ$/.exec(line)?.[1]
    if (path) {
      at.path = path
      return isPrivateFile(path) ? [`${at.commit} adds ${path}, which must not be in git.`] : []
    }
    if (!line.startsWith('+') || at.path === LOCK_FILE) return []
    return secretsIn(line).map((kind) => `${at.commit} adds ${kind} in ${at.path}.`)
  })
  return [...new Set(problems)]
}

const NOTHING = /^0+$/
/** What git tells a pre-push hook: one line for each branch or tag, with its newest commit. */
export const rangesToPush = (lines: string): string[] =>
  lines.split('\n').flatMap((line) => {
    const newest = line.split(' ')[1]
    return newest && !NOTHING.test(newest) ? [newest] : []
  })

if (import.meta.main) {
  const isPush = process.argv.includes('--push')
  const pushed = isPush ? rangesToPush(readFileSync(0, 'utf8')) : []
  // Only commits GitHub does not have yet. The first push checks the whole history.
  const problems = isPush
    ? pushed.length
      ? problemsInCommits([...pushed, '--not', '--remotes'])
      : []
    : problemsInFiles()
  for (const problem of problems) console.error(problem)
  if (problems.length) {
    console.error(
      '\nStopped, so no secret can reach GitHub. If a real key was ever in a commit, replace it.',
    )
    process.exitCode = 1
  } else console.info(isPush ? 'No secrets in what is pushed.' : 'No secrets in the code.')
}
