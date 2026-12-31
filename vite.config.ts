import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { breakRule } from './tests/properties/broken.ts'

const here = (folder: string) => fileURLToPath(new URL(folder, import.meta.url))

export default defineConfig({
  root: here('web'),
  plugins: [react(), tailwindcss(), ...(process.env['BREAK'] ? [breakRule()] : [])],
  build: { outDir: here('dist'), emptyOutDir: true },
  test: {
    root: here('.'),
    include: ['tests/**/*.test.ts'],
    // A saved copy would belong to another broken rule.
    ...(process.env['BREAK'] ? { fsModuleCache: false } : {}),
  },
} as never)
