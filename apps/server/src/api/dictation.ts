import { Hono } from 'hono'
import { z } from 'zod'
import { shownEmailOf } from '../auth/index.js'
import {
  addQuickHistory,
  clearQuickHistory,
  deleteQuickHistoryItem,
  listQuickHistory,
  MAX_HISTORY_TEXT,
  MAX_STYLE_CHARS,
  readWritingStyle,
  writeWritingStyle,
} from '../dictation/history.js'
import {
  CLEANUP_CHOICES,
  DEVICE_KINDS,
  DICTATION_MIME_TYPES,
  defaultDictationModes,
  MAX_CUSTOM_MODES,
  MAX_HEARD_AS_PER_WORD,
  MAX_MODE_APP_CHARS,
  MAX_MODE_APPS,
  MAX_MODE_INSTRUCTIONS_CHARS,
  MAX_MODE_NAME_CHARS,
  MAX_SELECTED_TEXT,
  MAX_SNIPPET_EXPANSION_LENGTH,
  MAX_SNIPPET_TRIGGER_LENGTH,
  MAX_SNIPPETS_PER_LIST,
  MAX_WORD_LENGTH,
  MAX_WORDS_PER_LIST,
  readDictationModes,
  SEND_KEYS,
  SOUND_THEMES,
  SPEECH_CHOICES,
  writeDictationModes,
} from '../dictation/index.js'
import {
  dismissWordSuggestion,
  extractWordSuggestions,
  readDismissedSuggestions,
} from '../dictation/suggestions.js'
import { HotsauceError } from '../errors.js'
import { type AppDeps, type AppEnv, authorOf } from './env.js'
import { sessionOnly } from './tokens.js'
import { valid } from './validate.js'

const WordList = z
  .array(
    z
      .string()
      .max(MAX_WORD_LENGTH)
      .refine((w) => !/[\r\n<>]/.test(w), 'a word has no line breaks or angle brackets'),
  )
  .max(MAX_WORDS_PER_LIST)

const SnippetList = z
  .array(
    z.strictObject({
      trigger: z
        .string()
        .trim()
        .min(1)
        .max(MAX_SNIPPET_TRIGGER_LENGTH)
        .refine(
          (t) => !/[\r\n<>]/.test(t),
          'a trigger phrase has no line breaks or angle brackets',
        ),
      expansion: z.string().trim().min(1).max(MAX_SNIPPET_EXPANSION_LENGTH),
    }),
  )
  .max(MAX_SNIPPETS_PER_LIST)

/** A dictation's id (the Mac sends a UUID): letters, digits and dashes, 8 to 64 of them. */
const DICTATION_ID = /^[A-Za-z0-9-]{8,64}$/

// A long dictation is a few thousand words; anything far longer isn't one.
const MAX_CLEAN_TEXT = 40_000
// Base64 of 4,000 UTF-8 characters (worst case 4 bytes/char = 16 KB raw ≈ 22 KB base64).
const MAX_SELECTED_HEADER_BYTES = 24_000

/**
 * Decodes the Mac's UTF-8 Base64 `X-Hotsauce-Selected-Text` header (docs/PLAN-dictate-selected-text.md).
 * Sent as a header so older servers with strict JSON body checks ignore it safely.
 */
function decodeSelectedTextHeader(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_SELECTED_HEADER_BYTES) return undefined
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return undefined
  const text = Buffer.from(trimmed, 'base64').toString('utf8').trim()
  if (!text) return undefined
  return text.slice(0, MAX_SELECTED_TEXT)
}

/** The Mac's `X-Hotsauce-Dictation-Id`; one that doesn't fit is ignored, never a failed cleanup. */
function dictationIdHeader(raw: string | undefined): string | undefined {
  const id = raw?.trim()
  return id && DICTATION_ID.test(id) ? id : undefined
}

const CleanBody = z.strictObject({
  text: z.string().max(MAX_CLEAN_TEXT),
  mode: z.enum(['clean', 'literal', 'voice']).default('clean'),
  cleanup: z.enum(['fast', 'careful']).optional(),
  force: z.boolean().optional(),
  app_name: z.string().max(200).optional(),
  app_bundle: z.string().max(200).optional(),
  language: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/)
    .optional(),
  engine: z.enum(['apple', 'model']).optional(),
  selected_text: z.string().max(MAX_SELECTED_TEXT).optional(),
  // One id for every cleanup of one dictation, early or final, so Year in review counts it once.
  dictation_id: z.string().regex(DICTATION_ID).optional(),
})

const M4A_TYPES = new Set(['audio/x-m4a', 'audio/m4a'])
const UNTYPED = new Set(['', 'application/octet-stream'])
/** An MP4 file starts with its `ftyp` box: four bytes of length, then "ftyp". */
const isMp4 = (b: Uint8Array) =>
  b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70

const TranscribeQuery = z.object({
  mode: z.enum(['clean', 'literal', 'voice']).default('clean'),
  app_name: z.string().max(200).optional(),
  app_bundle: z.string().max(200).optional(),
  language: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/)
    .optional(),
})

/**
 * Hotsauce Dictate (ARCHITECTURE §9.2). `transcribe`, `GET` and `PUT words` and `DELETE devices/self`
 * also take a device token (the middleware allows it there only); the other device routes need a session.
 */
export function dictationRoutes(deps: AppDeps) {
  const { dictation } = deps
  const { store } = dictation
  return (
    new Hono<AppEnv>()
      .basePath('/dictation')
      .post('/transcribe', valid('query', TranscribeQuery), async (c) => {
        const query = c.req.valid('query')
        const sent = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
        const audio = new Uint8Array(await c.req.arrayBuffer())
        // Apple Shortcuts labels Record Audio's file m4a, or sends no type at all: the same MP4
        // audio, which says so in its first box (PLAN-iphone-dictation R3).
        const mimeType =
          M4A_TYPES.has(sent) || (UNTYPED.has(sent) && isMp4(audio)) ? 'audio/mp4' : sent
        if (!(DICTATION_MIME_TYPES as readonly string[]).includes(mimeType)) {
          throw new HotsauceError(
            'bad_request',
            'Send the audio as audio/wav, audio/mp4 or audio/webm',
            {
              status: 415,
            },
          )
        }
        // A Mac must keep this member's audio to itself (R8); the browser's own dictation and an
        // iPhone may send it (PLAN-iphone-dictation R4).
        if (c.get('deviceKind') === 'mac') dictation.refuseMacAudio(c.get('principal'))
        const selectedText = decodeSelectedTextHeader(c.req.header('x-hotsauce-selected-text'))
        const result = await dictation.dictate(c.get('principal'), {
          audio,
          mimeType: mimeType.includes('wav') ? 'audio/wav' : mimeType,
          mode: query.mode,
          appName: query.app_name,
          appBundle: query.app_bundle,
          language: query.language,
          selectedText,
        })
        c.header('Cache-Control', 'no-store')
        return c.json(result)
      })
      // Text the Mac heard itself, tidied the same way (docs/PLAN-dictate-models.md, R8).
      .post('/clean', valid('json', CleanBody), async (c) => {
        const body = c.req.valid('json')
        const engine = body.engine ?? c.req.header('x-hotsauce-speech-engine')?.trim().toLowerCase()
        const selectedText =
          body.selected_text?.trim() ||
          decodeSelectedTextHeader(c.req.header('x-hotsauce-selected-text'))
        const result = await dictation.cleanText(c.get('principal'), {
          text: body.text,
          mode: body.mode,
          cleanup: body.cleanup,
          force: body.force,
          appName: body.app_name,
          appBundle: body.app_bundle,
          language: body.language,
          source: engine === 'model' ? 'mac-model' : 'mac',
          selectedText,
          // The Mac sends it as a header, which an older server's strict body check ignores.
          dictationId:
            body.dictation_id ?? dictationIdHeader(c.req.header('x-hotsauce-dictation-id')),
        })
        c.header('Cache-Control', 'no-store')
        return c.json(result)
      })
      // Short-lived scoped ASR token so the Mac app can stream directly to Deepgram's edge.
      .post('/direct-token', async (c) => {
        const grant = await dictation.directToken(c.get('principal'))
        c.header('Cache-Control', 'no-store')
        if (!grant) {
          throw new HotsauceError('not_found', 'Direct dictation is not available', { status: 404 })
        }
        return c.json(grant)
      })
      // The models in use and the member's choices (docs/PLAN-dictate-models.md, R1, R2, R7).
      .get('/settings', (c) => c.json(dictation.settings(c.get('principal').userId)))
      .put(
        '/settings',
        valid(
          'json',
          z
            .strictObject({
              cleanup: z.enum(CLEANUP_CHOICES).optional(),
              speech: z.enum(SPEECH_CHOICES).optional(),
              sendKey: z.enum(SEND_KEYS).optional(),
              sounds: z.enum(SOUND_THEMES).optional(),
            })
            .refine(
              (b) => b.cleanup || b.speech || b.sendKey || b.sounds,
              'Send cleanup, speech, sendKey or sounds',
            ),
        ),
        (c) => {
          const { userId } = c.get('principal')
          const body = c.req.valid('json')
          if (body.cleanup) store.setCleanupChoice(userId, body.cleanup)
          if (body.speech) store.setSpeechChoice(userId, body.speech)
          if (body.sendKey) store.setSendKey(userId, body.sendKey)
          if (body.sounds) store.setSoundTheme(userId, body.sounds)
          return c.json(dictation.settings(userId))
        },
      )
      .get('/words', async (c) => {
        const principal = c.get('principal')
        const { userId } = principal
        const mine = store.words(userId)
        const team = store.words('team')
        let suggestions: string[] = []
        // Only browser sessions need UI suggestions; connected Macs skip calendar/index reads.
        if (!c.get('deviceId')) {
          try {
            const now = Date.now()
            const day = 86_400_000
            const [events, visible, dismissed] = await Promise.all([
              deps.meetings.calendar
                .upcoming(principal, {
                  from: new Date(now - 14 * day).toISOString(),
                  to: new Date(now + 14 * day).toISOString(),
                })
                .catch(() => []),
              deps.spaces.visibleSpaces(principal).catch(() => []),
              readDismissedSuggestions(
                { git: deps.git, spaces: deps.spaces, cache: deps.fileCache },
                principal,
              ).catch(() => []),
            ])
            const meetings = visible.flatMap((s) =>
              deps.index
                .listFiles({ space: s.name, kind: 'meeting', prefix: 'meetings/' })
                .map((f) => {
                  const fm = (f.frontmatter ?? {}) as {
                    title?: unknown
                    attendees?: unknown
                    companies?: unknown
                  }
                  return {
                    ...(typeof fm.title === 'string' ? { title: fm.title } : {}),
                    attendees: Array.isArray(fm.attendees) ? fm.attendees.map(String) : [],
                    companies: Array.isArray(fm.companies) ? fm.companies.map(String) : [],
                  }
                }),
            )
            suggestions = extractWordSuggestions({
              events,
              meetings,
              existing: [...mine, ...team],
              dismissed,
            })
          } catch {
            suggestions = []
          }
        }
        // `account` lets a Mac show whose Hotsauce it is connecting to.
        return c.json({
          mine,
          team,
          heardAs: { mine: store.heardAs(userId), team: store.heardAs('team') },
          // Flat, the member's first: what the Mac applies when it writes a dictation up alone (H6).
          fixes: dictation.fixes(userId),
          snippets: { mine: store.snippets(userId), team: store.snippets('team') },
          // Flat, the member's first: what the Mac applies offline (docs/PLAN-dictate-voice-snippets.md R4).
          snippetList: dictation.snippets(userId),
          suggestions,
          account: shownEmailOf(principal),
        })
      })
      .post(
        '/suggestions/dismiss',
        valid('json', z.strictObject({ word: z.string().trim().min(1).max(MAX_WORD_LENGTH) })),
        async (c) => {
          const principal = sessionOnly(c.get('principal'))
          await dismissWordSuggestion(
            {
              git: deps.git,
              spaces: deps.spaces,
              afterCommit: (space) => deps.syncer.afterHeadChanged(space),
              cache: deps.fileCache,
            },
            principal,
            authorOf(principal),
            c.req.valid('json').word,
          )
          return c.body(null, 204)
        },
      )
      .put(
        '/snippets',
        valid(
          'json',
          z.strictObject({
            scope: z.enum(['mine', 'team']),
            snippets: SnippetList,
          }),
        ),
        (c) => {
          const body = c.req.valid('json')
          const { userId, email } = c.get('principal')
          const saved = store.setSnippets(body.scope === 'team' ? 'team' : userId, body.snippets)
          if (body.scope === 'team') {
            console.log(
              `dictation team snippets edited by ${email}${c.get('deviceId') ? ` (device ${c.get('deviceId')})` : ''}`,
            )
          }
          return c.json({ scope: body.scope, snippets: saved })
        },
      )
      .put(
        '/words/heard-as',
        valid(
          'json',
          z.strictObject({
            scope: z.enum(['mine', 'team']),
            word: z.string().trim().min(1).max(MAX_WORD_LENGTH),
            heard: WordList.max(MAX_HEARD_AS_PER_WORD * 2),
          }),
        ),
        (c) => {
          const body = c.req.valid('json')
          const { userId, email } = c.get('principal')
          const heard = store.setHeardAs(
            body.scope === 'team' ? 'team' : userId,
            body.word,
            body.heard,
          )
          if (body.scope === 'team') {
            console.log(
              `dictation team words edited by ${email}${c.get('deviceId') ? ` (device ${c.get('deviceId')})` : ''}`,
            )
          }
          return c.json({ scope: body.scope, word: body.word, heard })
        },
      )
      .put(
        '/words',
        valid(
          'json',
          z.union([
            // The whole list (the web page), or edits applied to the list as it is now (the Mac).
            z.object({ scope: z.enum(['mine', 'team']), words: WordList }),
            // Strict, so a bad `words` list is refused rather than read as an empty edit.
            z.strictObject({
              scope: z.enum(['mine', 'team']),
              add: WordList.optional(),
              remove: WordList.optional(),
            }),
          ]),
        ),
        (c) => {
          const body = c.req.valid('json')
          const { userId, email } = c.get('principal')
          const scope = body.scope === 'team' ? 'team' : userId
          const saved =
            'words' in body ? store.setWords(scope, body.words) : store.editWords(scope, body)
          // The team list shapes everyone's dictations: note who changed it (never the words).
          if (body.scope === 'team') {
            console.log(
              `dictation team words edited by ${email}${c.get('deviceId') ? ` (device ${c.get('deviceId')})` : ''}`,
            )
          }
          return c.json({ scope: body.scope, words: saved })
        },
      )
      // Macs unless asked: the web's Mac checks (Getting started, Today, the Mac app page) read
      // this list as "this member's Macs". `?kind=phone` or `all` for phones (PLAN-android R5).
      .get(
        '/devices',
        valid('query', z.object({ kind: z.enum([...DEVICE_KINDS, 'all']).default('mac') })),
        (c) => {
          const principal = sessionOnly(c.get('principal'))
          const { kind } = c.req.valid('query')
          const devices = store
            .listDevices(principal.userId)
            .filter((d) => kind === 'all' || d.kind === kind)
          return c.json(
            devices.map(({ id, kind, name, createdAt, lastUsedAt, appVersion }) => ({
              id,
              kind,
              name,
              createdAt,
              lastUsedAt,
              appVersion,
            })),
          )
        },
      )
      .post(
        '/devices',
        valid(
          'json',
          z.object({
            name: z.string().trim().min(1).max(80),
            // A phone for the Android app's widgets (docs/PLAN-android.md R5), an iPhone dictating
            // through Shortcuts (docs/PLAN-iphone-dictation.md R1); a Mac otherwise.
            kind: z.enum(DEVICE_KINDS).default('mac'),
            recording: z.boolean().default(false),
          }),
        ),
        (c) => {
          const principal = sessionOnly(c.get('principal'))
          const { name, kind, recording } = c.req.valid('json')
          const { device, token } = store.createDevice(principal, name, kind, recording)
          c.header('Cache-Control', 'no-store')
          return c.json(
            {
              id: device.id,
              kind: device.kind,
              name: device.name,
              createdAt: device.createdAt,
              lastUsedAt: null,
              appVersion: null,
              token,
            },
            201,
          )
        },
      )
      .delete('/devices/:id', (c) => {
        // `self` is the calling device, for a Mac that disconnects or reconnects itself.
        const isSelf = c.req.param('id') === 'self'
        const principal = isSelf ? c.get('principal') : sessionOnly(c.get('principal'))
        const id = isSelf ? c.get('deviceId') : c.req.param('id')
        if (!id)
          throw new HotsauceError(
            'bad_request',
            'Only a connected Mac or phone can disconnect itself',
          )
        store.revokeDevice(principal.userId, id)
        return c.body(null, 204)
      })
      .get('/history', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        const items = await listQuickHistory({ git: deps.git, spaces: deps.spaces }, principal)
        return c.json({ items })
      })
      .post(
        '/history',
        valid(
          'json',
          z.strictObject({
            text: z.string().trim().min(1).max(MAX_HISTORY_TEXT),
            mode: z.enum(['clean', 'literal', 'voice']).default('clean'),
          }),
        ),
        async (c) => {
          const principal = sessionOnly(c.get('principal'))
          const body = c.req.valid('json')
          const item = await addQuickHistory(
            {
              git: deps.git,
              spaces: deps.spaces,
              afterCommit: (space) => deps.syncer.afterHeadChanged(space),
            },
            principal,
            authorOf(principal),
            body,
          )
          return c.json({ item }, 201)
        },
      )
      .delete('/history/:id', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        await deleteQuickHistoryItem(
          {
            git: deps.git,
            spaces: deps.spaces,
            afterCommit: (space) => deps.syncer.afterHeadChanged(space),
          },
          principal,
          authorOf(principal),
          c.req.param('id'),
        )
        return c.body(null, 204)
      })
      .delete('/history', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        await clearQuickHistory(
          {
            git: deps.git,
            spaces: deps.spaces,
            afterCommit: (space) => deps.syncer.afterHeadChanged(space),
          },
          principal,
          authorOf(principal),
        )
        return c.body(null, 204)
      })
      .get('/style', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        const style = await readWritingStyle(
          { git: deps.git, spaces: deps.spaces, cache: deps.fileCache },
          principal,
        )
        return c.json({ style })
      })
      .put(
        '/style',
        valid('json', z.strictObject({ style: z.string().max(MAX_STYLE_CHARS) })),
        async (c) => {
          const principal = sessionOnly(c.get('principal'))
          const style = await writeWritingStyle(
            {
              git: deps.git,
              spaces: deps.spaces,
              cache: deps.fileCache,
              afterCommit: (space) => deps.syncer.afterHeadChanged(space),
            },
            principal,
            authorOf(principal),
            c.req.valid('json').style,
          )
          return c.json({ style })
        },
      )
      .get('/modes', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        const modes = await readDictationModes(
          { git: deps.git, spaces: deps.spaces, cache: deps.fileCache },
          principal,
        )
        return c.json({ modes, defaults: defaultDictationModes() })
      })
      .put(
        '/modes',
        valid(
          'json',
          z.strictObject({
            modes: z
              .array(
                z.strictObject({
                  id: z.string().max(60),
                  name: z
                    .string()
                    .trim()
                    .min(1)
                    .max(MAX_MODE_NAME_CHARS)
                    .refine(
                      (n) => !/[\r\n<>]/.test(n),
                      'a mode name has no line breaks or angle brackets',
                    ),
                  baseMode: z.enum(['clean', 'literal', 'voice']),
                  instructions: z.string().max(MAX_MODE_INSTRUCTIONS_CHARS),
                  apps: z
                    .array(
                      z
                        .string()
                        .trim()
                        .min(1)
                        .max(MAX_MODE_APP_CHARS)
                        .refine(
                          (a) => !/[\r\n<>]/.test(a),
                          'an app name has no line breaks or angle brackets',
                        ),
                    )
                    .max(MAX_MODE_APPS),
                  enabled: z.boolean(),
                }),
              )
              .max(MAX_CUSTOM_MODES),
          }),
        ),
        async (c) => {
          const principal = sessionOnly(c.get('principal'))
          const modes = await writeDictationModes(
            {
              git: deps.git,
              spaces: deps.spaces,
              cache: deps.fileCache,
              afterCommit: (space) => deps.syncer.afterHeadChanged(space),
            },
            principal,
            authorOf(principal),
            c.req.valid('json').modes,
          )
          return c.json({ modes, defaults: defaultDictationModes() })
        },
      )
  )
}
