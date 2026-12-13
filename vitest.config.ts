import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/** Teste pentru logica pură (prețuri, ediții, AWB, factură): `pnpm test`. */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
