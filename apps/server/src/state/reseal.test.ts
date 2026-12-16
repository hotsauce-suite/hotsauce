import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BriefcastState } from '../briefcast/store.js'
import { OrgStore } from '../org/store.js'
import { masterKeyOptions } from './key-sealing.js'
import { ensurePushKeys } from './push-keys.js'
import { resealAtStartup } from './reseal.js'
import { ensureSealKey } from './seal-key.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'hotsauce-reseal-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const kidOf = (file: string) =>
  JSON.parse(readFileSync(path.join(dir, file), 'utf8')).sealedPrivateKey.kid as string

describe('masterKeyOptions (docs/PLAN-crypto-review.md R1)', () => {
  it('reads the master key and a comma-separated list of retired keys', () => {
    expect(
      masterKeyOptions({
        HOTSAUCE_MASTER_KEY: 'new-key',
        HOTSAUCE_PREVIOUS_MASTER_KEYS: ' old-1 , ,old-2 ',
      }),
    ).toEqual({ masterKey: 'new-key', previousMasterKeys: ['old-1', 'old-2'] })
  })

  it('leaves out what is unset', () => {
    expect(masterKeyOptions({})).toEqual({})
    expect(
      masterKeyOptions({ HOTSAUCE_MASTER_KEY: '', HOTSAUCE_PREVIOUS_MASTER_KEYS: '' }),
    ).toEqual({})
  })
})

describe('resealAtStartup (docs/PLAN-crypto-review.md R2)', () => {
  it('moves every sealed key onto a new master key, so the old one can be dropped', async () => {
    const v1 = { HOTSAUCE_MASTER_KEY: 'master-v1' }
    const org1 = new OrgStore({ dataDir: dir, ...masterKeyOptions(v1), env: {} })
    org1.saveSecret('ANTHROPIC_API_KEY', 'sk-ant-rotate')
    const seal = ensureSealKey(dir, 'Acme', masterKeyOptions(v1))
    const push = ensurePushKeys(dir, masterKeyOptions(v1))
    const feed = await new BriefcastState(dir, masterKeyOptions(v1)).rotateFeed('u1', 'a@x.test')

    // The operator sets a new key and lists the old one as retired, then restarts.
    const v2 = { HOTSAUCE_MASTER_KEY: 'master-v2', HOTSAUCE_PREVIOUS_MASTER_KEYS: 'master-v1' }
    const org2 = new OrgStore({ dataDir: dir, ...masterKeyOptions(v2), env: {} })
    const result = await resealAtStartup(dir, org2, masterKeyOptions(v2))
    expect(result).toEqual({ secrets: 1, sealKey: true, pushKey: true, feeds: 1 })

    // With the retired key gone, everything still opens.
    const only = masterKeyOptions({ HOTSAUCE_MASTER_KEY: 'master-v2' })
    const org3 = new OrgStore({ dataDir: dir, ...only, env: {} })
    expect(org3.savedSecret('ANTHROPIC_API_KEY')).toBe('sk-ant-rotate')
    expect(org3.undecryptable()).toEqual([])
    expect(ensureSealKey(dir, 'Acme', only)).toEqual({
      privateKeyPem: seal.privateKeyPem,
      certificateChainPem: seal.certificateChainPem,
    })
    expect(ensurePushKeys(dir, only)).toEqual(push)
    expect(await new BriefcastState(dir, only).feedToken('u1')).toBe(feed)
  })

  it('changes nothing when everything is already under the current key', async () => {
    const opts = masterKeyOptions({ HOTSAUCE_MASTER_KEY: 'master-v1' })
    const org = new OrgStore({ dataDir: dir, ...opts, env: {} })
    org.saveSecret('DEEPGRAM_API_KEY', 'dg-key')
    ensureSealKey(dir, 'Acme', opts)
    ensurePushKeys(dir, opts)
    const sealKid = kidOf('sign/seal.json')
    expect(await resealAtStartup(dir, org, opts)).toEqual({
      secrets: 0,
      sealKey: false,
      pushKey: false,
      feeds: 0,
    })
    expect(kidOf('sign/seal.json')).toBe(sealKid)
  })

  it('never makes a seal or push key an install did not have', async () => {
    const opts = masterKeyOptions({ HOTSAUCE_MASTER_KEY: 'master-v1' })
    const org = new OrgStore({ dataDir: dir, ...opts, env: {} })
    await resealAtStartup(dir, org, opts)
    expect(() => readFileSync(path.join(dir, 'sign', 'seal.json'))).toThrow()
    expect(() => readFileSync(path.join(dir, 'push', 'vapid.json'))).toThrow()
  })

  it('reports a key it cannot open without stopping the rest', async () => {
    ensureSealKey(dir, 'Acme', masterKeyOptions({ HOTSAUCE_MASTER_KEY: 'lost-key' }))
    const opts = masterKeyOptions({ HOTSAUCE_MASTER_KEY: 'master-v2' })
    const org = new OrgStore({ dataDir: dir, ...opts, env: {} })
    org.saveSecret('DEEPGRAM_API_KEY', 'dg-key')
    const errors: string[] = []
    const result = await resealAtStartup(dir, org, opts, (m) => errors.push(m))
    expect(result.sealKey).toBe(false)
    expect(errors.join('\n')).toMatch(/Sign seal key/)
  })

  it('reports a Briefcast feed link no key opens', async () => {
    await new BriefcastState(dir, { masterKey: 'lost-key' }).rotateFeed('u9', 'z@x.test')
    const opts = masterKeyOptions({ HOTSAUCE_MASTER_KEY: 'master-v2' })
    const org = new OrgStore({ dataDir: dir, ...opts, env: {} })
    const errors: string[] = []
    const result = await resealAtStartup(dir, org, opts, (m) => errors.push(m))
    expect(result.feeds).toBe(0)
    expect(errors.join('\n')).toMatch(/Briefcast feed link/)
  })
})

describe('BriefcastState.reseal (docs/PLAN-crypto-review.md R3)', () => {
  it('replaces plaintext feed tokens on disk with a hash and a sealed copy', async () => {
    const legacy = 'legacy_feed_token_abcdefghij'
    mkdirSync(path.join(dir, 'briefcast'), { recursive: true })
    writeFileSync(
      path.join(dir, 'briefcast', 'state.json'),
      JSON.stringify({ feeds: { u3: { token: legacy, email: 'c@x.test' } }, audio: {} }),
    )
    const store = new BriefcastState(dir, { masterKey: 'master-v1' })
    expect(await store.reseal()).toBe(1)
    expect(readFileSync(path.join(dir, 'briefcast', 'state.json'), 'utf8')).not.toContain(legacy)

    const fresh = new BriefcastState(dir, { masterKey: 'master-v1' })
    expect(await fresh.userForToken(legacy)).toBe('u3')
    expect(await fresh.feedToken('u3')).toBe(legacy)
    expect(await fresh.reseal()).toBe(0)
  })
})
