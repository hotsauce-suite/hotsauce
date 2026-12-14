import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CryptoError } from '../crypto/index.js'
import { ensurePushKeys } from './push-keys.js'
import { ensureSealKey } from './seal-key.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'hotsauce-seal-key-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('ensureSealKey (docs/PLAN-crypto-hardening.md F4)', () => {
  it('seals the private key at rest when masterKey is provided and keeps 0600 permissions', () => {
    const first = ensureSealKey(dir, 'Acme documents', { masterKey: 'seal-master-key-1' })
    const file = path.join(dir, 'sign', 'seal.json')
    const rawText = readFileSync(file, 'utf8')
    expect(rawText).not.toContain('PRIVATE KEY')
    expect(rawText).not.toContain(first.privateKeyPem)

    const parsed = JSON.parse(rawText) as {
      certificateChainPem?: string[]
      privateKeyPem?: string
      sealedPrivateKey?: { v: number; alg: string; kid: string }
    }
    expect(parsed.privateKeyPem).toBeUndefined()
    expect(parsed.certificateChainPem).toEqual(first.certificateChainPem)
    expect(parsed.sealedPrivateKey?.v).toBe(1)
    expect(parsed.sealedPrivateKey?.alg).toBe('aes-256-gcm')
    expect(parsed.sealedPrivateKey?.kid).toMatch(/^seal-[0-9a-f]{16}$/)
    expect(statSync(file).mode & 0o777).toBe(0o600)

    const second = ensureSealKey(dir, 'Acme documents', { masterKey: 'seal-master-key-1' })
    expect(second).toEqual(first)
  })

  it('transparently upgrades legacy plaintext sign/seal.json without changing the keypair', () => {
    const legacy = ensureSealKey(dir, 'Legacy Co')
    const file = path.join(dir, 'sign', 'seal.json')
    expect(readFileSync(file, 'utf8')).toContain('PRIVATE KEY')

    const upgraded = ensureSealKey(dir, 'Legacy Co', { masterKey: 'new-master-key' })
    expect(upgraded).toEqual(legacy)
    const after = readFileSync(file, 'utf8')
    expect(after).not.toContain('PRIVATE KEY')
    expect(JSON.parse(after).sealedPrivateKey.v).toBe(1)
  })

  it('opens and re-seals across key rotation and org/master.key upgrades', () => {
    mkdirSync(path.join(dir, 'org'), { recursive: true })
    writeFileSync(path.join(dir, 'org', 'master.key'), 'generated-volume-key\n', { mode: 0o600 })

    // Sealed using volume org/master.key automatically.
    const first = ensureSealKey(dir, 'Acme')
    const file = path.join(dir, 'sign', 'seal.json')
    const kid0 = JSON.parse(readFileSync(file, 'utf8')).sealedPrivateKey.kid as string
    expect(readFileSync(file, 'utf8')).not.toContain('PRIVATE KEY')

    // Later HOTSAUCE_MASTER_KEY is configured: opens via org/master.key and re-seals under new key.
    const second = ensureSealKey(dir, 'Acme', { masterKey: 'env-master-key-1' })
    expect(second).toEqual(first)
    const kid1 = JSON.parse(readFileSync(file, 'utf8')).sealedPrivateKey.kid as string
    expect(kid1).not.toBe(kid0)

    // Explicit rotation via previousMasterKeys.
    const third = ensureSealKey(dir, 'Acme', {
      masterKey: 'env-master-key-2',
      previousMasterKeys: ['env-master-key-1'],
    })
    expect(third).toEqual(first)
    const kid2 = JSON.parse(readFileSync(file, 'utf8')).sealedPrivateKey.kid as string
    expect(kid2).not.toBe(kid1)
  })

  it('fails closed without overwriting when sealed key is opened with wrong or missing masterKey', () => {
    ensureSealKey(dir, 'Acme', { masterKey: 'correct-key' })
    const file = path.join(dir, 'sign', 'seal.json')
    const before = readFileSync(file, 'utf8')

    expect(() => ensureSealKey(dir, 'Acme', { masterKey: 'wrong-key' })).toThrow(CryptoError)
    expect(() => ensureSealKey(dir, 'Acme')).toThrow(/HOTSAUCE_MASTER_KEY/)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})

describe('ensurePushKeys (docs/PLAN-crypto-hardening.md F4)', () => {
  it('seals the VAPID private key at rest and transparently upgrades legacy plaintext files', () => {
    const legacy = ensurePushKeys(dir)
    const file = path.join(dir, 'push', 'vapid.json')
    expect(readFileSync(file, 'utf8')).toContain(legacy.privateKey)

    const upgraded = ensurePushKeys(dir, { masterKey: 'push-master-1' })
    expect(upgraded).toEqual(legacy)
    const after = readFileSync(file, 'utf8')
    expect(after).not.toContain(legacy.privateKey)
    expect(JSON.parse(after).publicKey).toBe(legacy.publicKey)
    expect(JSON.parse(after).sealedPrivateKey.kid).toMatch(/^vapid-[0-9a-f]{16}$/)
    expect(statSync(file).mode & 0o777).toBe(0o600)

    // Rotation re-seals under new key.
    const rotated = ensurePushKeys(dir, {
      masterKey: 'push-master-2',
      previousMasterKeys: ['push-master-1'],
    })
    expect(rotated).toEqual(legacy)

    // Wrong or missing key fails closed without clobbering.
    const snapshot = readFileSync(file, 'utf8')
    expect(() => ensurePushKeys(dir, { masterKey: 'bad-key' })).toThrow(CryptoError)
    expect(() => ensurePushKeys(dir)).toThrow(/HOTSAUCE_MASTER_KEY/)
    expect(readFileSync(file, 'utf8')).toBe(snapshot)
  })
})
