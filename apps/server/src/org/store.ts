import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  AEAD_ALGORITHM,
  createKeyRing,
  decryptLegacyAes256Gcm,
  decryptUtf8,
  deriveKey,
  ENVELOPE_VERSION,
  type EncryptedEnvelope,
  encrypt,
  hash,
  hashBytes,
  type KeyMaterial,
  type KeyRing,
  randomBytes,
  randomToken,
  safeEqual,
} from '../crypto/index.js'
import { AddressMoveSchema, addressEnv, PendingMoveSchema } from './address.js'

/**
 * The organization's own settings, chosen in the setup wizard or Settings → Organization rather
 * than in the environment (ARCHITECTURE §11). Kept on the volume beside the SQLite files:
 *
 *   <DATA_DIR>/org/settings.json   name, product name, sign-in domains, admins, storage choices
 *   <DATA_DIR>/org/secrets.json    provider keys, each sealed with AES-256-GCM (versioned envelope)
 *   <DATA_DIR>/org/brand.json      the brand kit (see brand.ts)
 *   <DATA_DIR>/org/assets/         logo and mark files
 *   <DATA_DIR>/org/setup-token     the one-time token that claims a fresh instance
 *
 * The environment always wins over anything here, so an instance configured with env vars (like
 * one deployed before the wizard existed) behaves exactly as before.
 */

export const SECRET_NAMES = [
  'CLERK_SECRET_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPGRAM_API_KEY',
  'GITHUB_TOKEN',
  'FORGEJO_TOKEN',
  'R2_SECRET_ACCESS_KEY',
  'WEBHOOK_SECRET',
  'CHAT_CLAUDE_TOKEN',
  'CHAT_CLAUDE_WEBHOOK_SECRET',
] as const
export type SecretName = (typeof SECRET_NAMES)[number]

export const OrgSettingsSchema = z.object({
  orgName: z.string().trim().max(80).default(''),
  productName: z.string().trim().max(40).default(''),
  allowedDomains: z.array(z.string()).default([]),
  /** People outside those domains who may sign in too: exact addresses. */
  allowedEmails: z.array(z.string()).default([]),
  adminEmails: z.array(z.string()).default([]),
  clerkPublishableKey: z.string().trim().default(''),
  hostKind: z.enum(['local', 'github', 'forgejo']).default('local'),
  githubOrg: z.string().trim().default(''),
  /** A self-hosted Forgejo (or Gitea-compatible) server: its address and organization. */
  forgejoUrl: z.string().trim().default(''),
  forgejoOrg: z.string().trim().default(''),
  /**
   * Big files' bucket. Cloudflare R2 by account id, or any S3-compatible service by endpoint (which
   * wins); the access key, secret and bucket fields serve both.
   */
  s3Endpoint: z.string().trim().default(''),
  s3Region: z.string().trim().default(''),
  r2AccountId: z.string().trim().default(''),
  r2AccessKeyId: z.string().trim().default(''),
  r2Bucket: z.string().trim().default(''),
  keepAudio: z.boolean().default(false),
  chatUrl: z.string().trim().default(''),
  /** The Claude Code routine that answers @mentions in chat ('' = off). docs/PLAN-chat-claude.md */
  chatClaudeRoutineId: z.string().trim().max(100).default(''),
  /** Read-only links open for anyone with the link, signed out too (ARCHITECTURE §20). */
  publicShareLinks: z.boolean().default(false),
  /** Members' devices keep a copy of what they read, for opening offline (docs/PLAN-offline.md, B10). */
  deviceCopies: z.boolean().default(true),
  /** The built-in assistant's model ('' = the default) and monthly limit per member in USD (0 = none). */
  assistantModel: z.string().trim().max(100).default(''),
  peopleResearch: z.boolean().default(false),
  assistantMonthlyLimitUsd: z.number().min(0).max(100_000).default(0),
  /** Where the Today header shows weather for a member who hasn't picked a place (§16.5). */
  weatherPlace: z
    .object({
      name: z.string().trim().min(1).max(80),
      detail: z.string().trim().max(120).default(''),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
    })
    .nullable()
    .default(null),
  /**
   * The team-space doc the Getting started tile opens for its last step ('' = just Docs).
   * docs/PLAN-getting-started.md H1.
   */
  startHereDoc: z.string().max(500).default(''),
  /** Steps of the setup wizard the admin has been through, so it resumes where they left off. */
  stepsDone: z.array(z.string()).default([]),
  setupComplete: z.boolean().default(false),
  completedAt: z.string().optional(),
  /**
   * A move to a new address made in Settings (docs/PLAN-change-address.md). It wins over the
   * environment's PUBLIC_URL, LEGACY_HOSTS and CLERK_PUBLISHABLE_KEY, and nothing else.
   */
  addressMove: AddressMoveSchema.nullable().default(null),
  /** A move waiting for Clerk to answer at the new address; the server switches when it does. */
  addressPending: PendingMoveSchema.nullable().default(null),
})
export type OrgSettings = z.infer<typeof OrgSettingsSchema>

const LegacySealedSchema = z.object({ iv: z.string(), tag: z.string(), data: z.string() })
const VersionedSealedSchema = z.object({
  v: z.literal(ENVELOPE_VERSION),
  alg: z.literal(AEAD_ALGORITHM),
  kid: z.string().min(1),
  iv: z.string(),
  tag: z.string(),
  ct: z.string(),
})
const SealedSchema = z.union([VersionedSealedSchema, LegacySealedSchema])
type SealedEntry = z.infer<typeof SealedSchema>
const SecretsFileSchema = z.record(z.string(), SealedSchema)

function isVersionedEnvelope(entry: SealedEntry): entry is EncryptedEnvelope {
  return 'v' in entry
}

function deriveSecretKeyMaterial(rawMasterKey: string): KeyMaterial {
  const key = deriveKey(rawMasterKey, 'hotsauce:org-secrets:v1')
  const kid = `hkdf-${deriveKey(rawMasterKey, 'hotsauce:org-secrets:kid:v1', 8).toString('hex')}`
  return { id: kid, key }
}

function secretAad(name: SecretName): string {
  return `hotsauce:org-secret:${name}`
}

/** What the browser may see of a secret: whether it's set, and its last four characters. */
export interface SecretStatus {
  set: boolean
  last4: string | null
  /** 'env' when the environment sets it, which overrides (and hides) a saved value. */
  source: 'env' | 'saved' | null
}

export class OrgStore {
  readonly dir: string
  readonly #keyring: KeyRing
  /** Primary SHA-256 key kept for legacy secret decryption and backward-compatible `instanceId()`. */
  readonly #legacyKey: Buffer
  /** Legacy SHA-256 keys (primary + generated `master.key` + previous keys) for pre-Slice-2 records. */
  readonly #legacyKeys: Buffer[] = []
  readonly #env: Record<string, string | undefined>

  constructor(opts: {
    dataDir: string
    /** HOTSAUCE_MASTER_KEY: derived via HKDF-SHA256. Generated on the volume if unset. */
    masterKey?: string
    /** Retired master keys accepted when opening or rotating previously sealed secrets. */
    previousMasterKeys?: readonly string[]
    env?: Record<string, string | undefined>
  }) {
    this.dir = path.join(opts.dataDir, 'org')
    this.#env = opts.env ?? process.env
    mkdirSync(path.join(this.dir, 'assets'), { recursive: true })

    const activeRaw = opts.masterKey || this.#generatedKey()
    const current = deriveSecretKeyMaterial(activeRaw)
    this.#legacyKey = hashBytes(activeRaw)
    this.#legacyKeys.push(this.#legacyKey)

    const previousMaterials: KeyMaterial[] = []
    const seenIds = new Set<string>([current.id])
    const addPreviousRaw = (raw: string) => {
      if (!raw) return
      const legacy = hashBytes(raw)
      if (!this.#legacyKeys.some((k) => k.equals(legacy))) {
        this.#legacyKeys.push(legacy)
      }
      const material = deriveSecretKeyMaterial(raw)
      if (!seenIds.has(material.id)) {
        seenIds.add(material.id)
        previousMaterials.push(material)
      }
    }

    // Secrets saved before HOTSAUCE_MASTER_KEY was set were sealed with the generated key; keep
    // opening them (new saves use the new key).
    const generated = path.join(this.dir, 'master.key')
    if (opts.masterKey && existsSync(generated)) {
      addPreviousRaw(readFileSync(generated, 'utf8').trim())
    }
    for (const prev of opts.previousMasterKeys ?? []) {
      addPreviousRaw(prev)
    }
    this.#keyring = createKeyRing(current, previousMaterials)
  }

  // Without HOTSAUCE_MASTER_KEY the key lives on the volume next to what it seals. That still keeps
  // keys out of backups of settings.json and out of every API response; the deploy script sets one.
  #generatedKey(): string {
    const file = path.join(this.dir, 'master.key')
    if (!existsSync(file)) {
      writeAtomic(file, randomBytes(32).toString('base64'))
      console.warn('HOTSAUCE_MASTER_KEY is not set: generated one on the data volume')
    }
    return readFileSync(file, 'utf8').trim()
  }

  /**
   * A stable id for this instance that reveals nothing about it, so the address checks can tell
   * whether a new address reaches this same server (/api/org/address-probe).
   */
  instanceId(): string {
    return hash(Buffer.concat([this.#legacyKey, Buffer.from('address-probe')])).slice(0, 24)
  }

  /** The environment values a move made in Settings overrides (see `addressEnv`). */
  addressEnv(env: Record<string, string | undefined> = this.#env): Record<string, string> {
    // The way back if a move went wrong and nobody can sign in: set this and restart.
    if (env.HOTSAUCE_IGNORE_ADDRESS_MOVE === 'true') return {}
    return addressEnv(this.settings().addressMove, env)
  }

  #settingsCache: { stamp: string; value: OrgSettings } | null = null

  settings(): OrgSettings {
    const file = path.join(this.dir, 'settings.json')
    let stamp: string
    try {
      const s = statSync(file)
      stamp = `${s.mtimeMs}:${s.size}`
    } catch {
      this.#settingsCache = null
      return OrgSettingsSchema.parse({})
    }
    if (this.#settingsCache?.stamp === stamp) return this.#settingsCache.value
    try {
      const value = OrgSettingsSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
      this.#settingsCache = { stamp, value }
      return value
    } catch (err) {
      this.#settingsCache = null
      throw new Error(`${file} is not valid: ${(err as Error).message}`)
    }
  }

  saveSettings(patch: { [K in keyof OrgSettings]?: OrgSettings[K] | undefined }): OrgSettings {
    const next = OrgSettingsSchema.parse({ ...this.settings(), ...defined(patch) })
    const file = path.join(this.dir, 'settings.json')
    writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`)
    try {
      const s = statSync(file)
      this.#settingsCache = { stamp: `${s.mtimeMs}:${s.size}`, value: next }
    } catch {
      this.#settingsCache = null
    }
    return next
  }

  #secrets(): Record<string, SealedEntry> {
    const file = path.join(this.dir, 'secrets.json')
    if (!existsSync(file)) return {}
    return SecretsFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
  }

  /** The saved value, decrypted. Not the environment's: see `effectiveSecret`. */
  savedSecret(name: SecretName): string | null {
    const sealed = this.#secrets()[name]
    if (!sealed) return null
    if (isVersionedEnvelope(sealed)) {
      try {
        return decryptUtf8(sealed, this.#keyring, { aad: secretAad(name) })
      } catch {
        console.error(`org secret ${name} can't be decrypted with the current HOTSAUCE_MASTER_KEY`)
        return null
      }
    }
    const iv = Buffer.from(sealed.iv, 'base64')
    const tag = Buffer.from(sealed.tag, 'base64')
    const data = Buffer.from(sealed.data, 'base64')
    for (const key of this.#legacyKeys) {
      try {
        return decryptLegacyAes256Gcm(key, iv, tag, data).toString('utf8')
      } catch {
        // Try the next legacy key.
      }
    }
    // The master key changed since it was saved; the admin has to enter it again.
    console.error(`org secret ${name} can't be decrypted with the current HOTSAUCE_MASTER_KEY`)
    return null
  }

  /** Saved secrets that no key can open: the master key changed since they were saved. */
  undecryptable(): SecretName[] {
    const saved = this.#secrets()
    return SECRET_NAMES.filter((n) => saved[n] && this.savedSecret(n) === null)
  }

  effectiveSecret(name: SecretName): string | null {
    return this.#env[name] || this.savedSecret(name)
  }

  /** Saves (or, with an empty value, deletes) a secret using a versioned AES-256-GCM envelope. */
  saveSecret(name: SecretName, value: string): void {
    const all = this.#secrets()
    const trimmed = value.trim()
    if (trimmed === '') delete all[name]
    else {
      all[name] = encrypt(trimmed, this.#keyring, { aad: secretAad(name) })
    }
    writeAtomic(path.join(this.dir, 'secrets.json'), `${JSON.stringify(all, null, 2)}\n`)
  }

  /**
   * Re-seals any legacy unversioned secrets or secrets encrypted under a retired key ID using the
   * current HKDF key. Returns the number of secrets re-sealed.
   */
  reSealSecrets(): number {
    const all = this.#secrets()
    let rotated = 0
    for (const name of SECRET_NAMES) {
      const entry = all[name]
      if (!entry) continue
      if (isVersionedEnvelope(entry) && entry.kid === this.#keyring.current.id) continue
      const plaintext = this.savedSecret(name)
      if (plaintext === null) continue
      all[name] = encrypt(plaintext, this.#keyring, { aad: secretAad(name) })
      rotated++
    }
    if (rotated > 0) {
      writeAtomic(path.join(this.dir, 'secrets.json'), `${JSON.stringify(all, null, 2)}\n`)
    }
    return rotated
  }

  secretStatus(name: SecretName): SecretStatus {
    const fromEnv = this.#env[name]
    const value = fromEnv || this.savedSecret(name)
    if (!value) return { set: false, last4: null, source: null }
    return { set: true, last4: value.slice(-4), source: fromEnv ? 'env' : 'saved' }
  }

  /**
   * Saved settings and secrets as environment variables, for `loadConfig`. The caller puts the real
   * environment on top, so env always wins. Empty values are left out.
   */
  toEnv(opts: { asIfComplete?: boolean } = {}): Record<string, string> {
    const s = this.settings()
    const out: Record<string, string> = {}
    // Until the wizard finishes, nothing saved takes effect: a half-entered sign-in key must not
    // end setup mode early. `asIfComplete` previews the config finishing would start with.
    if (!s.setupComplete && !opts.asIfComplete) return out
    const put = (k: string, v: string | null | undefined) => {
      if (v) out[k] = v
    }
    put('ORG_NAME', s.orgName)
    put('PRODUCT_NAME', s.productName)
    put('ALLOWED_EMAIL_DOMAINS', s.allowedDomains.join(','))
    put('ALLOWED_EMAILS', s.allowedEmails.join(','))
    put('ADMIN_EMAILS', s.adminEmails.join(','))
    put('CLERK_PUBLISHABLE_KEY', s.clerkPublishableKey)
    put('CHAT_URL', s.chatUrl)
    put('HOST_KIND', s.hostKind)
    if (s.hostKind === 'github') put('GITHUB_ORG', s.githubOrg)
    if (s.hostKind === 'forgejo') {
      put('FORGEJO_URL', s.forgejoUrl)
      put('FORGEJO_ORG', s.forgejoOrg)
    }
    if (s.s3Endpoint && s.r2AccessKeyId && s.r2Bucket) {
      put('S3_ENDPOINT', s.s3Endpoint)
      put('S3_REGION', s.s3Region || 'auto')
      put('S3_BUCKET', s.r2Bucket)
      put('S3_ACCESS_KEY_ID', s.r2AccessKeyId)
      put('S3_SECRET_ACCESS_KEY', this.savedSecret('R2_SECRET_ACCESS_KEY'))
    } else if (s.r2AccountId && s.r2AccessKeyId && s.r2Bucket) {
      put('R2_ACCOUNT_ID', s.r2AccountId)
      put('R2_ACCESS_KEY_ID', s.r2AccessKeyId)
      put('R2_BUCKET', s.r2Bucket)
    }
    if (s.keepAudio) put('KEEP_AUDIO', 'true')
    for (const name of SECRET_NAMES) put(name, this.savedSecret(name))
    return out
  }

  /**
   * Builds the environment map fed to `loadConfig` at startup and in `nextConfigProblems`,
   * keeping precedence identical in both places: saved settings < extra (e.g. generated VAPID) <
   * `HOTSAUCE_SETUP_PENDING` < real env < `addressMove` overrides.
   */
  runtimeEnv(
    opts: {
      env?: Record<string, string | undefined>
      asIfComplete?: boolean
      extra?: Record<string, string>
    } = {},
  ): Record<string, string | undefined> {
    const env = opts.env ?? this.#env
    const complete = opts.asIfComplete ? true : this.settings().setupComplete
    return {
      ...this.toEnv(opts.asIfComplete ? { asIfComplete: true } : {}),
      ...opts.extra,
      HOTSAUCE_SETUP_PENDING: complete ? 'false' : 'true',
      ...env,
      // A move to a new address made in Settings wins over the environment's address, old
      // addresses and Clerk key, and nothing else (docs/PLAN-change-address.md R5).
      ...this.addressEnv(env),
    }
  }

  // --- The setup token -------------------------------------------------------------------------

  /**
   * The token that claims this instance: HOTSAUCE_SETUP_TOKEN when set (the setup password a
   * Deploy to Cloudflare form asks for), else one generated on first call.
   */
  /** Whether the setup token is a password the deployer chose (and so must never be printed). */
  setupTokenFromEnv(): boolean {
    return Boolean(this.#env.HOTSAUCE_SETUP_TOKEN?.trim())
  }

  setupToken(): string {
    const fromEnv = this.#env.HOTSAUCE_SETUP_TOKEN?.trim()
    if (fromEnv) return fromEnv
    const file = path.join(this.dir, 'setup-token')
    if (!existsSync(file)) writeAtomic(file, randomToken(24))
    return readFileSync(file, 'utf8').trim()
  }

  /** The real environment this instance runs under, which always wins over saved settings. */
  get env(): Record<string, string | undefined> {
    return this.#env
  }

  /** The saved settings and secrets as they are on disk, to put back with `restore`. */
  snapshot(): Record<'settings.json' | 'secrets.json', string | null> {
    const read = (f: string) => {
      const file = path.join(this.dir, f)
      return existsSync(file) ? readFileSync(file, 'utf8') : null
    }
    return { 'settings.json': read('settings.json'), 'secrets.json': read('secrets.json') }
  }

  restore(snap: Record<'settings.json' | 'secrets.json', string | null>): void {
    this.#settingsCache = null
    for (const [f, content] of Object.entries(snap)) {
      const file = path.join(this.dir, f)
      if (content === null) rmSync(file, { force: true })
      else writeAtomic(file, content)
    }
  }

  /** Finishing setup spends the token; a later setup mode makes a new one. */
  clearSetupToken(): void {
    rmSync(path.join(this.dir, 'setup-token'), { force: true })
  }

  checkSetupToken(candidate: string | undefined | null): boolean {
    if (!candidate) return false
    return safeEqual(this.setupToken(), candidate.trim())
  }

  // --- Assets ----------------------------------------------------------------------------------

  assetPath(name: string): string {
    return path.join(this.dir, 'assets', path.basename(name))
  }
}

function writeAtomic(file: string, contents: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, contents, { mode: 0o600 })
  renameSync(tmp, file)
  chmodSync(file, 0o600)
}

export { writeAtomic }

/** Drops keys whose value is undefined, so a patch never resets a field to its default. */
function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
}
