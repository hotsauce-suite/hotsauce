import { describe, expect, it } from 'vitest'
import {
  CryptoError,
  createHasher,
  createKeyRing,
  decrypt,
  decryptUtf8,
  deriveKey,
  type EncryptedEnvelope,
  encrypt,
  hash,
  hmac,
  type KeyMaterial,
  legacySha1,
  randomBytes,
  randomId,
  randomToken,
  rotate,
  safeEqual,
  signToken,
  verifyHmac,
  verifyToken,
} from './index.js'

/** Deterministic PRNG (Mulberry32) for repeatable property tests without extra deps. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function seededBytes(rng: () => number, length: number): Buffer {
  const buf = Buffer.alloc(length)
  for (let i = 0; i < length; i++) {
    buf[i] = Math.floor(rng() * 256)
  }
  return buf
}

function makeKey(id: string, seed: number): KeyMaterial {
  return { id, key: seededBytes(mulberry32(seed), 32) }
}

function flipFirstByte(b64url: string): string {
  const buf = Buffer.from(b64url, 'base64url')
  const first = buf[0]
  if (first === undefined) return Buffer.from([1]).toString('base64url')
  buf[0] = first ^ 0xff
  return buf.toString('base64url')
}

describe('crypto module (Slice 1)', () => {
  describe('randomness, hashing, HMAC, safeEqual', () => {
    it('generates distinct random tokens and UUIDs', () => {
      const tokens = new Set<string>()
      for (let i = 0; i < 64; i++) {
        tokens.add(randomToken())
      }
      expect(tokens.size).toBe(64)
      expect(randomBytes(16)).toHaveLength(16)
      expect(randomId()).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
      expect(() => randomBytes(0)).toThrow(CryptoError)
      expect(() => randomBytes(-1)).toThrow(CryptoError)
    })

    it('hashes and verifies HMACs consistently', () => {
      const digest = hash('hello hotsauce')
      expect(digest).toHaveLength(64)
      expect(hash(Buffer.from('hello hotsauce'))).toBe(digest)

      const mac = hmac('secret-key', 'payload')
      expect(verifyHmac('secret-key', 'payload', mac)).toBe(true)
      expect(verifyHmac('secret-key', 'payload', mac.toUpperCase())).toBe(true)
      expect(verifyHmac('secret-key', 'other', mac)).toBe(false)
      expect(verifyHmac('wrong-key', 'payload', mac)).toBe(false)
      expect(verifyHmac('secret-key', 'payload', 'not-hex')).toBe(false)
      expect(verifyHmac('secret-key', 'payload', mac.slice(0, 10))).toBe(false)
    })

    it('compares values in constant time without throwing on length mismatch', () => {
      expect(safeEqual('abc', 'abc')).toBe(true)
      expect(safeEqual('abc', 'abd')).toBe(false)
      expect(safeEqual('abc', 'abcd')).toBe(false)
      expect(safeEqual('', '')).toBe(true)
      expect(safeEqual('', 'a')).toBe(false)
      expect(safeEqual(Buffer.from([1, 2, 3]), Buffer.from([1, 2, 3]))).toBe(true)
      expect(safeEqual(Buffer.from([1, 2, 3]), Buffer.from([1, 2]))).toBe(false)
    })
  })

  describe('HKDF key derivation', () => {
    it('derives deterministic domain-separated keys', () => {
      const master = randomBytes(32)
      const k1 = deriveKey(master, 'hotsauce:org-secrets:v1')
      const k1Again = deriveKey(master, 'hotsauce:org-secrets:v1')
      const k2 = deriveKey(master, 'hotsauce:backups:v1')
      const kSalted = deriveKey(master, 'hotsauce:org-secrets:v1', 32, 'salt-1')

      expect(k1).toHaveLength(32)
      expect(k1.equals(k1Again)).toBe(true)
      expect(k1.equals(k2)).toBe(false)
      expect(k1.equals(kSalted)).toBe(false)

      expect(() => deriveKey('', 'info')).toThrow(CryptoError)
      expect(() => deriveKey(master, '')).toThrow(CryptoError)
      expect(() => deriveKey(master, 'info', 0)).toThrow(CryptoError)
    })
  })

  describe('AES-256-GCM envelopes (property & security tests)', () => {
    it('round-trips arbitrary byte lengths and always uses unique 96-bit nonces', () => {
      const rng = mulberry32(20261214)
      const key = makeKey('k1', 101)
      const seenIvs = new Set<string>()

      for (let i = 0; i < 100; i++) {
        const len = i === 0 ? 0 : Math.floor(rng() * 512)
        const plaintext = seededBytes(rng, len)
        const aad = i % 2 === 0 ? seededBytes(rng, 16) : undefined
        const env = encrypt(plaintext, key, aad ? { aad } : undefined)

        expect(env.v).toBe(1)
        expect(env.alg).toBe('aes-256-gcm')
        expect(env.kid).toBe('k1')
        expect(seenIvs.has(env.iv)).toBe(false)
        seenIvs.add(env.iv)

        const opened = decrypt(env, key, aad ? { aad } : undefined)
        expect(opened.equals(plaintext)).toBe(true)
      }
      expect(seenIvs.size).toBe(100)
    })

    it('rejects tampering of ciphertext, tag, IV, AAD, version, algorithm, and kid', () => {
      const key = makeKey('k1', 202)
      const env = encrypt('top secret api key', key, { aad: 'org:acme' })

      expect(decryptUtf8(env, key, { aad: 'org:acme' })).toBe('top secret api key')

      // Ciphertext tampering
      expect(() =>
        decrypt({ ...env, ct: flipFirstByte(env.ct) }, key, { aad: 'org:acme' }),
      ).toThrowError(CryptoError)

      // Tag tampering
      expect(() =>
        decrypt({ ...env, tag: flipFirstByte(env.tag) }, key, { aad: 'org:acme' }),
      ).toThrowError(CryptoError)

      // IV tampering
      expect(() =>
        decrypt({ ...env, iv: flipFirstByte(env.iv) }, key, { aad: 'org:acme' }),
      ).toThrowError(CryptoError)

      // Caller AAD mismatch or omission
      expect(() => decrypt(env, key, { aad: 'org:other' })).toThrowError(CryptoError)
      expect(() => decrypt(env, key)).toThrowError(CryptoError)

      // Wrong version
      expect(() =>
        decrypt({ ...env, v: 2 as unknown as 1 }, key, { aad: 'org:acme' }),
      ).toThrowError(CryptoError)

      // Wrong algorithm (algorithm downgrade / confusion)
      expect(() =>
        decrypt({ ...env, alg: 'aes-256-cbc' as unknown as EncryptedEnvelope['alg'] }, key, {
          aad: 'org:acme',
        }),
      ).toThrowError(CryptoError)

      // Swapped kid even when both keys exist in the ring (kid is bound in AAD)
      const ring = createKeyRing(makeKey('k2', 203), [key])
      expect(() => decrypt({ ...env, kid: 'k2' }, ring, { aad: 'org:acme' })).toThrowError(
        CryptoError,
      )
      expect(() => decrypt({ ...env, kid: 'unknown' }, ring, { aad: 'org:acme' })).toThrowError(
        CryptoError,
      )
    })

    it('supports key rings and clean rotation', () => {
      const k1 = makeKey('key-2025', 301)
      const k2 = makeKey('key-2026', 302)
      const k3 = makeKey('key-2027', 303)

      const env1 = encrypt('secret-value', k1, { aad: 'secrets.json' })
      expect(env1.kid).toBe('key-2025')

      const ring2 = createKeyRing(k2, [k1])
      expect(decryptUtf8(env1, ring2, { aad: 'secrets.json' })).toBe('secret-value')

      const rotated = rotate(env1, ring2, { aad: 'secrets.json' })
      expect(rotated.kid).toBe('key-2026')
      expect(rotated.iv).not.toBe(env1.iv)
      expect(decryptUtf8(rotated, k2, { aad: 'secrets.json' })).toBe('secret-value')

      // After retiring k1 completely, rotated envelope still opens on ring3 while old env1 fails
      const ring3 = createKeyRing(k3, [k2])
      expect(decryptUtf8(rotated, ring3, { aad: 'secrets.json' })).toBe('secret-value')
      expect(() => decrypt(env1, ring3, { aad: 'secrets.json' })).toThrowError(CryptoError)

      // Duplicate key IDs rejected
      expect(() => createKeyRing(k2, [k2])).toThrow(CryptoError)
    })
  })

  describe('versioned HMAC tokens (signToken / verifyToken)', () => {
    it('round-trips arbitrary payloads and rotates cleanly', () => {
      const rng = mulberry32(998877)
      const k1 = makeKey('tok-1', 401)
      const k2 = makeKey('tok-2', 402)
      const ring = createKeyRing(k2, [k1])

      for (let i = 0; i < 50; i++) {
        const payload = seededBytes(rng, Math.floor(rng() * 128))
        const signed = signToken(payload, k1)
        expect(verifyToken(signed, ring).equals(payload)).toBe(true)
      }
    })

    it('rejects wrong-algorithm, alg=none, unknown kid, and tampered tokens', () => {
      const k1 = makeKey('tok-1', 501)
      const k2 = makeKey('tok-2', 502)
      const token = signToken('user:alice', k1)
      const [v, alg, kid, payload, mac] = token.split('.')
      if (!v || !alg || !kid || !payload || !mac) throw new Error('unexpected token shape')

      expect(verifyToken(token, k1).toString('utf8')).toBe('user:alice')

      // alg=none / wrong algorithm rejected
      expect(() => verifyToken(`${v}.none.${kid}.${payload}.${mac}`, k1)).toThrow(CryptoError)
      expect(() => verifyToken(`${v}.rs256.${kid}.${payload}.${mac}`, k1)).toThrow(CryptoError)
      expect(() => verifyToken(`${v}.hs512.${kid}.${payload}.${mac}`, k1)).toThrow(CryptoError)

      // Wrong version rejected
      expect(() => verifyToken(`v2.${alg}.${kid}.${payload}.${mac}`, k1)).toThrow(CryptoError)

      // Unknown key id / wrong key rejected
      expect(() => verifyToken(token, k2)).toThrow(CryptoError)
      expect(() =>
        verifyToken(`${v}.${alg}.tok-2.${payload}.${mac}`, createKeyRing(k2, [k1])),
      ).toThrow(CryptoError)

      // Tampered payload or signature rejected
      expect(() => verifyToken(`${v}.${alg}.${kid}.${flipFirstByte(payload)}.${mac}`, k1)).toThrow(
        CryptoError,
      )
      expect(() => verifyToken(`${v}.${alg}.${kid}.${payload}.${flipFirstByte(mac)}`, k1)).toThrow(
        CryptoError,
      )
      expect(() => verifyToken('not.a.valid.token', k1)).toThrow(CryptoError)
    })
  })

  describe('createHasher and legacySha1', () => {
    it('createHasher matches one-shot hash across arbitrary chunk splits', () => {
      const hasher = createHasher('sha256')
      hasher.update('hello ').update(Buffer.from('world', 'utf8'))
      expect(hasher.digestHex()).toBe(hash('hello world'))
    })

    it('legacySha1 computes standard Git blob SHA-1 digests', () => {
      // git hash-object of "hello\n" => "blob 6\0hello\n"
      expect(legacySha1('blob 6\0hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a')
    })
  })
})
