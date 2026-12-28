import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GitStore, runGit } from '../../src/git/index.js'
import { LocalHost } from '../../src/hosts/index.js'
import {
  ALICE,
  catFile,
  HOTSAUCE,
  makeTempDir,
  OutsideEditor,
  refOid,
  removeDir,
} from '../helpers/git.js'

// A save made while the host is unreachable must leave nothing behind: callers (autosave, create)
// read the error as "nothing saved" and retry, so a commit kept in the clone would be applied
// twice. Pushing before fetching must keep that contract (`host_error`, as when the fetch failed).

const MAIN = 'refs/heads/main'
let root: string
let host: LocalHost

beforeEach(async () => {
  root = await makeTempDir('hotsauce-save-outage-')
  host = new LocalHost({ dir: join(root, 'remotes') })
})
afterEach(async () => {
  await removeDir(root)
})

async function seed(files: Record<string, string>) {
  const store = new GitStore({ dataDir: join(root, 'data'), committer: HOTSAUCE })
  const { cloneUrl } = await host.ensureRepo('team')
  const outside = await OutsideEditor.clone(cloneUrl, join(root, 'outside'))
  await outside.push(files, 'seed')
  await store.ensureClone('team', cloneUrl)
  const remote = host.repoPath('team')
  return {
    store,
    remote,
    down: () => rename(remote, `${remote}.away`),
    up: () => rename(`${remote}.away`, remote),
  }
}

const edit = (content: string, base: string) => ({
  changes: [{ path: 'docs/a.md', content }],
  author: ALICE,
  message: 'docs: edit "a"',
  base: { path: 'docs/a.md', blobOid: base },
})

describe('a save while the host is down', () => {
  it('fails with host_error, keeps nothing, and the retry saves cleanly', async () => {
    const { store, remote, down, up } = await seed({ 'docs/a.md': 'title\nline one\nline two\n' })
    const head = await store.headOid('team')
    const base = (await store.readFile('team', 'docs/a.md')).blobOid
    await down()
    await expect(
      store.commit('team', edit('title\nline one EDIT\nline two\n', base)),
    ).rejects.toMatchObject({ code: 'host_error' })
    expect(await store.headOid('team')).toBe(head)
    // The editor kept typing; its base is unchanged since nothing saved.
    await expect(
      store.commit('team', edit('title\nline one EDITED MORE\nline two\n', base)),
    ).rejects.toMatchObject({ code: 'host_error' })
    await up()
    const retry = await store.commit('team', edit('title\nline one EDITED MORE\nline two\n', base))
    expect(retry.status).toBe('committed')
    expect(await store.listConflicts('team')).toEqual([])
    expect(await catFile(remote, MAIN, 'docs/a.md')).toBe('title\nline one EDITED MORE\nline two\n')
    expect((await runGit(remote, ['log', '--format=%s', 'main'])).trim().split('\n')).toEqual([
      'docs: edit "a"',
      'seed',
    ])
  })

  it('leaves nothing for a sync to push, and the retry after it saves cleanly', async () => {
    const { store, remote, down, up } = await seed({ 'docs/a.md': 'title\nline one\nline two\n' })
    const base = (await store.readFile('team', 'docs/a.md')).blobOid
    const seedOid = await refOid(remote, MAIN)
    await down()
    await expect(
      store.commit('team', edit('title\nline one EDIT\nline two\n', base)),
    ).rejects.toMatchObject({ code: 'host_error' })
    await up()
    expect(await store.sync('team')).toMatchObject({ changed: false })
    expect(await refOid(remote, MAIN)).toBe(seedOid)
    const retry = await store.commit('team', edit('title\nline one EDITED MORE\nline two\n', base))
    expect(retry.status).toBe('committed')
    expect(await store.listConflicts('team')).toEqual([])
    expect(await catFile(remote, MAIN, 'docs/a.md')).toBe('title\nline one EDITED MORE\nline two\n')
  })

  it('a create retried after the outage makes exactly one file', async () => {
    const { store, remote, down, up } = await seed({ 'docs/a.md': 'a\n' })
    const create = () =>
      store.commit('team', {
        changes: [{ path: 'docs/new.md', content: 'hello\n' }],
        author: ALICE,
        message: 'create',
        createOnly: 'rename',
      })
    await down()
    await expect(create()).rejects.toMatchObject({ code: 'host_error' })
    await up()
    expect(await create()).toMatchObject({ status: 'committed', paths: ['docs/new.md'] })
    const ls = await runGit(remote, ['ls-tree', '--name-only', 'main', 'docs/'])
    expect(ls.trim().split('\n')).toEqual(['docs/a.md', 'docs/new.md'])
  })
})
