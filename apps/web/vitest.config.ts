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
    // Measuring coverage (CI, pushes to main) slows jsdom enough to push busy tests past 5 s.
    testTimeout: process.env.VITEST_COVERAGE ? 15_000 : 5_000,
  },
})
