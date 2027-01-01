import type { AuditEntry, EnvelopeFrontmatter, Signer, SignField } from '@hotsauce/format'
import type { SealIdentity } from '@hotsauce/sign'
import type { Files } from '../files/index.js'
import type { GitStore } from '../git/index.js'
import type { Index } from '../index/index.js'
import type { Mailer } from '../mail/index.js'
import type { SpaceService } from '../spaces/index.js'
import type { Syncer } from '../sync/index.js'

export interface EnvelopeSummary {
  space: string
  id: string
  title: string
  status: EnvelopeFrontmatter['status']
  sourceName: string
  signers: Array<Pick<Signer, 'name' | 'email' | 'status'>>
  created: string
  createdBy: string
  updated: string | null
  completed: string | null
}

export interface EnvelopeView extends EnvelopeSummary {
  source: EnvelopeFrontmatter['source']
  signerList: SignerView[]
  fields: SignField[]
  audit: AuditEntry[]
  /** Whether the audit trail's hash chain checks out. */
  auditIntact: boolean
  /** The sealed PDF and certificate in Files, once finished. */
  result: { space: string; signedFile: string; certificateFile: string } | null
  /** Whether the member reading this is a signer who still has to sign. */
  canSign: boolean
  /** Whether this server emails signing links; without it the sender copies them. */
  canEmail: boolean
  /** The ids of the people who can sign now. */
  upNext: string[]
  /** All at once, or one after another. */
  signingOrder: EnvelopeFrontmatter['signing_order']
  blobOid: string
}

/** A signer as the sender sees them: their link's secret hash stays on the server. */
export type SignerView = Omit<Signer, 'token_hash'> & { linkActive: boolean }

/** A signing link made for someone, shown once to the sender. */
export interface SigningLink {
  signer: string
  name: string
  email: string
  url: string
  emailed: boolean
}

/** What a signer with a link sees: their fields only, and nothing about the others' links. */
export interface PublicEnvelope {
  title: string
  sender: string
  org: string
  signer: { id: string; name: string; email: string }
  source: { name: string; pages: EnvelopeFrontmatter['source']['pages'] }
  fields: SignField[]
  status: 'ready' | 'signed' | 'declined' | 'completed' | 'voided'
}

export interface DraftInput {
  title: string
  /** Checked in full by the format's schema. */
  fields: unknown[]
  /** The people on it: `{ id, name, email, order, role }`; unchanged when left out. */
  signers?: unknown[] | undefined
  signingOrder?: 'parallel' | 'sequential' | undefined
  blobOid: string
}

/** What a signer typed, drew or ticked, by field id. */
export interface FilledValue {
  field: string
  value?: string | undefined
  checked?: boolean | undefined
  /** A drawn or uploaded signature or initials, as a PNG data URL. */
  image?: string | undefined
  /** How the signer says an image was made: on the pad (the default) or uploaded. */
  input?: 'typed' | 'drawn' | 'uploaded' | undefined
}

/** A signature or initials to save for next time: typed text, or a drawn or uploaded PNG. */
export type MarkInput =
  | { input: 'typed'; value: string }
  | { input: 'drawn' | 'uploaded'; image: string }

export type MarkKind = 'signature' | 'initials'

export interface RequestMeta {
  ip: string | null
  agent: string | null
}

export interface SignDeps {
  git: Pick<GitStore, 'readFile' | 'commit'>
  index: Pick<Index, 'listFiles' | 'listSpaces'> & Partial<Pick<Index, 'listSentEnvelopes'>>
  spaces: Pick<SpaceService, 'canAccess' | 'visibleSpaces'>
  syncer: Pick<Syncer, 'afterHeadChanged'>
  files: Pick<Files, 'get' | 'peek' | 'bytes' | 'storeFormFile' | 'available' | 'removeStored'> &
    Partial<Pick<Files, 'stream'>>
  /** The install's seal key, made on first use (state/seal-key.ts). */
  sealKey: () => SealIdentity
  /** Shown in a PDF reader's signature panel: the organization, else the product. */
  orgName: string
  productName: string
  /** Sends signing links and finished copies (R12). */
  mailer: Mailer
  /** The server's public address, for signing links. */
  publicUrl: string
  log?: (message: string) => void
  now?: () => Date
}
