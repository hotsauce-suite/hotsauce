#!/usr/bin/env node
// Refreshes test-durations.json, which balances CI's test shards (shard.ts), from Vitest JSON
// reports: `pnpm exec vitest run --project <name> --reporter=json --outputFile=<report.json>`, then
// `node scripts/vitest/update-durations.mjs <report.json>...`. Files missing from the reports keep
// their old time; files that no longer exist are dropped. CI times run about 1.3x local ones, which
// doesn't matter: only the ratios between files place them.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const out = path.join(here, 'test-durations.json')
const reports = process.argv.slice(2)
if (reports.length === 0) {
  console.error('usage: node scripts/vitest/update-durations.mjs <vitest-json-report>...')
  process.exit(1)
}
const files = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')).files ?? {}) : {}
for (const report of reports) {
  for (const r of JSON.parse(readFileSync(report, 'utf8')).testResults ?? []) {
    const rel = path.relative(root, r.name).split(path.sep).join('/')
    files[rel] = Math.round((r.endTime - r.startTime) / 100) / 10
  }
}
const kept = Object.fromEntries(
  Object.entries(files)
    .filter(([f]) => existsSync(path.join(root, f)))
    .sort(([a], [b]) => (a < b ? -1 : 1)),
)
writeFileSync(
  out,
  `${JSON.stringify({ about: 'Seconds per test file, to balance CI shards. Refresh with scripts/vitest/update-durations.mjs.', files: kept }, null, 2)}\n`,
)
console.log(`${Object.keys(kept).length} files in ${path.relative(root, out)}`)
