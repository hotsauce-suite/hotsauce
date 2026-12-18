// Hotsauce Send (docs/PLAN-send.md): a tracked deck is `send/<id>.md` in the sender's space
// (Personal by default, or Team). Its frontmatter is the truth for the deck, its PDF version(s) in
// Files, and every named link's rules. Viewer sessions and page-by-page time stats live in
// `DATA_DIR/send.sqlite` so flipping slides never spams Git history.

import { z } from 'zod'

export const SEND_FOLDER = 'send'
/** Largest PDF accepted for a tracked deck (pitch decks with images can be large). */
export const MAX_SEND_PDF_BYTES = 50 * 1024 * 1024
export const MAX_SEND_PAGES = 200
export const MAX_DECK_LINKS = 100
export const MAX_DECK_VERSIONS = 50
export const MAX_DECK_TITLE = 200
export const MAX_LINK_NAME = 120
export const MAX_PASSCODE = 100
/** Maximum single dwell-time heartbeat chunk accepted by the server (5 minutes). */
export const MAX_TRACK_CHUNK_MS = 5 * 60 * 1000

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/
const SHA256 = /^[0-9a-f]{64}$/
export const SEND_TOKEN = /^[A-Za-z0-9_-]{16,64}$/
export const SEND_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const deckPath = (id: string) => `${SEND_FOLDER}/${id}.md`
export const isDeckId = (id: string) => ULID.test(id)

/** `send/<id>.md` → the id; anything else null. */
export function deckIdOf(path: string): string | null {
  const m = /^send\/([0-9A-HJKMNP-TV-Z]{26})\.md$/.exec(path)
  return m?.[1] ?? null
}

export const DeckPage = z.object({
  /** Points (1/72 inch). */
  width: z.number().positive().max(14_400),
  height: z.number().positive().max(14_400),
})
export type DeckPage = z.infer<typeof DeckPage>

export const DeckVersion = z.object({
  version: z.number().int().min(1).max(MAX_DECK_VERSIONS),
  /** The Files item id holding this version's PDF bytes, in `space`. */
  file: z.string().regex(/^[0-9A-Z]{26}$/),
  space: z.string().min(1).max(100),
  name: z.string().min(1).max(255),
  sha256: z.string().regex(SHA256),
  size: z.number().int().positive(),
  pages: z.array(DeckPage).min(1).max(MAX_SEND_PAGES),
  created: z.string(),
  created_by: z.string(),
})
export type DeckVersion = z.infer<typeof DeckVersion>

export const DeckLink = z
  .object({
    id: z.string().regex(ULID),
    name: z.string().trim().min(1).max(MAX_LINK_NAME),
    token: z.string().regex(SEND_TOKEN),
    active: z.boolean().default(true),
    require_email: z.boolean().default(true),
    /** Salted scrypt hash (`scrypt:<salt>:<hash>`), never the plain passcode. */
    passcode_hash: z.string().nullable().default(null),
    /** ISO timestamp when the link stops opening, or null for never. */
    expires_at: z.string().nullable().default(null),
    allow_download: z.boolean().default(false),
    created: z.string(),
    created_by: z.string(),
  })
  .passthrough()
export type DeckLink = z.infer<typeof DeckLink>

export const DeckFrontmatter = z
  .object({
    id: z.string().regex(ULID),
    type: z.literal('deck'),
    title: z.string().trim().min(1).max(MAX_DECK_TITLE),
    created: z.string(),
    created_by: z.string(),
    updated: z.string().optional(),
    versions: z.array(DeckVersion).min(1).max(MAX_DECK_VERSIONS),
    links: z.array(DeckLink).max(MAX_DECK_LINKS).default([]),
  })
  .passthrough()
export type DeckFrontmatter = z.infer<typeof DeckFrontmatter>

/** The newest PDF version recorded on a deck. */
export function latestDeckVersion(fm: Pick<DeckFrontmatter, 'versions'>): DeckVersion {
  let latest = fm.versions[0] as DeckVersion
  for (const v of fm.versions) {
    if (v.version >= latest.version) latest = v
  }
  return latest
}

/** True when a link has an expiration timestamp in the past. */
export function isDeckLinkExpired(
  link: Pick<DeckLink, 'expires_at'>,
  now: Date = new Date(Date.now()),
): boolean {
  if (!link.expires_at) return false
  const ts = Date.parse(link.expires_at)
  return Number.isFinite(ts) && ts <= now.getTime()
}
