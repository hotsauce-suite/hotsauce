import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Capture, CaptureError, captureAudio, type FrameSource } from './capture'
import {
  canOpenMacAudioSettings,
  captureMac,
  followMacCall,
  frameRecorder,
  framesArrived,
  MAC_AUDIO_EVENT,
  macBridge,
  openMacAudioSettings,
  pcmPeak,
  supportsMacCapture,
} from './mac'

type Reply = unknown
function fakeBridge(reply: Reply | (() => Promise<Reply>) = { ok: true, session: 's1' }) {
  return {
    postMessage: vi.fn(async (message: unknown) => {
      if ((message as { type: string }).type === 'stop') return null
      return typeof reply === 'function' ? (reply as () => Promise<Reply>)() : reply
    }),
  }
}

function pcm(...samples: number[]): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  samples.forEach((s, i) => {
    view.setInt16(i * 2, s, true)
  })
  return bytes
}

function framesOf(capture: Capture): FrameSource {
  if (!capture.frames) throw new Error('expected frames')
  return capture.frames
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

function send(detail: unknown) {
  window.dispatchEvent(new CustomEvent(MAC_AUDIO_EVENT, { detail }))
}

type W = { hearthMac?: unknown; webkit?: unknown }

afterEach(() => {
  delete (window as W).hearthMac
  delete (window as W).webkit
})

describe('availability', () => {
  it('is offered only when the app says it can record the whole Mac and its bridge exists', () => {
    expect(supportsMacCapture()).toBe(false)
    const bridge = fakeBridge()
    ;(window as W).webkit = { messageHandlers: { hearthMeetingAudio: bridge } }
    expect(supportsMacCapture()).toBe(false)
    ;(window as W).hearthMac = { meetingAudio: 1 }
    expect(supportsMacCapture()).toBe(true)
    expect(macBridge()).toBe(bridge)
  })
})

describe('captureMac', () => {
  it('starts the app, lists both tracks, and delivers its frames byte for byte', async () => {
    const bridge = fakeBridge()
    const capture = await captureMac(bridge)
    expect(bridge.postMessage).toHaveBeenCalledWith({ type: 'start' })
    expect(capture.mode).toBe('mac')
    expect(capture.streams).toEqual({})
    expect(capture.frames?.tracks).toEqual(['me', 'them'])

    const got: Array<[string, number[]]> = []
    capture.frames?.onFrame((track, bytes) => got.push([track, [...bytes]]))
    send({ session: 's1', type: 'frames', me: b64(pcm(1, -2)), them: b64(pcm(300)) })
    // Another capture's events are not ours.
    send({ session: 'old', type: 'frames', me: b64(pcm(9)) })
    expect(got).toEqual([
      ['me', [...pcm(1, -2)]],
      ['them', [...pcm(300)]],
    ])
    capture.stop()
  })

  it('reports a track the app lost', async () => {
    const capture = await captureMac(fakeBridge())
    const ended = vi.fn()
    capture.onEnded(ended)
    send({ session: 's1', type: 'ended', track: 'them' })
    send({ session: 's1', type: 'ended', track: 'nope' })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(ended).toHaveBeenCalledWith('them')
    capture.stop()
  })

  it('passes on that the call ended, for this session only', async () => {
    const capture = await captureMac(fakeBridge())
    const callEnded = vi.fn()
    capture.onCallEnded?.(callEnded)
    send({ session: 'old', type: 'call-ended' })
    expect(callEnded).not.toHaveBeenCalled()
    send({ session: 's1', type: 'call-ended' })
    expect(callEnded).toHaveBeenCalledTimes(1)
    capture.stop()
    send({ session: 's1', type: 'call-ended' })
    expect(callEnded).toHaveBeenCalledTimes(1)
  })

  it('passes on that the call came back, for this session only', async () => {
    const capture = await captureMac(fakeBridge())
    const resumed = vi.fn()
    capture.onCallResumed?.(resumed)
    send({ session: 'old', type: 'call-resumed' })
    expect(resumed).not.toHaveBeenCalled()
    send({ session: 's1', type: 'call-resumed' })
    expect(resumed).toHaveBeenCalledTimes(1)
    capture.stop()
    send({ session: 's1', type: 'call-resumed' })
    expect(resumed).toHaveBeenCalledTimes(1)
  })

  it('stop tells the app to stop, once, and ignores later events', async () => {
    const bridge = fakeBridge()
    const capture = await captureMac(bridge)
    const frame = vi.fn()
    capture.frames?.onFrame(frame)
    capture.stop()
    capture.stop()
    send({ session: 's1', type: 'frames', me: b64(pcm(5)) })
    expect(frame).not.toHaveBeenCalled()
    expect(bridge.postMessage).toHaveBeenCalledTimes(2)
    expect(bridge.postMessage).toHaveBeenLastCalledWith({ type: 'stop', session: 's1' })
  })

  it("the app's refusal is a CaptureError with its reason and message", async () => {
    const err = await captureMac(
      fakeBridge({ ok: false, reason: 'denied', message: 'Allow the microphone for Hotsauce.' }),
    ).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CaptureError)
    expect(err).toMatchObject({ reason: 'denied', message: 'Allow the microphone for Hotsauce.' })

    const odd = await captureMac(fakeBridge({ ok: false, reason: 'weird' })).catch((e) => e)
    expect(odd).toMatchObject({ reason: 'unsupported' })
    const thrown = await captureMac(fakeBridge(() => Promise.reject(new Error('gone')))).catch(
      (e) => e,
    )
    expect(thrown).toMatchObject({ reason: 'unsupported' })
  })

  it('without the app, it is unsupported', async () => {
    await expect(captureMac(null)).rejects.toMatchObject({ reason: 'unsupported' })
  })

  it("captureAudio('mac') goes through the app's bridge", async () => {
    const bridge = fakeBridge()
    ;(window as W).hearthMac = { meetingAudio: 1 }
    ;(window as W).webkit = { messageHandlers: { hearthMeetingAudio: bridge } }
    const capture = await captureAudio('mac')
    expect(capture.mode).toBe('mac')
    expect(bridge.postMessage).toHaveBeenCalledWith({ type: 'start' })
    capture.stop()
  })
})

describe('frames → recorder', () => {
  it('passes frames through and drops them while paused, nothing after stop', async () => {
    const bridge = fakeBridge()
    const capture = await captureMac(bridge)
    const sent: Array<[string, number]> = []
    const recorder = frameRecorder(framesOf(capture), (track, bytes) =>
      sent.push([track, bytes.length]),
    )
    send({ session: 's1', type: 'frames', me: b64(pcm(1, 2)) })
    recorder.setPaused(true)
    send({ session: 's1', type: 'frames', them: b64(pcm(1)) })
    recorder.setPaused(false)
    send({ session: 's1', type: 'frames', them: b64(pcm(1, 2, 3)) })
    await recorder.stop()
    send({ session: 's1', type: 'frames', me: b64(pcm(1)) })
    // Pause and resume reach the app, so it lets go of the mic and the Mac's audio meanwhile.
    expect(bridge.postMessage).toHaveBeenCalledWith({ type: 'pause', session: 's1' })
    expect(bridge.postMessage).toHaveBeenCalledWith({ type: 'resume', session: 's1' })
    expect(sent).toEqual([
      ['me', 4],
      ['them', 6],
    ])
    capture.stop()
  })

  it('silences only me frames when mic is muted while preserving byte length and them audio', async () => {
    const bridge = fakeBridge()
    ;(window as W).hearthMac = { meetingAudio: 3 }
    const capture = await captureMac(bridge)
    const sent: Array<[string, Uint8Array]> = []
    const recorder = frameRecorder(framesOf(capture), (track, bytes) =>
      sent.push([track, new Uint8Array(bytes)]),
    )
    send({ session: 's1', type: 'frames', me: b64(pcm(1200, -1200)), them: b64(pcm(2400, -2400)) })
    recorder.setMicMuted(true)
    send({ session: 's1', type: 'frames', me: b64(pcm(3000, -3000)), them: b64(pcm(4000, -4000)) })
    recorder.setMicMuted(false)
    send({ session: 's1', type: 'frames', me: b64(pcm(5000, -5000)), micRevision: 2 })
    await recorder.stop()
    capture.stop()

    expect(sent).toHaveLength(5)
    // Before mute: me has audio
    expect(pcmPeak(sent[0]![1])).toBeGreaterThan(0)
    // While muted: me keeps exact 4-byte length (no timestamp drift) with zero amplitude; them keeps audio
    expect(sent[2]![0]).toBe('me')
    expect(sent[2]![1].byteLength).toBe(4)
    expect(pcmPeak(sent[2]![1])).toBe(0)
    expect(sent[3]![0]).toBe('them')
    expect(pcmPeak(sent[3]![1])).toBeGreaterThan(0)
    // After unmute: me has audio again
    expect(sent[4]![0]).toBe('me')
    expect(pcmPeak(sent[4]![1])).toBeGreaterThan(0)
  })

  it('rejects queued and untagged mic batches across a quick mute/unmute', async () => {
    ;(window as W).hearthMac = { meetingAudio: 3 }
    const bridge = fakeBridge()
    const capture = await captureMac(bridge)
    const sent: Uint8Array[] = []
    const recorder = frameRecorder(framesOf(capture), (_, bytes) => sent.push(bytes))
    const tone = b64(new Uint8Array(2400).fill(57))
    const batch = { session: 's1', type: 'frames', me: tone }
    recorder.setMicMuted(true)
    recorder.setMicMuted(false)
    expect(bridge.postMessage).toHaveBeenCalledWith({
      type: 'mute-mic',
      session: 's1',
      revision: 1,
    })
    expect(bridge.postMessage).toHaveBeenCalledWith({
      type: 'unmute-mic',
      session: 's1',
      revision: 2,
    })
    send(batch)
    send({ ...batch, micRevision: 0 })
    send({ ...batch, micRevision: 1, them: tone })
    send({ ...batch, micRevision: 2 })
    expect(sent.map((pcm) => pcm.byteLength)).toEqual([2400, 2400, 2400, 2400, 2400])
    expect(sent.map((pcm) => pcm[0])).toEqual([0, 0, 0, 57, 57])
    await recorder.stop()
    capture.stop()
  })

  it('silences the untagged boundary batch from an older app', async () => {
    const capture = await captureMac(fakeBridge())
    const sent: Uint8Array[] = []
    const recorder = frameRecorder(framesOf(capture), (_, bytes) => sent.push(bytes))
    recorder.setMicMuted(true)
    recorder.setMicMuted(false)
    send({ session: 's1', type: 'frames', me: b64(new Uint8Array(2400).fill(57)) })
    expect(sent[0]).toEqual(new Uint8Array(2400))
    await recorder.stop()
    capture.stop()
  })
})

describe('is sound arriving', () => {
  it('peak of PCM16', () => {
    expect(pcmPeak(pcm(0, 0))).toBe(0)
    expect(pcmPeak(pcm(-16384, 100))).toBe(0.5)
  })

  it('a non-silent frame on the track is ok; silence or another track times out', async () => {
    vi.useFakeTimers()
    try {
      const capture = await captureMac(fakeBridge())
      const them = framesArrived(framesOf(capture), 'them', { timeoutMs: 3000 })
      const me = framesArrived(framesOf(capture), 'me', { timeoutMs: 3000 })
      send({ session: 's1', type: 'frames', me: b64(pcm(0, 0)), them: b64(pcm(0, 2000)) })
      await expect(them).resolves.toBe(true)
      vi.advanceTimersByTime(3000)
      await expect(me).resolves.toBe(false)
      capture.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a meeting that follows the call (started from the call notice)', () => {
  const micOnly = (): Capture => ({
    mode: 'mic-only',
    streams: {},
    onEnded: () => () => {},
    stop: vi.fn(),
  })

  it('tells the app, hears the end of that call only, and lets go when stopped', () => {
    const bridge = fakeBridge()
    ;(window as W).webkit = { messageHandlers: { hearthMeetingAudio: bridge } }
    ;(window as W).hearthMac = { meetingAudio: 2 }
    const inner = micOnly()
    const followed = followMacCall(inner, 'm1')
    expect(bridge.postMessage).toHaveBeenCalledWith({ type: 'follow-call', session: 'm1' })
    const ended = vi.fn()
    followed.onCallEnded?.(ended)
    send({ session: 'other', type: 'call-ended' })
    send({ session: 'm1', type: 'frames' })
    expect(ended).not.toHaveBeenCalled()
    send({ session: 'm1', type: 'call-ended' })
    expect(ended).toHaveBeenCalledTimes(1)
    const resumed = vi.fn()
    followed.onCallResumed?.(resumed)
    send({ session: 'other', type: 'call-resumed' })
    send({ session: 'm1', type: 'call-resumed' })
    expect(resumed).toHaveBeenCalledTimes(1)

    followed.stop()
    expect(inner.stop).toHaveBeenCalled()
    expect(bridge.postMessage).toHaveBeenCalledWith({ type: 'stop', session: 'm1' })
    send({ session: 'm1', type: 'call-ended' })
    expect(ended).toHaveBeenCalledTimes(1)
  })

  it('leaves the capture alone in an older app, outside the app, or when it hears the call itself', () => {
    const plain = micOnly()
    expect(followMacCall(plain, 'm1')).toBe(plain)
    const bridge = fakeBridge()
    ;(window as W).webkit = { messageHandlers: { hearthMeetingAudio: bridge } }
    ;(window as W).hearthMac = { meetingAudio: 1 }
    expect(followMacCall(plain, 'm1')).toBe(plain)
    expect(canOpenMacAudioSettings()).toBe(false)
    ;(window as W).hearthMac = { meetingAudio: 2 }
    const own: Capture = { ...micOnly(), mode: 'mac', onCallEnded: () => () => {} }
    expect(followMacCall(own, 'm1')).toBe(own)
    expect(bridge.postMessage).not.toHaveBeenCalled()
  })

  it('asks the app to open Screen & System Audio Recording', () => {
    const bridge = fakeBridge()
    ;(window as W).webkit = { messageHandlers: { hearthMeetingAudio: bridge } }
    ;(window as W).hearthMac = { meetingAudio: 2 }
    expect(canOpenMacAudioSettings()).toBe(true)
    openMacAudioSettings()
    expect(bridge.postMessage).toHaveBeenCalledWith({ type: 'open-audio-settings' })
  })
})
