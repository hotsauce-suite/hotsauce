import { describe, expect, it, vi } from 'vitest'
import { dictationMicLabel, openDictationMic, pickDictationMic } from './dictationMic'

const mic = (deviceId: string, label: string) =>
  ({ kind: 'audioinput', deviceId, label, groupId: '' }) as MediaDeviceInfo

describe('picking the dictation mic', () => {
  // Chrome on a Mac: a "default" entry names the system default, with the transport in brackets.
  const chrome = [
    mic('default', 'Default - AirPods Pro (Bluetooth)'),
    mic('a1', 'AirPods Pro (Bluetooth)'),
    mic('b1', 'MacBook Pro Microphone (Built-in)'),
  ]
  // Safari and the Mac app: no "default" entry, no brackets; the default comes first.
  const webkit = [mic('a2', 'AirPods Pro'), mic('b2', 'MacBook Air Microphone')]

  it('skips an AirPods default for the Mac’s own mic', () => {
    expect(pickDictationMic(chrome)).toBe('b1')
    expect(pickDictationMic(webkit)).toBe('b2')
  })

  it('skips other Bluetooth headsets too', () => {
    expect(pickDictationMic([mic('h', 'Bose QC45'), mic('b', 'MacBook Pro Microphone')])).toBe('b')
    expect(
      pickDictationMic([mic('h', 'Evolve 65 (Bluetooth)'), mic('b', 'Built-in Microphone')]),
    ).toBe('b')
  })

  it.each([
    'Default - Jabra Evolve 20 (USB)',
    'Default - Bose USB Headset (USB)',
    'Beats Fit Pro (Wired)',
    'Bose QC45 (Line In)',
    'Sony WH-1000XM4 (USB-C)',
    'Jabra Evolve 20',
    'Bose Headset',
  ])('keeps a wired or ambiguous default, %s', (label) => {
    const devices = [mic('default', label), mic('b', 'MacBook Pro Microphone')]
    expect(pickDictationMic(devices)).toBeNull()
  })

  it('shows the opened microphone label only when the track reports one', () => {
    const track = { label: ' Jabra Evolve 20 (USB) ' }
    const media = { getAudioTracks: () => [track] } as unknown as MediaStream
    expect(dictationMicLabel(media)).toBe('Jabra Evolve 20 (USB)')
    track.label = ''
    expect(dictationMicLabel(media)).toBeNull()
    expect(dictationMicLabel(null)).toBeNull()
  })

  it('leaves a non-Bluetooth default alone', () => {
    expect(pickDictationMic([mic('u', 'Logitech BRIO'), mic('a', 'AirPods Pro')])).toBeNull()
    expect(
      pickDictationMic([
        mic('default', 'Default - MacBook Pro Microphone (Built-in)'),
        mic('a', 'AirPods Pro (Bluetooth)'),
      ]),
    ).toBeNull()
  })

  it('uses the headset when there is no built-in mic, or before mic permission names devices', () => {
    expect(pickDictationMic([mic('a', 'AirPods Pro'), mic('u', 'Logitech BRIO')])).toBeNull()
    expect(pickDictationMic([mic('', ''), mic('', '')])).toBeNull()
    expect(pickDictationMic([])).toBeNull()
  })
})

describe('opening the dictation mic', () => {
  const stream = {} as MediaStream

  it('opens the picked mic', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    const enumerateDevices = vi
      .fn()
      .mockResolvedValue([mic('a', 'AirPods Pro'), mic('b', 'MacBook Pro Microphone')])
    await expect(openDictationMic({ getUserMedia, enumerateDevices })).resolves.toBe(stream)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: 'b' } } })
  })

  it('falls back to the default mic when the picked one won’t open', async () => {
    const getUserMedia = vi.fn().mockRejectedValueOnce(new Error('gone')).mockResolvedValue(stream)
    const enumerateDevices = vi
      .fn()
      .mockResolvedValue([mic('a', 'AirPods Pro'), mic('b', 'MacBook Pro Microphone')])
    await expect(openDictationMic({ getUserMedia, enumerateDevices })).resolves.toBe(stream)
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: true })
  })

  it('opens the default mic when devices can’t be listed', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    await expect(openDictationMic({ getUserMedia })).resolves.toBe(stream)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
  })
})

describe('wired headsets', () => {
  it('keeps a wired USB headset default', () => {
    expect(
      pickDictationMic([
        {
          kind: 'audioinput',
          deviceId: 'u',
          label: 'Logitech USB Headset',
          groupId: '',
        } as MediaDeviceInfo,
        {
          kind: 'audioinput',
          deviceId: 'b',
          label: 'MacBook Pro Microphone',
          groupId: '',
        } as MediaDeviceInfo,
      ]),
    ).toBeNull()
  })
})
