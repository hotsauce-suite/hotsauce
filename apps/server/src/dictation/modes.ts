// Reusable per-app Dictation Modes (Coding, Email, Chat, and custom modes),
// persisted in each member's personal Git space at `.hearth/dictation/modes.json`.

import type { Principal } from '../auth/index.js'
import { randomId } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import type { Author, GitStore } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import type { SpaceService } from '../spaces/index.js'
import type { DictationPersonalCache } from './personal-cache.js'
import type { DictationMode } from './service.js'

export const MODES_PATH = '.hearth/dictation/modes.json'
export const MAX_CUSTOM_MODES = 20
export const MAX_MODE_NAME_CHARS = 60
export const MAX_MODE_INSTRUCTIONS_CHARS = 1_000
export const MAX_MODE_APPS = 30
export const MAX_MODE_APP_CHARS = 120

export interface DictationCustomMode {
  id: string
  name: string
  baseMode: DictationMode
  instructions: string
  /** Mac app names (e.g. "Cursor", "Slack") or bundle IDs (e.g. "com.apple.mail"). */
  apps: string[]
  enabled: boolean
}

export const DEFAULT_DICTATION_MODES: readonly DictationCustomMode[] = [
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

export function defaultDictationModes(): DictationCustomMode[] {
  return DEFAULT_DICTATION_MODES.map((m) => ({ ...m, apps: [...m.apps] }))
}

export interface DictationModesDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  afterCommit?: (space: string) => Promise<void>
  /** Saves a git read per dictation; pass the same one to reads and writes. */
  cache?: DictationPersonalCache
}

async function personalSpaceOf(deps: DictationModesDeps, principal: Principal): Promise<string> {
  const space = (await deps.spaces.visibleSpaces(principal)).find((s) => s.kind === 'personal')
  if (!space) {
    throw new HotsauceError('forbidden', 'Your personal space is not available right now')
  }
  return space.name
}

function cleanAppEntry(raw: string): string {
  return raw
    .replace(/[\r\n<>]/g, '')
    .trim()
    .slice(0, MAX_MODE_APP_CHARS)
}

export function sanitizeModes(input: readonly DictationCustomMode[]): DictationCustomMode[] {
  const seenIds = new Set<string>()
  const out: DictationCustomMode[] = []
  for (const raw of input) {
    if (out.length >= MAX_CUSTOM_MODES) break
    const name = raw.name
      .replace(/[\r\n<>]/g, '')
      .trim()
      .slice(0, MAX_MODE_NAME_CHARS)
    if (!name) continue
    const baseMode: DictationMode =
      raw.baseMode === 'literal' || raw.baseMode === 'voice' ? raw.baseMode : 'clean'
    const instructions = raw.instructions
      .replace(/\r\n/g, '\n')
      .trim()
      .slice(0, MAX_MODE_INSTRUCTIONS_CHARS)
    const seenApps = new Set<string>()
    const apps: string[] = []
    for (const a of raw.apps) {
      const cleaned = cleanAppEntry(a)
      if (!cleaned) continue
      const key = cleaned.toLowerCase()
      if (seenApps.has(key)) continue
      seenApps.add(key)
      apps.push(cleaned)
      if (apps.length >= MAX_MODE_APPS) break
    }
    let id = raw.id
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
    if (!id || seenIds.has(id)) id = randomId()
    seenIds.add(id)
    out.push({
      id,
      name,
      baseMode,
      instructions,
      apps,
      enabled: raw.enabled !== false,
    })
  }
  return out
}

export function parseDictationModes(raw: string): DictationCustomMode[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return null
    const candidates: DictationCustomMode[] = []
    for (const row of parsed) {
      if (!row || typeof row !== 'object') continue
      const item = row as Record<string, unknown>
      if (typeof item.name !== 'string') continue
      const apps = Array.isArray(item.apps)
        ? item.apps.filter((a): a is string => typeof a === 'string')
        : []
      candidates.push({
        id: typeof item.id === 'string' ? item.id : '',
        name: item.name,
        baseMode:
          item.baseMode === 'literal' || item.baseMode === 'voice' ? item.baseMode : 'clean',
        instructions: typeof item.instructions === 'string' ? item.instructions : '',
        apps,
        enabled: item.enabled !== false,
      })
    }
    return sanitizeModes(candidates)
  } catch {
    return null
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function appMatchesEntry(
  app: { name?: string | undefined; bundle?: string | undefined },
  entry: string,
): boolean {
  const needle = entry.trim().toLowerCase()
  if (!needle) return false
  const bundle = app.bundle?.trim().toLowerCase() ?? ''
  const name = app.name?.trim().toLowerCase() ?? ''
  if (bundle && bundle === needle) return true
  if (!name) return false
  if (name === needle) return true
  // Whole-word match on app name so a browser PWA named "Slack" or "Gmail" matches cleanly.
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`).test(name)
}

/**
 * Finds the first enabled mode whose app list matches the focused Mac app's bundle ID or name.
 */
export function matchDictationMode(
  modes: readonly DictationCustomMode[],
  app: { name?: string | undefined; bundle?: string | undefined },
): DictationCustomMode | null {
  if (!app.name?.trim() && !app.bundle?.trim()) return null
  for (const mode of modes) {
    if (!mode.enabled || mode.apps.length === 0) continue
    if (mode.apps.some((entry) => appMatchesEntry(app, entry))) return mode
  }
  return null
}

const modeWrites = new KeyedMutex()

function nullIfMissing(err: unknown): null {
  if (err instanceof HotsauceError && err.code === 'not_found') return null
  throw err
}

/** Reads the member's saved modes, or returns the built-in starters if none have been saved yet. */
export async function readDictationModes(
  deps: DictationModesDeps,
  principal: Principal,
): Promise<DictationCustomMode[]> {
  try {
    const space = await personalSpaceOf(deps, principal)
    const load = async () => (await deps.git.readFile(space, MODES_PATH)).content
    const content = deps.cache
      ? await deps.cache.read(space, MODES_PATH, () => load().catch(nullIfMissing))
      : await load()
    if (content === null) return defaultDictationModes()
    return parseDictationModes(content) ?? defaultDictationModes()
  } catch (err) {
    if (err instanceof HotsauceError && (err.code === 'not_found' || err.code === 'forbidden')) {
      return defaultDictationModes()
    }
    throw err
  }
}

export async function writeDictationModes(
  deps: DictationModesDeps,
  principal: Principal,
  author: Author,
  modes: readonly DictationCustomMode[],
): Promise<DictationCustomMode[]> {
  const space = await personalSpaceOf(deps, principal)
  const sanitized = sanitizeModes(modes)
  const content = `${JSON.stringify(sanitized, null, 2)}\n`
  await modeWrites.run(space, async () => {
    await deps.git.commit(space, {
      author,
      message: 'dictate: update per-app modes',
      changes: [{ path: MODES_PATH, content }],
    })
    deps.cache?.clear(space, MODES_PATH)
    if (deps.afterCommit) await deps.afterCommit(space)
  })
  return sanitized
}
