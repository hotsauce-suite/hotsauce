// Synced Quick Dictate history (last 50 entries) and optional "How I write" style note,
// persisted in each member's personal Git space (docs/PLAN-hotsauce-voice.md R7 & R8).

import type { Principal } from '../auth/index.js'
import { randomId } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import type { Author, GitStore } from '../git/index.js'
import type { SpaceService } from '../spaces/index.js'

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

export async function listQuickHistory(
  deps: DictationPersonalDeps,
  principal: Principal,
): Promise<QuickDictationItem[]> {
  const space = await personalSpaceOf(deps, principal)
  try {
    const file = await deps.git.readFile(space, HISTORY_PATH)
    return parseHistory(file.content)
  } catch {
    return []
  }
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
  const space = await personalSpaceOf(deps, principal)
  const existing = await listQuickHistory(deps, principal)
  const item: QuickDictationItem = {
    id: randomId(),
    text,
    mode: input.mode,
    createdAt: (deps.now?.() ?? new Date()).toISOString(),
  }
  const next = [item, ...existing].slice(0, MAX_HISTORY_ITEMS)
  await deps.git.commit(space, {
    author,
    message: 'dictate: save quick dictation',
    changes: [{ path: HISTORY_PATH, content: `${JSON.stringify(next, null, 2)}\n` }],
  })
  if (deps.afterCommit) await deps.afterCommit(space)
  return item
}

export async function deleteQuickHistoryItem(
  deps: DictationPersonalDeps,
  principal: Principal,
  author: Author,
  id: string,
): Promise<void> {
  const space = await personalSpaceOf(deps, principal)
  const existing = await listQuickHistory(deps, principal)
  const next = existing.filter((item) => item.id !== id)
  if (next.length === existing.length) return
  await deps.git.commit(space, {
    author,
    message: 'dictate: delete quick dictation',
    changes: [{ path: HISTORY_PATH, content: `${JSON.stringify(next, null, 2)}\n` }],
  })
  if (deps.afterCommit) await deps.afterCommit(space)
}

export async function clearQuickHistory(
  deps: DictationPersonalDeps,
  principal: Principal,
  author: Author,
): Promise<void> {
  const space = await personalSpaceOf(deps, principal)
  await deps.git.commit(space, {
    author,
    message: 'dictate: clear quick dictation history',
    changes: [{ path: HISTORY_PATH, content: '[]\n' }],
  })
  if (deps.afterCommit) await deps.afterCommit(space)
}

export async function readWritingStyle(
  deps: DictationPersonalDeps,
  principal: Principal,
): Promise<string> {
  try {
    const space = await personalSpaceOf(deps, principal)
    const file = await deps.git.readFile(space, STYLE_PATH)
    return file.content.trim().slice(0, MAX_STYLE_CHARS)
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
  if (deps.afterCommit) await deps.afterCommit(space)
  return trimmed
}
