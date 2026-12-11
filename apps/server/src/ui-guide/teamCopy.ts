// The team space's copy of the UI guide (docs/PLAN-ui-guide.md G14): docs/hotsauce-ui-guide.md,
// written by Hotsauce on start-up when the guide in this release differs from it, so members can
// search and read it like any doc. Edits there are replaced by the next release that changes it.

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
  const content = teamCopy(deps.product)
  let current: { content: string; blobOid: string } | null = null
  try {
    current = await deps.git.readFile(deps.team, TEAM_COPY_PATH)
  } catch (err) {
    if (!(err instanceof HotsauceError && err.code === 'not_found')) throw err
  }
  if (current?.content === content) return 'unchanged'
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
