import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Anthropic from '@anthropic-ai/sdk'
import { createClerkClient } from '@clerk/backend'
import {
  initialSpaceFiles,
  LinkNames,
  nameSpaceInLinks,
  rewriteLinksForMove,
  rewriteWikiPaths,
} from '@hotsauce/format'
import dotenv from 'dotenv'
import { AccountStore, accountPath, type PhotoFetch, SignInPhotos } from './account/index.js'
import {
  AnthropicAssistantModel,
  Assistant,
  type AssistantModel,
  type AssistantSettings,
  AssistantStore,
  DEFAULT_ASSISTANT_MODEL,
  FakeAssistantModel,
  UnconfiguredAssistantModel,
} from './assistant/index.js'
import {
  type Authenticator,
  createAuthenticator,
  IdentityLedger,
  instanceOf,
  type Principal,
  useAddressBook,
} from './auth/index.js'
import { createBackups } from './backup/index.js'
import { BoardRooms, Boards } from './boards/index.js'
import { AgentBriefs, BriefMembers } from './brief/index.js'
import {
  BriefcastState,
  Briefcasts,
  FakeSpeaker,
  OpenAISpeaker,
  type Speaker,
  UnconfiguredSpeaker,
} from './briefcast/index.js'
import { CatchUp } from './catchup/index.js'
import { ChatClaude, ChatReader, ChatStore, chatInvolving } from './chat/index.js'
import { CheckinMembers, CheckinScheduler, Checkins } from './checkins/index.js'
import { isClaudeLimit } from './claude-errors.js'
import {
  ClipStore,
  Clips,
  type ClipTranscriber,
  DeepgramClipTranscriber,
  FakeClipTranscriber,
} from './clips/index.js'
import { Comments } from './comments/index.js'
import type { Config } from './config.js'
import { readWritingStyle } from './dictation/history.js'
import {
  authenticateDevice,
  DEEPGRAM_DICTATION_MODEL,
  DeepgramDictationTranscriber,
  Dictation,
  DictationSocketServer,
  DictationStore,
  type DictationTranscriber,
  FakeDictationTranscriber,
  teamChatNames,
} from './dictation/index.js'
import { readDictationModes } from './dictation/modes.js'
import { createEmbedder, type Embedder, EmbedWorker } from './embed/index.js'
import {
  Clarifier,
  DuplicateFinder,
  Feedback,
  type FeedbackTracker,
  GitHubTracker,
  MemoryTracker,
} from './feedback/index.js'
import { Files } from './files/index.js'
import { ChatRooms, Forms } from './forms/index.js'
import { ForYou } from './foryou/index.js'
import { HeadFileCache } from './git/head-file-cache.js'
import { GitStore } from './git/index.js'
import { FakeGoogleDrive, GOOGLE_DRIVE_SCOPE, GoogleDrive } from './google-drive/index.js'
import { createHostAdapter } from './hosts/index.js'
import { Index, Indexer, indexPath } from './index/index.js'
import {
  Editions,
  fakePageFetcher,
  Links,
  liveFetcher,
  type PageFetcher,
  ReadingStore,
} from './links/index.js'
import { type Mailer, mailerFor } from './mail/index.js'
import { KeptAudioRetention } from './meetings/audio/retention.js'
import {
  DeepgramRetranscriber,
  FakeRetranscriber,
  type MeetingRetranscriber,
  SilenceTrimmingRetranscriber,
  TranscriptCleanup,
} from './meetings/cleanup/index.js'
import {
  AnthropicLLM,
  type AudioStore,
  CachedCalendar,
  CalendarCache,
  type CalendarSource,
  CalendarSync,
  clerkGoogleGrant,
  createAudioStore,
  DeepgramTranscriber,
  Enhancer,
  FakeGoogle,
  FakeLLM,
  FakeTranscriber,
  fakeGoogleToken,
  GoogleCalendarHttp,
  type GoogleGrantSource,
  type LLM,
  MeetingChat,
  type MeetingServices,
  MeetingSessions,
  MeetingSocketServer,
  MeetingTemplates,
  MeetingUploads,
  type Transcriber,
} from './meetings/index.js'
import { AppleSender } from './meetings/reminders/apple.js'
import {
  FakePushSender,
  MacAwareSender,
  MacNotices,
  MeetingReminders,
  type PushSender,
  ReminderStore,
  WebPushSender,
} from './meetings/reminders/index.js'
import { Mentions } from './mentions/index.js'
import { NeedsYou } from './needsyou/index.js'
import { Notes } from './notes/index.js'
import { ClientMetadataResolver, OAuthStore } from './oauth/index.js'
import { BrandStore } from './org/brand.js'
import { BrandFonts } from './org/brandFonts.js'
import { OrgStore } from './org/store.js'
import {
  UnconfiguredClipTranscriber,
  UnconfiguredDictationTranscriber,
  UnconfiguredLLM,
  UnconfiguredTranscriber,
} from './org/unconfigured.js'
import { Pages } from './pages/index.js'
import {
  FakeGoogleContacts,
  GOOGLE_CONTACTS_SCOPE,
  GoogleContacts,
  People,
} from './people/index.js'
import { MeetingResearch } from './people/research.js'
import { Recaps } from './recap/index.js'
import {
  Bookings,
  FakeRobotCheck,
  GoogleBookingHttp,
  type RobotCheck,
  Turnstile,
} from './scheduling/index.js'
import { Search } from './search/index.js'
import { Send, SendStore } from './send/index.js'
import { assertOwnShare, LinkStore, Shares } from './shares/index.js'
import { Sign } from './sign/index.js'
import { SlideDrafter } from './slides/index.js'
import { SpaceService, TEAM_SPACE } from './spaces/index.js'
import { masterKeyOptions } from './state/key-sealing.js'
import { ensureSealKey } from './state/seal-key.js'
import type { ObjectStore } from './storage/s3.js'
import { Broadcaster, Syncer } from './sync/index.js'
import { Tables } from './tables/index.js'
import { Ramble, TaskReminders, type TaskServices, Tasks, TodoistImport } from './tasks/index.js'
import { Themes } from './themes/index.js'
import { Tidy } from './tidy/index.js'
import { TokenAuth, TokenStore } from './tokens/index.js'
import {
  type FlyApi,
  fetchImageDigest,
  fetchLatestRelease,
  flyApi,
  RELEASE_IMAGE,
  type Release,
  readVersion,
  Updater,
  UpdateStore,
} from './updates/index.js'
import { Usage } from './usage/index.js'
import { Waiting } from './waiting/index.js'
import { WriteOut } from './writeout/index.js'

// Same depth from src/ and dist/: apps/server/{src,dist}/services.{ts,js} → the repo root.
const ENV_FILE = fileURLToPath(new URL('../../../.env.local', import.meta.url))

/** Loads the repo-root `.env.local` when there is one (local dev). Variables already set win. */
export function loadEnvFile(): void {
  if (existsSync(ENV_FILE)) dotenv.config({ path: ENV_FILE, quiet: true })
}

export type Services = ReturnType<typeof createServices>

/** Stand-ins for the paid services, for tests; config picks the real ones otherwise. */
export interface ServiceOverrides {
  /** Fetches a member's sign-in picture; tests pass their own bytes. */
  photoFetch?: PhotoFetch
  transcriber?: Transcriber
  llm?: LLM
  /** The built-in assistant's model (docs/PLAN-assistant.md); tests script it. */
  assistantModel?: AssistantModel
  calendar?: CalendarSource
  /** null turns kept audio off. */
  audioStore?: AudioStore | null
  /** Where backups go; null turns them off (docs/PLAN-backups-storage.md). */
  backupStore?: ObjectStore | null
  /** Briefcast's voice; tests pass a FakeSpeaker to see what was read. */
  speaker?: Speaker
  /** The Daily Edition's clock, so tests can step through mornings. */
  editionNow?: () => Date
  /** Tidy's clock, so tests can age links and tasks. */
  tidyNow?: () => Date
  /** Agent briefs' clock, so tests can pin the lookback window. */
  briefNow?: () => Date
  /** Briefcast's clock, so tests can step through mornings. */
  briefcastNow?: () => Date
  /** The clock Check-ins and its scheduler read; tests pin it. */
  checkinsNow?: () => Date
  /** The clock For you reads (Later's 9 AM), so a test can move time on. */
  forYouNow?: () => Date
  /** Stands in for Web Push; reminders run with it even without VAPID keys. */
  pushSender?: PushSender
  dictationTranscriber?: DictationTranscriber
  clipTranscriber?: ClipTranscriber
  /** Re-transcribes kept meeting audio after the call; null turns that off (§7.11). */
  retranscriber?: MeetingRetranscriber | null
  /** Booking links' robot check; null is a server that can't take bookings (§19). */
  robotCheck?: RobotCheck | null
  /** Sign's email (docs/PLAN-sign.md R12); a fake in tests. */
  mailer?: Mailer
  /** Saved links' page fetcher (§23.2); tests pass their own pages. */
  linkFetch?: PageFetcher
  /** Hotsauce Forms' chat posts (§21.5); tests pass a fake. */
  chatFetch?: typeof fetch
  /** Where Claude in chat starts routines; tests point it at the fake chat. */
  chatClaudeFireBase?: string
  /** Free bytes on the data volume, for Clips' disk check. */
  diskFreeBytes?: () => Promise<number>
  /** The clock Files reads for files that delete themselves; tests pin it. */
  filesNow?: () => Date
  /** The clock the kept-audio retention job reads; tests pin it. */
  keptAudioNow?: () => Date
  /** The updater's view of the newest release and of Fly (docs/PLAN-releases-and-updates.md). */
  latestRelease?: () => Promise<Release | null>
  imageDigest?: (version: string) => Promise<string>
  fly?: FlyApi | null
  flyEnv?: { app?: string; region?: string; imageRef?: string }
  version?: string
  /** Stands in for Google Fonts when the brand's fonts are fetched for a download. */
  fontFetch?: typeof fetch
  /** Stands in for the network in the Todoist import. */
  todoistFetch?: typeof fetch
  /** Stands in for the network in the address checks (docs/PLAN-change-address.md). */
  addressFetch?: typeof fetch
  /** The organization store, when the caller already opened one (main.ts). */
  org?: OrgStore
  /** Where feedback is filed; null turns Send feedback off. */
  feedbackTracker?: FeedbackTracker | null
  /** Search by meaning's model; null turns it off whatever SEMANTIC_SEARCH says. */
  embedder?: Embedder | null
}

/** The real services, wired from config. Shared by the server and the CLI. */
export function createServices(config: Config, overrides: ServiceOverrides = {}) {
  const committer = { name: config.HOTSAUCE_COMMITTER_NAME, email: config.HOTSAUCE_COMMITTER_EMAIL }
  const linksAcross = (markdown: string, from: string): string =>
    markdown.includes('[[')
      ? nameSpaceInLinks(markdown, from, new LinkNames(index.linkables(from)))
      : markdown
  const git = new GitStore({
    dataDir: config.DATA_DIR,
    committer,
    rewriteLinks: (markdown, from, to, folder, space) =>
      rewriteWikiPaths(
        rewriteLinksForMove(markdown, from, to, folder),
        folder ?? { from, to },
        space,
      ),
    rewriteLinksAcross: linksAcross,
    guardMarkdown: assertOwnShare,
  })
  const host = createHostAdapter(config)
  // Search by meaning (docs/PLAN-search-by-meaning.md): the model, the passages it embeds, and the
  // background job that embeds them.
  const embedder =
    overrides.embedder !== undefined
      ? overrides.embedder
      : config.SEMANTIC_SEARCH === 'on'
        ? createEmbedder(config)
        : null
  const index = new Index(indexPath(config.DATA_DIR), { passages: embedder !== null })
  const search = new Search(index, embedder)
  const embedWorker = embedder ? new EmbedWorker(index, embedder) : null
  // Recents, stars and rail pins: their own backed-up file, brought over from
  // the index's old tables on first start, and again after a rollback changed them.
  const account = new AccountStore(accountPath(config.DATA_DIR))
  account.syncFromIndex(() => index.legacyMemberLists())
  const indexer = new Indexer(git, index)
  // Personal access tokens in front of Clerk (or dev) auth, everywhere a request is authenticated.
  const tokens = new TokenStore(config.DATA_DIR)
  // Apps connected through sign-in (claude.ai, ChatGPT): their tokens work on /mcp only.
  const oauth = new OAuthStore(config.DATA_DIR)
  const clientMetadata = new ClientMetadataResolver()
  // The organization's settings, keys and brand kit (ARCHITECTURE §11).
  const org =
    overrides.org ??
    new OrgStore({
      dataDir: config.DATA_DIR,
      ...masterKeyOptions(config),
    })
  const brand = new BrandStore(org.dir)
  const brandFonts = new BrandFonts(overrides.fontFetch ? { fetch: overrides.fontFetch } : {})
  // Who each read-only link is for and when it ends (docs/PLAN-outside-links.md).
  const shareLinks = new LinkStore(path.join(config.DATA_DIR, 'links.sqlite'))
  // Viewer sessions and slide-by-slide stats for tracked decks (docs/PLAN-send.md).
  const sendStore = new SendStore(path.join(config.DATA_DIR, 'send.sqlite'))
  const allowAnyone = () => org.settings().publicShareLinks
  // Who each member is, whatever id the sign-in provider gives them (auth/identities.ts).
  const identities = new IdentityLedger({ dataDir: config.DATA_DIR })
  // Any of a member's addresses finds them (docs/PLAN-member-addresses.md).
  useAddressBook((email) => identities.homeOfEmail(email))
  // A member's sign-in picture is their profile photo until they upload one.
  const signInPhotos = new SignInPhotos(account, overrides.photoFetch)
  const auth = new TokenAuth(
    createAuthenticator(config, identities, (email, url) => void signInPhotos.offer(email, url)),
    tokens,
    oauth,
  )
  const spaces = new SpaceService({
    git,
    host,
    registry: index,
    committer,
    initialFiles: (name, opts) => initialSpaceFiles(name, opts),
    webhook: {
      url: `${config.PUBLIC_URL.replace(/\/+$/, '')}/api/webhooks/git`,
      secret: config.WEBHOOK_SECRET,
    },
  })
  const broadcaster = new Broadcaster({ auth, spaces, publicUrl: config.PUBLIC_URL })
  const syncer = new Syncer({ git, index, indexer, broadcaster })
  const boardRooms = new BoardRooms({ auth, spaces, publicUrl: config.PUBLIC_URL })
  const llm = overrides.llm ?? createLLM(config)
  const dictation = new Dictation({
    store: new DictationStore(path.join(config.DATA_DIR, 'dictation.sqlite')),
    transcriber:
      overrides.dictationTranscriber ??
      (config.ASR_PROVIDER === 'deepgram'
        ? new DeepgramDictationTranscriber({ apiKey: config.DEEPGRAM_API_KEY ?? '' })
        : config.ASR_PROVIDER === 'none'
          ? new UnconfiguredDictationTranscriber()
          : new FakeDictationTranscriber()),
    // Its own client: a dictation can't wait out the SDK's retries; the cleaner falls back instead.
    llm:
      overrides.llm ??
      (config.LLM_PROVIDER === 'anthropic'
        ? new AnthropicLLM(
            new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 15_000 }),
          )
        : llm),
    model: config.DICTATION_MODEL,
    carefulModel: config.DICTATION_CAREFUL_MODEL,
    speechName:
      config.ASR_PROVIDER === 'deepgram'
        ? DEEPGRAM_DICTATION_MODEL.name
        : config.ASR_PROVIDER === 'none'
          ? 'Off (no Deepgram key)'
          : 'Test transcriber',
    cleanupAvailable: config.LLM_PROVIDER !== 'none',
    chatNames: teamChatNames({
      // The rail's name for it: "<org> Chat", or "<product> Chat" without an org name.
      orgName: config.ORG_NAME || config.PRODUCT_NAME,
      chatUrl: config.CHAT_URL,
    }),
  })
  const meetings = createMeetingServices(
    config,
    {
      git,
      index,
      search,
      auth,
      identities,
      spaces,
      syncer,
      tokens,
      keyterms: (p) => dictation.keyterms(p),
      authenticatePhone: async (token) => {
        try {
          const { principal, deviceId } = await authenticateDevice(
            auth,
            dictation.store,
            token,
            null,
            'phone',
            'recording',
          )
          return {
            ...principal,
            via: { kind: 'token', tokenId: deviceId, tokenName: 'Android phone', phone: true },
          }
        } catch {
          return null
        }
      },
    },
    { ...overrides, llm },
  )
  const dictationSockets = new DictationSocketServer({
    dictation,
    auth,
    authUrl: new URL('/ws/dictation', config.PUBLIC_URL).href,
    // Its own streaming transcriber (the meetings one is per meeting session).
    transcriber:
      overrides.transcriber ??
      (config.ASR_PROVIDER === 'deepgram'
        ? new DeepgramTranscriber({ apiKey: config.DEEPGRAM_API_KEY ?? '' })
        : config.ASR_PROVIDER === 'none'
          ? new UnconfiguredTranscriber()
          : new FakeTranscriber({ partials: true })),
  })
  // Clips keep their video beside kept meeting audio, under clips/ (ARCHITECTURE §10).
  const clips = new Clips({
    store: new ClipStore(path.join(config.DATA_DIR, 'clips.sqlite')),
    links: shareLinks,
    allowAnyone,
    media: meetings.audioStore,
    dataDir: config.DATA_DIR,
    transcriber:
      overrides.clipTranscriber ??
      (config.ASR_PROVIDER === 'deepgram'
        ? new DeepgramClipTranscriber({ apiKey: config.DEEPGRAM_API_KEY ?? '' })
        : config.ASR_PROVIDER === 'none'
          ? new UnconfiguredClipTranscriber()
          : new FakeClipTranscriber()),
    llm,
    model: config.CLIPS_MODEL,
    keyterms: (userId) => dictation.dictionary(userId).slice(0, 100),
    ...(overrides.diskFreeBytes ? { freeBytes: overrides.diskFreeBytes } : {}),
    ffmpeg: { ffmpeg: config.FFMPEG_PATH, ffprobe: config.FFPROBE_PATH },
  })
  const taskService = new Tasks({ git, index, spaces, syncer, linksAcross })
  const tasks: TaskServices = {
    service: taskService,
    ramble: new Ramble({ dictation, llm, model: config.TASKS_MODEL, tasks: taskService }),
    todoist: new TodoistImport({
      tasks: taskService,
      ...(overrides.todoistFetch ? { fetch: overrides.todoistFetch } : {}),
    }),
    // Task reminders go to the browsers that turned on meeting reminders (ARCHITECTURE §12.2).
    reminders: meetings.pushSender
      ? new TaskReminders({
          store: meetings.reminderStore,
          sender: meetings.pushSender,
          tasks: taskService,
        })
      : null,
  }
  const chatRooms = new ChatRooms({
    dataDir: config.DATA_DIR,
    ...(overrides.chatFetch
      ? { fetch: overrides.chatFetch, resolve: async () => ['93.184.216.34'] }
      : {}),
  })
  // Chat as context (docs/PLAN-chat-context.md): a copy of the rooms an admin lets Hotsauce read.
  const chatReader = new ChatReader({
    rooms: chatRooms,
    store: new ChatStore(path.join(config.DATA_DIR, 'chat.sqlite')),
    ...(overrides.chatFetch
      ? { fetch: overrides.chatFetch, resolve: async () => ['93.184.216.34'] }
      : {}),
    intervalMs: config.CHAT_READ_INTERVAL_MS,
    threadDays: config.CHAT_THREAD_DAYS,
  })
  // Claude in chat (docs/PLAN-chat-claude.md): a chat @mention wakes a Claude Code routine.
  const chatClaude = new ChatClaude({
    org,
    chatUrl: () => config.CHAT_URL || org.settings().chatUrl,
    dataDir: config.DATA_DIR,
    ...(overrides.chatFetch ? { fetch: overrides.chatFetch } : {}),
    ...(overrides.chatClaudeFireBase ? { fireBase: overrides.chatClaudeFireBase } : {}),
  })
  // Members' names and zones as their browsers last said them.
  const checkinMembers = new CheckinMembers(config.DATA_DIR)
  // Check-ins (§24): scheduled team questions in the team space; summaries go to a chat room.
  const checkins = new Checkins({
    git,
    index,
    syncer,
    rooms: chatRooms,
    members: checkinMembers,
    llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
    model: config.ENHANCE_MODEL,
    publicUrl: config.PUBLIC_URL.replace(/\/+$/, ''),
    ...(overrides.checkinsNow ? { now: overrides.checkinsNow } : {}),
  })
  // Comments (§27): a conversation under a team doc, meeting note or task; a mention pushes.
  const comments = new Comments({
    git,
    index,
    syncer,
    people: (p) => taskService.people(p),
    names: () => checkinMembers.all(),
    push: meetings.pushSender
      ? { store: meetings.reminderStore, sender: meetings.pushSender }
      : null,
  })
  const checkinScheduler = new CheckinScheduler({
    checkins,
    push: meetings.pushSender
      ? { store: meetings.reminderStore, sender: meetings.pushSender }
      : null,
    ...(overrides.checkinsNow ? { now: overrides.checkinsNow } : {}),
  })
  // Agent briefs (ARCHITECTURE §13): written nightly from each member's meetings and tasks.
  const briefs = new AgentBriefs({
    git,
    index,
    spaces,
    syncer,
    tasks: taskService,
    checkins,
    chat: { involving: chatInvolving(chatRooms, chatReader.store) },
    llm,
    model: config.BRIEF_MODEL,
    members: new BriefMembers(config.DATA_DIR),
    auth,
    org: config.ORG_NAME,
    hour: config.BRIEF_HOUR,
    forcedGapMs: config.BRIEF_REFRESH_GAP_SECONDS * 1000,
    nightly: config.LLM_PROVIDER !== 'none',
    ...(overrides.briefNow ? { now: overrides.briefNow } : {}),
  })
  // Small per-member files read on every dictation or page load: one cache for reads and writes.
  const fileCache = new HeadFileCache(index)
  // Write it out in my voice (docs/PLAN-write-it-out.md): points to a reply, nothing stored.
  const writeOut = new WriteOut({
    llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
    model: config.CLEANUP_MODEL,
    briefs: config.APP_EDITION === 'voice' ? null : briefs,
    index,
    checkins: config.APP_EDITION === 'voice' ? null : checkins,
    customStyle: (principal) => readWritingStyle({ git, spaces, cache: fileCache }, principal),
  })
  dictation.setVoiceWriter(
    writeOut.enabled
      ? async (principal, points, place, spellings, context) =>
          (await writeOut.write(principal, { points, place, spellings, context })).text
      : null,
  )
  dictation.setModesResolver((principal) =>
    readDictationModes({ git, spaces, cache: fileCache }, principal),
  )
  // Briefcast (docs/plans/2026-11-12-briefcast.md): a spoken briefing each weekday morning.
  const speaker =
    overrides.speaker ??
    (config.TTS_PROVIDER === 'openai'
      ? new OpenAISpeaker({
          apiKey: config.OPENAI_API_KEY ?? '',
          model: config.TTS_MODEL,
          voice: config.TTS_VOICE,
        })
      : config.TTS_PROVIDER === 'none'
        ? new UnconfiguredSpeaker()
        : new FakeSpeaker())
  const files = new Files({
    git,
    index,
    spaces,
    syncer,
    store: meetings.audioStore,
    dataDir: config.DATA_DIR,
    cache: fileCache,
    ...(overrides.diskFreeBytes ? { freeBytes: overrides.diskFreeBytes } : {}),
    ...(overrides.filesNow ? { now: overrides.filesNow } : {}),
    // A file that deleted itself takes its link with it.
    onExpired: (file) => {
      if (file.shareToken) shareLinks.delete(file.shareToken)
    },
  })
  // Saved links: one file per link, a readable copy fetched in the background (§23).
  const links = new Links({
    git,
    index,
    spaces,
    syncer,
    fetchPage:
      overrides.linkFetch ?? (config.LINK_FETCH === 'live' ? liveFetcher() : fakePageFetcher),
    reading: new ReadingStore(path.join(config.DATA_DIR, 'links-reading.sqlite')),
    files,
    llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
    model: config.LINKS_MODEL,
    publicUrl: config.PUBLIC_URL,
    memberName: (email) =>
      meetings.calendarSync?.cache
        .members()
        .find((m) => m.email.toLowerCase() === email.toLowerCase())?.name ?? null,
  })
  // The Daily Edition (docs/PLAN-daily-edition.md): a calm morning page of unread links.
  const editions = new Editions({
    git,
    spaces,
    syncer,
    links,
    llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
    model: config.LINKS_MODEL,
    members: new BriefMembers(config.DATA_DIR, 'edition'),
    auth,
    push: meetings.pushSender
      ? { store: meetings.reminderStore, sender: meetings.pushSender }
      : null,
    ...(overrides.editionNow ? { now: overrides.editionNow } : {}),
  })
  // Tidy suggestions (docs/PLAN-tidy.md): clutter in Links, Tasks and Files, put away on confirm.
  const tidy = new Tidy({
    git,
    spaces,
    syncer,
    links,
    tasks: taskService,
    files,
    cache: fileCache,
    ...(overrides.tidyNow ? { now: overrides.tidyNow } : {}),
  })
  const briefcasts = new Briefcasts({
    git,
    index,
    spaces,
    syncer,
    tasks: taskService,
    links,
    checkins,
    calendar: meetings.calendar,
    llm,
    model: config.BRIEFCAST_MODEL,
    speaker,
    audio: meetings.audioStore,
    members: new BriefMembers(config.DATA_DIR, 'briefcast'),
    state: new BriefcastState(config.DATA_DIR, masterKeyOptions(config)),
    auth,
    push: meetings.pushSender
      ? { store: meetings.reminderStore, sender: meetings.pushSender }
      : null,
    org: config.ORG_NAME,
    publicUrl: config.PUBLIC_URL,
    hour: config.BRIEFCAST_HOUR,
    forcedGapMs: config.BRIEF_REFRESH_GAP_SECONDS * 1000,
    nightly: config.LLM_PROVIDER !== 'none',
    ...(overrides.briefcastNow ? { now: overrides.briefcastNow } : {}),
  })
  // Kept meeting audio past MEETING_AUDIO_RETENTION_DAYS is deleted daily; notes stay.
  const keptAudioRetention = new KeptAudioRetention({
    git,
    spaces: () => {
      const names = index.listSpaces().map((r) => r.name)
      return names.includes(TEAM_SPACE) ? names : [TEAM_SPACE, ...names]
    },
    store: meetings.audioStore,
    days: config.MEETING_AUDIO_RETENTION_DAYS,
    dataDir: config.DATA_DIR,
    ...(overrides.keptAudioNow ? { now: overrides.keptAudioNow } : {}),
  })
  const forms = new Forms({
    git,
    index,
    spaces,
    syncer,
    files,
    rooms: chatRooms,
    llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
    model: config.ENHANCE_MODEL,
    robotCheck: overrides.robotCheck !== undefined ? overrides.robotCheck : robotCheckFor(config),
    publicUrl: config.PUBLIC_URL.replace(/\/+$/, ''),
    productName: config.PRODUCT_NAME,
  })
  // In tests nothing reaches GitHub or Fly unless the test hands in stand-ins.
  const flyEnv = overrides.flyEnv ?? {
    ...(process.env.FLY_APP_NAME ? { app: process.env.FLY_APP_NAME } : {}),
    ...(process.env.FLY_REGION ? { region: process.env.FLY_REGION } : {}),
    ...(process.env.FLY_IMAGE_REF ? { imageRef: process.env.FLY_IMAGE_REF } : {}),
  }
  const updates = new Updater({
    current: overrides.version ?? readVersion(),
    store: new UpdateStore(config.DATA_DIR),
    latestRelease:
      overrides.latestRelease ??
      (config.NODE_ENV === 'test' ? async () => null : () => fetchLatestRelease()),
    imageDigest:
      overrides.imageDigest ??
      (config.NODE_ENV === 'test'
        ? async () => {
            throw new Error('No releases in tests')
          }
        : (version) => fetchImageDigest(version)),
    fly:
      overrides.fly !== undefined
        ? overrides.fly
        : config.FLY_API_TOKEN && flyEnv.app
          ? flyApi({ token: config.FLY_API_TOKEN, app: flyEnv.app })
          : null,
    flyEnv,
    image: RELEASE_IMAGE,
    publicUrl: config.PUBLIC_URL,
    busy: () => meetings.sessions.openCount > 0,
  })
  const themes = new Themes({
    account,
    llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
    model: config.THEMES_MODEL,
  })
  const assistantStore = new AssistantStore(path.join(config.DATA_DIR, 'assistant.sqlite'))
  const research =
    config.LLM_PROVIDER === 'anthropic'
      ? new MeetingResearch(
          new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }),
          () => assistantSettings(config, org),
          assistantStore,
        )
      : null
  const services = {
    research,
    fileCache,
    config,
    themes,
    git,
    updates,
    host,
    index,
    indexer,
    search,
    embedWorker,
    account,
    signInPhotos,
    auth,
    tokens,
    oauth,
    clientMetadata,
    spaces,
    broadcaster,
    syncer,
    meetings,
    dictation,
    dictationSockets,
    boardRooms,
    clips,
    tasks,
    notes: new Notes({ git, index, spaces, syncer, linksAcross }),
    // Hotsauce Files keep their bytes beside Clips and kept audio, under files/ (ARCHITECTURE §18).
    files,
    googleDrive: (() => {
      if (meetings.fakeGoogle) {
        const fakeDrive = new FakeGoogleDrive()
        return new GoogleDrive({
          googleGrant: async () => ({ token: 'fake-drive-token', scopes: [GOOGLE_DRIVE_SCOPE] }),
          fetch: fakeDrive.fetch,
        })
      }
      return new GoogleDrive({ googleGrant: meetings.googleGrant ?? (async () => null) })
    })(),
    briefs,
    slides: new SlideDrafter({ llm, model: config.SLIDES_MODEL }),
    feedback: new Feedback({
      clarifier: new Clarifier({ llm, model: config.FEEDBACK_MODEL }),
      duplicates: new DuplicateFinder({ llm, model: config.FEEDBACK_MODEL }),
      tracker:
        overrides.feedbackTracker === undefined
          ? createFeedbackTracker(config)
          : overrides.feedbackTracker,
      secret: config.WEBHOOK_SECRET,
      boardUrl: config.FEEDBACK_BOARD_URL ?? null,
    }),
    boards: new Boards({ git, index, spaces, syncer }),
    people: new People({
      profileResearch: () => (org.settings().peopleResearch ? research : null),
      memberNames: () => meetings.calendarSync?.cache.members() ?? [],
      googleGrant: meetings.fakeGoogle ? null : meetings.googleGrant,
      networkAI:
        overrides.llm || config.LLM_PROVIDER !== 'none' ? { llm, model: config.TASKS_MODEL } : null,
      git,
      cache: fileCache,
      index,
      spaces,
      syncer,
      tasks: taskService,
      calendar: meetings.calendar,
      internalDomains: config.ALLOWED_EMAIL_DOMAINS,
    }),
    googleContacts: (() => {
      if (meetings.fakeGoogle) {
        const fakeContacts = new FakeGoogleContacts()
        return new GoogleContacts({
          googleGrant: async () => ({
            token: 'fake-contacts-token',
            scopes: [GOOGLE_CONTACTS_SCOPE],
          }),
          fetch: fakeContacts.fetch,
        })
      }
      return new GoogleContacts({ googleGrant: meetings.googleGrant ?? (async () => null) })
    })(),
    briefcasts,
    editions,
    keptAudioRetention,
    tidy,
    bookings: createBookings(
      config,
      { git, index, spaces, syncer, meetings },
      overrides.robotCheck,
    ),
    // Read-only links to docs, meeting notes and notes (ARCHITECTURE §20).
    shares: new Shares({ git, index, spaces, syncer, links: shareLinks, allowAnyone }),
    shareLinks,
    // HTML pages Claude publishes over MCP, versioned in Git (§20.2).
    pages: new Pages({ git, index, spaces, syncer }),
    // Forms and their answers in Git; answers' files in Hotsauce Files (§21).
    chatRooms,
    chatReader,
    chatClaude,
    forms,
    // Sign: envelopes in Git, the PDFs in Files, sealed with the install's own key (docs/PLAN-sign.md).
    sign: new Sign({
      git,
      index,
      spaces,
      syncer,
      files,
      sealKey: () =>
        ensureSealKey(
          config.DATA_DIR,
          `${config.ORG_NAME || config.PRODUCT_NAME} documents`,
          masterKeyOptions(config),
        ),
      orgName: config.ORG_NAME || config.PRODUCT_NAME,
      productName: config.PRODUCT_NAME,
      mailer: overrides.mailer ?? mailerFor(config),
      publicUrl: config.PUBLIC_URL.replace(/\/+$/, ''),
      log: (m) => console.warn(m),
    }),
    // Send: tracked decks in Git, PDFs in Files, viewer analytics in send.sqlite (docs/PLAN-send.md).
    send: new Send({
      git,
      index,
      spaces,
      syncer,
      files,
      store: sendStore,
      orgName: config.ORG_NAME || config.PRODUCT_NAME,
    }),
    sendStore,
    // Tables: a CSV block in Git, formulas by IronCalc (§22).
    tables: new Tables({ git, index, spaces, syncer, forms }),
    links,
    checkins,
    checkinScheduler,
    comments,
    // For you (§27.5): what waits on each member, from the index; only their marks are written.
    forYou: new ForYou({
      git,
      index,
      spaces,
      syncer,
      names: () => checkinMembers.all(),
      ...(overrides.forYouNow ? { now: overrides.forYouNow } : {}),
    }),
    // Who's waiting on me (docs/PLAN-waiting.md): both directions, from comments and tasks.
    waiting: new Waiting({
      index,
      tasks: taskService,
      comments,
      names: () => checkinMembers.all(),
    }),
    writeOut,
    // Catch me up (docs/PLAN-catch-up.md): changes since a member's last visit; visits in Git.
    catchUp: new CatchUp({
      git,
      index,
      spaces,
      syncer,
      comments,
      names: () => checkinMembers.all(),
      llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
      model: config.CLEANUP_MODEL,
    }),
    org,
    brand,
    brandFonts,
    backups: createBackups(config, overrides.backupStore, (space, fn) =>
      git.withSpaceLocked(space, fn),
    ),
    // Which apps get used, counted from history already kept (docs/PLAN-app-usage.md).
    usage: new Usage({
      listSpaces: () => git.listClones(),
      activity: (space, since) => git.activity(space, since),
      clipsSince: (from) => clips.store.createdSince(from),
      dictateDevices: () => dictation.store.deviceLastUses(),
      committerEmail: committer.email,
    }),
    // Year in review (docs/PLAN-year-in-review.md): counted from what's kept, picks in Git.
    recaps: new Recaps({
      git,
      index,
      spaces,
      syncer,
      clipsSince: (from) => clips.store.createdSince(from),
      wordsForYear: (year) => dictation.store.tallyForYear(year),
      llm,
      model: config.ENHANCE_MODEL,
      ai: config.LLM_PROVIDER !== 'none',
      org: config.ORG_NAME,
      internalDomains: config.ALLOWED_EMAIL_DOMAINS,
      committerEmail: committer.email,
    }),
  }
  // Meeting reminders carry the meeting's prep in one line (docs/PLAN-meeting-prep.md R10).
  if (meetings.reminders) {
    if (research)
      meetings.reminders.prepare = async (member, event) => {
        const prep = await services.people.prep(member, event)
        if (!prep.guests.length) return false
        const brief = await research.run(member, event, prep).catch((err) => {
          // A reminder still goes out without research when the AI spending limit is reached.
          if (isClaudeLimit(err)) return null
          throw err
        })
        return Boolean(brief?.facts.length || brief?.strategy)
      }
    meetings.reminders.prepLine = async (principal, event) =>
      (await services.people.prep(principal, event)).line
  }
  // Double-bracket links between everything (docs/PLAN-double-bracket-links.md).
  const mentions = new Mentions({ git, index, spaces, syncer, people: services.people, clips })
  // The built-in assistant (docs/PLAN-assistant.md): the member's own MCP tools, in-process.
  const assistant = new Assistant({
    deps: { ...services, mentions },
    store: assistantStore,
    model: overrides.assistantModel ?? createAssistantModel(config),
    settings: () => assistantSettings(config, org),
    names: () => ({ org: config.ORG_NAME, product: config.PRODUCT_NAME }),
  })
  // Needs you (docs/PLAN-needs-you.md): the top of Today and the Mac app's Dock count.
  const needsYou = new NeedsYou({
    forYou: services.forYou,
    tasks: taskService,
    checkins,
    sign: services.sign,
    forms,
    clips,
    links,
    waiting: services.waiting,
    git,
    index,
    names: () => checkinMembers.all(),
    ...(overrides.forYouNow ? { now: overrides.forYouNow } : {}),
  })
  return {
    ...services,
    assistant,
    needsYou,
    mentions,
    addressFetch: overrides.addressFetch ?? fetch,
  }
}
/**
 * Booking links' robot check: Cloudflare Turnstile with both keys; otherwise the dev stand-in, or
 * in production nothing, so the page says it can't take bookings yet (S8).
 */
export function robotCheckFor(config: Config): RobotCheck | null {
  if (config.TURNSTILE_SECRET_KEY && config.TURNSTILE_SITE_KEY) {
    return new Turnstile({
      siteKey: config.TURNSTILE_SITE_KEY,
      secret: config.TURNSTILE_SECRET_KEY,
    })
  }
  return config.NODE_ENV === 'production' ? null : new FakeRobotCheck()
}

/** Booking links (ARCHITECTURE §19): the member's Google grant, and Turnstile or its dev stand-in. */
function createBookings(
  config: Config,
  deps: {
    git: GitStore
    index: Index
    spaces: SpaceService
    syncer: Syncer
    meetings: MeetingServices
  },
  override?: RobotCheck | null,
): Bookings {
  const { calendarSync, googleGrant, fakeGoogle } = deps.meetings
  const robotCheck = override !== undefined ? override : robotCheckFor(config)
  return new Bookings({
    git: deps.git,
    spaces: deps.spaces,
    registry: deps.index,
    syncer: deps.syncer,
    google: new GoogleBookingHttp({
      grant: googleGrant ?? (async () => null),
      ...(fakeGoogle ? { fetch: fakeGoogle.fetch } : {}),
    }),
    member: (email) =>
      calendarSync?.cache.members().find((m) => m.email.toLowerCase() === email.toLowerCase()) ??
      null,
    calendarsOf: (p) => calendarSync?.cache.calendars(p.userId) ?? [],
    register: (p) => calendarSync?.cache.register(p),
    robotCheck,
  })
}

/** GitHub issues when a repo and token are set; memory outside production; else off. */
function createFeedbackTracker(config: Config): FeedbackTracker | null {
  if (config.FEEDBACK_REPO && config.FEEDBACK_GITHUB_TOKEN) {
    return new GitHubTracker({ repo: config.FEEDBACK_REPO, token: config.FEEDBACK_GITHUB_TOKEN })
  }
  return config.NODE_ENV === 'production' ? null : new MemoryTracker()
}

/** The assistant's model: Claude with the instance's key, the scripted stand-in, or none. */
function createAssistantModel(config: Config): AssistantModel {
  if (config.LLM_PROVIDER === 'anthropic') {
    return new AnthropicAssistantModel(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }))
  }
  return config.LLM_PROVIDER === 'none'
    ? new UnconfiguredAssistantModel()
    : new FakeAssistantModel()
}

/** The environment wins over what an admin saved in Settings (CLAUDE.md). Read on every request. */
function assistantSettings(config: Config, org: OrgStore): AssistantSettings {
  const saved = org.settings()
  return {
    model: config.ASSISTANT_MODEL ?? (saved.assistantModel || DEFAULT_ASSISTANT_MODEL),
    monthlyLimitUsd: config.ASSISTANT_MONTHLY_LIMIT_USD ?? saved.assistantMonthlyLimitUsd,
  }
}

/** Claude, with the key from config (env or the organization's saved key). */
function createLLM(config: Config): LLM {
  if (config.LLM_PROVIDER === 'anthropic') {
    return new AnthropicLLM(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }))
  }
  return config.LLM_PROVIDER === 'none' ? new UnconfiguredLLM() : new FakeLLM()
}

function createMeetingServices(
  config: Config,
  deps: {
    git: GitStore
    index: Index
    search: Search
    auth: Authenticator
    identities: IdentityLedger
    spaces: SpaceService
    syncer: Syncer
    tokens: TokenStore
    keyterms: (principal: Principal) => string[]
    authenticatePhone: (token: string) => Promise<Principal | null>
  },
  overrides: ServiceOverrides,
): MeetingServices {
  const { git, index, search, auth, identities, spaces, syncer, keyterms, authenticatePhone } = deps
  const transcriber =
    overrides.transcriber ??
    (config.ASR_PROVIDER === 'deepgram'
      ? new DeepgramTranscriber({ apiKey: config.DEEPGRAM_API_KEY ?? '' })
      : config.ASR_PROVIDER === 'none'
        ? new UnconfiguredTranscriber()
        : new FakeTranscriber())
  const llm = overrides.llm ?? createLLM(config)
  const { calendar, calendarSync, fakeGoogle, googleGrant } = overrides.calendar
    ? { calendar: overrides.calendar, calendarSync: null, fakeGoogle: null, googleGrant: null }
    : createCalendar(config, identities)
  const templates = new MeetingTemplates({ git, spaces })
  const audioStore =
    overrides.audioStore !== undefined ? overrides.audioStore : createAudioStore(config)
  const retranscriber =
    overrides.retranscriber !== undefined
      ? overrides.retranscriber
      : config.ASR_PROVIDER === 'deepgram'
        ? // Long silences are shortened before the audio is sent (billed by the second).
          new SilenceTrimmingRetranscriber(
            new DeepgramRetranscriber({ apiKey: config.DEEPGRAM_API_KEY ?? '' }),
          )
        : null
  const uploadRetranscriber =
    overrides.retranscriber !== undefined
      ? overrides.retranscriber
      : (retranscriber ??
        (config.ASR_PROVIDER === 'fake' ? new FakeRetranscriber({ speakers: 2 }) : null))
  const cleanup = new TranscriptCleanup({
    git,
    afterCommit: (space) => syncer.afterHeadChanged(space),
    retranscriber,
    llm: overrides.llm || config.LLM_PROVIDER !== 'none' ? llm : null,
    model: config.CLEANUP_MODEL,
  })
  const sessions = new MeetingSessions({
    dataDir: config.DATA_DIR,
    git,
    afterCommit: (space) => syncer.afterHeadChanged(space),
    transcriber,
    templates,
    calendar,
    spaces,
    internalDomains: config.ALLOWED_EMAIL_DOMAINS,
    defaultScheduledSpace: config.APP_EDITION === 'voice' ? 'team' : 'personal',
    keepAudio: config.KEEP_AUDIO,
    audioStore,
    idleStopMs: config.SESSION_IDLE_STOP_MINUTES * 60_000,
    maxAgeMs: config.SESSION_MAX_HOURS * 3_600_000,
    keyterms,
    cleanup,
  })
  const uploads = new MeetingUploads({
    dataDir: config.DATA_DIR,
    git,
    afterCommit: (space) => syncer.afterHeadChanged(space),
    templates,
    spaces,
    audioStore,
    retranscriber: uploadRetranscriber,
    ffmpeg: { ffmpeg: config.FFMPEG_PATH, ffprobe: config.FFPROBE_PATH },
    keyterms,
  })
  return {
    sessions,
    uploads,
    sockets: new MeetingSocketServer({
      auth,
      sessions,
      publicUrl: config.PUBLIC_URL,
      authenticatePhone,
    }),
    templates,
    enhancer: new Enhancer(llm, { model: config.ENHANCE_MODEL }),
    chat: new MeetingChat(index, git, llm, { model: config.CHAT_MODEL, spaces, search }),
    calendar,
    calendarSync,
    fakeGoogle,
    googleGrant,
    audioStore,
    uploadRetranscriber,
    ...reminderServices(
      config,
      calendar,
      async (id, grant) => {
        const member = await auth.principalForUser(id)
        return !!member && (await deps.tokens.list(member)).some((t) => t.id === grant)
      },
      overrides.pushSender,
    ),
  }
}

/** Meeting reminders, when VAPID keys are set (or a test supplies a sender). */
function reminderServices(
  config: Config,
  calendar: CalendarSource,
  active: (id: string, grant: string) => Promise<boolean>,
  sender?: PushSender,
) {
  const store = new ReminderStore(config.DATA_DIR)
  const vapid =
    config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY
      ? {
          subject: config.VAPID_SUBJECT,
          publicKey: config.VAPID_PUBLIC_KEY,
          privateKey: config.VAPID_PRIVATE_KEY,
        }
      : null
  const recorder = !sender && config.PUSH_SENDER === 'record' ? new FakePushSender() : null
  const browsers = sender ?? recorder ?? (vapid ? new WebPushSender(vapid) : null)
  const macNotices = new MacNotices()
  // Every notification goes through it, so the Mac app gets them all (PLAN-mac-notifications).
  const pushSender = browsers
    ? new MacAwareSender(new AppleSender(config, browsers, active), store, macNotices)
    : null
  return {
    reminderStore: store,
    macNotices,
    recordedPushes: recorder,
    vapidPublicKey: vapid?.publicKey ?? (sender || recorder ? 'test-public-key' : null),
    pushSender,
    reminders: pushSender ? new MeetingReminders({ store, calendar, sender: pushSender }) : null,
  }
}

/**
 * The cached Google Calendar (ARCHITECTURE §7.8). Dev auth has no Google account behind it, so
 * the same sync runs against an in-memory Google instead.
 */
function createCalendar(
  config: Config,
  identities: IdentityLedger,
): {
  calendar: CalendarSource
  calendarSync: CalendarSync
  fakeGoogle: FakeGoogle | null
  googleGrant: GoogleGrantSource
} {
  const fake = config.AUTH_MODE !== 'clerk' || !config.CLERK_SECRET_KEY
  const fakeGoogle = fake ? new FakeGoogle() : null
  const googleGrant: GoogleGrantSource = fakeGoogle
    ? async (p) => ({ token: await fakeGoogleToken(p), scopes: fakeGoogle.scopes(p.email) })
    : clerkGoogleGrant(
        createClerkClient({ secretKey: config.CLERK_SECRET_KEY ?? '' }),
        console.log,
        (userId) =>
          identities.authIdFor(userId, instanceOf(config.CLERK_SECRET_KEY ?? '')) ?? userId,
      )
  const google = new GoogleCalendarHttp({
    accessToken: async (p) => (await googleGrant(p))?.token ?? null,
    ...(fakeGoogle ? { fetch: fakeGoogle.fetch } : {}),
  })
  const calendarSync = new CalendarSync({
    cache: new CalendarCache(path.join(config.DATA_DIR, 'calendar', 'cache.sqlite')),
    google,
    intervalMs: config.CALENDAR_SYNC_MINUTES * 60_000,
    teamDomains: config.ALLOWED_EMAIL_DOMAINS,
  })
  return { calendar: new CachedCalendar(calendarSync), calendarSync, fakeGoogle, googleGrant }
}
