import { defineConfig } from 'vitest/config'
import { DurationSequencer } from './scripts/vitest/durationSequencer'

// Every package ships its own vitest.config.ts. The root scripts filter by these
// project names: format, server-unit, server-integration, web, site, scripts.
//
// A package with more than one project ships one config file per extra project
// (`vitest.integration.config.ts`), listed by the glob below. One config that
// declares `projects` itself would also work, but Vitest 5 then namespaces the
// children as "@hotsauce/server (server-unit)", which `--project server-unit`
// does not match.
export default defineConfig({
  test: {
    projects: [
      'packages/*',
      'apps/*',
      'apps/*/vitest.integration.config.ts',
      'site',
      'scripts/vitest.config.ts',
    ],
    // --shard=i/n splits by each file's measured time (scripts/vitest/shard.ts), so CI's shards
    // finish together.
    sequence: { sequencer: DurationSequencer },
    // Reported, not gated (ARCHITECTURE §5). Enable with --coverage.
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      reporter: ['text-summary', 'html', 'lcov'],
      include: ['**/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts'],
    },
  },
})
