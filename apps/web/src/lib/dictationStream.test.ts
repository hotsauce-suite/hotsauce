import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  combineLiveText,
  dictationSocketUrl,
  type LiveDictationState,
  openDictationStream,
  parseDictationFrame,
} from './dictationStream'

class FakeSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSED = 3
  readyState = FakeSocket.CONNECTING
  sent: Array<string | ArrayBuffer> = []
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>()

  addEventListener(type: string, fn: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data)
  }

  close() {
    this.readyState = FakeSocket.CLOSED
    this.emit('close', {})
  }

  emit(type: string, event: unknown) {
    if (type === 'open') this.readyState = FakeSocket.OPEN
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }
}

describe('dictationStream helpers', () => {
  it('combines committed and interim live text cleanly', () => {
    expect(combineLiveText(null)).toBe('')
    expect(combineLiveText({ committed: '', interim: '' })).toBe('')
    expect(combineLiveText({ committed: '', interim: 'hello world' })).toBe('hello world')
    expect(combineLiveText({ committed: 'Hello there.', interim: '' })).toBe('Hello there.')
    expect(combineLiveText({ committed: 'Hello there.', interim: 'how are you' })).toBe(
      'Hello there. how are you',
    )
    expect(combineLiveText({ committed: '  Hello  ', interim: '  world  ' })).toBe('Hello world')
  })

  it('builds ws/wss URLs for /ws/dictation', () => {
    expect(dictationSocketUrl('http://localhost:5173')).toBe('ws://localhost:5173/ws/dictation')
    expect(dictationSocketUrl('https://team.hotsauce.work')).toBe(
      'wss://team.hotsauce.work/ws/dictation',
    )
  })

  it('parses server dictation frames and ignores malformed ones', () => {
    expect(parseDictationFrame(JSON.stringify({ type: 'ready' }))).toEqual({ type: 'ready' })
    expect(
      parseDictationFrame(JSON.stringify({ type: 'partial', text: 'Hi', interim: 'there' })),
    ).toEqual({ type: 'partial', text: 'Hi', interim: 'there' })
    expect(parseDictationFrame(JSON.stringify({ type: 'result', text: 'Hi there.' }))).toEqual({
      type: 'result',
      text: 'Hi there.',
    })
    expect(
      parseDictationFrame(JSON.stringify({ type: 'error', code: 'asr_error', message: 'boom' })),
    ).toEqual({ type: 'error', code: 'asr_error', message: 'boom' })
    expect(parseDictationFrame('not json')).toBeNull()
    expect(parseDictationFrame(JSON.stringify({ type: 'partial', text: 42 }))).toBeNull()
  })
})

describe('openDictationStream', () => {
  let workletPort: { onmessage: ((event: MessageEvent<ArrayBuffer>) => void) | null }

  const installFakeAudio = () => {
    workletPort = { onmessage: null }
    class FakeAudioContext {
      destination = {}
      audioWorklet = { addModule: vi.fn(async () => {}) }
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }))
      createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }))
      resume = vi.fn(async () => {})
      close = vi.fn(async () => {})
    }
    class FakeAudioWorkletNode {
      port = workletPort
      connect = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode)
    vi.stubGlobal('WebSocket', FakeSocket)
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('never opens a socket for an abandoned microphone request', async () => {
    installFakeAudio()
    const request = new AbortController()
    const createSocket = vi.fn(() => new FakeSocket() as unknown as WebSocket)
    const pending = openDictationStream({} as MediaStream, {
      signal: request.signal,
      onPartial: vi.fn(),
      createSocket,
      getHeaders: async () => ({ 'x-hearth-dev-user': 'ada@example.test' }),
    })
    request.abort()
    expect(await pending).toBeNull()
    expect(createSocket).not.toHaveBeenCalled()
  })

  it('uses the complete backup when offline startup overflows the audio queue', async () => {
    installFakeAudio()
    const session = await openDictationStream({} as MediaStream, {
      onPartial: vi.fn(),
      createSocket: () => new FakeSocket() as unknown as WebSocket,
      getHeaders: async () => ({ 'x-hearth-dev-user': 'ada@example.test' }),
    })
    workletPort.onmessage?.({ data: new ArrayBuffer(400_000) } as MessageEvent<ArrayBuffer>)
    expect(await session?.finish()).toBeNull()
    expect(workletPort.onmessage).toBeNull()
  })

  it('streams PCM frames, emits live partials, and resolves with the final result', async () => {
    installFakeAudio()
    const socket = new FakeSocket()
    const partials: LiveDictationState[] = []
    const session = await openDictationStream({} as MediaStream, {
      onPartial: (s) => partials.push(s),
      createSocket: () => socket as unknown as WebSocket,
      getHeaders: async () => ({ 'x-hearth-dev-user': 'ada@example.test' }),
    })
    expect(session).not.toBeNull()

    // Emit one PCM frame before socket opens (queued), then open the socket.
    workletPort.onmessage?.({ data: new ArrayBuffer(3200) } as MessageEvent<ArrayBuffer>)
    socket.emit('open', {})
    expect(JSON.parse(String(socket.sent[0]))).toEqual({
      type: 'start',
      devUser: 'ada@example.test',
      mode: 'clean',
      live: true,
    })
    expect(socket.sent[1]).toBeInstanceOf(ArrayBuffer)

    socket.emit('message', {
      data: JSON.stringify({ type: 'partial', text: 'Hello', interim: 'world' }),
    })
    expect(partials).toEqual([{ committed: 'Hello', interim: 'world' }])

    const done = session?.finish()
    expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({ type: 'finish' })
    socket.emit('message', { data: JSON.stringify({ type: 'result', text: 'Hello world.' }) })
    expect(await done).toBe('Hello world.')
  })

  it('returns null on finish when zero audio frames were captured so upload fallback runs', async () => {
    installFakeAudio()
    const socket = new FakeSocket()
    const session = await openDictationStream({} as MediaStream, {
      onPartial: vi.fn(),
      createSocket: () => socket as unknown as WebSocket,
      getHeaders: async () => ({ authorization: 'Bearer jwt-123' }),
    })
    socket.emit('open', {})
    expect(await session?.finish()).toBeNull()
  })

  it('clears stale live preview when the stream errors mid-dictation', async () => {
    installFakeAudio()
    const socket = new FakeSocket()
    const partials: LiveDictationState[] = []
    const session = await openDictationStream({} as MediaStream, {
      onPartial: (s) => partials.push(s),
      createSocket: () => socket as unknown as WebSocket,
      getHeaders: async () => ({ authorization: 'Bearer jwt-123' }),
    })
    socket.emit('open', {})
    workletPort.onmessage?.({ data: new ArrayBuffer(3200) } as MessageEvent<ArrayBuffer>)
    socket.emit('message', {
      data: JSON.stringify({ type: 'partial', text: 'Testing', interim: 'live' }),
    })
    socket.emit('message', {
      data: JSON.stringify({ type: 'error', code: 'asr_error', message: 'dropped' }),
    })
    expect(partials.at(-1)).toEqual({ committed: '', interim: '' })
    expect(await session?.finish()).toBeNull()
  })
})
