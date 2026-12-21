// MSW routes for `/api/dictation` (ARCHITECTURE §9.2): devices, word lists and models, in memory.

import { type AnyHandler, HttpResponse, http } from 'msw'
import type {
  CleanupChoice,
  DictationCustomMode,
  DictationDevice,
  DictationSnippet,
  SendKey,
  SpeechChoice,
} from '../api/dictation'
import { SOUND_THEMES, type SoundTheme } from '../lib/dictateSounds'
import type { FakeUser } from './fakeRepo'

type MockDictationMode = DictationCustomMode

const DEFAULT_MOCK_MODES: readonly MockDictationMode[] = [
  {
    id: 'coding',
    name: 'Coding',
    baseMode: 'clean',
    instructions:
      'Preserve file names, code identifiers, CLI flags, and technical terms exactly as spoken. No smart quotes or added flourishes.',
    apps: ['Cursor', 'Visual Studio Code', 'Xcode', 'Terminal', 'iTerm2', 'Ghostty', 'Warp', 'Zed'],
    enabled: true,
  },
  {
    id: 'email',
    name: 'Email',
    baseMode: 'clean',
    instructions:
      'Write complete, properly punctuated sentences separated into short, clear paragraphs.',
    apps: ['Mail', 'Gmail', 'Superhuman', 'Outlook', 'Spark'],
    enabled: true,
  },
  {
    id: 'chat',
    name: 'Chat',
    baseMode: 'clean',
    instructions:
      'Keep it short, casual, and conversational. Skip trailing periods on single short sentences.',
    apps: ['Slack', 'Messages', 'WhatsApp', 'Discord', 'Telegram', 'Signal'],
    enabled: true,
  },
]

const TEAM_SEED = [
  'Acme',
  'Hotsauce',
  'Ember',
  'Granola',
  'Clerk',
  'Deepgram',
  'Anthropic',
  'Claude',
]

/** The newest Mac app, as a server publishes it at /downloads/mac-app.json. */
export const MOCK_MAC_APP = { version: '0.26.0', build: '1300', reportsVersion: true }

export function dictationHandlers(opts: {
  principal: (request: Request) => FakeUser | Response
}): AnyHandler[] {
  const devices = new Map<string, Array<DictationDevice & { revoked?: boolean }>>()
  const words = new Map<string, string[]>([['team', [...TEAM_SEED]]])
  // "Also heard as" spellings, by list then word (docs/PLAN-dictate-punctuation-and-fixes.md).
  const heard = new Map<string, Record<string, string[]>>([['team', { Ember: ['Amber'] }]])
  const snippets = new Map<string, DictationSnippet[]>([
    ['team', [{ trigger: 'support link', expansion: 'https://hotsauce.work/help' }]],
  ])
  const cleanup = new Map<string, CleanupChoice>()
  const speech = new Map<string, SpeechChoice>()
  const sendKeys = new Map<string, SendKey>()
  const sounds = new Map<string, SoundTheme>()
  const history = new Map<
    string,
    Array<{ id: string; text: string; mode: 'clean' | 'literal' | 'voice'; createdAt: string }>
  >()
  const styles = new Map<string, string>()
  const customModes = new Map<string, MockDictationMode[]>()
  const dismissedSuggestions = new Map<string, Set<string>>()
  let next = 1
  // What a Hotsauce server with Deepgram and Anthropic keys answers (docs/PLAN-dictate-models.md).
  const settingsOf = (email: string) => ({
    speech: speech.get(email) ?? 'online',
    cleanup: cleanup.get(email) ?? 'fast',
    sendKey: sendKeys.get(email) ?? 'space',
    sounds: sounds.get(email) ?? 'soft',
    cleanupAvailable: true,
    models: {
      speech: 'Deepgram Nova-3',
      offline: 'Cohere Transcribe 2 Nano or Apple, on the Mac',
      fast: 'Claude Haiku 5.5',
      careful: 'Claude Sonnet 5.5',
    },
  })

  const authed =
    (
      resolve: (args: {
        request: Request
        user: FakeUser
        params: Record<string, unknown>
      }) => Response | Promise<Response>,
    ) =>
    ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
      const user = opts.principal(request)
      if (user instanceof Response) return user
      return resolve({ request, user, params })
    }

  const live = (email: string) => (devices.get(email) ?? []).filter((d) => !d.revoked)

  return [
    // The server's build includes the Mac app.
    http.head('/downloads/Hotsauce.dmg', () => new HttpResponse(null, { status: 200 })),
    http.head('/downloads/HotsauceVoice.dmg', () => new HttpResponse(null, { status: 200 })),
    // What the newest Mac app is (docs/PLAN-mac-version-and-whats-new.md, M2).
    http.get('/downloads/mac-app.json', () => HttpResponse.json(MOCK_MAC_APP)),
    http.get(
      '/api/dictation/devices',
      authed(({ request, user }) => {
        // Macs unless asked, as the server does (docs/PLAN-android.md R5).
        const kind = new URL(request.url).searchParams.get('kind') ?? 'mac'
        return HttpResponse.json(
          live(user.email)
            .filter((d) => kind === 'all' || (d.kind ?? 'mac') === kind)
            .map(({ id, kind, name, createdAt, lastUsedAt, appVersion }) => ({
              id,
              kind: kind ?? 'mac',
              name,
              createdAt,
              lastUsedAt,
              appVersion: appVersion ?? null,
            })),
        )
      }),
    ),
    http.post(
      '/api/dictation/devices',
      authed(async ({ request, user }) => {
        const { name, kind = 'mac' } = (await request.json()) as {
          name: string
          kind?: 'mac' | 'phone' | 'iphone'
        }
        const device = {
          id: `dev${next++}`,
          kind,
          name,
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        }
        devices.set(user.email, [device, ...(devices.get(user.email) ?? [])])
        const prefix = kind === 'phone' ? 'hpt_' : 'hdt_'
        return HttpResponse.json({ ...device, token: `${prefix}mock${device.id}` }, { status: 201 })
      }),
    ),
    http.delete(
      '/api/dictation/devices/:id',
      authed(({ user, params }) => {
        const device = live(user.email).find((d) => d.id === params.id)
        if (!device)
          return HttpResponse.json(
            { error: { code: 'not_found', message: 'No such device' } },
            { status: 404 },
          )
        device.revoked = true
        return new HttpResponse(null, { status: 204 })
      }),
    ),
    http.get(
      '/api/dictation/settings',
      authed(({ user }) => HttpResponse.json(settingsOf(user.email))),
    ),
    http.put(
      '/api/dictation/settings',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as {
          cleanup?: CleanupChoice
          speech?: SpeechChoice
          sendKey?: SendKey
          sounds?: SoundTheme
        }
        const okCleanup =
          body.cleanup === undefined || ['fast', 'careful', 'off'].includes(body.cleanup)
        const okSpeech = body.speech === undefined || ['online', 'device'].includes(body.speech)
        const okKey =
          body.sendKey === undefined || ['space', 'return', 'tab', 'off'].includes(body.sendKey)
        const okSounds = body.sounds === undefined || SOUND_THEMES.includes(body.sounds)
        const any = body.cleanup || body.speech || body.sendKey || body.sounds
        if (!okCleanup || !okSpeech || !okKey || !okSounds || !any)
          return HttpResponse.json(
            { error: { code: 'bad_request', message: 'Pick a speech or cleanup choice' } },
            { status: 400 },
          )
        if (body.cleanup) cleanup.set(user.email, body.cleanup)
        if (body.speech) speech.set(user.email, body.speech)
        if (body.sendKey) sendKeys.set(user.email, body.sendKey)
        if (body.sounds) sounds.set(user.email, body.sounds)
        return HttpResponse.json(settingsOf(user.email))
      }),
    ),
    http.get(
      '/api/dictation/words',
      authed(({ user }) => {
        const mine = words.get(user.email) ?? []
        const team = words.get('team') ?? []
        const dismissed = dismissedSuggestions.get(user.email) ?? new Set<string>()
        const known = new Set([...mine, ...team].map((w) => w.toLowerCase()))
        const suggestions = ['Rajiv', 'HavenReady'].filter(
          (w) => !known.has(w.toLowerCase()) && !dismissed.has(w.toLowerCase()),
        )
        return HttpResponse.json({
          mine,
          team,
          heardAs: { mine: heard.get(user.email) ?? {}, team: heard.get('team') ?? {} },
          snippets: { mine: snippets.get(user.email) ?? [], team: snippets.get('team') ?? [] },
          suggestions,
        })
      }),
    ),
    http.post(
      '/api/dictation/suggestions/dismiss',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as { word?: string }
        const word = body.word?.trim()
        if (word) {
          const set = dismissedSuggestions.get(user.email) ?? new Set<string>()
          set.add(word.toLowerCase())
          dismissedSuggestions.set(user.email, set)
        }
        return HttpResponse.json({ ok: true })
      }),
    ),
    http.get(
      '/api/dictation/history',
      authed(({ user }) => HttpResponse.json({ items: history.get(user.email) ?? [] })),
    ),
    http.post(
      '/api/dictation/history',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as {
          text: string
          mode?: 'clean' | 'literal' | 'voice'
        }
        const item = {
          id: `hist${next++}`,
          text: body.text.trim(),
          mode: body.mode ?? 'clean',
          createdAt: new Date().toISOString(),
        }
        const current = history.get(user.email) ?? []
        history.set(user.email, [item, ...current].slice(0, 50))
        return HttpResponse.json({ item }, { status: 201 })
      }),
    ),
    http.delete(
      '/api/dictation/history/:id',
      authed(({ user, params }) => {
        const current = history.get(user.email) ?? []
        history.set(
          user.email,
          current.filter((item) => item.id !== params.id),
        )
        return new HttpResponse(null, { status: 204 })
      }),
    ),
    http.delete(
      '/api/dictation/history',
      authed(({ user }) => {
        history.set(user.email, [])
        return new HttpResponse(null, { status: 204 })
      }),
    ),
    http.get(
      '/api/dictation/style',
      authed(({ user }) => HttpResponse.json({ style: styles.get(user.email) ?? '' })),
    ),
    http.put(
      '/api/dictation/style',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as { style?: string }
        const style = (body.style ?? '').trim()
        styles.set(user.email, style)
        return HttpResponse.json({ style })
      }),
    ),
    http.get(
      '/api/dictation/modes',
      authed(({ user }) => {
        const current =
          customModes.get(user.email) ??
          DEFAULT_MOCK_MODES.map((m) => ({ ...m, apps: [...m.apps] }))
        return HttpResponse.json({
          modes: current,
          defaults: DEFAULT_MOCK_MODES.map((m) => ({ ...m, apps: [...m.apps] })),
        })
      }),
    ),
    http.put(
      '/api/dictation/modes',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as { modes?: MockDictationMode[] }
        const next = Array.isArray(body.modes) ? body.modes : []
        customModes.set(user.email, next)
        return HttpResponse.json({
          modes: next,
          defaults: DEFAULT_MOCK_MODES.map((m) => ({ ...m, apps: [...m.apps] })),
        })
      }),
    ),
    http.put(
      '/api/dictation/snippets',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as {
          scope: 'mine' | 'team'
          snippets: DictationSnippet[]
        }
        const seen = new Set<string>()
        const list: DictationSnippet[] = []
        for (const s of body.snippets) {
          const trigger = s.trigger.replace(/\s+/g, ' ').trim()
          const expansion = s.expansion.replace(/\r\n/g, '\n').trim()
          if (!trigger || !expansion) continue
          const key = trigger.toLowerCase()
          if (seen.has(key)) {
            return HttpResponse.json(
              {
                error: {
                  code: 'bad_request',
                  message: `“${trigger}” is already in this snippet list`,
                },
              },
              { status: 400 },
            )
          }
          seen.add(key)
          list.push({ trigger, expansion })
        }
        const key = body.scope === 'team' ? 'team' : user.email
        snippets.set(key, list)
        return HttpResponse.json({ scope: body.scope, snippets: list })
      }),
    ),
    http.post(
      '/api/dictation/clean',
      authed(async ({ request }) => {
        const body = (await request.json()) as {
          text?: string
          mode?: 'clean' | 'literal' | 'voice'
          cleanup?: 'fast' | 'careful'
          app_name?: string
        }
        const raw = (body.text ?? '').trim()
        if (body.mode === 'literal') {
          return HttpResponse.json({ text: raw, raw, cleaned: false })
        }
        if (body.mode === 'voice') {
          const place = body.app_name ? ` for ${body.app_name}` : ''
          return HttpResponse.json({
            text: `Written out${place}: ${raw}`,
            raw,
            cleaned: true,
          })
        }
        const cleaned =
          raw.length > 0
            ? `${raw.charAt(0).toUpperCase()}${raw.slice(1)}${/[.!?]$/.test(raw) ? '' : '.'}`
            : ''
        return HttpResponse.json({
          text: body.cleanup === 'careful' ? `${cleaned} (careful)` : cleaned,
          raw,
          cleaned: true,
        })
      }),
    ),
    http.put(
      '/api/dictation/words/heard-as',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as {
          scope: 'mine' | 'team'
          word: string
          heard: string[]
        }
        const key = body.scope === 'team' ? 'team' : user.email
        const seen = new Set<string>([body.word.toLowerCase()])
        const list = body.heard
          .map((w) => w.trim())
          .filter((w) => w !== '' && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()))
        const lists = { ...(heard.get(key) ?? {}) }
        if (list.length) lists[body.word] = list
        else delete lists[body.word]
        heard.set(key, lists)
        return HttpResponse.json({ scope: body.scope, word: body.word, heard: list })
      }),
    ),
    http.put(
      '/api/dictation/words',
      authed(async ({ request, user }) => {
        const body = (await request.json()) as {
          scope: 'mine' | 'team'
          words?: string[]
          add?: string[]
        }
        const seen = new Set<string>()
        const current = words.get(body.scope === 'team' ? 'team' : user.email) ?? []
        const list = (body.words ?? [...current, ...(body.add ?? [])])
          .map((w) => w.trim())
          .filter((w) => w !== '' && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()))
        const key = body.scope === 'team' ? 'team' : user.email
        words.set(key, list)
        // A removed word's spellings go with it, as on the server.
        heard.set(
          key,
          Object.fromEntries(
            Object.entries(heard.get(key) ?? {}).filter(([w]) => list.includes(w)),
          ),
        )
        return HttpResponse.json({ scope: body.scope, words: list })
      }),
    ),
  ]
}
