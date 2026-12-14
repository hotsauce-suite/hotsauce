import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  AEAD_ALGORITHM,
  createKeyRing,
  deriveKey,
  ENVELOPE_VERSION,
  type EncryptedEnvelope,
  type KeyMaterial,
  type KeyRing,
} from '../crypto/index.js'

export interface KeySealOptions {
  /** HOTSAUCE_MASTER_KEY; falls back to `<dataDir>/org/master.key` when present. */
  masterKey?: string
  /** Retired master keys accepted when opening and re-sealing previously encrypted keys. */
  previousMasterKeys?: readonly string[]
}

function readGeneratedMasterKey(dataDir: string): string | null {
  const file = path.join(dataDir, 'org', 'master.key')
  if (!existsSync(file)) return null
  const raw = readFileSync(file, 'utf8').trim()
  return raw || null
}

function derivePurposeKey(rawKey: string, purpose: string, kidPrefix: string): KeyMaterial {
  const key = deriveKey(rawKey, `hotsauce:${purpose}:v1`)
  const kid = `${kidPrefix}-${deriveKey(rawKey, `hotsauce:${purpose}:kid:v1`, 8).toString('hex')}`
  return { id: kid, key }
}

/**
 * Resolve a domain-separated KeyRing for sealing volume-stored private keys (Sign seal, VAPID).
 * Returns null only when neither `opts.masterKey` nor `<dataDir>/org/master.key` exists.
 */
export function resolveStateKeyRing(
  dataDir: string,
  purpose: string,
  kidPrefix: string,
  opts?: KeySealOptions,
): KeyRing | null {
  const generated = readGeneratedMasterKey(dataDir)
  const activeRaw = opts?.masterKey || generated
  if (!activeRaw) return null

  const current = derivePurposeKey(activeRaw, purpose, kidPrefix)
  const seen = new Set<string>([current.id])
  const previous: KeyMaterial[] = []
  const addPrev = (raw: string | null | undefined) => {
    if (!raw) return
    const material = derivePurposeKey(raw, purpose, kidPrefix)
    if (!seen.has(material.id)) {
      seen.add(material.id)
      previous.push(material)
    }
  }
  if (opts?.masterKey && generated) addPrev(generated)
  for (const prev of opts?.previousMasterKeys ?? []) addPrev(prev)
  return createKeyRing(current, previous)
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false
  const e = value as Partial<EncryptedEnvelope>
  return (
    e.v === ENVELOPE_VERSION &&
    e.alg === AEAD_ALGORITHM &&
    typeof e.kid === 'string' &&
    e.kid.length > 0 &&
    typeof e.iv === 'string' &&
    typeof e.tag === 'string' &&
    typeof e.ct === 'string'
  )
}
