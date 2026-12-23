// The meeting being recorded. Module-level, like the docs socket, so recording carries on
// while the member looks something up in Docs; the live page and the chrome only observe it.

import { HotsauceApiError } from '../../../api/client'
import { meetingsApi } from '../../../api/meetings'
import type { MeetingSession, MeetingState, StopResult, Track } from '../../../api/types'
import { product } from '../../../brand/product'
import { cheer } from '../../../lib/delight'
import type { BackgroundKeepAlive } from '../audio/backgroundKeepAlive'
import { startBackgroundKeepAlive } from '../audio/backgroundKeepAlive'
import type { Capture } from '../audio/capture'
import { followMacCall } from '../audio/mac'
import type { Recorder } from '../audio/recorder'
import { AudioRing } from '../audio/ring-buffer'
import { forgetSkipped, MeetingSocket } from '../audio/socket'
import {
  getLive,
  type LiveSnapshot,
  missingTranscript,
  patchLive,
  type SaveOptions,
  setLive,
} from './liveState'

/** Raw notes reach the server this long after typing stops (ARCHITECTURE §7.3, `notes`). */
export const NOTES_DEBOUNCE_MS = 500
/** A Keep audio choice the server didn't get is sent again after 3, 6 and 9 seconds. */
const KEEP_AUDIO_RETRY_MS = 3_000
/** How long Stop waits for unsent audio to reach the server. */
const STOP_FLUSH_MS = 10_000
export const unsentAudio = () =>
  `The last part of the audio hasn’t reached ${product()} yet. Check your connection and press Stop again; if it still can’t get through, that press saves the meeting without it.`
const KEEP_AUDIO_RETRIES = 3

async function checkDelivery(socket: MeetingSocket, timeout: number): Promise<string | null> {
  const delivered = await socket.flushed(timeout)
  if (socket.hasGap) {
    return 'Some audio was lost. Press Stop again to save the available recording.'
  }
  return delivered ? null : unsentAudio()
}

const DRAFT_PREFIX = 'hearth.meeting-notes:'

export function notesDraftKey(sessionId: string): string {
  return `${DRAFT_PREFIX}${sessionId}`
}

/** The notes typed on this device for a session, kept until the meeting is stopped. */
export function readNotesDraft(sessionId: string): string | null {
  try {
    return localStorage.getItem(notesDraftKey(sessionId))
  } catch {
    return null
  }
}

function writeNotesDraft(sessionId: string, text: string | null): void {
  try {
    if (text === null) localStorage.removeItem(notesDraftKey(sessionId))
    else localStorage.setItem(notesDraftKey(sessionId), text)
  } catch {
    // Best-effort: the server has the notes too.
  }
}

export interface LiveMeetingOptions {
  ring?: AudioRing
  /** Overrides the socket's reconnect delay (tests). */
  minBackoffMs?: number
  /** Overrides how long Stop waits for unsent audio (tests). */
  stopFlushMs?: number
}

/** How long a meeting keeps recording after the Mac app saw its call end. */
export const CALL_END_MS = 30_000

export class LiveMeeting {
  session: MeetingSession
  readonly socket: MeetingSocket
  private readonly ring: AudioRing
  private capture: Capture | null = null
  /**
   * Started from the Mac app's call notice: every capture attached (the first, and any Resume
   * capture) follows that call, so the meeting ends with it whatever the mode.
   */
  followsCall = false
  private recorder: Recorder | null = null
  /** The notepad's latest text, once typed on this page. */
  private text: string | null = null
  /** Typed but not yet known to be on the server. */
  private notes: string | null = null
  private notesTimer: ReturnType<typeof setTimeout> | null = null
  private wakeLock: WakeLockSentinel | null = null
  private keepAlive: BackgroundKeepAlive | null = null
  private micWatch: ReturnType<typeof setInterval> | null = null
  private lastMicFrame = 0
  private readonly cleanups: Array<() => void> = []
  private disposed = false
  /** Counts attachCapture calls, so a slower, older one knows it was replaced. */
  private attachments = 0
  /** This page's Stop is under way: the server's `stopped` is its own, not another device's. */
  private stopping = false
  private awaitingSaveChoice = false
  /** A Stop already said audio was unsent; the next one saves without it. */
  private stopWithoutUnsent = false
  private readonly stopFlushMs: number
  /** What the member last chose; re-sent after every `ready` (ARCHITECTURE §7.3). */
  private intent: 'recording' | 'paused'
  /** The intent went out (or couldn't) and no `state` has confirmed it yet. */
  private intentPending = false
  /** Only the member's mic is muted while the other side of the call still records. */
  private micMuted = false
  /** Set when the server ended the meeting while this page had it open (stopped elsewhere). */
  endedElsewhere: string | null = null
  /** The member's Keep audio choice; undefined until they make one (the server's default). */
  keepAudio: boolean | undefined
  private keepAudioSending = false
  /** Renamed on this page: Stop sends the title, in case the rename didn't reach the server. */
  private renamed = false
  private titleQueue: Promise<void> = Promise.resolve()
  private savingTo: 'personal' | 'team' | undefined
  /** Sees every chunk of PCM as it's sent (the voice notes page draws its sound wave from it). */
  onAudio: ((track: Track, pcm: Uint8Array) => void) | null = null
  /** The live page's own Stop (it opens the note); without the page, the controller stops. */
  onCallEndStop: (() => Promise<void>) | null = null
  /** Lock-screen Media Session Stop handler (opens the saved note when the page is mounted). */
  onLockScreenStop: (() => Promise<void>) | null = null
  private callEndTimer: ReturnType<typeof setTimeout> | null = null

  constructor(session: MeetingSession, opts: LiveMeetingOptions = {}) {
    this.session = session
    this.keepAudio = session.keepAudio
    this.ring = opts.ring ?? new AudioRing()
    this.stopFlushMs = opts.stopFlushMs ?? STOP_FLUSH_MS
    this.intent = session.state === 'paused' ? 'paused' : 'recording'
    this.socket = new MeetingSocket({
      sessionId: session.id,
      ring: this.ring,
      ...(opts.minBackoffMs !== undefined ? { minBackoffMs: opts.minBackoffMs } : {}),
    })
    this.socket.seedTranscript(session.segments)
    setLive({
      id: session.id,
      title: session.title,
      startedAt: session.startedAt,
      state: session.state,
      link: 'connecting',
      capturing: false,
      lostTrack: null,
      voiceNote: session.template === 'voice-note',
      error: null,
    })
    this.cleanups.push(
      // Whatever happened while the socket was down, the member's last choice stands.
      this.socket.on('ready', () => {
        this.intentPending = true
        this.socket.send({ type: this.intent === 'paused' ? 'pause' : 'resume' })
      }),
      this.socket.on('state', (state) => this.onState(state)),
      this.socket.on('error', (error) => this.patch({ error })),
      this.socket.on('status', (link) => {
        this.patch({ link })
        // The socket gave up for good (not the owner, no such session, signed out).
        if (link === 'closed' && !this.stopping && !this.awaitingSaveChoice) {
          void this.endElsewhere(this.snapshot?.error ?? 'This meeting can’t be reached any more.')
        }
      }),
    )
    // After a reload, notes typed here that the server never got are in the draft.
    const draft = readNotesDraft(session.id)
    if (draft !== null && draft !== session.rawNotes) this.setNotes(draft)
    // Leaving or hiding the page writes the notes out now rather than after the debounce, and
    // keeps mobile background audio + AudioContext active across screen lock transitions.
    const onHide = () => {
      // A failed send keeps the notes pending (and in the draft) for the next try.
      if (document.visibilityState === 'hidden') {
        void this.flushNotes({ keepalive: true }).catch(() => {})
        this.keepAlive?.ensurePlaying()
      } else {
        this.lastMicFrame = Date.now()
        void this.keepScreenOn()
        this.keepAlive?.ensurePlaying()
      }
      // A rejected or unresolved resume is detected by the frame watchdog below.
      void this.recorder?.ensureRunning?.().catch(() => {})
    }
    document.addEventListener('visibilitychange', onHide)
    this.cleanups.push(() => document.removeEventListener('visibilitychange', onHide))
    // Closing the tab would quietly stop the audio for the rest of the meeting; ask first.
    // A reload is fine: the page reattaches and resends what the ring buffer kept.
    const onUnload = (event: BeforeUnloadEvent) => {
      void this.flushNotes({ keepalive: true }).catch(() => {})
      if (this.capture && this.snapshot?.state === 'recording') event.preventDefault()
    }
    window.addEventListener('beforeunload', onUnload)
    this.cleanups.push(() => window.removeEventListener('beforeunload', onUnload))
    this.socket.start()
  }

  get snapshot(): LiveSnapshot | null {
    const live = getLive()
    return live?.id === this.session.id ? live : null
  }

  /** Updates the chrome's state, if it still describes this meeting. */
  private patch(next: Partial<LiveSnapshot>): void {
    if (this.snapshot) patchLive(next)
  }

  /**
   * Starts sending audio from `capture`; replaces any earlier capture (a re-shared tab). An
   * attach overtaken by a newer one, or by dispose(), releases what it started.
   */
  async attachCapture(attached: Capture): Promise<void> {
    this.attachments += 1
    const attempt = this.attachments
    const replaced = () => this.disposed || attempt !== this.attachments
    await this.releaseCapture()
    if (replaced()) {
      attached.stop()
      return
    }
    // After releasing the old capture, whose stop lets go of the call it followed.
    const capture = this.followsCall ? followMacCall(attached, this.session.id) : attached
    this.capture = capture
    capture.onEnded((track) => this.patch({ lostTrack: track }))
    capture.onCallEnded?.(() => this.callEnded())
    // The call took the mic back during the countdown (a device switch, a breakout room): not the end.
    capture.onCallResumed?.(() => this.keepRecordingAfterCall())
    const { startRecorder } = await import('../audio/recorder')
    if (replaced()) {
      capture.stop()
      return
    }
    const mic = capture.streams.me?.getAudioTracks?.()[0]
    const recorder = await startRecorder(capture, (track, pcm) => {
      if (track === 'me' && !mic?.muted && pcm.byteLength > 0) this.lastMicFrame = Date.now()
      this.socket.sendAudio(track, pcm)
      this.onAudio?.(track, pcm)
    })
    if (replaced()) {
      capture.stop()
      await recorder.stop()
      return
    }
    this.recorder = recorder
    const paused = this.snapshot?.state !== 'recording'
    if (capture.mode === 'mic-only') {
      this.micMuted = false
      this.lastMicFrame = Date.now()
      this.micWatch = setInterval(() => {
        const live = this.snapshot
        if (!live || this.capture !== capture) return
        const watching = live.state === 'recording' && document.visibilityState === 'visible'
        if (!watching) this.lastMicFrame = Date.now()
        const stalled = watching && Date.now() - this.lastMicFrame > 2500
        if (stalled !== live.micStalled) this.patch({ micStalled: stalled })
      }, 500)
    }
    recorder.setPaused(paused)
    recorder.setMicMuted?.(this.micMuted)
    if (capture.mode !== 'mac') {
      this.keepAlive = startBackgroundKeepAlive({
        title: this.session.title,
        voiceNote: this.session.template === 'voice-note',
        paused,
        onPause: () => void this.pause(),
        onResume: () => void this.resume(),
        onStop: () => {
          if (this.stopping || this.disposed) return
          const stop = this.onLockScreenStop ?? (async () => void (await this.stop()))
          stop().catch((err: unknown) => {
            this.patch({ error: err instanceof Error ? err.message : String(err) })
          })
        },
      })
    }
    this.patch({
      capturing: true,
      lostTrack: null,
      micStalled: false,
      captureMode: capture.mode,
      micMuted: this.micMuted,
    })
    void this.keepScreenOn()
  }

  /**
   * The Mac app saw the call end: stop in CALL_END_MS unless the member keeps recording. The
   * deadline lives here, not in the page, so it holds while the member is elsewhere in the app.
   */
  private callEnded(): void {
    if (this.disposed || this.callEndTimer) return
    this.patch({ callEndsAt: Date.now() + CALL_END_MS })
    this.callEndTimer = setTimeout(() => {
      this.callEndTimer = null
      if (this.disposed) return
      const stop = this.onCallEndStop ?? (async () => void (await this.stop()))
      stop().catch((err: unknown) => {
        this.patch({ callEndsAt: null, error: err instanceof Error ? err.message : String(err) })
      })
    }, CALL_END_MS)
  }

  /** "Keep recording": the call ended, but this meeting goes on. */
  keepRecordingAfterCall(): void {
    if (this.callEndTimer) clearTimeout(this.callEndTimer)
    this.callEndTimer = null
    this.patch({ callEndsAt: null })
  }

  /** What the notepad should show: typed here, else this device's draft, else the server's. */
  get notesText(): string {
    return this.text ?? readNotesDraft(this.session.id) ?? this.session.rawNotes
  }

  /** The notepad changed: keep a local draft and send the text once typing pauses. */
  setNotes(text: string): void {
    this.text = text
    this.notes = text
    if (this.notesTimer) clearTimeout(this.notesTimer)
    this.notesTimer = setTimeout(() => {
      this.notesTimer = null
      this.syncNotes()
    }, NOTES_DEBOUNCE_MS)
  }

  private syncNotes(): void {
    const text = this.notes
    if (text === null) return
    writeNotesDraft(this.session.id, text)
    if (this.socket.send({ type: 'notes', text })) {
      this.notes = null
      return
    }
    meetingsApi.putNotes(this.session.id, text).then(
      () => {
        if (this.notes === text) this.notes = null
      },
      () => {
        // Kept in `notes` and the draft; the next change or Stop sends it.
      },
    )
  }

  /** Sends unsent notes over HTTP and waits for the server to have them. */
  async flushNotes(opts: { keepalive?: boolean } = {}): Promise<void> {
    if (this.notesTimer) clearTimeout(this.notesTimer)
    this.notesTimer = null
    const text = this.notes
    if (text === null) return
    writeNotesDraft(this.session.id, text)
    await meetingsApi.putNotes(this.session.id, text, opts)
    if (this.notes === text) this.notes = null
  }

  pause(): Promise<void> {
    return this.choose('paused')
  }

  resume(): Promise<void> {
    return this.choose('recording')
  }

  /** Silences only the member's own mic while keeping the other side of the call recording. */
  setMicMuted(muted: boolean): void {
    if (this.capture?.mode === 'mic-only') return
    this.micMuted = muted
    this.recorder?.setMicMuted?.(muted)
    this.patch({ micMuted: muted })
  }

  toggleMicMuted(): void {
    this.setMicMuted(!this.micMuted)
  }

  /**
   * The member's choice holds on this page at once, whatever the network does: the recorder
   * follows it now, and the server hears it over the socket, else over HTTP, else after the
   * next `ready`.
   */
  private async choose(intent: 'recording' | 'paused'): Promise<void> {
    this.intent = intent
    this.intentPending = true
    const paused = intent === 'paused'
    this.recorder?.setPaused(paused)
    this.keepAlive?.setPaused(paused)
    if (!paused) {
      this.lastMicFrame = Date.now()
      void this.keepScreenOn()
    }
    this.patch({ state: intent })
    if (this.socket.send({ type: paused ? 'pause' : 'resume' })) return
    try {
      if (paused) await meetingsApi.pause(this.session.id)
      else await meetingsApi.resume(this.session.id)
    } catch {
      // The next `ready` sends it again.
    }
  }

  /**
   * The server's state. A pause or resume that contradicts a choice still on its way is stale
   * (that choice's own state follows), so it moves nothing. Any other state moves the recorder
   * and the chrome, a stop included.
   */
  private onState(state: MeetingState): void {
    if (state === 'recording' || state === 'paused') {
      if (this.intentPending && state !== this.intent) return
      this.intent = state
      this.intentPending = false
    }
    const paused = state !== 'recording'
    this.recorder?.setPaused(paused)
    this.keepAlive?.setPaused(paused)
    this.patch({ state })
    if (state === 'stopped' && this.awaitingSaveChoice) return
    if ((state === 'stopped' || state === 'saved') && !this.stopping) {
      void this.endElsewhere(
        state === 'saved'
          ? 'This meeting was stopped elsewhere and its notes are saved.'
          : `This meeting was stopped elsewhere: from another device, or by ${product()} after a long idle. Its notes are being saved; if it still shows as unsaved on your meetings list, press Save it now.`,
      )
    }
  }

  /**
   * Keep audio, on this page and on the server, so the choice holds however the meeting ends:
   * Stop in another tab, Save it now, or the server saving it after a long idle. One request at
   * a time, always the latest choice, tried again a few times if the server can't be reached.
   * Stop on this page sends it too.
   */
  setKeepAudio(keep: boolean): void {
    this.keepAudio = keep
    void this.sendKeepAudio(0)
  }

  private async sendKeepAudio(attempt: number): Promise<void> {
    const keep = this.keepAudio
    if (this.keepAudioSending || this.disposed || this.stopping || keep === undefined) return
    this.keepAudioSending = true
    let failed = false
    try {
      await meetingsApi.setKeepAudio(this.session.id, keep)
    } catch (err) {
      // A 4xx (stopped meanwhile, or refused) won't change by asking again; no answer (status 0)
      // or a 5xx might.
      const status = err instanceof HotsauceApiError ? err.status : 0
      failed = status === 0 || status >= 500
    }
    this.keepAudioSending = false
    if (this.keepAudio !== keep) void this.sendKeepAudio(0)
    else if (failed && attempt < KEEP_AUDIO_RETRIES) {
      setTimeout(() => void this.sendKeepAudio(attempt + 1), KEEP_AUDIO_RETRY_MS * (attempt + 1))
    }
  }

  /**
   * Renames the meeting: the tab, the window and the live page show it at once, and the server
   * saves the note under it. Stop sends the title too, so a rename that never got through still
   * lands. A refusal (blank, too long, already stopped) puts the old title back and says why.
   */
  async rename(title: string): Promise<void> {
    const next = title.replace(/\s+/g, ' ').trim()
    const before = this.session.title
    if (!next || next === before || this.stopping || this.disposed) return
    this.session = { ...this.session, title: next }
    this.renamed = true
    this.keepAlive?.setTitle(next)
    this.patch({ title: next })
    // One rename request at a time, so an older one can't reach the server after a newer one.
    const turn = this.titleQueue.then(() => this.sendTitle(next, before))
    this.titleQueue = turn
    await turn
  }

  private async sendTitle(next: string, before: string): Promise<void> {
    // Renamed again while this one waited: only the latest name needs sending.
    if (this.session.title !== next || this.stopping || this.disposed) return
    try {
      await meetingsApi.setTitle(this.session.id, next)
    } catch (err) {
      const status = err instanceof HotsauceApiError ? err.status : 0
      // No answer: keep the new title; Stop carries it. Stopped meanwhile (409, or this page's
      // Stop already under way): Stop sent the new title, so keep it for a retried Stop too.
      if (status === 0 || status >= 500 || status === 409 || this.stopping) return
      if (this.session.title === next) {
        this.session = { ...this.session, title: before }
        this.keepAlive?.setTitle(before)
        this.patch({ title: before, error: err instanceof Error ? err.message : null })
      }
    }
  }

  setAssistEnabled(enabled: boolean, initial = false): void {
    if (this.snapshot?.assist?.enabled === enabled) return
    this.patch({
      assist: { enabled, turnedOff: !initial && !enabled, since: this.socket.transcriptBoundary() },
    })
  }

  /** Keep the displayed destination on the controller for lock-screen and automatic stops. */
  rememberSpace(space: 'personal' | 'team'): void {
    if (!this.session.resuming) this.savingTo ??= space
  }

  /** Sharing requires acknowledgement. Going private applies even before the PUT finishes. */
  async setSpace(next: 'personal' | 'team'): Promise<void> {
    if (this.session.resuming || this.snapshot?.syncingSpace || this.stopping || this.disposed) {
      return
    }
    this.savingTo = 'personal'
    this.patch({ savingTo: 'personal', syncingSpace: true })
    try {
      const updated = await meetingsApi.setSessionSpace(this.session.id, next)
      if (this.stopping || this.disposed) return
      this.session = { ...this.session, space: updated.space }
      this.savingTo = next
      this.patch({ savingTo: next })
    } catch (err) {
      if (this.stopping || this.disposed) return
      // The server may have accepted a change whose response was lost. Repair its copy
      // for idle saves too. Stop still carries the private destination if this fails.
      await meetingsApi.setSessionSpace(this.session.id, 'personal').catch(() => {})
      throw err
    } finally {
      this.patch({ syncingSpace: false })
    }
  }

  /**
   * Releases the microphone and tab capture immediately so hardware is never held while waiting on
   * the network, then flushes notes and already-captured audio to the server and commits the
   * meeting. On failure the socket and ring stay intact so Stop can be retried without losing
   * buffered audio.
   */
  async stop(opts: SaveOptions = {}): Promise<StopResult> {
    if (this.notesTimer) clearTimeout(this.notesTimer)
    this.notesTimer = null
    this.stopping = true
    await this.releaseCapture()
    this.patch({ capturing: false })
    let result: StopResult
    try {
      // Unsent notes go out now as a `notes` frame, as the debounce would have sent them.
      // The stop request carries the notepad's text too, and that copy is the one the server
      // saves: a frame may still be queued behind audio, and after a reload this device's
      // draft can be newer than the server's copy.
      const text = this.notesText
      writeNotesDraft(this.session.id, text)
      if (this.notes !== null && this.socket.send({ type: 'notes', text })) this.notes = null
      const keepAudio = opts.keepAudio ?? this.keepAudio
      // A failed Git save or missing-transcript prompt leaves a stopped session.
      // Audio was already flushed before that first request closed its socket.
      if (!this.awaitingSaveChoice && this.snapshot?.state !== 'stopped') {
        const warning = await checkDelivery(this.socket, this.stopFlushMs)
        if (warning && !this.stopWithoutUnsent) {
          this.stopWithoutUnsent = true
          throw new Error(warning)
        }
      }
      result = await meetingsApi.stop(this.session.id, {
        ...(keepAudio === undefined ? {} : { keepAudio }),
        notes: text,
        ...(this.renamed ? { title: this.session.title } : {}),
        ...(this.savingTo ? { space: this.savingTo } : {}),
        ...(opts.allowMissingTranscript ? { allowMissingTranscript: true } : {}),
      })
    } catch (err) {
      this.stopping = false
      if (err instanceof Error && missingTranscript(err.message)) {
        this.awaitingSaveChoice = true
        this.patch({ state: 'stopped', error: err.message })
      }
      throw err
    }
    await this.dispose()
    void this.ring.clear(this.session.id)
    forgetSkipped(this.session.id)
    writeNotesDraft(this.session.id, null)
    return result
  }

  /** Stops everything on this page without ending the meeting on the server. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.notesTimer) clearTimeout(this.notesTimer)
    if (this.callEndTimer) clearTimeout(this.callEndTimer)
    this.callEndTimer = null
    for (const cleanup of this.cleanups.splice(0)) cleanup()
    this.socket.stop()
    await this.releaseCapture()
    void this.wakeLock?.release().catch(() => {})
    this.wakeLock = null
    if (getLive()?.id === this.session.id) setLive(null)
    if (current === this) current = null
  }

  /**
   * The server ended the meeting (stopped on another device, or the session is gone): let go
   * of the microphone and the tab, and of the audio kept for resending. The notepad's text
   * stays in this device's draft.
   */
  private async endElsewhere(reason: string): Promise<void> {
    if (this.disposed) return
    this.endedElsewhere = reason
    await this.dispose()
    if (this.socket.wasReplaced) return
    void this.ring.clear(this.session.id)
    forgetSkipped(this.session.id)
  }

  private async releaseCapture(): Promise<void> {
    if (this.micWatch !== null) clearInterval(this.micWatch)
    this.micWatch = null
    const recorder = this.recorder
    this.recorder = null
    this.keepAlive?.stop()
    this.keepAlive = null
    this.capture?.stop()
    this.capture = null
    await recorder?.stop()
  }

  /** Phones: in-person capture only works with the screen on (PRD §4), so keep it on. */
  private async keepScreenOn(): Promise<void> {
    if (this.disposed || !this.capture || this.wakeLock || !('wakeLock' in navigator)) return
    try {
      const sentinel = await navigator.wakeLock.request('screen')
      this.wakeLock = sentinel
      sentinel.addEventListener('release', () => {
        if (this.wakeLock === sentinel) this.wakeLock = null
      })
    } catch {
      // Denied or unsupported; the meeting still records while the screen is on.
    }
  }
}

let current: LiveMeeting | null = null

export function currentLive(): LiveMeeting | null {
  return current
}

/** Makes `session` the meeting being recorded on this page. */
export function beginLive(session: MeetingSession, opts: LiveMeetingOptions = {}): LiveMeeting {
  if (current && current.session.id !== session.id) void current.dispose()
  if (current?.session.id === session.id) return current
  current = new LiveMeeting(session, opts)
  return current
}

/**
 * Stops a meeting and saves it: through this page's controller when this page is recording
 * it, else directly (a meeting found `stopped` after a failed save, or one recording in another
 * tab), with this device's notes draft. Once it's saved, the draft and the kept audio go.
 */
export async function stopSession(id: string, opts: SaveOptions = {}): Promise<StopResult> {
  const result = await stopAndSave(id, opts)
  // A recording saved: the pepper in the left bar hops (lib/delight.ts).
  cheer()
  return result
}

const warnedAfterReload = new Set<string>()

/** Home's Stop after a reload must replay this browser's IndexedDB tail too. */
async function replayBeforeStop(id: string, ring: AudioRing): Promise<void> {
  const socket = new MeetingSocket({ sessionId: id, ring })
  const buffered = await socket.hasBufferedAudio()
  if (!buffered && !socket.hasGap) return
  const session = await meetingsApi.session(id)
  if (session.state === 'stopped' || session.state === 'saved') return
  if (buffered) socket.start()
  try {
    const warning = await checkDelivery(socket, STOP_FLUSH_MS)
    if (warning && !warnedAfterReload.has(id)) {
      warnedAfterReload.add(id)
      throw new Error(warning)
    }
  } finally {
    socket.stop()
  }
}

async function stopAndSave(id: string, opts: SaveOptions): Promise<StopResult> {
  if (current?.session.id === id) return current.stop(opts)
  const ring = new AudioRing()
  await replayBeforeStop(id, ring)
  const notes = readNotesDraft(id)
  const result = await meetingsApi.stop(id, notes === null ? opts : { ...opts, notes })
  writeNotesDraft(id, null)
  warnedAfterReload.delete(id)
  void ring.clear(id)
  forgetSkipped(id)
  return result
}
