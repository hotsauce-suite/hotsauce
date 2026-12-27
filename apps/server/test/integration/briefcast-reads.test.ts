import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import type { Principal } from '../../src/auth/index.js'
import { FakeSpeaker } from '../../src/briefcast/index.js'
import { loadConfig } from '../../src/config.js'
import {
  type CalendarEvent,
  type CalendarSource,
  FakeLLM,
  scriptedResponse,
} from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Every git process the server starts, by the clone it runs in, while `counting` is on.
const spawns = vi.hoisted(() => ({ counting: false, byDir: new Map<string, number>() }))
vi.mock('../../src/git/run-git.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/git/run-git.js')>()
  const count = (cwd: string) => {
    if (spawns.counting) spawns.byDir.set(cwd, (spawns.byDir.get(cwd) ?? 0) + 1)
  }
  return {
    ...real,
    runGit: (...args: Parameters<typeof real.runGit>) => {
      count(args[0])
      return real.runGit(...args)
    },
    runGitBuffer: (...args: Parameters<typeof real.runGitBuffer>) => {
      count(args[0])
      return real.runGitBuffer(...args)
    },
    runGitBatch: (...args: Parameters<typeof real.runGitBatch>) => {
      count(args[0])
      return real.runGitBatch(...args)
    },
  }
})

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const PRIYA = 'priya@northwind.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let llm: FakeLLM
let events: CalendarEvent[]
let now: Date

const calendar: CalendarSource = {
  async upcoming(principal: Principal, range) {
    return events.filter(
      (e) =>
        e.attendees.some((a) => a.email === principal.email) &&
        Date.parse(e.end) > Date.parse(range.from) &&
        Date.parse(e.start) < Date.parse(range.to),
    )
  },
}

beforeEach(async () => {
  root = await makeTempDir('hotsauce-briefcast-reads-')
  now = new Date()
  events = []
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    ORG_NAME: 'Example Co',
    PUBLIC_URL: 'https://hearth.example.test',
    BRIEF_REFRESH_GAP_SECONDS: '0',
    AUDIO_STORE: 'local',
  })
  llm = new FakeLLM((req) => scriptedResponse(req))
  services = createServices(config, {
    llm,
    speaker: new FakeSpeaker(),
    calendar,
    briefcastNow: () => now,
  })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  for (const as of [ALICE, BOB]) {
    await app.request('/api/me', { headers: { 'x-hearth-dev-user': as } })
  }
})

afterEach(async () => {
  spawns.counting = false
  await services.briefcasts.close()
  await services.briefs.close()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

async function put(space: string, path: string, content: string, as: string): Promise<void> {
  const res = await app.request(`/api/spaces/${space}/file`, {
    method: 'PUT',
    headers: { 'x-hearth-dev-user': as, 'content-type': 'application/json' },
    body: JSON.stringify({ path, content }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
}

const author = (email: string) => ({ name: email === ALICE ? 'Alice' : 'Bob', email })

/** Removes a file in Git only: the index still lists it, as when it lags a push. */
async function deleteInGitOnly(space: string, path: string, as: string): Promise<void> {
  await services.git.commit(space, {
    changes: [{ path, content: null }],
    author: author(as),
    message: 'test: delete behind the index',
  })
}

function meetingNote(title: string, date: string, attendees: string[], body: string): string {
  const list = attendees.map((a) => `  - ${a}`).join('\n')
  return `---\ntype: meeting\ntitle: ${title}\ndate: ${date}\nattendees:\n${list}\n---\n# ${title}\n\n${body}\n`
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const attrs = (prompt: string, tag: string) =>
  [...prompt.matchAll(new RegExp(`<${tag} ([^>]*)>`, 'g'))].map((m) => m[1] ?? '')
const title = (a: string) => /title="([^"]*)"/.exec(a)?.[1]

async function principal(email: string): Promise<Principal> {
  const found = await services.auth.principalForUser(`dev:${email}`)
  if (found) return found
  throw new Error(`no principal for ${email}`)
}

describe('briefcast reads Git in batches', () => {
  it('gives the same material, with renames and deleted notes, from far fewer git processes', async () => {
    // Docs: written before the window (git dates are real time, one-second resolution).
    const numbered = Array.from(
      { length: 12 },
      (_, i) => `docs/n${String(i + 1).padStart(2, '0')}.md`,
    )
    await put('team', 'docs/a.md', '# Renamed doc\n\nFirst draft\n', ALICE)
    await put('team', 'docs/mine.md', '# Mine\n\nAlice only\n', ALICE)
    await put('team', 'docs/gone.md', '# Gone\n\nSoon deleted\n', ALICE)
    for (const path of numbered) await put('team', path, `# ${path}\n\nOld\n`, ALICE)
    await pause(1_100)
    const windowStart = Date.now()
    await pause(1_100)
    // In the window: Bob edits a.md, then Alice renames it to b.md.
    await put('team', 'docs/a.md', '# Renamed doc\n\nBob rewrote it before the move\n', BOB)
    await services.git.move('team', 'docs/a.md', 'docs/b.md', author(ALICE))
    await put('team', 'docs/mine.md', '# Mine\n\nAlice edited again\n', ALICE)
    await put('team', 'docs/gone.md', '# Gone\n\nBob touched it\n', BOB)
    await services.git.commit('team', {
      changes: [{ path: 'docs/gone.md', content: null }],
      author: author(BOB),
      message: 'test: delete gone',
    })
    for (const path of numbered) await put('team', path, `# ${path}\n\nBob on ${path}\n`, BOB)
    await services.syncer.afterHeadChanged('team')
    // The window is the 24 hours before "now" (72 on a Monday). A Monday window also reaches
    // back before windowStart, but only Alice wrote there, so the expected list is the same.
    now = new Date(windowStart + 86_400_000)
    const hoursAgo = (n: number) => new Date(now.getTime() - n * 3_600_000).toISOString()

    // Meetings: nine recent ones (R2 then deleted in Git), and older Priya calls (P1 deleted).
    for (let i = 1; i <= 9; i++) {
      const space = i % 2 === 0 ? 'team' : 'alice'
      await put(
        space,
        `meetings/r${i}.md`,
        meetingNote(`R${i}`, hoursAgo(i), [`Alice <${ALICE}>`, `Bob <${BOB}>`], `Recent ${i}`),
        ALICE,
      )
    }
    for (let i = 1; i <= 3; i++) {
      await put(
        'alice',
        `meetings/p${i}.md`,
        meetingNote(
          `P${i}`,
          hoursAgo(24 * (i + 1)),
          [`Alice <${ALICE}>`, `Priya <${PRIYA}>`],
          `Priya ${i}`,
        ),
        ALICE,
      )
    }
    await deleteInGitOnly('team', 'meetings/r2.md', ALICE)
    await deleteInGitOnly('alice', 'meetings/p1.md', ALICE)
    expect(
      services.index.listFiles({ space: 'team', kind: 'meeting' }).map((f) => f.path),
    ).toContain('meetings/r2.md')
    // A recurring Priya call twice today, and one with Bob; all still running at "now", so they
    // are in today's calendar whatever hour the test runs at.
    const running = (h: number, title: string, other: { email: string; name: string }) => ({
      id: title,
      title,
      start: new Date(now.getTime() - h * 60_000).toISOString(),
      end: new Date(now.getTime() + 10 * 60_000).toISOString(),
      attendees: [{ email: ALICE, name: 'Alice' }, other],
    })
    events = [
      running(30, 'Priya weekly', { email: PRIYA, name: 'Priya' }),
      running(20, 'Bob sync', { email: BOB, name: 'Bob' }),
      running(10, 'Priya weekly again', { email: PRIYA, name: 'Priya' }),
    ]

    const alice = await principal(ALICE)
    expect((await services.briefcasts.refresh(alice)).status).toBe('written')
    // The same material again, measured: nothing is written, so only the brief's own reads count.
    spawns.byDir.clear()
    spawns.counting = true
    expect((await services.briefcasts.refresh(alice)).status).toBe('unchanged')
    spawns.counting = false
    const prompt = llm.calls.at(-1)?.messages[0]?.content ?? ''

    // Recent meetings: newest first, R2 skipped and the ninth used instead.
    expect(attrs(prompt, 'meeting').map(title)).toEqual([
      'R1',
      'R3',
      'R4',
      'R5',
      'R6',
      'R7',
      'R8',
      'R9',
    ])
    expect(prompt).toContain('Recent 9')
    expect(prompt).not.toContain('Recent 2')
    // Prep: the deleted P1 is never read; the next ones are used, for each event that wants them.
    const prep = prompt
      .split('<event ')
      .slice(1)
      .map((e) => [title(e), ...attrs(e, 'earlier_meeting').map(title)])
    const priya = ['P2', 'P3']
    expect(prep.map((p) => p[0])).toEqual(events.map((e) => e.title))
    for (const p of prep)
      expect(p.slice(1)).toEqual(p[0]?.startsWith('Priya') ? priya : ['R1', 'R3'])
    expect(prompt).not.toContain('Priya 1')
    // Changed docs: the renamed one credits Bob's edit made under its old name; Alice's own and
    // the deleted one are left out; at most twelve.
    const docs = attrs(prompt, 'doc').map((a) => [title(a), /changed_by="([^"]*)"/.exec(a)?.[1]])
    expect(docs).toEqual([['Renamed doc', 'Bob'], ...numbered.slice(0, 11).map((p) => [p, 'Bob'])])
    expect(prompt).toContain('Bob rewrote it before the move')
    expect(prompt).not.toContain('title="Mine"')
    expect(prompt).not.toContain('title="Gone"')

    const bySpace = Object.fromEntries(
      [...spawns.byDir].map(([dir, n]) => [basename(dir).replace(/\.git$/, ''), n]),
    )
    const total = Object.values(bySpace).reduce((a, b) => a + b, 0)
    console.log(`briefcast git processes: ${JSON.stringify(bySpace)} total ${total}`)
    // Before batching this brief took 96 (team 70, alice 26): two processes or more per changed
    // doc and per note. Now each space costs a fixed handful (22: team 13, alice 9).
    expect(bySpace.team ?? 0).toBeLessThanOrEqual(14)
    expect(total).toBeLessThanOrEqual(30)

    // A batched read that fails falls back to reading each file: the same material.
    const batch = vi.spyOn(services.git, 'readBlobsBatch').mockRejectedValue(new Error('broken'))
    expect((await services.briefcasts.refresh(alice, { force: true })).status).toBe('written')
    expect(batch).toHaveBeenCalled()
    expect(llm.calls.at(-1)?.messages[0]?.content).toBe(prompt)

    // When git fails outright, notes read ahead and never reached don't become unhandled
    // rejections (which would end the server); the brief fails or carries on as before.
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    const broken = vi.spyOn(services.git, 'readFile').mockRejectedValue(new Error('git is broken'))
    try {
      await services.briefcasts.refresh(alice, { force: true }).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 50))
      expect(broken).toHaveBeenCalled()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      broken.mockRestore()
      batch.mockRestore()
    }
  })
})
