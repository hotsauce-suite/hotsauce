// Auto-learning shared dictionary suggestions (docs/PLAN-hotsauce-voice.md R10):
// extracts recurring people names, company names, and acronyms from calendar invites and
// meeting notes so members can approve them into their shared dictionary in one tap.

import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { HeadFileCache } from '../git/head-file-cache.js'
import type { Author, GitStore } from '../git/index.js'
import type { SpaceService } from '../spaces/index.js'
import { MAX_WORD_LENGTH } from './store.js'

export const DISMISSED_SUGGESTIONS_PATH = '.hearth/dictation/dismissed-suggestions.json'
const MAX_SUGGESTIONS = 12
const MAX_DISMISSED = 500

const COMMON_WORDS = new Set([
  'sync',
  'meeting',
  'meetings',
  'call',
  'calls',
  'chat',
  'check',
  'checkin',
  'check-in',
  'weekly',
  'daily',
  'monthly',
  'quarterly',
  'annual',
  'standup',
  'stand-up',
  'retro',
  'review',
  'update',
  'updates',
  'intro',
  'introduction',
  'notes',
  'note',
  'demo',
  'kickoff',
  'planning',
  'plan',
  'sprint',
  'roadmap',
  'team',
  'personal',
  'internal',
  'external',
  'client',
  'customer',
  'partner',
  'investor',
  'board',
  'founder',
  'founders',
  'product',
  'design',
  'engineering',
  'sales',
  'marketing',
  'finance',
  'ops',
  'general',
  'project',
  'follow',
  'followup',
  'follow-up',
  'catchup',
  'catch-up',
  'coffee',
  'lunch',
  'dinner',
  'zoom',
  'meet',
  'google',
  'teams',
  'slack',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'am',
  'pm',
  'utc',
  'pst',
  'pdt',
  'est',
  'edt',
  'cst',
  'mst',
  'gmt',
  'q1',
  'q2',
  'q3',
  'q4',
  'fy',
  're',
  'fw',
  'fwd',
  'the',
  'and',
  'for',
  'with',
  'from',
  'about',
  'new',
  'test',
  'recording',
  'uploaded',
  'voice',
  'gmail',
  'icloud',
  'outlook',
  'yahoo',
  'hotmail',
  'protonmail',
  'me',
  'them',
  'speaker',
])

export interface SuggestionSourceEvent {
  title?: string
  attendees?: Array<{ name?: string | null; email?: string | null }>
}

export interface SuggestionSourceMeeting {
  title?: string
  attendees?: string[]
  companies?: string[]
}

function cleanCandidate(raw: string): string | null {
  const cleaned = raw
    .replace(/[\r\n<>]/g, ' ')
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length < 2 || cleaned.length > MAX_WORD_LENGTH) return null
  if (/^\d+$/.test(cleaned)) return null
  if (COMMON_WORDS.has(cleaned.toLowerCase())) return null
  return cleaned
}

function nameFromAttendeeString(raw: string): string | null {
  const trimmed = raw.trim()
  const bracket = trimmed.indexOf('<')
  if (bracket > 0) return trimmed.slice(0, bracket).trim()
  if (trimmed.includes('@')) return null
  return trimmed
}

function extractTitleTerms(title: string): string[] {
  const out: string[] = []
  // Match ALL-CAPS acronyms (2-8 chars, e.g. HIPAA, SOC2, OKR) or CamelCase brand names (e.g. HavenReady).
  const tokens = title.match(/\b(?:[A-Z]{2,}[0-9]*|[A-Z][a-z]+[A-Z][A-Za-z0-9]*)\b/g)
  if (!tokens) return out
  for (const token of tokens) {
    const c = cleanCandidate(token)
    if (c) out.push(c)
  }
  return out
}

export function extractWordSuggestions(input: {
  events: readonly SuggestionSourceEvent[]
  meetings: readonly SuggestionSourceMeeting[]
  existing: readonly string[]
  dismissed: readonly string[]
  limit?: number
}): string[] {
  const blocked = new Set<string>()
  for (const w of input.existing) blocked.add(w.trim().toLowerCase())
  for (const w of input.dismissed) blocked.add(w.trim().toLowerCase())

  const counts = new Map<string, { label: string; score: number }>()
  const add = (raw: string | null | undefined, weight: number) => {
    if (!raw) return
    const candidate = cleanCandidate(raw)
    if (!candidate) return
    const key = candidate.toLowerCase()
    if (blocked.has(key)) return
    const prev = counts.get(key)
    if (prev) {
      prev.score += weight
    } else {
      counts.set(key, { label: candidate, score: weight })
    }
  }

  for (const ev of input.events) {
    for (const att of ev.attendees ?? []) {
      if (att.name) add(att.name, 3)
    }
    if (ev.title) {
      for (const term of extractTitleTerms(ev.title)) add(term, 2)
    }
  }

  for (const m of input.meetings) {
    for (const company of m.companies ?? []) {
      add(company, 3)
    }
    for (const att of m.attendees ?? []) {
      const name = nameFromAttendeeString(att)
      if (name) add(name, 2)
    }
    if (m.title) {
      for (const term of extractTitleTerms(m.title)) add(term, 2)
    }
  }

  return [...counts.values()]
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, input.limit ?? MAX_SUGGESTIONS)
    .map((entry) => entry.label)
}

export interface SuggestionStoreDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  spaces: Pick<SpaceService, 'visibleSpaces'>
  afterCommit?: (space: string) => Promise<void>
  /** Saves the git read on every page load; pass the same one to reads and writes. */
  cache?: HeadFileCache
}

async function personalSpaceOf(
  deps: SuggestionStoreDeps,
  principal: Principal,
): Promise<string | null> {
  const space = (await deps.spaces.visibleSpaces(principal)).find((s) => s.kind === 'personal')
  return space?.name ?? null
}

export async function readDismissedSuggestions(
  deps: SuggestionStoreDeps,
  principal: Principal,
): Promise<string[]> {
  const space = await personalSpaceOf(deps, principal)
  if (!space) return []
  try {
    return await readDismissedIn(deps, space)
  } catch {
    return []
  }
}

/** The dismissed list in a space. A read that fails throws, so a write never builds on an empty list. */
async function readDismissedIn(
  deps: Pick<SuggestionStoreDeps, 'git' | 'cache'>,
  space: string,
): Promise<string[]> {
  let content: string | null
  if (deps.cache) content = await deps.cache.readFile(deps.git, space, DISMISSED_SUGGESTIONS_PATH)
  else {
    try {
      content = (await deps.git.readFile(space, DISMISSED_SUGGESTIONS_PATH)).content
    } catch (err) {
      if (!(err instanceof HotsauceError && err.code === 'not_found')) throw err
      content = null
    }
  }
  if (content === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter((w): w is string => typeof w === 'string')
}

export async function dismissWordSuggestion(
  deps: SuggestionStoreDeps,
  principal: Principal,
  author: Author,
  word: string,
): Promise<void> {
  const cleaned = word.trim()
  if (!cleaned) throw new HotsauceError('bad_request', 'Provide a word to dismiss')
  const space = await personalSpaceOf(deps, principal)
  if (!space) throw new HotsauceError('forbidden', 'Your personal space is not available')
  // What the write builds on comes from git, not the cache.
  const existing = await readDismissedIn({ git: deps.git }, space)
  const key = cleaned.toLowerCase()
  if (existing.some((w) => w.toLowerCase() === key)) return
  const next = [cleaned, ...existing].slice(0, MAX_DISMISSED)
  await deps.git.commit(space, {
    author,
    message: `dictate: dismiss suggestion "${cleaned}"`,
    changes: [{ path: DISMISSED_SUGGESTIONS_PATH, content: `${JSON.stringify(next, null, 2)}\n` }],
  })
  deps.cache?.clear(space, DISMISSED_SUGGESTIONS_PATH)
  if (deps.afterCommit) await deps.afterCommit(space)
}
