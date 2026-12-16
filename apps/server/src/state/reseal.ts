import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { BriefcastState } from '../briefcast/store.js'
import type { OrgStore } from '../org/store.js'
import { isEncryptedEnvelope, type KeySealOptions, resolveStateKeyRing } from './key-sealing.js'
import { ensurePushKeys } from './push-keys.js'
import { ensureSealKey } from './seal-key.js'

export interface ResealResult {
  /** Org secrets moved onto the current master key (or out of the old unversioned format). */
  secrets: number
  /** Whether the Sign seal key was sealed again. */
  sealKey: boolean
  /** Whether the web push key on the volume was sealed again. */
  pushKey: boolean
  /** Briefcast feed links whose stored copy changed. */
  feeds: number
}

/** Whether a sealed-key file on the volume needs sealing again: plaintext, or a retired key. */
function needsReseal(
  dataDir: string,
  file: string,
  purpose: string,
  kidPrefix: string,
  opts: KeySealOptions,
  plaintextField: string,
  /** The public half the file must carry, or the ensure* call would make a new key pair. */
  publicField: string,
): boolean {
  const full = path.join(dataDir, file)
  if (!existsSync(full)) return false
  const keyring = resolveStateKeyRing(dataDir, purpose, kidPrefix, opts)
  if (!keyring) return false
  const saved = JSON.parse(readFileSync(full, 'utf8')) as Record<string, unknown>
  const pub = saved[publicField]
  if (!pub || (Array.isArray(pub) && pub.length === 0)) return false
  if (isEncryptedEnvelope(saved.sealedPrivateKey)) {
    return saved.sealedPrivateKey.kid !== keyring.current.id
  }
  return typeof saved[plaintextField] === 'string'
}

/**
 * Seals again, under the current HOTSAUCE_MASTER_KEY, every key the volume keeps sealed by an
 * older one (listed in HOTSAUCE_PREVIOUS_MASTER_KEYS, or the generated `org/master.key`) or not
 * sealed at all: org secrets, the Sign seal key, the web push key and Briefcast feed links. Run
 * once at startup, so after one restart with the retired key listed it can be dropped
 * (docs/PLAN-crypto-review.md R2). Makes no key an install doesn't already have. A key nothing
 * opens is reported through `warn` and left exactly as it is.
 */
export async function resealAtStartup(
  dataDir: string,
  org: OrgStore,
  opts: KeySealOptions,
  warn: (message: string) => void = console.error,
): Promise<ResealResult> {
  const result: ResealResult = { secrets: 0, sealKey: false, pushKey: false, feeds: 0 }
  try {
    result.secrets = org.reSealSecrets()
  } catch (err) {
    warn(`Org secrets could not be sealed again: ${(err as Error).message}`)
  }
  try {
    if (
      needsReseal(
        dataDir,
        'sign/seal.json',
        'sign-seal',
        'seal',
        opts,
        'privateKeyPem',
        'certificateChainPem',
      )
    ) {
      ensureSealKey(dataDir, '', opts)
      result.sealKey = true
    }
  } catch (err) {
    warn(
      `Sign seal key can't be opened with HOTSAUCE_MASTER_KEY or HOTSAUCE_PREVIOUS_MASTER_KEYS: ${(err as Error).message}`,
    )
  }
  try {
    if (
      needsReseal(
        dataDir,
        'push/vapid.json',
        'push-vapid',
        'vapid',
        opts,
        'privateKey',
        'publicKey',
      )
    ) {
      ensurePushKeys(dataDir, opts)
      result.pushKey = true
    }
  } catch (err) {
    warn(
      `Web push key can't be opened with HOTSAUCE_MASTER_KEY or HOTSAUCE_PREVIOUS_MASTER_KEYS: ${(err as Error).message}`,
    )
  }
  try {
    result.feeds = await new BriefcastState(dataDir, opts).reseal(warn)
  } catch (err) {
    warn(`Briefcast feed links could not be sealed again: ${(err as Error).message}`)
  }
  return result
}
