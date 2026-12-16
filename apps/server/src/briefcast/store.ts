import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
  AEAD_ALGORITHM,
  createKeyRing,
  decryptUtf8,
  deriveKey,
  ENVELOPE_VERSION,
  type EncryptedEnvelope,
  encrypt,
  hash,
  type KeyMaterial,
  type KeyRing,
  randomToken,
  safeEqual,
} from '../crypto/index.js'
import { KeyedMutex } from '../git/mutex.js'

const EnvelopeSchema = z.object({
  v: z.literal(ENVELOPE_VERSION),
  alg: z.literal(AEAD_ALGORITHM),
  kid: z.string().min(1),
  iv: z.string(),
  tag: z.string(),
  ct: z.string(),
})

const FeedEntrySchema = z.union([
  z.object({
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
    sealedToken: EnvelopeSchema.optional(),
    email: z.string(),
  }),
  /** Legacy pre-Slice-5 plaintext feed entry; still verified and readable. */
  z.object({ token: z.string(), email: z.string() }),
])
type FeedEntry = z.infer<typeof FeedEntrySchema>

const State = z.object({
  /** userId → the member's private podcast feed record (SHA-256 token hash + sealed URL token). */
  feeds: z.record(z.string(), FeedEntrySchema).default({}),
  /** Audio object key → who and which day, so audio older than 30 days can be deleted. */
  audio: z.record(z.string(), z.object({ userId: z.string(), date: z.string() })).default({}),
})
type State = z.infer<typeof State>

function deriveBriefcastKey(rawKey: string): KeyMaterial {
  const key = deriveKey(rawKey, 'hotsauce:briefcast:v1')
  const kid = `bc-${deriveKey(rawKey, 'hotsauce:briefcast:kid:v1', 8).toString('hex')}`
  return { id: kid, key }
}

function resolveBriefcastKeyRing(
  dataDir: string,
  opts?: { masterKey?: string; previousMasterKeys?: readonly string[] },
): KeyRing | null {
  const masterFile = path.join(dataDir, 'org', 'master.key')
  const generated = existsSync(masterFile) ? readFileSync(masterFile, 'utf8').trim() || null : null
  const activeRaw = opts?.masterKey || generated
  if (!activeRaw) return null

  const current = deriveBriefcastKey(activeRaw)
  const seen = new Set<string>([current.id])
  const previous: KeyMaterial[] = []
  const addPrev = (raw: string | null | undefined) => {
    if (!raw) return
    const material = deriveBriefcastKey(raw)
    if (!seen.has(material.id)) {
      seen.add(material.id)
      previous.push(material)
    }
  }
  if (opts?.masterKey && generated) addPrev(generated)
  for (const prev of opts?.previousMasterKeys ?? []) addPrev(prev)
  return createKeyRing(current, previous)
}

function feedAad(userId: string): string {
  return `hotsauce:briefcast-feed:${userId}`
}

/**
 * Briefcast's volume state (`DATA_DIR/briefcast/state.json`): feed tokens and which audio objects
 * exist. Not member data: losing it only means feed URLs must be made again and old audio waits
 * for a manual clean-up. The scripts themselves are in Git.
 *
 * Feed tokens are verified against their SHA-256 hash (`tokenHash`) in constant time, and when a
 * master key is present the display copy is sealed with AES-256-GCM (`sealedToken`) rather than
 * stored in plaintext (docs/PLAN-crypto-hardening.md F14).
 */
export class BriefcastState {
  readonly #file: string
  readonly #keyring: KeyRing | null
  readonly #lock = new KeyedMutex()
  #state: State | null = null

  constructor(
    dataDir: string,
    opts?: { masterKey?: string; previousMasterKeys?: readonly string[] },
  ) {
    this.#file = path.join(dataDir, 'briefcast', 'state.json')
    this.#keyring = resolveBriefcastKeyRing(dataDir, opts)
  }

  async feedToken(userId: string): Promise<string | null> {
    const entry = (await this.#load()).feeds[userId]
    if (!entry) return null
    if ('token' in entry) return entry.token
    if (!entry.sealedToken || !this.#keyring) return null
    try {
      return decryptUtf8(entry.sealedToken, this.#keyring, { aad: feedAad(userId) })
    } catch {
      return null
    }
  }

  /** A new feed token for the member; the old one stops working. */
  async rotateFeed(userId: string, email: string): Promise<string> {
    const token = randomToken(24)
    const tokenHash = hash(token)
    const sealedToken: EncryptedEnvelope | undefined = this.#keyring
      ? encrypt(token, this.#keyring, { aad: feedAad(userId) })
      : undefined
    await this.#update((s) => {
      s.feeds[userId] = {
        tokenHash,
        ...(sealedToken ? { sealedToken } : {}),
        email,
      }
    })
    return token
  }

  async removeFeed(userId: string): Promise<void> {
    await this.#update((s) => {
      delete s.feeds[userId]
    })
  }

  /** The member a feed token belongs to, compared in constant time via SHA-256 digest. */
  async userForToken(token: string): Promise<string | null> {
    const candidateHash = hash(token)
    for (const [userId, feed] of Object.entries((await this.#load()).feeds)) {
      if ('tokenHash' in feed) {
        if (safeEqual(candidateHash, feed.tokenHash)) return userId
      } else if (safeEqual(token, feed.token)) {
        return userId
      }
    }
    return null
  }

  /**
   * Replaces plaintext feed tokens left from before tokens were hashed with a hash and a sealed
   * copy, and moves sealed copies made under a retired master key onto the current one, so the
   * retired key can be dropped. Run at startup; returns how many feeds changed.
   */
  /** Seals every feed token under the current key; `warn` hears about one no key opens. */
  async reseal(warn: (message: string) => void = () => {}): Promise<number> {
    const keyring = this.#keyring
    let changed = 0
    await this.#update((s) => {
      for (const [userId, feed] of Object.entries(s.feeds)) {
        if ('token' in feed) {
          s.feeds[userId] = {
            tokenHash: hash(feed.token),
            ...(keyring
              ? { sealedToken: encrypt(feed.token, keyring, { aad: feedAad(userId) }) }
              : {}),
            email: feed.email,
          }
          changed++
        } else if (keyring && feed.sealedToken && feed.sealedToken.kid !== keyring.current.id) {
          let token: string
          try {
            token = decryptUtf8(feed.sealedToken, keyring, { aad: feedAad(userId) })
          } catch {
            // No key opens it: the link still works (its hash is kept), but the copy shown in
            // Settings can't be read until the key it was sealed with is given back.
            warn(
              `Briefcast feed link for ${userId} is sealed by a master key this start doesn't have.`,
            )
            continue
          }
          feed.sealedToken = encrypt(token, keyring, { aad: feedAad(userId) })
          changed++
        }
      }
      return changed > 0
    })
    return changed
  }

  async recordAudio(key: string, userId: string, date: string): Promise<void> {
    await this.#update((s) => {
      s.audio[key] = { userId, date }
    })
  }

  /** Audio keys dated before `date` (ISO day). */
  async audioBefore(date: string): Promise<string[]> {
    return Object.entries((await this.#load()).audio)
      .filter(([, a]) => a.date < date)
      .map(([key]) => key)
  }

  async forgetAudio(keys: string[]): Promise<void> {
    if (keys.length === 0) return
    await this.#update((s) => {
      for (const key of keys) delete s.audio[key]
    })
  }

  async #load(): Promise<State> {
    if (this.#state) return this.#state
    try {
      this.#state = State.parse(JSON.parse(await readFile(this.#file, 'utf8')))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      this.#state = State.parse({})
    }
    return this.#state
  }

  /** Applies `change` and saves; a change that returns false had nothing to save. */
  async #update(change: (s: State) => boolean | undefined | void): Promise<void> {
    await this.#lock.run('state', async () => {
      const state = await this.#load()
      if (change(state) === false) return
      await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 })
      const tmp = `${this.#file}.tmp`
      await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
      await rename(tmp, this.#file)
      await chmod(this.#file, 0o600)
    })
  }
}
