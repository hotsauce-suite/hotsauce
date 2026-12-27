import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import type { Principal } from '../../src/auth/index.js'
import { loadConfig } from '../../src/config.js'
import type { CalendarEvent, CalendarSource } from '../../src/meetings/calendar/types.js'
import { DISMISSED_PATH, FakeLLM, type LLMRequest } from '../../src/meetings/index.js'
import type { MeetingPrep } from '../../src/people/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

// Folders in Meetings (docs/PLAN-meeting-folders.md R1–R5, R7).

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const DANA = 'dana@acme.com'

/** A calendar the test fills; `fail` makes it refuse as a missing grant does. */
class TestCalendar implements CalendarSource {
  events: CalendarEvent[] = []
  fail: Error | null = null
  async upcoming(_p: Principal, range: { from: string; to: string }): Promise<CalendarEvent[]> {
    if (this.fail) throw this.fail
    return this.events.filter((e) => e.end > range.from && e.start < range.to)
  }
}

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let calendar: TestCalendar
const llmCalls: LLMRequest[] = []

beforeEach(async () => {
  root = await makeTempDir('hotsauce-folders-')
  calendar = new TestCalendar()
  llmCalls.length = 0
  services = createServices(
    loadConfig({
      NODE_ENV: 'test',
      AUTH_MODE: 'dev',
      HOST_KIND: 'local',
      DATA_DIR: join(root, 'data'),
      LOCAL_HOST_DIR: join(root, 'remotes'),
      ALLOWED_EMAIL_DOMAINS: 'example.test',
    }),
    {
      calendar,
      llm: new FakeLLM((req) => {
        llmCalls.push(req)
        return '{}'
      }),
    },
  )
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', ALICE)
  await call('GET', '/api/me', BOB)
})

afterEach(async () => {
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

async function call(method: string, url: string, as = ALICE, json?: unknown): Promise<Response> {
  return app.request(url, {
    method,
    headers: {
      'x-hearth-dev-user': as,
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  })
}

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(method: string, url: string, as = ALICE, json?: unknown): Promise<T> {
  const res = await call(method, url, as, json)
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBeLessThan(300)
  return (text ? JSON.parse(text) : null) as T
}

const meetingNote = (o: {
  title: string
  date: string
  attendees: string[]
  series?: string
  event?: string
  body: string
}) =>
  [
    '---',
    'type: meeting',
    `title: ${o.title}`,
    `date: ${o.date}`,
    'attendees:',
    ...o.attendees.map((a) => `  - ${a}`),
    ...(o.series ? [`calendar_series_id: ${o.series}`] : []),
    ...(o.event ? [`calendar_event_id: ${o.event}`] : []),
    '---',
    `# ${o.title}`,
    '',
    o.body,
    '',
  ].join('\n')

const write = (space: string, path: string, content: string, as = ALICE) =>
  api('PUT', `/api/spaces/${space}/file`, as, { path, content })

const note = (title: string, attendees: string[], extra: string[] = []) =>
  meetingNote({
    title,
    date: '2026-11-03T10:00:00Z',
    attendees,
    body: 'Notes.',
  }).replace(
    'type: meeting',
    ['type: meeting', `transcript: ${slug(title)}.transcript.md`, ...extra].join('\n'),
  )
const slug = (t: string) => t.toLowerCase().replace(/\s+/g, '-')

async function addMeeting(
  space: string,
  dir: string,
  title: string,
  attendees: string[],
  extra: string[] = [],
) {
  const path = `${dir}/${slug(title)}.md`
  await write(space, path, note(title, attendees, extra))
  await write(space, `${dir}/${slug(title)}.transcript.md`, `# ${title}: transcript\n\nMe: hello\n`)
  return path
}

const exists = async (space: string, path: string) =>
  (await call('GET', `/api/spaces/${space}/file?path=${encodeURIComponent(path)}`)).status === 200

describe('meeting folders', () => {
  it('R1, R2: lists folders with counts, empty ones too, never the years', async () => {
    await addMeeting('team', 'meetings/2026/11', 'Loose', [BOB])
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Hiring' })
    await addMeeting('team', 'meetings/Acme/2026/11', 'Acme one', [DANA])
    const folders = await api('GET', '/api/meetings/folders')
    expect(folders).toEqual([
      { space: 'team', name: 'Acme', count: 1 },
      { space: 'team', name: 'Hiring', count: 0 },
    ])
    const taken = await call('POST', '/api/meetings/folders', ALICE, {
      space: 'team',
      name: 'Acme',
    })
    expect(taken.status).toBe(409)
    const year = await call('POST', '/api/meetings/folders', ALICE, { space: 'team', name: '2027' })
    expect(year.status).toBe(400)
    const slash = await call('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'a/b' })
    expect(slash.status).toBe(400)
  })

  it('R3, R5: files a meeting with its transcript, keeps YYYY/MM, and back out', async () => {
    const path = await addMeeting('team', 'meetings/2026/11', 'Acme sync', [DANA])
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    const moved = await api('POST', '/api/meetings/move', ALICE, {
      space: 'team',
      path,
      folder: 'Acme',
    })
    expect(moved.path).toBe('meetings/Acme/2026/11/acme-sync.md')
    expect(await exists('team', 'meetings/Acme/2026/11/acme-sync.transcript.md')).toBe(true)
    expect(await exists('team', path)).toBe(false)
    const list = await api('GET', '/api/meetings')
    expect(list.map((m: { path: string; folder: string | null }) => [m.path, m.folder])).toEqual([
      ['meetings/Acme/2026/11/acme-sync.md', 'Acme'],
    ])
    expect(list[0].hasTranscript).toBe(true)
    const back = await api('POST', '/api/meetings/move', ALICE, {
      space: 'team',
      path: moved.path,
      folder: null,
    })
    expect(back.path).toBe(path)
    expect(await exists('team', 'meetings/2026/11/acme-sync.transcript.md')).toBe(true)
  })

  it('R3: refuses a missing folder, a folder of another space, and a doc', async () => {
    const path = await addMeeting('team', 'meetings/2026/11', 'Acme sync', [DANA])
    const missing = await call('POST', '/api/meetings/move', ALICE, {
      space: 'team',
      path,
      folder: 'Nope',
    })
    expect(missing.status).toBe(404)
    await write('team', 'docs/plan.md', '# Plan\n')
    const doc = await call('POST', '/api/meetings/move', ALICE, {
      space: 'team',
      path: 'docs/plan.md',
      folder: null,
    })
    expect(doc.status).toBe(404)
    const me = await api('GET', '/api/me', BOB)
    const bobs = me.spaces.find((s: { kind: string }) => s.kind === 'personal').name
    const forbidden = await call('POST', '/api/meetings/folders', ALICE, { space: bobs, name: 'X' })
    expect(forbidden.status).toBe(403)
  })

  it('R4: rename moves the folder; remove puts every meeting back unfiled', async () => {
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    await addMeeting('team', 'meetings/Acme/2026/11', 'Acme one', [DANA])
    await addMeeting('team', 'meetings/Acme/2026/10', 'Acme two', [DANA])
    await api('POST', '/api/meetings/folders/rename', ALICE, {
      space: 'team',
      name: 'Acme',
      to: 'Acme Corp',
    })
    expect(await api('GET', '/api/meetings/folders')).toEqual([
      { space: 'team', name: 'Acme Corp', count: 2 },
    ])
    const removed = await api('POST', '/api/meetings/folders/remove', ALICE, {
      space: 'team',
      name: 'Acme Corp',
    })
    expect(removed.moved).toBe(2)
    expect(await api('GET', '/api/meetings/folders')).toEqual([])
    const paths = (await api('GET', '/api/meetings')).map((m: { path: string }) => m.path).sort()
    expect(paths).toEqual(['meetings/2026/10/acme-two.md', 'meetings/2026/11/acme-one.md'])
    expect(await exists('team', 'meetings/2026/10/acme-two.transcript.md')).toBe(true)
  })

  it('R7: suggests a folder from earlier filing, and a ✕ keeps it away for everyone', async () => {
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    await addMeeting('team', 'meetings/Acme/2026/11', 'Acme one', [ALICE, DANA])
    await addMeeting('team', 'meetings/Acme/2026/10', 'Acme two', [BOB, DANA])
    const open = await addMeeting(
      'team',
      'meetings/2026/12',
      'Dana catch-up',
      [ALICE, DANA],
      ['id: 01JFOLDERSUGGEST0000000000'],
    )
    expect(await api('GET', '/api/meetings/suggestions')).toEqual([
      { space: 'team', path: open, folder: 'Acme' },
    ])
    await api('POST', '/api/meetings/suggestions/dismiss', BOB, {
      space: 'team',
      path: open,
      folder: 'Acme',
    })
    expect(await api('GET', '/api/meetings/suggestions')).toEqual([])
    expect(await api('GET', '/api/meetings/suggestions', BOB)).toEqual([])
  })

  it('suggestions read the kept ✕ answers from git once, and a ✕ shows at once', async () => {
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    await addMeeting('team', 'meetings/Acme/2026/11', 'Acme one', [ALICE, DANA])
    await addMeeting('team', 'meetings/Acme/2026/10', 'Acme two', [BOB, DANA])
    const open = await addMeeting(
      'team',
      'meetings/2026/12',
      'Dana catch-up',
      [ALICE, DANA],
      ['id: 01JFOLDERSUGGEST0000000000'],
    )
    // Indexed, as the first poll leaves a new space: nothing is cached before that.
    const personal = (await services.spaces.visibleSpaces({ email: ALICE } as never)).find(
      (s) => s.kind === 'personal',
    )?.name
    if (personal) await services.syncer.afterHeadChanged(personal)
    const suggestions = () => api('GET', '/api/meetings/suggestions')
    const first = await countGitSpawns(suggestions)
    expect(first.result).toEqual([{ space: 'team', path: open, folder: 'Acme' }])
    const second = await countGitSpawns(suggestions)
    expect(second.result).toEqual(first.result)
    expect(second.calls).toEqual([])
    await api('POST', '/api/meetings/suggestions/dismiss', BOB, {
      space: 'team',
      path: open,
      folder: 'Acme',
    })
    expect(await suggestions()).toEqual([])
    expect((await countGitSpawns(suggestions)).calls).toEqual([])
  })

  it('a ✕ file that fails to read suggests nothing for that call, and is never kept as none', async () => {
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    await addMeeting('team', 'meetings/Acme/2026/11', 'Acme one', [ALICE, DANA])
    await addMeeting('team', 'meetings/Acme/2026/10', 'Acme two', [BOB, DANA])
    const open = await addMeeting(
      'team',
      'meetings/2026/12',
      'Dana catch-up',
      [ALICE, DANA],
      ['id: 01JFOLDERSUGGEST0000000000'],
    )
    await api('POST', '/api/meetings/suggestions/dismiss', BOB, {
      space: 'team',
      path: open,
      folder: 'Acme',
    })
    const readFile = services.git.readFile.bind(services.git)
    let failed = 0
    const spy = vi.spyOn(services.git, 'readFile').mockImplementation((space, path, ref) => {
      if (space === 'team' && path === DISMISSED_PATH && failed++ === 0) {
        return Promise.reject(new Error('git died'))
      }
      return readFile(space, path, ref)
    })
    try {
      // Unreadable: that space suggests nothing for this call, so the ✕'d one doesn't come back…
      expect(await api('GET', '/api/meetings/suggestions')).toEqual([])
      // …and only for that call: the next one reads git again, still keeping the ✕ (not cached).
      expect(await api('GET', '/api/meetings/suggestions')).toEqual([])
      expect(failed).toBe(2)
    } finally {
      spy.mockRestore()
    }
  })

  it('review: two quick ✕ answers both stick', async () => {
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    const a = await addMeeting('team', 'meetings/2026/12', 'First', [DANA])
    const b = await addMeeting('team', 'meetings/2026/11', 'Second', [DANA])
    await Promise.all(
      [a, b].map((path) =>
        api('POST', '/api/meetings/suggestions/dismiss', ALICE, {
          space: 'team',
          path,
          folder: 'Acme',
        }),
      ),
    )
    const kept = await api(
      'GET',
      `/api/spaces/team/file?path=${encodeURIComponent('.hearth/meetings/folder-suggestions.yaml')}`,
    )
    expect(kept.content.match(/folder: Acme/g)).toHaveLength(2)
  })

  it('review: case-only duplicates are refused; older folders with other names still work', async () => {
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    const dup = await call('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'acme' })
    expect(dup.status).toBe(409)
    // A folder made through Docs, with a # the new-name rules refuse.
    await write('team', 'meetings/Project #7/.gitkeep', '')
    const path = await addMeeting('team', 'meetings/2026/12', 'Seven', [DANA])
    const moved = await api('POST', '/api/meetings/move', ALICE, {
      space: 'team',
      path,
      folder: 'Project #7',
    })
    expect(moved.path).toBe('meetings/Project #7/2026/12/seven.md')
    await api('POST', '/api/meetings/folders/remove', ALICE, { space: 'team', name: 'Project #7' })
    expect(await exists('team', 'meetings/2026/12/seven.md')).toBe(true)
  })

  it('review: remove refuses up front when a meeting would land on another', async () => {
    await api('POST', '/api/meetings/folders', ALICE, { space: 'team', name: 'Acme' })
    await addMeeting('team', 'meetings/Acme/2026/11', 'Same', [DANA])
    await addMeeting('team', 'meetings/2026/11', 'Same', [DANA])
    const res = await call('POST', '/api/meetings/folders/remove', ALICE, {
      space: 'team',
      name: 'Acme',
    })
    expect(res.status).toBe(409)
    expect(await exists('team', 'meetings/Acme/2026/11/same.md')).toBe(true)
  })
})
