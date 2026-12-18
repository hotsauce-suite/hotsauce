import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes as nodeRandomBytes,
  randomUUID,
  scryptSync,
  sign,
  timingSafeEqual,
} from 'node:crypto'

export type HashAlgorithm = 'sha256' | 'sha384' | 'sha512'
export type SymmetricAlgorithm = 'aes-256-gcm'
export type TokenAlgorithm = 'hs256'

export const ENVELOPE_VERSION = 1 as const
export const AEAD_ALGORITHM: SymmetricAlgorithm = 'aes-256-gcm'
export const AEAD_KEY_BYTES = 32
export const AEAD_IV_BYTES = 12
export const AEAD_TAG_BYTES = 16
export const TOKEN_VERSION = 'v1' as const
export const TOKEN_ALGORITHM: TokenAlgorithm = 'hs256'

export type CryptoErrorCode =
  | 'INVALID_ARGUMENT'
  | 'INVALID_ENVELOPE'
  | 'UNSUPPORTED_ALGORITHM'
  | 'UNKNOWN_KEY_ID'
  | 'DECRYPT_FAILED'
  | 'INVALID_TOKEN'

export class CryptoError extends Error {
  readonly code: CryptoErrorCode
  constructor(code: CryptoErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CryptoError'
    this.code = code
  }
}

export interface KeyMaterial {
  /** Stable key identifier recorded in envelopes and tokens for rotation. */
  id: string
  /** Raw 32-byte key material (AES-256-GCM / HS256). */
  key: Uint8Array
}

export interface KeyRing {
  /** Active key used for all new encryptions and signatures. */
  current: KeyMaterial
  /** Retired keys accepted only for decrypting/verifying existing data. */
  previous?: readonly KeyMaterial[]
}

export interface EncryptedEnvelope {
  v: typeof ENVELOPE_VERSION
  alg: SymmetricAlgorithm
  kid: string
  iv: string
  tag: string
  ct: string
}

export interface EncryptOptions {
  /** Optional caller additional authenticated data bound to the ciphertext. */
  aad?: string | Uint8Array
}

function toBuffer(input: string | Uint8Array): Buffer {
  return typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
}

function assertKeyId(id: string): void {
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new CryptoError(
      'INVALID_ARGUMENT',
      'Key id must be 1-64 ASCII characters from [A-Za-z0-9_-]',
    )
  }
}

function assertKeyMaterial(material: KeyMaterial, minBytes = AEAD_KEY_BYTES): Buffer {
  assertKeyId(material.id)
  if (!(material.key instanceof Uint8Array) || material.key.byteLength !== minBytes) {
    throw new CryptoError('INVALID_ARGUMENT', `Key "${material.id}" must be ${minBytes} bytes`)
  }
  return Buffer.from(material.key)
}

function isKeyRing(value: KeyMaterial | KeyRing): value is KeyRing {
  return 'current' in value
}

function lookupKey(keyring: KeyMaterial | KeyRing, kid: string): KeyMaterial {
  if (!isKeyRing(keyring)) {
    if (keyring.id === kid) return keyring
    throw new CryptoError('UNKNOWN_KEY_ID', `Unknown key id "${kid}"`)
  }
  if (keyring.current.id === kid) return keyring.current
  for (const prev of keyring.previous ?? []) {
    if (prev.id === kid) return prev
  }
  throw new CryptoError('UNKNOWN_KEY_ID', `Unknown key id "${kid}"`)
}

function buildEnvelopeAad(
  v: number,
  alg: string,
  kid: string,
  callerAad?: string | Uint8Array,
): Buffer {
  const header = Buffer.from(`v${v}\0${alg}\0${kid}\0`, 'utf8')
  if (callerAad === undefined) return header
  return Buffer.concat([header, toBuffer(callerAad)])
}

function decodeStrictBase64Url(value: string, field: string): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new CryptoError('INVALID_ENVELOPE', `Malformed base64url in ${field}`)
  }
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.toString('base64url') !== value) {
    throw new CryptoError('INVALID_ENVELOPE', `Non-canonical base64url in ${field}`)
  }
  return decoded
}

/** Cryptographically secure random bytes. */
export function randomBytes(size: number): Buffer {
  if (!Number.isInteger(size) || size <= 0) {
    throw new CryptoError('INVALID_ARGUMENT', 'randomBytes size must be a positive integer')
  }
  return nodeRandomBytes(size)
}

/** Cryptographically secure random token string (defaults to 256-bit base64url). */
export function randomToken(byteLength = 32, encoding: 'base64url' | 'hex' = 'base64url'): string {
  return randomBytes(byteLength).toString(encoding)
}

/** Cryptographically secure UUIDv4 identifier. */
export function randomId(): string {
  return randomUUID()
}

/** Cryptographic digest returning raw bytes. */
export function hashBytes(data: string | Uint8Array, algorithm: HashAlgorithm = 'sha256'): Buffer {
  return createHash(algorithm).update(toBuffer(data)).digest()
}

/** Cryptographic digest returning lowercase hex. */
export function hash(data: string | Uint8Array, algorithm: HashAlgorithm = 'sha256'): string {
  return hashBytes(data, algorithm).toString('hex')
}

export interface StreamHasher {
  update(data: string | Uint8Array): StreamHasher
  digestHex(): string
  digestBytes(): Buffer
}

/** Incremental streaming cryptographic hasher (e.g. for large file uploads). */
export function createHasher(algorithm: HashAlgorithm = 'sha256'): StreamHasher {
  const h = createHash(algorithm)
  const wrapper: StreamHasher = {
    update(data: string | Uint8Array): StreamHasher {
      h.update(toBuffer(data))
      return wrapper
    },
    digestHex(): string {
      return h.digest('hex')
    },
    digestBytes(): Buffer {
      return h.digest()
    },
  }
  return wrapper
}

/**
 * Non-cryptographic SHA-1 hex digest.
 * ONLY for interoperability with legacy non-security formats (Git blob OIDs and existing search
 * passage fingerprints). Never use for tokens, signatures, integrity checks, or secrets.
 */
export function legacySha1(data: string | Uint8Array): string {
  return createHash('sha1').update(toBuffer(data)).digest('hex')
}

/** Keyed HMAC returning raw bytes. */
export function hmacBytes(
  key: string | Uint8Array,
  data: string | Uint8Array,
  algorithm: HashAlgorithm = 'sha256',
): Buffer {
  return createHmac(algorithm, toBuffer(key)).update(toBuffer(data)).digest()
}

/** Keyed HMAC returning lowercase hex. */
export function hmac(
  key: string | Uint8Array,
  data: string | Uint8Array,
  algorithm: HashAlgorithm = 'sha256',
): string {
  return hmacBytes(key, data, algorithm).toString('hex')
}

/**
 * Constant-time equality for secrets, tokens, and digests.
 * Compares SHA-256 digests in constant time as well as exact byte length so differing
 * lengths never throw or short-circuit early.
 */
export function safeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const aBuf = toBuffer(a)
  const bBuf = toBuffer(b)
  const aDigest = createHash('sha256').update(aBuf).digest()
  const bDigest = createHash('sha256').update(bBuf).digest()
  const digestsMatch = timingSafeEqual(aDigest, bDigest)
  return digestsMatch && aBuf.byteLength === bBuf.byteLength
}

/** Constant-time HMAC verification against an expected hex MAC. */
export function verifyHmac(
  key: string | Uint8Array,
  data: string | Uint8Array,
  expectedHex: string,
  algorithm: HashAlgorithm = 'sha256',
): boolean {
  if (typeof expectedHex !== 'string' || !/^[0-9a-fA-F]+$/.test(expectedHex)) {
    return false
  }
  const actual = hmacBytes(key, data, algorithm)
  if (expectedHex.length !== actual.byteLength * 2) {
    return false
  }
  const expected = Buffer.from(expectedHex, 'hex')
  return timingSafeEqual(actual, expected)
}

/**
 * Domain-separated key derivation via HKDF-SHA256.
 * Always pass a distinct `info` label per purpose (e.g. "hotsauce:org-secrets:v1").
 */
export function deriveKey(
  masterKey: string | Uint8Array,
  info: string,
  length = AEAD_KEY_BYTES,
  salt?: string | Uint8Array,
): Buffer {
  const ikm = toBuffer(masterKey)
  if (ikm.byteLength === 0) {
    throw new CryptoError('INVALID_ARGUMENT', 'masterKey must not be empty')
  }
  if (!info) {
    throw new CryptoError('INVALID_ARGUMENT', 'HKDF info label must not be empty')
  }
  if (!Number.isInteger(length) || length <= 0 || length > 255 * 32) {
    throw new CryptoError('INVALID_ARGUMENT', 'Invalid HKDF output length')
  }
  const saltBuf = salt === undefined ? Buffer.alloc(0) : toBuffer(salt)
  return Buffer.from(hkdfSync('sha256', ikm, saltBuf, Buffer.from(info, 'utf8'), length))
}

/** Construct a validated KeyRing ensuring unique key IDs and valid 32-byte keys. */
export function createKeyRing(
  current: KeyMaterial,
  previous: readonly KeyMaterial[] = [],
): KeyRing {
  assertKeyMaterial(current)
  const seen = new Set<string>([current.id])
  for (const prev of previous) {
    assertKeyMaterial(prev)
    if (seen.has(prev.id)) {
      throw new CryptoError('INVALID_ARGUMENT', `Duplicate key id "${prev.id}" in key ring`)
    }
    seen.add(prev.id)
  }
  return { current, previous: [...previous] }
}

/**
 * Encrypt plaintext with AES-256-GCM using a fresh 96-bit random IV.
 * Version, algorithm, and key ID (plus optional caller AAD) are authenticated via GCM AAD.
 */
export function encrypt(
  plaintext: string | Uint8Array,
  keyOrRing: KeyMaterial | KeyRing,
  options?: EncryptOptions,
): EncryptedEnvelope {
  const material = isKeyRing(keyOrRing) ? keyOrRing.current : keyOrRing
  const keyBuf = assertKeyMaterial(material)
  const iv = randomBytes(AEAD_IV_BYTES)
  const aad = buildEnvelopeAad(ENVELOPE_VERSION, AEAD_ALGORITHM, material.id, options?.aad)
  const cipher = createCipheriv(AEAD_ALGORITHM, keyBuf, iv, { authTagLength: AEAD_TAG_BYTES })
  cipher.setAAD(aad)
  const ct = Buffer.concat([cipher.update(toBuffer(plaintext)), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    v: ENVELOPE_VERSION,
    alg: AEAD_ALGORITHM,
    kid: material.id,
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ct: ct.toString('base64url'),
  }
}

/**
 * Decrypt and authenticate an EncryptedEnvelope using the key matching `envelope.kid`.
 * Rejects tampered headers, key IDs, IVs, tags, ciphertexts, wrong algorithms, and unknown keys.
 */
export function decrypt(
  envelope: EncryptedEnvelope,
  keyOrRing: KeyMaterial | KeyRing,
  options?: EncryptOptions,
): Buffer {
  if (!envelope || typeof envelope !== 'object') {
    throw new CryptoError('INVALID_ENVELOPE', 'Envelope must be an object')
  }
  if (envelope.v !== ENVELOPE_VERSION) {
    throw new CryptoError('INVALID_ENVELOPE', `Unsupported envelope version: ${String(envelope.v)}`)
  }
  if (envelope.alg !== AEAD_ALGORITHM) {
    throw new CryptoError(
      'UNSUPPORTED_ALGORITHM',
      `Unsupported envelope algorithm: ${String(envelope.alg)}`,
    )
  }
  assertKeyId(envelope.kid)
  const material = lookupKey(keyOrRing, envelope.kid)
  const keyBuf = assertKeyMaterial(material)
  const iv = decodeStrictBase64Url(envelope.iv, 'iv')
  const tag = decodeStrictBase64Url(envelope.tag, 'tag')
  const ct = decodeStrictBase64Url(envelope.ct, 'ct')
  if (iv.byteLength !== AEAD_IV_BYTES) {
    throw new CryptoError('INVALID_ENVELOPE', 'Invalid IV length')
  }
  if (tag.byteLength !== AEAD_TAG_BYTES) {
    throw new CryptoError('INVALID_ENVELOPE', 'Invalid auth tag length')
  }
  const aad = buildEnvelopeAad(envelope.v, envelope.alg, envelope.kid, options?.aad)
  try {
    const decipher = createDecipheriv(AEAD_ALGORITHM, keyBuf, iv, {
      authTagLength: AEAD_TAG_BYTES,
    })
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()])
  } catch (err) {
    throw new CryptoError('DECRYPT_FAILED', 'Envelope authentication or decryption failed', {
      cause: err,
    })
  }
}

/** Convenience wrapper around `decrypt()` returning a UTF-8 string. */
export function decryptUtf8(
  envelope: EncryptedEnvelope,
  keyOrRing: KeyMaterial | KeyRing,
  options?: EncryptOptions,
): string {
  return decrypt(envelope, keyOrRing, options).toString('utf8')
}

/** Re-encrypt an envelope under `keyring.current`, preserving optional caller AAD. */
export function rotate(
  envelope: EncryptedEnvelope,
  keyring: KeyRing,
  options?: EncryptOptions,
): EncryptedEnvelope {
  const plaintext = decrypt(envelope, keyring, options)
  return encrypt(plaintext, keyring.current, options)
}

/**
 * Decrypt legacy unversioned AES-256-GCM records (pre-Slice-2 `org/secrets.json` format, no AAD).
 * Do not use for new data; migrate callers via `encrypt()` / `decrypt()`.
 */
export function decryptLegacyAes256Gcm(
  key: Uint8Array,
  iv: Uint8Array,
  tag: Uint8Array,
  ciphertext: Uint8Array,
): Buffer {
  if (key.byteLength !== AEAD_KEY_BYTES) {
    throw new CryptoError('INVALID_ARGUMENT', `Legacy key must be ${AEAD_KEY_BYTES} bytes`)
  }
  if (iv.byteLength !== AEAD_IV_BYTES) {
    throw new CryptoError('INVALID_ENVELOPE', 'Invalid legacy IV length')
  }
  if (tag.byteLength !== AEAD_TAG_BYTES) {
    throw new CryptoError('INVALID_ENVELOPE', 'Invalid legacy auth tag length')
  }
  try {
    const decipher = createDecipheriv(AEAD_ALGORITHM, Buffer.from(key), Buffer.from(iv), {
      authTagLength: AEAD_TAG_BYTES,
    })
    decipher.setAuthTag(Buffer.from(tag))
    return Buffer.concat([decipher.update(Buffer.from(ciphertext)), decipher.final()])
  } catch (err) {
    throw new CryptoError('DECRYPT_FAILED', 'Legacy AES-256-GCM decryption failed', { cause: err })
  }
}

/**
 * Create a compact versioned, key-ID-tagged HMAC-SHA256 token:
 * `v1.hs256.<kid>.<payload_b64url>.<mac_b64url>`
 */
export function signToken(payload: string | Uint8Array, keyOrRing: KeyMaterial | KeyRing): string {
  const material = isKeyRing(keyOrRing) ? keyOrRing.current : keyOrRing
  const keyBuf = assertKeyMaterial(material)
  const payloadB64 = toBuffer(payload).toString('base64url')
  const signingInput = `${TOKEN_VERSION}.${TOKEN_ALGORITHM}.${material.id}.${payloadB64}`
  const mac = hmacBytes(keyBuf, signingInput, 'sha256').toString('base64url')
  return `${signingInput}.${mac}`
}

/**
 * Verify a token created by `signToken()`.
 * Strictly rejects unknown versions, wrong/none algorithms, unknown key IDs, and tampered MACs.
 */
export function verifyToken(token: string, keyOrRing: KeyMaterial | KeyRing): Buffer {
  if (typeof token !== 'string') {
    throw new CryptoError('INVALID_TOKEN', 'Token must be a string')
  }
  const parts = token.split('.')
  if (parts.length !== 5) {
    throw new CryptoError('INVALID_TOKEN', 'Malformed token structure')
  }
  const [version, alg, kid, payloadB64, macB64] = parts
  if (
    version === undefined ||
    alg === undefined ||
    kid === undefined ||
    payloadB64 === undefined ||
    macB64 === undefined
  ) {
    throw new CryptoError('INVALID_TOKEN', 'Malformed token structure')
  }
  if (version !== TOKEN_VERSION) {
    throw new CryptoError('INVALID_TOKEN', `Unsupported token version: ${version}`)
  }
  if (alg !== TOKEN_ALGORITHM) {
    throw new CryptoError('UNSUPPORTED_ALGORITHM', `Unsupported token algorithm: ${alg}`)
  }
  assertKeyId(kid)
  const material = lookupKey(keyOrRing, kid)
  const keyBuf = assertKeyMaterial(material)
  const mac = decodeStrictBase64Url(macB64, 'mac')
  if (mac.byteLength !== 32) {
    throw new CryptoError('INVALID_TOKEN', 'Invalid token signature length')
  }
  const signingInput = `${version}.${alg}.${kid}.${payloadB64}`
  const expected = hmacBytes(keyBuf, signingInput, 'sha256')
  if (!timingSafeEqual(mac, expected)) {
    throw new CryptoError('INVALID_TOKEN', 'Token signature verification failed')
  }
  return decodeStrictBase64Url(payloadB64, 'payload')
}

/** Apple provider JWTs require the fixed-width P-256 signature rather than DER. */
export function signAppleToken(data: string, key: string): Buffer {
  return sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' })
}

/** Salted scrypt hash for user-chosen secrets such as link passcodes (`scrypt:<salt>:<hex>`). */
export function hashSecret(secret: string): string {
  const salt = randomBytes(16).toString('hex')
  const derived = scryptSync(secret, salt, 32).toString('hex')
  return `scrypt:${salt}:${derived}`
}

/** Constant-time verification of a secret against a hash produced by `hashSecret()`. */
export function verifySecret(secret: string, stored: string): boolean {
  const parts = stored.split(':')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, salt, hashHex] = parts
  if (!salt || !hashHex || !/^[0-9a-f]+$/i.test(hashHex)) return false
  try {
    const expected = Buffer.from(hashHex, 'hex')
    const actual = scryptSync(secret, salt, expected.length)
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}
