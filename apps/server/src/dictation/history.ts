// Synced Quick Dictate history (last 50 entries) and optional "How I write" style note,
// persisted in each member's personal Git space (docs/PLAN-hotsauce-voice.md R7 & R8).

import type { Principal } from '../auth/index.js'
import { randomId } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import type { Author, GitStore } from '../git/index.js'
import { KeyedMutex } from '../git/mutex.js'
import type { SpaceService } from '../spaces/index.js'
import type { DictationPersonalCache } from './personal-cache.js'

export const HISTORY_PATH = '.hearth/dictation/history.json'
export const STYLE_PATH = '.hearth/dictation/style.md'
export const MAX_HISTORY_ITEMS = 50
export const MAX_HISTORY_TEXT = 20_000
export const MAX_STYLE_CHARS = 1_500

export type QuickDictationMode = 'clean' | 'literal' | 'voice'

export interface QuickDictationItem {
  id: string
  text: string
  mode: QuickDictationMode
  createdAt: string
}

export interface DictationPersonalDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  afterCommit?: (space: string) => Promise<void>
  now?: () => Date
  /** Saves a git read of the writing style note; pass the same one to reads and writes. */
  cache?: DictationPersonalCache
}

async function personalSpaceOf(deps: DictationPersonalDeps, principal: Principal): Promise<string> {
  const space = (await deps.spaces.visibleSpaces(principal)).find((s) => s.kind === 'personal')
  if (!space) {
    throw new HotsauceError('forbidden', 'Your personal space is not available right now')
  }
  return space.name
}

export function parseHistory(raw: string): QuickDictationItem[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: QuickDictationItem[] = []
    for (const row of parsed) {
      if (!row || typeof row !== 'object') continue
      const item = row as Record<string, unknown>
      if (typeof item.id !== 'string' || typeof item.text !== 'string') continue
      const mode: QuickDictationMode =
        item.mode === 'literal' || item.mode === 'voice' ? item.mode : 'clean'
      const createdAt =
        typeof item.createdAt === 'string' ? item.createdAt : new Date(0).toISOString()
      out.push({ id: item.id, text: item.text, mode, createdAt })
      if (out.length >= MAX_HISTORY_ITEMS) break
    }
    return out
  } catch {
    return []
  }
}

const historyWrites = new KeyedMutex()

async function snapshot(deps: DictationPersonalDeps, space: string) {
  try {
    const file = await deps.git.readFile(space, HISTORY_PATH)
    const items = parseHistory(file.content)
    // A damaged history must not silently become an empty history on the next write.
    const rows: unknown = JSON.parse(file.content)
    if (!Array.isArray(rows) || rows.length !== items.length) {
      throw new HotsauceError('internal', 'Could not read dictation history')
    }
    return { items, blobOid: file.blobOid }
  } catch (err) {
    if (err instanceof HotsauceError && err.code === 'not_found') {
      return { items: [], blobOid: null }
    }
    throw err
  }
}

export async function listQuickHistory(
  deps: DictationPersonalDeps,
  principal: Principal,
): Promise<QuickDictationItem[]> {
  return (await snapshot(deps, await personalSpaceOf(deps, principal))).items
}

async function updateHistory(
  deps: DictationPersonalDeps,
  principal: Principal,
  author: Author,
  message: string,
  change: (items: QuickDictationItem[]) => QuickDictationItem[],
) {
  const space = await personalSpaceOf(deps, principal)
  await historyWrites.run(space, async () => {
    // Another instance or a Git push can still change the file between read and commit.
    for (let attempt = 0; ; attempt++) {
      const { items, blobOid } = await snapshot(deps, space)
      const next = change(items)
      if (next === items) return
      try {
        await deps.git.commit(space, {
          author,
          message,
          guards: [{ path: HISTORY_PATH, blobOid }],
          changes: [{ path: HISTORY_PATH, content: `${JSON.stringify(next, null, 2)}\n` }],
        })
      } catch (err) {
        if (err instanceof HotsauceError && err.code === 'conflict' && attempt < 3) continue
        throw err
      }
      await deps.afterCommit?.(space)
      return
    }
  })
}

export async function addQuickHistory(
  deps: DictationPersonalDeps,
  principal: Principal,
  author: Author,
  input: { text: string; mode: QuickDictationMode },
): Promise<QuickDictationItem> {
  const text = input.text.trim()
  if (!text) throw new HotsauceError('bad_request', 'Dictation text is empty')
  if (text.length > MAX_HISTORY_TEXT) {
    throw new HotsauceError(
      'bad_request',
      `Dictation text is limited to ${MAX_HISTORY_TEXT} characters`,
    )
  }
  const item: QuickDictationItem = {
    id: randomId(),
    text,
    mode: input.mode,
    createdAt: (deps.now?.() ?? new Date()).toISOString(),
  }
  await updateHistory(deps, principal, author, 'dictate: save quick dictation', (items) =>
    [item, ...items].slice(0, MAX_HISTORY_ITEMS),
  )
  return item
}

export async function deleteQuickHistoryItem(
  deps: DictationPersonalDeps,
  principal: Principal,
  author: Author,
  id: string,
): Promise<void> {
  await updateHistory(deps, principal, author, 'dictate: delete quick dictation', (items) => {
    const next = items.filter((item) => item.id !== id)
    return next.length === items.length ? items : next
  })
}

export async function clearQuickHistory(
  deps: DictationPersonalDeps,
  principal: Principal,
  author: Author,
): Promise<void> {
  await updateHistory(deps, principal, author, 'dictate: clear quick dictation history', () => [])
}

export async function readWritingStyle(
  deps: DictationPersonalDeps,
  principal: Principal,
): Promise<string> {
  try {
    const space = await personalSpaceOf(deps, principal)
    const load = async () => (await deps.git.readFile(space, STYLE_PATH)).content
    const content = deps.cache
      ? await deps.cache.read(space, STYLE_PATH, () =>
          load().catch((err: unknown) => {
            if (err instanceof HotsauceError && err.code === 'not_found') return null
            throw err
          }),
        )
      : await load()
    return (content ?? '').trim().slice(0, MAX_STYLE_CHARS)
  } catch {
    return ''
  }
}

export async function writeWritingStyle(
  deps: DictationPersonalDeps,
  principal: Principal,
  author: Author,
  style: string,
): Promise<string> {
  const trimmed = style.trim()
  if (trimmed.length > MAX_STYLE_CHARS) {
    throw new HotsauceError(
      'bad_request',
      `Writing style note is limited to ${MAX_STYLE_CHARS} characters`,
    )
  }
  const space = await personalSpaceOf(deps, principal)
  await deps.git.commit(space, {
    author,
    message: 'dictate: update writing style note',
    changes: [{ path: STYLE_PATH, content: trimmed ? `${trimmed}\n` : '' }],
  })
  deps.cache?.clear(space, STYLE_PATH)
  if (deps.afterCommit) await deps.afterCommit(space)
  return trimmed
}
