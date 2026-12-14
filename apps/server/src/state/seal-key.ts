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
import { createSealIdentity, type SealIdentity } from '@hotsauce/sign'
import { decryptUtf8, type EncryptedEnvelope, encrypt } from '../crypto/index.js'
import { isEncryptedEnvelope, type KeySealOptions, resolveStateKeyRing } from './key-sealing.js'

const SEAL_PURPOSE = 'sign-seal'
const SEAL_KID_PREFIX = 'seal'
const SEAL_AAD = 'hotsauce:sign-seal-key:v1'

interface StoredSealIdentity {
  certificateChainPem?: string[]
  /** Legacy plaintext private key (pre-Slice-4); transparently upgraded on read when a master key is available. */
  privateKeyPem?: string
  /** Versioned AES-256-GCM envelope holding the private key PEM. */
  sealedPrivateKey?: EncryptedEnvelope
}

function writeSealFile(file: string, payload: StoredSealIdentity): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp`
  // A leftover temp file would keep its old mode, so start it afresh.
  rmSync(tmp, { force: true })
  writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 })
  renameSync(tmp, file)
  chmodSync(file, 0o600)
}

/**
 * The key and self-signed certificate Sign seals finished PDFs with (docs/PLAN-sign.md Q5), kept
 * on the data volume (and so in the state mirror and backups): made once, on the first seal, then
 * reused, so every PDF this install seals names the same certificate. A PDF sealed earlier still
 * checks out if the key is ever lost: it carries its own certificate.
 *
 * When a master key is available (`HOTSAUCE_MASTER_KEY` or `<dataDir>/org/master.key`), the
 * private key is sealed at rest with AES-256-GCM (docs/PLAN-crypto-hardening.md F4). Legacy
 * plaintext files are read and transparently re-sealed without changing the keypair or certificate.
 */
export function ensureSealKey(
  dataDir: string,
  commonName: string,
  opts?: KeySealOptions,
): SealIdentity {
  const file = path.join(dataDir, 'sign', 'seal.json')
  const keyring = resolveStateKeyRing(dataDir, SEAL_PURPOSE, SEAL_KID_PREFIX, opts)

  if (existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as StoredSealIdentity
    if (saved.certificateChainPem?.length) {
      if (isEncryptedEnvelope(saved.sealedPrivateKey)) {
        if (!keyring) {
          throw new Error(
            'Sign seal key is encrypted: set HOTSAUCE_MASTER_KEY (or restore org/master.key) to open it',
          )
        }
        const privateKeyPem = decryptUtf8(saved.sealedPrivateKey, keyring, { aad: SEAL_AAD })
        if (saved.sealedPrivateKey.kid !== keyring.current.id) {
          writeSealFile(file, {
            certificateChainPem: saved.certificateChainPem,
            sealedPrivateKey: encrypt(privateKeyPem, keyring, { aad: SEAL_AAD }),
          })
        } else {
          // A restore from the state mirror or a backup may have left it readable by others.
          chmodSync(file, 0o600)
        }
        return { privateKeyPem, certificateChainPem: saved.certificateChainPem }
      }
      if (saved.privateKeyPem) {
        if (keyring) {
          writeSealFile(file, {
            certificateChainPem: saved.certificateChainPem,
            sealedPrivateKey: encrypt(saved.privateKeyPem, keyring, { aad: SEAL_AAD }),
          })
        } else {
          // A restore from the state mirror or a backup may have left it readable by others.
          chmodSync(file, 0o600)
        }
        return {
          privateKeyPem: saved.privateKeyPem,
          certificateChainPem: saved.certificateChainPem,
        }
      }
    }
  }

  const made = createSealIdentity({ commonName })
  const identity: SealIdentity = {
    privateKeyPem: made.privateKeyPem,
    certificateChainPem: made.certificateChainPem,
  }
  const toStore: StoredSealIdentity = keyring
    ? {
        certificateChainPem: identity.certificateChainPem,
        sealedPrivateKey: encrypt(identity.privateKeyPem, keyring, { aad: SEAL_AAD }),
      }
    : identity
  writeSealFile(file, toStore)
  return identity
}
