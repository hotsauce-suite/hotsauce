import type { AccountStore, SignInPhotos } from '../account/index.js'
import type { Assistant } from '../assistant/index.js'
import type { Authenticator, Principal } from '../auth/index.js'
import type { BackupService } from '../backup/index.js'
import type { Boards } from '../boards/index.js'
import type { AgentBriefs } from '../brief/index.js'
import type { Briefcasts } from '../briefcast/index.js'
import type { CatchUp } from '../catchup/index.js'
import type { ChatClaude, ChatReader } from '../chat/index.js'
import type { CheckinScheduler, Checkins } from '../checkins/index.js'
import type { Clips } from '../clips/index.js'
import type { Comments } from '../comments/index.js'
import type { Config } from '../config.js'
import type { DeviceKind, Dictation } from '../dictation/index.js'
import type { EmbedWorker } from '../embed/index.js'
import type { Feedback } from '../feedback/index.js'
import type { Files } from '../files/index.js'
import type { ChatRooms, Forms } from '../forms/index.js'
import type { ForYou } from '../foryou/index.js'
import type { HeadFileCache } from '../git/head-file-cache.js'
import type { Author, GitStore } from '../git/index.js'
import type { GoogleDrive } from '../google-drive/index.js'
import type { HostAdapter } from '../hosts/index.js'
import type { Index } from '../index/index.js'
import type { Editions, Links } from '../links/index.js'
import type { KeptAudioRetention } from '../meetings/audio/retention.js'
import type { MeetingServices } from '../meetings/index.js'
import type { Mentions } from '../mentions/index.js'
import type { NeedsYou } from '../needsyou/index.js'
import type { Notes } from '../notes/index.js'
import type { ClientMetadataResolver, OAuthStore } from '../oauth/index.js'
import type { BrandStore } from '../org/brand.js'
import type { BrandFonts } from '../org/brandFonts.js'
import type { OrgStore } from '../org/store.js'
import type { Pages } from '../pages/index.js'
import type { GoogleContacts, People } from '../people/index.js'
import type { MeetingResearch } from '../people/research.js'
import type { Recaps } from '../recap/index.js'
import type { Bookings } from '../scheduling/index.js'
import type { Search } from '../search/index.js'
import type { Send, SendStore } from '../send/index.js'
import type { LinkStore, Shares } from '../shares/index.js'
import type { Sign } from '../sign/index.js'
import type { SlideDrafter } from '../slides/index.js'
import type { SpaceService } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'
import type { Tables } from '../tables/index.js'
import type { TaskServices } from '../tasks/index.js'
import type { Themes } from '../themes/index.js'
import type { Tidy } from '../tidy/index.js'
import type { TokenStore } from '../tokens/index.js'
import type { Updater } from '../updates/index.js'
import type { Usage } from '../usage/index.js'
import type { Waiting } from '../waiting/index.js'
import type { WriteOut } from '../writeout/index.js'

/** Everything the API is built from; tests pass a temp data dir, LocalHost and DevAuth. */
export interface AppDeps {
  config: Config
  git: GitStore
  host: HostAdapter
  index: Index
  /** Search by words and by meaning (docs/PLAN-search-by-meaning.md). */
  search: Search
  /** Embeds passages for search by meaning; null when it is off. */
  embedWorker: EmbedWorker | null
  account: AccountStore
  /** Members' sign-in pictures as default profile photos; absent where sign-in has none. */
  signInPhotos?: SignInPhotos
  auth: Authenticator
  tokens: TokenStore
  oauth: OAuthStore
  clientMetadata: ClientMetadataResolver
  spaces: SpaceService
  syncer: Syncer
  meetings: MeetingServices
  /** Which recordings' kept audio the retention job removed (MEETING_AUDIO_RETENTION_DAYS). */
  keptAudioRetention: Pick<KeptAudioRetention, 'status'>
  dictation: Dictation
  /** Small per-member files (Dictate's modes, breaks, the Today layout…) by indexed HEAD; writes clear them. */
  fileCache: HeadFileCache
  assistant: Assistant
  clips: Clips
  tasks: TaskServices
  /** Each member's own themes (docs/PLAN-ai-themes.md). */
  themes: Themes
  notes: Notes
  files: Files
  /** Read-only Google Drive browser and importer (docs/PLAN-google-drive-import.md). */
  googleDrive: GoogleDrive
  briefs: AgentBriefs
  feedback: Feedback
  /** Draft slides from a doc (docs/PLAN-slides.md). */
  slides: SlideDrafter
  boards: Boards
  research?: MeetingResearch | null
  people: People
  /** Read-only Google Contacts browser for People import (docs/PLAN-google-contacts-import.md). */
  googleContacts: GoogleContacts
  bookings: Bookings
  briefcasts: Briefcasts
  shares: Shares
  /** Who each read-only link is for and when it ends (docs/PLAN-outside-links.md). */
  shareLinks: LinkStore
  pages: Pages
  forms: Forms
  /** Sign: envelopes in Git, the PDFs in Files (docs/PLAN-sign.md). */
  sign: Sign
  /** Send: tracked decks in Git, PDFs in Files, viewer stats in send.sqlite (docs/PLAN-send.md). */
  send: Send
  sendStore: SendStore
  chatRooms: ChatRooms
  /** The copy of the chat rooms read for context (docs/PLAN-chat-context.md). */
  chatReader: ChatReader
  /** Claude in chat: a chat @mention wakes a Claude Code routine (docs/PLAN-chat-claude.md). */
  chatClaude: ChatClaude
  tables: Tables
  links: Links
  /** The Daily Edition in Links (docs/PLAN-daily-edition.md). */
  editions: Editions
  /** Tidy suggestions in Links, Tasks and Files (docs/PLAN-tidy.md). */
  tidy: Tidy
  checkins: Checkins
  checkinScheduler: CheckinScheduler
  /** The conversation under a team item (ARCHITECTURE §27). */
  comments: Comments
  /** What is waiting on each member (ARCHITECTURE §27.5). */
  forYou: ForYou
  /** What waits on each member to act, at the top of Today (docs/PLAN-needs-you.md). */
  needsYou: NeedsYou
  waiting: Waiting
  /** Double-bracket links and who mentions what (docs/PLAN-double-bracket-links.md). */
  mentions: Mentions
  /** Jotted points written out in the member's voice (docs/PLAN-write-it-out.md). */
  writeOut: WriteOut
  /** What changed in a doc since the member last opened it (docs/PLAN-catch-up.md). */
  catchUp: CatchUp
  org: OrgStore
  brand: BrandStore
  /** The brand's fonts as TTF files, for downloaded documents. */
  brandFonts: BrandFonts
  updates: Updater
  /** The admin Usage page's numbers (docs/PLAN-app-usage.md). */
  usage: Usage
  /** Year in review (docs/PLAN-year-in-review.md). */
  recaps: Recaps
  /** Daily backups; null when there's no bucket or BACKUP=off. */
  backups: BackupService | null
  /** Stops gracefully and exits so the process manager starts us with the new settings. */
  restart?: () => void
  /** The network, for the address checks (docs/PLAN-change-address.md). */
  addressFetch: typeof fetch
}

export type AppEnv = {
  Variables: {
    principal: Principal
    /** Set when a Hotsauce Dictate device token authenticated the request: that device's id. */
    deviceId?: string
    /** Which kind of device that was (a Mac, or an iPhone dictating through Shortcuts). */
    deviceKind?: DeviceKind
  }
}

/** Commits made for a member are authored by them; Hotsauce is only the committer. */
export function authorOf(p: Principal): Author {
  return { name: p.name, email: p.email }
}
