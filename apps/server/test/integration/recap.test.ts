import { join } from 'node:path'
import { parseTranscript } from '@hotsauce/format'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { runGit } from '../../src/git/index.js'
import { FakeLLM, type LLMRequest, scriptedResponse } from '../../src/meetings/index.js'
import { recapPath, teamRecapPath } from '../../src/recap/index.js'
import { createServices, type Services } from '../../src/services.js'
import { spendingLimit } from '../helpers/claude.js'
import { catFile, makeTempDir, removeDir } from '../helpers/git.js'

// Year in review (docs/PLAN-year-in-review.md).
const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'
const YEAR = new Date().getUTCFullYear()

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let llm: FakeLLM
let respond: (req: LLMRequest) => string | Promise<string>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-recap-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    ORG_NAME: 'Example Co',
  })
  respond = scriptedResponse
  llm = new FakeLLM((req) => respond(req))
  services = createServices(config, { llm })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await call('GET', '/api/me', { as: ALICE })
  await call('GET', '/api/me', { as: BOB })
})

afterEach(async () => {
  await services.briefs.close()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

interface Options {
  as?: string
  json?: unknown
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (opts.as) headers['x-hearth-dev-user'] = opts.as
  if (opts.json !== undefined) headers['content-type'] = 'application/json'
  return app.request(url, {
    method,
    headers,
    ...(opts.json !== undefined ? { body: JSON.stringify(opts.json) } : {}),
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
const lastCommit = async (space: string) =>
  (await runGit(bare(space), ['log', '-1', '--format=%an <%ae>|%s', 'main'])).trim()

let n = 0
async function writeMeeting(
  space: string,
  opts: {
    title: string
    month: number
    minutes?: number
    attendees?: string[]
    companies?: string[]
    event?: string
    said?: string[]
  },
  as = ALICE,
) {
  n++
  const slug = `${opts.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${n}`
  const date = `${YEAR}-${String(opts.month).padStart(2, '0')}-10T10:00:00Z`
  const fm = [
    '---',
    `id: m${n}`,
    'type: meeting',
    `title: ${opts.title}`,
    `date: ${date}`,
    ...(opts.minutes ? [`duration_min: ${opts.minutes}`] : []),
    ...(opts.attendees ? ['attendees:', ...opts.attendees.map((a) => `  - ${a}`)] : []),
    ...(opts.companies ? ['companies:', ...opts.companies.map((c) => `  - ${c}`)] : []),
    ...(opts.event ? [`calendar_event_id: ${opts.event}`] : []),
    ...(opts.said ? [`transcript: ${slug}.transcript.md`] : []),
    '---',
  ].join('\n')
  await api('PUT', `/api/spaces/${space}/file`, {
    as,
    json: { path: `meetings/${YEAR}/${slug}.md`, content: `${fm}\n# ${opts.title}\n` },
  })
  if (opts.said) {
    const lines = opts.said.map((s, i) => `[00:00:0${i}] **Me:** ${s}`)
    await api('PUT', `/api/spaces/${space}/file`, {
      as,
      json: {
        path: `meetings/${YEAR}/${slug}.transcript.md`,
        content: `# ${opts.title}: transcript\n\n${lines.join('\n')}\n[00:00:09] **Them:** The other side said this long enough line here.\n`,
      },
    })
  }
}

async function fiveMeetings() {
  for (const [i, title] of ['Kickoff', 'Pricing', 'Hiring', 'Roadmap', 'Retro'].entries()) {
    await writeMeeting('alice', {
      title,
      month: 3 + (i % 2),
      minutes: 30 + i * 10,
      attendees: [`Alice <${ALICE}>`, 'Dana Lee <dana@acme.test>'],
      companies: ['acme.test'],
      said: [`For ${title} I think we should ship the small version first.`],
    })
  }
}

const recapCalls = () => llm.calls.filter((c) => c.messages[0]?.content.includes('<recap_lines>'))

describe('personal year in review', () => {
  it('counts the member’s own meetings and shared ones they were at, and nobody else’s', async () => {
    await fiveMeetings()
    await writeMeeting(
      'team',
      { title: 'Board', month: 6, minutes: 90, attendees: [`Alice <${ALICE}>`, `Bob <${BOB}>`] },
      BOB,
    )
    await writeMeeting('team', { title: 'Bob only', month: 6, attendees: [`Bob <${BOB}>`] }, BOB)
    await writeMeeting(
      'bob',
      { title: 'Bob private', month: 6, attendees: [`Alice <${ALICE}>`] },
      BOB,
    )

    const recap = await api('GET', `/api/recap?year=${YEAR}&tz=UTC`)
    expect(recap.meetings).toMatchObject({
      meetings: 6,
      minutes: 30 + 40 + 50 + 60 + 70 + 90,
      people: 2,
      companies: 1,
      busiestMonth: { month: 3, meetings: 3 },
    })
    expect(recap.meetings.topPeople[0]).toMatchObject({ name: 'Dana Lee', meetings: 5 })
    expect(recap.meetings.longest).toMatchObject({ title: 'Board', minutes: 90 })
    expect(recap.years).toEqual([YEAR])
  })

  it('writes a title and one of the member’s own lines to their space, then reuses them', async () => {
    await fiveMeetings()
    const recap = await api('GET', `/api/recap?tz=UTC`)
    expect(recap).toMatchObject({ year: YEAR, ai: true, title: 'Chief of Fake Meetings' })
    expect(recap.quote.text).toMatch(/^For \w+ I think we should ship the small version first\.$/)
    expect(recap.quote).toMatchObject({ space: 'alice' })
    const prompt = recapCalls()[0]?.messages[0]?.content ?? ''
    expect(prompt).not.toContain('The other side said') // only "Me" lines are candidates
    expect(await lastCommit('alice')).toBe(`Alice <${ALICE}>|recap: write "Year in review ${YEAR}"`)
    expect(await catFile(bare('alice'), 'main', recapPath(YEAR))).toContain(
      'Chief of Fake Meetings',
    )

    await api('GET', `/api/recap?tz=UTC`)
    expect(recapCalls()).toHaveLength(1)

    // Bob has nothing of Alice's.
    const bob = await api('GET', `/api/recap?tz=UTC`, { as: BOB })
    expect(bob).toMatchObject({ title: null, quote: null })
    expect(bob.meetings.meetings).toBe(0)
  })

  it('shuffles to a line not shown before, and hides and shows the quote', async () => {
    await fiveMeetings()
    const first = (await api('GET', '/api/recap?tz=UTC')).quote.text
    const second = (
      await api('POST', '/api/recap/quote', { json: { year: YEAR, tz: 'UTC', action: 'shuffle' } })
    ).quote.text
    expect(second).not.toBe(first)
    const prompt = recapCalls().at(-1)?.messages[0]?.content ?? ''
    expect(prompt.slice(prompt.indexOf('<recap_lines>'))).not.toContain(first)

    const hidden = await api('POST', '/api/recap/quote', {
      json: { year: YEAR, tz: 'UTC', action: 'hide' },
    })
    expect(hidden).toMatchObject({ quote: null, quoteHidden: true })
    expect((await api('GET', '/api/recap?tz=UTC')).quote).toBeNull()
    const shown = await api('POST', '/api/recap/quote', {
      json: { year: YEAR, tz: 'UTC', action: 'show' },
    })
    expect(shown.quote.text).toBe(second)
  })

  it('keeps the quote when a shuffle fails, and still answers when the model is down', async () => {
    await fiveMeetings()
    const first = await api('GET', '/api/recap?tz=UTC')
    respond = (req) => {
      if (req.messages[0]?.content.includes('<recap_lines>')) throw new Error('model down')
      return scriptedResponse(req)
    }
    const res = await call('POST', '/api/recap/quote', {
      as: ALICE,
      json: { year: YEAR, tz: 'UTC', action: 'shuffle' },
    })
    expect(res.status).toBe(503)
    respond = (req) => {
      if (req.messages[0]?.content.includes('<recap_lines>')) throw spendingLimit()
      return scriptedResponse(req)
    }
    const limited = await call('POST', '/api/recap/quote', {
      as: ALICE,
      json: { year: YEAR, tz: 'UTC', action: 'shuffle' },
    })
    expect((await limited.json()).error.message).toMatch(/AI spending limit reached/)
    const after = await api('GET', '/api/recap?tz=UTC')
    expect(after.quote.text).toBe(first.quote.text)
    expect(after.title).toBe(first.title)

    // A first look while the model is down still shows the counts.
    const bobs = await call('GET', '/api/recap?tz=UTC', { as: BOB })
    expect(bobs.status).toBe(200)
  })

  it('leaves out the AI parts with too few meetings, and refuses a pick it didn’t offer', async () => {
    await writeMeeting('alice', {
      title: 'Solo',
      month: 2,
      said: ['One line said out loud here today.'],
    })
    expect(await api('GET', '/api/recap?tz=UTC')).toMatchObject({ title: null, quote: null })
    expect(recapCalls()).toHaveLength(0)

    await fiveMeetings()
    respond = (req) =>
      req.messages[0]?.content.includes('<recap_lines>')
        ? '{"title": "Head of Things", "quote": 999}'
        : scriptedResponse(req)
    expect(await api('GET', '/api/recap?tz=UTC')).toMatchObject({
      title: 'Head of Things',
      quote: null,
    })
  })

  it('counts tasks done and words dictated in the year', async () => {
    const task = await api('POST', '/api/tasks/quick', {
      json: { text: 'Ship the recap', tz: 'UTC' },
      status: 201,
    })
    await api('POST', `/api/tasks/${task.space}/${task.id}/complete`, { json: { tz: 'UTC' } })
    await api('PUT', '/api/spaces/team/file', {
      json: { path: 'docs/plan.md', content: '---\nid: d1\n---\n# Plan\n' },
    })
    await api('PUT', '/api/spaces/team/file', {
      as: BOB,
      json: { path: 'docs/bobs.md', content: '---\nid: d2\n---\n# Bob’s\n' },
    })
    services.dictation.store.tally(ALICE, 120)
    services.dictation.store.tally(BOB, 7)
    const recap = await api('GET', '/api/recap?tz=UTC')
    expect(recap.apps).toMatchObject({ docs: 1, tasks: 1, words: 120 })
    const team = await api('GET', '/api/recap/team?tz=UTC')
    expect(team.apps).toMatchObject({ docs: 2, tasks: 1, words: 127 })
  })
})

// The member's own lines come from the search index in one read, not one Git read per transcript
// (docs/PLAN-speed-cost-hunt.md). What the model is offered must not change.
describe('year in review reads transcripts from the index', () => {
  const linesOffered = () => {
    const prompt = recapCalls().at(-1)?.messages[0]?.content ?? ''
    const block = prompt.slice(prompt.indexOf('<recap_lines>') + '<recap_lines>'.length)
    return block
      .slice(0, block.indexOf('</recap_lines>'))
      .split('\n')
      .map((l) => /^\d+\. (.*)$/.exec(l)?.[1])
      .filter((l): l is string => !!l)
  }
  const transcriptReads = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter((c) => !String(c[1]).startsWith('.hearth/'))

  /** What reading every transcript from Git gives: the "Me" lines a quote can come from. */
  async function linesFromGit(space: string, paths: string[]): Promise<string[]> {
    const out: string[] = []
    for (const path of paths) {
      for (const line of parseTranscript(await catFile(bare(space), 'main', path))) {
        if (line.speaker !== 'Me') continue
        const said = line.text.replace(/\s+/g, ' ').trim()
        const words = said.split(' ').filter(Boolean).length
        if (words >= 6 && words <= 40) out.push(said)
      }
    }
    return out
  }

  it('offers the same lines as reading Git, without reading any indexed transcript', async () => {
    const paths: string[] = []
    for (let i = 0; i < 7; i++) {
      const slug = `talk-${i}`
      const fm = [
        '---',
        `id: t${i}`,
        'type: meeting',
        `title: Talk ${i}`,
        `date: ${YEAR}-0${1 + (i % 6)}-1${i}T10:00:00Z`,
        `transcript: ${slug}.transcript.md`,
        '---',
      ].join('\n')
      await api('PUT', '/api/spaces/alice/file', {
        json: { path: `meetings/${YEAR}/${slug}.md`, content: `${fm}\n# Talk ${i}\n` },
      })
      // Some transcripts carry frontmatter, odd spacing and lines that aren't speech.
      const body = [
        ...(i % 2 ? ['---', `meeting: ${slug}.md`, '---'] : []),
        `# Talk ${i}: transcript`,
        '',
        `[00:00:01] **Me:** In talk ${i} I said   we should  ship the small version first.`,
        `[00:00:02] **Them:** They answered with a line long enough to be offered too.`,
        `[00:00:03] **Me:** Short one.`,
        'A stray line that is not part of the transcript format at all here.',
        `[01:02:03] **Me:** And later in talk ${i} we agreed to write the plan down together.`,
      ].join('\n')
      const path = `meetings/${YEAR}/${slug}.transcript.md`
      await api('PUT', '/api/spaces/alice/file', { json: { path, content: `${body}\n` } })
      paths.push(path)
    }
    const expected = await linesFromGit('alice', paths)
    expect(expected).toHaveLength(14)

    const readFile = vi.spyOn(services.git, 'readFile')
    const first = (await api('GET', '/api/recap?tz=UTC')).quote.text
    expect(linesOffered().sort()).toEqual([...expected].sort())
    // Shuffle offers every line but the one already shown.
    await api('POST', '/api/recap/quote', { json: { year: YEAR, tz: 'UTC', action: 'shuffle' } })
    expect(linesOffered().sort()).toEqual(expected.filter((l) => l !== first).sort())
    expect(transcriptReads(readFile)).toEqual([])
  })

  it('still reads a transcript the index doesn’t hold from Git', async () => {
    await fiveMeetings()
    const fm = [
      '---',
      'id: call1',
      'type: meeting',
      'title: Phone call',
      `date: ${YEAR}-05-02T10:00:00Z`,
      'transcript: call.txt',
      '---',
    ].join('\n')
    await api('PUT', '/api/spaces/alice/file', {
      json: { path: `meetings/${YEAR}/phone-call.md`, content: `${fm}\n# Phone call\n` },
    })
    await api('PUT', '/api/spaces/alice/file', {
      json: {
        path: `meetings/${YEAR}/call.txt`,
        content: '[00:00:01] **Me:** On the phone I said the launch date should move a week.\n',
      },
    })
    const readFile = vi.spyOn(services.git, 'readFile')
    await api('GET', '/api/recap?tz=UTC')
    expect(linesOffered()).toContain('On the phone I said the launch date should move a week.')
    expect(transcriptReads(readFile).map((c) => c[1])).toEqual([`meetings/${YEAR}/call.txt`])
  })

  it('never offers a teammate’s lines from the team space', async () => {
    await fiveMeetings()
    await writeMeeting(
      'team',
      {
        title: 'Board',
        month: 6,
        attendees: [`Alice <${ALICE}>`, `Bob <${BOB}>`],
        said: ['Bob said this in the board meeting and it is private to him.'],
      },
      BOB,
    )
    await api('GET', '/api/recap?tz=UTC')
    const offered = linesOffered()
    expect(offered).toHaveLength(5)
    expect(offered.join('\n')).not.toContain('Bob said this')
  })
})

describe('team year in review', () => {
  it('adds up every space as counts, outside people only, each event once', async () => {
    await writeMeeting('alice', {
      title: 'Acme call',
      month: 5,
      minutes: 60,
      attendees: [`Alice <${ALICE}>`, `Bob <${BOB}>`, 'Dana <dana@acme.test>'],
      companies: ['acme.test'],
      event: 'ev-1',
    })
    await writeMeeting(
      'bob',
      {
        title: 'Acme call',
        month: 5,
        minutes: 60,
        attendees: [`Alice <${ALICE}>`, `Bob <${BOB}>`, 'Dana <dana@acme.test>'],
        companies: ['acme.test'],
        event: 'ev-1',
      },
      BOB,
    )
    await writeMeeting(
      'bob',
      {
        title: 'Globex intro',
        month: 5,
        minutes: 30,
        companies: ['globex.test'],
        attendees: ['ann@globex.test'],
      },
      BOB,
    )
    const team = await api('GET', '/api/recap/team?tz=UTC')
    expect(team).toMatchObject({ year: YEAR, org: 'Example Co', members: 2 })
    expect(team.meetings).toMatchObject({ meetings: 2, minutes: 90, people: 2, companies: 2 })
    expect(team.meetings.topCompanies[0]).toEqual({ domain: 'acme.test', meetings: 1 })
    expect(team.headline).toBe(
      'A year of many meetings, a few good docs and steady progress together.',
    )
    // It never says who had which meeting, and never reads notes.
    expect(JSON.stringify(team)).not.toContain('Globex intro')
    const prompt = llm.calls.find((c) => c.messages[0]?.content.includes('<team_recap '))
    expect(prompt?.messages[0]?.content).not.toContain('Acme call')
    expect(await catFile(bare('team'), 'main', teamRecapPath(YEAR))).toContain('steady progress')
  })
})
