import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import webpush from 'web-push'
import { decryptUtf8, type EncryptedEnvelope, encrypt } from '../crypto/index.js'
import { isEncryptedEnvelope, type KeySealOptions, resolveStateKeyRing } from './key-sealing.js'

const PUSH_PURPOSE = 'push-vapid'
const PUSH_KID_PREFIX = 'vapid'
const PUSH_AAD = 'hotsauce:push-vapid-key:v1'

interface StoredPushKeys {
  publicKey?: string
  /** Legacy plaintext VAPID private key; transparently upgraded on read when a master key is available. */
  privateKey?: string
  /** Versioned AES-256-GCM envelope holding the VAPID private key. */
  sealedPrivateKey?: EncryptedEnvelope
}

function writePushFile(file: string, payload: StoredPushKeys): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp`
  rmSync(tmp, { force: true })
  writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 })
  renameSync(tmp, file)
  chmodSync(file, 0o600)
}

/**
 * Web push keys kept on the data volume (and so in the state mirror), for instances whose
 * environment doesn't set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY: generated once, then reused, so
 * members' push subscriptions keep working across restarts. The environment always wins.
 *
 * When a master key is available (`HOTSAUCE_MASTER_KEY` or `<dataDir>/org/master.key`), the
 * private key is sealed at rest with AES-256-GCM (docs/PLAN-crypto-hardening.md F4).
 */
export function ensurePushKeys(
  dataDir: string,
  opts?: KeySealOptions,
): { publicKey: string; privateKey: string } {
  const file = path.join(dataDir, 'push', 'vapid.json')
  const keyring = resolveStateKeyRing(dataDir, PUSH_PURPOSE, PUSH_KID_PREFIX, opts)

  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as StoredPushKeys
    if (saved.publicKey) {
      if (isEncryptedEnvelope(saved.sealedPrivateKey)) {
        if (!keyring) {
          throw new Error(
            'Web push VAPID key is encrypted: set HOTSAUCE_MASTER_KEY (or restore org/master.key) to open it',
          )
        }
        const privateKey = decryptUtf8(saved.sealedPrivateKey, keyring, { aad: PUSH_AAD })
        if (saved.sealedPrivateKey.kid !== keyring.current.id) {
          writePushFile(file, {
            publicKey: saved.publicKey,
            sealedPrivateKey: encrypt(privateKey, keyring, { aad: PUSH_AAD }),
          })
        } else {
          chmodSync(file, 0o600)
        }
        return { publicKey: saved.publicKey, privateKey }
      }
      if (saved.privateKey) {
        if (keyring) {
          writePushFile(file, {
            publicKey: saved.publicKey,
            sealedPrivateKey: encrypt(saved.privateKey, keyring, { aad: PUSH_AAD }),
          })
        } else {
          chmodSync(file, 0o600)
        }
        return { publicKey: saved.publicKey, privateKey: saved.privateKey }
      }
    }
  }

  const keys = webpush.generateVAPIDKeys()
  const toStore: StoredPushKeys = keyring
    ? {
        publicKey: keys.publicKey,
        sealedPrivateKey: encrypt(keys.privateKey, keyring, { aad: PUSH_AAD }),
      }
    : keys
  writePushFile(file, toStore)
  return keys
}
