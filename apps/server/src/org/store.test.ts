import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrgStore } from './store.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hotsauce-org-store-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function sealLegacy(masterKey: string, plaintext: string) {
  const key = createHash('sha256').update(masterKey).digest()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  }
}

describe('OrgStore versioned secrets & key rotation (Crypto Slice 2)', () => {
  it('seals new secrets in versioned AES-256-GCM envelopes with HKDF key IDs and AAD', () => {
    const dir = tempDir()
    const store = new OrgStore({ dataDir: dir, masterKey: 'master-key-1', env: {} })
    store.saveSecret('ANTHROPIC_API_KEY', 'sk-ant-secret-1234')

    const raw = JSON.parse(readFileSync(path.join(dir, 'org', 'secrets.json'), 'utf8'))
    expect(raw.ANTHROPIC_API_KEY).toMatchObject({
      v: 1,
      alg: 'aes-256-gcm',
      kid: expect.stringMatching(/^hkdf-[0-9a-f]{16}$/),
      iv: expect.any(String),
      tag: expect.any(String),
      ct: expect.any(String),
    })
    expect(store.savedSecret('ANTHROPIC_API_KEY')).toBe('sk-ant-secret-1234')

    // Swapping an envelope onto another secret name must fail AAD authentication
    raw.DEEPGRAM_API_KEY = raw.ANTHROPIC_API_KEY
    writeFileSync(path.join(dir, 'org', 'secrets.json'), JSON.stringify(raw, null, 2))
    expect(store.savedSecret('DEEPGRAM_API_KEY')).toBeNull()
    expect(store.undecryptable()).toEqual(['DEEPGRAM_API_KEY'])
  })

  it('reads legacy pre-Slice-2 unversioned secrets and upgrades them via reSealSecrets()', () => {
    const dir = tempDir()
    const store = new OrgStore({ dataDir: dir, masterKey: 'legacy-master', env: {} })

    // Write a legacy { iv, tag, data } record sealed with SHA-256(masterKey)
    writeFileSync(
      path.join(dir, 'org', 'secrets.json'),
      JSON.stringify({
        CLERK_SECRET_KEY: sealLegacy('legacy-master', 'sk_live_legacy_9999'),
      }),
    )

    expect(store.savedSecret('CLERK_SECRET_KEY')).toBe('sk_live_legacy_9999')
    expect(store.undecryptable()).toEqual([])

    const rotated = store.reSealSecrets()
    expect(rotated).toBe(1)
    // Calling again is a no-op once every secret is on the current HKDF key
    expect(store.reSealSecrets()).toBe(0)

    const upgraded = JSON.parse(readFileSync(path.join(dir, 'org', 'secrets.json'), 'utf8'))
    expect(upgraded.CLERK_SECRET_KEY.v).toBe(1)
    expect(upgraded.CLERK_SECRET_KEY.alg).toBe('aes-256-gcm')
    expect(store.savedSecret('CLERK_SECRET_KEY')).toBe('sk_live_legacy_9999')
  })

  it('rotates secrets across master keys using previousMasterKeys and reSealSecrets()', () => {
    const dir = tempDir()
    const storeV1 = new OrgStore({ dataDir: dir, masterKey: 'key-v1', env: {} })
    storeV1.saveSecret('ANTHROPIC_API_KEY', 'sk-ant-rotate-me')

    // Add key-v2 as current with key-v1 in previousMasterKeys
    const storeV2 = new OrgStore({
      dataDir: dir,
      masterKey: 'key-v2',
      previousMasterKeys: ['key-v1'],
      env: {},
    })
    expect(storeV2.savedSecret('ANTHROPIC_API_KEY')).toBe('sk-ant-rotate-me')
    expect(storeV2.reSealSecrets()).toBe(1)

    // Once re-sealed, key-v1 can be dropped completely
    const storeV2Only = new OrgStore({ dataDir: dir, masterKey: 'key-v2', env: {} })
    expect(storeV2Only.savedSecret('ANTHROPIC_API_KEY')).toBe('sk-ant-rotate-me')
    expect(storeV2Only.undecryptable()).toEqual([])
  })

  it('keeps opening generated master.key secrets after HOTSAUCE_MASTER_KEY is configured', () => {
    const dir = tempDir()
    const initial = new OrgStore({ dataDir: dir, env: {} })
    initial.saveSecret('DEEPGRAM_API_KEY', 'dg-initial-key')

    const withEnvKey = new OrgStore({ dataDir: dir, masterKey: 'new-env-master', env: {} })
    expect(withEnvKey.savedSecret('DEEPGRAM_API_KEY')).toBe('dg-initial-key')
    expect(withEnvKey.reSealSecrets()).toBe(1)
    expect(withEnvKey.savedSecret('DEEPGRAM_API_KEY')).toBe('dg-initial-key')
  })

  it('preserves backward-compatible instanceId and constant-time setup token check', () => {
    const dir = tempDir()
    const store = new OrgStore({ dataDir: dir, masterKey: 'stable-key', env: {} })
    const expectedId = createHash('sha256')
      .update(createHash('sha256').update('stable-key').digest())
      .update('address-probe')
      .digest('hex')
      .slice(0, 24)
    expect(store.instanceId()).toBe(expectedId)

    const token = store.setupToken()
    expect(store.checkSetupToken(token)).toBe(true)
    expect(store.checkSetupToken(`  ${token}  `)).toBe(true)
    expect(store.checkSetupToken('wrong')).toBe(false)
    expect(store.checkSetupToken(null)).toBe(false)
  })
})
