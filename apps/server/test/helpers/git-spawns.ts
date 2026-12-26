import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

/**
 * Runs `fn` with a `git` shim first on PATH that logs every call, and returns the calls it made
 * (one line of arguments each). Git drops inherited GIT_* variables, so the shim logs to a fixed
 * path written into it. Each git process costs 60–90 ms on a small machine
 * (docs/learnings/performance.md), so tests count them.
 */
export async function countGitSpawns<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; calls: string[] }> {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const dir = await mkdtemp(join(tmpdir(), 'hotsauce-git-shim-'))
  const log = join(dir, 'calls.log')
  await writeFile(log, '')
  const shim = join(dir, 'git')
  await writeFile(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${realGit}' "$@"\n`)
  await chmod(shim, 0o755)
  const path = process.env.PATH
  process.env.PATH = `${dir}${delimiter}${path ?? ''}`
  try {
    const result = await fn()
    const calls = (await readFile(log, 'utf8')).split('\n').filter((line) => line !== '')
    return { result, calls }
  } finally {
    process.env.PATH = path
    await rm(dir, { recursive: true, force: true })
  }
}
