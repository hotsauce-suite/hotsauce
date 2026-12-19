import { join } from 'node:path'
import { parseFrontmatter } from '@hotsauce/format'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { wavHeader } from '../../src/meetings/audio/wav.js'
import { FakeLLM, scriptedResponse } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

const MORGAN = 'morgan@example.test'
const RAJIV = 'rajiv@example.test'

let root: string
let services: Services
let app: ReturnType<typeof createApp>

function makeWav(seconds = 2): Uint8Array<ArrayBuffer> {
  const pcmBytes = seconds * 32_000
  const header = wavHeader(pcmBytes)
  const out = new Uint8Array(header.byteLength + pcmBytes)
  out.set(header, 0)
  return out
}

async function call(
  method: string,
  url: string,
  opts: { as?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    'x-hearth-dev-user': opts.as ?? MORGAN,
    ...(opts.headers ?? {}),
  }
  let body = opts.body
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(opts.json)
  }
  return app.request(url, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  })
}

// biome-ignore lint/suspicious/noExplicitAny: assertions verify response shapes
async function api<T = any>(
  method: string,
  url: string,
  opts: { as?: string; json?: unknown; body?: BodyInit; status?: number } = {},
): Promise<T> {
  const res = await call(method, url, opts)
  const text = await res.text()
  expect(res.status, `${method} ${url} -> ${text}`).toBe(opts.status ?? 200)
  return (text ? JSON.parse(text) : null) as T
}

beforeEach(async () => {
  root = await makeTempDir('hotsauce-voice-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    APP_EDITION: 'voice',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    PUBLIC_URL: 'https://voice.example.test',
  })
  services = createServices(config, { llm: new FakeLLM(scriptedResponse) })
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
  await api('GET', '/api/me', { as: MORGAN })
  await api('GET', '/api/me', { as: RAJIV })
})

afterEach(async () => {
  await services.editions.close()
  await services.links.idle()
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

describe('Hotsauce Voice edition integration', () => {
  it('exposes voice edition in /api/health and defaults product name to Hotsauce Voice', async () => {
    const health = await api('GET', '/api/health')
    expect(health.edition).toBe('voice')
    expect(health.productName).toBe('Hotsauce Voice')
  })

  it('defaults scheduled meetings to team space, ad-hoc to personal, and allows flipping space live', async () => {
    const upcoming = await api<Array<{ id: string; title: string }>>(
      'GET',
      '/api/calendar/upcoming?from=2000-01-01T00:00:00Z&to=2099-01-01T00:00:00Z',
    )
    const first = upcoming[0]
    expect(first).toBeDefined()
    const scheduled = await api('POST', '/api/meetings/sessions', {
      json: {
        title: first?.title ?? 'Scheduled call',
        template: 'general',
        calendarEventId: first?.id,
        tz: 'America/Los_Angeles',
      },
    })
    expect(scheduled.space).toBe('team')

    const flipped = await api('PUT', `/api/meetings/sessions/${scheduled.id}/space`, {
      json: { space: 'personal' },
    })
    expect(flipped.space).toBe('morgan')

    const adhoc = await api('POST', '/api/meetings/sessions', {
      json: {
        title: 'Quick founder note',
        template: 'general',
        tz: 'America/Los_Angeles',
      },
    })
    expect(adhoc.space).toBe('morgan')
  })

  it('persists Quick Dictate history, writing style, and dismissed word suggestions', async () => {
    const created = await api('POST', '/api/dictation/history', {
      status: 201,
      json: { text: 'Let us ship Hotsauce Voice today.', mode: 'clean' },
    })
    expect(created.item.text).toBe('Let us ship Hotsauce Voice today.')

    const listed = await api('GET', '/api/dictation/history')
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0].id).toBe(created.item.id)

    await api('DELETE', `/api/dictation/history/${created.item.id}`, { status: 204 })
    expect((await api('GET', '/api/dictation/history')).items).toHaveLength(0)

    const savedStyle = await api('PUT', '/api/dictation/style', {
      json: { style: 'Short, warm, direct sentences. No filler.' },
    })
    expect(savedStyle.style).toBe('Short, warm, direct sentences. No filler.')
    expect((await api('GET', '/api/dictation/style')).style).toBe(
      'Short, warm, direct sentences. No filler.',
    )

    const wordsBefore = await api<{ suggestions: string[] }>('GET', '/api/dictation/words')
    const firstSuggestion = wordsBefore.suggestions[0]
    expect(firstSuggestion).toBeDefined()
    await api('POST', '/api/dictation/suggestions/dismiss', {
      status: 204,
      json: { word: firstSuggestion },
    })
    const wordsAfter = await api<{ suggestions: string[] }>('GET', '/api/dictation/words')
    expect(wordsAfter.suggestions).not.toContain(firstSuggestion)
  })

  it('uploads a WAV recording, transcribes with speaker labels, keeps audio, and enhances notes', async () => {
    const form = new FormData()
    form.append('file', new File([makeWav(2)], 'investor_call.wav', { type: 'audio/wav' }))
    form.append('space', 'team')
    form.append('title', 'Investor Sync')
    form.append('tz', 'America/Los_Angeles')

    const uploaded = await api<{
      id: string
      space: string
      path: string
      transcriptPath: string
      enhanced: boolean
    }>('POST', '/api/meetings/upload', { status: 201, body: form })
    expect(uploaded.space).toBe('team')
    expect(uploaded.enhanced).toBe(true)

    const note = await services.git.readFile(uploaded.space, uploaded.path)
    expect(note.content).toContain('Investor Sync')
    const transcript = await services.git.readFile(uploaded.space, uploaded.transcriptPath)
    expect(transcript.content).toContain('Speaker 1')
  })

  it('keeps playback and a transcript for a Voice upload above the single request limit', async () => {
    const wav = makeWav(400)
    expect(wav.byteLength).toBeGreaterThan(12 * 1024 * 1024)
    const { id, chunkSize } = await api('POST', '/api/meetings/uploads', {
      status: 201,
      json: {
        filename: 'sync.wav',
        size: wav.byteLength,
        space: 'morgan',
        title: 'Long sync',
        template: 'general',
        keepAudio: true,
      },
    })
    const base = `/api/meetings/uploads/${id}`
    for (let offset = 0; offset < wav.byteLength; offset += chunkSize) {
      await api('PUT', `${base}/chunk?index=${offset / chunkSize}`, {
        status: 204,
        body: wav.slice(offset, offset + chunkSize),
      })
    }
    const saved = await api('POST', `${base}/complete`)
    expect(saved.space).toBe('morgan')
    expect(saved.audioFailed).toBeFalsy()
    const note = await services.git.readFile(saved.space, saved.path)
    const { data } = parseFrontmatter(note.content)
    expect(data.template).toBe('general')
    const transcript = await services.git.readFile(saved.space, saved.transcriptPath)
    expect(transcript.content).toContain('Speaker')
    const audio = await call('GET', `/api/meetings/audio?space=morgan&id=${data.id}&track=them`)
    expect(audio.status).toBe(200)
    expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(12 * 1024 * 1024)
  }, 30_000)

  it('scopes MCP tools strictly to meetings, calendar, search, read, share_link, and how_to', async () => {
    const tokenRes = await api<{ token: string }>('POST', '/api/tokens', {
      status: 201,
      json: { name: 'Claude test' },
    })
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      fetch: (input, init) => {
        const req = input instanceof Request ? input : new Request(input, init)
        const headers = new Headers(req.headers)
        headers.set('authorization', `Bearer ${tokenRes.token}`)
        return Promise.resolve(app.request(new Request(req, { headers })))
      },
    })
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    await client.connect(transport)
    try {
      const { tools } = await client.listTools()
      const names = new Set(tools.map((t) => t.name))
      expect(names.has('list_meetings')).toBe(true)
      expect(names.has('get_meeting')).toBe(true)
      expect(names.has('list_events')).toBe(true)
      expect(names.has('search')).toBe(true)
      expect(names.has('share_link')).toBe(true)

      expect(names.has('list_tasks')).toBe(false)
      expect(names.has('write_file')).toBe(false)
      expect(names.has('list_boards')).toBe(false)
      expect(names.has('list_clips')).toBe(false)
      expect(names.has('get_agent_brief')).toBe(false)

      const space = 'morgan'
      const path = 'docs/private.md'
      const meeting = 'meetings/weekly.md'
      await services.git.commit(space, {
        author: { name: 'Morgan', email: MORGAN },
        message: 'Seed mixed content',
        changes: [
          { path, content: '# Telescope private document' },
          { path: meeting, content: '# Telescope weekly' },
        ],
      })
      await services.syncer.afterHeadChanged(space)
      const read = (path: string) =>
        client.callTool({ name: 'read_file', arguments: { space, path } })
      expect((await read(meeting)).isError).toBeFalsy()
      expect((await read(path)).isError).toBe(true)
      expect((await read('.hearth/dictation/history.json')).isError).toBe(true)
      const share = await client.callTool({
        name: 'share_link',
        arguments: { space, path, on: true },
      })
      expect(share.isError).toBe(true)
      const results = await client.callTool({ name: 'search', arguments: { query: 'Telescope' } })
      expect(JSON.stringify(results.content)).toContain(meeting)
      expect(JSON.stringify(results.content)).not.toContain(path)
      const other = await client.callTool({
        name: 'search',
        arguments: { query: 'Telescope', kind: 'docs' },
      })
      expect(other.isError).toBe(true)
    } finally {
      await client.close()
    }
  })
})
