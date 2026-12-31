import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it } from 'vitest'
import { noHiddenAny } from '../tools/noHiddenAny.ts'

/** The project's own settings, with the rule as this test loads it. */
const eslint = new ESLint({
  overrideConfig: {
    plugins: { tested: { rules: { any: noHiddenAny as never } } },
    rules: { 'tested/any': 'error' },
  },
})
const RULES = [
  'tested/any',
  '@typescript-eslint/no-explicit-any',
  '@typescript-eslint/ban-ts-comment',
]
/** Judged as if it were in this file, so the project's own TypeScript settings apply. */
async function problemsIn(code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: 'server/engine/risk.ts' })
  return result!.messages.flatMap(({ ruleId }) =>
    ruleId && RULES.includes(ruleId) ? [ruleId] : [],
  )
}
beforeAll(() => problemsIn('export {}'), 60_000)

describe('every variable has a real type', () => {
  it.each([
    ['written', 'export const value: any = 1'],
    ['from JSON.parse', `export const value = JSON.parse('1')`],
    ['taken out of an object', `export const { value } = JSON.parse('{}')`],
    ['taken out of a list', `export const [value] = JSON.parse('[]')`],
    ['in a list', `export const values = [JSON.parse('1')]`],
    ['in a map', `export const values = new Map([['one', JSON.parse('1')]])`],
    ['in a promise', `export const value = Promise.resolve(JSON.parse('1'))`],
    ['in a parameter', 'export const read = (value: any) => String(value)'],
    ['nobody wrote it', 'export const read = (value) => String(value)'],
    ['hidden from TypeScript', '// @ts-ignore\nexport const value: number = "one"'],
    ['expected as an error', '// @ts-expect-error: a reason\nexport const value: number = "one"'],
  ])('refuses any: %s', async (_name, code) => {
    expect(await problemsIn(code)).not.toEqual([])
  })
  it.each([
    ['a type TypeScript works out', 'export const values = [1, 2].map((value) => value * 2)'],
    ['a type that is written', 'export const read = (value: string): number => value.length'],
    ['unknown, checked', `export const value: unknown = JSON.parse('1')`],
    [
      'a list from outside',
      'export const listOf = (raw: unknown) => (Array.isArray(raw) ? raw : [])',
    ],
  ])('accepts %s', async (_name, code) => {
    expect(await problemsIn(code)).toEqual([])
  })
  it('is not switched off anywhere', () => {
    const files = execFileSync('git', ['ls-files', '*.ts', '*.tsx', '*.js'], { encoding: 'utf8' })
    const around = files
      .split('\n')
      .filter((file) => file && file !== 'tests/types.test.ts')
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) =>
            /eslint-disable(?:-next-line|-line)?\s*(?:\*\/|--|$)|eslint-disable.*(?:any|unsafe)/.test(
              line,
            ),
          )
          .map((line) => `${file}: ${line.trim()}`),
      )
    expect(around).toEqual([])
  })
})
