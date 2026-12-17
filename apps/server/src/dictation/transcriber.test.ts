import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { HotsauceError } from '../errors.js'
import {
  DeepgramDictationTranscriber,
  deepgramBatchUrl,
  FakeDictationTranscriber,
  mapDeepgramResponse,
} from './transcriber.js'

const PRERECORDED: unknown = JSON.parse(
  readFileSync(new URL('../../test/fixtures/deepgram/prerecorded.json', import.meta.url), 'utf8'),
)

describe('mapDeepgramResponse', () => {
  it('takes the first alternative’s transcript and the duration', () => {
    expect(mapDeepgramResponse(PRERECORDED)).toEqual({
      text: 'Um, so I think we should, uh, ship the Acme report on Tuesday. No wait, Wednesday.',
      durationMs: 6250,
    })
  })

  it('gives empty text for silence', () => {
    expect(
      mapDeepgramResponse({
        metadata: { duration: 1 },
        results: { channels: [{ alternatives: [] }] },
      }),
    ).toEqual({ text: '', durationMs: 1000 })
  })

  it('is asr_error for anything else', () => {
    expect(() => mapDeepgramResponse({ err_code: 'Bad Request' })).toThrow(HotsauceError)
  })
})

describe('deepgramBatchUrl', () => {
  it('asks for nova-3 with formatting, each keyterm repeated', () => {
    const url = new URL(
      deepgramBatchUrl('https://api.deepgram.com/v1/listen', {
        keyterms: ['Acme', 'Acme'],
        language: 'en',
      }),
    )
    expect(url.searchParams.get('model')).toBe('nova-3')
    expect(url.searchParams.get('smart_format')).toBe('true')
    expect(url.searchParams.get('punctuate')).toBe('true')
    expect(url.searchParams.get('language')).toBe('en')
    expect(url.searchParams.getAll('keyterm')).toEqual(['Acme', 'Acme'])
  })
})

describe('DeepgramDictationTranscriber', () => {
  it('posts the audio with the key and content type', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(PRERECORDED), { status: 200 }))
    const asr = new DeepgramDictationTranscriber({
      apiKey: 'dg-key',
      fetch: fetch as typeof globalThis.fetch,
    })
    const result = await asr.transcribe(new Uint8Array([1, 2, 3]), {
      mimeType: 'audio/wav',
      keyterms: ['Hotsauce'],
    })
    expect(result.durationMs).toBe(6250)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(new URL(url).searchParams.getAll('keyterm')).toEqual(['Hotsauce'])
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ Authorization: 'Token dg-key', 'Content-Type': 'audio/wav' })
  })

  it('maps a refusal and a network failure to asr_error without the audio', async () => {
    const log = vi.fn()
    const refused = new DeepgramDictationTranscriber({
      apiKey: 'k',
      log,
      fetch: (async () => new Response('{"err_msg":"bad audio"}', { status: 400 })) as typeof fetch,
    })
    await expect(
      refused.transcribe(new Uint8Array(1), { mimeType: 'audio/wav', keyterms: [] }),
    ).rejects.toMatchObject({
      code: 'asr_error',
      status: 502,
    })
    const down = new DeepgramDictationTranscriber({
      apiKey: 'k',
      log,
      fetch: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch,
    })
    await expect(
      down.transcribe(new Uint8Array(1), { mimeType: 'audio/wav', keyterms: [] }),
    ).rejects.toMatchObject({
      code: 'asr_error',
    })
  })

  it('mints a scoped temporary token via /v1/auth/grant and returns null when refused or unreachable', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ access_token: 'jwt-123', expires_in: 600 }), { status: 200 }),
    )
    const asr = new DeepgramDictationTranscriber({
      apiKey: 'dg-key',
      fetch: fetch as typeof globalThis.fetch,
    })
    const grant = await asr.grantDirectToken({ ttlSeconds: 600 })
    expect(grant).toEqual({ token: 'jwt-123', expiresIn: 600 })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.deepgram.com/v1/auth/grant')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({
      Authorization: 'Token dg-key',
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(init.body))).toEqual({ ttl_seconds: 600 })

    const log = vi.fn()
    const forbidden = new DeepgramDictationTranscriber({
      apiKey: 'dg-key',
      log,
      fetch: (async () =>
        new Response('{"err_code":"FORBIDDEN"}', { status: 403 })) as typeof fetch,
    })
    expect(await forbidden.grantDirectToken({ ttlSeconds: 600 })).toBeNull()

    const unreachable = new DeepgramDictationTranscriber({
      apiKey: 'dg-key',
      log,
      fetch: (async () => {
        throw new TypeError('network down')
      }) as unknown as typeof fetch,
    })
    expect(await unreachable.grantDirectToken({ ttlSeconds: 600 })).toBeNull()

    const html = new DeepgramDictationTranscriber({
      apiKey: 'dg-key',
      log,
      fetch: (async () => new Response('<html>oops</html>', { status: 200 })) as typeof fetch,
    })
    expect(await html.grantDirectToken({ ttlSeconds: 600 })).toBeNull()
  })
})

describe('FakeDictationTranscriber', () => {
  it('is deterministic and records its options', async () => {
    const fake = new FakeDictationTranscriber()
    const a = await fake.transcribe(new Uint8Array(32_000), {
      mimeType: 'audio/webm',
      keyterms: ['x'],
    })
    expect(a).toEqual({
      text: 'um so this is a fake dictation, uh, of 1.0 seconds',
      durationMs: 1000,
    })
    expect(fake.calls).toEqual([{ mimeType: 'audio/webm', keyterms: ['x'] }])
  })
})
