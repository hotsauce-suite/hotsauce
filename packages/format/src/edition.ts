// Daily Edition (docs/PLAN-daily-edition.md): one calm page each morning in Links, made from what
// the member saved but hasn't read. The member's settings and today's edition are one JSON file in
// their personal space, `.hearth/edition.json`. Everything here is pure.

import { z } from 'zod'

export const EDITION_PATH = '.hearth/edition.json'
/** Pages in one edition at most (R2). */
export const MAX_EDITION_LINKS = 12
/** At or past this much read, a page counts as read (the web's READ_TO_END). */
export const EDITION_READ_PERCENT = 95
/** Topics in one edition at most (R3). */
export const MAX_EDITION_TOPICS = 4
export const MAX_TOPIC_NAME = 40
/** Where pages with no tag, or that the AI didn't place, go. */
export const OTHER_TOPIC = 'More to read'
export const DEFAULT_EDITION_HOUR = 7

export interface EditionSettings {
  /** Local hour (0–23) the edition arrives. */
  hour: number
  /** One notification when it arrives with pages in it. */
  notify: boolean
}

export interface EditionRef {
  space: string
  id: string
}

export interface EditionTopic {
  name: string
  items: EditionRef[]
}

export interface Edition {
  /** The member's local day, YYYY-MM-DD. */
  date: string
  /** When it was made (ISO). */
  generated: string
  topics: EditionTopic[]
}

export interface EditionFile {
  schema: 1
  settings: EditionSettings
  edition: Edition | null
}

export const defaultEditionSettings = (): EditionSettings => ({
  hour: DEFAULT_EDITION_HOUR,
  notify: true,
})

export const emptyEditionFile = (): EditionFile => ({
  schema: 1,
  settings: defaultEditionSettings(),
  edition: null,
})

/** A whole hour 0–23; anything else is the default. */
export function editionHour(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23
    ? value
    : DEFAULT_EDITION_HOUR
}

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Instant = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)))
const Ref = z.object({ space: z.string().min(1).max(200), id: z.string().min(1).max(100) })
const RawTopic = z.looseObject({ name: z.unknown(), items: z.unknown() })
const RawEdition = z.looseObject({ date: Day, generated: Instant, topics: z.array(z.unknown()) })
const RawFile = z.looseObject({ schema: z.literal(1) })

/** Reads the file (or a parsed value). Anything not understood reads as defaults (R1). */
export function parseEditionFile(input: string | unknown): EditionFile {
  let data: unknown = input
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input)
    } catch {
      return emptyEditionFile()
    }
  }
  const raw = RawFile.safeParse(data)
  if (!raw.success) return emptyEditionFile()
  const s = (raw.data as { settings?: unknown }).settings
  const settings: EditionSettings =
    s && typeof s === 'object'
      ? {
          hour: editionHour((s as { hour?: unknown }).hour),
          notify: (s as { notify?: unknown }).notify !== false,
        }
      : defaultEditionSettings()
  return { schema: 1, settings, edition: parseEdition((raw.data as { edition?: unknown }).edition) }
}

function parseEdition(value: unknown): Edition | null {
  const raw = RawEdition.safeParse(value)
  if (!raw.success) return null
  // A hand-edited file can repeat a topic or a page: each topic and each page shows once.
  const byName = new Map<string, EditionTopic>()
  const seen = new Set<string>()
  for (const t of raw.data.topics) {
    const topic = RawTopic.safeParse(t)
    if (!topic.success || typeof topic.data.name !== 'string') continue
    const items = Array.isArray(topic.data.items)
      ? topic.data.items.flatMap((i) => {
          const ref = Ref.safeParse(i)
          if (!ref.success) return []
          const k = `${ref.data.space}\n${ref.data.id}`
          if (seen.has(k)) return []
          seen.add(k)
          return [{ space: ref.data.space, id: ref.data.id }]
        })
      : []
    if (items.length === 0) continue
    const name = topicName(topic.data.name)
    const same = byName.get(name.toLowerCase())
    if (same) same.items.push(...items)
    else byName.set(name.toLowerCase(), { name, items })
  }
  const topics = [...byName.values()]
  return { date: raw.data.date, generated: new Date(raw.data.generated).toISOString(), topics }
}

/** Stable text: two-space JSON, keys in a fixed order, one trailing newline. */
export function serializeEditionFile(file: EditionFile): string {
  const out = {
    schema: 1,
    settings: { hour: editionHour(file.settings.hour), notify: file.settings.notify },
    edition: file.edition
      ? {
          date: file.edition.date,
          generated: file.edition.generated,
          topics: file.edition.topics.map((t) => ({
            name: t.name,
            items: t.items.map((i) => ({ space: i.space, id: i.id })),
          })),
        }
      : null,
  }
  return `${JSON.stringify(out, null, 2)}\n`
}

/** What picking needs to know about a saved link. */
export interface EditionCandidate extends EditionRef {
  savedBy: string
  saved: string
  archived: boolean
  status: string
  /** How far the member has read, 0–100; null before they open it. */
  furthest: number | null
  tags: string[]
}

/** R2: the member's own unread, unfinished, ready saves, newest first, at most 12. */
export function pickEditionLinks<T extends EditionCandidate>(
  links: readonly T[],
  me: string,
  max = MAX_EDITION_LINKS,
): T[] {
  const mine = me.trim().toLowerCase()
  return links
    .filter(
      (l) =>
        l.savedBy.toLowerCase() === mine &&
        !l.archived &&
        l.status === 'ready' &&
        (l.furthest ?? 0) < EDITION_READ_PERCENT,
    )
    .slice()
    .sort((a, b) => b.saved.localeCompare(a.saved) || b.id.localeCompare(a.id))
    .slice(0, Math.max(0, max))
}

export function topicName(name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim()
  if (!clean) return OTHER_TOPIC
  // "ai" reads as "AI"; longer words get a capital first letter.
  const capped = clean.length <= 2 ? clean.toUpperCase() : clean[0]?.toUpperCase() + clean.slice(1)
  return capped.length > MAX_TOPIC_NAME ? `${capped.slice(0, MAX_TOPIC_NAME - 1)}…` : capped
}

/** R3: each page under its first tag, topics in first-seen order; untagged ones last. */
export function groupByTag(links: ReadonlyArray<EditionRef & { tags: string[] }>): EditionTopic[] {
  const byName = new Map<string, EditionTopic>()
  const other: EditionRef[] = []
  for (const l of links) {
    const tag = l.tags.find((t) => t.trim())
    if (!tag) {
      other.push({ space: l.space, id: l.id })
      continue
    }
    const name = topicName(tag)
    const key = name.toLowerCase()
    const topic = byName.get(key) ?? { name, items: [] }
    topic.items.push({ space: l.space, id: l.id })
    byName.set(key, topic)
  }
  let topics = [...byName.values()]
  // Too many tags to be calm: keep the biggest topics, the rest go with the untagged.
  if (topics.length > MAX_EDITION_TOPICS - (other.length > 0 ? 1 : 0)) {
    const room = MAX_EDITION_TOPICS - 1
    const keep = new Set(
      [...topics]
        .sort((a, b) => b.items.length - a.items.length)
        .slice(0, room)
        .map((t) => t.name),
    )
    for (const t of topics) if (!keep.has(t.name)) other.push(...t.items)
    topics = topics.filter((t) => keep.has(t.name))
    // Keep the pages' newest-first order within the merged topic.
    const order = new Map(links.map((l, i) => [`${l.space}\n${l.id}`, i]))
    other.sort(
      (a, b) => (order.get(`${a.space}\n${a.id}`) ?? 0) - (order.get(`${b.space}\n${b.id}`) ?? 0),
    )
  }
  if (other.length > 0) {
    // A tag that is itself named "More to read" takes the untagged pages in, not a second topic.
    const same = topics.find((t) => t.name.toLowerCase() === OTHER_TOPIC.toLowerCase())
    if (same) same.items.push(...other)
    else topics.push({ name: OTHER_TOPIC, items: other })
  }
  return topics
}

/**
 * R3: the AI's answer, `{"topics":[{"name":"…","items":[0,2]}]}`, placed onto `links` (by index).
 * Every page lands exactly once; null when the answer isn't usable at all.
 */
export function parseTopicAnswer(
  answer: string,
  links: readonly EditionRef[],
): EditionTopic[] | null {
  const start = answer.indexOf('{')
  const end = answer.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let data: unknown
  try {
    data = JSON.parse(answer.slice(start, end + 1))
  } catch {
    return null
  }
  const topicsRaw = (data as { topics?: unknown } | null)?.topics
  if (!Array.isArray(topicsRaw)) return null
  const placed = new Set<number>()
  const topics: EditionTopic[] = []
  for (const t of topicsRaw) {
    if (topics.length >= MAX_EDITION_TOPICS) break
    const raw = RawTopic.safeParse(t)
    if (!raw.success || typeof raw.data.name !== 'string' || !Array.isArray(raw.data.items))
      continue
    const items: EditionRef[] = []
    for (const i of raw.data.items) {
      if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= links.length) continue
      if (placed.has(i)) continue
      placed.add(i)
      const l = links[i]
      if (l) items.push({ space: l.space, id: l.id })
    }
    if (items.length === 0) continue
    const name = topicName(raw.data.name)
    const same = topics.find((x) => x.name.toLowerCase() === name.toLowerCase())
    if (same) same.items.push(...items)
    else topics.push({ name, items })
  }
  if (topics.length === 0) return null
  const missed = links.filter((_, i) => !placed.has(i)).map((l) => ({ space: l.space, id: l.id }))
  if (missed.length > 0) {
    const other = topics.find((t) => t.name === OTHER_TOPIC)
    if (other) other.items.push(...missed)
    else if (topics.length < MAX_EDITION_TOPICS) topics.push({ name: OTHER_TOPIC, items: missed })
    else (topics[topics.length - 1] as EditionTopic).items.push(...missed)
  }
  return topics
}

/** "Biosecurity, AI and one more": the notification's line. */
export function editionLine(topics: readonly EditionTopic[]): string {
  const count = topics.reduce((n, t) => n + t.items.length, 0)
  const names = topics.map((t) => t.name)
  const pages = `${count} ${count === 1 ? 'page' : 'pages'}`
  if (names.length === 0) return pages
  if (names.length <= 2) return `${pages}: ${names.join(' and ')}`
  const more = names.length - 2
  return `${pages}: ${names.slice(0, 2).join(', ')} and ${more === 1 ? 'one more' : `${more} more`}`
}
