import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { initialSpaceFiles, parseSpaceConfig } from '@hotsauce/format'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { type Config, loadConfig } from '../../src/config.js'
import { HotsauceError } from '../../src/errors.js'
import { runGit } from '../../src/git/index.js'
import { ForgejoHost } from '../../src/hosts/index.js'
import { SNIPPET_CLOSE, SNIPPET_OPEN } from '../../src/index/index.js'
import { createServices, type Services } from '../../src/services.js'
import { Syncer } from '../../src/sync/syncer.js'
import { makeTempDir, OutsideEditor, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const CAROL = 'carol@example.test' // an admin
const WEBHOOK_SECRET = 'test-webhook-secret'

let root: string
let config: Config
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-api-')
  config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    ADMIN_EMAILS: CAROL,
    WEBHOOK_SECRET,
    IDLE_COMMIT_MS: '1500',
  })
  services = createServices(config)
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
})

afterEach(async () => {
  services.index.close()
  await removeDir(root)
})

interface Options {
  as?: string
  json?: unknown
  body?: BodyInit
  headers?: Record<string, string>
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.as) headers['x-hearth-dev-user'] = opts.as
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  const body = opts.json !== undefined ? JSON.stringify(opts.json) : opts.body
  return app.request(url, { method, headers, ...(body !== undefined ? { body } : {}) })
}

/** Calls as `as` (default Alice) and returns the parsed JSON body, failing on an unexpected status. */
// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function json<T = any>(
  method: string,
  url: string,
  opts: Options = {},
  status = 200,
): Promise<T> {
  const res = await call(method, url, { as: ALICE, ...opts })
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(status)
  return (text ? JSON.parse(text) : null) as T
}

const url = (space: string, route: string, query: Record<string, string> = {}) =>
  `/api/spaces/${space}/${route}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`

async function outside(space: string): Promise<OutsideEditor> {
  const { cloneUrl } = await services.host.ensureRepo(space)
  return OutsideEditor.clone(cloneUrl, join(root, `outside-${space}-${Date.now()}`))
}

describe('health and identity', () => {
  it('reports health and the auth mode without a session', async () => {
    const res = await call('GET', '/api/health')
    expect(res.status).toBe(200)
    const health = await res.json()
    expect(health).toMatchObject({ ok: true, authMode: 'dev', setupRequired: false })
    // Its own address, as an origin: the Mac app follows an instance that moved (LEGACY_HOSTS).
    expect(health.publicUrl).toMatch(/^https?:\/\/[^/]+$/)
    // Whether Sign emails links: here neither RESEND_API_KEY nor MAIL_FROM is set.
    expect(health.features).toMatchObject({ email: false })
  })

  it('rejects requests without a session, and unknown API routes with JSON errors', async () => {
    const res = await call('GET', '/api/me')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: { code: 'unauthorized', message: expect.any(String) },
    })
    const missing = await json('GET', '/api/nope', {}, 404)
    expect(missing.error.code).toBe('not_found')
  })

  it('refuses request bodies over 12 MB with 413, and reads none before authenticating', async () => {
    const body = JSON.stringify({ path: 'docs/big.md', content: 'x'.repeat(12 * 1024 * 1024) })
    const headers = { 'content-type': 'application/json' }
    const anonymous = await call('PUT', url('team', 'file'), { body, headers })
    expect(anonymous.status).toBe(401)
    const res = await call('PUT', url('team', 'file'), { as: ALICE, body, headers })
    expect(res.status).toBe(413)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_request')
  })

  it('createOnly saves a new file but never overwrites one', async () => {
    const put = (content: string) =>
      call('PUT', url('team', 'file'), {
        as: ALICE,
        json: { path: 'docs/only-once.md', content, createOnly: true },
      })
    expect((await put('# First\n')).status).toBe(200)
    const again = await put('# Second\n')
    expect(again.status).toBe(409)
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('conflict')
    expect((await services.git.readFile('team', 'docs/only-once.md'))?.content).toContain('# First')
  })

  it('enforces the domain lock', async () => {
    const body = await json('GET', '/api/me', { as: 'visitor@example.com' }, 403)
    expect(body.error.code).toBe('domain_not_allowed')
  })

  it('me provisions the personal space, owned by email in its space.yaml', async () => {
    const me = await json('GET', '/api/me')
    expect(me).toEqual({
      principal: {
        userId: `dev:${ALICE}`,
        email: ALICE,
        name: 'Alice',
        handle: 'alice',
        isAdmin: false,
      },
      spaces: [
        { name: 'team', kind: 'team', label: 'Team' },
        { name: 'alice', kind: 'personal', label: 'Personal' },
      ],
      settings: {
        idleCommitMs: 1500,
        deviceCopies: true,
        seasonal: null,
        recapBannerDismissedYears: [],
      },
      // No profile photo yet (docs/PLAN-rail-account-menu.md, requirement 12).
      photo: null,
    })
    const config = await services.git.readFile('alice', '.hearth/space.yaml')
    expect(parseSpaceConfig(config.content)).toMatchObject({ kind: 'personal', owner: ALICE })
    const tree = await json('GET', url('alice', 'tree'))
    expect(tree.map((e: { path: string }) => e.path)).toContain('README.md')
  })

  it('remembers a dismissed Year in review banner per account', async () => {
    const dismissed = await json('POST', '/api/me/recap-banner/dismiss', { json: { year: 2026 } })
    expect(dismissed).toEqual({ dismissedYears: [2026] })
    // Repeating is idempotent and follows the member across requests, never another member.
    const again = await json('POST', '/api/me/recap-banner/dismiss', { json: { year: 2026 } })
    expect(again).toEqual({ dismissedYears: [2026] })
    const aliceMe = await json('GET', '/api/me')
    expect(aliceMe.settings.recapBannerDismissedYears).toEqual([2026])
    const bobMe = await json('GET', '/api/me', { as: BOB })
    expect(bobMe.settings.recapBannerDismissedYears).toEqual([])
    await json('POST', '/api/me/recap-banner/dismiss', { json: { year: 1999 } }, 400)
  })

  it('registers the push webhook on a personal space it provisions', async () => {
    const ensureWebhook = vi.spyOn(services.host, 'ensureWebhook')
    await json('GET', '/api/me')
    expect(ensureWebhook).toHaveBeenCalledWith(
      'alice',
      'http://localhost:3000/api/webhooks/git',
      WEBHOOK_SECRET,
    )
  })

  it('never shows one member another member’s personal space, admins included', async () => {
    await json('GET', '/api/me') // provisions alice
    for (const who of [BOB, CAROL]) {
      const body = await json('GET', url('alice', 'tree'), { as: who }, 403)
      expect(body.error.code).toBe('forbidden')
    }
    await json('GET', url('nobody', 'tree'), {}, 403)
  })
})

describe('personal space provisioning', () => {
  const TEAM = { name: 'team', kind: 'team', label: 'Team' }
  const hostDown = async (): Promise<never> => {
    throw new HotsauceError('host_error', 'Forgejo could not be reached')
  }

  it('leaves a member the team space when the host cannot provision theirs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      services.host.ensureRepo = hostDown
      expect((await json('GET', '/api/me')).spaces).toEqual([TEAM])
      await json('GET', url('team', 'tree'))
      await json('PUT', url('team', 'file'), { json: { path: 'docs/on.md', content: '# On\n' } })
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]?.[0]).toContain(`${ALICE} has team access only: host_error`)
    } finally {
      warn.mockRestore()
    }
  })

  it('boots and serves existing clones while the host is down', async () => {
    await json('GET', '/api/me') // provisions alice
    services.index.close()
    // A restart (main.ts provisions the team space first) with the host's API unreachable.
    services = createServices(config)
    services.host.ensureRepo = hostDown
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await services.spaces.ensureTeamSpace()
      app = createApp(services)
      expect((await json('GET', '/api/me')).spaces.map((s: { name: string }) => s.name)).toEqual([
        'team',
        'alice',
      ])
      await json('PUT', url('alice', 'file'), { json: { path: 'docs/a.md', content: '# A\n' } })
    } finally {
      warn.mockRestore()
    }
  })

  it('gives a member whose handle another member holds the team space only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await json('GET', '/api/me', { as: 'a.b@example.test' })
      const me = await json('GET', '/api/me', { as: 'a-b@example.test' })
      expect(me.principal.handle).toBe('a-b')
      expect(me.spaces).toEqual([TEAM])
      await json('GET', url('a-b', 'tree'), { as: 'a-b@example.test' }, 403)
      await json('GET', url('team', 'tree'), { as: 'a-b@example.test' })
    } finally {
      warn.mockRestore()
    }
  })

  it('honors the owner recorded in Git over whoever claims the handle first', async () => {
    // a.b@'s personal repo is on the host already (the index was lost, say), but not cloned here.
    const seed = initialSpaceFiles('a-b', { kind: 'personal', owner: 'a.b@example.test' })
    await (await outside('a-b')).push(Object.fromEntries(seed.map((f) => [f.path, f.content])))
    const claimant = {
      userId: 'dev:a-b@example.test',
      email: 'a-b@example.test',
      name: 'A-b',
      handle: 'a-b',
      isAdmin: false,
    }

    await expect(services.spaces.ensurePersonalSpace(claimant)).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(services.index.getSpace('a-b')).toMatchObject({
      kind: 'personal',
      ownerEmail: 'a.b@example.test',
    })

    const owner = await json('GET', '/api/me', { as: 'a.b@example.test' })
    expect(owner.spaces.map((s: { name: string }) => s.name)).toEqual(['team', 'a-b'])
    await json('GET', url('a-b', 'file', { path: 'README.md' }), { as: 'a.b@example.test' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await json('GET', url('a-b', 'tree'), { as: claimant.email }, 403)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('files', () => {
  it('lists the tree and reads a file with its blob', async () => {
    const tree = await json('GET', url('team', 'tree'))
    expect(tree[0]).toMatchObject({ type: 'dir' })
    expect(tree.map((e: { path: string }) => e.path)).toEqual(
      expect.arrayContaining(['.hearth', 'assets', 'docs', 'README.md']),
    )
    const file = await json('GET', url('team', 'file', { path: 'README.md' }))
    expect(file.content).toMatch(/^# team\n/)
    expect(file.blobOid).toMatch(/^[0-9a-f]{40}$/)
    // No HEAD: no client read it, and resolving it cost a git process on every open.
    expect(Object.keys(file).sort()).toEqual(['blobOid', 'content'])
    await json('GET', url('team', 'file', { path: 'docs/missing.md' }), {}, 404)
    const bad = await json('GET', url('team', 'file', { path: '../escape.md' }), {}, 400)
    expect(bad.error.code).toBe('bad_request')
  })

  it('PUT creates a doc with an id added, and returns the content the client must adopt', async () => {
    const sent = '# New doc\n\nHello.\n'
    const result = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/new.md', content: sent },
    })
    expect(result).toMatchObject({ status: 'committed', oid: expect.any(String) })
    expect(result.content).toMatch(/^---\nid: [0-9A-Z]{26}\n---\n# New doc\n\nHello\.\n$/)
    const file = await json('GET', url('team', 'file', { path: 'docs/new.md' }))
    expect(file.content).toBe(result.content)
    expect(file.blobOid).toBe(result.blobOid)

    const [commit] = await json('GET', url('team', 'history', { path: 'docs/new.md' }))
    expect(commit.message).toBe('docs: create "New doc"')
    expect(commit.author).toEqual({ name: 'Alice', email: ALICE })
  })

  it('PUT of an edit commits without echoing content, honoring message and label', async () => {
    const created = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/plan.md', content: '# Plan\n\nv1\n' },
    })
    const edited = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/plan.md', content: created.content.replace('v1', 'v2'), label: 'Board' },
    })
    expect(edited).toEqual({
      status: 'committed',
      oid: expect.any(String),
      blobOid: expect.any(String),
    })
    await json('PUT', url('team', 'file'), {
      json: {
        path: 'docs/plan.md',
        content: created.content.replace('v1', 'v3'),
        message: 'Tidy the plan',
      },
    })
    const history = await json('GET', url('team', 'history', { path: 'docs/plan.md' }))
    expect(history.map((c: { message: string; label?: string }) => [c.message, c.label])).toEqual([
      ['Tidy the plan', undefined],
      ['docs: edit "Plan"', 'Board'],
      ['docs: create "Plan"', undefined],
    ])
  })

  it('keeps the existing id when a save drops it, and rejects unpatchable frontmatter', async () => {
    const created = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/keep.md', content: '# Keep\n' },
    })
    const id = /id: (\w+)/.exec(created.content)?.[1]
    const resaved = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/keep.md', content: '# Keep\n\nNo frontmatter now.\n' },
    })
    expect(resaved.content).toBe(`---\nid: ${id}\n---\n# Keep\n\nNo frontmatter now.\n`)
    const bad = await json(
      'PUT',
      url('team', 'file'),
      { json: { path: 'docs/bad.md', content: '---\n{ title: x }\n---\n# Bad\n' } },
      400,
    )
    expect(bad.error.code).toBe('bad_request')
  })

  it('refuses to change the space’s ownership record', async () => {
    const body = await json(
      'PUT',
      url('team', 'file'),
      { json: { path: '.hearth/space.yaml', content: 'name: team\nschema: 1\nkind: team\n' } },
      403,
    )
    expect(body.error.code).toBe('forbidden')
    await json('DELETE', url('team', 'file'), { json: { path: '.hearth' } }, 403)
  })

  it('merges a stale save with an outside change, returning the merged content', async () => {
    const created = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/m.md', content: '# M\n\nAlpha: original\n\nmiddle\n\nOmega: original\n' },
    })
    const editor = await outside('team')
    const theirs = created.content.replace('Alpha: original', 'Alpha: outside')
    await editor.push({ 'docs/m.md': theirs })

    const result = await json('PUT', url('team', 'file'), {
      json: {
        path: 'docs/m.md',
        content: created.content.replace('Omega: original', 'Omega: mine'),
        baseBlobOid: created.blobOid,
      },
    })
    expect(result.status).toBe('merged')
    expect(result.content).toContain('Alpha: outside')
    expect(result.content).toContain('Omega: mine')
    expect((await json('GET', url('team', 'file', { path: 'docs/m.md' }))).content).toBe(
      result.content,
    )
  })

  it('a save reads the file at HEAD once under the lock, and HEAD once before pushing', async () => {
    const created = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/m.md', content: '# M\n\none\n' },
    })
    const { result, calls } = await countGitSpawns(() =>
      json('PUT', url('team', 'file'), {
        json: {
          path: 'docs/m.md',
          content: created.content.replace('one', 'two'),
          baseBlobOid: created.blobOid,
        },
      }),
    )
    expect(result.status).toBe('committed')
    const count = (prefix: string) => calls.filter((c) => c.startsWith(prefix)).length
    // Under the lock, one batch reads the file at HEAD for the base check, the merge, the markdown
    // guard and the work-tree write; one batch-check reads the new commit and blob after the push.
    // The other two batches are the save's read before the lock and the sync's indexing.
    expect(count('ls-tree')).toBe(0)
    expect(count('cat-file blob ')).toBe(0)
    expect(calls.filter((c) => c === 'cat-file --batch')).toHaveLength(3)
    expect(count('cat-file --batch-check')).toBe(1)
    // HEAD is read with origin/main in one rev-parse before the save (main was level: no fetch),
    // and once by the sync.
    expect(count('rev-parse HEAD^{commit} refs/remotes/origin/main^{commit}')).toBe(1)
    expect(count('rev-parse --verify --quiet HEAD^{commit}')).toBe(1)
    expect(count('fetch')).toBe(0)
    expect(calls).toHaveLength(10)
  })

  it('answers overlapping edits with 409, lists the conflict, and resolving clears it', async () => {
    const created = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/c.md', content: '# C\n\nAlpha: original\n' },
    })
    const editor = await outside('team')
    await editor.push({ 'docs/c.md': created.content.replace('original', 'theirs') })

    const mine = created.content.replace('original', 'mine')
    const conflict = await json(
      'PUT',
      url('team', 'file'),
      { json: { path: 'docs/c.md', content: mine, baseBlobOid: created.blobOid } },
      409,
    )
    expect(conflict).toMatchObject({
      status: 'conflict',
      conflictRef: expect.stringMatching(/^refs\/heads\/conflicts\//),
      ours: { content: mine },
      theirs: { content: expect.stringContaining('Alpha: theirs') },
    })
    const listed = await json('GET', url('team', 'conflicts'))
    expect(listed).toEqual([
      { ref: conflict.conflictRef, path: 'docs/c.md', createdAt: expect.any(String) },
    ])
    expect(services.index.listConflicts('team').map((c) => c.ref)).toEqual([conflict.conflictRef])

    const detail = await json('GET', url('team', 'conflict', { ref: conflict.conflictRef }))
    expect(detail).toEqual({
      path: 'docs/c.md',
      ours: { content: mine },
      theirs: { content: expect.stringContaining('Alpha: theirs'), blobOid: expect.any(String) },
    })

    const resolved = await json('POST', url('team', 'conflict/resolve'), {
      json: { ref: conflict.conflictRef, content: mine },
    })
    expect(resolved.status).toBe('committed')
    expect(await json('GET', url('team', 'conflicts'))).toEqual([])
    expect(services.index.listConflicts('team')).toEqual([])
    expect((await json('GET', url('team', 'file', { path: 'docs/c.md' }))).content).toBe(mine)
    await json('GET', url('team', 'conflict', { ref: conflict.conflictRef }), {}, 404)
  })

  it('lists conflicts from the index once a sync has matched it to git, with git’s dates', async () => {
    const listConflicts = async () => {
      const { result, calls } = await countGitSpawns(() => json('GET', url('team', 'conflicts')))
      return { body: result, spawns: calls.length }
    }
    await json('GET', '/api/me') // the member's first request sets up their space
    // Nothing trusted before the space's first sync in this process: git answers.
    expect(await listConflicts()).toEqual({ body: [], spawns: 1 })
    await services.syncer.syncSpace('team')
    expect(await listConflicts()).toEqual({ body: [], spawns: 0 })

    const created = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/c.md', content: '# C\n\nAlpha: original\n' },
    })
    const editor = await outside('team')
    await editor.push({ 'docs/c.md': created.content.replace('original', 'theirs') })
    const conflict = await json(
      'PUT',
      url('team', 'file'),
      {
        json: {
          path: 'docs/c.md',
          content: created.content.replace('original', 'mine'),
          baseBlobOid: created.blobOid,
        },
      },
      409,
    )
    // A conflict made since the sync shows at once (from git, with git's date).
    const fromGit = await services.git.listConflicts('team')
    expect(fromGit.map((c) => c.ref)).toEqual([conflict.conflictRef])
    expect(await listConflicts()).toEqual({ body: fromGit, spawns: 1 })

    // After the next sync the index answers, word for word.
    await services.syncer.syncSpace('team')
    expect(await listConflicts()).toEqual({ body: fromGit, spawns: 0 })

    // A new process whose index lost its conflicts (the SQLite file deleted and rebuilt): git
    // answers until the space's first sync, which fills the index back in.
    for (const c of services.index.listConflicts('team'))
      services.index.removeConflict('team', c.ref)
    const syncer = new Syncer({ ...services, broadcaster: services.broadcaster })
    services = { ...services, syncer }
    app = createApp(services)
    expect(await listConflicts()).toEqual({ body: fromGit, spawns: 1 })
    await syncer.syncSpace('team')
    expect(services.index.listConflicts('team')).toEqual(fromGit)
    expect(await listConflicts()).toEqual({ body: fromGit, spawns: 0 })

    // Resolved: gone at once, and still gone from the index after the next sync.
    await json('POST', url('team', 'conflict/resolve'), {
      json: { ref: conflict.conflictRef, content: created.content.replace('original', 'mine') },
    })
    expect((await listConflicts()).body).toEqual([])
    await syncer.syncSpace('team')
    expect(await listConflicts()).toEqual({ body: [], spawns: 0 })
  })

  it('delete moves to .trash/<date>/<path>, twice in a day without colliding', async () => {
    const day = new Date().toISOString().slice(0, 10)
    await json('PUT', url('team', 'file'), { json: { path: 'docs/gone.md', content: '# Gone\n' } })
    const { oid } = await json('DELETE', url('team', 'file'), { json: { path: 'docs/gone.md' } })
    expect(oid).toBe(await services.git.headOid('team'))
    await json('GET', url('team', 'file', { path: 'docs/gone.md' }), {}, 404)
    await json('GET', url('team', 'file', { path: `.trash/${day}/docs/gone.md` }))

    await json('PUT', url('team', 'file'), { json: { path: 'docs/gone.md', content: '# Again\n' } })
    await json('DELETE', url('team', 'file'), { json: { path: 'docs/gone.md' } })
    const days = (await json('GET', url('team', 'tree', { dir: '.trash' }))).map(
      (e: { path: string }) => e.path,
    )
    const again = days.find((p: string) => new RegExp(`^\\.trash/${day}-[0-9A-Z]{8}$`).test(p))
    expect(again).toBeDefined()
    expect(
      (await json('GET', url('team', 'file', { path: `.trash/${day}/docs/gone.md` }))).content,
    ).toContain('# Gone\n')
    expect(
      (await json('GET', url('team', 'file', { path: `${again}/docs/gone.md` }))).content,
    ).toContain('# Again\n')
    expect(services.index.getFile('team', 'docs/gone.md')).toBeNull()
  })

  it('deleting a folder moves the whole folder to the trash in one commit', async () => {
    const day = new Date().toISOString().slice(0, 10)
    await json('PUT', url('team', 'file'), { json: { path: 'docs/old/a.md', content: '# A\n' } })
    await json('PUT', url('team', 'file'), {
      json: { path: 'docs/old/deeper/b.md', content: '# B\n' },
    })
    const before = await services.git.headOid('team')

    const { oid } = await json('DELETE', url('team', 'file'), { json: { path: 'docs/old' } })

    expect(oid).toBe(await services.git.headOid('team'))
    const commits = await json('GET', url('team', 'history', { limit: '5' }))
    expect(commits[1].oid).toBe(before)
    expect(await json('GET', url('team', 'tree', { dir: 'docs/old' }))).toEqual([])
    await json('GET', url('team', 'file', { path: `.trash/${day}/docs/old/a.md` }))
    await json('GET', url('team', 'file', { path: `.trash/${day}/docs/old/deeper/b.md` }))
    expect(services.index.getFile('team', 'docs/old/a.md')).toBeNull()
    expect(services.index.getFile('team', 'docs/old/deeper/b.md')).toBeNull()

    // The same folder again that day goes to a second day folder, not into the first.
    await json('PUT', url('team', 'file'), { json: { path: 'docs/old/c.md', content: '# C\n' } })
    await json('DELETE', url('team', 'file'), { json: { path: 'docs/old' } })
    const firstOld = (
      await json('GET', url('team', 'tree', { dir: `.trash/${day}/docs/old` }))
    ).map((e: { path: string }) => e.path)
    expect(firstOld).not.toContain(`.trash/${day}/docs/old/c.md`)
    const days = (await json('GET', url('team', 'tree', { dir: '.trash' }))).map(
      (e: { path: string }) => e.path,
    )
    const again = days.find((p: string) => new RegExp(`^\\.trash/${day}-[0-9A-Z]{8}$`).test(p))
    await json('GET', url('team', 'file', { path: `${again}/docs/old/c.md` }))
  })

  it('move rewrites links into the moved doc, in the same commit as the move', async () => {
    await json('PUT', url('team', 'file'), {
      json: { path: 'docs/alpha.md', content: '# Alpha\n\nSee [the beta doc](beta.md).\n' },
    })
    await json('PUT', url('team', 'file'), {
      json: { path: 'docs/beta.md', content: '# Beta\n\nBack to [alpha](alpha.md).\n' },
    })

    const { oid } = await json('POST', url('team', 'move'), {
      json: { from: 'docs/beta.md', to: 'docs/archive/beta.md' },
    })

    const alpha = await json('GET', url('team', 'file', { path: 'docs/alpha.md' }))
    expect(alpha.content).toContain('See [the beta doc](archive/beta.md).')
    const beta = await json('GET', url('team', 'file', { path: 'docs/archive/beta.md' }))
    expect(beta.content).toContain('Back to [alpha](../alpha.md).')
    const [latest] = await json('GET', url('team', 'history', { path: 'docs/alpha.md' }))
    expect(latest.oid).toBe(oid)
    expect(latest.author.email).toBe(ALICE)
    expect(services.index.getFile('team', 'docs/archive/beta.md')?.title).toBe('Beta')
    expect(services.index.getFile('team', 'docs/beta.md')).toBeNull()
  })

  it('move rewrites links in every file of a large space, and leaves the rest byte for byte', async () => {
    // More files than one batched read, so the rewrite has to cover every batch. Every file names
    // the target, so each is a candidate the grep can't rule out and has to be read.
    const files: Record<string, string> = { 'docs/target.md': '# Target\n' }
    for (let i = 0; i < 520; i++) {
      files[`docs/many/doc-${String(i).padStart(4, '0')}.md`] =
        i % 3 === 0
          ? `# Doc ${i} — café ✓\n\nSee [the target](../target.md) and [again](<../target.md>).\n`
          : `# Doc ${i} — no link to the target here ✓\n`
    }
    files['docs/elsewhere.md'] = '# Elsewhere\n\n[t](target.md)\n'
    await (await outside('team')).push(files)
    const { headOid: before } = await services.git.sync('team')
    const batched = vi.spyOn(services.git, 'readBlobsBatch')
    const single = vi.spyOn(services.git, 'readFile')

    const { oid } = await json('POST', url('team', 'move'), {
      json: { from: 'docs/target.md', to: 'docs/archive/target.md' },
    })
    // The space is read in batched chunks of 500, and no file of it on its own.
    expect(batched.mock.calls.some(([, oids]) => oids.length === 500)).toBe(true)
    expect(single.mock.calls.filter(([, p]) => String(p).startsWith('docs/many/'))).toEqual([])
    batched.mockRestore()
    single.mockRestore()

    const changed = (await services.git.changedPaths('team', before, oid)).sort()
    const linking = Object.keys(files).filter((p) => files[p]?.includes('target.md'))
    expect(changed).toEqual([...linking, 'docs/archive/target.md', 'docs/target.md'].sort())
    const first = await json('GET', url('team', 'file', { path: 'docs/many/doc-0000.md' }))
    expect(first.content).toBe(
      '# Doc 0 — café ✓\n\nSee [the target](../archive/target.md) and [again](<../archive/target.md>).\n',
    )
    const last = await json('GET', url('team', 'file', { path: 'docs/many/doc-0519.md' }))
    expect(last.content).toBe(
      files['docs/many/doc-0519.md']?.replaceAll('../target.md', '../archive/target.md'),
    )
    const untouched = await json('GET', url('team', 'file', { path: 'docs/many/doc-0518.md' }))
    expect(untouched.content).toBe(files['docs/many/doc-0518.md'])
    const elsewhere = await json('GET', url('team', 'file', { path: 'docs/elsewhere.md' }))
    expect(elsewhere.content).toBe('# Elsewhere\n\n[t](archive/target.md)\n')
  })

  it('moving or deleting a meeting note carries its transcript in the same commit', async () => {
    const note =
      '---\ntype: meeting\ntitle: Acme sync\ntranscript: acme.transcript.md\n---\n# Acme sync\n'
    const transcript = '# Transcript\n\n[00:00:01] **Me:** hello\n'
    await json('PUT', url('alice', 'file'), { json: { path: 'meetings/acme.md', content: note } })
    const saved = await json('PUT', url('alice', 'file'), {
      json: { path: 'meetings/acme.transcript.md', content: transcript },
    })

    const { oid } = await json('POST', url('alice', 'move'), {
      json: { from: 'meetings/acme.md', to: 'meetings/clients/acme.md' },
    })

    const moved = await json(
      'GET',
      url('alice', 'file', { path: 'meetings/clients/acme.transcript.md' }),
    )
    expect(moved.content).toBe(saved.content)
    await json('GET', url('alice', 'file', { path: 'meetings/acme.transcript.md' }), {}, 404)
    const [latest] = await json(
      'GET',
      url('alice', 'history', { path: 'meetings/clients/acme.transcript.md' }),
    )
    expect(latest.oid).toBe(oid)

    const day = new Date().toISOString().slice(0, 10)
    await json('DELETE', url('alice', 'file'), { json: { path: 'meetings/clients/acme.md' } })
    await json(
      'GET',
      url('alice', 'file', { path: 'meetings/clients/acme.transcript.md' }),
      {},
      404,
    )
    const trashed = await json(
      'GET',
      url('alice', 'file', {
        path: `.trash/${day}/meetings/clients/acme.transcript.md`,
      }),
    )
    expect(trashed.content).toBe(saved.content)

    // A meeting with the same name, recorded and deleted again that day, goes to the trash too.
    await json('PUT', url('alice', 'file'), {
      json: { path: 'meetings/clients/acme.md', content: note },
    })
    await json('PUT', url('alice', 'file'), {
      json: { path: 'meetings/clients/acme.transcript.md', content: transcript },
    })
    await json('DELETE', url('alice', 'file'), { json: { path: 'meetings/clients/acme.md' } })
    const days = (await json('GET', url('alice', 'tree', { dir: '.trash' }))).map(
      (e: { path: string }) => e.path,
    )
    const again = days.find((p: string) => new RegExp(`^\\.trash/${day}-[0-9A-Z]{8}$`).test(p))
    await json('GET', url('alice', 'file', { path: `${again}/meetings/clients/acme.md` }))
    await json(
      'GET',
      url('alice', 'file', { path: `${again}/meetings/clients/acme.transcript.md` }),
    )
  })

  it('moving a folder rewrites links into it and keeps links between its files', async () => {
    const index = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/index.md', content: '# Index\n\nThe [plan](projects/plan.md).\n' },
    })
    const plan = await json('PUT', url('team', 'file'), {
      json: {
        path: 'docs/projects/plan.md',
        content: '# Plan\n\n[spec](spec.md) [up](../index.md)\n',
      },
    })
    await json('PUT', url('team', 'file'), {
      json: { path: 'docs/projects/spec.md', content: '# Spec\n' },
    })

    await json('POST', url('team', 'move'), {
      json: { from: 'docs/projects', to: 'docs/archive/projects' },
    })

    const moved = await json('GET', url('team', 'file', { path: 'docs/archive/projects/plan.md' }))
    expect(moved.content).toBe(plan.content.replace('../index.md', '../../index.md'))
    const outside = await json('GET', url('team', 'file', { path: 'docs/index.md' }))
    expect(outside.content).toBe(
      index.content.replace('projects/plan.md', 'archive/projects/plan.md'),
    )
  })

  it('moves, trashes and restores a 50-doc folder reading its files in one git process', async () => {
    // 50 docs that link to each other, out of the folder and into a subfolder; two of them are
    // identical (one blob) at different depths, so each must be rewritten for its own path.
    const files: Record<string, string> = {
      'docs/index.md': '# Index\n\nThe [first](proj/doc-00.md) and [sub](proj/sub/dup.md).\n',
      'docs/proj/data.csv': 'a,b\n1,2\n',
      'docs/proj/dup.md': '# Dup — café ✓\n\n[up](../index.md) [next](doc-00.md)\n',
      'docs/proj/sub/dup.md': '# Dup — café ✓\n\n[up](../index.md) [next](doc-00.md)\n',
    }
    for (let i = 0; i < 48; i++) {
      const n = String(i).padStart(2, '0')
      files[`docs/proj/doc-${n}.md`] =
        `# Doc ${n}\n\n[index](../index.md) [next](doc-${String((i + 1) % 48).padStart(2, '0')}.md)` +
        ` [deep](sub/dup.md) [csv](<data.csv>)\n`
    }
    await (await outside('team')).push(files)
    await services.git.sync('team')
    const read = async (path: string) =>
      (await json('GET', url('team', 'file', { path }))).content as string
    // Alice's first request sets up her own space; that is not part of what is counted.
    expect(await read('docs/index.md')).toBe(files['docs/index.md'])

    // Move: links out of the folder go one level deeper, links inside it stay as they were.
    const move = await countGitSpawns(() =>
      json('POST', url('team', 'move'), { json: { from: 'docs/proj', to: 'docs/archive/proj' } }),
    )
    const moved: Record<string, string> = {}
    for (const path of Object.keys(files).filter((p) => p.startsWith('docs/proj/'))) {
      moved[path] = await read(path.replace('docs/proj/', 'docs/archive/proj/'))
    }
    expect(moved['docs/proj/doc-07.md']).toBe(
      '# Doc 07\n\n[index](../../index.md) [next](doc-08.md) [deep](sub/dup.md) [csv](<data.csv>)\n',
    )
    expect(moved['docs/proj/dup.md']).toBe(
      '# Dup — café ✓\n\n[up](../../index.md) [next](doc-00.md)\n',
    )
    // Same blob, but its links both point inside the folder, so it stays as it was.
    expect(moved['docs/proj/sub/dup.md']).toBe(files['docs/proj/sub/dup.md'])
    expect(moved['docs/proj/data.csv']).toBe(files['docs/proj/data.csv'])
    expect(await read('docs/index.md')).toBe(
      '# Index\n\nThe [first](archive/proj/doc-00.md) and [sub](archive/proj/sub/dup.md).\n',
    )

    // Trash, then restore by moving it back out: the round trip gives back the same bytes.
    const day = new Date().toISOString().slice(0, 10)
    const trash = await countGitSpawns(() =>
      json('DELETE', url('team', 'file'), { json: { path: 'docs/archive/proj' } }),
    )
    const trashed = `.trash/${day}/docs/archive/proj`
    expect(await read(`${trashed}/doc-07.md`)).toBe(
      '# Doc 07\n\n[index](../../../../../docs/index.md) [next](doc-08.md) [deep](sub/dup.md) [csv](<data.csv>)\n',
    )
    const restore = await countGitSpawns(() =>
      json('POST', url('team', 'move'), { json: { from: trashed, to: 'docs/archive/proj' } }),
    )
    for (const [path, content] of Object.entries(moved)) {
      expect(await read(path.replace('docs/proj/', 'docs/archive/proj/'))).toBe(content)
    }

    // No markdown file is read on its own, and each of the three takes a small, fixed number of
    // git processes, whatever the folder's size (it was over 200 for these 50 docs).
    for (const { calls } of [move, trash, restore]) {
      expect(calls.filter((c) => c.startsWith('cat-file blob'))).toEqual([])
      expect(calls.length).toBeLessThanOrEqual(30)
    }
  })

  it('moving a folder still works when the batched read fails, reading each file on its own', async () => {
    const plan = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/projects/plan.md', content: '# Plan\n\n[spec](spec.md) [up](../x.md)\n' },
    })
    const spec = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/projects/spec.md', content: '# Spec\n' },
    })
    // As when a batch is too big for one read.
    const batched = vi
      .spyOn(services.git, 'readBlobsBatch')
      .mockRejectedValue(new Error('stdout maxBuffer exceeded'))
    try {
      const { calls } = await countGitSpawns(() =>
        json('POST', url('team', 'move'), {
          json: { from: 'docs/projects', to: 'docs/archive/projects' },
        }),
      )
      expect(calls.filter((c) => c.startsWith('cat-file blob'))).toHaveLength(2)
    } finally {
      batched.mockRestore()
    }
    expect(
      (await json('GET', url('team', 'file', { path: 'docs/archive/projects/plan.md' }))).content,
    ).toBe(plan.content.replace('../x.md', '../../x.md'))
    expect(
      (await json('GET', url('team', 'file', { path: 'docs/archive/projects/spec.md' }))).content,
    ).toBe(spec.content)
  })

  it('shares a personal doc to the team: gone from personal, present in team', async () => {
    await json('PUT', url('alice', 'file'), {
      json: { path: 'docs/idea.md', content: '# Idea\n\nFor the team.\n' },
    })
    const { teamPath } = await json('POST', url('alice', 'share-to-team'), {
      json: { path: 'docs/idea.md', toFolder: 'docs/shared' },
    })
    expect(teamPath).toBe('docs/shared/idea.md')
    expect((await json('GET', url('team', 'file', { path: teamPath }))).content).toContain('# Idea')
    await json('GET', url('alice', 'file', { path: 'docs/idea.md' }), {}, 404)
    expect(services.index.getFile('team', teamPath)?.title).toBe('Idea')
    expect(services.index.getFile('alice', 'docs/idea.md')).toBeNull()

    await json(
      'POST',
      url('team', 'share-to-team'),
      { json: { path: teamPath, toFolder: '' } },
      400,
    )
    await json(
      'POST',
      url('alice', 'share-to-team'),
      { as: BOB, json: { path: 'docs/x.md', toFolder: 'docs' } },
      403,
    )
  })

  it('creates a folder with a .gitkeep', async () => {
    const { oid } = await json('POST', url('team', 'folder'), { json: { path: 'docs/projects' } })
    expect(oid).toBe(await services.git.headOid('team'))
    const docs = await json('GET', url('team', 'tree', { dir: 'docs' }))
    expect(docs).toContainEqual(expect.objectContaining({ path: 'docs/projects', type: 'dir' }))
  })
})

describe('history', () => {
  it('lists, shows, diffs and restores versions', async () => {
    const v1 = await json('PUT', url('team', 'file'), {
      json: { path: 'docs/h.md', content: '# History\n\nfirst\n' },
    })
    await json('PUT', url('team', 'file'), {
      json: { path: 'docs/h.md', content: v1.content.replace('first', 'second') },
    })
    const history = await json('GET', url('team', 'history', { path: 'docs/h.md' }))
    expect(history).toHaveLength(2)
    const [second, first] = history
    expect(first.oid).toBe(v1.oid)

    const shown = await json('GET', url('team', 'show', { oid: first.oid, path: 'docs/h.md' }))
    expect(shown).toEqual({ content: v1.content })
    const { diff } = await json(
      'GET',
      url('team', 'diff', { from: first.oid, to: second.oid, path: 'docs/h.md' }),
    )
    expect(diff).toContain('-first')
    expect(diff).toContain('+second')

    const restored = await json('POST', url('team', 'restore'), {
      json: { oid: first.oid, path: 'docs/h.md' },
    })
    expect(restored.status).toBe('committed')
    expect((await json('GET', url('team', 'file', { path: 'docs/h.md' }))).content).toBe(v1.content)
    const [latest] = await json('GET', url('team', 'history', { path: 'docs/h.md', limit: '1' }))
    expect(latest.message).toBe(`docs: restore "History" to ${first.oid.slice(0, 7)}`)
  })
})

describe('assets', () => {
  // A 1x1 PNG.
  const PIXEL = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )

  function upload(bytes: Uint8Array<ArrayBuffer>, name = 'Pixel Shot.png'): Promise<Response> {
    const form = new FormData()
    form.append('file', new File([bytes], name, { type: 'image/png' }))
    return call('POST', url('team', 'assets'), { as: ALICE, body: form })
  }

  it('uploads into assets/YYYY/MM and serves the bytes with an ETag to revalidate', async () => {
    const res = await upload(new Uint8Array(PIXEL))
    expect(res.status).toBe(200)
    const { path } = (await res.json()) as { path: string }
    expect(path).toMatch(/^assets\/\d{4}\/\d{2}\/pixel-shot-[0-9A-Z]{8}\.png$/)
    const [commit] = await json('GET', url('team', 'history', { path, limit: '1' }))
    expect(commit.message).toBe('docs: add asset "Pixel Shot.png"')

    const raw = await call('GET', url('team', 'raw', { path }), { as: ALICE })
    expect(raw.status).toBe(200)
    expect(raw.headers.get('content-type')).toBe('image/png')
    // The URL names a path, whose bytes can change: the browser must ask again every time.
    expect(raw.headers.get('cache-control')).toBe('private, no-cache')
    const etag = raw.headers.get('etag')
    expect(etag).toMatch(/^"[0-9a-f]{40}"$/)
    expect(Buffer.from(await raw.arrayBuffer()).equals(PIXEL)).toBe(true)

    const cached = await call('GET', url('team', 'raw', { path }), {
      as: ALICE,
      headers: { 'if-none-match': etag ?? '' },
    })
    expect(cached.status).toBe(304)
    expect(cached.headers.get('cache-control')).toBe('private, no-cache')
  })

  function headersOf(res: Response): Record<string, string> {
    const out: Record<string, string> = {}
    res.headers.forEach((value, key) => {
      out[key] = value
    })
    return out
  }

  it('serves an image with one git process, and answers a matching ETag without reading it', async () => {
    // The PNG's bytes are not valid UTF-8, so decoding them anywhere would change them.
    expect(Buffer.from(PIXEL.toString('utf8')).equals(PIXEL)).toBe(false)
    const { path } = (await (await upload(new Uint8Array(PIXEL))).json()) as { path: string }
    const raw = () => call('GET', url('team', 'raw', { path }), { as: ALICE })

    const full = await countGitSpawns(raw)
    expect(full.result.status).toBe(200)
    expect(Buffer.from(await full.result.arrayBuffer()).equals(PIXEL)).toBe(true)
    expect(full.calls).toHaveLength(1)
    expect(full.calls[0]).toMatch(/^cat-file --batch/)
    const etag = full.result.headers.get('etag') ?? ''
    expect(headersOf(full.result)).toEqual({
      etag,
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'content-type': 'image/png',
    })

    const cached = await countGitSpawns(() =>
      call('GET', url('team', 'raw', { path }), { as: ALICE, headers: { 'if-none-match': etag } }),
    )
    expect(cached.result.status).toBe(304)
    expect(await cached.result.text()).toBe('')
    expect(headersOf(cached.result)).toEqual({
      etag,
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    })
    expect(cached.calls).toHaveLength(1)
    expect(cached.calls.filter((c) => c.startsWith('cat-file'))).toEqual([])

    // A stale ETag gets the bytes and the new ETag.
    const stale = await call('GET', url('team', 'raw', { path }), {
      as: ALICE,
      headers: { 'if-none-match': `"${'0'.repeat(40)}"` },
    })
    expect(stale.status).toBe(200)
    expect(stale.headers.get('etag')).toBe(etag)
    expect(Buffer.from(await stale.arrayBuffer()).equals(PIXEL)).toBe(true)
  })

  it('answers 404 for symlinks, folders and missing files, with or without an ETag', async () => {
    const { path } = (await (await upload(new Uint8Array(PIXEL))).json()) as { path: string }
    await (await outside('team')).pushSymlinks({
      'assets/link.png': '/etc/passwd',
      linkdir: '/etc',
    })
    await services.git.sync('team')
    const folder = path.slice(0, path.lastIndexOf('/'))
    const under = [`${path}/inside.png`, 'linkdir/passwd']
    for (const p of ['assets/link.png', folder, 'assets', 'assets/missing.png', ...under]) {
      for (const headers of [{}, { 'if-none-match': `"${'0'.repeat(40)}"` }]) {
        const res = await call('GET', url('team', 'raw', { path: p }), { as: ALICE, headers })
        expect(res.status, p).toBe(404)
      }
    }
  })

  it('refuses files over 10 MB with 413', async () => {
    const res = await upload(new Uint8Array(10 * 1024 * 1024 + 1))
    expect(res.status).toBe(413)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_request')
  })

  function uploadMany(files: File[]): Promise<Response> {
    const form = new FormData()
    for (const file of files) form.append('file', file)
    return call('POST', url('team', 'assets'), { as: ALICE, body: form })
  }

  const png = (name: string, bytes: Uint8Array<ArrayBuffer> = new Uint8Array(PIXEL)) =>
    new File([bytes], name, { type: 'image/png' })

  it('saves several files in one commit and answers their paths in order', async () => {
    const bytes = [1, 2, 3].map((n) => Uint8Array.from([...PIXEL, n]))
    const before = await json('GET', url('team', 'history', { limit: '1' }))
    const res = await uploadMany([
      png('one.png', bytes[0]),
      png('two.png', bytes[1]),
      png('three.png', bytes[2]),
    ])
    expect(res.status).toBe(200)
    const body = (await res.json()) as { paths: string[] }
    expect(Object.keys(body)).toEqual(['paths'])
    expect(body.paths).toHaveLength(3)
    ;['one', 'two', 'three'].forEach((name, i) => {
      expect(body.paths[i]).toMatch(new RegExp(`^assets/\\d{4}/\\d{2}/${name}-[0-9A-Z]{8}\\.png$`))
    })
    for (const [i, path] of body.paths.entries()) {
      const raw = await call('GET', url('team', 'raw', { path }), { as: ALICE })
      expect(raw.status).toBe(200)
      expect(Buffer.from(await raw.arrayBuffer()).equals(Buffer.from(bytes[i] ?? []))).toBe(true)
    }
    // One commit holds all three, and it is the only new one.
    const after = await json('GET', url('team', 'history', { limit: '2' }))
    expect(after[1].oid).toBe(before[0].oid)
    expect(after[0].message).toBe('docs: add assets "one.png and 2 more"')
    for (const path of body.paths) {
      const [commit] = await json('GET', url('team', 'history', { path, limit: '1' }))
      expect(commit.oid).toBe(after[0].oid)
    }
  })

  it('saves several files with the same name under different paths', async () => {
    const res = await uploadMany([png('same.png'), png('same.png'), png('same.png')])
    expect(res.status).toBe(200)
    const { paths } = (await res.json()) as { paths: string[] }
    expect(new Set(paths).size).toBe(3)
    for (const path of paths) {
      expect((await call('GET', url('team', 'raw', { path }), { as: ALICE })).status).toBe(200)
    }
  })

  it('keeps the single-file answer as { path }', async () => {
    const res = await uploadMany([png('alone.png')])
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(['path'])
    expect(body.path).toMatch(/^assets\/\d{4}\/\d{2}\/alone-[0-9A-Z]{8}\.png$/)
  })

  it('refuses a batch holding one file over 10 MB, and saves none of it', async () => {
    const before = await json('GET', url('team', 'history', { limit: '1' }))
    const res = await uploadMany([
      png('ok.png'),
      png('big.png', new Uint8Array(10 * 1024 * 1024 + 1)),
    ])
    expect(res.status).toBe(413)
    const after = await json('GET', url('team', 'history', { limit: '1' }))
    expect(after[0].oid).toBe(before[0].oid)
  })

  it('refuses a body over the 12 MB cap with 413', async () => {
    const six = () => png('half.png', new Uint8Array(6 * 1024 * 1024))
    const res = await uploadMany([six(), six(), six()])
    expect(res.status).toBe(413)
  })

  it('refuses more than 25 files in one upload', async () => {
    const res = await uploadMany(Array.from({ length: 26 }, (_, i) => png(`p${i}.png`)))
    expect(res.status).toBe(400)
  })

  it('restores an old version of a binary file byte for byte', async () => {
    const { path } = (await (await upload(new Uint8Array(PIXEL))).json()) as { path: string }
    const [original] = await json('GET', url('team', 'history', { path, limit: '1' }))
    await services.git.commit('team', {
      changes: [{ path, content: Uint8Array.from([1, 2, 3]) }],
      author: { name: 'Alice', email: ALICE },
      message: 'docs: replace the pixel',
    })

    const restored = await json('POST', url('team', 'restore'), {
      json: { oid: original.oid, path },
    })

    expect(restored).toEqual({
      status: 'committed',
      oid: expect.any(String),
      blobOid: expect.any(String),
    })
    const raw = await call('GET', url('team', 'raw', { path }), { as: ALICE })
    expect(Buffer.from(await raw.arrayBuffer()).equals(PIXEL)).toBe(true)
    const [latest] = await json('GET', url('team', 'history', { path, limit: '1' }))
    const name = path.slice(path.lastIndexOf('/') + 1)
    expect(latest.message).toBe(`docs: restore "${name}" to ${original.oid.slice(0, 7)}`)
  })

  it('serves files a browser could run as downloads', async () => {
    await json('PUT', url('team', 'file'), {
      json: { path: 'docs/page.html', content: '<script>' },
    })
    const raw = await call('GET', url('team', 'raw', { path: 'docs/page.html' }), { as: ALICE })
    expect(raw.headers.get('content-type')).toBe('application/octet-stream')
    expect(raw.headers.get('content-disposition')).toBe('attachment')
    expect(raw.headers.get('content-security-policy')).toContain('sandbox')
  })
})

describe('search', () => {
  it('finds docs by title and by body, with snippet markers, only in accessible spaces', async () => {
    await json('PUT', url('team', 'file'), {
      json: { path: 'docs/kiln.md', content: '# Kiln schedule\n\nThe celadon batch cracked.\n' },
    })
    await json('PUT', url('alice', 'file'), {
      json: { path: 'docs/secret.md', content: '# Celadon secrets\n' },
    })

    const byTitle = await json('GET', '/api/search?q=kiln')
    expect(byTitle).toEqual([
      expect.objectContaining({ space: 'team', path: 'docs/kiln.md', title: 'Kiln schedule' }),
    ])
    const byBody = await json('GET', '/api/search?q=celadon')
    expect(byBody.map((h: { space: string }) => h.space).sort()).toEqual(['alice', 'team'])
    const teamHit = byBody.find((h: { space: string }) => h.space === 'team')
    expect(teamHit.snippet).toContain(`${SNIPPET_OPEN}celadon${SNIPPET_CLOSE}`)

    const asBob = await json('GET', '/api/search?q=celadon&spaces=alice,team', { as: BOB })
    expect(asBob.map((h: { space: string }) => h.space)).toEqual(['team'])
  })
})

describe('recents and stars', () => {
  it('records and lists them per member, only for spaces they can access', async () => {
    await json('PUT', url('team', 'file'), { json: { path: 'docs/r.md', content: '# Recent\n' } })
    // HEAD's blob for the file, so the offline copy can tell its copy is current.
    const blobOid = (
      await runGit(join(root, 'data', 'repos', 'team'), ['rev-parse', 'HEAD:docs/r.md'])
    ).trim()
    await json('POST', '/api/recents', { json: { space: 'team', path: 'docs/r.md' } })
    expect(await json('GET', '/api/recents')).toEqual([
      { space: 'team', path: 'docs/r.md', title: 'Recent', blobOid, openedAt: expect.any(String) },
    ])
    expect(await json('GET', '/api/recents', { as: BOB })).toEqual([])

    await json('POST', '/api/stars', { json: { space: 'team', path: 'docs/r.md', starred: true } })
    expect(await json('GET', '/api/stars')).toEqual([
      { space: 'team', path: 'docs/r.md', title: 'Recent', blobOid },
    ])
    // A file the index doesn't hold has neither a title nor a version.
    await json('POST', '/api/stars', {
      json: { space: 'team', path: 'docs/none.md', starred: true },
    })
    expect(await json('GET', '/api/stars')).toContainEqual({
      space: 'team',
      path: 'docs/none.md',
      title: null,
      blobOid: null,
    })
    await json('POST', '/api/stars', {
      json: { space: 'team', path: 'docs/none.md', starred: false },
    })
    await json('POST', '/api/stars', { json: { space: 'team', path: 'docs/r.md', starred: false } })
    expect(await json('GET', '/api/stars')).toEqual([])

    await json('GET', '/api/me') // provisions alice
    await json('POST', '/api/recents', { as: BOB, json: { space: 'alice', path: 'x.md' } }, 403)
  })
})

describe('rail pins', () => {
  it('starts empty, saves each member their own order, and refuses bad lists', async () => {
    expect(await json('GET', '/api/pins')).toEqual({ pins: null })
    const pins = ['tasks', 'today', 'chat']
    expect(await json('PUT', '/api/pins', { json: { pins } })).toEqual({ pins })
    expect(await json('GET', '/api/pins')).toEqual({ pins })
    expect(await json('GET', '/api/pins', { as: BOB })).toEqual({ pins: null })

    await json('PUT', '/api/pins', { json: { pins: [] } })
    expect(await json('GET', '/api/pins')).toEqual({ pins: [] })

    // No cap a member would meet: twenty pins save. Only an absurd list is refused.
    const many = Array.from({ length: 20 }, (_, i) => `app-${i}`)
    expect(await json('PUT', '/api/pins', { json: { pins: many } })).toEqual({ pins: many })
    const absurd = Array.from({ length: 101 }, (_, i) => `app-${i}`)
    await json('PUT', '/api/pins', { json: { pins: absurd } }, 400)
    expect(await json('GET', '/api/pins')).toEqual({ pins: many })
    await json('PUT', '/api/pins', { json: { pins: [] } })
    await json('PUT', '/api/pins', { json: { pins: ['docs', 'docs'] } }, 400)
    await json('PUT', '/api/pins', { json: { pins: ['../etc'] } }, 400)
    expect(await json('GET', '/api/pins')).toEqual({ pins: [] })
  })
})

describe('seasonal touches', () => {
  it('restores the signed-in member’s choice on later sessions, including explicit Auto', async () => {
    for (const choice of ['off', 'still', 'auto']) {
      await json('PUT', '/api/me/seasonal', { json: { choice } })
      expect(await json('GET', '/api/me')).toMatchObject({ settings: { seasonal: choice } })
      expect(await json('GET', '/api/me', { as: BOB })).toMatchObject({
        settings: { seasonal: null },
      })
    }
    await json('PUT', '/api/me/seasonal', { json: { choice: 'bad' } }, 400)
  })
})

describe('phone pins', () => {
  it('keeps each member their own phone bar, apart from the rail, at most five apps', async () => {
    expect(await json('GET', '/api/phone-pins')).toEqual({ pins: null })
    const pins = ['tasks', 'for-you', 'chat']
    expect(await json('PUT', '/api/phone-pins', { json: { pins } })).toEqual({ pins })
    expect(await json('GET', '/api/phone-pins')).toEqual({ pins })
    expect(await json('GET', '/api/phone-pins', { as: BOB })).toEqual({ pins: null })
    // The rail's pins are a separate list.
    expect(await json('GET', '/api/pins')).toEqual({ pins: null })

    const five = ['today', 'docs', 'tasks', 'meetings', 'clips']
    expect(await json('PUT', '/api/phone-pins', { json: { pins: five } })).toEqual({ pins: five })
    await json('PUT', '/api/phone-pins', { json: { pins: [...five, 'dictate'] } }, 400)
    await json('PUT', '/api/phone-pins', { json: { pins: ['docs', 'docs'] } }, 400)
    await json('PUT', '/api/phone-pins', { json: { pins: ['../etc'] } }, 400)
    expect(await json('GET', '/api/phone-pins')).toEqual({ pins: five })

    await json('PUT', '/api/phone-pins', { json: { pins: [] } })
    expect(await json('GET', '/api/phone-pins')).toEqual({ pins: [] })
  })
})

describe('the first-run tour (docs/PLAN-tour-and-101.md)', () => {
  it('starts unseen for every member and remembers seen per member (S1, S2)', async () => {
    expect(await json('GET', '/api/tour')).toEqual({ seen: false })
    expect(await json('GET', '/api/tour', { as: BOB })).toEqual({ seen: false })
    expect(await json('POST', '/api/tour/seen')).toEqual({ seen: true })
    // Safe to repeat.
    expect(await json('POST', '/api/tour/seen')).toEqual({ seen: true })
    expect(await json('GET', '/api/tour')).toEqual({ seen: true })
    expect(await json('GET', '/api/tour', { as: BOB })).toEqual({ seen: false })
  })
})

describe('webhooks', () => {
  function signedPush(body: string, secret = WEBHOOK_SECRET): Record<string, string> {
    return {
      'content-type': 'application/json',
      'x-forgejo-event': 'push',
      'x-forgejo-signature': createHmac('sha256', secret).update(body).digest('hex'),
    }
  }

  it('rejects a bad signature with 401', async () => {
    const res = await call('POST', '/api/webhooks/git', {
      body: '{"ref":"refs/heads/main","repository":{"name":"team"}}',
      headers: { 'x-forgejo-event': 'push', 'x-forgejo-signature': 'f'.repeat(64) },
    })
    expect(res.status).toBe(401)
  })

  it('answers 401 to an unsigned request without reading its body', async () => {
    let read = false
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          read = true
          controller.enqueue(new TextEncoder().encode('{}'))
          controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    // A streamed body needs `duplex`, which the DOM typings don't know about.
    const init: RequestInit & { duplex: 'half' } = { method: 'POST', body, duplex: 'half' }
    const res = await app.request(new Request('http://localhost/api/webhooks/git', init))
    expect(res.status).toBe(401)
    expect(read).toBe(false)
  })

  it('refuses a signed body over 5 MB with 413', async () => {
    const body = 'x'.repeat(5 * 1024 * 1024 + 1)
    const res = await call('POST', '/api/webhooks/git', { body, headers: signedPush(body) })
    expect(res.status).toBe(413)
  })

  it('syncs a known space on a signed push, and ignores unknown repos', async () => {
    // LocalHost has no webhooks; borrow Forgejo's signature check, keep the local remotes.
    const forgejo = new ForgejoHost({ url: 'http://forgejo.invalid', token: 'x', org: 'hearth' })
    services.host.parseWebhook = (headers, body, secret) =>
      forgejo.parseWebhook(headers, body, secret)
    const editor = await outside('team')
    await editor.push({ 'docs/pushed.md': '# Pushed from outside\n' })

    const unknown = '{"ref":"refs/heads/main","repository":{"name":"elsewhere"}}'
    const ignored = await call('POST', '/api/webhooks/git', {
      body: unknown,
      headers: signedPush(unknown),
    })
    expect(ignored.status).toBe(204)
    expect(services.index.getFile('team', 'docs/pushed.md')).toBeNull()

    const body = '{"ref":"refs/heads/main","repository":{"name":"team"}}'
    const res = await call('POST', '/api/webhooks/git', { body, headers: signedPush(body) })
    expect(res.status).toBe(204)
    expect(services.index.getFile('team', 'docs/pushed.md')?.title).toBe('Pushed from outside')
    const remote = join(root, 'remotes', 'team.git')
    expect((await runGit(remote, ['rev-parse', 'main'])).trim()).toBe(
      await services.git.headOid('team'),
    )
  })
})
