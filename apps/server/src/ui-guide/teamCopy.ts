// The team space's copy of the UI guide (docs/PLAN-ui-guide.md G14): docs/hotsauce-ui-guide.md,
// written by Hotsauce on start-up when this release's guide differs from the one it last wrote, so
// members can search and read it like any doc. The file ends with a mark naming the guide it holds:
// edits there stay until a release with a different guide replaces them, and a restart, or an older
// release during a rollback, leaves a guide it has already written alone.

import { createHash } from 'node:crypto'
import { HotsauceError } from '../errors.js'
import { formatCommitMessage } from '../git/message.js'
import type { Author } from '../git/types.js'
import { TEAM_COPY_PATH, teamCopy } from './index.js'

export interface TeamCopyDeps {
  git: {
    readFile(space: string, path: string): Promise<{ content: string; blobOid: string }>
    commit(
      space: string,
      args: {
        changes: { path: string; content: string }[]
        author: Author
        message: string
        unchanged?: { path: string; blobOid: string | null }
      },
    ): Promise<{ status: string }>
  }
  syncer: { afterHeadChanged(space: string): Promise<void> }
  committer: Author
  product: string
  team: string
}

/** Writes the copy if it's missing or differs. Returns what it did. */
export async function writeTeamCopy(
  deps: TeamCopyDeps,
): Promise<'written' | 'unchanged' | 'conflict'> {
  const body = teamCopy(deps.product)
  const mark = guideMark(body)
  const content = `${body}\n${mark}\n`
  let current: { content: string; blobOid: string } | null = null
  try {
    current = await deps.git.readFile(deps.team, TEAM_COPY_PATH)
  } catch (err) {
    if (!(err instanceof HotsauceError && err.code === 'not_found')) throw err
  }
  if (current?.content.includes(mark)) return 'unchanged'
  let result: { status: string }
  try {
    result = await deps.git.commit(deps.team, {
      changes: [{ path: TEAM_COPY_PATH, content }],
      author: deps.committer,
      message: formatCommitMessage({
        app: 'docs',
        verb: current ? 'update' : 'create',
        title: `How to use ${deps.product || 'Hotsauce'}`,
      }),
      // Someone saving the page at this very moment wins; the next start tries again.
      unchanged: { path: TEAM_COPY_PATH, blobOid: current?.blobOid ?? null },
    })
  } catch (err) {
    if (err instanceof HotsauceError && err.code === 'conflict') return 'conflict'
    throw err
  }
  if (result.status === 'conflict') return 'conflict'
  await deps.syncer.afterHeadChanged(deps.team)
  return 'written'
}

/** The mark at the end of the team copy: which guide it holds. */
export function guideMark(body: string): string {
  const hash = createHash('sha256').update(body).digest('hex').slice(0, 16)
  return `<!-- hotsauce-ui-guide ${hash} -->`
}
