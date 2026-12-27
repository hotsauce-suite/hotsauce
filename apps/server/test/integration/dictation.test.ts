import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { type Config, loadConfig } from '../../src/config.js'
import { authenticateDevice, FakeDictationTranscriber } from '../../src/dictation/index.js'
import { HotsauceError } from '../../src/errors.js'
import { FakeLLM, type LLMRequest, wavHeader } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'
import { countGitSpawns } from '../helpers/git-spawns.js'

const ALICE = 'alice@example.test'
const BOB = 'bob@example.test'

let root: string
let config: Config
let services: Services
let app: ReturnType<typeof createApp>
let asr: FakeDictationTranscriber
let respond: (req: LLMRequest) => string
let llm: FakeLLM

beforeEach(async () => {
  root = await makeTempDir('hotsauce-dictation-')
  config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
  })
  asr = new FakeDictationTranscriber()
  respond = () => '<cleaned>So this is a fake dictation of 1.5 seconds.</cleaned>'
  llm = new FakeLLM((req) => respond(req))
  services = createServices(config, { llm, dictationTranscriber: asr })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
})

afterEach(async () => {
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

function wav(ms: number): Uint8Array {
  const pcm = new Uint8Array(ms * 32)
  const out = new Uint8Array(44 + pcm.length)
  out.set(wavHeader(pcm.length), 0)
  out.set(pcm, 44)
  return out
}

interface Options {
  as?: string
  token?: string
  json?: unknown
  body?: Uint8Array
  type?: string
  headers?: Record<string, string>
}

async function call(method: string, url: string, opts: Options = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers }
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

async function json<T = unknown>(res: Response, status = 200): Promise<T> {
  const text = await res.text()
  expect(res.status, text).toBe(status)
  return (text ? JSON.parse(text) : null) as T
}

async function connect(as = ALICE): Promise<{ id: string; token: string }> {
  return json(await call('POST', '/api/dictation/devices', { as, json: { name: 'Test Mac' } }), 201)
}

describe('POST /api/dictation/transcribe', () => {
  it('transcribes a WAV and cleans it, with the member’s and team’s words', async () => {
    await json(
      await call('PUT', '/api/dictation/words', {
        as: ALICE,
        json: { scope: 'mine', words: ['Zorblax'] },
      }),
    )
    const res = await call(
      'POST',
      '/api/dictation/transcribe?mode=clean&app_name=Slack&app_bundle=com.tinyspeck.slackmacgap',
      {
        as: ALICE,
        type: 'audio/wav',
        body: wav(1500),
      },
    )
    const body = await json<Record<string, unknown>>(res)
    expect(body).toMatchObject({
      text: 'So this is a fake dictation of 1.5 seconds.',
      raw: 'um so this is a fake dictation, uh, of 1.5 seconds',
      cleaned: true,
      durationMs: 1500,
    })
    expect(body.ms).toEqual({ asr: expect.any(Number), llm: expect.any(Number) })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(asr.calls[0]?.keyterms).toEqual([
      'Zorblax',
      'Hotsauce',
      'Clerk',
      'Deepgram',
      'Anthropic',
      'Claude',
    ])
    expect(asr.calls[0]?.mimeType).toBe('audio/wav')
    const prompt = llm.calls[0]?.messages[0]?.content ?? ''
    expect(prompt).toContain('The text goes into a chat app')
    expect(prompt).toContain('Zorblax, Hotsauce')
    expect(llm.calls[0]?.model).toBe('claude-haiku-5-5')
  })

  it('skips the model in literal mode', async () => {
    const body = await json(
      await call('POST', '/api/dictation/transcribe?mode=literal', {
        as: ALICE,
        type: 'audio/wav',
        body: wav(500),
      }),
    )
    expect(body).toMatchObject({
      text: 'um so this is a fake dictation, uh, of 0.5 seconds',
      cleaned: false,
      ms: { llm: 0 },
    })
    expect(llm.calls).toHaveLength(0)
  })

  it('returns the raw transcript when the model fails', async () => {
    respond = () => {
      throw new HotsauceError('llm_error', 'busy')
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const body = await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/wav',
        body: wav(500),
      }),
    )
    expect(body).toMatchObject({
      text: 'um so this is a fake dictation, uh, of 0.5 seconds',
      cleaned: false,
    })
  })

  it('never logs the transcript', async () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    )
    respond = () => {
      throw new HotsauceError('llm_error', 'busy')
    }
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/wav',
        body: wav(500),
      }),
    )
    for (const spy of spies) {
      for (const args of spy.mock.calls) expect(args.join(' ')).not.toContain('fake dictation')
    }
  })

  it('accepts mp4 and webm, and refuses other types, empty bodies and over-long WAVs', async () => {
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/mp4',
        body: new Uint8Array(3200),
      }),
    )
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/webm;codecs=opus',
        body: new Uint8Array(3200),
      }),
    )
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'text/plain',
        body: new Uint8Array(10),
      }),
      415,
    )
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/wav',
        body: new Uint8Array(0),
      }),
      400,
    )
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/wav',
        body: new Uint8Array(100),
      }),
      400,
    )
    // 8 kHz mono 8-bit: 11 minutes in 5.3 MB, so the duration limit bites before the size one.
    const long = wav(1)
    const view = new DataView(long.buffer)
    const dataBytes = 11 * 60 * 8000
    const big = new Uint8Array(44 + dataBytes)
    big.set(long.subarray(0, 44), 0)
    const bigView = new DataView(big.buffer)
    bigView.setUint32(24, 8000, true) // sample rate
    bigView.setUint32(28, 8000, true) // byte rate
    bigView.setUint16(32, 1, true) // block align
    bigView.setUint16(34, 8, true) // bits per sample
    bigView.setUint32(40, dataBytes, true)
    expect(view.getUint32(24, true)).toBe(16000)
    await json(
      await call('POST', '/api/dictation/transcribe', { as: ALICE, type: 'audio/wav', body: big }),
      413,
    )
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/wav',
        body: new Uint8Array(16 * 1024 * 1024),
      }),
      413,
    )
  })

  it('needs a session or a device token', async () => {
    await json(
      await call('POST', '/api/dictation/transcribe', { type: 'audio/wav', body: wav(100) }),
      401,
    )
  })

  it('limits each member to 30 a minute', async () => {
    for (let i = 0; i < 30; i++) {
      await json(
        await call('POST', '/api/dictation/transcribe?mode=literal', {
          as: ALICE,
          type: 'audio/wav',
          body: wav(10),
        }),
      )
    }
    const refused = await json<{ error: { code: string } }>(
      await call('POST', '/api/dictation/transcribe?mode=literal', {
        as: ALICE,
        type: 'audio/wav',
        body: wav(10),
      }),
      429,
    )
    expect(refused.error.code).toBe('rate_limited')
    await json(
      await call('POST', '/api/dictation/transcribe?mode=literal', {
        as: BOB,
        type: 'audio/wav',
        body: wav(10),
      }),
    )
  })
})

describe('device tokens', () => {
  it('dictate and read the words, and do nothing else in Hotsauce', async () => {
    const { token } = await connect()
    expect(token).toMatch(/^hdt_/)
    const body = await json(
      await call('POST', '/api/dictation/transcribe', { token, type: 'audio/wav', body: wav(200) }),
    )
    expect(body).toMatchObject({ cleaned: true })
    expect(await json(await call('GET', '/api/dictation/words', { token }))).toMatchObject({
      mine: [],
      team: expect.arrayContaining(['Hotsauce']),
    })

    const refused: Array<[string, string, Options?]> = [
      ['GET', '/api/me'],
      ['GET', '/api/spaces/team/tree'],
      ['GET', '/api/spaces/alice/file?path=README.md'],
      ['GET', '/api/search?q=hello'],
      ['GET', '/api/meetings'],
      ['GET', '/api/dictation/devices'],
      ['POST', '/api/dictation/devices', { json: { name: 'another' } }],
      ['POST', '/api/dictation/words', { json: { scope: 'team', words: ['x'] } }],
      ['DELETE', '/api/dictation/words'],
      ['GET', '/api/dictation/transcribe'],
      ['GET', '/api/tokens'],
      ['POST', '/api/tokens', { json: { name: 'agent' } }],
      ['POST', '/mcp', { json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }],
    ]
    for (const [method, url, opts] of refused) {
      const res = await call(method, url, { ...opts, token })
      expect(res.status, `${method} ${url}`).toBe(401)
    }
    // A dev header beside the token doesn't widen what the request can do.
    const both = await app.request('/api/me', {
      headers: { authorization: `Bearer ${token}`, 'x-hearth-dev-user': ALICE },
    })
    expect(both.status).toBe(401)
  })

  it('edit the member’s own words and the team’s, like the web page', async () => {
    const { token } = await connect()
    await json(
      await call('PUT', '/api/dictation/words', {
        token,
        json: { scope: 'mine', words: ['Zorblax'] },
      }),
    )
    await json(
      await call('PUT', '/api/dictation/words', {
        token,
        json: { scope: 'team', words: ['Acme', 'Kestrel'] },
      }),
    )
    expect(await json(await call('GET', '/api/dictation/words', { as: ALICE }))).toMatchObject({
      mine: ['Zorblax'],
      team: ['Acme', 'Kestrel'],
    })
    expect(await json(await call('GET', '/api/dictation/words', { as: BOB }))).toMatchObject({
      mine: [],
      team: ['Acme', 'Kestrel'],
    })
  })

  it('save heard-as spellings, list them, and write dictations with them (H1, H3)', async () => {
    const { token } = await connect()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await json(
      await call('PUT', '/api/dictation/words', {
        as: ALICE,
        json: { scope: 'mine', words: ['Rajiv'] },
      }),
    )
    const saved = await call('PUT', '/api/dictation/words/heard-as', {
      as: ALICE,
      json: { scope: 'mine', word: 'Rajiv', heard: ['Rajeev'] },
    })
    expect(await json(saved)).toEqual({ scope: 'mine', word: 'Rajiv', heard: ['Rajeev'] })
    const refused = await call('PUT', '/api/dictation/words/heard-as', {
      as: ALICE,
      json: { scope: 'team', word: 'Nobody', heard: ['x'] },
    })
    expect(refused.status).toBe(400)
    expect(await json(await call('GET', '/api/dictation/words', { token }))).toMatchObject({
      heardAs: { mine: { Rajiv: ['Rajeev'] }, team: {} },
      fixes: [{ heard: 'Rajeev', write: 'Rajiv' }],
    })
    const cleaned = await call('POST', '/api/dictation/clean', {
      as: ALICE,
      json: { text: 'Thanks rajeev', mode: 'literal' },
    })
    expect(await json(cleaned)).toMatchObject({ text: 'Thanks Rajiv' })
  })

  it('add and remove against the current list, so concurrent edits keep each other', async () => {
    const { token } = await connect()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // Bob adds on the web while Alice's Mac still shows the old list.
    await json(
      await call('PUT', '/api/dictation/words', {
        as: BOB,
        json: { scope: 'team', words: ['Acme', 'Kestrel'] },
      }),
    )
    const added = await json<{ words: string[] }>(
      await call('PUT', '/api/dictation/words', {
        token,
        json: { scope: 'team', add: ['Zorblax', 'zorblax'] },
      }),
    )
    expect(added.words).toEqual(['Acme', 'Kestrel', 'Zorblax'])
    const removed = await json<{ words: string[] }>(
      await call('PUT', '/api/dictation/words', {
        token,
        json: { scope: 'team', remove: ['ACME'] },
      }),
    )
    expect(removed.words).toEqual(['Kestrel', 'Zorblax'])
  })

  it('report the Mac app version they run, which the member sees on their devices', async () => {
    const { token } = await connect()
    const versions = async () =>
      (
        await json<Array<{ appVersion: string | null }>>(
          await call('GET', '/api/dictation/devices', { as: ALICE }),
        )
      ).map((d) => d.appVersion)
    await json(
      await call('GET', '/api/dictation/words', {
        token,
        headers: { 'hotsauce-app': 'mac/0.26.0' },
      }),
    )
    expect(await versions()).toEqual(['0.26.0'])
    // A request without the header, or with a malformed one, keeps what was reported.
    await json(await call('GET', '/api/dictation/words', { token }))
    await json(
      await call('GET', '/api/dictation/words', { token, headers: { 'hotsauce-app': 'mac/<b>' } }),
    )
    expect(await versions()).toEqual(['0.26.0'])
  })

  it('can disconnect themselves, and only themselves', async () => {
    const one = await connect()
    const two = await connect()
    await json(await call('DELETE', '/api/dictation/devices/self', { as: ALICE }), 400)
    await json(await call('DELETE', '/api/dictation/devices/self', { token: one.token }), 204)
    await json(await call('GET', '/api/dictation/words', { token: one.token }), 401)
    await json(await call('GET', '/api/dictation/words', { token: two.token }))
    await json(await call('DELETE', `/api/dictation/devices/${two.id}`, { token: one.token }), 401)
    await json(await call('DELETE', `/api/dictation/devices/${two.id}`, { token: two.token }), 401)
  })

  it('stop working once revoked, and only the owner can revoke', async () => {
    const { id, token } = await connect()
    const list = await json<Array<{ id: string; name: string; lastUsedAt: string | null }>>(
      await call('GET', '/api/dictation/devices', { as: ALICE }),
    )
    expect(list).toEqual([
      {
        id,
        kind: 'mac',
        name: 'Test Mac',
        createdAt: expect.any(String),
        lastUsedAt: null,
        appVersion: null,
      },
    ])
    expect(JSON.stringify(list)).not.toContain('hdt_')
    await json(await call('GET', '/api/dictation/words', { token }))
    const used = await json<Array<{ lastUsedAt: string | null }>>(
      await call('GET', '/api/dictation/devices', { as: ALICE }),
    )
    expect(used[0]?.lastUsedAt).not.toBeNull()

    await json(await call('DELETE', `/api/dictation/devices/${id}`, { as: BOB }), 404)
    expect(await json(await call('GET', '/api/dictation/devices', { as: BOB }))).toEqual([])
    await json(await call('DELETE', `/api/dictation/devices/${id}`, { as: ALICE }), 204)
    await json(
      await call('POST', '/api/dictation/transcribe', { token, type: 'audio/wav', body: wav(200) }),
      401,
    )
    await json(await call('GET', '/api/dictation/words', { token }), 401)
    await json(await call('GET', '/api/dictation/words', { token: 'hdt_madeup' }), 401)
  })

  it('are refused, and revoked, once the domain lock refuses their member', async () => {
    const { token } = services.dictation.store.createDevice(
      { userId: 'dev:eve@elsewhere.com', email: 'eve@elsewhere.com' },
      'Eve’s Mac',
    )
    const res = await json<{ error: { code: string } }>(
      await call('GET', '/api/dictation/words', { token }),
      403,
    )
    expect(res.error.code).toBe('domain_not_allowed')
    expect(services.dictation.store.useToken(token)).toBeNull()
  })

  it('are refused, and revoked, when the account is gone', async () => {
    const { token } = await connect()
    vi.spyOn(services.auth, 'principalForUser').mockResolvedValueOnce(null)
    await json(await call('GET', '/api/dictation/words', { token }), 401)
    await json(await call('GET', '/api/dictation/words', { token }), 401)
  })

  it('aren’t accepted on the document WebSocket either', async () => {
    const { token } = await connect()
    const req = new Request('http://localhost/ws', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(await services.auth.authenticate(req)).toBeNull()
  })
})

describe('word lists', () => {
  it('keep mine private and share the team list', async () => {
    expect(await json(await call('GET', '/api/dictation/words', { as: ALICE }))).toEqual({
      account: ALICE,
      mine: [],
      team: ['Hotsauce', 'Clerk', 'Deepgram', 'Anthropic', 'Claude'],
      heardAs: { mine: {}, team: {} },
      fixes: [],
      snippets: { mine: [], team: [] },
      snippetList: [],
      suggestions: expect.any(Array),
    })
    expect(
      await json(
        await call('PUT', '/api/dictation/words', {
          as: ALICE,
          json: { scope: 'mine', words: [' Kubernetes ', 'kubernetes', 'Fly.io'] },
        }),
      ),
    ).toEqual({
      scope: 'mine',
      words: ['Kubernetes', 'Fly.io'],
    })
    await json(
      await call('PUT', '/api/dictation/words', {
        as: ALICE,
        json: { scope: 'team', words: ['Acme', 'Biosafety'] },
      }),
    )
    expect(await json(await call('GET', '/api/dictation/words', { as: BOB }))).toEqual({
      account: BOB,
      mine: [],
      team: ['Acme', 'Biosafety'],
      heardAs: { mine: {}, team: {} },
      fixes: [],
      snippets: { mine: [], team: [] },
      snippetList: [],
      suggestions: expect.any(Array),
    })

    // Personal snippets stay private, team snippets are shared, and personal wins in snippetList.
    await json(
      await call('PUT', '/api/dictation/snippets', {
        as: ALICE,
        json: {
          scope: 'team',
          snippets: [{ trigger: 'booking link', expansion: 'https://team.example/book' }],
        },
      }),
    )
    await json(
      await call('PUT', '/api/dictation/snippets', {
        as: ALICE,
        json: {
          scope: 'mine',
          snippets: [{ trigger: 'booking link', expansion: 'https://alice.example/book' }],
        },
      }),
    )
    expect(await json(await call('GET', '/api/dictation/words', { as: ALICE }))).toMatchObject({
      snippets: {
        mine: [{ trigger: 'booking link', expansion: 'https://alice.example/book' }],
        team: [{ trigger: 'booking link', expansion: 'https://team.example/book' }],
      },
      snippetList: [{ trigger: 'booking link', expansion: 'https://alice.example/book' }],
    })
    expect(await json(await call('GET', '/api/dictation/words', { as: BOB }))).toMatchObject({
      snippets: {
        mine: [],
        team: [{ trigger: 'booking link', expansion: 'https://team.example/book' }],
      },
      snippetList: [{ trigger: 'booking link', expansion: 'https://team.example/book' }],
    })
    await json(
      await call('PUT', '/api/dictation/words', {
        as: ALICE,
        json: { scope: 'mine', words: ['a\nb'] },
      }),
      400,
    )
    await json(
      await call('PUT', '/api/dictation/words', {
        as: ALICE,
        json: { scope: 'mine', words: ['x'.repeat(61)] },
      }),
      400,
    )
  })
})

describe('word suggestions, read on every page load', () => {
  const suggestions = async (as = ALICE) =>
    (await json<{ suggestions: string[] }>(await call('GET', '/api/dictation/words', { as })))
      .suggestions
  const personal = async (as: string) =>
    (
      await json<{ spaces: Array<{ kind: string; name: string }> }>(
        await call('GET', '/api/me', { as }),
      )
    ).spaces.find((s) => s.kind === 'personal')?.name ?? ''
  /** A meeting note naming two companies, so they come up as suggestions. */
  async function meetingWith(space: string, companies: string[]) {
    await services.git.commit(space, {
      author: { name: 'Alice', email: ALICE },
      message: 'test: a meeting',
      changes: [
        {
          path: 'meetings/2026-12-01-sync.md',
          content: `---\ntitle: Sync\ncompanies: [${companies.join(', ')}]\n---\n\nNotes.\n`,
        },
      ],
    })
    await services.syncer.afterHeadChanged(space)
  }

  it('reads the dismissed list from git once, then answers without a git process', async () => {
    await meetingWith(await personal(ALICE), ['Zorblax', 'Quuxcorp'])
    const first = await suggestions()
    expect(first).toEqual(expect.arrayContaining(['Zorblax', 'Quuxcorp']))
    const { result, calls } = await countGitSpawns(() => suggestions())
    expect(result).toEqual(first)
    expect(calls).toEqual([])
  })

  it('drops a dismissed word at once, and one dismissed in git once it is indexed', async () => {
    const space = await personal(ALICE)
    await meetingWith(space, ['Zorblax', 'Quuxcorp'])
    expect(await suggestions()).toEqual(expect.arrayContaining(['Zorblax', 'Quuxcorp']))
    const dismissed = await call('POST', '/api/dictation/suggestions/dismiss', {
      as: ALICE,
      json: { word: 'Zorblax' },
    })
    expect(dismissed.status).toBe(204)
    expect(await suggestions()).not.toContain('Zorblax')
    await services.git.commit(space, {
      author: { name: 'Alice', email: ALICE },
      message: 'test: dismissed elsewhere',
      changes: [
        {
          path: '.hearth/dictation/dismissed-suggestions.json',
          content: JSON.stringify(['Zorblax', 'Quuxcorp']),
        },
      ],
    })
    await services.syncer.afterHeadChanged(space)
    const after = await suggestions()
    expect(after).not.toContain('Zorblax')
    expect(after).not.toContain('Quuxcorp')
  })

  it('keeps each member’s dismissed words to themselves', async () => {
    await meetingWith(await personal(ALICE), ['Zorblax'])
    await meetingWith(await personal(BOB), ['Zorblax'])
    expect(await suggestions(ALICE)).toContain('Zorblax')
    expect(await suggestions(BOB)).toContain('Zorblax')
    await call('POST', '/api/dictation/suggestions/dismiss', {
      as: ALICE,
      json: { word: 'Zorblax' },
    })
    expect(await suggestions(ALICE)).not.toContain('Zorblax')
    expect(await suggestions(BOB)).toContain('Zorblax')
  })
})

describe('per-app modes, read on every dictation', () => {
  const ids = async () =>
    (
      await json<{ modes: Array<{ id: string }> }>(
        await call('GET', '/api/dictation/modes', { as: ALICE }),
      )
    ).modes.map((m) => m.id)
  const mode = (id: string) => ({
    id,
    name: id,
    baseMode: 'clean',
    instructions: '',
    apps: ['Linear'],
    enabled: true,
  })

  it('reads a save back at once, and a change made in Git once it is indexed', async () => {
    const me = await json<{ spaces: Array<{ kind: string; name: string }> }>(
      await call('GET', '/api/me', { as: ALICE }),
    )
    const personal = me.spaces.find((s) => s.kind === 'personal')?.name ?? ''
    expect(await ids()).toEqual(['coding', 'email', 'chat'])
    await json(
      await call('PUT', '/api/dictation/modes', { as: ALICE, json: { modes: [mode('standup')] } }),
    )
    expect(await ids()).toEqual(['standup'])
    // Another device or a push changes the file; Hotsauce sees it once HEAD is indexed.
    await services.git.commit(personal, {
      author: { name: 'Alice', email: ALICE },
      message: 'test: modes from elsewhere',
      changes: [
        { path: '.hearth/dictation/modes.json', content: JSON.stringify([mode('review')]) },
      ],
    })
    await services.syncer.afterHeadChanged(personal)
    expect(await ids()).toEqual(['review'])
  })
})

describe('models and the cleanup choice (docs/PLAN-dictate-models.md)', () => {
  const dictate = (as = ALICE) =>
    call('POST', '/api/dictation/transcribe?mode=clean', { as, type: 'audio/wav', body: wav(1500) })

  it('names the models in use, and everyone starts on Fast (R1, R2)', async () => {
    expect(await json(await call('GET', '/api/dictation/settings', { as: ALICE }))).toEqual({
      speech: 'online',
      cleanup: 'fast',
      sendKey: 'space',
      sounds: 'soft',
      cleanupAvailable: true,
      models: {
        speech: 'Test transcriber',
        offline: 'Cohere Transcribe 2 Nano or Apple, on the Mac',
        fast: 'Claude Haiku 5.5',
        careful: 'Claude Sonnet 5.5',
      },
    })
  })

  it('saves each member’s own choice, and refuses anything else (R2, R4)', async () => {
    expect(
      await json(
        await call('PUT', '/api/dictation/settings', { as: ALICE, json: { cleanup: 'careful' } }),
      ),
    ).toMatchObject({ cleanup: 'careful' })
    expect(await json(await call('GET', '/api/dictation/settings', { as: ALICE }))).toMatchObject({
      cleanup: 'careful',
    })
    expect(await json(await call('GET', '/api/dictation/settings', { as: BOB }))).toMatchObject({
      cleanup: 'fast',
    })
    await json(
      await call('PUT', '/api/dictation/settings', { as: ALICE, json: { cleanup: 'slow' } }),
      400,
    )
  })

  it('cleans with the careful model for a member on Careful (R3)', async () => {
    await call('PUT', '/api/dictation/settings', { as: ALICE, json: { cleanup: 'careful' } })
    await json(await dictate())
    expect(llm.calls[0]?.model).toBe('claude-sonnet-5-5')
    await json(await dictate(BOB))
    expect(llm.calls[1]?.model).toBe('claude-haiku-5-5')
  })

  it('returns the words as heard for a member on Off (R3)', async () => {
    await call('PUT', '/api/dictation/settings', { as: ALICE, json: { cleanup: 'off' } })
    expect(await json(await dictate())).toMatchObject({
      text: 'um so this is a fake dictation, uh, of 1.5 seconds',
      cleaned: false,
    })
    expect(llm.calls).toHaveLength(0)
  })

  it('may be read by a Mac’s device token, which can’t change it', async () => {
    const { token } = await connect()
    expect(await json(await call('GET', '/api/dictation/settings', { token }))).toMatchObject({
      cleanup: 'fast',
    })
    expect(
      (await call('PUT', '/api/dictation/settings', { token, json: { cleanup: 'off' } })).status,
    ).toBe(401)
  })
})

describe('the send key and sounds (docs/PLAN-dictate-send-and-sounds.md)', () => {
  it('saves each member’s send key and sounds, and refuses anything else (R1, R2)', async () => {
    expect(
      await json(
        await call('PUT', '/api/dictation/settings', { as: ALICE, json: { sendKey: 'return' } }),
      ),
    ).toMatchObject({ sendKey: 'return', sounds: 'soft', cleanup: 'fast' })
    expect(
      await json(
        await call('PUT', '/api/dictation/settings', { as: ALICE, json: { sounds: 'chime' } }),
      ),
    ).toMatchObject({ sendKey: 'return', sounds: 'chime' })
    await call('PUT', '/api/dictation/settings', { as: ALICE, json: { cleanup: 'off' } })
    expect(await json(await call('GET', '/api/dictation/settings', { as: ALICE }))).toMatchObject({
      sendKey: 'return',
      sounds: 'chime',
      cleanup: 'off',
    })
    expect(await json(await call('GET', '/api/dictation/settings', { as: BOB }))).toMatchObject({
      sendKey: 'space',
      sounds: 'soft',
    })
    for (const bad of [{ sendKey: 'f5' }, { sounds: 'loud' }, { sendKey: 'off', color: 'red' }])
      await json(await call('PUT', '/api/dictation/settings', { as: ALICE, json: bad }), 400)
    expect(
      await json(
        await call('PUT', '/api/dictation/settings', {
          as: ALICE,
          json: { sendKey: 'off', sounds: 'off' },
        }),
      ),
    ).toMatchObject({ sendKey: 'off', sounds: 'off' })
  })
})

describe('"On this Mac only" (docs/PLAN-dictate-models.md, R7, R8)', () => {
  it('saves the speech choice beside the cleanup one, and refuses an empty change', async () => {
    await json(
      await call('PUT', '/api/dictation/settings', { as: ALICE, json: { cleanup: 'careful' } }),
    )
    expect(
      await json(
        await call('PUT', '/api/dictation/settings', { as: ALICE, json: { speech: 'device' } }),
      ),
    ).toMatchObject({ speech: 'device', cleanup: 'careful' })
    expect(await json(await call('GET', '/api/dictation/settings', { as: BOB }))).toMatchObject({
      speech: 'online',
    })
    await json(await call('PUT', '/api/dictation/settings', { as: ALICE, json: {} }), 400)
    await json(
      await call('PUT', '/api/dictation/settings', { as: ALICE, json: { speech: 'cloud' } }),
      400,
    )
  })

  it('refuses a Mac’s audio for that member, but not the browser’s', async () => {
    const { token } = await connect()
    await call('PUT', '/api/dictation/settings', { as: ALICE, json: { speech: 'device' } })
    const refused = await json<{ error: { message: string } }>(
      await call('POST', '/api/dictation/transcribe', { token, type: 'audio/wav', body: wav(500) }),
      403,
    )
    expect(refused.error.message).toContain('On this Mac only')
    expect(asr.calls).toHaveLength(0)
    await json(
      await call('POST', '/api/dictation/transcribe', {
        as: ALICE,
        type: 'audio/wav',
        body: wav(500),
      }),
    )
  })

  it('tidies text the Mac heard, with the member’s choice; a device token may send it', async () => {
    const { token } = await connect()
    const text = 'um so this is a fake dictation, uh, of 1.5 seconds'
    const body = await json(
      await call('POST', '/api/dictation/clean', { token, json: { text, app_name: 'Slack' } }),
    )
    expect(body).toMatchObject({
      text: 'So this is a fake dictation of 1.5 seconds.',
      raw: text,
      cleaned: true,
    })
    expect(llm.calls[0]?.model).toBe('claude-haiku-5-5')
    await call('PUT', '/api/dictation/settings', { as: ALICE, json: { cleanup: 'off' } })
    expect(
      await json(await call('POST', '/api/dictation/clean', { token, json: { text } })),
    ).toMatchObject({ text, cleaned: false })
    expect(llm.calls).toHaveLength(1)
    // Explicit "Try again as…" overrides cleanup=off and picks the careful model.
    const forced = await json(
      await call('POST', '/api/dictation/clean', {
        as: ALICE,
        json: { text, mode: 'clean', cleanup: 'careful', force: true, app_name: 'Slack' },
      }),
    )
    expect(forced).toMatchObject({ cleaned: true, raw: text })
    expect(llm.calls[1]?.model).toBe('claude-sonnet-5-5')
    await json(
      await call('POST', '/api/dictation/clean', {
        as: ALICE,
        json: { text, cleanup: 'off' },
      }),
      400,
    )
    await json(
      await call('POST', '/api/dictation/clean', { token, json: { text: 'x'.repeat(40_001) } }),
      400,
    )
  })
})

describe('an iPhone dictating through Apple Shortcuts (docs/PLAN-iphone-dictation.md)', () => {
  async function connectIphone(as = ALICE): Promise<{ id: string; kind: string; token: string }> {
    return json(
      await call('POST', '/api/dictation/devices', {
        as,
        json: { name: 'Rajiv’s iPhone', kind: 'iphone' },
      }),
      201,
    )
  }

  it('R1: a member connects an iPhone and gets a Dictate key, once', async () => {
    const iphone = await connectIphone()
    expect(iphone).toMatchObject({ kind: 'iphone', name: 'Rajiv’s iPhone' })
    expect(iphone.token).toMatch(/^hdt_/)
    const listed = await json<Array<Record<string, unknown>>>(
      await call('GET', '/api/dictation/devices?kind=iphone', { as: ALICE }),
    )
    expect(listed).toEqual([expect.objectContaining({ id: iphone.id, kind: 'iphone' })])
    expect(listed[0]).not.toHaveProperty('token')
  })

  it('R2: the iPhone key dictates and reads the cleanup choice, and does nothing else', async () => {
    const { token } = await connectIphone()
    expect(
      await json(
        await call('POST', '/api/dictation/transcribe', {
          token,
          type: 'audio/wav',
          body: wav(500),
        }),
      ),
    ).toMatchObject({ cleaned: true })
    await json(await call('GET', '/api/dictation/settings', { token }))
    const refused: Array<[string, string, Options?]> = [
      ['GET', '/api/dictation/words'],
      ['PUT', '/api/dictation/words', { json: { scope: 'team', words: ['x'] } }],
      ['PUT', '/api/dictation/words/heard-as', { json: { scope: 'team', word: 'x', heard: [] } }],
      ['POST', '/api/dictation/clean', { json: { text: 'hello' } }],
      ['POST', '/api/dictation/direct-token'],
    ]
    for (const [method, url, opts] of refused) {
      expect((await call(method, url, { ...opts, token })).status, `${method} ${url}`).toBe(401)
    }
    for (const [method, url] of [
      ['GET', '/api/me'],
      ['GET', '/api/spaces/team/tree'],
      ['GET', '/api/widgets/today'],
      ['GET', '/api/dictation/devices'],
      ['GET', '/api/tokens'],
    ] as const) {
      expect((await call(method, url, { token })).status, `${method} ${url}`).toBe(401)
    }
  })

  it('R2: the iPhone key can’t open the live dictation stream, a Mac’s job', async () => {
    const { token } = await connectIphone()
    await expect(
      authenticateDevice(services.auth, services.dictation.store, token),
    ).rejects.toThrow(/disconnected/)
    const mac = await connect()
    await expect(
      authenticateDevice(services.auth, services.dictation.store, mac.token),
    ).resolves.toMatchObject({ deviceId: mac.id })
  })

  it('R3: takes Shortcuts’ m4a recordings as mp4', async () => {
    const { token } = await connectIphone()
    for (const type of ['audio/x-m4a', 'audio/m4a']) {
      await json(
        await call('POST', '/api/dictation/transcribe', {
          token,
          type,
          body: new Uint8Array(3200),
        }),
      )
      expect(asr.calls.at(-1)?.mimeType).toBe('audio/mp4')
    }
    // Sent with no type, an MP4 is known by its first box; anything else untyped is refused.
    const mp4 = new Uint8Array(3200)
    mp4.set([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])
    await json(
      await call('POST', '/api/dictation/transcribe', {
        token,
        type: 'application/octet-stream',
        body: mp4,
      }),
    )
    expect(asr.calls.at(-1)?.mimeType).toBe('audio/mp4')
    expect(
      (
        await call('POST', '/api/dictation/transcribe', {
          token,
          type: 'application/octet-stream',
          body: new Uint8Array(3200),
        })
      ).status,
    ).toBe(415)
  })

  it('R4: "On this Mac only" refuses a Mac’s recording but never an iPhone’s', async () => {
    const iphone = await connectIphone()
    const mac = await connect()
    await call('PUT', '/api/dictation/settings', { as: ALICE, json: { speech: 'device' } })
    await json(
      await call('POST', '/api/dictation/transcribe', {
        token: mac.token,
        type: 'audio/wav',
        body: wav(500),
      }),
      403,
    )
    await json(
      await call('POST', '/api/dictation/transcribe', {
        token: iphone.token,
        type: 'audio/wav',
        body: wav(500),
      }),
    )
  })

  it('R5: Disconnect revokes an iPhone, and Macs and iPhones are listed apart', async () => {
    const iphone = await connectIphone()
    const mac = await connect()
    const macs = await json<Array<{ id: string }>>(
      await call('GET', '/api/dictation/devices', { as: ALICE }),
    )
    expect(macs.map((d) => d.id)).toEqual([mac.id])
    await json(await call('DELETE', `/api/dictation/devices/${iphone.id}`, { as: ALICE }), 204)
    // An iPhone can also disconnect itself.
    const other = await connectIphone()
    await json(await call('DELETE', '/api/dictation/devices/self', { token: other.token }), 204)
    expect(
      (
        await call('POST', '/api/dictation/transcribe', {
          token: iphone.token,
          type: 'audio/wav',
          body: wav(200),
        })
      ).status,
    ).toBe(401)
  })
})

describe('POST /api/dictation/direct-token', () => {
  it('needs a session or Mac device token', async () => {
    expect((await call('POST', '/api/dictation/direct-token')).status).toBe(401)
  })

  it('returns 404 when the transcriber does not support direct streaming', async () => {
    const mac = await connect()
    const res = await call('POST', '/api/dictation/direct-token', { token: mac.token })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('returns a short-lived grant with Cache-Control: no-store for a Mac token', async () => {
    asr.grantDirectToken = async () => ({
      token: 'dg_jwt_direct_test',
      expiresIn: 600,
    })
    const mac = await connect()
    const res = await call('POST', '/api/dictation/direct-token', { token: mac.token })
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await json<Record<string, unknown>>(res, 200)
    expect(body).toMatchObject({
      provider: 'deepgram',
      token: 'dg_jwt_direct_test',
      url: 'wss://api.deepgram.com/v1/listen',
    })
    expect(typeof body.expiresAt).toBe('string')
    expect(Number.isNaN(Date.parse(body.expiresAt as string))).toBe(false)
  })

  it('refuses a Mac token when speech is set to "On this Mac only"', async () => {
    asr.grantDirectToken = async () => ({
      token: 'dg_jwt_direct_test',
      expiresIn: 600,
    })
    const mac = await connect()
    await call('PUT', '/api/dictation/settings', { as: ALICE, json: { speech: 'device' } })
    const res = await call('POST', '/api/dictation/direct-token', { token: mac.token })
    expect(res.status).toBe(403)
  })
})

describe('selected text + dictate (docs/PLAN-dictate-selected-text.md)', () => {
  it('accepts X-Hotsauce-Selected-Text base64 header on /clean and JSON selected_text', async () => {
    const mac = await connect()
    const selected = 'We should probably consider moving the launch to next Friday.'
    const encoded = Buffer.from(selected, 'utf8').toString('base64')
    const headerRes = await app.request('/api/dictation/clean', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${mac.token}`,
        'content-type': 'application/json',
        'x-hotsauce-selected-text': encoded,
      },
      body: JSON.stringify({ text: 'Make this shorter.', mode: 'clean' }),
    })
    const headerBody = await json<{ text: string; cleaned: boolean }>(headerRes, 200)
    expect(headerBody.cleaned).toBe(true)
    expect(llm.calls.at(-1)?.messages[0]?.content).toContain(selected)

    const jsonRes = await call('POST', '/api/dictation/clean', {
      as: ALICE,
      json: {
        text: 'Turn into bullets.',
        mode: 'clean',
        selected_text: 'Alpha and beta and gamma.',
      },
    })
    const jsonBody = await json<{ text: string; cleaned: boolean }>(jsonRes, 200)
    expect(jsonBody.cleaned).toBe(true)
    expect(llm.calls.at(-1)?.messages[0]?.content).toContain('Alpha and beta and gamma.')

    const transcribeSelected = 'Original draft paragraph for upload path.'
    const transcribeRes = await app.request('/api/dictation/transcribe?mode=clean', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${mac.token}`,
        'content-type': 'audio/wav',
        'x-hotsauce-selected-text': Buffer.from(transcribeSelected, 'utf8').toString('base64'),
      },
      body: Buffer.from(wav(500)),
    })
    const transcribeBody = await json<{ text: string; cleaned: boolean }>(transcribeRes, 200)
    expect(transcribeBody.cleaned).toBe(true)
    expect(llm.calls.at(-1)?.messages[0]?.content).toContain(transcribeSelected)
  })
})

describe('one dictation counts once in Year in review, however many cleanups it takes', () => {
  const ID = '6F9619FF-8B86-D011-B42D-00C04FC964FF'
  const tallied = (email = ALICE) =>
    services.dictation.store
      .tallyForYear(new Date().getUTCFullYear())
      .find((r) => r.email === email) ?? { dictations: 0, words: 0 }
  const clean = (text: string, extra: Record<string, unknown> = {}, as = ALICE) =>
    call('POST', '/api/dictation/clean', { as, json: { text, mode: 'literal', ...extra } })

  it('counts three cleanups of one dictation as one, with the final words', async () => {
    await json(await clean('one two', { dictation_id: ID }))
    await json(await clean('one two three four', { dictation_id: ID }))
    await json(await clean('one two three four five six', { dictation_id: ID }))
    expect(tallied()).toMatchObject({ dictations: 1, words: 6 })
  })

  it('follows a final cleanup that is shorter than an early one', async () => {
    await json(await clean('one two three four five', { dictation_id: ID }))
    await json(await clean('one two three', { dictation_id: ID }))
    expect(tallied()).toMatchObject({ dictations: 1, words: 3 })
  })

  it('counts every call without an id, as before', async () => {
    await json(await clean('one two'))
    await json(await clean('one two three'))
    expect(tallied()).toMatchObject({ dictations: 2, words: 5 })
  })

  it('still takes a slot for every call: the 31st in a minute is refused', async () => {
    for (let i = 0; i < 30; i++) await json(await clean(`word ${i}`, { dictation_id: ID }))
    const refused = await json<{ error: { code: string } }>(
      await clean('word 31', { dictation_id: ID }),
      429,
    )
    expect(refused.error.code).toBe('rate_limited')
    expect(tallied()).toMatchObject({ dictations: 1, words: 2 })
  })

  it('keeps the same id from two members apart', async () => {
    await json(await clean('one two', { dictation_id: ID }))
    await json(await clean('one two three', { dictation_id: ID }, BOB))
    await json(await clean('one two three four', { dictation_id: ID }, BOB))
    expect(tallied(ALICE)).toMatchObject({ dictations: 1, words: 2 })
    expect(tallied(BOB)).toMatchObject({ dictations: 1, words: 4 })
  })

  it('takes the id from the Mac’s header too, which an older server ignores', async () => {
    const headers = { 'x-hotsauce-dictation-id': ID }
    for (const text of ['one two', 'one two three']) {
      await json(
        await call('POST', '/api/dictation/clean', {
          as: ALICE,
          headers,
          json: { text, mode: 'literal' },
        }),
      )
    }
    expect(tallied()).toMatchObject({ dictations: 1, words: 3 })
    // A header that doesn't fit is ignored: the cleanup still answers, counted on its own.
    await json(
      await call('POST', '/api/dictation/clean', {
        as: ALICE,
        headers: { 'x-hotsauce-dictation-id': 'bad id!' },
        json: { text: 'hi', mode: 'literal' },
      }),
    )
    expect(tallied()).toMatchObject({ dictations: 2, words: 4 })
  })

  it('refuses an id that isn’t a short run of letters, digits and dashes', async () => {
    await json(await clean('hi', { dictation_id: 'not an id!' }), 400)
    await json(await clean('hi', { dictation_id: 'x'.repeat(65) }), 400)
    await json(await clean('hi', { dictation_id: 'short' }), 400)
  })
})
