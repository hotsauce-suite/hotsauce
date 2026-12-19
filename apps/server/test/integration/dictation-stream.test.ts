import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import {
  DictationSocketServer,
  WS_DICTATION_FAILED,
  WS_DICTATION_FORBIDDEN,
  WS_DICTATION_UNAUTHORIZED,
} from '../../src/dictation/index.js'
import { FakeLLM, FakeTranscriber } from '../../src/meetings/index.js'
import { createServices, type Services } from '../../src/services.js'
import { attachWebSocket } from '../../src/sync/index.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

const ALICE = 'alice@example.test'

let root: string
let services: Services
let server: Server
let base: string
let llm: FakeLLM

beforeEach(async () => {
  root = await makeTempDir('hotsauce-dictation-stream-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
  })
  llm = new FakeLLM()
  services = createServices(config, { llm, transcriber: new FakeTranscriber() })
  await services.spaces.ensureTeamSpace()
  const app = new Hono()
  const inject = attachWebSocket(
    app,
    services.broadcaster,
    services.meetings.sockets,
    services.dictationSockets,
  )
  app.route('/', createApp(services))
  server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }) as Server
  inject(server)
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve))
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  services.index.close()
  services.dictation.store.close()
  await removeDir(root)
})

function token(email = ALICE): string {
  return services.dictation.store.createDevice({ userId: `dev:${email}`, email }, 'Mac').token
}

interface Outcome {
  messages: Array<Record<string, unknown>>
  close: { code: number; reason: string }
}

/** Opens /ws/dictation, runs `script` on the open socket, and resolves when the server closes it. */
async function stream(script: (ws: WebSocket) => void): Promise<Outcome> {
  const ws = new WebSocket(`ws://${base}/ws/dictation`)
  ws.binaryType = 'arraybuffer'
  const messages: Array<Record<string, unknown>> = []
  ws.addEventListener('message', (e) => messages.push(JSON.parse(String(e.data))))
  const close = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason })),
  )
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', reject)
  })
  script(ws)
  return { messages, close: await close }
}

/** `ms` of 16 kHz PCM16, in 100 ms frames. */
function frames(ms: number): Uint8Array[] {
  return Array.from({ length: ms / 100 }, () => new Uint8Array(3_200))
}

describe('/ws/dictation', () => {
  it('streams audio as it is spoken and answers finish with the result', async () => {
    const t = token()
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: t, mode: 'clean', app_name: 'Slack' }))
      // Sent straight away, before `ready`: held until the transcriber is up.
      for (const frame of frames(2_000)) ws.send(frame)
      ws.send(JSON.stringify({ type: 'finish' }))
    })
    expect(close.code).toBe(1000)
    expect(messages[0]).toEqual({ type: 'ready' })
    // Six plain words: pasted as Deepgram gave them, no model.
    expect(messages[1]).toMatchObject({
      type: 'result',
      raw: 'me segment 1 me segment 2',
      cleaned: false,
      durationMs: 2_000,
      ms: { llm: 0 },
    })
    expect(llm.calls).toHaveLength(0)
    const logged = vi
      .mocked(console.log)
      .mock.calls.map((c) => c.join(' '))
      .find((l) => l.startsWith('dictation {'))
    expect(logged).toContain('"via":"stream"')
    expect(logged).toContain('"skipped":true')
    expect(logged).not.toContain('segment')
  })

  it('cleans a long dictation during a pause, so key-up finds it ready', async () => {
    const t = token()
    const { messages } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: t, mode: 'clean', app_name: 'Slack' }))
      // 15 s: "me segment 1 … me segment 15", 45 words, so it goes to the model.
      for (const frame of frames(15_000)) ws.send(frame)
      // The member stops talking, then lets go of the key.
      setTimeout(() => ws.send(JSON.stringify({ type: 'finish' })), 600)
    })
    expect(messages.at(-1)).toMatchObject({ type: 'result', cleaned: true })
    expect(llm.calls).toHaveLength(1)
    const logged = vi
      .mocked(console.log)
      .mock.calls.map((c) => c.join(' '))
      .find((l) => l.startsWith('dictation {'))
    expect(logged).toContain('"speculated":true')
  })

  // docs/PLAN-dictate-stalled-server.md, S5: a stalled cleanup costs the budget, not the Mac's wait.
  it('sends the words as heard when the cleanup runs past its budget after key-up', async () => {
    const stalled = new FakeLLM(() => new Promise<string>(() => {}))
    const local = createServices(
      loadConfig({
        NODE_ENV: 'test',
        AUTH_MODE: 'dev',
        HOST_KIND: 'local',
        DATA_DIR: join(root, 'data3'),
        LOCAL_HOST_DIR: join(root, 'remotes3'),
        ALLOWED_EMAIL_DOMAINS: 'example.test',
      }),
      { llm: stalled, transcriber: new FakeTranscriber() },
    )
    const sockets = new DictationSocketServer({
      dictation: local.dictation,
      auth: local.auth,
      transcriber: new FakeTranscriber(),
      cleanupBudgetMs: 150,
    })
    const t = local.dictation.store.createDevice(
      { userId: `dev:${ALICE}`, email: ALICE },
      'Mac',
    ).token
    const sent: string[] = []
    const started = performance.now()
    await new Promise<void>((resolve) => {
      const handlers = sockets.connect({ send: (d) => sent.push(d), close: () => resolve() })
      handlers.text(JSON.stringify({ type: 'start', token: t }))
      // 15 s of speech: 45 words, so it goes to the model, which never answers.
      for (const frame of frames(15_000)) handlers.binary(frame)
      handlers.text(JSON.stringify({ type: 'finish' }))
    })
    expect(performance.now() - started).toBeLessThan(2_000)
    const result = JSON.parse(sent.at(-1) ?? '{}')
    expect(result).toMatchObject({ type: 'result', cleaned: false })
    expect(result.text).toBe(result.raw)
    expect(result.raw).toContain('me segment 15')
    expect(stalled.calls.length).toBeGreaterThanOrEqual(1)
    local.index.close()
    local.dictation.store.close()
  })

  it('speculates at most four times, one at a time, however many pauses', async () => {
    const slow = new FakeLLM(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40))
      return '<cleaned>Cleaned.</cleaned>'
    })
    const local = createServices(
      loadConfig({
        NODE_ENV: 'test',
        AUTH_MODE: 'dev',
        HOST_KIND: 'local',
        DATA_DIR: join(root, 'data2'),
        LOCAL_HOST_DIR: join(root, 'remotes2'),
        ALLOWED_EMAIL_DOMAINS: 'example.test',
      }),
      { llm: slow, transcriber: new FakeTranscriber() },
    )
    const sockets = new DictationSocketServer({
      dictation: local.dictation,
      auth: local.auth,
      transcriber: new FakeTranscriber(),
      speculateAfterMs: 10,
    })
    const t = local.dictation.store.createDevice(
      { userId: `dev:${ALICE}`, email: ALICE },
      'Mac',
    ).token
    const sent: string[] = []
    const done = new Promise<void>((resolve) => {
      const handlers = sockets.connect({ send: (d) => sent.push(d), close: () => resolve() })
      handlers.text(JSON.stringify({ type: 'start', token: t }))
      void (async () => {
        await new Promise((r) => setTimeout(r, 20))
        // 20 seconds of speech with a pause after every second: 20 chances to speculate.
        for (let second = 0; second < 20; second++) {
          for (const frame of frames(1_000)) handlers.binary(frame)
          await new Promise((r) => setTimeout(r, 25))
        }
        handlers.text(JSON.stringify({ type: 'finish' }))
      })()
    })
    await done
    expect(JSON.parse(sent.at(-1) ?? '{}')).toMatchObject({ type: 'result' })
    // Four speculations at most, plus the final cleanup if the last one didn't match.
    expect(slow.calls.length).toBeLessThanOrEqual(5)
    local.index.close()
    local.dictation.store.close()
  })

  it('follows the member’s cleanup choice: Careful’s model, or none for Off', async () => {
    const t = token()
    const long = () =>
      stream((ws) => {
        ws.send(JSON.stringify({ type: 'start', token: t, mode: 'clean', app_name: 'Slack' }))
        for (const frame of frames(15_000)) ws.send(frame)
        setTimeout(() => ws.send(JSON.stringify({ type: 'finish' })), 600)
      })
    services.dictation.store.setCleanupChoice(`dev:${ALICE}`, 'careful')
    expect((await long()).messages.at(-1)).toMatchObject({ type: 'result', cleaned: true })
    expect(llm.calls.map((c) => c.model)).toEqual(['claude-sonnet-5-5'])
    services.dictation.store.setCleanupChoice(`dev:${ALICE}`, 'off')
    expect((await long()).messages.at(-1)).toMatchObject({ type: 'result', cleaned: false })
    expect(llm.calls).toHaveLength(1)
  })

  it('literal mode skips the model', async () => {
    const t = token()
    const { messages } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: t, mode: 'literal' }))
      for (const frame of frames(1_000)) ws.send(frame)
      ws.send(JSON.stringify({ type: 'finish' }))
    })
    expect(messages.at(-1)).toMatchObject({ type: 'result', text: 'me segment 1', cleaned: false })
    expect(llm.calls).toHaveLength(0)
  })

  it('refuses a bad or revoked token with 4401', async () => {
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: 'hdt_madeupmadeupmadeup' }))
    })
    expect(close.code).toBe(WS_DICTATION_UNAUTHORIZED)
    expect(messages).toEqual([expect.objectContaining({ type: 'error', code: 'unauthorized' })])

    const missing = await stream((ws) => ws.send(JSON.stringify({ type: 'finish' })))
    expect(missing.close.code).toBe(WS_DICTATION_UNAUTHORIZED)
  })

  it('refuses the audio of a member on “On this Mac only” with 4403', async () => {
    const t = token()
    services.dictation.store.setSpeechChoice(`dev:${ALICE}`, 'device')
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: t, mode: 'clean' }))
      for (const frame of frames(500)) ws.send(frame)
    })
    expect(close.code).toBe(WS_DICTATION_FORBIDDEN)
    expect(messages).toEqual([expect.objectContaining({ type: 'error', code: 'forbidden' })])
  })

  it('cancel closes without a result or a model call', async () => {
    const t = token()
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: t }))
      for (const frame of frames(1_000)) ws.send(frame)
      ws.send(JSON.stringify({ type: 'cancel' }))
    })
    expect(close).toEqual({ code: 1000, reason: 'cancelled' })
    expect(messages.some((m) => m.type === 'result')).toBe(false)
    expect(llm.calls).toHaveLength(0)
  })

  it('refuses more than 10 minutes of audio', async () => {
    const t = token()
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: t }))
      const big = new Uint8Array(200_000)
      for (let i = 0; i < 100; i++) ws.send(big) // 20 MB: more than 10 minutes of 16 kHz PCM16
    })
    expect(close.code).toBe(WS_DICTATION_FAILED)
    expect(messages.at(-1)).toMatchObject({ type: 'error', code: 'bad_request' })
  })

  it('ends a stream that goes quiet', async () => {
    const quiet = new DictationSocketServer({
      dictation: services.dictation,
      auth: services.auth,
      transcriber: new FakeTranscriber(),
      idleMs: 200,
    })
    const sent: string[] = []
    const closed = new Promise<number>((resolve) => {
      const handlers = quiet.connect({ send: (d) => sent.push(d), close: (code) => resolve(code) })
      handlers.text(JSON.stringify({ type: 'start', token: token() }))
      handlers.binary(new Uint8Array(3_200))
    })
    expect(await closed).toBe(WS_DICTATION_FAILED)
    expect(JSON.parse(sent.at(-1) ?? '{}')).toMatchObject({ type: 'error', code: 'asr_error' })
  })

  it('counts against the same 30 a minute as uploads', async () => {
    const t = token()
    const alice = await services.auth.principalForUser(`dev:${ALICE}`)
    if (!alice) throw new Error('no dev principal')
    for (let i = 0; i < 30; i++) services.dictation.takeSlot(alice)
    const { messages } = await stream((ws) => ws.send(JSON.stringify({ type: 'start', token: t })))
    expect(messages[0]).toMatchObject({ type: 'error', code: 'rate_limited' })
  })

  it('forwards live interim and settled partials when live is true', async () => {
    const liveServer = new DictationSocketServer({
      dictation: services.dictation,
      auth: services.auth,
      transcriber: new FakeTranscriber({ partials: true }),
    })
    const sent: Array<Record<string, unknown>> = []
    const closed = new Promise<number>((resolve) => {
      const handlers = liveServer.connect({
        send: (d) => sent.push(JSON.parse(d)),
        close: (code) => resolve(code),
      })
      handlers.text(JSON.stringify({ type: 'start', token: token(), live: true }))
      void (async () => {
        await new Promise((r) => setTimeout(r, 20))
        // 500 ms triggers interim for segment 1, another 500 ms finalizes segment 1, 500 ms more triggers interim for segment 2.
        for (const frame of frames(1_500)) handlers.binary(frame)
        handlers.text(JSON.stringify({ type: 'finish' }))
      })()
    })
    expect(await closed).toBe(1000)
    expect(sent[0]).toEqual({ type: 'ready' })
    const partials = sent.filter((m) => m.type === 'partial')
    expect(partials).toEqual([
      { type: 'partial', text: '', interim: 'me segment 1' },
      { type: 'partial', text: 'me segment 1', interim: '' },
      { type: 'partial', text: 'me segment 1', interim: 'me segment 2' },
    ])
    expect(sent.at(-1)).toMatchObject({
      type: 'result',
      raw: 'me segment 1 me segment 2',
    })
  })

  it('accepts browser session auth (devUser) even when the member uses On this Mac only, and refuses phone/access tokens', async () => {
    services.dictation.store.setSpeechChoice(`dev:${ALICE}`, 'device')
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', devUser: ALICE, mode: 'clean', live: true }))
      for (const frame of frames(1_000)) ws.send(frame)
      ws.send(JSON.stringify({ type: 'finish' }))
    })
    expect(close.code).toBe(1000)
    expect(messages[0]).toEqual({ type: 'ready' })
    expect(messages.some((m) => m.type === 'partial' && m.text === 'me segment 1')).toBe(true)
    expect(messages.at(-1)).toMatchObject({ type: 'result', raw: 'me segment 1' })

    const phoneToken = services.dictation.store.createDevice(
      { userId: `dev:${ALICE}`, email: ALICE },
      'Phone',
      'phone',
    ).token
    const phoneRes = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: phoneToken, live: true }))
    })
    expect(phoneRes.close.code).toBe(WS_DICTATION_UNAUTHORIZED)

    const badDomain = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', devUser: 'stranger@other.test', live: true }))
    })
    expect(badDomain.close.code).toBe(WS_DICTATION_UNAUTHORIZED)
  })

  it('honors a mode override sent on finish when the user switched mode mid-dictation', async () => {
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: token(), mode: 'clean' }))
      for (const frame of frames(1_000)) ws.send(frame)
      ws.send(JSON.stringify({ type: 'finish', mode: 'literal' }))
    })
    expect(close.code).toBe(1000)
    expect(messages.at(-1)).toMatchObject({
      type: 'result',
      cleaned: false,
      raw: 'me segment 1',
      text: 'me segment 1',
    })
  })

  it('keeps a paused stream alive past the idle timeout and combines audio across resume', async () => {
    const pausable = new DictationSocketServer({
      dictation: services.dictation,
      auth: services.auth,
      transcriber: new FakeTranscriber(),
      idleMs: 120,
      pauseMs: 2_000,
    })
    const sent: Array<Record<string, unknown>> = []
    const t = token()
    const closed = new Promise<number>((resolve) => {
      const handlers = pausable.connect({
        send: (d) => sent.push(JSON.parse(d) as Record<string, unknown>),
        close: (code) => resolve(code),
      })
      handlers.text(JSON.stringify({ type: 'start', token: t, mode: 'literal' }))
      void (async () => {
        await new Promise((r) => setTimeout(r, 30))
        for (const frame of frames(1_000)) handlers.binary(frame)
        handlers.text(JSON.stringify({ type: 'pause' }))
        // Wait well past idleMs (120 ms): paused stream must stay open, and stray frames are ignored.
        await new Promise((r) => setTimeout(r, 220))
        for (const frame of frames(1_000)) handlers.binary(frame)
        handlers.text(JSON.stringify({ type: 'resume' }))
        for (const frame of frames(1_000)) handlers.binary(frame)
        handlers.text(JSON.stringify({ type: 'finish' }))
      })()
    })
    expect(await closed).toBe(1000)
    expect(sent.at(-1)).toMatchObject({
      type: 'result',
      raw: 'me segment 1 me segment 2',
      text: 'me segment 1 me segment 2',
    })
  })

  it('flushes and returns the transcript when finished while paused', async () => {
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: token(), mode: 'literal' }))
      for (const frame of frames(1_000)) ws.send(frame)
      ws.send(JSON.stringify({ type: 'pause' }))
      ws.send(JSON.stringify({ type: 'finish' }))
    })
    expect(close.code).toBe(1000)
    expect(messages.at(-1)).toMatchObject({
      type: 'result',
      raw: 'me segment 1',
      text: 'me segment 1',
    })
  })

  it('passes selected_text sent on finish to the cleanup prompt', async () => {
    const { messages, close } = await stream((ws) => {
      ws.send(JSON.stringify({ type: 'start', token: token(), mode: 'clean' }))
      for (const frame of frames(1_000)) ws.send(frame)
      ws.send(
        JSON.stringify({
          type: 'finish',
          selected_text: 'Please revise this draft paragraph.',
        }),
      )
    })
    expect(close.code).toBe(1000)
    expect(messages.at(-1)).toMatchObject({ type: 'result', cleaned: true })
    expect(llm.calls.at(-1)?.messages[0]?.content).toContain('Please revise this draft paragraph.')
  })
})
