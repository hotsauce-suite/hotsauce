// Client for `/api/meetings` (ARCHITECTURE §7.2). The audio socket is in
// apps/meetings/audio/socket.ts.

import type { GranolaMeeting } from '../apps/meetings/granolaExport'
import { carryDeviceMark, copyEpoch } from '../lib/deviceCopy'
import {
  api,
  apiUrl,
  errorText,
  getAuthHeaders,
  HotsauceApiError,
  request,
  requestBlob,
  toApiError,
} from './client'
import type {
  AttachMeetingBody,
  AttachMeetingResult,
  ChatAnswer,
  ChatScope,
  CreateSessionBody,
  EnhanceBody,
  EnhanceResult,
  FolderSuggestion,
  MeetingActionItems,
  MeetingFilters,
  MeetingFolder,
  MeetingSession,
  MeetingSummary,
  MeetingTemplate,
  StopResult,
} from './types'

const BASE = '/api/meetings'
const session = (id: string) => `${BASE}/sessions/${encodeURIComponent(id)}`

/** The list comes straight from index frontmatter, so any key may be missing or null. */
type MeetingRow = Partial<MeetingSummary> & Pick<MeetingSummary, 'space' | 'path'>

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

function toSummary(row: MeetingRow): MeetingSummary {
  return {
    space: row.space,
    path: row.path,
    title: row.title || row.path.slice(row.path.lastIndexOf('/') + 1).replace(/\.md$/i, ''),
    date: typeof row.date === 'string' ? row.date : '',
    duration_min: typeof row.duration_min === 'number' ? row.duration_min : null,
    attendees: strings(row.attendees),
    companies: strings(row.companies),
    template: typeof row.template === 'string' ? row.template : null,
    hasTranscript: row.hasTranscript === true,
    folder: typeof row.folder === 'string' && row.folder ? row.folder : null,
    ...(typeof row.blobOid === 'string' && row.blobOid ? { blobOid: row.blobOid } : {}),
  }
}

export const TRANSCRIBABLE_MEDIA_EXTENSIONS = [
  '.m4a',
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.aac',
  '.webm',
  '.mp4',
  '.mov',
] as const

export const UPLOAD_MAX_BYTES = 500 * 1024 * 1024

/** The server may already have saved the note. Retrying must keep the original upload id. */
export function uncertainUpload(err: unknown): boolean {
  return err instanceof HotsauceApiError && (err.status === 0 || err.status >= 500)
}

export function isTranscribableMediaFilename(name: string): boolean {
  const lower = name.trim().toLowerCase()
  return TRANSCRIBABLE_MEDIA_EXTENSIONS.some(
    (ext) => lower.length > ext.length && lower.endsWith(ext),
  )
}

export function defaultTitleFromFilename(name: string): string {
  const base = name
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return base || 'Uploaded recording'
}

export interface MeetingSettings {
  /** Whether a meeting's audio can be kept (the server has somewhere to put it), and if by default. */
  keepAudio: {
    available: boolean
    byDefault: boolean
    /** Kept audio is deleted this many days after it was recorded; 0 keeps it forever. */
    retentionDays?: number
  }
  /** Whether pre-recorded audio/video upload transcription is available on this server. */
  upload?: { available: boolean }
  /** Whether Live assist is available on this server (Anthropic key configured or dev fake). */
  liveAssist?: { available: boolean }
}

export type AudioTrack = 'me' | 'them'

export type LiveAssistCardKind = 'answer' | 'context'
export type LiveAssistMode = 'auto' | 'answer_last' | 'custom' | 'dig_deeper'

export interface LiveAssistTurn {
  track: 'me' | 'them'
  speaker: string
  text: string
}

export interface LiveAssistSource {
  label: string
  href: string
  kind: 'workspace' | 'web'
}

export interface LiveAssistDetectBody {
  recentTranscript: LiveAssistTurn[]
  coveredTopics: string[]
  singleMic: boolean
}

export interface LiveAssistDetectResult {
  trigger: boolean
  kind?: LiveAssistCardKind
  topic?: string
  prompt?: string
  quote?: string
}

export interface LiveAssistStreamBody {
  mode: LiveAssistMode
  kind?: LiveAssistCardKind
  topic?: string
  prompt?: string
  quote?: string
  previousAnswer?: string
  singleMic?: boolean
  recentTranscript: LiveAssistTurn[]
}

export type LiveAssistStreamEvent =
  | { type: 'meta'; kind: LiveAssistCardKind; topic: string; quote?: string }
  | { type: 'tool'; name: string; label: string }
  | { type: 'text'; delta: string }
  | { type: 'sources'; sources: LiveAssistSource[] }
  | { type: 'done'; costUsd?: number }
  | { type: 'error'; message: string; details?: unknown }

/** What the retention job did, or will do, with a recording's kept audio (the server's record). */
export interface KeptAudioStatus {
  /** Set once the job deleted it, with the retention it was deleted under. */
  removed: { at: string; afterDays: number } | null
  /** When it will be deleted, while the first-run grace period holds it back. */
  removesOn: string | null
}

/** A meeting's kept audio: its tracks (none once removed), and what retention did or will do. */
export interface KeptAudioState extends KeptAudioStatus {
  tracks: AudioTrack[]
}

// Reads of a pointer file still running, by sign-in, space and meeting. Only while they run:
// the next ask (a re-open, or a poll after Stop) reads the file again.
const keptAudioReads = new Map<string, Promise<KeptAudioState>>()

const NO_STATUS: KeptAudioStatus = { removed: null, removesOn: null }

async function readKeptAudio(space: string, id: string): Promise<KeptAudioState> {
  let tracks: AudioTrack[]
  try {
    const { content } = await api.readFile(space, `.hearth/meetings/audio/${id}.yaml`)
    tracks = (['me', 'them'] as const).filter((t) => new RegExp(`^  ${t}:`, 'm').test(content))
  } catch (err) {
    if (err instanceof HotsauceApiError && err.status === 404) return EMPTY_AUDIO
    throw err
  }
  if (tracks.length === 0) return EMPTY_AUDIO
  // Asked only once a note turns out to have kept audio; an older server has no answer.
  const status = await request<KeptAudioStatus>(`${BASE}/audio/status`, {
    query: { space, id },
  }).catch(() => NO_STATUS)
  return status.removed ? { ...status, tracks: [] } : { ...status, tracks }
}

const EMPTY_AUDIO: KeptAudioState = { tracks: [], ...NO_STATUS }

export const meetingsApi = {
  templates: () => request<MeetingTemplate[]>(`${BASE}/templates`),

  settings: () => request<MeetingSettings>(`${BASE}/settings`),

  /** The VAPID key to subscribe with; null when the server sends no reminders. */
  reminderKey: () => request<{ publicKey: string | null }>(`${BASE}/reminders`),

  subscribeReminders: (subscription: PushSubscriptionJSON) =>
    request<void>(`${BASE}/reminders`, { method: 'POST', json: { subscription } }),

  unsubscribeReminders: (endpoint: string) =>
    request<void>(`${BASE}/reminders`, { method: 'DELETE', json: { endpoint } }),
  /** One test notification to each of this member's subscribed browsers. */
  testNotification: () =>
    request<{ sent: number; failed: number }>(`${BASE}/reminders/test`, { method: 'POST' }),

  /**
   * The tracks whose audio was kept for this meeting, from its pointer file; none if not kept.
   * A note's header and its transcript both ask as it opens: they share one read while it runs.
   */
  keptAudio: (space: string, id: string): Promise<AudioTrack[]> =>
    meetingsApi.keptAudioState(space, id).then((s) => s.tracks),

  /** The tracks, and whether the server's retention removed them or will (none once removed). */
  keptAudioState: (space: string, id: string): Promise<KeptAudioState> => {
    const key = `${copyEpoch()}\0${space}\0${id}`
    const pending = keptAudioReads.get(key)
    if (pending) return pending
    const read = readKeptAudio(space, id).finally(() => keptAudioReads.delete(key))
    keptAudioReads.set(key, read)
    return read
  },

  audio: (space: string, id: string, track: AudioTrack) =>
    requestBlob(`${BASE}/audio`, { query: { space, id, track } }),

  /** Open checklist items from the member's meetings, newest meeting first. */
  actionItems: () => request<MeetingActionItems[]>(`${BASE}/action-items`),

  /** Ticks one item; 409 when the line no longer holds it. */
  completeActionItem: (item: { space: string; path: string; line: number; text: string }) =>
    request<{ ok: true }>(`${BASE}/action-items/done`, { method: 'POST', json: item }),

  list: async (filters: MeetingFilters = {}) => {
    const rows = await request<MeetingRow[]>(BASE, { query: { ...filters } })
    // Still marked as the device's answer when it was one (the offline warm-up checks).
    return carryDeviceMark(rows, rows.map(toSummary))
  },

  createSession: (body: CreateSessionBody) =>
    request<MeetingSession>(`${BASE}/sessions`, { method: 'POST', json: body }),

  session: (id: string) => request<MeetingSession>(session(id)),

  /** The caller's sessions that aren't saved yet, newest first. */
  unsavedSessions: () => request<MeetingSession[]>(`${BASE}/sessions`),

  putNotes: (id: string, text: string, opts: { keepalive?: boolean } = {}) =>
    request<void>(`${session(id)}/notes`, {
      method: 'PUT',
      json: { text },
      keepalive: opts.keepalive ?? false,
    }),

  /** Remembers Keep audio for the session, so however the meeting ends, the choice holds. */
  setKeepAudio: (id: string, keep: boolean) =>
    request<MeetingSession>(`${session(id)}/keep-audio`, { method: 'PUT', json: { keep } }),

  /** Renames a meeting that is still recording; the saved note takes the new title. */
  setTitle: (id: string, title: string) =>
    request<MeetingSession>(`${session(id)}/title`, { method: 'PUT', json: { title } }),

  /** Flips where a live recording saves (team or personal space) before stopping. */
  setSessionSpace: (id: string, space: 'team' | 'personal') =>
    request<{ space: string }>(`${session(id)}/space`, { method: 'PUT', json: { space } }),

  pause: (id: string) =>
    request<MeetingSession>(`${session(id)}/pause`, { method: 'POST', json: {} }),

  resume: (id: string) =>
    request<MeetingSession>(`${session(id)}/resume`, { method: 'POST', json: {} }),

  /** `notes`, when given, replaces the session's raw notes before it is saved. */
  stop: (
    id: string,
    opts: {
      keepAudio?: boolean
      notes?: string
      title?: string
      space?: 'team' | 'personal'
      allowMissingTranscript?: boolean
    } = {},
  ) => request<StopResult>(`${session(id)}/stop`, { method: 'POST', json: opts }),

  /** Deletes a meeting note with its transcript, raw notes and kept audio, in one commit. */
  /** Folders (docs/PLAN-meeting-folders.md). */
  folders: () => request<MeetingFolder[]>(`${BASE}/folders`),
  createFolder: (space: string, name: string) =>
    request<MeetingFolder>(`${BASE}/folders`, { method: 'POST', json: { space, name } }),
  renameFolder: (space: string, name: string, to: string) =>
    request<MeetingFolder>(`${BASE}/folders/rename`, {
      method: 'POST',
      json: { space, name, to },
    }),
  removeFolder: (space: string, name: string) =>
    request<{ moved: number }>(`${BASE}/folders/remove`, { method: 'POST', json: { space, name } }),
  /** Files a meeting into a folder of its space (null: out of any); its new path. */
  move: (space: string, path: string, folder: string | null) =>
    request<{ path: string }>(`${BASE}/move`, { method: 'POST', json: { space, path, folder } }),
  suggestions: () => request<FolderSuggestion[]>(`${BASE}/suggestions`),
  dismissSuggestion: (s: FolderSuggestion) =>
    request<void>(`${BASE}/suggestions/dismiss`, { method: 'POST', json: s }),

  deleteNote: (space: string, path: string) =>
    request<{ deleted: string[] }>(`${BASE}/delete`, { method: 'POST', json: { space, path } }),

  enhance: (body: EnhanceBody) =>
    request<EnhanceResult>(`${BASE}/enhance`, { method: 'POST', json: body }),

  /** Links a voice note (or unattached meeting note) to a calendar event. */
  attach: (body: AttachMeetingBody) =>
    request<AttachMeetingResult>(`${BASE}/attach`, { method: 'POST', json: body }),

  /** Names speakers ("Speaker 1" → "Priya Shah") in a meeting's transcript and note, in one commit. */
  nameSpeakers: (
    space: string,
    path: string,
    names: Record<string, string>,
    transcriptBlobOid?: string,
  ) =>
    request<{ transcriptPath: string; renamed: Record<string, string> }>(`${BASE}/speakers`, {
      method: 'POST',
      json: { space, path, names, ...(transcriptBlobOid ? { transcriptBlobOid } : {}) },
    }),

  /** Past meetings from Granola's export, into the personal space (ARCHITECTURE §7.12). */
  importGranola: (meetings: GranolaMeeting[], tz: string) =>
    request<{ imported: number; skipped: number; space: string }>(`${BASE}/import/granola`, {
      method: 'POST',
      json: { meetings, tz },
    }),

  /** Uploads a pre-recorded audio/video file, transcribes with speaker labels, and generates notes. */
  uploadAudio: (
    file: File,
    opts: { title?: string; space?: 'personal' | 'team'; template?: string; tz?: string } = {},
  ) => {
    const form = new FormData()
    form.set('file', file)
    if (opts.title?.trim()) form.set('title', opts.title.trim())
    if (opts.space) form.set('space', opts.space)
    if (opts.template) form.set('template', opts.template)
    if (opts.tz) form.set('tz', opts.tz)
    return request<{
      id: string
      space: string
      path: string
      transcriptPath: string
      enhanced: boolean
    }>(`${BASE}/upload`, { method: 'POST', form })
  },

  /** Starts a chunked upload of a pre-recorded audio/video file (docs/PLAN-meeting-upload-recording.md). */
  startUpload: (
    body: {
      filename: string
      size: number
      space?: string
      title?: string
      template?: string
      keepAudio?: boolean
      tz?: string
    },
    signal?: AbortSignal,
  ) =>
    request<{ id: string; chunkSize: number }>(`${BASE}/uploads`, {
      method: 'POST',
      json: body,
      signal,
    }),

  /** Uploads one 0-based sequential chunk of a pre-recorded file. */
  uploadChunk: (id: string, index: number, chunk: Blob, signal?: AbortSignal) =>
    request<void>(`${BASE}/uploads/${encodeURIComponent(id)}/chunk`, {
      method: 'PUT',
      query: { index },
      body: chunk,
      contentType: 'application/octet-stream',
      signal,
    }),

  /** Finishes an uploaded recording: extracts audio, transcribes with diarization, and creates the note. */
  completeUpload: (id: string, signal?: AbortSignal) =>
    request<StopResult>(`${BASE}/uploads/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      json: {},
      signal,
    }),

  /** Aborts an in-flight upload and cleans up its temporary bytes on disk. */
  abortUpload: (id: string) =>
    request<void>(`${BASE}/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** Transcribes an existing audio/video file from Files into a new meeting note (leaving the file untouched). */
  transcribeFile: (body: { space: string; id: string; tz?: string }, signal?: AbortSignal) =>
    request<StopResult>(`${BASE}/transcribe-file`, { method: 'POST', json: body, signal }),

  chat: (question: string, scope: ChatScope) =>
    request<ChatAnswer>(`${BASE}/chat`, { method: 'POST', json: { question, scope } }),

  /** Checks recent live transcript turns for a question or topic worth surfacing. */
  assistDetect: (id: string, body: LiveAssistDetectBody, signal?: AbortSignal) =>
    request<LiveAssistDetectResult>(`${session(id)}/assist/detect`, {
      method: 'POST',
      json: body,
      ...(signal ? { signal } : {}),
    }),

  /** Streams a Live assist card (workspace + live web search) over SSE. */
  assistStream: async (
    id: string,
    body: LiveAssistStreamBody,
    onEvent: (event: LiveAssistStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> => {
    let res: Response
    try {
      res = await fetch(apiUrl(`${session(id)}/assist/stream`), {
        method: 'POST',
        headers: { ...(await getAuthHeaders()), 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      })
    } catch (err) {
      if (signal?.aborted) return
      throw new HotsauceApiError('network', 'Could not reach the server', 0, err)
    }
    if (!res.ok || !res.body) throw await toApiError(res)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    let finished = false
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += value
        let end = buffer.indexOf('\n\n')
        while (end !== -1) {
          const event = parseAssistEvent(buffer.slice(0, end))
          buffer = buffer.slice(end + 2)
          if (event) {
            if (event.type === 'done' || event.type === 'error') finished = true
            onEvent(
              event.type === 'error'
                ? { ...event, message: errorText(event.message, event.details) }
                : event,
            )
          }
          end = buffer.indexOf('\n\n')
        }
      }
    } catch (err) {
      if (signal?.aborted) return
      throw err
    }
    if (!finished && !signal?.aborted) {
      throw new HotsauceApiError('network', 'Live assist was cut off. Try again.', 0)
    }
  },
}

function parseAssistEvent(block: string): LiveAssistStreamEvent | null {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n')
  if (!data) return null
  try {
    return JSON.parse(data) as LiveAssistStreamEvent
  } catch {
    return null
  }
}
