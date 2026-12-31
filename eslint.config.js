import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import hooks from 'eslint-plugin-react-hooks'
import { defineConfig, globalIgnores } from 'eslint/config'
import ts from 'typescript-eslint'
import { noHiddenAny } from './tools/noHiddenAny.ts'

export default defineConfig(
  globalIgnores(['dist/', 'data/', 'local models/', 'node_modules/', 'coverage/']),
  js.configs.recommended,
  ts.configs.strictTypeChecked,
  {
    files: ['**/*.{ts,tsx,js}'],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['eslint.config.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { desk: { rules: { 'no-hidden-any': noHiddenAny } } },
    rules: {
      // Project rule: values are never reassigned.
      'no-var': 'error',
      'prefer-const': 'error',
      'no-restricted-syntax': [
        'error',
        { selector: "VariableDeclaration[kind='let']", message: 'Use const.' },
      ],
      // Every variable has a real type: not a written any, not a silent one, and no way around it.
      '@typescript-eslint/no-explicit-any': 'error',
      'desk/no-hidden-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // Names should explain themselves.
      'id-length': ['error', { min: 2, properties: 'never', exceptions: ['_', 'x', 'y'] }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['error', { allow: ['warn', 'error', 'info'] }],
      // Numbers read well inside text; everything else must still be converted on purpose.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // Settled with explicit checks at the edges; `!` marks lookups that cannot miss.
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-confusing-void-expression': 'off',
    },
  },
  {
    // Every record goes through the store, so none is saved unchecked.
    files: ['server/**/*.ts', 'web/**/*.{ts,tsx}', 'shared/**/*.ts'],
    ignores: ['server/store.ts', 'server/db/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['pg', 'kysely', 'node:sqlite'].map((name) => ({
            name,
            message: 'Use server/store.ts.',
          })),
        },
      ],
    },
  },
  { files: ['web/**/*.tsx'], extends: [hooks.configs.flat.recommended] },
  { files: ['tests/**'], rules: { '@typescript-eslint/require-await': 'off' } },
  {
    // Command-line tools print their results.
    files: ['server/engine/backtest.ts', 'server/engine/research.ts'],
    rules: { 'no-console': 'off' },
  },
  prettier,
)
