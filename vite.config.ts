import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  root: here('web'),
  plugins: [react(), tailwindcss()],
  build: { outDir: here('dist'), emptyOutDir: true },
  test: { root: here('.'), include: ['tests/**/*.test.ts'] },
} as never)
