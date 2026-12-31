import type { WriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import {
  dropEchoes,
  MeetingFrontmatter,
  newId,
  parseFrontmatter,
  parseTranscript,
  patchFrontmatter,
  transcriptPathFor,
} from '@hotsauce/format'
import { isMemberEmail, type Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { formatCommitMessage, type GitStore } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import type { SpaceService } from '../spaces/index.js'
import { type AudioStore, pcmSeconds, WAV_HEADER_BYTES, wavStream } from './audio/index.js'
import { type CalendarSource, findEvent } from './calendar/types.js'
import type { CleanupJob, TranscriptCleanup } from './cleanup/cleanup.js'
import {
  appendTranscriptLines,
  attendeeLabel,
  type CaptureInput,
  type CapturePaths,
  externalDomains,
  keptAudioKey,
  keptAudioPath,
  keptAudioPointer,
  rawNotesPath,
  takeIds,
} from './files.js'
import { parseAudioFrame } from './frames.js'
import { readMeetingFile, retryMeetingWrite, saveCapture } from './save-capture.js'
import {
  type RecoveredSession,
  type SavedMeeting,
  type SessionMeta,
  type SessionState,
  SessionStore,
} from './session-store.js'
import { DEFAULT_TEMPLATE, type MeetingTemplates, VOICE_NOTE_TEMPLATE } from './templates.js'
import {
  PCM_BYTES_PER_MS,
  TRACKS,
  type Track,
  type Transcriber,
  type TranscriberSession,
  type TranscriptSegment,
} from './transcriber/types.js'
import { assertTimeZone, clockTimeIn } from './zoned-time.js'

export type { SavedMeeting, SessionState } from './session-store.js'

export interface MeetingSession {
  id: string
  /** The owner's email. */
  owner: string
  space: string
  title: string
  template: string
  calendarEventId?: string
  /** The Google Meet call it records ("abc-defg-hij"), when the client said. */
  meetCode?: string
  startedAt: string
  state: SessionState
  /** The member's Keep audio choice, once made; otherwise Stop uses the server's default. */
  keepAudio?: boolean
  rawNotes: string
  /** Final segments so far. */
  segments: TranscriptSegment[]
  /** Where the meeting was committed, once `state` is `saved`. */
  saved?: SavedMeeting
  /** Existing meeting note being continued (docs/PLAN-meeting-continue-recording.md). */
  resuming?: { space: string; path: string }
}

/** Server-to-client messages on `/ws/meetings/:id` (ARCHITECTURE §7.3). */
export type ServerMessage =
  | { type: 'ready'; sessionId: string; resumeFrom: Record<Track, number> }
  | { type: 'synced'; resumeFrom: Record<Track, number> }
  | { type: 'segment'; segment: TranscriptSegment }
  | { type: 'state'; state: SessionState }
  | { type: 'error'; message: string }

/** The one socket a session streams to. A newer one replaces it. */
export interface AudioSocket {
  send(message: ServerMessage): void
  close(code: number, reason: string): void
}

export interface AudioConnection {
  /** Bytes the server holds per track; the client resends from there. */
  resumeFrom: Record<Track, number>
  /** A binary frame: byte 0 is the track (0 me, 1 them), the rest PCM16 LE 16 kHz mono. */
  audio(frame: Uint8Array): void
  detach(): void
}

/** Close code for a socket replaced by the same session's newer connection. */
export const WS_REPLACED = 4409

// A dropped connection keeps its transcriber this long, so a quick reconnect continues it.
const DETACH_GRACE_MS = 60_000
// SESSION_IDLE_STOP_MINUTES and SESSION_MAX_HOURS defaults, and how often they're checked.
const IDLE_STOP_MS = 120 * 60_000
const MAX_AGE_MS = 8 * 60 * 60_000
const SWEEP_INTERVAL_MS = 60_000
/** A failed kept-audio upload is tried again this much later, by the sweep. */
const AUDIO_RETRY_MS = 10 * 60_000
/** At shutdown, uploads in flight get this long to finish (fly.toml kill_timeout is longer). */
const SHUTDOWN_UPLOAD_WAIT_MS = 20_000
/** The longest title a meeting can be given while it records. */
export const MAX_TITLE_LENGTH = 200
/** Meetings one member can have recording or paused at once. */
export const MAX_OPEN_SESSIONS = 3
/**
 * Audio a track may hold: real time since the meeting started, plus slack for clock skew and a
 * replayed buffer. More than this isn't a microphone; it would fill the volume and the ASR bill.
 */
const AUDIO_SLACK_MS = 10 * 60_000

interface Live {
  meta: SessionMeta
  bytes: Record<Track, number>
  /** Audio beyond real time was dropped (and the client told once). */
  overCap?: boolean
  segments: TranscriptSegment[]
  audio: Partial<Record<Track, WriteStream>>
  transcriber: TranscriberSession | null
  transcriberStarting: Promise<void> | null
  /** A transcriber's final flush in progress; Stop waits for it before calling the flush done. */
  transcriberFinishing?: Promise<void> | null
  socket: AudioSocket | null
  /** Since when (ms since the epoch) no socket has been attached, while `socket` is null. */
  idleSince: number
  idleTimer: ReturnType<typeof setTimeout> | null
  stopping: Promise<SavedMeeting> | null
}

export interface MeetingSessionsOptions {
  dataDir: string
  git: Pick<GitStore, 'commit' | 'readFile'> & Partial<Pick<GitStore, 'log'>>
  /** Index and announce a commit (Syncer.afterHeadChanged). */
  afterCommit: (space: string) => Promise<void>
  transcriber: Transcriber
  templates: Pick<MeetingTemplates, 'getTemplate'>
  calendar: CalendarSource
  spaces: Pick<SpaceService, 'visibleSpaces'>
  /** Email domains of the company itself; the others become the note's `companies`. */
  internalDomains: readonly string[]
  /** Default space kind for scheduled calendar meetings (team in Voice edition, personal in full). */
  defaultScheduledSpace?: 'team' | 'personal'
  /** KEEP_AUDIO: keep the audio after a save unless the stop request says otherwise. */
  keepAudio: boolean
  /** Where kept audio goes (AUDIO_STORE); null when keeping it isn't offered. */
  audioStore?: AudioStore | null
  /** SESSION_IDLE_STOP_MINUTES: a session with no socket for longer is stopped and saved. */
  idleStopMs?: number
  /** SESSION_MAX_HOURS: a session older than this is stopped and saved, connected or not. */
  maxAgeMs?: number
  /** The member's and team's word lists (Hotsauce Dictate), sent to the transcriber as keyterms. */
  keyterms?: (principal: Principal) => string[]
  /** After-call transcript cleanup (ARCHITECTURE §7.11); none when absent. */
  cleanup?: TranscriptCleanup | null
  now?: () => Date
  detachGraceMs?: number
  log?: (message: string) => void
}

/**
 * Meetings being recorded: in memory, and on disk (SessionStore) so a restart loses nothing.
 * Audio streams in over one WebSocket per session, is appended to the track's PCM file and fed to
 * the transcriber; `stop()` commits the note, transcript and raw notes to the owner's personal
 * space, authored by the owner.
 */
export class MeetingSessions {
  readonly #store: SessionStore
  readonly #opts: MeetingSessionsOptions
  readonly #now: () => Date
  readonly #log: (message: string) => void
  readonly #sessions = new Map<string, Live>()
  // Choosing free paths and committing is one step per space, so two meetings with the same title
  // stopped together don't both pick the same file.
  readonly #saves = new KeyedMutex()
  #sweeper: ReturnType<typeof setInterval> | null = null
  readonly #background = new Set<Promise<void>>()
  /** Sessions being created per owner, counted toward MAX_OPEN_SESSIONS until they exist. */
  readonly #creating = new Map<string, number>()
  /** Existing meeting notes currently being resumed, so parallel starts can't collide. */
  readonly #creatingResumes = new Set<string>()
  /** Final segments being appended to disk; shutdown waits for them. */
  readonly #segmentWrites = new Set<Promise<void>>()
  /** Saved sessions whose kept audio hasn't uploaded yet, and when to try again (ms). */
  readonly #pendingAudio = new Map<string, { meta: SessionMeta; retryAt: number }>()
  readonly #uploading = new Set<string>()
  /** Meetings deleted while their kept audio was uploading: the upload throws it away. */
  readonly #discarded = new Set<string>()

  /** Meetings open right now, recording or paused (the updater waits until there are none). */
  get openCount(): number {
    let n = 0
    for (const l of this.#sessions.values()) {
      if (l.meta.state === 'recording' || l.meta.state === 'paused') n++
    }
    return n
  }

  constructor(opts: MeetingSessionsOptions) {
    this.#opts = opts
    this.#store = new SessionStore(opts.dataDir)
    this.#now = opts.now ?? (() => new Date())
    this.#log = opts.log ?? console.error
  }

  /**
   * At startup: loads the sessions a previous process left unsaved, saves those abandoned since
   * (see `sweep`), and from then on sweeps every minute until `close()`. Returns how many it loaded.
   */
  async recover(): Promise<number> {
    const recovered = await this.#store.loadUnsaved(this.#log)
    for (const r of recovered) {
      const live = this.#live(r)
      this.#sessions.set(r.meta.id, live)
      // The previous process's live stream had words in flight, and audio that reached it after
      // its last saved segment was never heard: the mic's live lines can't be trusted whole.
      // That holds for a stopped session too unless its final flush was recorded as done.
      const unflushed =
        r.meta.state === 'recording' ||
        r.meta.state === 'paused' ||
        (r.meta.state === 'stopped' && !r.meta.liveFlushed)
      if (unflushed && r.bytes.me > 0) {
        this.#liveGap(live, 'me')
      }
    }
    // Uploads a previous process didn't finish (a deploy mid-upload, R2 down) start again.
    for (const meta of await this.#store.loadPendingAudio(this.#log)) {
      this.#pendingAudio.set(meta.id, { meta, retryAt: 0 })
    }
    await this.sweep()
    if (!this.#sweeper) {
      this.#sweeper = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS)
      this.#sweeper.unref()
    }
    return recovered.length
  }

  /**
   * Stops and saves, exactly as the owner's Stop would, every session that has had no socket for
   * longer than the idle limit or is older than the maximum (connected or not), so a tab that
   * died never records forever or holds a paid transcriber open. A failure is logged and the
   * next sweep tries again.
   */
  async sweep(): Promise<void> {
    const now = this.#now().getTime()
    for (const [id, pending] of this.#pendingAudio) {
      if (pending.retryAt <= now) this.#uploadKeptAudio(id)
    }
    const maxAge = this.#opts.maxAgeMs ?? MAX_AGE_MS
    const idleStop = this.#opts.idleStopMs ?? IDLE_STOP_MS
    for (const live of [...this.#sessions.values()]) {
      if (live.meta.state === 'saved') continue
      const tooOld = now - Date.parse(live.meta.startedAt) > maxAge
      const idle = live.socket === null && now - live.idleSince > idleStop
      if (!tooOld && !idle) continue
      try {
        await this.stop(live.meta.id, { allowMissingTranscript: true })
        this.#log(`meeting ${live.meta.id}: saved by the server (${tooOld ? 'too long' : 'idle'})`)
      } catch (err) {
        this.#log(`meeting ${live.meta.id}: saving an abandoned session failed: ${err}`)
      }
    }
  }

  async create(
    principal: Principal,
    input: {
      title?: string
      template?: string
      calendarEventId?: string
      meetCode?: string
      tz?: string
      resume?: { space: string; path: string }
      space?: 'team' | 'personal'
    },
  ): Promise<MeetingSession> {
    const visible = await this.#opts.spaces.visibleSpaces(principal)
    const preferredKind: 'team' | 'personal' =
      input.space ??
      (input.calendarEventId ? (this.#opts.defaultScheduledSpace ?? 'personal') : 'personal')
    const space = input.resume
      ? visible.find((s) => s.name === input.resume?.space)
      : (visible.find((s) => s.kind === preferredKind) ??
        visible.find((s) => s.kind === 'personal'))
    if (!space) {
      throw new HotsauceError(
        'forbidden',
        input.resume
          ? `You don't have access to the space "${input.resume.space}"`
          : "Your personal space isn't available right now, so there's nowhere to save a meeting",
      )
    }
    // Counted and reserved before the first await, so parallel requests can't all pass.
    const owner = principal.email.toLowerCase()
    const open =
      [...this.#sessions.values()].filter(
        (l) =>
          l.meta.owner === owner && (l.meta.state === 'recording' || l.meta.state === 'paused'),
      ).length + (this.#creating.get(owner) ?? 0)
    if (open >= MAX_OPEN_SESSIONS) {
      throw new HotsauceError(
        'conflict',
        `You already have ${open} meetings open (recording or paused). Stop one before starting another.`,
      )
    }
    const resumeKey = input.resume ? `${input.resume.space}\0${input.resume.path}` : null
    if (resumeKey) {
      const alreadyContinuing =
        this.#creatingResumes.has(resumeKey) ||
        [...this.#sessions.values()].some(
          (l) =>
            l.meta.state !== 'saved' &&
            l.meta.resumeTarget?.space === input.resume?.space &&
            l.meta.resumeTarget?.path === input.resume?.path,
        )
      if (alreadyContinuing) {
        throw new HotsauceError(
          'conflict',
          'This meeting is already being continued in another live session.',
        )
      }
      this.#creatingResumes.add(resumeKey)
    }
    this.#creating.set(owner, (this.#creating.get(owner) ?? 0) + 1)
    try {
      return await this.#create(principal, input, space)
    } finally {
      if (resumeKey) this.#creatingResumes.delete(resumeKey)
      const left = (this.#creating.get(owner) ?? 1) - 1
      if (left > 0) this.#creating.set(owner, left)
      else this.#creating.delete(owner)
    }
  }

  async #create(
    principal: Principal,
    input: {
      title?: string
      template?: string
      calendarEventId?: string
      meetCode?: string
      tz?: string
      resume?: { space: string; path: string }
    },
    space: { name: string },
  ): Promise<MeetingSession> {
    const tz = input.tz ?? 'UTC'
    assertTimeZone(tz)
    const now = this.#now()
    if (input.resume) {
      if (!input.resume.path.endsWith('.md') || input.resume.path.endsWith('.transcript.md')) {
        throw new HotsauceError('bad_request', `${input.resume.path} is not a meeting note`)
      }
      const note = await this.#opts.git.readFile(space.name, input.resume.path)
      const parsed = parseFrontmatter(note.content)
      const meeting = MeetingFrontmatter.safeParse(parsed.data)
      if (!meeting.success) {
        throw new HotsauceError('bad_request', `${input.resume.path} is not a meeting note`)
      }
      const fm = meeting.data
      if (!isSafeNoteId(fm.id)) {
        throw new HotsauceError('bad_request', 'That meeting note has an invalid id')
      }
      if (this.cleanupRunning(fm.id)) {
        throw new HotsauceError(
          'conflict',
          'This meeting’s transcript is still being tidied up. Try again in a moment.',
        )
      }
      const transcriptPath = safeResumeTranscriptPath(input.resume.path, parsed.data)
      const existing = await readMeetingFile(this.#opts.git, space.name, transcriptPath)
      const existingLines = parseTranscript(existing?.content ?? '')
      const history = await this.#opts.git.log?.(space.name, { path: input.resume.path })
      const capture = history?.findLast((c) => c.message.startsWith('meetings: capture '))
      const original = capture?.author.email ?? this.#sessions.get(fm.id)?.meta.owner
      const timeOffsetMs =
        existingLines.length > 0 ? (maxTranscriptAt(existingLines) + 1) * 1000 : 0
      const templateId = fm.template ?? DEFAULT_TEMPLATE
      const template = await this.#opts.templates
        .getTemplate(principal, templateId)
        .catch(() => this.#opts.templates.getTemplate(principal, DEFAULT_TEMPLATE))
      const attendees = fm.attendees ?? []
      const names = attendees.map((a) => a.replace(/\s*<[^>]*>\s*$/, '').trim()).filter(Boolean)
      const meta: SessionMeta = {
        id: newId(),
        owner: principal.email.toLowerCase(),
        ownerName: principal.name,
        space: space.name,
        title: fm.title,
        template: template.id,
        templateHeadings: template.sections.map((s) => s.heading),
        startedAt: now.toISOString(),
        tz,
        state: 'recording',
        rawNotes: '',
        attendees,
        companies: fm.companies ?? [],
        vocabulary: meetingVocabulary(names, this.#opts.keyterms?.(principal) ?? []),
        resumeTarget: {
          space: space.name,
          path: input.resume.path,
          transcriptPath,
          noteId: fm.id,
          originalRecorder: original?.toLowerCase() === principal.email.toLowerCase(),
          priorDurationMin: fm.duration_min ?? 0,
          timeOffsetMs,
        },
      }
      if (fm.calendar_event_id) meta.calendarEventId = fm.calendar_event_id
      if (fm.calendar_series_id) meta.calendarSeriesId = fm.calendar_series_id
      if (input.meetCode) meta.meetCode = input.meetCode
      await this.#store.create(meta)
      const live = this.#live({
        meta,
        bytes: { me: 0, them: 0 },
        segments: [],
        lastActive: now.getTime(),
      })
      this.#sessions.set(meta.id, live)
      return toSession(live)
    }

    const template = await this.#opts.templates.getTemplate(
      principal,
      input.template ?? DEFAULT_TEMPLATE,
    )
    const event = input.calendarEventId
      ? await this.#event(principal, input.calendarEventId, now)
      : null
    const me = { email: principal.email, name: principal.name }
    const people = event && event.attendees.length > 0 ? event.attendees : [me]
    const meta: SessionMeta = {
      id: newId(),
      owner: principal.email.toLowerCase(),
      ownerName: principal.name,
      space: space.name,
      title:
        oneLine(input.title) ||
        event?.title ||
        `${clockTimeIn(now, tz)} ${template.id === VOICE_NOTE_TEMPLATE ? 'Voice note' : 'Meeting'}`,
      template: template.id,
      templateHeadings: template.sections.map((s) => s.heading),
      startedAt: now.toISOString(),
      tz,
      state: 'recording',
      rawNotes: '',
      attendees: people.map(attendeeLabel),
      companies: externalDomains(
        people.map((p) => p.email),
        this.#opts.internalDomains,
      ),
      vocabulary: meetingVocabulary(
        people.map((p) => p.name),
        this.#opts.keyterms?.(principal) ?? [],
      ),
    }
    if (input.calendarEventId) meta.calendarEventId = input.calendarEventId
    if (event?.seriesId) meta.calendarSeriesId = event.seriesId
    if (input.meetCode) meta.meetCode = input.meetCode
    await this.#store.create(meta)
    const live = this.#live({
      meta,
      bytes: { me: 0, them: 0 },
      segments: [],
      lastActive: now.getTime(),
    })
    this.#sessions.set(meta.id, live)
    return toSession(live)
  }

  /** The session, for its owner only: not_found, or forbidden for anyone else. */
  get(id: string, principal: Principal): MeetingSession {
    return toSession(this.#owned(id, principal))
  }

  /** Session metadata (attendees, companies, calendar link) for its owner only. */
  meta(id: string, principal: Principal): SessionMeta {
    const live = this.#owned(id, principal)
    return {
      ...live.meta,
      attendees: [...live.meta.attendees],
      companies: [...live.meta.companies],
    }
  }

  /** The principal's sessions that aren't saved yet, newest first, so Home can offer them. */
  list(principal: Principal): MeetingSession[] {
    const owner = principal.email.toLowerCase()
    return (
      [...this.#sessions.values()]
        .filter((live) => live.meta.owner === owner && live.meta.state !== 'saved')
        // The map is in creation order; reversed first, sessions started the same millisecond
        // stay newest first through the (stable) sort.
        .reverse()
        .sort((a, b) => Date.parse(b.meta.startedAt) - Date.parse(a.meta.startedAt))
        .map(toSession)
    )
  }

  /** Makes `socket` the session's connection (closing an older one) and starts transcribing. */
  async attachAudio(id: string, socket: AudioSocket): Promise<AudioConnection> {
    const live = this.#require(id)
    this.#assertOpen(live)
    if (live.idleTimer) clearTimeout(live.idleTimer)
    live.idleTimer = null
    // Wait for any in-flight idle-timer flush so we never run two transcribers concurrently.
    await live.transcriberFinishing?.catch(() => {})
    this.#assertOpen(live)
    await this.#ensureTranscriber(live)
    this.#assertOpen(live) // stopped while the transcriber started
    if (live.idleTimer) clearTimeout(live.idleTimer)
    live.idleTimer = null
    const previous = live.socket
    live.socket = socket
    previous?.close(WS_REPLACED, 'replaced by a newer connection')
    return {
      get resumeFrom() {
        return { ...live.bytes }
      },
      audio: (frame) => this.#audio(live, socket, frame),
      detach: () => this.#detach(live, socket),
    }
  }

  async setRawNotes(id: string, text: string): Promise<void> {
    const live = this.#require(id)
    this.#assertOpen(live)
    live.meta.rawNotes = text
    await this.#store.writeMeta(live.meta)
  }

  /**
   * Remembers the member's Keep audio choice, so every way the meeting ends honours it: Stop on
   * this page or another, Save it now, or the server saving an abandoned session.
   */
  async setKeepAudio(id: string, keep: boolean): Promise<MeetingSession> {
    const live = this.#require(id)
    this.#assertOpen(live)
    if (keep && !this.canKeepAudio) {
      throw new HotsauceError('bad_request', 'Keeping audio isn’t set up on this server')
    }
    live.meta.keepAudio = keep
    await this.#store.writeMeta(live.meta)
    return toSession(live)
  }

  /**
   * Renames a meeting that is still open, so the saved note, its file name and its commit carry
   * the new title. A blank title is refused rather than falling back to a made-up one.
   */
  async setTitle(id: string, title: string): Promise<MeetingSession> {
    const live = this.#require(id)
    this.#assertOpen(live)
    if (live.meta.resumeTarget) {
      throw new HotsauceError('bad_request', 'Rename this meeting from its note instead')
    }
    const next = oneLine(title)
    if (!next) throw new HotsauceError('bad_request', 'A meeting needs a title')
    if (next.length > MAX_TITLE_LENGTH) {
      throw new HotsauceError(
        'bad_request',
        `Keep the title to ${MAX_TITLE_LENGTH} characters or fewer`,
      )
    }
    if (next !== live.meta.title) {
      live.meta.title = next
      await this.#store.writeMeta(live.meta)
    }
    return toSession(live)
  }

  async setSpace(
    id: string,
    principal: Principal,
    kind: 'team' | 'personal',
  ): Promise<{ space: string }> {
    const live = this.#require(id)
    this.#assertOpen(live)
    if (live.meta.resumeTarget) {
      throw new HotsauceError('bad_request', 'This resumed recording stays in its existing space')
    }
    if (live.meta.owner !== principal.email.toLowerCase()) {
      throw new HotsauceError('forbidden', 'Only the owner can change where this meeting saves')
    }
    const visible = await this.#opts.spaces.visibleSpaces(principal)
    this.#assertOpen(live)
    const target = visible.find((s) => s.kind === kind)
    if (!target) {
      throw new HotsauceError('not_found', `No ${kind} space is available`)
    }
    live.meta.space = target.name
    await this.#store.writeMeta(live.meta)
    return { space: target.name }
  }

  async pause(id: string): Promise<MeetingSession> {
    const live = this.#require(id)
    this.#assertOpen(live)
    if (live.meta.state === 'recording') await this.#setState(live, 'paused')
    return toSession(live)
  }

  async resume(id: string): Promise<MeetingSession> {
    const live = this.#require(id)
    this.#assertOpen(live)
    if (live.meta.state === 'paused') await this.#setState(live, 'recording')
    return toSession(live)
  }

  /**
   * Flushes the transcriber, writes the three files (ARCHITECTURE §7.4) and commits them to the
   * owner's personal space as `meetings: capture "<title>"`, then drops the audio unless kept.
   * Safe to call again: a stop that failed (the push, say) can be retried, a saved one returns
   * where it was saved.
   *
   * `notes`, when given, replace the raw notes first: the client sends its last words with Stop,
   * so a `notes` frame still queued behind audio can't overtake them (it arrives after the stop
   * began, and is refused like any other change to a stopped session).
   */
  stop(
    id: string,
    opts: {
      keepAudio?: boolean
      notes?: string
      title?: string
      space?: 'team' | 'personal' | undefined
      allowMissingTranscript?: boolean
    } = {},
    principal?: Principal,
  ): Promise<SavedMeeting> {
    const live = this.#require(id)
    if (live.meta.saved) return Promise.resolve(live.meta.saved)
    if (opts.keepAudio && !this.canKeepAudio) {
      return Promise.reject(
        new HotsauceError('bad_request', 'Keeping audio isn’t set up on this server'),
      )
    }
    if (opts.space && live.meta.resumeTarget) {
      return Promise.reject(
        new HotsauceError('bad_request', 'This resumed recording stays in its existing space'),
      )
    }
    if (opts.space && (!principal || !isMemberEmail(principal, live.meta.owner))) {
      return Promise.reject(new HotsauceError('forbidden', 'Only the owner can change the space'))
    }
    if (!live.stopping) {
      // A stop that says is the member's latest choice; it's kept with the session, so a retry
      // after a failed save (Save it now, the idle sweep) still honours it.
      if (opts.keepAudio !== undefined) live.meta.keepAudio = opts.keepAudio
      // The title as last shown on the live page, in case its rename never got through.
      const title = oneLine(opts.title)
      if (
        live.meta.state !== 'stopped' &&
        !live.meta.resumeTarget &&
        title &&
        title.length <= MAX_TITLE_LENGTH
      ) {
        live.meta.title = title
      }
      const keep = live.meta.keepAudio ?? this.#opts.keepAudio
      // Claim Stop before looking up the destination. An earlier setSpace still awaiting
      // its lookup will fail its second open check, even if it completes first.
      const target = opts.space && principal ? { principal, kind: opts.space } : undefined
      const stopping = this.#stop(live, keep, opts.notes, opts.allowMissingTranscript, target)
      live.stopping = stopping.finally(() => {
        live.stopping = null
      })
    }
    return live.stopping
  }

  /** Whether a stop may keep the audio (an AUDIO_STORE is configured), and whether it does by default. */
  get canKeepAudio(): boolean {
    return Boolean(this.#opts.audioStore)
  }

  get keepsAudioByDefault(): boolean {
    return this.canKeepAudio && this.#opts.keepAudio
  }

  /** After-call transcript cleanup (§7.11), then the kept-audio upload it holds back. */
  #startCleanup(live: Live, transcriptPath: string, keep: boolean): boolean {
    const cleanup = this.#opts.cleanup
    if (!cleanup) return false
    const { meta } = live
    const job: CleanupJob = {
      id: meta.id,
      space: meta.space,
      title: meta.title,
      transcriptPath,
      author: { name: meta.ownerName, email: meta.owner },
      vocabulary: meta.vocabulary ?? [],
    }
    if (meta.liveGaps?.length) job.liveGaps = [...meta.liveGaps]
    // The mic's lines as saved, to the millisecond, in case only the call is sent again.
    job.liveMine = dropEchoes(live.segments.filter((s) => s.final)).filter(
      (s) => s.track === 'me' && s.text.trim() !== '',
    )
    if (keep) {
      job.audio = Object.fromEntries(
        TRACKS.map((t) => [t, { file: this.#store.audioPath(meta.id, t), bytes: live.bytes[t] }]),
      )
    }
    const done = cleanup
      .start(job)
      .then(() => {
        if (keep) this.#uploadKeptAudio(meta.id)
      })
      .finally(() => this.#background.delete(done))
    this.#background.add(done)
    return true
  }

  /** Whether a saved meeting's transcript is being cleaned up (speaker naming waits). */
  cleanupRunning(id: string): boolean {
    return this.#opts.cleanup?.running(id) ?? false
  }

  /**
   * Waits for a saved meeting's transcript cleanup, if one is running (Enhance calls this so it
   * reads the cleaned transcript); past `timeoutMs` the cleanup is stopped instead.
   */
  cleanupSettled(id: string, timeoutMs?: number): Promise<void> {
    return this.#opts.cleanup?.settled(id, timeoutMs) ?? Promise.resolve()
  }

  /** Resolves when every kept-audio upload started so far has finished, for tests and shutdown. */
  async settled(): Promise<void> {
    while (this.#background.size > 0) await Promise.allSettled([...this.#background])
  }

  /**
   * Ends audio files and transcribers, for shutdown. Sessions stay on disk for recovery. Uploads
   * in flight get a short while to finish; one cut off starts again at the next startup.
   */
  async close(): Promise<void> {
    // Cleanups stop (the live transcripts stay), so kept audio can upload in the time left.
    this.#opts.cleanup?.abortAll()
    if (this.#sweeper) clearInterval(this.#sweeper)
    this.#sweeper = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const uploads = Promise.race([
      this.settled(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SHUTDOWN_UPLOAD_WAIT_MS)
      }),
    ])
    // Every session's transcriber finishes at once, alongside the upload wait, so a few open
    // meetings fit inside the host's kill timeout.
    const finishing = [...this.#sessions.values()].map(async (live) => {
      // Closing the socket detaches it, which would start the idle timer; clear it after.
      live.socket?.close(1001, 'server shutting down')
      live.socket = null
      if (live.idleTimer) clearTimeout(live.idleTimer)
      live.idleTimer = null
      await this.#finishTranscriber(live)
      await this.#closeAudio(live)
    })
    await Promise.all([uploads, Promise.allSettled(finishing)])
    clearTimeout(timer)
    // The transcribers' last segments are being appended to disk; recovery reads them back.
    while (this.#segmentWrites.size > 0) await Promise.allSettled([...this.#segmentWrites])
  }

  // ── internals ────────────────────────────────────────────────────────

  #live(r: RecoveredSession): Live {
    return {
      meta: r.meta,
      bytes: r.bytes,
      segments: r.segments,
      audio: {},
      transcriber: null,
      transcriberStarting: null,
      socket: null,
      idleSince: r.lastActive,
      idleTimer: null,
      stopping: null,
    }
  }

  #require(id: string): Live {
    const live = this.#sessions.get(id)
    if (!live) throw new HotsauceError('not_found', 'No such meeting session')
    return live
  }

  #owned(id: string, principal: Principal): Live {
    const live = this.#require(id)
    if (!isMemberEmail(principal, live.meta.owner)) {
      throw new HotsauceError('forbidden', 'This meeting session belongs to someone else')
    }
    return live
  }

  #assertOpen(live: Live): void {
    if (live.stopping || live.meta.state === 'stopped' || live.meta.state === 'saved') {
      throw new HotsauceError('conflict', 'This meeting has been stopped')
    }
  }

  async #event(principal: Principal, id: string, at: Date) {
    try {
      return await findEvent(this.#opts.calendar, principal, id, at)
    } catch (err) {
      // An ad-hoc meeting is better than no meeting.
      this.#log(`calendar event ${id} for ${principal.email}: ${err}`)
      return null
    }
  }

  async #ensureTranscriber(live: Live): Promise<void> {
    if (live.transcriber) return
    if (!live.transcriberStarting) {
      live.transcriberStarting = this.#opts.transcriber
        .start({
          sessionId: live.meta.id,
          ...(live.meta.vocabulary?.length ? { vocabulary: live.meta.vocabulary } : {}),
        })
        .then((session) => {
          // A transcriber hears only the audio after it starts; its times count from there.
          const base = { ...live.bytes }
          session.on('segment', (seg) => this.#segment(live, base, seg))
          session.on('error', (err) => live.socket?.send({ type: 'error', message: err.message }))
          session.on('gap', (track) => this.#liveGap(live, track))
          live.transcriber = session
        })
        .catch((err: unknown) => {
          // Audio that arrives without a transcriber is saved but not heard live.
          for (const track of TRACKS) this.#liveGap(live, track)
          throw err
        })
        .finally(() => {
          live.transcriberStarting = null
        })
    }
    await live.transcriberStarting
  }

  /**
   * Records that a track's live transcript may have a hole (in meta.json, so a restart keeps it):
   * the after-call pass then re-transcribes that track rather than keeping its live lines (§7.11).
   */
  #liveGap(live: Live, track: Track): void {
    const gaps = live.meta.liveGaps ?? []
    if (gaps.includes(track)) return
    live.meta.liveGaps = [...gaps, track]
    this.#log(`meeting ${live.meta.id}: live transcription of ${track} has a gap`)
    void this.#store
      .writeMeta(live.meta)
      .catch((err) => this.#log(`meeting ${live.meta.id}: recording a gap failed: ${err}`))
  }

  #segment(live: Live, base: Record<Track, number>, seg: TranscriptSegment): void {
    const segment = { ...seg, at: seg.at + Math.floor(base[seg.track] / PCM_BYTES_PER_MS) }
    if (segment.final) {
      live.segments.push(segment)
      const write = this.#store
        .appendSegment(live.meta.id, segment)
        .catch((err) => this.#log(`meeting ${live.meta.id}: saving a segment failed: ${err}`))
        .finally(() => this.#segmentWrites.delete(write))
      this.#segmentWrites.add(write)
    }
    live.socket?.send({ type: 'segment', segment })
  }

  #audio(live: Live, socket: AudioSocket, frame: Uint8Array): void {
    if (live.socket !== socket) return
    const parsed = parseAudioFrame(frame)
    if ('error' in parsed) {
      socket.send({ type: 'error', message: parsed.error })
      return
    }
    const { track, pcm } = parsed
    // Pausing is the client's recorder's job. Audio that arrives while paused is still kept: it
    // can be what the client recorded before a pause made over HTTP, replayed on reconnect, and
    // counting it keeps `resumeFrom` equal to the client's offsets.
    if (live.meta.state === 'stopped' || live.meta.state === 'saved' || pcm.length === 0) return
    const allowed =
      (this.#now().getTime() - Date.parse(live.meta.startedAt) + AUDIO_SLACK_MS) * PCM_BYTES_PER_MS
    if (live.bytes[track] + pcm.length > allowed) {
      if (!live.overCap) {
        live.overCap = true
        this.#log(`meeting ${live.meta.id}: dropping ${track} audio beyond real time`)
        socket.send({ type: 'error', message: 'More audio arrived than the meeting has run for' })
      }
      return
    }
    this.#audioFile(live, track).write(pcm)
    live.bytes[track] += pcm.length
    live.transcriber?.sendAudio(track, pcm)
  }

  #audioFile(live: Live, track: Track): WriteStream {
    let stream = live.audio[track]
    if (!stream) {
      stream = this.#store.openAudio(live.meta.id, track)
      stream.on('error', (err) => {
        this.#log(`meeting ${live.meta.id}: writing ${track} audio failed: ${err}`)
        live.socket?.send({ type: 'error', message: 'The server could not save audio' })
      })
      live.audio[track] = stream
    }
    return stream
  }

  #detach(live: Live, socket: AudioSocket): void {
    if (live.socket !== socket) return
    live.socket = null
    live.idleSince = this.#now().getTime()
    if (live.meta.state !== 'recording' && live.meta.state !== 'paused') return
    live.idleTimer = setTimeout(() => {
      live.idleTimer = null
      // The audio files reopen on the next frame; skip closing if a new socket attached during flush.
      void this.#finishTranscriber(live).then(() => {
        if (live.socket === null) return this.#closeAudio(live)
      })
    }, this.#opts.detachGraceMs ?? DETACH_GRACE_MS)
    live.idleTimer.unref()
  }

  async #finishTranscriber(live: Live): Promise<void> {
    await live.transcriberStarting?.catch(() => {})
    const transcriber = live.transcriber
    live.transcriber = null
    if (transcriber) {
      const finishing = transcriber.finish()
      live.transcriberFinishing = finishing
      try {
        await finishing
      } finally {
        if (live.transcriberFinishing === finishing) live.transcriberFinishing = null
      }
    } else {
      // Another caller (a detached socket's idle timer) may still be flushing.
      await live.transcriberFinishing?.catch(() => {})
    }
  }

  async #closeAudio(live: Live): Promise<void> {
    const streams = TRACKS.flatMap((t) => (live.audio[t] ? [live.audio[t]] : []))
    live.audio = {}
    await Promise.all(streams.map((s) => new Promise<void>((resolve) => s.end(() => resolve()))))
  }

  async #setState(live: Live, state: SessionState): Promise<void> {
    live.meta.state = state
    await this.#store.writeMeta(live.meta)
    live.socket?.send({ type: 'state', state })
  }

  async #stop(
    live: Live,
    keepAudio: boolean,
    notes: string | undefined,
    allowMissingTranscript?: boolean,
    destination?: { principal: Principal; kind: 'team' | 'personal' },
  ): Promise<SavedMeeting> {
    const { meta } = live
    if (destination) {
      const visible = await this.#opts.spaces.visibleSpaces(destination.principal)
      const target = visible.find((s) => s.kind === destination.kind)
      if (!target) {
        throw new HotsauceError('not_found', `No ${destination.kind} space is available`)
      }
      if (meta.state === 'stopped' && meta.space !== target.name) {
        throw new HotsauceError('conflict', 'A previous save already chose the destination')
      }
      meta.space = target.name
    }
    if (notes !== undefined) meta.rawNotes = notes
    if (meta.state !== 'stopped') await this.#setState(live, 'stopped')
    else await this.#store.writeMeta(meta)
    if (live.idleTimer) clearTimeout(live.idleTimer)
    live.idleTimer = null
    await this.#finishTranscriber(live)
    await this.#closeAudio(live)
    if (!meta.liveFlushed) {
      // The live transcript is complete on disk: a restart from here can trust it (recover()).
      while (this.#segmentWrites.size > 0) await Promise.allSettled([...this.#segmentWrites])
      meta.liveFlushed = true
      await this.#store.writeMeta(meta)
    }

    const audioBytes = Math.max(live.bytes.me, live.bytes.them)
    // A restart can temporarily remove the configured store. A previously accepted
    // Keep audio choice must still queue the PCM until storage comes back.
    const retain = keepAudio && (this.canKeepAudio || meta.keepAudio === true)
    let transcriptMissing = false
    if (meta.resumeTarget && audioBytes > 0 && !live.segments.some((s) => s.text.trim())) {
      if (retain && this.#opts.cleanup) {
        live.segments = await this.#opts.cleanup.recoverTake(
          Object.fromEntries(
            TRACKS.map((t) => [
              t,
              { file: this.#store.audioPath(meta.id, t), bytes: live.bytes[t] },
            ]),
          ),
          meta.vocabulary ?? [],
        )
      }
      transcriptMissing = !live.segments.some((s) => s.text.trim())
      if (transcriptMissing && !retain && !allowMissingTranscript) {
        const choice = this.canKeepAudio
          ? 'Enable Keep audio to recover it, or save just the notes.'
          : 'You can save just the notes.'
        throw new HotsauceError(
          'conflict',
          `No transcript was received for this recording. ${choice}`,
        )
      }
    }
    const input: CaptureInput = {
      id: meta.id,
      title: meta.title,
      templateId: meta.template,
      templateHeadings: meta.templateHeadings,
      startedAt: new Date(meta.startedAt),
      tz: meta.tz,
      audioBytes,
      attendees: meta.attendees,
      companies: meta.companies,
      calendarEventId: meta.calendarEventId,
      calendarSeriesId: meta.calendarSeriesId,
      rawNotes: meta.rawNotes,
      segments: live.segments,
    }
    const { paths, resumed, unchanged } = await this.#saves.run(meta.space, async () => {
      const target = meta.resumeTarget
      if (target) {
        const continued = await retryMeetingWrite(() =>
          this.#continue(live, target, audioBytes, retain),
        )
        if (continued) return { ...continued, resumed: true }
      }
      const { paths } = await saveCapture(
        this.#opts.git,
        meta.space,
        input,
        { name: meta.ownerName, email: meta.owner },
        undefined,
        target?.path,
      )
      return { paths, resumed: false, unchanged: false }
    })
    // Recorded before anything is deleted, so a crash from here on can't lose the transcript, or
    // the audio still to upload.
    meta.saved = {
      space: meta.space,
      path: paths.note,
      transcriptPath: paths.transcript,
      ...(unchanged ? { unchanged: true } : {}),
      ...(transcriptMissing ? { transcriptMissing: true } : {}),
    }
    if (retain) meta.audioPending = true
    try {
      await this.#setState(live, 'saved')
    } catch (err) {
      // A failed session receipt must remain retryable, including its pending upload.
      delete meta.saved
      delete meta.audioPending
      meta.state = 'stopped'
      throw err
    }
    if (retain) this.#pendingAudio.set(meta.id, { meta, retryAt: 0 })
    // Started in the same tick the upload becomes pending, before any other await: no sweep can
    // upload (and delete) the PCM it reads, and no Enhance finds the note without its cleanup.
    // Resumed meetings keep the combined transcript intact instead of overwriting it with cleanup.
    const cleaning = resumed ? false : this.#startCleanup(live, paths.transcript, retain)
    // The transcript and notes are committed; memory keeps only where they went.
    live.segments = []
    meta.rawNotes = ''
    try {
      await this.#opts.afterCommit(meta.space)
    } catch (err) {
      // The files are committed; the poller will index them.
      this.#log(`meeting ${meta.id}: indexing after save failed: ${err}`)
    }
    // Kept audio stays on disk until it's uploaded, then goes.
    await this.#store.cleanUp(meta.id, { keepAudio: retain })
    live.socket?.close(1000, 'saved')
    live.socket = null
    if (retain && !cleaning) {
      // In the background: a long meeting's audio takes a while to upload, and the member is
      // waiting on the note, which is already saved.
      this.#uploadKeptAudio(meta.id)
    }
    return meta.saved
  }

  /**
   * Deletes a saved meeting's files with `run` (one commit), under the same lock as the kept-audio
   * upload's pointer commit, then makes sure no audio of it is kept afterwards: a pending upload
   * is dropped with its PCM, and one under way deletes what it uploaded instead of committing a
   * pointer for a note that's gone. `run` failing (a conflict) changes nothing.
   */
  async deleting<T>(space: string, id: string, run: () => Promise<T>): Promise<T> {
    return this.#saves.run(space, async () => {
      const result = await run()
      // Deleted: its audio and text go to no transcription service or model from here on.
      this.#opts.cleanup?.abort(id)
      for (const [take, { meta }] of this.#pendingAudio) {
        if (meta.space !== space || audioMeetingId(meta) !== id) continue
        if (this.#uploading.has(take)) {
          this.#discarded.add(take)
          continue
        }
        this.#pendingAudio.delete(take)
        await this.#dropAudio(meta).catch((err: unknown) => {
          this.#log(`meeting ${id}: dropping the deleted meeting's audio failed: ${err}`)
        })
      }
      return result
    })
  }

  /** Starts a pending upload unless one is running; a failure is tried again by the sweep. */
  #uploadKeptAudio(id: string): void {
    const pending = this.#pendingAudio.get(id)
    const store = this.#opts.audioStore
    if (!pending || this.#uploading.has(id)) return
    // The cleanup is still reading the PCM; it starts the upload when it's done.
    if (this.#opts.cleanup?.running(id)) return
    if (!store) {
      // AUDIO_STORE was turned off since: keep the PCM, and don't ask again until a restart.
      this.#log(`meeting ${id}: audio waits to be kept, but no audio store is configured`)
      pending.retryAt = Number.POSITIVE_INFINITY
      return
    }
    this.#uploading.add(id)
    const upload = this.#keepAudio(pending.meta, store)
      .then((done) => {
        if (done) this.#pendingAudio.delete(id)
        else pending.retryAt = this.#now().getTime() + AUDIO_RETRY_MS
      })
      .finally(() => {
        this.#uploading.delete(id)
        this.#background.delete(upload)
      })
    this.#background.add(upload)
  }

  /**
   * Uploads each track as WAV to the audio store, commits the pointer file
   * `.hearth/meetings/audio/<id>.yaml` to the owner's space, then deletes the PCM. A failure
   * leaves the PCM in the session directory and answers false, so nothing is lost.
   */
  async #keepAudio(meta: SessionMeta, store: AudioStore): Promise<boolean> {
    try {
      const tracks: Partial<Record<Track, { key: string; bytes: number; seconds: number }>> = {}
      for (const track of TRACKS) {
        const file = this.#store.audioPath(meta.id, track)
        const pcmBytes = await fileSize(file)
        if (pcmBytes === 0) continue
        const key = keptAudioKey(meta.space, meta.id, track)
        const bytes = pcmBytes + WAV_HEADER_BYTES
        await store.put(key, wavStream(file, pcmBytes), bytes, 'audio/wav')
        tracks[track] = { key, bytes, seconds: pcmSeconds(pcmBytes) }
      }
      if (Object.keys(tracks).length === 0) {
        await this.#audioKept(meta)
        return true
      }
      const meetingId = audioMeetingId(meta)
      const pointer = keptAudioPointer({
        id: meta.id,
        ...(meetingId !== meta.id ? { meetingId } : {}),
        note: meta.saved?.path ?? '',
        store: store.kind,
        tracks,
      })
      const discarded = await this.#saves.run(meta.space, async () => {
        // Deleted while uploading (see `deleting`): no pointer, and the audio goes.
        if (this.#discarded.has(meta.id)) return true
        const path = keptAudioPath(meta.id)
        const current = await readMeetingFile(this.#opts.git, meta.space, path)
        // Raw notes follow the id through a rename and are removed with the meeting.
        // Older imported notes may have no raw file, so guard the note itself then.
        const raw = rawNotesPath(meetingId)
        const anchor = await readMeetingFile(this.#opts.git, meta.space, raw)
        let guard = { path: raw, blobOid: anchor?.blobOid ?? '' }
        if (!anchor) {
          if (!meta.saved) return true
          const note = await readMeetingFile(this.#opts.git, meta.space, meta.saved.path)
          if (!note || parseFrontmatter(note.content).data.id !== meetingId) return true
          guard = { path: meta.saved.path, blobOid: note.blobOid }
        }
        const result = await this.#opts.git.commit(meta.space, {
          changes: [{ path, content: pointer }],
          guards: [guard, { path, blobOid: current?.blobOid ?? null }],
          author: { name: meta.ownerName, email: meta.owner },
          message: formatCommitMessage({ app: 'meetings', verb: 'keep audio', title: meta.title }),
        })
        if (result.status === 'conflict') {
          throw new HotsauceError('internal', 'Unexpected conflict while keeping audio')
        }
        return false
      })
      if (discarded) {
        await this.#dropAudio(meta)
        return true
      }
      await this.#audioKept(meta)
      try {
        await this.#opts.afterCommit(meta.space)
      } catch (err) {
        this.#log(`meeting ${meta.id}: indexing after keeping audio failed: ${err}`)
      }
      return true
    } catch (err) {
      if (this.#discarded.has(meta.id)) {
        try {
          await this.#dropAudio(meta)
          return true
        } catch (dropError) {
          this.#log(`meeting ${meta.id}: dropping deleted audio failed: ${dropError}`)
        }
      }
      this.#log(`meeting ${meta.id}: keeping audio failed, the PCM stays on the volume: ${err}`)
      return false
    }
  }

  /** Drop both tracks even when a second PUT failed after the first succeeded. */
  async #dropAudio(meta: SessionMeta): Promise<void> {
    const store = this.#opts.audioStore
    if (store) {
      for (const track of TRACKS) {
        const key = keptAudioKey(meta.space, meta.id, track)
        await store.delete(key).catch((err: unknown) => {
          this.#log(`meeting ${meta.id}: deleting ${track} audio failed: ${err}`)
        })
      }
    }
    await this.#audioKept(meta)
    this.#discarded.delete(meta.id)
  }

  /**
   * The upload is done: delete the PCM, then forget it's pending. In that order, a crash between
   * the two leaves the flag, and the retry at startup finds no PCM and just clears it.
   */
  async #audioKept(meta: SessionMeta): Promise<void> {
    await this.#store.cleanUp(meta.id, { keepAudio: false })
    delete meta.audioPending
    await this.#store.writeMeta(meta)
  }

  /**
   * Append once, against the versions we actually read. The take id lands in the same
   * commit as the transcript and raw notes so a failed push (even followed by a restart)
   * can be retried without adding another copy or incrementing duration twice.
   */
  async #continue(
    { meta, segments }: Live,
    target: NonNullable<SessionMeta['resumeTarget']>,
    audioBytes: number,
    keep: boolean,
  ): Promise<{ paths: CapturePaths; unchanged: boolean } | null> {
    const { git } = this.#opts
    const { space } = meta
    const note = await readMeetingFile(git, space, target.path)
    if (!note) return null
    let data: Record<string, unknown>
    let transcript: string
    try {
      data = parseFrontmatter(note.content).data
      if (data.type !== 'meeting' || data.id !== target.noteId) return null
      transcript = safeResumeTranscriptPath(target.path, data)
    } catch {
      return null
    }
    const paths = { note: target.path, transcript, raw: rawNotesPath(target.noteId) }
    const title = typeof data.title === 'string' ? data.title.trim() || meta.title : meta.title
    const takes = takeIds(data.continued_takes)
    const alreadySaved = takes.includes(meta.id)
    const extraNotes = meta.rawNotes.trim()
    if (!alreadySaved && !audioBytes && !segments.length && !extraNotes) {
      return { paths, unchanged: true }
    }

    const changes: Array<{ path: string; content: string }> = []
    const guards: Array<{ path: string; blobOid: string | null }> = [
      { path: paths.note, blobOid: note.blobOid },
    ]
    const patch: Record<string, unknown> = {}
    if (!alreadySaved) {
      patch.continued_takes = [...takes, meta.id]
      if (audioBytes > 0) {
        const duration =
          typeof data.duration_min === 'number' ? data.duration_min : target.priorDurationMin
        const added = Math.max(1, Math.round(audioBytes / PCM_BYTES_PER_MS / 60_000))
        patch.duration_min = duration + added
      }
      if (!transcriptPathFor(target.path, data)) {
        patch.transcript = transcript.slice(transcript.lastIndexOf('/') + 1)
      }
      const current = await readMeetingFile(git, space, transcript)
      const previous = parseTranscript(current?.content ?? '')
      const offsetMs = Math.max(
        target.timeOffsetMs,
        previous.length > 0 ? (maxTranscriptAt(previous) + 1) * 1000 : 0,
      )
      const appended = appendTranscriptLines(current?.content ?? null, title, segments, offsetMs, {
        previous,
        recorder: target.originalRecorder ? null : meta.ownerName || meta.owner,
      })
      if (appended !== current?.content) {
        changes.push({ path: transcript, content: appended })
        guards.push({ path: transcript, blobOid: current?.blobOid ?? null })
      }
      if (extraNotes) {
        const raw = await readMeetingFile(git, space, paths.raw)
        const content = [raw?.content.trimEnd(), extraNotes].filter(Boolean).join('\n\n')
        changes.push({ path: paths.raw, content })
        guards.push({ path: paths.raw, blobOid: raw?.blobOid ?? null })
      }
    }
    const kept = takeIds(data.kept_takes)
    if (audioBytes > 0 && keep !== kept.includes(meta.id)) {
      patch.kept_takes = keep ? [...kept, meta.id] : kept.filter((id) => id !== meta.id)
    }
    // Rewriting identical bytes is an empty diff but still retries a pending push.
    const content = Object.keys(patch).length ? patchFrontmatter(note.content, patch) : note.content
    changes.unshift({ path: paths.note, content })
    const result = await git.commit(space, {
      changes,
      guards,
      author: { name: meta.ownerName, email: meta.owner },
      message: formatCommitMessage({ app: 'meetings', verb: 'continue', title }),
    })
    if (result.status === 'conflict') {
      throw new HotsauceError('conflict', 'The meeting changed while continuing it')
    }
    return { paths, unchanged: false }
  }
}

function audioMeetingId(meta: SessionMeta): string {
  const target = meta.resumeTarget
  return target && meta.saved?.path === target.path ? target.noteId : meta.id
}

function toSession(live: Live): MeetingSession {
  const { meta } = live
  const session: MeetingSession = {
    id: meta.id,
    owner: meta.owner,
    space: meta.space,
    title: meta.title,
    template: meta.template,
    startedAt: meta.startedAt,
    state: meta.state,
    rawNotes: meta.rawNotes,
    segments: [...live.segments],
  }
  if (meta.calendarEventId) session.calendarEventId = meta.calendarEventId
  if (meta.meetCode) session.meetCode = meta.meetCode
  if (meta.keepAudio !== undefined) session.keepAudio = meta.keepAudio
  if (meta.saved) session.saved = meta.saved
  if (meta.resumeTarget) {
    session.resuming = { space: meta.resumeTarget.space, path: meta.resumeTarget.path }
  }
  return session
}

function oneLine(text: string | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

function isSafeNoteId(id: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(id) && id !== '.' && id !== '..'
}

/**
 * Resolves a continued meeting's transcript path and refuses unsafe frontmatter pointers
 * (e.g. `.hearth/...`, path traversal, or non-`.transcript.md` files).
 */
function safeResumeTranscriptPath(notePath: string, data: Record<string, unknown>): string {
  const named = transcriptPathFor(notePath, data)
  if (named !== null) {
    const segments = named.split('/')
    if (
      !named.endsWith('.transcript.md') ||
      named.startsWith('/') ||
      named === notePath ||
      segments.includes('.hearth') ||
      segments.includes('..') ||
      segments.includes('')
    ) {
      throw new HotsauceError('bad_request', 'That meeting’s transcript path is not valid')
    }
    return named
  }
  return notePath.replace(/\.md$/, '.transcript.md')
}

function maxTranscriptAt(lines: ReadonlyArray<{ at: number }>): number {
  let max = 0
  for (const line of lines) {
    if (line.at > max) max = line.at
  }
  return max
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw err
  }
}

/** Deepgram nova-3 takes at most 100 keyterms. */
const MAX_KEYTERMS = 100

/**
 * The keyterms for one meeting: each attendee's name (and its parts, so "Priya" alone is heard
 * too), then the member's and team's word lists; once each, ignoring case, at most 100.
 */
export function meetingVocabulary(names: Array<string | undefined>, words: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (term: string) => {
    // Attendee names come from other people's calendars: one line of plain text, at most 100.
    const t = term
      .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100)
    const key = t.toLowerCase()
    if (t.length < 2 || seen.has(key) || out.length >= MAX_KEYTERMS) return
    seen.add(key)
    out.push(t)
  }
  for (const name of names) {
    if (!name) continue
    add(name)
    for (const part of name.split(/\s+/)) if (part.length >= 3) add(part)
  }
  for (const word of words) add(word)
  return out
}
