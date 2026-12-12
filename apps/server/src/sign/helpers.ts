// Pure helpers for Sign envelopes: audit chaining, field filling/validation, PNG mark checks,
// engine record conversion, and Markdown frontmatter serialization.

import { createHash, timingSafeEqual } from 'node:crypto'
import type {
  AuditEntry,
  EnvelopeFrontmatter,
  SavedSignatures,
  Signer,
  SignField,
} from '@hotsauce/format'
import {
  type AuditEventRecord,
  type ChainedEvent,
  chainAuditEvents,
  type EnvelopeRecord,
  type FieldRecord,
  type SignerRecord,
} from '@hotsauce/sign'
import { ulid } from 'ulid'
import { stringify as toYaml } from 'yaml'
import { HotsauceError } from '../errors.js'
import type { Author } from '../git/index.js'
import type { EnvelopeSummary, FilledValue, MarkKind } from './service.js'

const PNG = [0x89, 0x50, 0x4e, 0x47]

export type NewEvent = Pick<AuditEntry, 'event' | 'actor' | 'at'> & {
  email: string | null
  ip?: string | null
  agent?: string | null
  meta: Record<string, unknown> | null
}

export const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000)
export const round = (n: number) => Math.round(n * 100) / 100

export function toChained(envelopeId: string, a: AuditEntry): ChainedEvent {
  return {
    actorEmail: a.email,
    actorType: a.actor,
    createdAt: seconds(a.at),
    envelopeId,
    event: a.event,
    id: a.id,
    ipAddress: a.ip,
    metadata: a.meta,
    sequence: a.seq,
    userAgent: a.agent,
    prevHash: a.prev,
    rowHash: a.hash,
  }
}

/** Appends events to the trail, each hashed with the one before it (R5). */
export function chain(
  envelopeId: string,
  previous: readonly AuditEntry[],
  next: readonly NewEvent[],
): AuditEntry[] {
  const chained = chainAuditEvents(
    previous.map((a) => toChained(envelopeId, a)),
    next.map((e) => ({
      actorEmail: e.email,
      actorType: e.actor,
      createdAt: seconds(e.at),
      envelopeId,
      event: e.event,
      id: ulid(),
      ipAddress: e.ip ?? null,
      metadata: e.meta,
      userAgent: e.agent ?? null,
    })),
  )
  return [
    ...previous,
    ...chained.slice(previous.length).map((c, i) => ({
      seq: c.sequence,
      id: c.id,
      at: next[i]?.at ?? '',
      event: c.event as AuditEntry['event'],
      actor: c.actorType as AuditEntry['actor'],
      email: c.actorEmail,
      ip: c.ipAddress,
      agent: c.userAgent,
      meta: c.metadata,
      prev: c.prevHash,
      hash: c.rowHash,
    })),
  ]
}

/** Places that can't hold a field: fields must belong to a signer, on a page the PDF has. */
export function fieldsProblem(fm: EnvelopeFrontmatter): string | null {
  const signers = new Set(fm.signers.map((s) => s.id))
  const emails = new Set<string>()
  for (const s of fm.signers) {
    if (emails.has(s.email)) return `${s.email} is on the list twice`
    emails.add(s.email)
  }
  if (signers.size !== fm.signers.length) return 'Two people have the same id'
  const ids = new Set<string>()
  for (const f of fm.fields) {
    if (ids.has(f.id)) return 'Two fields have the same id'
    ids.add(f.id)
    if (!signers.has(f.signer)) return 'A field belongs to nobody on the list'
    if (fm.signers.find((s) => s.id === f.signer)?.role === 'copy') {
      return 'Someone who only gets a copy can’t have fields'
    }
    if (f.page > fm.source.pages.length) return `A field is on page ${f.page}, which isn't there`
  }
  return null
}

/** The signer's fields filled from what they sent; a required field left empty is refused. */
export function fillFields(
  fields: readonly SignField[],
  signerId: string,
  values: readonly FilledValue[],
  now: string,
): SignField[] {
  const byId = new Map(values.map((v) => [v.field, v]))
  for (const v of values) {
    const f = fields.find((x) => x.id === v.field)
    if (!f || f.signer !== signerId)
      throw new HotsauceError('bad_request', 'That field isn’t yours to fill')
  }
  return fields.map((f) => {
    if (f.signer !== signerId) return f
    const v = byId.get(f.id)
    const label = FIELD_LABEL[f.type]
    if (f.type === 'checkbox') {
      if (f.required && v?.checked !== true) {
        throw new HotsauceError('bad_request', 'Tick every required box')
      }
      return { ...f, checked: v?.checked === true, filled_at: now }
    }
    if (f.type === 'date') {
      return { ...f, value: dateSigned(v?.value, now), filled_at: now }
    }
    if (f.type === 'signature' || f.type === 'initials') {
      if (v?.image) {
        checkMarkImage(v.image, label)
        const input = v.input === 'uploaded' ? 'uploaded' : 'drawn'
        return { ...f, input, image: v.image, value: undefined, filled_at: now }
      }
      const typed = v?.value?.replace(/\s+/g, ' ').trim().slice(0, 200)
      if (!typed) throw new HotsauceError('bad_request', `Add your ${label}`)
      return { ...f, input: 'typed', value: typed, image: undefined, filled_at: now }
    }
    const text = v?.value?.trim().slice(0, 5000)
    if (!text && f.required) throw new HotsauceError('bad_request', 'Fill in every required field')
    return text ? { ...f, value: text, filled_at: now } : f
  })
}

const FIELD_LABEL: Record<SignField['type'], string> = {
  signature: 'signature',
  initials: 'initials',
  date: 'date',
  text: 'text',
  checkbox: 'checkbox',
}

/**
 * The date a date field shows: the signer's own calendar date (their device sends it), so an
 * evening in New York isn't stamped with tomorrow's UTC date; anything else, or a date more than
 * a day from the server's, gets the server's date. A signer can't backdate a signature.
 */
function dateSigned(sent: string | undefined, now: string): string {
  const today = now.slice(0, 10)
  const v = sent?.trim() ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return today
  const day = Date.parse(`${v}T00:00:00Z`)
  if (Number.isNaN(day)) return today
  return Math.abs(day - Date.parse(`${today}T00:00:00Z`)) <= 86_400_000 ? v : today
}

/** A digest of what one signer filled in: the fields' places and values, in id order. */
export function filledDigest(fields: readonly SignField[], signerId: string): string {
  const mine = fields
    .filter((f) => f.signer === signerId)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((f) => [
      f.id,
      f.type,
      f.page,
      f.x,
      f.y,
      f.width,
      f.height,
      f.value ?? null,
      f.checked ?? null,
      f.image ?? null,
    ])
  return createHash('sha256').update(JSON.stringify(mine)).digest('hex')
}

/** Whether each signer's fields are still what their signed event recorded. */
export function fieldsMatchAudit(fm: EnvelopeFrontmatter): boolean {
  for (const a of fm.audit) {
    if (a.event !== 'signed') continue
    const m = (a.meta ?? {}) as Record<string, unknown>
    if (typeof m.fieldsSha256 !== 'string' || typeof m.signerId !== 'string') continue
    if (filledDigest(fm.fields, m.signerId) !== m.fieldsSha256) return false
  }
  return true
}

/** A drawn or uploaded PNG that is a real PNG and small enough to stamp. */
export function checkMarkImage(image: string, label: string): void {
  if (!isPng(image)) throw new HotsauceError('bad_request', `Add your ${label} again`)
  if (!pngFits(image)) {
    throw new HotsauceError('bad_request', `Your ${label} picture is too big; add it again`)
  }
}

/** How one signer made each signature and initials, for the audit trail and certificate. */
export function adoptionOf(
  fields: readonly SignField[],
  signerId: string,
  saved: SavedSignatures | null,
): Array<{ type: MarkKind; input: string; saved: boolean }> {
  const out: Array<{ type: MarkKind; input: string; saved: boolean }> = []
  for (const f of fields) {
    if (f.signer !== signerId || (f.type !== 'signature' && f.type !== 'initials')) continue
    const mark = saved?.[f.type] ?? null
    const reused =
      mark !== null &&
      (mark.input === 'typed'
        ? f.input === 'typed' && f.value === mark.value
        : f.image === mark.image)
    const row = { type: f.type, input: f.input ?? 'typed', saved: reused }
    if (!out.some((o) => o.type === row.type && o.input === row.input && o.saved === row.saved)) {
      out.push(row)
    }
  }
  return out
}

/** Drawn signatures are small: a PNG claiming more than 4000 by 2000 pixels is refused. */
function pngFits(dataUrl: string): boolean {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1, dataUrl.indexOf(',') + 1 + 32)
  const head = Buffer.from(b64, 'base64')
  if (head.length < 24) return false
  const width = head.readUInt32BE(16)
  const height = head.readUInt32BE(20)
  return width > 0 && height > 0 && width <= 4000 && height <= 2000
}

function isPng(dataUrl: string): boolean {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/.exec(dataUrl)
  if (!m?.[1]) return false
  const head = Buffer.from(m[1].slice(0, 16), 'base64')
  return PNG.every((b, i) => head[i] === b)
}

/** The envelope as the engine's records, with each drawn signature's PNG by its field id. */
export function toRecords(fm: EnvelopeFrontmatter): {
  envelope: EnvelopeRecord
  signers: SignerRecord[]
  fields: FieldRecord[]
  audit: AuditEventRecord[]
  images: Map<string, Uint8Array>
} {
  const created = seconds(fm.created)
  const updated = seconds(fm.updated ?? fm.created)
  const envelope: EnvelopeRecord = {
    id: fm.id,
    userId: fm.created_by,
    title: fm.title,
    status: fm.status,
    sourcePdfKey: `files/${fm.source.file}`,
    sourcePdfFilename: fm.source.name,
    sourcePdfSizeBytes: fm.source.size,
    pageCount: fm.source.pages.length,
    sourcePdfHash: fm.source.sha256,
    signedPdfKey: null,
    evidenceKey: null,
    sentAt: fm.sent ? seconds(fm.sent) : created,
    completedAt: fm.completed ? seconds(fm.completed) : null,
    declinedAt: null,
    voidedAt: null,
    createdAt: created,
    updatedAt: updated,
  }
  const signers: SignerRecord[] = fm.signers.map((s) => ({
    id: s.id,
    envelopeId: fm.id,
    name: s.name,
    email: s.email,
    signOrder: s.order,
    status: s.status,
    signedAt: s.signed_at ? seconds(s.signed_at) : null,
    createdAt: created,
    updatedAt: s.signed_at ? seconds(s.signed_at) : created,
  }))
  const images = new Map<string, Uint8Array>()
  const fields: FieldRecord[] = fm.fields.map((f) => {
    if (f.image) {
      images.set(f.id, Buffer.from(f.image.slice(f.image.indexOf(',') + 1), 'base64'))
    }
    return {
      id: f.id,
      envelopeId: fm.id,
      signerId: f.signer,
      type: f.type,
      page: f.page,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      required: f.required,
      // The engine stamps an uploaded picture the same way as a drawn one.
      inputMethod: f.input === 'uploaded' ? 'drawn' : (f.input ?? null),
      value: f.value ?? null,
      checked: f.checked ?? null,
      imageKey: f.image ? f.id : null,
      submittedAt: f.filled_at ? seconds(f.filled_at) : null,
      createdAt: created,
      updatedAt: f.filled_at ? seconds(f.filled_at) : created,
    }
  })
  const audit: AuditEventRecord[] = fm.audit.map((a) => ({
    id: a.id,
    envelopeId: fm.id,
    event: a.event,
    actorType: a.actor,
    actorEmail: a.email,
    ipAddress: a.ip,
    userAgent: a.agent,
    metadata: a.meta,
    createdAt: seconds(a.at),
  }))
  return { envelope, signers, fields, audit, images }
}

export function summary(space: string, fm: EnvelopeFrontmatter): EnvelopeSummary {
  return {
    space,
    id: fm.id,
    title: fm.title,
    status: fm.status,
    sourceName: fm.source.name,
    signers: fm.signers.map((s) => ({ name: s.name, email: s.email, status: s.status })),
    created: fm.created,
    createdBy: fm.created_by,
    updated: fm.updated ?? null,
    completed: fm.completed ?? null,
  }
}

/** The file: frontmatter is the truth; the body is a readable copy of who signed and when. */
export function envelopeFile(fm: EnvelopeFrontmatter): string {
  const data = JSON.parse(JSON.stringify(fm)) as Record<string, unknown>
  const lines = [
    `Sent for signature: ${fm.source.name}`,
    '',
    ...fm.signers.map(
      (s) => `- ${s.name} <${s.email}>: ${s.status}${s.signed_at ? ` ${s.signed_at}` : ''}`,
    ),
    '',
    ...fm.audit.map((a) => `- ${a.at} ${a.event}${a.email ? ` by ${a.email}` : ''}`),
  ]
  return `---\n${toYaml(data, { lineWidth: 0 })}---\n${lines.join('\n')}\n`
}

export function badInput(issue: { path: PropertyKey[]; message: string } | undefined) {
  return new HotsauceError(
    'bad_request',
    `${issue?.path.map(String).join('.') || 'envelope'}: ${issue?.message ?? 'not valid'}`,
  )
}

export const notFound = () => new HotsauceError('not_found', 'No such envelope')
export const changed = () =>
  new HotsauceError('conflict', 'The PDF in Files changed since this envelope was made from it')
export const stale = () =>
  new HotsauceError('conflict', 'Someone changed this envelope at the same time; reload to see it')

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Commits by a signer with no account carry their name and email. */
export function authorOf(s: Pick<Signer, 'name' | 'email'>): Author {
  return { name: s.name, email: s.email }
}

/** A field as placed, before anyone filled it in. */
export function stripFilled(f: SignField): SignField {
  const { value, checked, input, image, filled_at, ...rest } = f
  return rest
}
