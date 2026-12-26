import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    name: 'web',
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    restoreMocks: true,
    // A test that renders the whole app takes about 1 s here and up to 5 s on a busy 4-core CI
    // runner (more with coverage on), where Vitest's 5 s default failed a different test each run.
    // The limit only catches hangs; no test checks speed through it.
    testTimeout: process.env.CI || process.env.VITEST_COVERAGE ? 15_000 : 5_000,
  },
})
