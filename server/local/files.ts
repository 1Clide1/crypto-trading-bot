import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat, statfs } from 'node:fs/promises'
import path from 'node:path'

/** Stays free on the drive a model is moved to. */
const KEPT_FREE_BYTES = 10e9

/**
 * Puts files into the recycle bin of Windows. Windows deletes a file for good when it is larger than
 * the bin of its drive, or when the drive has none, so that is looked at first and then refused.
 */
const RECYCLE = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName Microsoft.VisualBasic
$paths = $env:DESK_RECYCLE | ConvertFrom-Json
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot(@($paths)[0]))
if ($drive.DriveType -ne 'Fixed') { throw 'NO_BIN' }
$needed = 0
foreach ($path in $paths) { $needed += (Get-Item -LiteralPath $path).Length }
$volume = (Get-Volume -DriveLetter $drive.Name[0]).UniqueId -replace '^.*Volume', '' -replace '\\\\', ''
$bin = Get-ItemProperty "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\$volume" -ErrorAction SilentlyContinue
if ($bin.NukeOnDelete -eq 1) { throw 'NO_BIN' }
$most = if ($bin.MaxCapacity) { $bin.MaxCapacity * 1MB } else { [Math]::Min($drive.TotalSize, 40GB) * 0.1 }
if ($needed -ge $most) { throw 'BIN_TOO_SMALL' }
foreach ($path in $paths) {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
}`

const WHY: [RegExp, string][] = [
  [
    /BIN_TOO_SMALL/,
    'This model is larger than the recycle bin of its drive, so Windows would delete it for good. Nothing was deleted. Make the bin larger in its properties, or move the model instead.',
  ],
  [
    /NO_BIN/,
    'This drive has no recycle bin, so the model would be gone for good. Nothing was deleted.',
  ],
  [/being used by another process/i, 'Another program uses this model. Close it first.'],
]

export function recycle(files: string[]): Promise<void> {
  if (process.platform !== 'win32')
    return Promise.reject(new Error('Deleting to the recycle bin works on Windows only.'))
  return new Promise((resolve, reject) =>
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', RECYCLE],
      {
        // In the environment, so no file name can become a part of the command.
        env: { ...process.env, DESK_RECYCLE: JSON.stringify(files) },
        windowsHide: true,
        timeout: 120_000,
      },
      (error, _out, problems) => {
        if (!error) return resolve()
        const known = WHY.find(([pattern]) => pattern.test(problems))?.[1]
        reject(new Error(known ?? 'Windows could not put the model into the recycle bin.'))
      },
    ),
  )
}

/** Copies first and removes the old files last, so a failure on the way loses nothing. */
async function moveAcross(from: string, to: string) {
  const part = `${to}.part`
  try {
    await copyFile(from, part)
    const [before, after] = await Promise.all([stat(from), stat(part)])
    if (before.size !== after.size) throw new Error('The copy is not complete.')
    await rename(part, to)
  } finally {
    await rm(part, { force: true })
  }
}

/** Moves every file of a model into a folder, also on another drive. Never writes over anything. */
export async function moveFiles(files: string[], folder: string): Promise<void> {
  if (!path.isAbsolute(folder))
    throw new Error('Write the whole path of the folder, such as D:\\Models.')
  if (!existsSync(path.parse(folder).root)) throw new Error('That drive is not there.')
  const targets = files.map((file) => ({ file, to: path.join(folder, path.basename(file)) }))
  if (targets.some(({ to }) => existsSync(to)))
    throw new Error('That folder already has a model with this name.')
  await mkdir(folder, { recursive: true })
  const isSameDrive =
    path.parse(folder).root.toLowerCase() === path.parse(files[0] ?? '').root.toLowerCase()
  if (isSameDrive) {
    for (const { file, to } of targets) await rename(file, to)
    return
  }
  const sizes = await Promise.all(files.map(async (file) => (await stat(file)).size))
  const { bavail, bsize } = await statfs(folder)
  if (sizes.reduce((total, size) => total + size, 0) + KEPT_FREE_BYTES > bavail * bsize)
    throw new Error('That drive has too little room.')
  for (const { file, to } of targets) await moveAcross(file, to)
  for (const file of files) await rm(file)
}
