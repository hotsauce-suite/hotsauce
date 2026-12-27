// Hand-written mirror of ARCHITECTURE §3.2 and §3.8. Keep in step with the server's AppType.

export type AuthMode = 'dev' | 'clerk' | 'setup'

export interface Health {
  ok: boolean
  authMode: AuthMode
  /** This instance's own address (its origin). */
  publicUrl?: string
  /** A fresh instance: only the setup wizard works until it's finished. */
  setupRequired?: boolean
  /** Which edition the server runs: full suite or standalone Voice (Meetings + Dictate). */
  edition?: 'full' | 'voice'
  productName?: string
  orgName?: string
  clerkPublishableKey?: string | null
  chatUrl?: string | null
  signInDomain?: string | null
  /** Invited people outside the domains can sign in with an emailed code. */
  emailCodeSignIn?: boolean
  features?: {
    ai: boolean
    transcription: boolean
    email?: boolean
    /** A chat room is read for context, so ⌘K searches chat too. */
    chatSearch?: boolean
  }
  /** The Hotsauce release this server runs. */
  version?: string
  /** Added by the root loader from /api/org/brand. */
  brand?: PublicBrand | null
  /** Added by the root loader: the server didn't answer, so this is the copy kept on the device
   * from the last start, and the app runs offline as the last signed-in member (lib/offlineStart). */
  offlineStart?: boolean
}

/** The organization's brand kit, as GET /api/org/brand serves it (ARCHITECTURE §11.3). */
export interface PublicBrand {
  productName: string
  orgName: string
  primary: string
  accent: string
  neutral: 'warm' | 'cool' | 'gray'
  fonts: { choice: string; label: string; display: string; ui: string }
  defaultTheme: 'system' | 'light' | 'dark'
  logoUrl: string | null
  markUrl: string | null
  voice: string
  updatedAt: string | null
}

export interface Principal {
  userId: string
  /** The address their things are filed under; for showing, use `shownEmail` (lib/myEmails). */
  email: string
  /** The newest address their sign-in confirms; absent means `email`. */
  shownEmail?: string
  /** Every address that is them; absent means `email` alone. */
  emails?: readonly string[]
  name: string
  handle: string
  isAdmin: boolean
}

export interface Space {
  name: string
  kind: 'team' | 'personal'
  label: string
}

export interface Me {
  principal: Principal
  /** Where their profile photo is served, or null without one (absent when started offline). */
  photo?: string | null
  spaces: Space[]
  /** deviceCopies: whether this device may keep a copy for offline (docs/PLAN-offline.md, B10). */
  settings: {
    idleCommitMs: number
    deviceCopies?: boolean
    seasonal?: 'auto' | 'still' | 'off' | null
    recapBannerDismissedYears?: number[]
  }
}

export interface Entry {
  path: string
  type: 'file' | 'dir'
  size?: number
  oid?: string
}

export interface FileContent {
  content: string
  blobOid: string
}

export interface Author {
  name: string
  email: string
}

export interface Commit {
  oid: string
  author: Author
  date: string
  message: string
  label?: string
  /** The AI tool (or token) behind an agent's change, as the server parsed it: "Cursor". */
  via?: string
}

// `committed` carries `content` when the server changed the text it was sent (it adds a
// frontmatter `id` on save); adopt it exactly like `merged` content.
export type CommitResult =
  | { status: 'committed'; oid: string; blobOid: string; content?: string }
  | { status: 'merged'; oid: string; blobOid: string; content: string }
  | {
      status: 'conflict'
      conflictRef: string
      theirs: { blobOid: string; content: string }
      ours: { content: string }
    }

export interface PutFileBody {
  path: string
  content: string
  baseBlobOid?: string
  /** Refuse (409) rather than replace a file already at `path`: a new doc's first save. */
  createOnly?: boolean
  message?: string
  label?: string
}

/** Where `api.createFiles` put each file, in order, or why it couldn't save it. */
export type CreatedFile = { path: string } | { error: string }

export interface ConflictSummary {
  ref: string
  path: string
  createdAt: string
}

export interface ConflictDetail {
  path: string
  ours: { content: string }
  /** What main has now; null when the file is gone from main. */
  theirs: { content: string; blobOid: string } | null
}

export interface SearchResult {
  space: string
  path: string
  title: string
  /** Matched terms are wrapped in \u0002 … \u0003. */
  snippet: string
  score: number
  /**
   * `words`: it has the words searched for. `meaning`: it is about the same thing in other words
   * (docs/PLAN-search-by-meaning.md); these come after the word matches and mark no terms.
   */
  match?: 'words' | 'meaning'
}

/** A chat message from a room read for context (docs/PLAN-chat-context.md). */
export interface ChatSearchHit {
  room: string
  id: string
  author: string
  createdAt: string
  /** Matched terms are wrapped in \u0002 … \u0003. */
  snippet: string
  /** The message in the chat, or empty when the chat gave no link. */
  url: string
}

export interface RecentItem {
  space: string
  path: string
  openedAt: string
  title: string | null
  /** The file's blob id as the server indexed it; null when it isn't indexed, absent from older servers. */
  blobOid?: string | null
}

export interface StarItem {
  space: string
  path: string
  title: string | null
  /** The file's blob id as the server indexed it; null when it isn't indexed, absent from older servers. */
  blobOid?: string | null
}

export type ServerEvent =
  | {
      type: 'changed'
      space: string
      headOid: string
      paths: string[]
      /** Git status letter per path (`A`, `M`, `D`, `T`); older servers and full reindexes omit it. */
      kinds?: Record<string, string>
    }
  | { type: 'conflict'; space: string; path: string; ref: string }
  /** A new Mac app build is on the server (docs/PLAN-mac-update-push.md). */
  | { type: 'mac-app'; version: string; build: string }

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown }
}

// ---------------------------------------------------------------------------------------------
// Hotsauce Meetings: hand-written mirror of ARCHITECTURE §7.1–7.3.

export type Track = 'me' | 'them'

export interface TranscriptSegment {
  track: Track
  speaker: string
  /** Milliseconds from the session start. */
  at: number
  durationMs: number
  text: string
  /** A partial (`false`) replaces the previous partial on the same track. */
  final: boolean
}

export type MeetingState = 'recording' | 'paused' | 'stopped' | 'saved'

export interface MeetingSession {
  id: string
  /** The owner's email. */
  owner: string
  space: string
  title: string
  template: string
  calendarEventId?: string
  /** The Google Meet call it records ("abc-defg-hij"), when known. */
  meetCode?: string
  startedAt: string
  state: MeetingState
  /** The member's Keep audio choice, once made; otherwise Stop uses the server's default. */
  keepAudio?: boolean
  rawNotes: string
  segments: TranscriptSegment[]
  /** Existing meeting note being continued (docs/PLAN-meeting-continue-recording.md). */
  resuming?: { space: string; path: string }
}

export interface CreateSessionBody {
  title?: string
  template?: string
  calendarEventId?: string
  /** The Google Meet call it records, so resuming capture later finds that tab. */
  meetCode?: string
  /** The owner's IANA time zone; the note's date and file name use it (ARCHITECTURE §7.4). */
  tz?: string
  /** Continue recording onto an existing finished meeting note. */
  resume?: { space: string; path: string }
  /** Optional target space kind (Voice edition defaults scheduled calls to team, ad-hoc to personal). */
  space?: 'team' | 'personal'
}

export interface StopResult {
  space: string
  path: string
  transcriptPath: string
  unchanged?: boolean
  /** The note was saved, but storage of the requested audio failed. */
  audioFailed?: boolean
  /** The new recording was kept without a transcript. */
  transcriptMissing?: boolean
}

export interface CalendarAttendee {
  email: string
  name?: string
}

export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string
  attendees: CalendarAttendee[]
  description?: string
  meetLink?: string
  /** The Google series (`recurringEventId`) this occurrence belongs to. */
  seriesId?: string
  /** The Google calendar it came from. */
  calendarId?: string
}

/** `GET /api/calendar/status`, `POST /api/calendar/refresh` (ARCHITECTURE §7.8). */
export interface CalendarStatus {
  lastSyncedAt: string | null
  /** The last sync's failure, null after a success. */
  error: string | null
}

/** `GET /api/calendar/match?meet=`: the event a Meet call belongs to. */
export interface CalendarMatch {
  event: CalendarEvent | null
  by: 'meet' | 'now' | null
}

/** A past calendar meeting, with the note taken for it if there is one. */
export interface CoverageItem {
  event: CalendarEvent
  note: { space: string; path: string; title: string } | null
}

/** A note's place, title and date, as People gives it. */
export interface MeetingRef {
  space: string
  path: string
  title: string
  date: string
}

/** Prep for one upcoming event (docs/PLAN-meeting-prep.md), from what the member can read. */
export interface GuestBrief {
  facts: Array<{ text: string; sources: Array<{ title: string; url: string }> }>
  strategy: { goal: string; questions: string[]; close: string } | null
  checkedAt: string
}
export interface MeetingPrep {
  automatic?: boolean
  event: { id: string; title: string; start: string }
  meetings: Array<MeetingRef & { decisions: string[]; line: string; sameSeries: boolean }>
  tasks: Array<{
    space: string
    id: string
    title: string
    assignee: string | null
    due: string | null
    mine: boolean
  }>
  actionItems: Array<{ space: string; path: string; title: string; text: string }>
  docs: Array<{ space: string; path: string; title: string }>
  guests: Array<{
    linkedIn?: { profile: string } | { search: string } | null
    email: string
    name: string | null
    company: string | null
    meetings: number
    last: MeetingRef | null
    about: string
  }>
  /** The prep in one line; empty when there's nothing to say. */
  line: string
}

/** One of the member's Google calendars; primary is always synced. */
export interface CalendarChoice {
  personal?: boolean
  /** A teammate's calendar: only meetings the member is invited to are taken, so no "All meetings". */
  colleague?: boolean
  id: string
  name: string
  primary: boolean
  selected: boolean
  color?: string
  /** Why Google won't let the member read it, in words they can act on. */
  problem?: string
  /** Chosen, but Google no longer lists it for the member. */
  missing?: boolean
  /** Shared as "See only free/busy": can't be chosen. */
  freeBusyOnly?: boolean
  /** Upcoming meetings on an invited-only calendar the member isn't part of. */
  hidden?: number
}

export interface CalendarChoices {
  calendars: CalendarChoice[]
  /** The Google account whose calendar list this is. */
  account?: string
}

export interface MeetingTemplate {
  id: string
  name: string
  description: string
  source: 'builtin' | 'team' | 'personal'
}

/** A row of `GET /api/meetings`, with absent frontmatter keys normalized by the client. */
export interface MeetingSummary {
  space: string
  path: string
  title: string
  date: string
  duration_min: number | null
  /** As written in frontmatter: `Name <email>`. */
  attendees: string[]
  companies: string[]
  template: string | null
  hasTranscript: boolean
  /** The folder it's filed in, or null (docs/PLAN-meeting-folders.md). */
  folder: string | null
  /** The note's blob id as the server indexed it; absent from older servers and the demo. */
  blobOid?: string
}

/** A folder in Meetings: `meetings/<name>/` in one space. */
export interface MeetingFolder {
  space: string
  name: string
  count: number
}

/** "Add to <folder>" for an unfiled meeting, from where alike meetings were filed. */
export interface FolderSuggestion {
  space: string
  path: string
  folder: string
}

export interface MeetingFilters {
  space?: string
  from?: string
  to?: string
  person?: string
  company?: string
  folder?: string
}

export interface EnhanceBody {
  space: string
  path: string
  template?: string
  /** Re-enhance even though the note was edited since the last enhance. */
  force?: boolean
}

export interface EnhanceResult {
  path: string
  aiRanges: Array<[number, number]>
  usage: { input: number; output: number }
}

export interface AttachMeetingBody {
  space: string
  path: string
  eventId: string
  /** Event start ISO timestamp so events on other days can be found. */
  at?: string
  template?: string
}

export interface AttachMeetingResult {
  path: string
  title: string
  template: string
  date: string
  calendarEventId: string
  calendarSeriesId?: string
  attendees: string[]
  companies: string[]
}

export interface ChatScope {
  space?: string
  meetingPath?: string
  folder?: string
  person?: string
  company?: string
}

export interface ChatCitation {
  space: string
  path: string
  /** 1-based line in the cited file. */
  line: number
  text: string
}

export interface ChatAnswer {
  answer: string
  citations: ChatCitation[]
}

/** Text frames the server sends on `/ws/meetings/:id`. */
export type MeetingServerMessage =
  | { type: 'synced'; resumeFrom: Record<Track, number> }
  | { type: 'ready'; sessionId: string; resumeFrom: Record<Track, number> }
  | { type: 'segment'; segment: TranscriptSegment }
  | { type: 'state'; state: MeetingState }
  | { type: 'error'; message: string }

/** Text frames the client sends after auth; audio goes as binary frames. */
export type MeetingClientMessage =
  | { type: 'sync' }
  | { type: 'notes'; text: string }
  | { type: 'pause' }
  | { type: 'resume' }

/** `GET /api/meetings/action-items`: a meeting note's open `- [ ]` lines, with their file line. */
export interface MeetingActionItems {
  space: string
  path: string
  title: string
  date: string
  items: Array<{ line: number; text: string }>
}
