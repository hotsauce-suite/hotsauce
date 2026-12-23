import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { HttpResponse, http } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { meetingsApi } from '../../../api/meetings'
import { mockApi, server } from '../../../test/mockServer'
import * as background from '../audio/backgroundKeepAlive'
import type { Capture } from '../audio/capture'
import { type Recorder, startRecorder } from '../audio/recorder'
import { AudioRing } from '../audio/ring-buffer'
import { skippedKey } from '../audio/socket'
import {
  beginLive,
  CALL_END_MS,
  currentLive,
  notesDraftKey,
  stopSession,
  unsentAudio,
} from './controller'
import { getLive } from './liveState'

globalThis.IDBKeyRange = IDBKeyRange

vi.mock('../audio/recorder', () => ({
  startRecorder: vi.fn(async () => ({ setPaused: vi.fn(), stop: vi.fn(async () => {}) })),
}))

const fakeCapture = (): Capture => ({
  mode: 'mic-only',
  streams: { me: {} as MediaStream },
  onEnded: () => () => {},
  stop: vi.fn(),
})

async function live(ring = new AudioRing({ factory: null })) {
  const session = await meetingsApi.createSession({ title: 'Controller' })
  return beginLive(session, { ring, minBackoffMs: 5 })
}

const fakeRecorder = (): Recorder => ({ setPaused: vi.fn(), stop: vi.fn(async () => {}) })

/** Dispatches beforeunload and reports whether the page asked to stay. */
function unloadPrompts(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

afterEach(async () => {
  await currentLive()?.dispose()
})

describe('LiveMeeting', () => {
  it.each(['lock screen', 'call end'])(
    'saves privately on %s while the switch from Team is pending',
    async (source) => {
      const meeting = await live()
      await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
      meeting.rememberSpace('team')
      const change = vi.spyOn(meetingsApi, 'setSessionSpace')
      let finish = () => {}
      change.mockImplementationOnce(
        () =>
          new Promise<{ space: string }>((resolve) => {
            finish = () => resolve({ space: 'ada' })
          }),
      )
      const stop = vi.spyOn(meetingsApi, 'stop').mockResolvedValueOnce({
        space: 'ada',
        path: 'meeting.md',
        transcriptPath: 'transcript.md',
      })
      const keepAlive = vi.spyOn(background, 'startBackgroundKeepAlive')
      let endCall = () => {}
      try {
        await meeting.attachCapture({
          ...fakeCapture(),
          onCallEnded: (listener) => {
            endCall = listener
            return () => {}
          },
        })
        const pending = meeting.setSpace('personal')
        expect(getLive()?.savingTo).toBe('personal')
        if (source === 'lock screen') {
          keepAlive.mock.calls[0]?.[0].onStop()
        } else {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
          endCall()
          await vi.advanceTimersByTimeAsync(CALL_END_MS)
          vi.useRealTimers()
        }
        await vi.waitFor(() =>
          expect(stop).toHaveBeenCalledWith(
            meeting.session.id,
            expect.objectContaining({ space: 'personal' }),
          ),
        )
        finish()
        await pending
      } finally {
        vi.useRealTimers()
        keepAlive.mockRestore()
        change.mockRestore()
        stop.mockRestore()
      }
    },
  )

  it.each(['muted', 'resume rejected'])('detects a stall after unlock (%s)', async (reason) => {
    const meeting = await live()
    await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
    const ensureRunning = vi.fn(async () => {
      if (reason === 'resume rejected') throw new Error('suspended')
    })
    vi.mocked(startRecorder).mockResolvedValueOnce({ ...fakeRecorder(), ensureRunning })
    const mic = { muted: reason === 'muted' }
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      await meeting.attachCapture({
        ...fakeCapture(),
        streams: { me: { getAudioTracks: () => [mic] } as unknown as MediaStream },
      })
      const frame = vi.mocked(startRecorder).mock.calls.at(-1)?.[1]
      document.dispatchEvent(new Event('visibilitychange'))
      expect(ensureRunning).toHaveBeenCalled()
      vi.advanceTimersByTime(2000)
      if (mic.muted) frame?.('me', new Uint8Array(3200))
      vi.advanceTimersByTime(1000)
      expect(getLive()?.micStalled).toBe(true)
      mic.muted = false
      frame?.('me', new Uint8Array(3200))
      vi.advanceTimersByTime(500)
      expect(getLive()?.micStalled).toBe(false)
      await meeting.pause()
      vi.advanceTimersByTime(5000)
      expect(getLive()?.micStalled).toBe(false)
      await meeting.dispose()
    } finally {
      vi.useRealTimers()
      visibility.mockRestore()
    }
  })

  it('a new Assist boundary excludes pending audio and partial turns on both tracks', async () => {
    const meeting = await live()
    meeting.setAssistEnabled(true)
    meeting.setAssistEnabled(false)
    meeting.socket.seedTranscript([
      { track: 'them', speaker: 'Bob', at: 200, durationMs: 100, text: 'Private', final: false },
    ])
    meeting.socket.sendAudio('me', new Uint8Array(3200))
    meeting.setAssistEnabled(true)
    expect(meeting.snapshot?.assist?.since).toEqual({ them: 300, me: 100 })
  })

  it('asks before the tab closes only while it is capturing and recording', async () => {
    const meeting = await live()
    expect(unloadPrompts()).toBe(false)
    await meeting.attachCapture(fakeCapture())
    expect(getLive()?.capturing).toBe(true)
    expect(unloadPrompts()).toBe(true)
    await meeting.pause()
    expect(unloadPrompts()).toBe(false)
    await meeting.dispose()
    await meeting.resume().catch(() => {})
    expect(unloadPrompts()).toBe(false)
  })

  it('a failed Stop tears nothing down, so Stop can be tried again', async () => {
    const meeting = await live()
    meeting.setNotes('decided: ship Friday')
    server.use(
      http.post('/api/meetings/sessions/:id/stop', () =>
        HttpResponse.json(
          { error: { code: 'push_failed', message: 'Push failed' } },
          { status: 502 },
        ),
      ),
    )
    await expect(meeting.stop()).rejects.toThrow('Push failed')
    expect(currentLive()).toBe(meeting)
    expect(getLive()?.id).toBe(meeting.session.id)
    // The notes stay in this device's draft, and the retry carries them.
    expect(localStorage.getItem(notesDraftKey(meeting.session.id))).toBe('decided: ship Friday')

    server.resetHandlers(...mockApi().handlers)
    const saved = await meeting.stop()
    expect(saved.path).toMatch(/controller\.md$/)
    expect(
      mockApi().repo.space('ada').files.get(`.hearth/meetings/raw/${meeting.session.id}.md`),
    ).toBe('decided: ship Friday')
    expect(currentLive()).toBeNull()
    expect(getLive()).toBeNull()
  })

  it('its own Stop is never "stopped on another device", and a Stop that fails keeps everything for a retry', async () => {
    const ring = new AudioRing({ factory: null })
    const clear = vi.spyOn(ring, 'clear')
    const meeting = await live(ring)
    await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
    const api = mockApi()
    // What an earlier outage dropped from the ring goes with the ring, not before.
    localStorage.setItem(skippedKey(meeting.session.id), '{"me":3200,"them":0}')

    // The server says `stopped` before it commits; then the push fails.
    api.meetings.failStop = true
    await expect(meeting.stop()).rejects.toThrow('Could not push the meeting to the Git host')
    await vi.waitFor(() => expect(getLive()?.state).toBe('stopped'))
    expect(meeting.endedElsewhere).toBeNull()
    expect(currentLive()).toBe(meeting)
    expect(clear).not.toHaveBeenCalled()
    expect(localStorage.getItem(skippedKey(meeting.session.id))).not.toBeNull()

    api.meetings.failStop = false
    const saved = await meeting.stop()
    expect(saved.path).toMatch(/controller\.md$/)
    expect(meeting.endedElsewhere).toBeNull()
    expect(api.meetings.sessions.get(meeting.session.id)?.state).toBe('saved')
    expect(currentLive()).toBeNull()
    expect(clear).toHaveBeenCalledWith(meeting.session.id)
    expect(localStorage.getItem(skippedKey(meeting.session.id))).toBeNull()
  })

  describe('pause and resume while the socket is down', () => {
    /** A live meeting capturing through `recorder`, whose socket then drops for a while. */
    async function offline(recorder: Recorder, ring = new AudioRing({ factory: null })) {
      vi.mocked(startRecorder).mockResolvedValueOnce(recorder)
      const session = await meetingsApi.createSession({ title: 'Flaky network' })
      const meeting = beginLive(session, { ring, minBackoffMs: 150 })
      await meeting.attachCapture(fakeCapture())
      await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
      mockApi().dropMeetingSockets(session.id)
      await vi.waitFor(() => expect(meeting.socket.status).toBe('reconnecting'))
      const fake = mockApi().meetings.sessions.get(session.id)
      if (!fake) throw new Error('no session')
      return { meeting, fake }
    }

    it('Stop waits for audio recorded while the socket was down to reach the server', async () => {
      const ring = new AudioRing({ factory: new IDBFactory() })
      const { meeting, fake } = await offline(fakeRecorder(), ring)
      meeting.socket.sendAudio('me', new Uint8Array(3200).fill(7))
      let receivedAtStop = -1
      const onRequest = ({ request }: { request: Request }) => {
        if (new URL(request.url).pathname.endsWith('/stop')) receivedAtStop = fake.received.me
      }
      server.events.on('request:start', onRequest)
      await meeting.stop()
      server.events.removeListener('request:start', onRequest)
      expect(receivedAtStop).toBe(3200)
    })

    it('audio handed to a socket that then dropped is resent before Stop saves', async () => {
      mockApi().meetings.recordAudio = true
      const ring = new AudioRing({ factory: new IDBFactory() })
      vi.mocked(startRecorder).mockResolvedValueOnce(fakeRecorder())
      const session = await meetingsApi.createSession({ title: 'Dropped frames' })
      const meeting = beginLive(session, { ring, minBackoffMs: 150 })
      await meeting.attachCapture(fakeCapture())
      await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
      const fake = mockApi().meetings.sessions.get(session.id)
      if (!fake) throw new Error('no session')
      // Sent while live, then lost with the connection before the server counted it.
      meeting.socket.sendAudio('me', new Uint8Array(3200).fill(7))
      await vi.waitFor(() => expect(fake.received.me).toBe(3200))
      mockApi().dropMeetingSockets(session.id)
      fake.received.me = 0
      await vi.waitFor(() => expect(meeting.socket.status).toBe('reconnecting'))

      let receivedAtStop = -1
      const onRequest = ({ request }: { request: Request }) => {
        if (new URL(request.url).pathname.endsWith('/stop')) receivedAtStop = fake.received.me
      }
      server.events.on('request:start', onRequest)
      await meeting.stop()
      server.events.removeListener('request:start', onRequest)
      expect(receivedAtStop).toBe(3200)
    })

    it('when unsent audio can’t get through, the first Stop releases capture, says so, and the second saves', async () => {
      vi.mocked(startRecorder).mockResolvedValueOnce(fakeRecorder())
      const session = await meetingsApi.createSession({ title: 'Never back' })
      const meeting = beginLive(session, { minBackoffMs: 60_000, stopFlushMs: 100 })
      const capture = fakeCapture()
      await meeting.attachCapture(capture)
      await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
      mockApi().dropMeetingSockets(session.id)
      await vi.waitFor(() => expect(meeting.socket.status).toBe('reconnecting'))
      meeting.socket.sendAudio('me', new Uint8Array(3200))

      await expect(meeting.stop()).rejects.toThrow(unsentAudio())
      expect(capture.stop).toHaveBeenCalledTimes(1)
      expect(mockApi().meetings.sessions.get(session.id)?.state).not.toBe('saved')
      const saved = await meeting.stop()
      expect(saved.path).toMatch(/never-back/)
    })

    it('a pause that reached nothing holds on both sides once the socket is back', async () => {
      const recorder = fakeRecorder()
      const { meeting, fake } = await offline(recorder)
      server.use(http.post('/api/meetings/sessions/:id/pause', () => HttpResponse.error()))

      await meeting.pause()
      expect(getLive()?.state).toBe('paused')
      expect(recorder.setPaused).toHaveBeenLastCalledWith(true)
      expect(fake.state).toBe('recording')
      const before = vi.mocked(recorder.setPaused).mock.calls.length

      // The server says `recording` after `ready`; the re-sent pause wins without a blip.
      await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
      await vi.waitFor(() => expect(fake.state).toBe('paused'))
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(getLive()?.state).toBe('paused')
      expect(vi.mocked(recorder.setPaused).mock.calls.slice(before).flat()).not.toContain(false)
    })

    it('a pause that reached the server over HTTP is re-sent after ready, and earlier audio still counts', async () => {
      mockApi().meetings.recordAudio = true
      const ring = new AudioRing({ factory: new IDBFactory() })
      const { meeting, fake } = await offline(fakeRecorder(), ring)
      // Said just before the pause, while the socket was down: it waits in the ring.
      meeting.socket.sendAudio('me', new Uint8Array(3200).fill(7))
      const send = vi.spyOn(meeting.socket, 'send')

      await meeting.pause()
      expect(fake.state).toBe('paused')
      send.mockClear()
      await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
      expect(send).toHaveBeenCalledWith({ type: 'pause' })
      // The server counts audio that arrives while paused, so nothing is lost or resent.
      await vi.waitFor(() => expect(fake.received.me).toBe(3200))
      expect(fake.state).toBe('paused')
      expect(getLive()?.state).toBe('paused')
    })

    it('with no choice pending, the recorder follows the server: paused on another device', async () => {
      const recorder = fakeRecorder()
      vi.mocked(startRecorder).mockResolvedValueOnce(recorder)
      const meeting = await live()
      await meeting.attachCapture(fakeCapture())
      await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
      await new Promise((resolve) => setTimeout(resolve, 20))

      await meetingsApi.pause(meeting.session.id) // the other device
      await vi.waitFor(() => expect(getLive()?.state).toBe('paused'))
      expect(recorder.setPaused).toHaveBeenLastCalledWith(true)
    })
  })

  it('replays both buffered tracks before a Stop on Home after reload', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    try {
      const session = await meetingsApi.createSession({ title: 'Reload' })
      const ring = new AudioRing()
      const fake = mockApi().meetings.sessions.get(session.id)
      if (!fake) throw new Error('no session')
      await ring.append(session.id, 'me', 0, new Uint8Array(6400))
      await ring.append(session.id, 'them', 0, new Uint8Array(3200))
      fake.received.me = 3200
      await stopSession(session.id)
      expect(fake.received).toEqual({ me: 6400, them: 3200 })
      expect(fake.state).toBe('saved')
      await vi.waitFor(async () => expect(await ring.end(session.id, 'me')).toBe(0))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('warns before saving a partial recording after a reload', async () => {
    const session = await meetingsApi.createSession({ title: 'Missing audio' })
    localStorage.setItem(skippedKey(session.id), '{"me":3200,"them":0}')
    await expect(stopSession(session.id)).rejects.toThrow(/Some audio was lost/)
    expect(mockApi().meetings.sessions.get(session.id)?.state).toBe('recording')
    expect(localStorage.getItem(skippedKey(session.id))).not.toBeNull()
    await stopSession(session.id)
    expect(mockApi().meetings.sessions.get(session.id)?.state).toBe('saved')
    expect(localStorage.getItem(skippedKey(session.id))).toBeNull()
  })

  it('a call that takes the mic back during the countdown keeps recording', async () => {
    const meeting = await live()
    const stop = vi.spyOn(meetingsApi, 'stop')
    let endCall = () => {}
    let resumeCall = () => {}
    await meeting.attachCapture({
      ...fakeCapture(),
      onCallEnded: (listener) => {
        endCall = listener
        return () => {}
      },
      onCallResumed: (listener) => {
        resumeCall = listener
        return () => {}
      },
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      endCall()
      expect(getLive()?.callEndsAt).toBeTypeOf('number')
      await vi.advanceTimersByTimeAsync(CALL_END_MS / 2)
      resumeCall()
      expect(getLive()?.callEndsAt).toBeNull()
      await vi.advanceTimersByTimeAsync(CALL_END_MS)
      expect(stop).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      stop.mockRestore()
    }
  })

  it('beginLive keeps one meeting per page', async () => {
    const first = await live()
    expect(beginLive(first.session)).toBe(first)
    const second = await live()
    expect(second).not.toBe(first)
    expect(currentLive()).toBe(second)
    expect(getLive()?.id).toBe(second.session.id)
  })

  it('marks voice-note sessions on the live snapshot', async () => {
    const regular = await meetingsApi.createSession({ title: 'Standup' })
    beginLive(regular, { ring: new AudioRing({ factory: null }) })
    expect(getLive()?.voiceNote).toBe(false)

    const voice = await meetingsApi.createSession({ template: 'voice-note' })
    beginLive(voice, { ring: new AudioRing({ factory: null }) })
    expect(getLive()?.voiceNote).toBe(true)
  })

  it('lets go of the mic and the kept audio when the meeting is stopped on another device', async () => {
    const recorder = fakeRecorder()
    vi.mocked(startRecorder).mockResolvedValueOnce(recorder)
    const ring = new AudioRing({ factory: null })
    const clear = vi.spyOn(ring, 'clear')
    const meeting = await live(ring)
    const capture = fakeCapture()
    await meeting.attachCapture(capture)
    await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))

    await meetingsApi.stop(meeting.session.id) // the other device
    await vi.waitFor(() => expect(currentLive()).toBeNull())
    expect(meeting.endedElsewhere).toMatch(/stopped elsewhere/)
    expect(getLive()).toBeNull()
    expect(capture.stop).toHaveBeenCalled()
    expect(recorder.stop).toHaveBeenCalled()
    expect(clear).toHaveBeenCalledWith(meeting.session.id)
  })

  it('ends the same way when the server no longer knows the session', async () => {
    const meeting = await live()
    await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
    mockApi().meetings.sessions.delete(meeting.session.id)
    mockApi().dropMeetingSockets(meeting.session.id)
    await vi.waitFor(() => expect(currentLive()).toBeNull())
    expect(meeting.endedElsewhere).toBe('No such meeting')
  })

  it('Keep audio reaches the server: the latest choice, and again after a failure', async () => {
    const meeting = await live()
    const fake = () => mockApi().meetings.sessions.get(meeting.session.id)
    meeting.setKeepAudio(true)
    meeting.setKeepAudio(false)
    await vi.waitFor(() => expect(fake()?.keepAudio).toBe(false))

    let refused = 0
    server.use(
      http.put(
        '/api/meetings/sessions/:id/keep-audio',
        () => {
          refused += 1
          return HttpResponse.json(
            { error: { code: 'unavailable', message: 'down' } },
            { status: 503 },
          )
        },
        { once: true },
      ),
    )
    meeting.setKeepAudio(true)
    await vi.waitFor(() => expect(fake()?.keepAudio).toBe(true), { timeout: 6_000 })
    expect(refused).toBe(1)

    // No answer at all, as when the network drops: tried again too.
    server.use(
      http.put('/api/meetings/sessions/:id/keep-audio', () => HttpResponse.error(), { once: true }),
    )
    meeting.setKeepAudio(false)
    await vi.waitFor(() => expect(fake()?.keepAudio).toBe(false), { timeout: 6_000 })
  }, 15_000)

  it('Stop sends the notepad’s text, even when the server holds an older copy', async () => {
    const meeting = await live()
    meeting.setNotes('final words')
    await vi.waitFor(() =>
      expect(mockApi().meetings.sessions.get(meeting.session.id)?.rawNotes).toBe('final words'),
    )
    // The server's copy falls behind (a late HTTP save landed over a newer socket one).
    const fake = mockApi().meetings.sessions.get(meeting.session.id)
    if (fake) fake.rawNotes = 'final'
    const saved = await meeting.stop()
    const raw = mockApi()
      .repo.space('ada')
      .files.get(`.hearth/meetings/raw/${meeting.session.id}.md`)
    expect(raw).toBe('final words')
    expect(saved.space).toBe('ada')
  })

  it('Stop carries the notepad’s text in its body, with no separate notes request', async () => {
    const session = await meetingsApi.createSession({ title: 'Offline notes' })
    // The socket is down and stays down: only the stop request can carry the notes.
    const meeting = beginLive(session, {
      ring: new AudioRing({ factory: null }),
      minBackoffMs: 60_000,
    })
    await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
    mockApi().dropMeetingSockets(session.id)
    await vi.waitFor(() => expect(meeting.socket.status).toBe('reconnecting'))
    const requests: Array<{ method: string; path: string; body: unknown }> = []
    server.events.on('request:start', async ({ request }) => {
      const path = new URL(request.url).pathname
      if (path.startsWith('/api/meetings/sessions/')) {
        requests.push({ method: request.method, path, body: await request.clone().json() })
      }
    })

    meeting.setNotes('typed while offline')
    await meeting.stop()
    expect(requests).toEqual([
      {
        method: 'POST',
        path: `/api/meetings/sessions/${session.id}/stop`,
        body: { notes: 'typed while offline' },
      },
    ])
    expect(mockApi().repo.space('ada').files.get(`.hearth/meetings/raw/${session.id}.md`)).toBe(
      'typed while offline',
    )
  })

  it('Stop sends unsent notes over the socket first, then the stop request', async () => {
    const meeting = await live()
    await vi.waitFor(() => expect(meeting.socket.status).toBe('live'))
    const order: string[] = []
    const send = meeting.socket.send.bind(meeting.socket)
    vi.spyOn(meeting.socket, 'send').mockImplementation((message) => {
      order.push(`frame ${JSON.stringify(message)}`)
      return send(message)
    })
    server.events.on('request:start', ({ request }) => {
      order.push(`${request.method} ${new URL(request.url).pathname.split('/').at(-1)}`)
    })

    meeting.setNotes('said just before Stop')
    await meeting.stop()
    expect(order).toEqual(['frame {"type":"notes","text":"said just before Stop"}', 'POST stop'])
  })

  it('after a reload, sends the draft this device kept if the server has less', async () => {
    const session = await meetingsApi.createSession({ title: 'Reloaded' })
    await meetingsApi.putNotes(session.id, 'agenda')
    localStorage.setItem(notesDraftKey(session.id), 'agenda\ntyped just before the reload')
    const meeting = beginLive(
      { ...session, rawNotes: 'agenda' },
      { ring: new AudioRing({ factory: null }) },
    )
    expect(meeting.notesText).toBe('agenda\ntyped just before the reload')
    await vi.waitFor(
      () =>
        expect(mockApi().meetings.sessions.get(session.id)?.rawNotes).toBe(
          'agenda\ntyped just before the reload',
        ),
      { timeout: 2000 },
    )
  })

  it('an attach overtaken by a newer one releases the capture and recorder it started', async () => {
    const meeting = await live()
    const slow = fakeRecorder()
    let finishSlow: () => void = () => {}
    vi.mocked(startRecorder).mockImplementationOnce(
      () => new Promise<Recorder>((resolve) => (finishSlow = () => resolve(slow))),
    )
    const first = fakeCapture()
    const second = fakeCapture()
    const attachFirst = meeting.attachCapture(first)
    await vi.waitFor(() => expect(startRecorder).toHaveBeenCalledTimes(1))
    await meeting.attachCapture(second)
    finishSlow()
    await attachFirst

    expect(first.stop).toHaveBeenCalled()
    expect(slow.stop).toHaveBeenCalled()
    expect(second.stop).not.toHaveBeenCalled()
    expect(getLive()?.capturing).toBe(true)
  })

  it('forwards mic mute to the recorder, keeps it on two-sided re-attach, and resets on mic-only', async () => {
    const meeting = await live()
    const rec1 = { ...fakeRecorder(), setMicMuted: vi.fn() }
    const rec2 = { ...fakeRecorder(), setMicMuted: vi.fn() }
    const rec3 = { ...fakeRecorder(), setMicMuted: vi.fn() }
    vi.mocked(startRecorder)
      .mockResolvedValueOnce(rec1)
      .mockResolvedValueOnce(rec2)
      .mockResolvedValueOnce(rec3)

    await meeting.attachCapture({ ...fakeCapture(), mode: 'meet-tab' })
    meeting.toggleMicMuted()
    expect(rec1.setMicMuted).toHaveBeenLastCalledWith(true)
    expect(getLive()?.micMuted).toBe(true)

    // Re-attaching another two-sided capture preserves mute state.
    await meeting.attachCapture({ ...fakeCapture(), mode: 'mac' })
    expect(rec2.setMicMuted).toHaveBeenCalledWith(true)
    expect(getLive()?.micMuted).toBe(true)

    // Switching to mic-only clears mute state and ignores further setMicMuted calls.
    await meeting.attachCapture({ ...fakeCapture(), mode: 'mic-only' })
    expect(rec3.setMicMuted).toHaveBeenCalledWith(false)
    expect(getLive()?.micMuted).toBe(false)
    meeting.setMicMuted(true)
    expect(getLive()?.micMuted).toBe(false)
  })
})
