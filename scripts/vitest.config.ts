import { defineConfig } from 'vitest/config'

// Tests for the repository's own tooling (CI shard balancing).
export default defineConfig({
  test: { name: 'scripts', environment: 'node', include: ['vitest/**/*.test.ts'] },
})
