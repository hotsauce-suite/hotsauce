// Keeps mobile PWA recording alive across screen lock wherever the browser allows it, and
// puts Pause / Resume / Stop controls on the phone's lock screen via the Media Session API.
//
// Desktop browsers skip this so we never hijack a laptop's hardware media keys (Spotify, etc.).

import { product } from '../../../brand/product'

export interface BackgroundKeepAlive {
  setTitle: (title: string) => void
  setPaused: (paused: boolean) => void
  ensurePlaying: () => void
  stop: () => void
}

export interface BackgroundKeepAliveOptions {
  title: string
  voiceNote: boolean
  paused: boolean
  onPause: () => void
  onResume: () => void
  onStop: () => void
  /** Override mobile detection (tests). */
  force?: boolean
  createAudio?: () => Pick<HTMLAudioElement, 'play' | 'pause' | 'loop' | 'src' | 'preload'>
  mediaSession?: Pick<MediaSession, 'metadata' | 'playbackState' | 'setActionHandler'> | null
}

/**
 * Generates a 1-second 8 kHz mono 16-bit PCM WAV of digital silence as a data URL.
 * Zero network fetches, zero audible output, zero echo on speakerphone.
 */
let cachedSilentWavUrl: string | null = null

export function silentWavDataUrl(): string {
  if (cachedSilentWavUrl) return cachedSilentWavUrl
  const sampleRate = 8000
  const dataBytes = sampleRate * 2 // 1 second of 16-bit mono silence
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM header size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  // PCM payload stays zero-filled (digital silence).
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 4096) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 4096))
  }
  cachedSilentWavUrl = `data:audio/wav;base64,${btoa(binary)}`
  return cachedSilentWavUrl
}

/** True on phones and tablets where lock-screen recording and media controls apply. */
export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return true
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(pointer: coarse)').matches
  }
  return false
}

const NOOP: BackgroundKeepAlive = {
  setTitle: () => {},
  setPaused: () => {},
  ensurePlaying: () => {},
  stop: () => {},
}

function defaultCreateAudio(): Pick<
  HTMLAudioElement,
  'play' | 'pause' | 'loop' | 'src' | 'preload'
> {
  const audio = new Audio()
  audio.setAttribute('playsinline', '')
  return audio
}

function buildMetadata(title: string, voiceNote: boolean, paused: boolean): MediaMetadata | null {
  if (typeof MediaMetadata === 'undefined') return null
  const kind = voiceNote ? 'Voice note' : 'Meeting'
  const status = paused ? 'Paused' : 'Recording'
  return new MediaMetadata({
    title: title || kind,
    artist: product(),
    album: `${kind} · ${status}`,
    artwork: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
  })
}

export function startBackgroundKeepAlive(opts: BackgroundKeepAliveOptions): BackgroundKeepAlive {
  if (!opts.force && !isMobileDevice()) return NOOP

  let stopped = false
  let title = opts.title
  let paused = opts.paused
  let audio: ReturnType<typeof defaultCreateAudio> | null = null
  const session =
    opts.mediaSession !== undefined
      ? opts.mediaSession
      : typeof navigator !== 'undefined' && 'mediaSession' in navigator
        ? navigator.mediaSession
        : null

  const playSilent = () => {
    if (stopped || paused || !audio) return
    try {
      const promise = audio.play()
      if (promise && typeof promise.catch === 'function') promise.catch(() => {})
    } catch {
      // Blocked outside user gesture or unsupported environment.
    }
  }

  const updateSession = () => {
    if (!session) return
    try {
      session.metadata = buildMetadata(title, opts.voiceNote, paused)
      session.playbackState = paused ? 'paused' : 'playing'
    } catch {
      // Best-effort.
    }
  }

  try {
    audio = (opts.createAudio ?? defaultCreateAudio)()
    audio.loop = true
    audio.preload = 'auto'
    audio.src = silentWavDataUrl()
    if (!paused) playSilent()
  } catch {
    audio = null
  }

  if (session) {
    const safeHandle = (action: MediaSessionAction, handler: (() => void) | null) => {
      try {
        session.setActionHandler(action, handler)
      } catch {
        // Not every browser supports every action (e.g. 'stop').
      }
    }
    safeHandle('pause', () => {
      if (!stopped) opts.onPause()
    })
    safeHandle('play', () => {
      if (!stopped) opts.onResume()
    })
    safeHandle('stop', () => {
      if (!stopped) opts.onStop()
    })
    updateSession()
  }

  return {
    setTitle: (next) => {
      if (stopped || title === next) return
      title = next
      updateSession()
    },
    setPaused: (next) => {
      if (stopped || paused === next) return
      paused = next
      if (paused) {
        try {
          audio?.pause()
        } catch {
          // Best-effort.
        }
      } else {
        playSilent()
      }
      updateSession()
    },
    ensurePlaying: () => {
      if (!paused) playSilent()
    },
    stop: () => {
      if (stopped) return
      stopped = true
      try {
        audio?.pause()
        if (audio) audio.src = ''
      } catch {
        // Best-effort.
      }
      audio = null
      if (session) {
        for (const action of ['pause', 'play', 'stop'] as const) {
          try {
            session.setActionHandler(action, null)
          } catch {
            // Best-effort.
          }
        }
        try {
          session.metadata = null
          session.playbackState = 'none'
        } catch {
          // Best-effort.
        }
      }
    },
  }
}
