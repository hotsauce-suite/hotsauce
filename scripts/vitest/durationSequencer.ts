import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TestSpecification } from 'vitest/node'
import { BaseSequencer } from 'vitest/node'
import { assignShards } from './shard'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')

function loadDurations(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(path.join(here, 'test-durations.json'), 'utf8')).files ?? {}
  } catch (error) {
    console.warn(`test-durations.json unreadable, shards split by file count: ${error}`)
    return {}
  }
}

// --shard=i/n by measured time instead of by path hash (shard.ts). Ordering within a run is
// Vitest's own.
export class DurationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard
    if (!shard) return files
    const key = (spec: TestSpecification) =>
      path.relative(root, spec.moduleId).split(path.sep).join('/')
    const byKey = new Map<string, TestSpecification[]>()
    for (const spec of files) byKey.set(key(spec), [...(byKey.get(key(spec)) ?? []), spec])
    const mine =
      assignShards([...byKey.keys()], loadDurations(), shard.count)[shard.index - 1] ?? []
    return mine.flatMap((k) => byKey.get(k) ?? [])
  }
}
