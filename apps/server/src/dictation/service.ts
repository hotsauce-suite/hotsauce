import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { LLM } from '../meetings/llm/types.js'
import { cleanTranscript } from './cleaner.js'
import { DEFAULT_DICTATION_MODES, type DictationCustomMode, matchDictationMode } from './modes.js'
import { type DictationStyle, styleForApp } from './prompt.js'
import { RateLimiter } from './rate-limit.js'
import type {
  CleanupChoice,
  DictationSnippet,
  DictationStore,
  SendKey,
  SoundTheme,
  SpeechChoice,
} from './store.js'
import { DEEPGRAM_DICTATION_MODEL, type DictationTranscriber } from './transcriber.js'
import { readWav } from './wav.js'

export const MAX_DICTATION_BYTES = 15 * 1024 * 1024
export const MAX_DICTATION_MS = 10 * 60 * 1000
export const MAX_KEYTERMS = 100
/** Highlighted text captured on the Mac (docs/PLAN-dictate-selected-text.md), matching WriteOut's MAX_CONTEXT. */
export const MAX_SELECTED_TEXT = 4_000
export const DICTATION_MIME_TYPES = [
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/webm',
] as const
const RATE_LIMIT_PER_MINUTE = 30
/**
 * Dictations up to this long skip the cleanup model when there is nothing in them for it to do
 * (see `skipsCleanup`): Deepgram has already punctuated them, and the model was most of the wait.
 */
export const PLAIN_UTTERANCE_WORDS = 40
// What the cleanup is for: fillers, self-corrections, spoken formatting and lists. Any of these
// sends a dictation to the model whatever its length. Common words among them ("first", "period")
// only cost a cleanup that wasn't needed, never one that was.
// Gaps inside a cue allow Deepgram's punctuation ("Tuesday, no, wait, Wednesday").
const GAP = String.raw`[\s,.;:!?-]+`
const CUE_WORDS = [
  // fillers Deepgram can keep
  'um+',
  'uh+',
  'erm',
  'er',
  'hmm+',
  `you${GAP}know`,
  // self-corrections
  `i${GAP}mean`,
  `i${GAP}meant`,
  `no${GAP}wait`,
  `wait${GAP}no`,
  `scratch${GAP}that`,
  `strike${GAP}that`,
  `delete${GAP}that`,
  `never${GAP}mind`,
  `make${GAP}that`,
  `or${GAP}rather`,
  'actually',
  'sorry',
  `let${GAP}me${GAP}rephrase`,
  'correction',
  // spoken formatting and symbols
  `new${GAP}(line|paragraph)`,
  'bullet',
  'numbered',
  'period',
  `full${GAP}stop`,
  'comma',
  'colon',
  'semicolon',
  `question${GAP}mark`,
  'exclamation',
  `(open|close)${GAP}(quote|paren|bracket)`,
  'dash',
  'hyphen',
  'slash',
  'underscore',
  'hashtag',
  `at${GAP}sign`,
  `dot${GAP}(com|org|net|io|app|co)`,
  // lists
  'first(ly)?',
  'second(ly)?',
  'third(ly)?',
  `number${GAP}(one|two)`,
  `step${GAP}(one|two)`,
]
// Whole words only: a letter or digit on either side means it's part of another word.
const CLEANUP_CUES = new RegExp(
  `(?<![\\p{L}\\p{N}])(${CUE_WORDS.join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
)
// A stutter: the same word twice in a row, with or without a comma ("the, the report").
const REPEATED_WORD = /(?<![\p{L}\p{N}])(\p{L}+)[\s,]+\1(?![\p{L}\p{N}])/iu
// The cues are English. Other languages keep the old rule: only a few words skip the model.
const OTHER_LANGUAGE_WORDS = 3
const NON_ASCII_LETTER = /[^\p{ASCII}](?<=\p{L})/u

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

/**
 * Whether a transcript can be pasted as Deepgram gave it: short enough that paragraphing doesn't
 * matter, and nothing the cleanup acts on. Chinese, Japanese and Thai have no spaces, so they
 * count two characters a word.
 */
export function skipsCleanup(
  raw: string,
  language?: string,
  source: 'speech' | 'mac' | 'mac-model' = 'speech',
): boolean {
  const words = NO_SPACE_SCRIPTS.test(raw) ? Math.ceil(raw.length / 2) : wordCount(raw)
  // Apple's recognizer on the Mac punctuates far less than Deepgram: only a few words skip.
  // The downloaded on-device model (mac-model) punctuates and drops fillers itself, so plain
  // utterances follow the same rule as Deepgram.
  if (source === 'mac') return words <= OTHER_LANGUAGE_WORDS && !REPEATED_WORD.test(raw)
  const english = (language === undefined || /^en\b/i.test(language)) && !NON_ASCII_LETTER.test(raw)
  const limit = english ? PLAIN_UTTERANCE_WORDS : OTHER_LANGUAGE_WORDS
  return (
    words <= limit &&
    !CLEANUP_CUES.test(raw) &&
    !REPEATED_WORD.test(raw) &&
    !(english && thinPunctuation(raw))
  )
}

/** Words before a sentence needs a full stop, and before a run needs any mark at all. */
export const UNENDED_WORDS = 8
export const UNBROKEN_WORDS = 25

/**
 * Whether the speech model's punctuation looks too thin to paste as it is (docs/PLAN-dictate-
 * punctuation-and-fixes.md, P1): steady speakers pause less, and Deepgram punctuates from pauses.
 */
export function thinPunctuation(raw: string): boolean {
  // A dot ends a sentence only before a space or the end: not in "hotsauce.work" or "3.5".
  if (wordCount(raw) >= UNENDED_WORDS && !/[?!…]|\.(?=\s|$)/.test(raw)) return true
  return raw.split(/[,;:!?…\u2014]|\.(?=\s|$)/).some((run) => wordCount(run) >= UNBROKEN_WORDS)
}

/** One "also heard as" spelling and the word it is written as. */
export interface WordFix {
  heard: string
  write: string
}

/**
 * Writes each heard-as spelling as its word (H3): whole words, any capitals, longest first, in
 * one pass so a fix never feeds another.
 */
export function applyFixes(text: string, fixes: readonly WordFix[]): string {
  if (fixes.length === 0 || text === '') return text
  const byKey = new Map<string, string>()
  for (const fix of fixes) {
    const key = fix.heard.toLowerCase()
    if (!byKey.has(key)) byKey.set(key, fix.write)
  }
  const alternatives = [...byKey.keys()]
    .sort((a, b) => b.length - a.length)
    .map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${alternatives.join('|')})(?![\\p{L}\\p{N}])`,
    'giu',
  )
  return text.replace(
    pattern,
    (match) => byKey.get(match.toLowerCase().replace(/\s+/g, ' ')) ?? match,
  )
}

function absorbsTrailingPeriod(expansion: string): boolean {
  if (expansion.includes('\n')) return true
  if (/[.!?:/]$/.test(expansion)) return true
  return /https?:\/\/\S+$/i.test(expansion)
}

/**
 * Expands spoken voice snippet triggers (docs/PLAN-dictate-voice-snippets.md, R3): whole phrases,
 * any capitals, longest first, in one pass so one expansion never triggers another. A standalone
 * trigger drops any stray ASR trailing period/comma; an inline multi-line, URL or punctuated
 * expansion absorbs a stray single period immediately after it.
 */
export function applySnippets(text: string, snippets: readonly DictationSnippet[]): string {
  if (snippets.length === 0 || text === '') return text
  const byKey = new Map<string, string>()
  for (const snippet of snippets) {
    const key = snippet.trigger.replace(/\s+/g, ' ').trim().toLowerCase()
    if (key !== '' && !byKey.has(key)) byKey.set(key, snippet.expansion)
  }
  if (byKey.size === 0) return text

  // Standalone utterance: check exact match first (for triggers ending in `.`/`,`), then without a
  // single stray ASR trailing period or comma.
  const trimmed = text.trim()
  const exact = byKey.get(trimmed.replace(/\s+/g, ' ').toLowerCase())
  if (exact !== undefined) return exact
  const stripped = trimmed.replace(/[.,]$/, '').trim().replace(/\s+/g, ' ').toLowerCase()
  const whole = byKey.get(stripped)
  if (whole !== undefined) return whole

  const alternatives = [...byKey.keys()]
    .sort((a, b) => b.length - a.length)
    .map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${alternatives.join('|')})(?![\\p{L}\\p{N}])(\\.(?=\\s|$))?`,
    'giu',
  )
  return text.replace(pattern, (full, phrase: string, trailingDot?: string) => {
    const expansion = byKey.get(phrase.toLowerCase().replace(/\s+/g, ' '))
    if (expansion === undefined) return full
    if (trailingDot === '.' && absorbsTrailingPeriod(expansion)) return expansion
    return trailingDot ? `${expansion}${trailingDot}` : expansion
  })
}

/** Dictionary entries for the cleanup prompt, each naming its heard-as spellings (H4). */
export function withHeardAs(dictionary: readonly string[], fixes: readonly WordFix[]): string[] {
  return dictionary.map((word) => {
    const key = word.toLowerCase()
    const heard = fixes.filter((f) => f.write.toLowerCase() === key).map((f) => f.heard)
    return heard.length ? `${word} (also heard as ${heard.join(', ')})` : word
  })
}

const NO_SPACE_SCRIPTS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u

/**
 * What the model would still have done to a short utterance: dictionary spellings, and no
 * trailing period on a single short sentence in a chat app.
 */
export function tidyShort(
  raw: string,
  style: DictationStyle,
  dictionary: readonly string[],
): string {
  let text = raw
  for (const word of dictionary) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), word)
  }
  if (style === 'chat' && /^[^.!?]*\.$/.test(text)) text = text.slice(0, -1)
  return text
}

export interface DictateRequest {
  audio: Uint8Array
  mimeType: string
  mode: DictationMode
  appName?: string | undefined
  appBundle?: string | undefined
  language?: string | undefined
  selectedText?: string | undefined
}

/**
 * How long a streamed dictation's cleanup may take after key-up before the words go back as
 * heard (docs/PLAN-dictate-stalled-server.md, S5): the Mac waits 6 s plus a tenth of the
 * recording (10 s to 25 s, `SpeechRouting.finishTimeout`), and Deepgram's flush may take 3 s of
 * that, so the cleanup gets what is left, less a second for the network.
 */
export function streamCleanupBudgetMs(
  audioMs: number,
  mode: DictationMode = 'clean',
  hasSelection = false,
): number {
  const wait = Math.max(10_000, Math.min(25_000, 6_000 + audioMs / 10))
  // Write it out and selected-text edits: the Mac waits at least 20 s, since rewriting a long
  // selection or running the writer may take 12+ s.
  const macWaitMs = mode === 'voice' || hasSelection ? Math.max(20_000, wait) : wait
  return macWaitMs - 3_000 - 1_000
}

/** What the cleanup needs to know about where the text is going. */
/** `voice`: write the spoken points out in the member's voice (docs/PLAN-write-it-out.md R8). */
export type DictationMode = 'clean' | 'literal' | 'voice'

/** Writes points out in the member's voice; null leaves `voice` dictations to the cleanup. */
export type VoiceWriter = (
  principal: Principal,
  points: string,
  place: 'chat' | 'email' | 'comment',
  spellings: string[],
  context?: string,
) => Promise<string>

/**
 * How long a Write it out dictation waits for the writer. The Mac's stream gives up 20 s or more
 * after key-up (docs/PLAN-dictate-stalled-server.md, S1), so a writer that is merely slow gets the
 * words as heard, not a second model call.
 */
export const VOICE_TIMEOUT_MS = 12_000

export interface CleanupContext {
  mode: DictationMode
  /** Explicit per-request cleanup model override (docs/PLAN-dictate-try-again.md). */
  cleanup?: 'fast' | 'careful' | undefined
  /** Force cleanup/writer even when default cleanup is Off or short-utterance skip applies, without double-counting Year in Review words. */
  force?: boolean | undefined
  language?: string | undefined
  appName?: string | undefined
  appBundle?: string | undefined
  /** Highlighted text in the focused Mac app (<= 4,000 chars) for editing or replying. */
  selectedText?: string | undefined
  /** Optional instructions from a matched per-app Dictation Mode. */
  customInstructions?: string | undefined
  /** Whether the matched mode has user-customized instructions (skips short-utterance bypass). */
  hasCustomModeInstructions?: boolean | undefined
  /**
   * `mac`: Apple's recognizer on the Mac, which punctuates little (P3).
   * `mac-model`: the downloaded on-device speech model, which punctuates and drops fillers itself.
   */
  source?: 'speech' | 'mac' | 'mac-model' | undefined
}

/** A cleanup started before key-up on the transcript as it stood then. */
export interface Speculation {
  transcript: string
  result: Promise<{ text: string; cleaned: boolean; skipped: boolean }>
}

/** The plain names of the models a member's dictations go through (docs/PLAN-dictate-models.md). */
export interface DictationModels {
  /** What hears an online dictation. */
  speech: string
  /** What the Mac uses when it can't reach the server. */
  offline: string
  fast: string
  careful: string
}

/** What `GET /api/dictation/settings` answers. */
export interface DictationSettings {
  /** `device`: the Mac app hears the member on the Mac alone and sends only text (R7, R8). */
  speech: SpeechChoice
  cleanup: CleanupChoice
  /** The key that ends a dictation and sends it (docs/PLAN-dictate-send-and-sounds.md, R1). */
  sendKey: SendKey
  /** The sounds Dictate plays, or `off`. */
  sounds: SoundTheme
  /** False when the server has no AI key: nothing is cleaned, whatever the choice. */
  cleanupAvailable: boolean
  models: DictationModels
}

/** A model id as people say it: `claude-haiku-5-5` is "Claude Haiku 5.5"; others stay as they are. */
export function modelName(id: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(id)
  if (!match) return id
  const [, family = '', major, minor] = match
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ''}`
}

export interface DictateResult {
  text: string
  raw: string
  cleaned: boolean
  durationMs: number
  ms: { asr: number; llm: number }
  /** Name of the per-app Dictation Mode that auto-activated for this dictation, if any. */
  matchedMode?: string | undefined
}

/** Hotsauce Dictate on the server (ARCHITECTURE §9): transcribe, then clean, with the member's words. */
/** One cleanup call of a Mac dictation that sends several (`TakeTallies`). */
export interface Take {
  key: string
  /** Order of arrival: a later call carries more of the transcript. */
  seq: number
}

/**
 * Year in review's count for a Mac dictation that sends several cleanups (early ones before
 * key-up, then the final): the first call with an id counts one dictation, later ones move its
 * words to theirs, on the day it was first counted. Words may go down, since a final cleanup can
 * come back shorter than an early one; a call that arrived before the last one applied is
 * ignored. Kept in memory for ten minutes, at most 1,000 dictations; a restart in the middle of
 * one counts it again, which is what happened to every call before.
 */
export class TakeTallies {
  static readonly TTL_MS = 10 * 60_000
  static readonly MAX = 1000
  readonly #takes = new Map<
    string,
    { words: number; at: Date; seq: number; counted: boolean; seen: number }
  >()
  #seq = 0

  begin(email: string, dictationId: string): Take {
    return { key: `${email.toLowerCase()}\n${dictationId}`, seq: ++this.#seq }
  }

  tally(store: DictationStore, take: Take, words: number, now = Date.now()): void {
    this.#prune(now)
    const known = this.#takes.get(take.key)
    if (known && take.seq < known.seq) return
    const email = take.key.slice(0, take.key.indexOf('\n'))
    this.#takes.delete(take.key)
    if (known?.counted) {
      store.adjustWords(email, words - known.words, known.at)
      this.#takes.set(take.key, { ...known, words, seq: take.seq, seen: now })
      return
    }
    const at = new Date(now)
    store.tally(email, words, at)
    this.#takes.set(take.key, { words, at, seq: take.seq, counted: words > 0, seen: now })
  }

  #prune(now: number): void {
    for (const [key, t] of this.#takes) {
      if (now - t.seen < TakeTallies.TTL_MS && this.#takes.size < TakeTallies.MAX) break
      this.#takes.delete(key)
    }
  }
}

export class Dictation {
  readonly store: DictationStore
  readonly #transcriber: DictationTranscriber
  readonly #llm: LLM
  readonly #model: string
  readonly #carefulModel: string
  readonly #speechName: string
  readonly #cleanupAvailable: boolean
  readonly #chatNames: string[]
  #writer: VoiceWriter | null = null
  #voiceTimeoutMs = VOICE_TIMEOUT_MS
  #modesResolver: ((principal: Principal) => Promise<DictationCustomMode[]>) | null = null
  readonly #limiter = new RateLimiter(RATE_LIMIT_PER_MINUTE, 60_000)
  readonly #tokenLimiter = new RateLimiter(15, 60_000)
  readonly #takes = new TakeTallies()
  readonly #log: (message: string) => void

  constructor(opts: {
    store: DictationStore
    transcriber: DictationTranscriber
    llm: LLM
    model: string
    /** The Careful choice's model; the Fast one when not given. */
    carefulModel?: string
    /** What hears an online dictation, as people say it ("Deepgram Nova-3"). */
    speechName?: string
    /** False when there is no AI key (LLM_PROVIDER=none). */
    cleanupAvailable?: boolean
    /** The organization's own team chat, styled like Slack (see `teamChatNames`). */
    chatNames?: string[]
    log?: (message: string) => void
  }) {
    this.#log = opts.log ?? ((message) => console.log(message))
    this.store = opts.store
    this.#transcriber = opts.transcriber
    this.#llm = opts.llm
    this.#model = opts.model
    this.#carefulModel = opts.carefulModel ?? opts.model
    this.#speechName = opts.speechName ?? 'Test transcriber'
    this.#cleanupAvailable = opts.cleanupAvailable ?? true
    this.#chatNames = opts.chatNames ?? []
  }

  /** What writes `voice` dictations out; set once the agent briefs exist (services.ts). */
  setVoiceWriter(writer: VoiceWriter | null, timeoutMs = VOICE_TIMEOUT_MS): void {
    this.#writer = writer
    this.#voiceTimeoutMs = timeoutMs
  }

  /** Loads the member's per-app Dictation Modes from their personal space. */
  setModesResolver(
    resolver: ((principal: Principal) => Promise<DictationCustomMode[]>) | null,
  ): void {
    this.#modesResolver = resolver
  }

  /** The member's cleanup choice and the models in use (R1). */
  settings(userId: string): DictationSettings {
    return {
      speech: this.store.speechChoice(userId),
      cleanup: this.store.cleanupChoice(userId),
      sendKey: this.store.sendKey(userId),
      sounds: this.store.soundTheme(userId),
      cleanupAvailable: this.#cleanupAvailable,
      models: {
        speech: this.#speechName,
        offline: 'Cohere Transcribe 2 Nano or Apple, on the Mac',
        fast: modelName(this.#model),
        careful: modelName(this.#carefulModel),
      },
    }
  }

  /**
   * A Mac's audio for a member who chose "On this Mac only" is refused (R8): a Mac app from before
   * the choice would otherwise still send it. The browser's own dictation isn't a Mac's.
   */
  refuseMacAudio(principal: Principal): void {
    if (this.store.speechChoice(principal.userId) === 'device') {
      throw new HotsauceError(
        'forbidden',
        'Your Dictate is set to “On this Mac only”. Update the Mac app, or change it in Dictate → Models.',
      )
    }
  }

  /**
   * Short-lived scoped ASR token so the Mac app can stream audio straight to Deepgram's nearest
   * edge without routing through the Hotsauce server. Returns null when direct streaming isn't
   * supported by the active transcriber or key (the Mac falls back to `/ws/dictation`).
   */
  async directToken(principal: Principal): Promise<{
    provider: 'deepgram'
    token: string
    expiresAt: string
    url: string
    model: string
    keyterms: string[]
  } | null> {
    this.refuseMacAudio(principal)
    if (!this.#tokenLimiter.take(principal.email)) {
      throw new HotsauceError(
        'rate_limited',
        'Too many token requests in the last minute; wait a moment',
      )
    }
    if (!this.#transcriber.grantDirectToken) return null
    const grant = await this.#transcriber.grantDirectToken({ ttlSeconds: 600 })
    if (!grant) return null
    return {
      provider: 'deepgram',
      token: grant.token,
      expiresAt: new Date(Date.now() + grant.expiresIn * 1000).toISOString(),
      url: 'wss://api.deepgram.com/v1/listen',
      model: DEEPGRAM_DICTATION_MODEL.id,
      keyterms: this.keyterms(principal),
    }
  }

  /**
   * Tidies text the Mac heard itself (R8): the same cleanup as a dictation, with the member's
   * choice and words, counted against their 30 a minute. Nothing is kept.
   */
  async cleanText(
    principal: Principal,
    req: CleanupContext & { text: string; dictationId?: string | undefined },
  ): Promise<DictateResult> {
    this.takeSlot(principal)
    const take = req.dictationId ? this.#takes.begin(principal.email, req.dictationId) : undefined
    return this.finish(principal, {
      transcript: req.text,
      durationMs: 0,
      asrMs: 0,
      bytes: 0,
      mode: req.mode,
      cleanup: req.cleanup,
      force: req.force,
      appName: req.appName,
      appBundle: req.appBundle,
      language: req.language,
      selectedText: req.selectedText,
      source: req.source ?? 'mac',
      via: 'text',
      take,
    })
  }

  /** Literal when the request asks for it or the member turned cleanup off (R3), unless forced. */
  #modeFor(principal: Principal, mode: DictationMode, force = false): DictationMode {
    if (mode === 'literal' || (!force && this.store.cleanupChoice(principal.userId) === 'off'))
      return 'literal'
    return mode === 'voice' && this.#writer ? 'voice' : 'clean'
  }

  /** The member's words then the team's, deduplicated. */
  dictionary(userId: string): string[] {
    const seen = new Set<string>()
    return [...this.store.words(userId), ...this.store.words('team')].filter((w) => {
      const key = w.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  /** The heard-as spellings for a member: theirs first, then the team's (H1, H3). */
  fixes(userId: string): WordFix[] {
    const seen = new Set<string>()
    const out: WordFix[] = []
    for (const scope of [userId, 'team']) {
      for (const [write, heard] of Object.entries(this.store.heardAs(scope))) {
        for (const h of heard) {
          const key = h.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          out.push({ heard: h, write })
        }
      }
    }
    return out
  }

  /** Voice snippets for a member: theirs first, then the team's (personal wins on a clash). */
  snippets(userId: string): DictationSnippet[] {
    const seen = new Set<string>()
    const out: DictationSnippet[] = []
    for (const scope of [userId, 'team']) {
      for (const s of this.store.snippets(scope)) {
        const key = s.trigger.replace(/\s+/g, ' ').trim().toLowerCase()
        if (key === '' || seen.has(key)) continue
        seen.add(key)
        out.push(s)
      }
    }
    return out
  }

  /** Counts one dictation against the member's 30 a minute; rate_limited past it. */
  takeSlot(principal: Principal): void {
    if (!this.#limiter.take(principal.email)) {
      throw new HotsauceError(
        'rate_limited',
        'Too many dictations in the last minute; wait a moment',
      )
    }
  }

  /** The words to bias recognition toward: the member's, then the team's, at most 100. */
  keyterms(principal: Principal): string[] {
    return this.dictionary(principal.userId).slice(0, MAX_KEYTERMS)
  }

  async dictate(principal: Principal, req: DictateRequest): Promise<DictateResult> {
    const asrStart = performance.now()
    const heard = await this.hear(principal, req)
    return this.finish(principal, {
      transcript: heard.text,
      durationMs: heard.durationMs,
      asrMs: Math.round(performance.now() - asrStart),
      bytes: req.audio.length,
      mode: req.mode,
      appName: req.appName,
      appBundle: req.appBundle,
      language: req.language,
      selectedText: req.selectedText,
      via: 'upload',
    })
  }

  /**
   * The transcript of one recording with the member's words, no cleanup: counted against their
   * 30 a minute, at most 15 MB and (for a WAV) 10 minutes. Hotsauce Tasks' Ramble uses it too.
   */
  async hear(
    principal: Principal,
    req: { audio: Uint8Array; mimeType: string; language?: string | undefined },
  ): Promise<{ text: string; durationMs: number }> {
    this.takeSlot(principal)
    if (req.audio.length === 0) throw new HotsauceError('bad_request', 'No audio was sent')
    if (req.audio.length > MAX_DICTATION_BYTES) {
      throw new HotsauceError('bad_request', 'A dictation can be at most 15 MB', { status: 413 })
    }
    if (req.mimeType.startsWith('audio/') && req.mimeType.includes('wav')) {
      const wav = readWav(req.audio)
      if (!wav) throw new HotsauceError('bad_request', 'That isn’t a WAV file this can read')
      if (wav.durationMs > MAX_DICTATION_MS) {
        throw new HotsauceError('bad_request', 'A dictation can be at most 10 minutes', {
          status: 413,
        })
      }
    }
    return this.#transcriber.transcribe(req.audio, {
      mimeType: req.mimeType,
      keyterms: this.keyterms(principal),
      language: req.language,
    })
  }

  /**
   * Everything after the transcript, shared by the upload and the stream: the cleanup (or its
   * short-utterance shortcut) and one line of timings in the log.
   */
  /**
   * Starts the cleanup of a transcript ahead of key-up (the stream calls it in pauses), so that if
   * nothing more is said, the result is ready when the key comes up. Null when there is nothing
   * to clean.
   */
  speculate(principal: Principal, transcript: string, context: CleanupContext): Speculation | null {
    const raw = transcript.trim()
    const hasSelection = Boolean(context.selectedText?.trim())
    if (
      this.#modeFor(principal, context.mode) !== 'clean' ||
      raw === '' ||
      (!hasSelection && skipsCleanup(raw, context.language, context.source))
    )
      return null
    return { transcript: raw, result: this.#clean(principal, raw, context) }
  }

  /**
   * Everything after the transcript, shared by the upload and the stream: the cleanup (or its
   * shortcut for plain dictations) and one line of timings in the log. A speculation made on
   * this exact transcript is used instead of a fresh cleanup.
   */
  async finish(
    principal: Principal,
    heard: CleanupContext & {
      transcript: string
      durationMs: number
      asrMs: number
      bytes: number
      via: 'upload' | 'stream' | 'text'
      /** One of several cleanups of one Mac dictation, which counts once (`TakeTallies`). */
      take?: Take | undefined
    },
    speculation?: Speculation | null,
    /** At most this long for the cleanup, then the words as heard (S5). */
    budgetMs?: number,
  ): Promise<DictateResult> {
    const raw = heard.transcript.trim()
    const style = styleForApp(
      { name: heard.appName, bundle: heard.appBundle },
      { chatNames: this.#chatNames },
    )
    const llmStart = performance.now()
    let cleanup: { text: string; cleaned: boolean; skipped: boolean }
    let speculated = false
    const force = Boolean(heard.force || heard.cleanup !== undefined)
    let matched: DictationCustomMode | null = null
    if (this.#modesResolver && (heard.appName || heard.appBundle)) {
      try {
        const modes = await this.#modesResolver(principal)
        matched = matchDictationMode(modes, { name: heard.appName, bundle: heard.appBundle })
      } catch {
        matched = null
      }
    }
    const defaultStarter = matched
      ? DEFAULT_DICTATION_MODES.find((d) => d.id === matched.id)
      : undefined
    const customInstructions = matched?.instructions.trim() || undefined
    // Treat as custom (bypassing short-utterance skip & speculation) when instructions differ from
    // the built-in starter OR when the matched app is not one of that starter's default apps.
    const appIsStarterDefault =
      defaultStarter !== undefined &&
      defaultStarter.apps.some(
        (a) =>
          a.toLowerCase() === (heard.appName?.trim().toLowerCase() ?? '') ||
          a.toLowerCase() === (heard.appBundle?.trim().toLowerCase() ?? ''),
      )
    const hasCustomModeInstructions = Boolean(
      customInstructions &&
        (customInstructions !== defaultStarter?.instructions || !appIsStarterDefault),
    )
    const effectiveHeard: typeof heard = matched
      ? {
          ...heard,
          // Only let an app mode override the base mode when the request came in on the default
          // 'clean' mode (and not a forced Try-again switch); explicit 'voice' or 'literal' stays respected.
          mode: !force && heard.mode === 'clean' ? matched.baseMode : heard.mode,
          customInstructions,
          hasCustomModeInstructions,
        }
      : heard
    if (effectiveHeard.force && effectiveHeard.mode !== 'literal') {
      if (!this.#cleanupAvailable) {
        throw new HotsauceError('not_configured', 'AI cleanup isn’t set up on this server.')
      }
      if (effectiveHeard.mode === 'voice' && !this.#writer) {
        throw new HotsauceError('not_configured', 'Write it out isn’t available on this server.')
      }
    }
    const mode =
      effectiveHeard.selectedText?.trim() && effectiveHeard.mode === 'voice' && !this.#writer
        ? 'literal'
        : this.#modeFor(principal, effectiveHeard.mode, force)
    if (mode === 'literal' || raw === '') {
      cleanup = { text: raw, cleaned: false, skipped: true }
    } else if (mode === 'voice') {
      // A writer that fails falls back to the cleanup: both inside the budget (S5).
      const voice = this.#voice(principal, raw, effectiveHeard, style)
      cleanup = budgetMs === undefined ? await voice : await this.#within(voice, raw, budgetMs)
    } else {
      speculated = !hasCustomModeInstructions && speculation?.transcript === raw
      const pending =
        speculated && speculation ? speculation.result : this.#clean(principal, raw, effectiveHeard)
      cleanup = budgetMs === undefined ? await pending : await this.#within(pending, raw, budgetMs)
    }
    // What the member waited for: with a speculation, only what was left of it after key-up.
    const llmMs = cleanup.skipped ? 0 : Math.round(performance.now() - llmStart)
    const result: DictateResult = {
      text: applySnippets(
        applyFixes(cleanup.text, this.fixes(principal.userId)),
        this.snippets(principal.userId),
      ),
      raw,
      cleaned: cleanup.cleaned,
      durationMs: heard.durationMs,
      ms: { asr: heard.asrMs, llm: llmMs },
      ...(matched ? { matchedMode: matched.name } : {}),
    }
    // Year in review's count of words (docs/PLAN-year-in-review.md R9); never the text.
    // Re-running an existing dictation (force: true) doesn't double-count words.
    if (!heard.force) {
      try {
        const words = wordCount(result.text)
        if (!heard.take) this.store.tally(principal.email, words)
        else this.#takes.tally(this.store, heard.take, words)
      } catch (err) {
        this.#log(
          `dictation: couldn't count words: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }
    // Timings only: never the audio or the text.
    this.#log(
      `dictation ${JSON.stringify({ audioMs: result.durationMs, bytes: heard.bytes, asrMs: result.ms.asr, llmMs, words: wordCount(raw), cleaned: result.cleaned, skipped: cleanup.skipped, speculated, mode, style, via: heard.via })}`,
    )
    return result
  }

  /** The cleanup if it is back within `budgetMs`; otherwise the words as heard (S5). */
  async #within(
    pending: Promise<{ text: string; cleaned: boolean; skipped: boolean }>,
    raw: string,
    budgetMs: number,
  ): Promise<{ text: string; cleaned: boolean; skipped: boolean }> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = Symbol('late')
    const answer = await Promise.race([
      pending,
      new Promise<typeof late>((resolve) => {
        timer = setTimeout(() => resolve(late), budgetMs)
      }),
    ]).finally(() => clearTimeout(timer))
    if (answer !== late) return answer
    // The cleanup never fails (cleanTranscript), so nothing is left unhandled.
    this.#log('dictation: cleanup ran past the stream budget; sending the words as heard')
    return { text: raw, cleaned: false, skipped: false }
  }

  /** Spoken points written out in the member's voice; the cleanup when that fails (R8). */
  async #voice(
    principal: Principal,
    raw: string,
    context: CleanupContext,
    style: DictationStyle,
  ): Promise<{ text: string; cleaned: boolean; skipped: boolean }> {
    const writer = this.#writer
    if (writer) {
      const place = style === 'chat' ? 'chat' : style === 'email' ? 'email' : 'comment'
      const spellings = [
        ...withHeardAs(this.dictionary(principal.userId), this.fixes(principal.userId)),
        ...this.snippets(principal.userId).map((s) => s.trigger),
      ]
      const selected = context.selectedText?.trim().slice(0, MAX_SELECTED_TEXT) || undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      const timedOut = Symbol('timed out')
      try {
        const answer = await Promise.race([
          writer(principal, raw, place, spellings, selected),
          new Promise<typeof timedOut>((resolve) => {
            timer = setTimeout(() => resolve(timedOut), this.#voiceTimeoutMs)
          }),
        ])
        if (answer === timedOut) {
          this.#log('dictation: write it out timed out; pasting the words as heard')
          return { text: raw, cleaned: false, skipped: false }
        }
        return { text: answer, cleaned: true, skipped: false }
      } catch (err) {
        this.#log(
          `dictation: write it out failed: ${err instanceof Error ? err.message : String(err)}`,
        )
        if (context.force || selected) return { text: raw, cleaned: false, skipped: false }
      } finally {
        clearTimeout(timer)
      }
    }
    return this.#clean(principal, raw, context)
  }

  /** The cleanup model, or the shortcut for a plain dictation. */
  async #clean(
    principal: Principal,
    raw: string,
    context: CleanupContext,
  ): Promise<{ text: string; cleaned: boolean; skipped: boolean }> {
    const dictionary = this.dictionary(principal.userId)
    const style = styleForApp(
      { name: context.appName, bundle: context.appBundle },
      { chatNames: this.#chatNames },
    )
    const selected = context.selectedText?.trim().slice(0, MAX_SELECTED_TEXT) || undefined
    const force = Boolean(context.force || context.cleanup !== undefined)
    if (
      !force &&
      !selected &&
      !context.hasCustomModeInstructions &&
      skipsCleanup(raw, context.language, context.source)
    ) {
      // Deepgram has punctuated it already and there's nothing to fix: the model would only add
      // latency (it was most of the wait).
      return { text: tidyShort(raw, style, dictionary), cleaned: false, skipped: true }
    }
    const choice = context.cleanup ?? this.store.cleanupChoice(principal.userId)
    const model = choice === 'careful' ? this.#carefulModel : this.#model
    const cleaned = await cleanTranscript(
      this.#llm,
      model,
      {
        transcript: raw,
        style,
        appName: context.appName,
        dictionary: [
          ...withHeardAs(dictionary, this.fixes(principal.userId)),
          ...this.snippets(principal.userId).map((s) => s.trigger),
        ],
        selectedText: selected,
        customInstructions: context.customInstructions,
      },
      undefined,
      undefined,
      choice === 'careful' ? 'medium' : 'low',
    )
    return { ...cleaned, skipped: false }
  }
}
