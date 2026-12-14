import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hash } from '../crypto/index.js'
import { BriefcastState } from './store.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hotsauce-briefcast-store-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('BriefcastState (docs/PLAN-crypto-hardening.md F14)', () => {
  it('stores SHA-256 tokenHash and AES-256-GCM sealedToken without plaintext on disk', async () => {
    const store = new BriefcastState(dir, { masterKey: 'briefcast-master-1' })
    const token = await store.rotateFeed('u1', 'alice@example.test')

    const file = path.join(dir, 'briefcast', 'state.json')
    const raw = await readFile(file, 'utf8')
    expect(raw).not.toContain(token)
    expect(raw).toContain(hash(token))
    expect((await stat(file)).mode & 0o777).toBe(0o600)

    const parsed = JSON.parse(raw) as {
      feeds: Record<string, { tokenHash?: string; sealedToken?: { v: number; kid: string } }>
    }
    expect(parsed.feeds.u1?.tokenHash).toBe(hash(token))
    expect(parsed.feeds.u1?.sealedToken?.v).toBe(1)
    expect(parsed.feeds.u1?.sealedToken?.kid).toMatch(/^bc-[0-9a-f]{16}$/)

    // Fresh store instance authenticates via hash and decrypts URL token.
    const reloaded = new BriefcastState(dir, { masterKey: 'briefcast-master-1' })
    expect(await reloaded.userForToken(token)).toBe('u1')
    expect(await reloaded.userForToken('wrong-token')).toBeNull()
    expect(await reloaded.feedToken('u1')).toBe(token)
  })

  it('stores hash-only when no master key exists and still verifies userForToken', async () => {
    const store = new BriefcastState(dir)
    const token = await store.rotateFeed('u2', 'bob@example.test')
    const raw = await readFile(path.join(dir, 'briefcast', 'state.json'), 'utf8')
    expect(raw).not.toContain(token)
    expect(await store.userForToken(token)).toBe('u2')
    expect(await store.feedToken('u2')).toBeNull()
  })

  it('keeps legacy plaintext state.json entries working seamlessly', async () => {
    const legacyToken = 'legacy_feed_token_1234567890'
    await mkdir(path.join(dir, 'briefcast'), { recursive: true })
    await writeFile(
      path.join(dir, 'briefcast', 'state.json'),
      JSON.stringify({
        feeds: { u3: { token: legacyToken, email: 'carol@example.test' } },
        audio: {},
      }),
    )
    const store = new BriefcastState(dir, { masterKey: 'briefcast-master-1' })
    expect(await store.userForToken(legacyToken)).toBe('u3')
    expect(await store.feedToken('u3')).toBe(legacyToken)

    // Rotating replaces the legacy entry with hash + sealed envelope.
    const next = await store.rotateFeed('u3', 'carol@example.test')
    expect(await store.userForToken(legacyToken)).toBeNull()
    expect(await store.userForToken(next)).toBe('u3')
    expect(await readFile(path.join(dir, 'briefcast', 'state.json'), 'utf8')).not.toContain(next)
  })

  it('opens sealed feed tokens across master key rotation via previousMasterKeys', async () => {
    const store1 = new BriefcastState(dir, { masterKey: 'master-v1' })
    const token = await store1.rotateFeed('u4', 'dana@example.test')

    const store2 = new BriefcastState(dir, {
      masterKey: 'master-v2',
      previousMasterKeys: ['master-v1'],
    })
    expect(await store2.userForToken(token)).toBe('u4')
    expect(await store2.feedToken('u4')).toBe(token)

    // Without the old key, hash verification still works while sealedToken fails closed to null.
    const storeWrong = new BriefcastState(dir, { masterKey: 'master-wrong' })
    expect(await storeWrong.userForToken(token)).toBe('u4')
    expect(await storeWrong.feedToken('u4')).toBeNull()
  })
})
