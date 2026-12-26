import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { type Citation, chunkFile } from '../../src/meetings/chat.js'
import { FakeLLM, type LLMRequest } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

// Meetings Ask reads meeting notes and transcripts from the search index instead of one Git read
// each, and gives exactly the passages and line numbers that reading them from Git gives.

const ALICE = 'alice@example.test'
const DANA = 'Dana Lee <dana@acme.com>'

let root: string
let services: Services
let app: ReturnType<typeof createApp>
let respond: (req: LLMRequest) => string

beforeEach(async () => {
  root = await makeTempDir('hotsauce-ask-index-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
  })
  respond = citeEverything
  services = createServices(config, { llm: new FakeLLM((req) => respond(req)) })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await api('GET', '/api/me')
})

afterEach(async () => {
  vi.restoreAllMocks()
  await services.briefs.close()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

// biome-ignore lint/suspicious/noExplicitAny: response shapes are checked by the assertions
async function api<T = any>(method: string, url: string, json?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'x-hearth-dev-user': ALICE }
  if (json !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(url, {
    method,
    headers,
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  })
  const text = await res.text()
  expect(res.status, `${method} ${url} → ${text}`).toBe(200)
  return (text ? JSON.parse(text) : null) as T
}

/** The model cites every excerpt it was shown, so the citations are exactly the excerpts. */
function citeEverything(req: LLMRequest): string {
  const content = req.messages[0]?.content ?? ''
  const count = content.match(/^\[\d+\] /gm)?.length ?? 0
  return Array.from({ length: count }, (_, i) => `[${i + 1}]`).join('')
}

const save = (path: string, content: string) =>
  api('PUT', '/api/spaces/alice/file', { path, content })

const ask = (question: string, scope: Record<string, string> = {}) =>
  api<{ answer: string; citations: Citation[] }>('POST', '/api/meetings/chat', { question, scope })

/** What reading each file from Git and cutting it gives: Ask's passages before the index. */
async function fromGit(paths: string[]): Promise<Citation[]> {
  const out: Citation[] = []
  for (const path of paths) {
    const { content } = await services.git.readFile('alice', path)
    out.push(...chunkFile('alice', path, content))
  }
  return out
}

const byPlace = (cs: Citation[]) =>
  [...cs].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)

const CRLF_NOTE = 'meetings/2026/kumquat-review.md'
const CRLF_TRANSCRIPT = 'meetings/2026/kumquat-review.transcript.md'
const BOM_NOTE = 'meetings/2026/bom-note.md'
const RULE_NOTE = 'meetings/2026/rule-note.md'
const LOST_NOTE = 'meetings/2026/lost-transcript.md'
const LOST_TRANSCRIPT = 'meetings/2026/lost-transcript.transcript.md'
const LINK = 'links/kumquat-article.md'
const FILE = 'files/kumquat-contract.md'

async function seed(): Promise<void> {
  // Frontmatter and CRLF line ends, and a transcript with frontmatter of its own.
  await save(
    CRLF_NOTE,
    [
      '---',
      'title: Kumquat review',
      'date: 2026-11-03',
      'attendees:',
      `  - ${DANA}`,
      'transcript: kumquat-review.transcript.md',
      '---',
      '# Kumquat review',
      '',
      'Dana asked about kumquat pricing for the spring.',
      '',
      '## Next steps',
      '',
      '- Send the kumquat deck by Friday',
      '- Ask finance about kumquat margins',
      '',
    ].join('\r\n'),
  )
  await save(
    CRLF_TRANSCRIPT,
    [
      '---',
      'title: Kumquat review transcript',
      'meeting: kumquat-review.md',
      '---',
      '[00:00:01] **Me:** Thanks for making time to talk kumquats.',
      '[00:00:04] **Them:** Kumquat prices went up this quarter.',
      '',
      '[00:00:09] **Me:** How much did kumquat costs move?',
      '[00:00:12] **Them:** About eight percent on kumquats.',
      'A line that is not a transcript line.',
      '[00:00:20] **Me:** Let me send the kumquat deck.',
      '[00:00:25] **Them:** Great, kumquat deck by Friday.',
      '[00:00:31] **Me:** Bye.',
      '',
    ].join('\n'),
  )
  // A byte order mark before the frontmatter.
  await save(
    BOM_NOTE,
    `\uFEFF---\ntitle: BOM note\ndate: 2026-10-01\nattendees:\n  - ${DANA}\n---\n# BOM note\n\nKumquat talk in a file that starts with a byte order mark.\n`,
  )
  // A body that opens with a `---` block of its own: the index's body would lose it.
  await save(
    RULE_NOTE,
    `---\ntitle: Rule note\ndate: 2026-09-01\nattendees:\n  - ${DANA}\n---\n---\nnot: frontmatter\n---\n# Rule note\n\nKumquat words after a block that looks like frontmatter.\n`,
  )
  // A note whose transcript isn't there.
  await save(
    LOST_NOTE,
    `---\ntitle: Lost transcript\ndate: 2026-08-01\nattendees:\n  - ${DANA}\ntranscript: lost-transcript.transcript.md\n---\n# Lost transcript\n\nThe kumquat call whose transcript never arrived.\n`,
  )
  // A saved link and an uploaded file's text, which only their own apps write.
  await services.git.commit('alice', {
    changes: [
      {
        path: LINK,
        content:
          '---\ntitle: Kumquat article\nurl: https://a.test/kumquat\n---\nA saved page about kumquat farming.\n',
      },
      {
        path: FILE,
        content: '---\ntitle: Kumquat contract\n---\nThe kumquat supply contract text.\n',
      },
    ],
    author: { name: 'Alice', email: ALICE },
    message: 'test: a link and a file',
  })
  await services.syncer.afterHeadChanged('alice')
}

describe('Meetings Ask from the index', () => {
  it('gives the same passages and lines as Git for each meeting, reading Git only when it must', async () => {
    await seed()
    // The fixtures are what they claim to be in Git.
    expect((await services.git.readFile('alice', CRLF_NOTE)).content).toContain('\r\n')
    expect((await services.git.readFile('alice', BOM_NOTE)).content.startsWith('\uFEFF---')).toBe(
      true,
    )
    const read = vi.spyOn(services.git, 'readFile')

    for (const [note, files, gitReads] of [
      [CRLF_NOTE, [CRLF_NOTE, CRLF_TRANSCRIPT], []],
      [BOM_NOTE, [BOM_NOTE], [BOM_NOTE]],
      [RULE_NOTE, [RULE_NOTE], [RULE_NOTE]],
      [LOST_NOTE, [LOST_NOTE], [LOST_TRANSCRIPT]],
    ] as const) {
      read.mockClear()
      const { citations } = await ask('What about kumquats?', { space: 'alice', meetingPath: note })
      const readPaths = read.mock.calls.map((c) => c[1])
      read.mockClear()
      const expected = await fromGit([...files])
      expect(expected.length).toBeGreaterThan(0)
      expect(expected.length).toBeLessThanOrEqual(12)
      expect(byPlace(citations), note).toEqual(byPlace(expected))
      expect(readPaths.sort(), note).toEqual([...gitReads].sort())
    }
  })

  it('reads only links, uploaded files and guarded notes from Git for a question across meetings', async () => {
    await seed()
    const read = vi.spyOn(services.git, 'readFile')
    const { citations } = await ask('kumquat')
    const readPaths = read.mock.calls.map((c) => c[1])
    read.mockClear()
    const cited = new Set(citations.map((c) => c.path))
    for (const path of [CRLF_NOTE, CRLF_TRANSCRIPT, RULE_NOTE, BOM_NOTE, LINK, FILE]) {
      expect(cited, path).toContain(path)
    }
    expect(readPaths.sort()).toEqual([BOM_NOTE, FILE, LINK, RULE_NOTE].sort())
    // Every citation is a passage reading Git gives, at the same line.
    const all = await fromGit([...cited])
    for (const c of citations) expect(all).toContainEqual(c)
  })

  it('reads no meeting from Git for a person, but the guarded ones and missing transcripts', async () => {
    await seed()
    const read = vi.spyOn(services.git, 'readFile')
    const { citations } = await ask('kumquat', { person: 'dana@acme.com' })
    const readPaths = read.mock.calls.map((c) => c[1])
    read.mockClear()
    // The index reads no frontmatter after a byte order mark, so the BOM note names no attendees.
    expect(readPaths.sort()).toEqual([LOST_TRANSCRIPT, RULE_NOTE].sort())
    // Exactly the passages of reading Git that hold the word, at the same lines.
    const expected = (await fromGit([CRLF_NOTE, CRLF_TRANSCRIPT, RULE_NOTE, LOST_NOTE])).filter(
      (c) => /kumquat/i.test(c.text),
    )
    expect(expected.length).toBeLessThanOrEqual(12)
    expect(byPlace(citations)).toEqual(byPlace(expected))
  })

  it('cites what was just saved', async () => {
    await seed()
    const current = await api('GET', `/api/spaces/alice/file?path=${encodeURIComponent(CRLF_NOTE)}`)
    await api('PUT', '/api/spaces/alice/file', {
      path: CRLF_NOTE,
      content: `${current.content}\r\n## Later\r\n\r\nDana now wants persimmons instead.\r\n`,
      baseBlobOid: current.blobOid,
    })
    const read = vi.spyOn(services.git, 'readFile')
    const { citations } = await ask('persimmons', { person: 'dana@acme.com' })
    expect(read.mock.calls.map((c) => c[1])).not.toContain(CRLF_NOTE)
    read.mockClear()
    const fresh = citations.find((c) => c.text.includes('persimmons'))
    expect(fresh).toBeDefined()
    expect(await fromGit([CRLF_NOTE])).toContainEqual(fresh)
    const lines = (await services.git.readFile('alice', CRLF_NOTE)).content.split(/\r?\n/)
    expect(lines[(fresh?.line ?? 0) - 1]).toBe('## Later')
  })
})
