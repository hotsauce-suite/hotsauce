import { join } from 'node:path'
import { patchFrontmatter, taskPath } from '@hotsauce/format'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import type {
  DictationTranscriber,
  TranscribeOptions,
  TranscribeResult,
} from '../../src/dictation/index.js'
import { runGit } from '../../src/git/index.js'
import { FakeLLM, type LLMRequest, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import type { TaskView } from '../../src/tasks/index.js'
import { catFile, makeTempDir, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
// No daylight saving, so dates below don't depend on when the test runs.
const TZ = 'Asia/Kolkata'

/** A transcriber that says whatever the test sets. */
class ScriptedTranscriber implements DictationTranscriber {
  text = 'Call Sam tomorrow. Send the deck fri p1 #Board and then book flights'
  readonly calls: TranscribeOptions[] = []
  async transcribe(_audio: Uint8Array, opts: TranscribeOptions): Promise<TranscribeResult> {
    this.calls.push(opts)
    return { text: this.text, durationMs: 3000 }
  }
}

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let asr: ScriptedTranscriber
let respond: (req: LLMRequest) => string | Promise<string>
let todoist: {
  requests: Array<{ url: string; auth: string | null }>
  pages: Record<string, unknown[][]>
}

beforeEach(async () => {
  root = await makeTempDir('hotsauce-tasks-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
  })
  asr = new ScriptedTranscriber()
  respond = scriptedResponse
  todoist = { requests: [], pages: { projects: [[]], sections: [[]], tasks: [[]] } }
  services = createServices(config, {
    llm: new FakeLLM((req) => respond(req)),
    dictationTranscriber: asr,
    todoistFetch: fakeTodoist,
  })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  // Both members have signed in once, so each is a known member with a personal space.
  await call('GET', '/api/me', { as: ALICE })
  await call('GET', '/api/me', { as: BOB })
})

afterEach(async () => {
  vi.restoreAllMocks()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

/** Todoist's v1 API: `pages[endpoint][n]` is the n-th page; a cursor names the next. */
const fakeTodoist: typeof fetch = async (input, init) => {
  const url = new URL(String(input))
  const headers = new Headers(init?.headers)
  todoist.requests.push({ url: url.href, auth: headers.get('authorization') })
  if (headers.get('authorization') !== 'Bearer good-token') {
    return new Response('{"error":"unauthorized"}', { status: 401 })
  }
  const endpoint = url.pathname.replace('/api/v1/', '')
  const pages = todoist.pages[endpoint] ?? [[]]
  const n = Number(url.searchParams.get('cursor') ?? 0)
  const next = n + 1 < pages.length ? String(n + 1) : null
  return Response.json({ results: pages[n] ?? [], next_cursor: next })
}

interface Options {
  as?: string
  token?: string
  json?: unknown
  body?: Uint8Array
  type?: string
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (opts.as) headers['x-hearth-dev-user'] = opts.as
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  if (opts.type) headers['content-type'] = opts.type
  const body = opts.json !== undefined ? JSON.stringify(opts.json) : opts.body
  return app.request(url, {
    method,
    headers,
    ...(body !== undefined ? { body: body as BodyInit } : {}),
  })
}

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(
  method: string,
  url: string,
  opts: Options & { status?: number } = {},
): Promise<T> {
  const res = await call(method, url, { as: ALICE, ...opts })
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(opts.status ?? 200)
  return (text ? JSON.parse(text) : null) as T
}

const bare = (space: string) => join(root, 'remotes', `${space}.git`)
/** `Author Name <email>|subject` of the newest commit on the host. */
const lastCommit = async (space: string) =>
  (await runGit(bare(space), ['log', '-1', '--format=%an <%ae>|%s', 'main'])).trim()
const readRemote = (space: string, path: string) => catFile(bare(space), 'main', path)
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date())
const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

async function quick(text: string, opts: { as?: string; space?: string } = {}): Promise<TaskView> {
  return api('POST', '/api/tasks/quick', {
    as: opts.as ?? ALICE,
    json: { text, tz: TZ, ...(opts.space ? { space: opts.space } : {}) },
    status: 201,
  })
}

describe('writes', () => {
  it('creates, edits, completes, reopens, moves and deletes, each a commit by the member', async () => {
    const created = await api<TaskView>('POST', '/api/tasks', {
      json: { title: 'Write the plan', notes: 'First draft', priority: 2, tz: TZ },
      status: 201,
    })
    expect(created).toMatchObject({
      space: 'alice',
      path: taskPath(created.id),
      title: 'Write the plan',
      notes: 'First draft',
      priority: 2,
      status: 'open',
      createdBy: ALICE,
      mine: true,
    })
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: create "Write the plan"`)
    const file = await readRemote('alice', created.path)
    expect(file).toContain('type: task\n')
    expect(file.endsWith('\nFirst draft\n')).toBe(true)

    const q = await quick('Call Sam tomorrow 3pm p1 #Ops @calls')
    expect(q).toMatchObject({
      title: 'Call Sam',
      due: `${addDays(today(), 1)}T15:00`,
      tz: TZ,
      dueAt: new Date(Date.parse(`${addDays(today(), 1)}T15:00:00+05:30`)).toISOString(),
      priority: 1,
      project: 'Ops',
      labels: ['calls'],
    })
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: create "Call Sam"`)

    const edited = await api<TaskView>('PATCH', `/api/tasks/alice/${created.id}`, {
      json: { title: 'Write the real plan', project: 'Board', notes: 'Second draft' },
    })
    expect(edited).toMatchObject({
      title: 'Write the real plan',
      project: 'Board',
      notes: 'Second draft',
    })
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: edit "Write the real plan"`)
    // Only the keys that changed were touched; the rest of the file is as Hotsauce wrote it.
    const after = await readRemote('alice', created.path)
    expect(after).toContain('priority: 2\n')
    expect(after.endsWith('\nSecond draft\n')).toBe(true)

    const done = await api<TaskView>('POST', `/api/tasks/alice/${created.id}/complete`, {
      json: { tz: TZ },
    })
    expect(done).toMatchObject({
      status: 'done',
      completedBy: ALICE,
      completed: expect.any(String),
    })
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: complete "Write the real plan"`)

    const reopened = await api<TaskView>('POST', `/api/tasks/alice/${created.id}/reopen`)
    expect(reopened).toMatchObject({ status: 'open', completed: null, completedBy: null })
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: reopen "Write the real plan"`)
    expect(await readRemote('alice', created.path)).not.toContain('completed')

    const moved = await api<TaskView>('POST', `/api/tasks/alice/${created.id}/move`, {
      json: { toSpace: 'team' },
    })
    expect(moved).toMatchObject({ space: 'team', id: created.id, title: 'Write the real plan' })
    expect(await lastCommit('team')).toBe(`Alice <${ALICE}>|tasks: move "Write the real plan"`)
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: move "Write the real plan"`)
    await api('GET', `/api/tasks/alice/${created.id}`, { status: 404 })
    expect(await api('GET', `/api/tasks/team/${created.id}`)).toMatchObject({
      notes: 'Second draft',
    })

    await api('DELETE', `/api/tasks/team/${created.id}`, { status: 204 })
    expect(await lastCommit('team')).toBe(`Alice <${ALICE}>|tasks: delete "Write the real plan"`)
    await api('GET', `/api/tasks/team/${created.id}`, { status: 404 })
    const day = new Date().toISOString().slice(0, 10)
    expect(await readRemote('team', `.trash/${day}/${created.path}`)).toContain(
      'Write the real plan',
    )

    const listed = await api('GET', '/api/tasks?status=all')
    expect(listed.tasks.map((t: TaskView) => t.title)).toEqual(['Call Sam'])
  })

  it('moves a recurring task forward on completion, keeping its time', async () => {
    const t = await quick('Standup notes every weekday 9am')
    expect(t.recur).toBe('every weekday')
    const done = await api<TaskView>('POST', `/api/tasks/alice/${t.id}/complete`, {
      json: { tz: TZ },
    })
    expect(done.status).toBe('open')
    expect(done.due?.slice(10)).toBe('T09:00')
    expect(done.due && t.due && done.due > t.due).toBe(true)
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: complete "Standup notes"`)
  })

  it('refuses a stale title edit with baseBlobOid, but merges field patches', async () => {
    const t = await quick('Draft memo')
    await api('PATCH', `/api/tasks/alice/${t.id}`, { json: { title: 'Draft the memo' } })
    // A priority change on the old version is just a field patch.
    await api('PATCH', `/api/tasks/alice/${t.id}`, {
      json: { priority: 3, baseBlobOid: t.blobOid },
    })
    await api('PATCH', `/api/tasks/alice/${t.id}`, {
      json: { title: 'Draft memo v2', baseBlobOid: t.blobOid },
      status: 409,
    })
    expect(await api('GET', `/api/tasks/alice/${t.id}`)).toMatchObject({
      title: 'Draft the memo',
      priority: 3,
    })
  })

  it('validates input', async () => {
    await api('POST', '/api/tasks', { json: { title: '  ' }, status: 400 })
    await api('POST', '/api/tasks', { json: { title: 'x', due: '2026-02-30' }, status: 400 })
    await api('POST', '/api/tasks', { json: { title: 'x', recur: 'whenever' }, status: 400 })
    await api('POST', '/api/tasks/quick', { json: { text: 'x', tz: 'Mars/Base' }, status: 400 })
    await api('POST', '/api/tasks/quick', { json: { text: 'x +nobody', tz: TZ }, status: 400 })
    await api('GET', '/api/tasks/alice/not-an-id', { status: 404 })
    await api('GET', '/api/tasks/alice/01JD3Z6Q8W8Y5G2N4K7M9P0R1S', { status: 404 })
  })
})

describe('visibility', () => {
  it('keeps personal tasks to their owner, and shares team tasks', async () => {
    const mine = await quick('Private thing')
    const team = await quick('Team thing', { space: 'team' })
    const forBob = await quick('Review the deck +bob')
    expect(forBob).toMatchObject({ space: 'team', assignee: BOB, mine: false })

    const bobs = await api('GET', '/api/tasks?status=all', { as: BOB })
    expect(bobs.tasks.map((t: TaskView) => t.title).sort()).toEqual([
      'Review the deck',
      'Team thing',
    ])
    const bobMine = await api('GET', '/api/tasks?mine=true', { as: BOB })
    expect(bobMine.tasks.map((t: TaskView) => t.title)).toEqual(['Review the deck'])
    const aliceMine = await api('GET', '/api/tasks?mine=true')
    expect(aliceMine.tasks.map((t: TaskView) => t.title).sort()).toEqual([
      'Private thing',
      'Team thing',
    ])

    for (const [method, url, json] of [
      ['GET', `/api/tasks/alice/${mine.id}`, undefined],
      ['PATCH', `/api/tasks/alice/${mine.id}`, { title: 'x' }],
      ['POST', `/api/tasks/alice/${mine.id}/complete`, { tz: TZ }],
      ['POST', `/api/tasks/alice/${mine.id}/reopen`, undefined],
      ['POST', `/api/tasks/alice/${mine.id}/move`, { toSpace: 'team' }],
      ['DELETE', `/api/tasks/alice/${mine.id}`, undefined],
      ['GET', '/api/tasks?space=alice', undefined],
    ] as const) {
      await api(method, url, { as: BOB, ...(json ? { json } : {}), status: 403 })
    }
    await api('POST', '/api/tasks/quick', {
      as: BOB,
      json: { text: 'Sneak in', tz: TZ, space: 'alice' },
      status: 403,
    })
    expect((await api('GET', `/api/tasks/team/${team.id}`, { as: BOB })).mine).toBe(false)
  })

  it('refuses to assign a personal task to someone else', async () => {
    await api('POST', '/api/tasks', {
      json: { title: 'x', assignee: 'bob', space: 'alice' },
      status: 400,
    })
    const t = await quick('Mine for now')
    await api('PATCH', `/api/tasks/alice/${t.id}`, { json: { assignee: BOB }, status: 400 })
    // Assigning yourself is fine.
    await api('PATCH', `/api/tasks/alice/${t.id}`, { json: { assignee: 'alice' } })
    // Moving a team task assigned to Bob into a personal space is refused too.
    const team = await quick('Bob does this +bob')
    await api('POST', `/api/tasks/team/${team.id}/move`, {
      json: { toSpace: 'alice' },
      status: 400,
    })
  })

  it('lists people, projects and filters', async () => {
    expect(await api('GET', '/api/tasks/people')).toEqual([
      { email: ALICE, name: 'Alice', handle: 'alice' },
      { email: BOB, name: 'Bob', handle: 'bob' },
    ])
    await quick('One #Ops')
    const two = await quick('Two #Ops')
    await quick('Three #Ops', { space: 'team' })
    await quick(`Four ${addDays(today(), 30)}`)
    await api('POST', `/api/tasks/alice/${two.id}/complete`, { json: { tz: TZ } })
    expect(await api('GET', '/api/tasks/projects')).toEqual([
      { space: 'team', name: 'Ops', open: 1 },
      { space: 'alice', name: 'Ops', open: 1 },
    ])
    const ops = await api('GET', '/api/tasks?project=Ops&space=alice&status=all')
    expect(ops.tasks.map((t: TaskView) => t.title)).toEqual(['One', 'Two'])
    const soon = await api(`GET`, `/api/tasks?due_before=${addDays(today(), 7)}`)
    expect(soon.tasks).toEqual([])
    const later = await api(`GET`, `/api/tasks?due_before=${addDays(today(), 30)}`)
    expect(later.tasks.map((t: TaskView) => t.title)).toEqual(['Four'])
    const after = await api(`GET`, `/api/tasks?due_after=${addDays(today(), 30)}`)
    expect(after.tasks.map((t: TaskView) => t.title)).toEqual(['Four'])
    expect((await api(`GET`, `/api/tasks?due_after=${addDays(today(), 31)}`)).tasks).toEqual([])
    const inbox = await api('GET', '/api/tasks?project=&mine=true')
    expect(inbox.tasks.map((t: TaskView) => t.title)).toEqual(['Four'])
    const done = await api(
      'GET',
      `/api/tasks?status=done&done_since=${new Date(Date.now() - 60_000).toISOString()}`,
    )
    expect(done.tasks.map((t: TaskView) => t.title)).toEqual(['Two'])
    const search = await api('GET', '/api/tasks?q=three')
    expect(search.tasks.map((t: TaskView) => t.title)).toEqual(['Three'])
  })
})

describe('meeting action items', () => {
  it('a task from an action item ticks it when completed; converted items leave from-meetings', async () => {
    const path = 'meetings/2026/11/acme.md'
    const note = [
      '---',
      'type: meeting',
      'title: Acme sync',
      'date: 2026-11-10T10:00:00Z',
      '---',
      '# Acme sync',
      '',
      '- [ ] Send the deck',
      '- [ ] Book the room',
      '',
    ].join('\n')
    await api('PUT', '/api/spaces/alice/file', { json: { path, content: note } })
    const saved = await readRemote('alice', path)
    const line = saved.split('\n').indexOf('- [ ] Send the deck') + 1

    // The note's body comes from the search index, not Git (ticking still checks Git).
    const reads = vi.spyOn(services.git, 'readFile')
    const before = await api('GET', '/api/tasks/from-meetings')
    expect(reads.mock.calls.filter(([, p]) => p === path)).toEqual([])
    reads.mockRestore()
    expect(before).toEqual([
      expect.objectContaining({
        space: 'alice',
        path,
        items: [
          { line, text: 'Send the deck' },
          { line: line + 1, text: 'Book the room' },
        ],
      }),
    ])

    const task = await api<TaskView>('POST', '/api/tasks/quick', {
      json: {
        text: 'Send the deck today',
        tz: TZ,
        source: { kind: 'meeting', space: 'alice', path, line, text: 'Send the deck' },
      },
      status: 201,
    })
    const after = await api('GET', '/api/tasks/from-meetings')
    expect(after[0].items).toEqual([{ line: line + 1, text: 'Book the room' }])

    await api('POST', `/api/tasks/alice/${task.id}/complete`, { json: { tz: TZ } })
    expect((await readRemote('alice', path)).split('\n')[line - 1]).toBe('- [x] Send the deck')
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|meetings: complete "Send the deck"`)

    // Reopening it unticks the line, and completing it again ticks it again.
    await api('POST', `/api/tasks/alice/${task.id}/reopen`)
    expect((await readRemote('alice', path)).split('\n')[line - 1]).toBe('- [ ] Send the deck')
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|meetings: reopen "Send the deck"`)
    await api('POST', `/api/tasks/alice/${task.id}/complete`, { json: { tz: TZ } })
    expect((await readRemote('alice', path)).split('\n')[line - 1]).toBe('- [x] Send the deck')

    // A note that moved on doesn't stop a completion.
    const other = await api<TaskView>('POST', '/api/tasks/quick', {
      json: {
        text: 'Book it',
        tz: TZ,
        source: { kind: 'meeting', space: 'alice', path, line: line + 5, text: 'Book the room' },
      },
      status: 201,
    })
    const done = await api('POST', `/api/tasks/alice/${other.id}/complete`, { json: { tz: TZ } })
    expect(done.status).toBe('done')
    // …nor a reopen.
    const reopened = await api('POST', `/api/tasks/alice/${other.id}/reopen`)
    expect(reopened.status).toBe('open')
  })
})

describe('ramble', () => {
  it('transcribes, then proposes one task per sentence without saving any', async () => {
    const result = await api('POST', `/api/tasks/ramble?tz=${encodeURIComponent(TZ)}`, {
      body: new Uint8Array(4000),
      type: 'audio/webm;codecs=opus',
    })
    expect(result.transcript).toBe(asr.text)
    expect(
      result.tasks.map(
        (t: { title: string; due?: string; project?: string; priority?: number }) => ({
          title: t.title,
          project: t.project,
          priority: t.priority,
          hasDue: t.due !== undefined,
        }),
      ),
    ).toEqual([
      { title: 'Call Sam', project: undefined, priority: undefined, hasDue: true },
      { title: 'Send the deck', project: 'Board', priority: 1, hasDue: true },
      { title: 'book flights', project: undefined, priority: undefined, hasDue: false },
    ])
    expect(asr.calls[0]?.keyterms).toContain('Hotsauce')
    expect((await api('GET', '/api/tasks?status=all')).tasks).toEqual([])
  })

  it('falls back to the transcript as one task when the model fails, and checks the audio', async () => {
    respond = () => {
      throw new Error('down')
    }
    asr.text = 'Remember the milk'
    const result = await api('POST', '/api/tasks/ramble', {
      body: new Uint8Array(100),
      type: 'audio/mp4',
    })
    expect(result.tasks.map((t: { title: string }) => t.title)).toEqual(['Remember the milk'])
    await api('POST', '/api/tasks/ramble', {
      body: new Uint8Array(10),
      type: 'text/plain',
      status: 415,
    })
    // 13 MB is over the API's general limit but within a ramble's 15 MB.
    await api('POST', '/api/tasks/ramble', {
      body: new Uint8Array(13 * 1024 * 1024),
      type: 'audio/webm',
    })
    await api('POST', '/api/tasks/ramble', {
      body: new Uint8Array(16 * 1024 * 1024),
      type: 'audio/webm',
      status: 413,
    })
  })
})

describe('ramble into sections (PLAN-ramble-sections R3)', () => {
  it('files into the list’s own sections only, and refuses a space the member can’t see', async () => {
    await api('POST', '/api/tasks/sections', {
      json: { space: 'team', project: 'Launch', sections: ['Draft'] },
    })
    respond = () => '<tasks>\nSend it /draft\nCall Sam /Nope\n</tasks>'
    const url = `/api/tasks/ramble?tz=${encodeURIComponent(TZ)}&space=team&project=Launch`
    const result = await api('POST', url, { body: new Uint8Array(4000), type: 'audio/webm' })
    expect(
      result.tasks.map((t: { title: string; section?: string }) => [t.title, t.section]),
    ).toEqual([
      ['Send it', 'Draft'],
      ['Call Sam', undefined],
    ])
    await api('POST', '/api/tasks/ramble?space=alice&project=', {
      as: BOB,
      body: new Uint8Array(4000),
      type: 'audio/webm',
      status: 403,
    })
  })
})

describe('Todoist import', () => {
  it('imports from the API with a token, once', async () => {
    todoist.pages = {
      projects: [
        [
          { id: 'p0', name: 'Inbox', inbox_project: true },
          { id: 'p1', name: 'Board' },
        ],
      ],
      sections: [[{ id: 's1', name: 'Prep', project_id: 'p1' }]],
      tasks: [
        [
          {
            id: 't1',
            content: 'Send deck',
            priority: 4,
            project_id: 'p1',
            section_id: 's1',
            labels: ['work'],
          },
          { id: 't2', content: 'Slides', priority: 1, project_id: 'p1', parent_id: 't1' },
        ],
        [
          {
            id: 't3',
            content: 'Water plants',
            project_id: 'p0',
            due: { date: '2026-11-13', is_recurring: true, string: 'every friday' },
          },
        ],
      ],
    }
    await api('POST', '/api/tasks/import/todoist', { json: { token: 'bad' }, status: 400 })
    const first = await api('POST', '/api/tasks/import/todoist', { json: { token: 'good-token' } })
    expect(first).toEqual({ imported: 3, skipped: 0, projects: ['Board'] })
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|tasks: import 3 from Todoist`)
    expect(todoist.requests.filter((r) => r.url.includes('/tasks'))).toHaveLength(3)

    const tasks: TaskView[] = (await api('GET', '/api/tasks')).tasks
    const byTitle = Object.fromEntries(tasks.map((t) => [t.title, t]))
    expect(byTitle['Send deck']).toMatchObject({
      priority: 1,
      project: 'Board',
      section: 'Prep',
      labels: ['work'],
    })
    expect(byTitle.Slides).toMatchObject({
      priority: 4,
      notes: '',
      parent: byTitle['Send deck']?.id,
    })
    expect(byTitle['Water plants']).toMatchObject({
      project: null,
      recur: 'every friday',
      due: '2026-11-13',
    })
    expect(byTitle['Water plants']?.source).toEqual({ kind: 'import', from: 'todoist', ref: 't3' })

    todoist.pages.tasks?.[1]?.push({ id: 't4', content: 'New one' })
    const second = await api('POST', '/api/tasks/import/todoist', { json: { token: 'good-token' } })
    expect(second).toEqual({ imported: 1, skipped: 3, projects: [] })
    // The token is in no file, commit or response.
    expect(JSON.stringify(second)).not.toContain('good-token')
  })

  it('imports a CSV export, once, and refuses access tokens', async () => {
    const csv = [
      'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE',
      'task,Plan offsite @travel,Venue first,1,1,Alice,,every month,en,America/New_York',
      'section,Logistics,,,,,,,,',
      'task,Book hotel,,4,1,Alice,,tomorrow,en,America/New_York',
      'task,"Ask about ""late"" checkout",,2,2,Alice,,,en,America/New_York',
    ].join('\n')
    const body = { csv, projectName: 'Offsite', tz: TZ }
    expect(await api('POST', '/api/tasks/import/todoist', { json: body })).toEqual({
      imported: 3,
      skipped: 0,
      projects: ['Offsite'],
    })
    const tasks: TaskView[] = (await api('GET', '/api/tasks?project=Offsite')).tasks
    const byTitle = Object.fromEntries(tasks.map((t) => [t.title, t]))
    expect(byTitle['Plan offsite']).toMatchObject({
      priority: 1,
      labels: ['travel'],
      recur: 'every month',
    })
    expect(byTitle['Book hotel']).toMatchObject({
      section: 'Logistics',
      labels: [],
      due: addDays(today(), 1),
    })
    expect(byTitle['Ask about "late" checkout']).toMatchObject({
      priority: 2,
      notes: '',
      parent: byTitle['Book hotel']?.id,
    })
    expect(await api('POST', '/api/tasks/import/todoist', { json: body })).toEqual({
      imported: 0,
      skipped: 3,
      projects: [],
    })

    const res = await call('POST', '/api/tokens', { as: ALICE, json: { name: 'agent' } })
    const { token } = (await res.json()) as { token: string }
    const withToken = await call('POST', '/api/tasks/import/todoist', { token, json: body })
    expect(withToken.status).toBe(403)
  })
})

describe('MCP tools', () => {
  async function connect(): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL('http://hearth.test/mcp'), {
      requestInit: { headers: { 'x-hearth-dev-user': ALICE } },
      fetch: async (input, init) => app.request(new Request(input, init)),
    })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(transport)
    return client
  }

  async function tool(client: Client, name: string, args: Record<string, unknown> = {}) {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult
    const first = result.content[0]
    const text = first?.type === 'text' ? first.text : ''
    return {
      isError: result.isError === true,
      text,
      value: result.isError ? null : JSON.parse(text),
    }
  }

  it('adds, discovers and detaches children through MCP', async () => {
    const client = await connect()
    const parent = (await tool(client, 'add_task', { text: 'Parent #Launch /Ready', tz: TZ })).value
    const child = (
      await tool(client, 'add_task', { text: 'Child', space: 'alice', parent: parent.id, tz: TZ })
    ).value
    expect(child).toMatchObject({ parent: parent.id, project: 'Launch', section: 'Ready' })
    expect((await tool(client, 'list_tasks', { parent: parent.id })).value).toMatchObject([
      { id: child.id },
    ])
    expect((await tool(client, 'list_tasks', { parent: '' })).value).toMatchObject([
      { id: parent.id, subtasks: [{ id: child.id }] },
    ])
    expect(
      (await tool(client, 'update_task', { space: 'alice', id: child.id, parent: null })).value
        .parent,
    ).toBeNull()
    await client.close()
  })

  it('lists, adds, updates and completes tasks, and searches them', async () => {
    const client = await connect()
    const added = await tool(client, 'add_task', {
      text: 'Send deck fri p2 #Board',
      section: 'Design',
      notes: 'The Q4 numbers',
      tz: TZ,
    })
    expect(added.value).toMatchObject({
      title: 'Send deck',
      priority: 2,
      project: 'Board',
      notes: 'The Q4 numbers',
      source: { kind: 'mcp' },
      section: 'Design',
    })
    const log = await runGit(bare('alice'), ['log', '-1', '--format=%an <%ae>|%B', 'main'])
    expect(log).toContain(`Alice <${ALICE}>|tasks: create "Send deck"`)
    expect(log).toContain('Hotsauce-Via: mcp')

    expect((await tool(client, 'list_tasks', { section: 'Other' })).value).toEqual([])
    const listed = await tool(client, 'list_tasks')
    expect(listed.value.map((t: TaskView) => t.title)).toEqual(['Send deck'])

    const updated = await tool(client, 'update_task', {
      space: 'alice',
      id: added.value.id,
      priority: 1,
      project: null,
    })
    expect(updated.value).toMatchObject({ priority: 1, project: null })

    const done = await tool(client, 'complete_task', { space: 'alice', id: added.value.id })
    expect(done.value.status).toBe('done')
    expect((await tool(client, 'list_tasks')).value).toEqual([])
    expect((await tool(client, 'list_tasks', { status: 'done' })).value).toHaveLength(1)

    const found = await tool(client, 'search', { query: 'Q4 numbers', kind: 'task' })
    expect(found.value).toEqual([
      expect.objectContaining({ space: 'alice', path: added.value.path, title: 'Send deck' }),
    ])
    expect((await tool(client, 'search', { query: 'Q4 numbers', kind: 'docs' })).value).toEqual([])

    const bobTask = await quick('Bob private', { as: BOB })
    const refused = await tool(client, 'complete_task', { space: 'bob', id: bobTask.id })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/^forbidden:/)
    await client.close()
  })
})

describe('index', () => {
  it('a full reindex picks tasks up as kind task', async () => {
    const t = await quick('Reindex me')
    services.index.reindexSpace('alice', [])
    expect(services.index.getFile('alice', t.path)).toBeNull()
    await services.indexer.full('alice')
    expect(services.index.getFile('alice', t.path)).toMatchObject({
      kind: 'task',
      title: 'Reindex me',
    })
    expect((await api('GET', '/api/tasks')).tasks.map((x: TaskView) => x.title)).toEqual([
      'Reindex me',
    ])
  })
})

it('saves, filters and clears sections on changing projects', async () => {
  const task = await quick('Review #Launch /Prep')
  expect(task.section).toBe('Prep')
  expect(await readRemote(task.space, task.path)).toContain('section: Prep')
  const path = `/api/tasks/${task.space}/${task.id}`
  await api('PATCH', path, { json: { section: 'Next up' } })
  expect((await api('GET', '/api/tasks?section=Prep')).tasks).toEqual([])
  expect((await api('GET', '/api/tasks?section=Next%20up')).tasks).toMatchObject([{ id: task.id }])
  expect(await api('PATCH', path, { json: { project: 'Ops' } })).toMatchObject({ section: null })
})

it('shares project sections but keeps layout private and moves tasks out on removal', async () => {
  const path = '/api/tasks/sections'
  const scope = { space: 'team', project: 'Launch' }
  const save = (body: object) => api('POST', path, { json: { ...scope, ...body } })
  await save({ sections: ['Draft', 'Empty'], layout: 'board' })
  const read = (as: string) => api('GET', `${path}?space=team&project=Launch`, { as })
  expect(await read(BOB)).toMatchObject({ layout: 'list', sections: ['Draft', 'Empty'] })
  expect(await read(ALICE)).toMatchObject({ layout: 'board' })
  const task = await quick('Send #Launch /Draft', { space: 'team' })
  await save({ sections: ['Empty', 'Ready'], from: 'Draft', to: 'Ready' })
  expect((await api('GET', `/api/tasks/team/${task.id}`)).section).toBe('Ready')
  await save({ sections: ['Empty'], from: 'Ready', to: null })
  expect((await api('GET', `/api/tasks/team/${task.id}`)).section).toBeNull()
  expect(await read(BOB)).toMatchObject({ sections: ['Empty'] })
  await api('GET', `${path}?space=alice&project=Launch`, { as: BOB, status: 403 })
})

it('reads a personal list’s sections and layout in one git process, with the same answer', async () => {
  const url = '/api/tasks/sections'
  await api('POST', url, {
    json: { space: 'alice', project: 'Home', sections: ['Now', 'Later'], layout: 'board' },
  })
  const get = () => api('GET', `${url}?space=alice&project=Home`)
  const before = await get()
  expect(before).toEqual({
    sections: ['Now', 'Later'],
    layout: 'board',
    revision: expect.any(String),
  })
  const { result, calls } = await countGitSpawns(get)
  expect(result).toEqual(before)
  expect(calls).toHaveLength(1)
  // Neither file yet: the same empty answer.
  const empty = await countGitSpawns(() => api('GET', `${url}?space=alice&project=Other`))
  expect(empty.result).toEqual({ sections: [], layout: 'list', revision: null })
  expect(empty.calls).toHaveLength(1)
})

it('retains the last empty section after reindex and rejects stale edits before changing tasks', async () => {
  const a = await quick('One /Prep')
  const b = await quick('Two /Prep')
  const scope = { space: 'alice', project: '' }
  const url = '/api/tasks/sections'
  const get = () => api('GET', `${url}?space=alice&project=`)
  const before = await get()
  expect(before.revision).toBeTruthy()
  await api('POST', url, { json: { ...scope, sections: ['Prep', 'Later'] } })
  await api('POST', url, {
    status: 409,
    json: { ...scope, revision: before.revision, sections: ['Later'], from: 'Prep', to: null },
  })
  for (const task of [a, b]) {
    const path = `/api/tasks/alice/${task.id}`
    expect((await api('GET', path)).section).toBe('Prep')
    await api('PATCH', path, { json: { section: 'New' } })
  }
  services.index.reindexSpace('alice', [])
  await services.indexer.full('alice')
  expect((await get()).sections).toEqual(['Prep', 'Later', 'New'])
})

describe.each(['create', 'move'] as const)('concurrent section membership: %s', (operation) => {
  it.each(['Ready', null])(
    'refuses a partial rename/removal to %s and succeeds on retry',
    async (to) => {
      const first = await quick('First #Launch /Draft', { space: 'team' })
      const other = operation === 'move' ? await quick('Other #Launch', { space: 'team' }) : null
      const scope = { space: 'team', project: 'Launch' }
      const url = '/api/tasks/sections'
      const get = () => api('GET', `${url}?space=team&project=Launch`)
      const before = await get()
      const commit = services.git.commit.bind(services.git)
      let late: TaskView | undefined
      let injected = false
      vi.spyOn(services.git, 'commit').mockImplementation(async (space, args) => {
        if (!injected && args.message === 'tasks: arrange sections') {
          injected = true
          late = other
            ? await api('PATCH', `/api/tasks/team/${other.id}`, { json: { section: 'Draft' } })
            : await quick('Late #Launch /Draft', { space: 'team' })
        }
        return commit(space, args)
      })
      const change = {
        ...scope,
        revision: before.revision,
        sections: to ? [to] : [],
        from: 'Draft',
        to,
      }
      await api('POST', url, { status: 409, json: change })
      expect(injected).toBe(true)
      for (const task of [first, late]) {
        expect(task).toBeDefined()
        expect((await api('GET', `/api/tasks/team/${task?.id}`)).section).toBe('Draft')
      }
      expect((await get()).sections).toEqual(['Draft'])
      await api('POST', url, { json: { ...change, revision: (await get()).revision } })
      for (const task of [first, late])
        expect((await api('GET', `/api/tasks/team/${task?.id}`)).section).toBe(to)
      expect((await get()).sections).toEqual(to ? [to] : [])
    },
  )
})

it('renames completed members from Git even before the search index catches up', async () => {
  await quick('First #Launch /Draft', { space: 'team' })
  const task = await quick('Completed #Launch', { space: 'team' })
  await api('POST', `/api/tasks/team/${task.id}/complete`, { json: { tz: TZ } })
  const file = await services.git.readFile('team', task.path)
  await services.git.commit('team', {
    changes: [{ path: task.path, content: patchFrontmatter(file.content, { section: 'Draft' }) }],
    author: { name: 'Alice', email: ALICE },
    message: 'Outside task assignment before indexing',
  })
  expect(services.index.getFile('team', task.path)?.frontmatter?.section).toBeUndefined()
  await api('POST', '/api/tasks/sections', {
    json: { space: 'team', project: 'Launch', sections: ['Ready'], from: 'Draft', to: 'Ready' },
  })
  expect(await api('GET', `/api/tasks/team/${task.id}`)).toMatchObject({
    section: 'Ready',
    status: 'done',
  })
})

describe('one level of subtasks', () => {
  const child = (parent: TaskView, title: string, more: object = {}) =>
    api<TaskView>('POST', '/api/tasks', {
      status: 201,
      json: { title, space: parent.space, parent: parent.id, ...more },
    })

  it('keeps parent ids in Git, discovers children, and rejects cycles, depth and cross-space links', async () => {
    const parent = await quick('Launch #Pilot /Draft')
    const sub = await child(parent, 'Write the announcement')
    expect(sub).toMatchObject({ parent: parent.id, project: 'Pilot', section: 'Draft' })
    expect(await readRemote(sub.space, sub.path)).toContain(`parent: ${parent.id}`)
    expect(
      (await api('GET', `/api/tasks?space=${parent.space}&parent=${parent.id}`)).tasks,
    ).toMatchObject([{ id: sub.id }])
    expect((await api('GET', `/api/tasks/${parent.space}/${parent.id}`)).subtasks).toMatchObject([
      { id: sub.id },
    ])
    await api('PATCH', `/api/tasks/${parent.space}/${parent.id}`, {
      status: 400,
      json: { parent: sub.id },
    })
    await api('PATCH', `/api/tasks/${sub.space}/${sub.id}`, {
      status: 400,
      json: { parent: sub.id },
    })
    await api('POST', '/api/tasks', {
      status: 400,
      json: { title: 'Too deep', space: sub.space, parent: sub.id },
    })
    await api('POST', '/api/tasks', {
      status: 404,
      json: { title: 'Wrong space', space: 'team', parent: parent.id },
    })
    await api('PATCH', `/api/tasks/${parent.space}/${parent.id}`, {
      json: { project: 'Next', section: 'Ready' },
    })
    expect(await api('GET', `/api/tasks/${sub.space}/${sub.id}`)).toMatchObject({
      project: 'Next',
      section: 'Ready',
    })
    await api('PATCH', `/api/tasks/${sub.space}/${sub.id}`, { json: { parent: null } })
    expect((await api('GET', `/api/tasks/${parent.space}/${parent.id}`)).subtasks).toEqual([])
  })

  it.each([false, true])(
    'keeps a concurrently attached child with its parent when a move stops (destination child: %s)',
    async (attachAtDestination) => {
      const parent = await quick('Moving parent')
      const commit = services.git.commit.bind(services.git)
      let sourceChild: TaskView | undefined
      let targetChild: TaskView | undefined
      vi.spyOn(services.git, 'commit').mockImplementation(async (space, args) => {
        if (args.changes.some((c) => c.path === parent.path && c.content === null)) {
          if (space === 'alice' && !sourceChild)
            sourceChild = await child(parent, 'Attached while moving')
          if (space === 'team' && attachAtDestination && !targetChild)
            targetChild = await child({ ...parent, space: 'team' }, 'Attached to the copy')
        }
        return commit(space, args)
      })
      await api('POST', `/api/tasks/alice/${parent.id}/move`, {
        status: 409,
        json: { toSpace: 'team' },
      })
      expect(await api('GET', `/api/tasks/alice/${parent.id}`)).toMatchObject({
        subtasks: [{ id: sourceChild?.id }],
      })
      if (attachAtDestination)
        expect(await api('GET', `/api/tasks/team/${parent.id}`)).toMatchObject({
          subtasks: [{ id: targetChild?.id }],
        })
      else await api('GET', `/api/tasks/team/${parent.id}`, { status: 404 })
    },
  )

  it('keeps a destination family consistent when the source project changes during a move', async () => {
    const parent = await quick('Moving parent #Original')
    const commit = services.git.commit.bind(services.git)
    let injected = false
    vi.spyOn(services.git, 'commit').mockImplementation(async (space, args) => {
      const result = await commit(space, args)
      if (
        !injected &&
        space === 'team' &&
        args.changes.some((c) => c.path === parent.path && c.content)
      ) {
        injected = true
        await api('PATCH', `/api/tasks/alice/${parent.id}`, { json: { project: 'Revised' } })
        await child({ ...parent, space: 'team' }, 'Destination child')
      }
      return result
    })
    await api('POST', `/api/tasks/alice/${parent.id}/move`, {
      status: 409,
      json: { toSpace: 'team' },
    })
    expect(await api('GET', `/api/tasks/alice/${parent.id}`)).toMatchObject({ project: 'Revised' })
    expect(await api('GET', `/api/tasks/team/${parent.id}`)).toMatchObject({
      project: 'Original',
      subtasks: [{ project: 'Original' }],
    })
  })

  it('completes the family atomically and Undo reopens only the children it completed', async () => {
    const parent = await quick('Prepare the launch')
    const open = await child(parent, 'Open child')
    const done = await child(parent, 'Already done')
    await api('POST', `/api/tasks/${done.space}/${done.id}/complete`, { json: { tz: TZ } })
    const completed = await api('POST', `/api/tasks/${parent.space}/${parent.id}/complete`, {
      json: { tz: TZ },
    })
    expect(completed).toMatchObject({ status: 'done', completionId: expect.any(String) })
    expect(completed.subtasks.map((t: TaskView) => t.status)).toEqual(['done', 'done'])
    await api('PATCH', `/api/tasks/${open.space}/${open.id}`, { json: { notes: 'A later note' } })
    const undone = await api('POST', `/api/tasks/${parent.space}/${parent.id}/undo-completion`, {
      json: { completionId: completed.completionId },
    })
    expect(undone.status).toBe('open')
    expect(await api('GET', `/api/tasks/${open.space}/${open.id}`)).toMatchObject({
      status: 'open',
      notes: 'A later note',
    })
    expect((await api('GET', `/api/tasks/${done.space}/${done.id}`)).status).toBe('done')
    await api('POST', `/api/tasks/${parent.space}/${parent.id}/undo-completion`, {
      status: 409,
      json: { completionId: completed.completionId },
    })
  })

  it('reopens all children for a repeating parent and restores the precise state on Undo', async () => {
    const parent = await quick('Weekly checks every week')
    const done = await child(parent, 'Finished check')
    const open = await child(parent, 'Pending check')
    await api('POST', `/api/tasks/${done.space}/${done.id}/complete`, { json: { tz: TZ } })
    const next = await api('POST', `/api/tasks/${parent.space}/${parent.id}/complete`, {
      json: { tz: TZ },
    })
    expect(next.status).toBe('open')
    expect(next.due).not.toBe(parent.due)
    expect(next.subtasks.map((t: TaskView) => t.status)).toEqual(['open', 'open'])
    const restored = await api('POST', `/api/tasks/${parent.space}/${parent.id}/undo-completion`, {
      json: { completionId: next.completionId },
    })
    expect(restored.due).toBe(parent.due)
    expect((await api('GET', `/api/tasks/${done.space}/${done.id}`)).status).toBe('done')
    expect((await api('GET', `/api/tasks/${open.space}/${open.id}`)).status).toBe('open')
  })

  it('trashes a whole family in one commit and leaves unrelated tasks intact', async () => {
    const parent = await quick('Family to remove')
    const sub = await child(parent, 'Child to remove')
    const kept = await quick('Keep this task')
    await api('DELETE', `/api/tasks/${parent.space}/${parent.id}`, { status: 204 })
    for (const task of [parent, sub]) {
      await api('GET', `/api/tasks/${task.space}/${task.id}`, { status: 404 })
      expect(
        await readRemote(
          task.space,
          `.trash/${new Date().toISOString().slice(0, 10)}/${task.path}`,
        ),
      ).toContain(task.title)
    }
    expect((await api('GET', `/api/tasks/${kept.space}/${kept.id}`)).title).toBe(kept.title)
  })

  it('resolves out-of-order Todoist parents, flattens deeper trees and updates stable references without deleting absent rows', async () => {
    todoist.pages = {
      projects: [[{ id: 'p', name: 'Imported launch' }]],
      sections: [[]],
      tasks: [
        [
          { id: 'child', parent_id: 'parent', content: 'Child first', project_id: 'p' },
          { id: 'grandchild', parent_id: 'child', content: 'Deep child', project_id: 'p' },
          { id: 'parent', content: 'Parent last', project_id: 'p' },
        ],
      ],
    }
    expect(
      (await api('POST', '/api/tasks/import/todoist', { json: { token: 'good-token' } })).imported,
    ).toBe(3)
    const imported: TaskView[] = (await api('GET', '/api/tasks?project=Imported%20launch')).tasks
    const parent = imported.find((t) => t.title === 'Parent last')
    const childTask = imported.find((t) => t.title === 'Child first')
    expect(parent).toBeDefined()
    for (const task of imported.filter((t) => t.id !== parent?.id))
      expect(task.parent).toBe(parent?.id)
    todoist.pages.tasks = [
      [
        {
          id: 'child',
          parent_id: 'parent',
          content: 'Child revised',
          description: 'New notes',
          project_id: 'p',
        },
      ],
    ]
    expect(
      await api('POST', '/api/tasks/import/todoist', { json: { token: 'good-token' } }),
    ).toMatchObject({ imported: 0, updated: 1 })
    expect(await api('GET', `/api/tasks/alice/${childTask?.id}`)).toMatchObject({
      title: 'Child revised',
      notes: 'New notes',
      parent: parent?.id,
    })
    expect((await api('GET', '/api/tasks?project=Imported%20launch')).tasks).toHaveLength(3)
    todoist.pages.projects = [[{ id: 'p', name: 'Moved import' }]]
    todoist.pages.tasks = [[{ id: 'parent', content: 'Parent renamed', project_id: 'p' }]]
    await api('POST', '/api/tasks/import/todoist', { json: { token: 'good-token' } })
    expect((await api('GET', '/api/tasks?project=Moved%20import')).tasks).toHaveLength(3)
    await api('POST', `/api/tasks/alice/${parent?.id}/complete`, { json: { tz: TZ } })
    todoist.pages.tasks = [
      [{ id: 'new-child', parent_id: 'parent', content: 'New open child', project_id: 'p' }],
    ]
    await api('POST', '/api/tasks/import/todoist', { json: { token: 'good-token' } })
    expect(await api('GET', `/api/tasks/alice/${parent?.id}`)).toMatchObject({
      status: 'open',
      subtasks: expect.arrayContaining([
        expect.objectContaining({ title: 'New open child', status: 'open' }),
      ]),
    })
  })

  it('rejects cyclic import references before writing any task', async () => {
    todoist.pages.tasks = [
      [
        { id: 'a', parent_id: 'b', content: 'A' },
        { id: 'b', parent_id: 'a', content: 'B' },
      ],
    ]
    await api('POST', '/api/tasks/import/todoist', { status: 400, json: { token: 'good-token' } })
    expect((await api('GET', '/api/tasks')).tasks).toEqual([])
  })
})
