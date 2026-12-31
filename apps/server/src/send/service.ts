// Hotsauce Send (docs/PLAN-send.md): tracked document sharing with per-link access rules and
// page-by-page viewing analytics. Deck definitions live in Git (`send/<id>.md`) in the sender's
// personal space by default (or Team); PDF bytes live in Files; visits and viewer sessions live in
// `DATA_DIR/send.sqlite`.

import {
  DeckFrontmatter,
  type DeckLink,
  type DeckVersion,
  deckPath,
  filePointerPath,
  isDeckId,
  isDeckLinkExpired,
  latestDeckVersion,
  MAX_DECK_LINKS,
  MAX_DECK_TITLE,
  MAX_LINK_NAME,
  MAX_PASSCODE,
  MAX_SEND_PAGES,
  MAX_SEND_PDF_BYTES,
  parseFrontmatter,
  SEND_EMAIL,
  SEND_TOKEN,
  SPACE_LAYOUT,
} from '@hotsauce/format'
import { readPdfPages } from '@hotsauce/sign'
import { ulid } from 'ulid'
import { stringify as toYaml } from 'yaml'
import { isMemberEmail, type Principal } from '../auth/index.js'
import { hash, hashSecret, randomToken, verifySecret } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import type { Files } from '../files/index.js'
import {
  type Author,
  type Change,
  formatCommitMessage,
  type GitStore,
  withVia,
} from '../git/index.js'
import type { Index } from '../index/index.js'
import { type SpaceService, TEAM_SPACE } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'
import type { DeckAnalytics, SendSession, SendStore } from './store.js'

const PASSCODE_WINDOW_MS = 15 * 60 * 1000
const MAX_PASSCODE_FAILS = 10
const DEFAULT_LINK_EXPIRY_DAYS = 30
const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-

export interface DeckLinkView {
  id: string
  name: string
  token: string
  url: string
  active: boolean
  expired: boolean
  requireEmail: boolean
  hasPasscode: boolean
  expiresAt: string | null
  allowDownload: boolean
  created: string
  createdBy: string
  visits: number
  lastViewedAt: string | null
}

export interface DeckSummary {
  space: string
  id: string
  title: string
  sourceName: string
  pageCount: number
  version: number
  linkCount: number
  activeLinkCount: number
  visits: number
  lastViewedAt: string | null
  created: string
  createdBy: string
  updated: string | null
}

export interface DeckDetail extends DeckSummary {
  versions: DeckVersion[]
  links: DeckLinkView[]
  analytics: DeckAnalytics
  blobOid: string
}

export interface PublicDeckView {
  status: 'locked' | 'ready'
  title: string
  orgName: string
  version: number
  pageCount: number
  pages: DeckVersion['pages']
  allowDownload: boolean
  requireEmail: boolean
  requirePasscode: boolean
  viewerEmail: string | null
  visitId: string | null
}

export interface LinkCreateInput {
  name: string
  requireEmail?: boolean | undefined
  passcode?: string | null | undefined
  expiresAt?: string | null | undefined
  allowDownload?: boolean | undefined
}

export interface LinkUpdateInput {
  name?: string | undefined
  active?: boolean | undefined
  requireEmail?: boolean | undefined
  /** Omit to keep existing passcode, null/empty string to remove, non-empty string to set. */
  passcode?: string | null | undefined
  expiresAt?: string | null | undefined
  allowDownload?: boolean | undefined
}

export interface SendDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  index: Pick<Index, 'getFile' | 'listFiles' | 'listSpaces'> &
    Partial<Pick<Index, 'findDecksByToken'>>
  spaces: Pick<SpaceService, 'canAccess' | 'visibleSpaces'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  files: Pick<Files, 'get' | 'bytes' | 'storeFormFile'> & Partial<Pick<Files, 'stream'>>
  store: SendStore
  orgName: string
  now?: () => Date
}

const hashPasscode = (passcode: string) => hashSecret(passcode)
const verifyPasscode = (passcode: string, stored: string) => verifySecret(passcode, stored)

function hasPdfHeader(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_HEADER.length) return false
  for (let i = 0; i < PDF_HEADER.length; i++) {
    if (bytes[i] !== PDF_HEADER[i]) return false
  }
  return true
}

function cleanTitle(raw: string | undefined, fallbackName: string): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_DECK_TITLE)
  if (cleaned) return cleaned
  const stem = fallbackName
    .replace(/\.pdf$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DECK_TITLE)
  return stem || 'Untitled deck'
}

function cleanLinkName(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_LINK_NAME)
  if (!cleaned) throw new HotsauceError('bad_request', 'Give this link a name')
  return cleaned
}

function parseExpiry(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === '') return null
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) throw new HotsauceError('bad_request', 'Expiration date isn’t valid')
  return new Date(ms).toISOString()
}

function serializeDeck(fm: DeckFrontmatter): string {
  const yaml = toYaml(fm, { lineWidth: 0 }).trimEnd()
  const latest = latestDeckVersion(fm)
  const lines = [
    `# ${fm.title}`,
    '',
    `Version ${latest.version} · ${latest.name} (${latest.pages.length} ${latest.pages.length === 1 ? 'page' : 'pages'})`,
    '',
  ]
  if (fm.links.length > 0) {
    lines.push('## Links', '')
    for (const l of fm.links) {
      const state = l.active ? 'active' : 'off'
      lines.push(`- ${l.name} (${state})`)
    }
    lines.push('')
  }
  return `---\n${yaml}\n---\n\n${lines.join('\n')}`
}

const authorOf = (p: Pick<Principal, 'name' | 'email'>): Author => ({
  name: p.name,
  email: p.email,
})

export class Send {
  readonly #deps: SendDeps
  readonly #now: () => Date
  readonly #passcodeFails = new Map<string, number[]>()

  constructor(deps: SendDeps) {
    this.#deps = deps
    this.#now = deps.now ?? (() => new Date(Date.now()))
  }

  /** Every deck in spaces the member can open, newest change first. */
  list(principal: Principal): DeckSummary[] {
    const out: DeckSummary[] = []
    const now = this.#now()
    for (const { name } of this.#deps.index.listSpaces()) {
      if (!this.#deps.spaces.canAccess(principal, name)) continue
      for (const row of this.#deps.index.listFiles({ space: name, kind: 'deck' })) {
        const parsed = DeckFrontmatter.safeParse(row.frontmatter ?? {})
        if (!parsed.success || row.path !== deckPath(parsed.data.id)) continue
        out.push(this.#toSummary(name, parsed.data, now))
      }
    }
    return out.sort((a, b) => (b.updated ?? b.created).localeCompare(a.updated ?? a.created))
  }

  /** One deck with its links and full page-by-page analytics. */
  async get(principal: Principal, space: string, id: string): Promise<DeckDetail> {
    this.#assertAccess(principal, space)
    const { fm, blobOid } = await this.#read(space, id)
    return this.#toDetail(space, fm, blobOid)
  }

  /** Creates a new tracked deck from an existing PDF in Files (R1, R2). */
  async createFromFile(
    principal: Principal,
    input: {
      fileSpace: string
      fileId: string
      title?: string | undefined
      space?: string | undefined
    },
    via?: string,
  ): Promise<DeckDetail> {
    const file = await this.#deps.files.get(principal, input.fileSpace, input.fileId)
    if (file.mime !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      throw new HotsauceError(
        'bad_request',
        'Only PDF files can be sent as tracked decks right now',
      )
    }
    if (file.size > MAX_SEND_PDF_BYTES) {
      throw new HotsauceError('bad_request', 'This PDF is over 50 MB, too large for Send')
    }
    const bytes = await this.#deps.files.bytes(input.fileSpace, file.id, MAX_SEND_PDF_BYTES)
    if (!bytes) {
      throw new HotsauceError('not_found', 'That PDF could not be read from storage')
    }
    const pages = await this.#parsePages(bytes)
    const targetSpace = input.space ?? (await this.#personalSpace(principal))
    this.#assertAccess(principal, targetSpace)
    return this.#createDeck(
      principal,
      targetSpace,
      {
        title: cleanTitle(input.title, file.name),
        fileSpace: input.fileSpace,
        fileId: file.id,
        fileName: file.name,
        sha256: file.sha256,
        size: file.size,
        pages,
      },
      via,
    )
  }

  /** Creates a new tracked deck by uploading a PDF directly (stored in Files → Sent). */
  async createFromUpload(
    principal: Principal,
    input: {
      name: string
      bytes: Uint8Array
      title?: string | undefined
      space?: string | undefined
    },
    via?: string,
  ): Promise<DeckDetail> {
    if (input.bytes.length === 0) {
      throw new HotsauceError('bad_request', 'That PDF file is empty')
    }
    if (input.bytes.length > MAX_SEND_PDF_BYTES) {
      throw new HotsauceError('bad_request', 'This PDF is over 50 MB, too large for Send')
    }
    if (!hasPdfHeader(input.bytes)) {
      throw new HotsauceError('bad_request', 'Only PDF files can be uploaded to Send right now')
    }
    const pages = await this.#parsePages(input.bytes)
    const targetSpace = input.space ?? (await this.#personalSpace(principal))
    this.#assertAccess(principal, targetSpace)
    const safeName = input.name.toLowerCase().endsWith('.pdf') ? input.name : `${input.name}.pdf`
    const stored = await this.#deps.files.storeFormFile(
      principal,
      {
        space: targetSpace,
        folder: 'Sent',
        name: safeName,
        mime: 'application/pdf',
        bytes: input.bytes,
      },
      via,
    )
    return this.#createDeck(
      principal,
      targetSpace,
      {
        title: cleanTitle(input.title, stored.name),
        fileSpace: targetSpace,
        fileId: stored.id,
        fileName: stored.name,
        sha256: stored.sha256,
        size: stored.size,
        pages,
      },
      via,
    )
  }

  /** Renames a deck. */
  async rename(
    principal: Principal,
    space: string,
    id: string,
    title: string,
    via?: string,
  ): Promise<DeckDetail> {
    this.#assertAccess(principal, space)
    const { fm, blobOid } = await this.#read(space, id)
    const cleaned = title.replace(/\s+/g, ' ').trim().slice(0, MAX_DECK_TITLE)
    if (!cleaned) throw new HotsauceError('bad_request', 'Give this deck a title')
    const next: DeckFrontmatter = { ...fm, title: cleaned, updated: this.#iso() }
    const saved = await this.#saveDeck(space, principal, next, 'rename', via, blobOid)
    return this.#toDetail(space, next, saved.blobOid)
  }

  /** Moves a deck between Personal and Team space, preserving all visit analytics. */
  async move(
    principal: Principal,
    space: string,
    id: string,
    toSpace: string,
    via?: string,
  ): Promise<DeckDetail> {
    this.#assertAccess(principal, space)
    this.#assertAccess(principal, toSpace)
    if (toSpace === space) return this.get(principal, space, id)
    const { fm, blobOid } = await this.#read(space, id)
    const target = (await this.#deps.spaces.visibleSpaces(principal)).find(
      (s) => s.name === toSpace,
    )
    if (target?.kind === 'personal' && !isMemberEmail(principal, fm.created_by)) {
      throw new HotsauceError(
        'forbidden',
        'Only the person who created a team deck can move it back to Personal',
      )
    }
    const next: DeckFrontmatter = { ...fm, updated: this.#iso() }
    const content = serializeDeck(next)
    const saved = await this.#commit(toSpace, principal, {
      changes: [{ path: deckPath(id), content }],
      verb: 'move in',
      title: next.title,
      via,
    })
    try {
      await this.#commit(space, principal, {
        changes: [{ path: deckPath(id), content: null }],
        verb: 'move out',
        title: next.title,
        via,
        unchanged: { path: deckPath(id), blobOid },
      })
    } catch (err) {
      await this.#commit(toSpace, principal, {
        changes: [{ path: deckPath(id), content: null }],
        verb: 'move back',
        title: next.title,
        via,
      }).catch(() => {})
      throw err
    }
    this.#deps.store.moveDeck(space, toSpace, id)
    return this.#toDetail(toSpace, next, saved.blobOid)
  }

  /** Moves the deck record to `.trash/` and revokes any live viewer sessions. */
  async remove(principal: Principal, space: string, id: string, via?: string): Promise<void> {
    this.#assertAccess(principal, space)
    const { fm, content, blobOid } = await this.#read(space, id)
    const trash = `${SPACE_LAYOUT.trash}/${this.#iso().slice(0, 10)}-${id.slice(-8)}`
    await this.#commit(space, principal, {
      changes: [
        { path: `${trash}/${deckPath(id)}`, content },
        { path: deckPath(id), content: null },
      ],
      verb: 'delete',
      title: fm.title,
      via,
      unchanged: { path: deckPath(id), blobOid },
    })
    this.#deps.store.revokeDeckSessions(space, id)
  }

  /** Adds a new named sharing link to a deck (R3). */
  async createLink(
    principal: Principal,
    space: string,
    id: string,
    input: LinkCreateInput,
    via?: string,
  ): Promise<{ deck: DeckDetail; link: DeckLinkView }> {
    this.#assertAccess(principal, space)
    const { fm, blobOid } = await this.#read(space, id)
    if (fm.links.length >= MAX_DECK_LINKS) {
      throw new HotsauceError('bad_request', `A deck can have at most ${MAX_DECK_LINKS} links`)
    }
    const name = cleanLinkName(input.name)
    const passcode = input.passcode?.trim() || null
    if (passcode && passcode.length > MAX_PASSCODE) {
      throw new HotsauceError('bad_request', 'Passcode is too long')
    }
    const nowIso = this.#iso()
    const link: DeckLink = {
      id: ulid(),
      name,
      token: randomToken(18),
      active: true,
      require_email: input.requireEmail ?? true,
      passcode_hash: passcode ? hashPasscode(passcode) : null,
      expires_at: parseExpiry(input.expiresAt),
      allow_download: input.allowDownload ?? false,
      created: nowIso,
      created_by: principal.email,
    }
    const next: DeckFrontmatter = {
      ...fm,
      updated: nowIso,
      links: [link, ...fm.links],
    }
    const saved = await this.#saveDeck(space, principal, next, 'add link', via, blobOid)
    const detail = this.#toDetail(space, next, saved.blobOid)
    const created = detail.links.find((l) => l.id === link.id) as DeckLinkView
    return { deck: detail, link: created }
  }

  /** Updates a link's rules or turns it on/off, immediately revoking sessions if tightened. */
  async updateLink(
    principal: Principal,
    space: string,
    id: string,
    linkId: string,
    input: LinkUpdateInput,
    via?: string,
  ): Promise<DeckDetail> {
    this.#assertAccess(principal, space)
    const { fm, blobOid } = await this.#read(space, id)
    const idx = fm.links.findIndex((l) => l.id === linkId)
    if (idx === -1) throw new HotsauceError('not_found', 'No such link')
    const prev = fm.links[idx] as DeckLink

    let passcodeHash = prev.passcode_hash ?? null
    let passcodeChanged = false
    if (input.passcode !== undefined) {
      const cleaned = input.passcode === null ? '' : input.passcode.trim()
      if (cleaned.length > MAX_PASSCODE) {
        throw new HotsauceError('bad_request', 'Passcode is too long')
      }
      passcodeHash = cleaned ? hashPasscode(cleaned) : null
      passcodeChanged = true
    }

    const updatedLink: DeckLink = {
      ...prev,
      name: input.name !== undefined ? cleanLinkName(input.name) : prev.name,
      active: input.active !== undefined ? input.active : prev.active,
      require_email: input.requireEmail !== undefined ? input.requireEmail : prev.require_email,
      passcode_hash: passcodeHash,
      expires_at: input.expiresAt !== undefined ? parseExpiry(input.expiresAt) : prev.expires_at,
      allow_download: input.allowDownload !== undefined ? input.allowDownload : prev.allow_download,
    }
    const links = [...fm.links]
    links[idx] = updatedLink
    const next: DeckFrontmatter = { ...fm, updated: this.#iso(), links }
    const saved = await this.#saveDeck(space, principal, next, 'update link', via, blobOid)

    const tightened =
      !updatedLink.active ||
      passcodeChanged ||
      (!prev.require_email && updatedLink.require_email) ||
      isDeckLinkExpired(updatedLink, this.#now())
    if (tightened) {
      this.#deps.store.revokeLinkSessions(space, id, linkId)
    }
    return this.#toDetail(space, next, saved.blobOid)
  }

  /** Deletes a link from a deck and revokes any live viewer sessions. */
  async deleteLink(
    principal: Principal,
    space: string,
    id: string,
    linkId: string,
    via?: string,
  ): Promise<DeckDetail> {
    this.#assertAccess(principal, space)
    const { fm, blobOid } = await this.#read(space, id)
    if (!fm.links.some((l) => l.id === linkId)) {
      throw new HotsauceError('not_found', 'No such link')
    }
    const next: DeckFrontmatter = {
      ...fm,
      updated: this.#iso(),
      links: fm.links.filter((l) => l.id !== linkId),
    }
    const saved = await this.#saveDeck(space, principal, next, 'remove link', via, blobOid)
    this.#deps.store.revokeLinkSessions(space, id, linkId)
    return this.#toDetail(space, next, saved.blobOid)
  }

  // A Files move relocates the pointer, while the file ID and stored bytes stay the same.
  // Only follow the exact PDF that the sender authorized, and never bypass a deleted pointer.
  async #sourceBytes(version: DeckVersion): Promise<Uint8Array | null> {
    const { file, space, sha256, size } = version
    const original = await this.#deps.files.bytes(space, file, MAX_SEND_PDF_BYTES)
    if (original) return original
    const path = filePointerPath(file)
    for (const { name } of this.#deps.index.listSpaces()) {
      if (name === space) continue
      const row = this.#deps.index.getFile(name, path)
      if (row?.kind !== 'file' || row.frontmatter?.sha256 !== sha256) continue
      const bytes = await this.#deps.files.bytes(name, file, MAX_SEND_PDF_BYTES)
      if (bytes?.length === size && hash(bytes) === sha256) return bytes
    }
    return null
  }

  async #sourceStream(
    version: DeckVersion,
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null> {
    const { file, space, sha256, size } = version
    if (typeof this.#deps.files.stream === 'function') {
      const original = await this.#deps.files.stream(space, file, MAX_SEND_PDF_BYTES)
      if (original) return { body: original.body, size: original.size }
      const path = filePointerPath(file)
      for (const { name } of this.#deps.index.listSpaces()) {
        if (name === space) continue
        const row = this.#deps.index.getFile(name, path)
        if (row?.kind !== 'file' || row.frontmatter?.sha256 !== sha256) continue
        const moved = await this.#deps.files.stream(name, file, MAX_SEND_PDF_BYTES)
        if (!moved) continue
        if (moved.size === size && moved.sha256 === sha256) {
          return { body: moved.body, size: moved.size }
        }
        await moved.body.cancel().catch(() => {})
      }
      return null
    }
    const bytes = await this.#sourceBytes(version)
    if (!bytes) return null
    return {
      size: bytes.byteLength,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      }),
    }
  }

  /** Streams the latest version's PDF bytes for an authenticated member previewing the deck. */
  async source(principal: Principal, space: string, id: string): Promise<Uint8Array> {
    this.#assertAccess(principal, space)
    const { fm } = await this.#read(space, id)
    const latest = latestDeckVersion(fm)
    const bytes = await this.#sourceBytes(latest)
    if (!bytes) throw new HotsauceError('not_found', 'The source PDF is missing from storage')
    return bytes
  }

  /** Streams the latest version's PDF directly from storage for an authenticated member preview. */
  async sourceStream(
    principal: Principal,
    space: string,
    id: string,
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number }> {
    this.#assertAccess(principal, space)
    const { fm } = await this.#read(space, id)
    const latest = latestDeckVersion(fm)
    const stream = await this.#sourceStream(latest)
    if (!stream) throw new HotsauceError('not_found', 'The source PDF is missing from storage')
    return stream
  }

  // ── Public viewer (no Hotsauce sign-in) ──────────────────────────────

  /**
   * Reads public metadata for `/d/<token>` without recording a visit (bots and link previews hit
   * this). If the caller already holds a valid viewer session cookie for this link, returns
   * `status: 'ready'`.
   */
  async publicInfo(token: string, sessionId: string | null): Promise<PublicDeckView> {
    const found = await this.#requireLiveLink(token)
    const latest = latestDeckVersion(found.fm)
    const session = this.#validSessionFor(sessionId, token, found.space, found.fm.id, found.link.id)
    return {
      status: session ? 'ready' : 'locked',
      title: found.fm.title,
      orgName: this.#deps.orgName,
      version: latest.version,
      pageCount: latest.pages.length,
      pages: latest.pages,
      allowDownload: found.link.allow_download,
      requireEmail: found.link.require_email,
      requirePasscode: Boolean(found.link.passcode_hash),
      viewerEmail: session?.viewerEmail ?? null,
      visitId: session?.visitId ?? null,
    }
  }

  /**
   * Passes the email and/or passcode gate (or opens an ungated link from a real browser) and
   * creates a short-lived viewer session + visit record.
   */
  async publicUnlock(
    token: string,
    input: { email?: string | undefined; passcode?: string | undefined },
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<{ session: SendSession; view: PublicDeckView }> {
    const found = await this.#requireLiveLink(token)
    const { link, fm, space } = found

    let viewerEmail: string | null = null
    if (link.require_email) {
      const cleaned = (input.email ?? '').trim().toLowerCase()
      if (!cleaned || cleaned.length > 320 || !SEND_EMAIL.test(cleaned)) {
        throw new HotsauceError('bad_request', 'Enter a valid email address to open this document')
      }
      viewerEmail = cleaned
    } else if (input.email?.trim()) {
      const cleaned = input.email.trim().toLowerCase()
      if (cleaned.length <= 320 && SEND_EMAIL.test(cleaned)) viewerEmail = cleaned
    }

    if (link.passcode_hash) {
      const rateKey = `${meta.ip ?? 'unknown'}:${token}`
      const tokenKey = `token:${token}`
      this.#checkPasscodeRate(rateKey, MAX_PASSCODE_FAILS)
      this.#checkPasscodeRate(tokenKey, MAX_PASSCODE_FAILS * 3)
      const provided = input.passcode ?? ''
      if (!provided || !verifyPasscode(provided, link.passcode_hash)) {
        this.#recordPasscodeFail(rateKey)
        this.#recordPasscodeFail(tokenKey)
        throw new HotsauceError('forbidden', 'That passcode isn’t right')
      }
      this.#passcodeFails.delete(rateKey)
    }

    const latest = latestDeckVersion(fm)
    const session = this.#deps.store.startSession({
      token,
      deckSpace: space,
      deckId: fm.id,
      linkId: link.id,
      linkName: link.name,
      version: latest.version,
      totalPages: latest.pages.length,
      viewerEmail,
      userAgent: meta.userAgent,
    })

    return {
      session,
      view: {
        status: 'ready',
        title: fm.title,
        orgName: this.#deps.orgName,
        version: latest.version,
        pageCount: latest.pages.length,
        pages: latest.pages,
        allowDownload: link.allow_download,
        requireEmail: link.require_email,
        requirePasscode: Boolean(link.passcode_hash),
        viewerEmail: session.viewerEmail,
        visitId: session.visitId,
      },
    }
  }

  /** Streams PDF bytes for an unlocked viewer session; re-checks live link state in Git. */
  async publicPdf(
    token: string,
    sessionId: string | null,
    download: boolean,
  ): Promise<{ bytes: Uint8Array; filename: string }> {
    const found = await this.#requireLiveLink(token)
    const session = this.#validSessionFor(sessionId, token, found.space, found.fm.id, found.link.id)
    if (!session) {
      throw new HotsauceError('unauthorized', 'Open this link again to view the document')
    }
    if (download && !found.link.allow_download) {
      throw new HotsauceError('forbidden', 'Downloading is turned off for this link')
    }
    const latest = latestDeckVersion(found.fm)
    const bytes = await this.#sourceBytes(latest)
    if (!bytes) {
      throw new HotsauceError('not_found', 'This document is no longer available')
    }
    if (download) this.#deps.store.markDownloaded(session.visitId)
    return { bytes, filename: latest.name }
  }

  /** Streams PDF directly from storage for an unlocked viewer session; re-checks live link state in Git. */
  async publicPdfStream(
    token: string,
    sessionId: string | null,
    download: boolean,
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number; filename: string }> {
    const found = await this.#requireLiveLink(token)
    const session = this.#validSessionFor(sessionId, token, found.space, found.fm.id, found.link.id)
    if (!session) {
      throw new HotsauceError('unauthorized', 'Open this link again to view the document')
    }
    if (download && !found.link.allow_download) {
      throw new HotsauceError('forbidden', 'Downloading is turned off for this link')
    }
    const latest = latestDeckVersion(found.fm)
    const stream = await this.#sourceStream(latest)
    if (!stream) {
      throw new HotsauceError('not_found', 'This document is no longer available')
    }
    if (download) this.#deps.store.markDownloaded(session.visitId)
    return { body: stream.body, size: stream.size, filename: latest.name }
  }

  /** Records active dwell time on a single 1-based page for an unlocked viewer session. */
  async publicTrack(
    token: string,
    sessionId: string | null,
    input: { page: number; durationMs: number },
  ): Promise<{ ok: true }> {
    // Pings come every 5 s and write nothing to Git, so the index copy is enough: every save
    // and sync refreshes it, and turning a link off or tightening it in the app also revokes sessions.
    const found = await this.#requireLiveLink(token, { live: false })
    const session = this.#validSessionFor(sessionId, token, found.space, found.fm.id, found.link.id)
    if (!session) {
      throw new HotsauceError('unauthorized', 'Session expired')
    }
    this.#deps.store.recordPage(session.visitId, input.page, input.durationMs)
    return { ok: true }
  }

  // ── Internals ────────────────────────────────────────────────────────

  async #createDeck(
    principal: Principal,
    space: string,
    args: {
      title: string
      fileSpace: string
      fileId: string
      fileName: string
      sha256: string
      size: number
      pages: DeckVersion['pages']
    },
    via?: string,
  ): Promise<DeckDetail> {
    const id = ulid()
    const now = this.#now()
    const nowIso = now.toISOString()
    const defaultExpiry = new Date(
      now.getTime() + DEFAULT_LINK_EXPIRY_DAYS * 86_400_000,
    ).toISOString()
    const fm: DeckFrontmatter = {
      id,
      type: 'deck',
      title: args.title,
      created: nowIso,
      created_by: principal.email,
      updated: nowIso,
      versions: [
        {
          version: 1,
          file: args.fileId,
          space: args.fileSpace,
          name: args.fileName,
          sha256: args.sha256,
          size: args.size,
          pages: args.pages,
          created: nowIso,
          created_by: principal.email,
        },
      ],
      links: [
        {
          id: ulid(),
          name: 'General link',
          token: randomToken(18),
          active: true,
          require_email: true,
          passcode_hash: null,
          expires_at: defaultExpiry,
          allow_download: false,
          created: nowIso,
          created_by: principal.email,
        },
      ],
    }
    const saved = await this.#saveDeck(space, principal, fm, 'create', via)
    return this.#toDetail(space, fm, saved.blobOid)
  }

  async #parsePages(bytes: Uint8Array): Promise<DeckVersion['pages']> {
    const pages = await readPdfPages(bytes).catch(() => {
      throw new HotsauceError(
        'bad_request',
        'This PDF couldn’t be opened; it may be password-protected or damaged',
      )
    })
    if (pages.length === 0 || pages.length > MAX_SEND_PAGES) {
      throw new HotsauceError(
        'bad_request',
        `A tracked deck can have between 1 and ${MAX_SEND_PAGES} pages`,
      )
    }
    return pages.map((p) => ({
      width: Math.round(p.width * 100) / 100,
      height: Math.round(p.height * 100) / 100,
    }))
  }

  /** `live: false` checks the indexed copy of the deck instead of re-reading it from Git. */
  async #requireLiveLink(
    token: string,
    opts: { live: boolean } = { live: true },
  ): Promise<{
    space: string
    fm: DeckFrontmatter
    link: DeckLink
  }> {
    if (!SEND_TOKEN.test(token)) {
      throw new HotsauceError('not_found', 'This link doesn’t exist')
    }
    const rows =
      typeof this.#deps.index.findDecksByToken === 'function'
        ? this.#deps.index.findDecksByToken(token)
        : this.#deps.index
            .listSpaces()
            .flatMap(({ name: space }) => this.#deps.index.listFiles({ space, kind: 'deck' }))
    for (const row of rows) {
      const space = row.space
      const idxFm = DeckFrontmatter.safeParse(row.frontmatter ?? {})
      if (!idxFm.success) continue
      if (!idxFm.data.links.some((l) => l.token === token)) continue
      // Re-read live from Git so turning off a link or changing its passcode counts immediately.
      // Without that, trust the indexed copy only at the deck's own path, as #read does.
      const live = opts.live
        ? await this.#read(space, idxFm.data.id).catch(() => null)
        : row.path === deckPath(idxFm.data.id)
          ? { fm: idxFm.data }
          : null
      if (!live) continue
      const link = live.fm.links.find((l) => l.token === token)
      if (!link) continue
      if (!link.active) {
        throw new HotsauceError('not_found', 'This link has been turned off', { status: 410 })
      }
      if (isDeckLinkExpired(link, this.#now())) {
        throw new HotsauceError('not_found', 'This link has expired', { status: 410 })
      }
      return { space, fm: live.fm, link }
    }
    throw new HotsauceError('not_found', 'This link doesn’t exist')
  }

  #validSessionFor(
    sessionId: string | null,
    token: string,
    space: string,
    deckId: string,
    linkId: string,
  ): SendSession | null {
    if (!sessionId) return null
    const s = this.#deps.store.getSession(sessionId)
    if (!s) return null
    if (s.token !== token || s.deckSpace !== space || s.deckId !== deckId || s.linkId !== linkId) {
      return null
    }
    return s
  }

  #checkPasscodeRate(key: string, limit = MAX_PASSCODE_FAILS): void {
    const cutoff = this.#now().getTime() - PASSCODE_WINDOW_MS
    const recent = (this.#passcodeFails.get(key) ?? []).filter((t) => t > cutoff)
    if (recent.length > 0) this.#passcodeFails.set(key, recent)
    else this.#passcodeFails.delete(key)
    if (recent.length >= limit) {
      throw new HotsauceError(
        'rate_limited',
        'Too many wrong passcodes. Try again in a few minutes.',
        { status: 429 },
      )
    }
  }

  #recordPasscodeFail(key: string): void {
    const cutoff = this.#now().getTime() - PASSCODE_WINDOW_MS
    const recent = (this.#passcodeFails.get(key) ?? []).filter((t) => t > cutoff)
    recent.push(this.#now().getTime())
    this.#passcodeFails.set(key, recent)
    if (this.#passcodeFails.size > 2000) {
      const oldest = this.#passcodeFails.keys().next().value
      if (oldest !== undefined) this.#passcodeFails.delete(oldest)
    }
  }

  async #read(
    space: string,
    id: string,
  ): Promise<{ fm: DeckFrontmatter; content: string; blobOid: string }> {
    if (!isDeckId(id)) throw new HotsauceError('not_found', 'No such deck')
    const got = await this.#deps.git.readFile(space, deckPath(id)).catch((err: unknown) => {
      if (err instanceof HotsauceError && err.code === 'not_found') {
        throw new HotsauceError('not_found', 'No such deck')
      }
      throw err
    })
    const parsed = parseFrontmatter(got.content)
    const fm = DeckFrontmatter.safeParse(parsed.data)
    if (!fm.success || fm.data.id !== id) {
      throw new HotsauceError('not_found', 'No such deck')
    }
    return { fm: fm.data, content: got.content, blobOid: got.blobOid }
  }

  async #saveDeck(
    space: string,
    principal: Principal,
    fm: DeckFrontmatter,
    verb: string,
    via?: string,
    blobOid?: string,
  ): Promise<{ oid: string; blobOid: string }> {
    return this.#commit(space, principal, {
      changes: [{ path: deckPath(fm.id), content: serializeDeck(fm) }],
      verb,
      title: fm.title,
      via,
      ...(blobOid ? { unchanged: { path: deckPath(fm.id), blobOid } } : {}),
    })
  }

  async #commit(
    space: string,
    principal: Principal,
    args: {
      changes: Change[]
      verb: string
      title: string
      via?: string | undefined
      unchanged?: { path: string; blobOid: string } | undefined
    },
  ): Promise<{ oid: string; blobOid: string }> {
    const message = withVia(
      formatCommitMessage({ app: 'send', verb: args.verb, title: args.title }),
      args.via,
    )
    const res = await this.#deps.git.commit(space, {
      changes: args.changes,
      author: authorOf(principal),
      message,
      ...(args.unchanged ? { base: args.unchanged } : {}),
    })
    if (res.status === 'conflict') {
      throw new HotsauceError('conflict', 'Someone else changed this deck. Reload and try again.')
    }
    await this.#deps.syncer.afterHeadChanged(space)
    return { oid: res.oid, blobOid: res.blobOid }
  }

  #toSummary(space: string, fm: DeckFrontmatter, now: Date): DeckSummary {
    const latest = latestDeckVersion(fm)
    const stats = this.#deps.store.quickStats(space, fm.id)
    const activeLinkCount = fm.links.filter((l) => l.active && !isDeckLinkExpired(l, now)).length
    return {
      space,
      id: fm.id,
      title: fm.title,
      sourceName: latest.name,
      pageCount: latest.pages.length,
      version: latest.version,
      linkCount: fm.links.length,
      activeLinkCount,
      visits: stats.visits,
      lastViewedAt: stats.lastViewedAt,
      created: fm.created,
      createdBy: fm.created_by,
      updated: fm.updated ?? null,
    }
  }

  #toDetail(space: string, fm: DeckFrontmatter, blobOid: string): DeckDetail {
    const now = this.#now()
    const summary = this.#toSummary(space, fm, now)
    const latest = latestDeckVersion(fm)
    const byLink = this.#deps.store.linkStats(space, fm.id)
    const links: DeckLinkView[] = fm.links.map((l) => {
      const ls = byLink.get(l.id)
      return {
        id: l.id,
        name: l.name,
        token: l.token,
        url: `/d/${l.token}`,
        active: l.active,
        expired: isDeckLinkExpired(l, now),
        requireEmail: l.require_email,
        hasPasscode: Boolean(l.passcode_hash),
        expiresAt: l.expires_at ?? null,
        allowDownload: l.allow_download,
        created: l.created,
        createdBy: l.created_by,
        visits: ls?.visits ?? 0,
        lastViewedAt: ls?.lastViewedAt ?? null,
      }
    })
    return {
      ...summary,
      versions: fm.versions,
      links,
      analytics: this.#deps.store.analytics(space, fm.id, latest.pages.length),
      blobOid,
    }
  }

  async #personalSpace(principal: Principal): Promise<string> {
    const spaces = await this.#deps.spaces.visibleSpaces(principal)
    return spaces.find((s) => s.kind === 'personal')?.name ?? TEAM_SPACE
  }

  #assertAccess(principal: Principal, space: string): void {
    if (!this.#deps.spaces.canAccess(principal, space)) {
      throw new HotsauceError('forbidden', 'You don’t have access to that space')
    }
  }

  #iso(): string {
    return this.#now().toISOString()
  }
}
