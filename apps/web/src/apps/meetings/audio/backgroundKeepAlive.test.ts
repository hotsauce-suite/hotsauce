import { describe, expect, it, vi } from 'vitest'
import { silentWavDataUrl, startBackgroundKeepAlive } from './backgroundKeepAlive'

describe('backgroundKeepAlive', () => {
  it('generates a valid silent 16-bit mono 8 kHz WAV data URL', () => {
    const url = silentWavDataUrl()
    expect(url.startsWith('data:audio/wav;base64,')).toBe(true)
    const raw = atob(url.slice('data:audio/wav;base64,'.length))
    expect(raw.slice(0, 4)).toBe('RIFF')
    expect(raw.slice(8, 12)).toBe('WAVE')
    expect(raw.length).toBe(44 + 16_000)
  })

  it('refreshes the lock-screen title after rename, pause, resume and rollback', () => {
    vi.stubGlobal(
      'MediaMetadata',
      class {
        constructor(init: MediaMetadataInit) {
          Object.assign(this, init)
        }
      },
    )
    const mediaSession = {
      metadata: null as MediaMetadata | null,
      playbackState: 'none' as MediaSessionPlaybackState,
      setActionHandler: vi.fn(),
    }
    try {
      const keepAlive = startBackgroundKeepAlive({
        title: 'Original',
        voiceNote: false,
        paused: false,
        onPause: vi.fn(),
        onResume: vi.fn(),
        onStop: vi.fn(),
        force: true,
        createAudio: () => {
          throw new Error('No audio element')
        },
        mediaSession,
      })
      keepAlive.setTitle('New title')
      expect(mediaSession.metadata?.title).toBe('New title')
      keepAlive.setPaused(true)
      keepAlive.setPaused(false)
      expect(mediaSession.metadata?.title).toBe('New title')
      keepAlive.setTitle('Original')
      expect(mediaSession.metadata?.title).toBe('Original')
      keepAlive.stop()
      keepAlive.setTitle('Late rename')
      expect(mediaSession.metadata).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('wires lock-screen Media Session handlers and silent audio playback on mobile', () => {
    const handlers = new Map<MediaSessionAction, MediaSessionActionHandler | null>()
    const mediaSession = {
      metadata: null as MediaMetadata | null,
      playbackState: 'none' as MediaSessionPlaybackState,
      setActionHandler: vi.fn(
        (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
          handlers.set(action, fn)
        },
      ),
    }
    const audio = {
      loop: false,
      preload: '' as HTMLAudioElement['preload'],
      src: '',
      play: vi.fn(() => Promise.resolve()),
      pause: vi.fn(),
    }
    const onPause = vi.fn()
    const onResume = vi.fn()
    const onStop = vi.fn()

    const keepAlive = startBackgroundKeepAlive({
      title: 'Walk with Sam',
      voiceNote: false,
      paused: false,
      onPause,
      onResume,
      onStop,
      force: true,
      createAudio: () => audio,
      mediaSession,
    })

    expect(audio.loop).toBe(true)
    expect(audio.src.startsWith('data:audio/wav;base64,')).toBe(true)
    expect(audio.play).toHaveBeenCalledTimes(1)
    expect(mediaSession.playbackState).toBe('playing')

    handlers.get('pause')?.({ action: 'pause' })
    expect(onPause).toHaveBeenCalledTimes(1)

    keepAlive.setPaused(true)
    expect(audio.pause).toHaveBeenCalledTimes(1)
    expect(mediaSession.playbackState).toBe('paused')

    handlers.get('play')?.({ action: 'play' })
    expect(onResume).toHaveBeenCalledTimes(1)

    keepAlive.setPaused(false)
    expect(audio.play).toHaveBeenCalledTimes(2)
    expect(mediaSession.playbackState).toBe('playing')

    handlers.get('stop')?.({ action: 'stop' })
    expect(onStop).toHaveBeenCalledTimes(1)

    keepAlive.stop()
    expect(audio.pause).toHaveBeenCalledTimes(2)
    expect(audio.src).toBe('')
    expect(mediaSession.playbackState).toBe('none')
    expect(handlers.get('pause')).toBeNull()
    expect(handlers.get('play')).toBeNull()
    expect(handlers.get('stop')).toBeNull()
  })
})
