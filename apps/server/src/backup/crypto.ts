import { type FileHandle, open, rm } from 'node:fs/promises'
import {
  AEAD_ALGORITHM,
  AEAD_IV_BYTES,
  AEAD_TAG_BYTES,
  CryptoError,
  createKeyRing,
  decrypt,
  deriveKey,
  ENVELOPE_VERSION,
  type EncryptedEnvelope,
  encrypt,
  hash,
  type KeyMaterial,
  type KeyRing,
  randomToken,
} from '../crypto/index.js'

/**
 * Authenticated chunked AES-256-GCM framing for backup archives (docs/PLAN-crypto-hardening.md F1).
 *
 * File layout:
 *   [5 bytes]  Magic + format version: "HSBK\x01"
 *   [4 bytes]  Header JSON byte length (uint32 BE)
 *   [N bytes]  Header JSON: { v: 1, alg: "aes-256-gcm", kid, chunkSize, streamId }
 *   [chunks…]  Each chunk:
 *                [4 bytes]  Frame body length (uint32 BE)
 *                [1 byte]   Flags: 0x00 = intermediate chunk, 0x01 = final chunk
 *                [12 bytes] 96-bit GCM IV
 *                [16 bytes] 128-bit GCM auth tag
 *                [M bytes]  Ciphertext
 *
 * Every chunk binds the SHA-256 of the raw header bytes, its 0-based chunk index, and the final
 * flag into GCM AAD, preventing header tampering, chunk reordering, dropping, splicing, or
 * truncation.
 */
export const BACKUP_MAGIC = Buffer.from([0x48, 0x53, 0x42, 0x4b, 0x01]) // "HSBK\x01"
export const DEFAULT_BACKUP_CHUNK_SIZE = 1024 * 1024 // 1 MiB
const MAX_HEADER_BYTES = 64 * 1024
const MAX_CHUNK_SIZE = 16 * 1024 * 1024
const FLAG_PART = 0x00
const FLAG_FINAL = 0x01
const MIN_FRAME_BODY_BYTES = 1 + AEAD_IV_BYTES + AEAD_TAG_BYTES

export interface BackupEncryptionHeader {
  v: typeof ENVELOPE_VERSION
  alg: typeof AEAD_ALGORITHM
  kid: string
  chunkSize: number
  streamId: string
}

function deriveBackupKeyMaterial(rawKey: string): KeyMaterial {
  const key = deriveKey(rawKey, 'hotsauce:backup:v1')
  const kid = `bk-${deriveKey(rawKey, 'hotsauce:backup:kid:v1', 8).toString('hex')}`
  return { id: kid, key }
}

/** Build a KeyRing for encrypting/decrypting backups from HOTSAUCE_BACKUP_KEY and retired keys. */
export function createBackupKeyRing(
  backupKey: string,
  previousBackupKeys: readonly string[] = [],
): KeyRing {
  const current = deriveBackupKeyMaterial(backupKey)
  const seen = new Set<string>([current.id])
  const previous: KeyMaterial[] = []
  for (const raw of previousBackupKeys) {
    if (!raw) continue
    const material = deriveBackupKeyMaterial(raw)
    if (!seen.has(material.id)) {
      seen.add(material.id)
      previous.push(material)
    }
  }
  return createKeyRing(current, previous)
}

function chunkAad(headerHash: string, chunkIndex: number, isFinal: boolean): string {
  return `hotsauce:backup:v1\0${headerHash}\0${chunkIndex}\0${isFinal ? '1' : '0'}`
}

async function readExact(fh: FileHandle, length: number, position: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await fh.read(buf, offset, length - offset, position + offset)
    if (bytesRead === 0) {
      throw new CryptoError('INVALID_ENVELOPE', 'Unexpected end of encrypted backup file')
    }
    offset += bytesRead
  }
  return buf
}

async function writeAll(fh: FileHandle, data: Buffer): Promise<void> {
  let offset = 0
  while (offset < data.byteLength) {
    const { bytesWritten } = await fh.write(data, offset, data.byteLength - offset)
    offset += bytesWritten
  }
}

/** Detect whether a downloaded backup file starts with the HSBK v1 encrypted header. */
export async function isEncryptedBackupFile(filePath: string): Promise<boolean> {
  const fh = await open(filePath, 'r')
  try {
    const buf = Buffer.alloc(BACKUP_MAGIC.byteLength)
    const { bytesRead } = await fh.read(buf, 0, BACKUP_MAGIC.byteLength, 0)
    return bytesRead === BACKUP_MAGIC.byteLength && buf.equals(BACKUP_MAGIC)
  } finally {
    await fh.close()
  }
}

/** Encrypt a backup archive file into chunked authenticated AES-256-GCM format. */
export async function encryptBackupFile(
  srcPath: string,
  destPath: string,
  keyOrRing: KeyMaterial | KeyRing,
  opts: { chunkSize?: number; signal?: AbortSignal } = {},
): Promise<BackupEncryptionHeader> {
  const chunkSize = opts.chunkSize ?? DEFAULT_BACKUP_CHUNK_SIZE
  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > MAX_CHUNK_SIZE) {
    throw new CryptoError('INVALID_ARGUMENT', `Invalid backup chunk size: ${String(chunkSize)}`)
  }
  const activeKey = 'current' in keyOrRing ? keyOrRing.current : keyOrRing
  const header: BackupEncryptionHeader = {
    v: ENVELOPE_VERSION,
    alg: AEAD_ALGORITHM,
    kid: activeKey.id,
    chunkSize,
    streamId: randomToken(16),
  }
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8')
  const headerHash = hash(headerBytes)
  const headerLenBuf = Buffer.allocUnsafe(4)
  headerLenBuf.writeUInt32BE(headerBytes.byteLength, 0)

  const srcFh = await open(srcPath, 'r')
  let destFh: Awaited<ReturnType<typeof open>> | null = null
  try {
    destFh = await open(destPath, 'w', 0o600)
    const totalSize = (await srcFh.stat()).size
    await writeAll(destFh, BACKUP_MAGIC)
    await writeAll(destFh, headerLenBuf)
    await writeAll(destFh, headerBytes)

    let pos = 0
    let chunkIndex = 0
    const writeChunk = async (plaintext: Buffer, isFinal: boolean): Promise<void> => {
      opts.signal?.throwIfAborted()
      const env = encrypt(plaintext, activeKey, { aad: chunkAad(headerHash, chunkIndex, isFinal) })
      const iv = Buffer.from(env.iv, 'base64url')
      const tag = Buffer.from(env.tag, 'base64url')
      const ct = Buffer.from(env.ct, 'base64url')
      const bodyLen = 1 + iv.byteLength + tag.byteLength + ct.byteLength
      const prefix = Buffer.allocUnsafe(5)
      prefix.writeUInt32BE(bodyLen, 0)
      prefix[4] = isFinal ? FLAG_FINAL : FLAG_PART
      await writeAll(destFh!, Buffer.concat([prefix, iv, tag, ct]))
      chunkIndex++
    }

    if (totalSize === 0) {
      await writeChunk(Buffer.alloc(0), true)
    } else {
      while (pos < totalSize) {
        const toRead = Math.min(chunkSize, totalSize - pos)
        const plain = await readExact(srcFh, toRead, pos)
        pos += toRead
        await writeChunk(plain, pos === totalSize)
      }
    }
    return header
  } catch (err) {
    await rm(destPath, { force: true }).catch(() => undefined)
    throw err
  } finally {
    await srcFh.close()
    await destFh?.close()
  }
}

function parseHeader(headerBytes: Buffer): BackupEncryptionHeader {
  let parsed: unknown
  try {
    parsed = JSON.parse(headerBytes.toString('utf8'))
  } catch (err) {
    throw new CryptoError('INVALID_ENVELOPE', 'Malformed encrypted backup header JSON', {
      cause: err,
    })
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new CryptoError('INVALID_ENVELOPE', 'Encrypted backup header must be an object')
  }
  const h = parsed as Partial<BackupEncryptionHeader>
  if (h.v !== ENVELOPE_VERSION) {
    throw new CryptoError(
      'INVALID_ENVELOPE',
      `Unsupported backup encryption version: ${String(h.v)}`,
    )
  }
  if (h.alg !== AEAD_ALGORITHM) {
    throw new CryptoError(
      'UNSUPPORTED_ALGORITHM',
      `Unsupported backup encryption algorithm: ${String(h.alg)}`,
    )
  }
  if (typeof h.kid !== 'string' || !h.kid) {
    throw new CryptoError('INVALID_ENVELOPE', 'Missing key id in encrypted backup header')
  }
  if (
    typeof h.chunkSize !== 'number' ||
    !Number.isInteger(h.chunkSize) ||
    h.chunkSize <= 0 ||
    h.chunkSize > MAX_CHUNK_SIZE
  ) {
    throw new CryptoError('INVALID_ENVELOPE', 'Invalid chunkSize in encrypted backup header')
  }
  if (typeof h.streamId !== 'string' || !h.streamId) {
    throw new CryptoError('INVALID_ENVELOPE', 'Missing streamId in encrypted backup header')
  }
  return {
    v: h.v,
    alg: h.alg,
    kid: h.kid,
    chunkSize: h.chunkSize,
    streamId: h.streamId,
  }
}

/** Decrypt and authenticate a chunked AES-256-GCM backup file back to a `.tar.gz` file. */
export async function decryptBackupFile(
  srcPath: string,
  destPath: string,
  keyOrRing: KeyMaterial | KeyRing,
  opts: { signal?: AbortSignal } = {},
): Promise<BackupEncryptionHeader> {
  const srcFh = await open(srcPath, 'r')
  let destFh: Awaited<ReturnType<typeof open>> | null = null
  try {
    destFh = await open(destPath, 'w', 0o600)
    const totalSize = (await srcFh.stat()).size
    if (totalSize < BACKUP_MAGIC.byteLength + 4) {
      throw new CryptoError('INVALID_ENVELOPE', 'Encrypted backup file is truncated')
    }
    let pos = 0
    const magic = await readExact(srcFh, BACKUP_MAGIC.byteLength, pos)
    pos += BACKUP_MAGIC.byteLength
    if (!magic.equals(BACKUP_MAGIC)) {
      throw new CryptoError('INVALID_ENVELOPE', 'Unrecognized encrypted backup header')
    }
    const headerLenBuf = await readExact(srcFh, 4, pos)
    pos += 4
    const headerLen = headerLenBuf.readUInt32BE(0)
    if (headerLen === 0 || headerLen > MAX_HEADER_BYTES || pos + headerLen > totalSize) {
      throw new CryptoError('INVALID_ENVELOPE', 'Invalid encrypted backup header length')
    }
    const headerBytes = await readExact(srcFh, headerLen, pos)
    pos += headerLen
    const header = parseHeader(headerBytes)
    const headerHash = hash(headerBytes)
    const maxBodyBytes = MIN_FRAME_BODY_BYTES + header.chunkSize

    let chunkIndex = 0
    let seenFinal = false
    while (pos < totalSize) {
      opts.signal?.throwIfAborted()
      if (seenFinal) {
        throw new CryptoError(
          'INVALID_ENVELOPE',
          'Unexpected trailing data after final backup chunk',
        )
      }
      if (pos + 4 > totalSize) {
        throw new CryptoError('INVALID_ENVELOPE', 'Truncated backup chunk header')
      }
      const lenBuf = await readExact(srcFh, 4, pos)
      pos += 4
      const bodyLen = lenBuf.readUInt32BE(0)
      if (bodyLen < MIN_FRAME_BODY_BYTES || bodyLen > maxBodyBytes || pos + bodyLen > totalSize) {
        throw new CryptoError('INVALID_ENVELOPE', 'Invalid or truncated backup chunk length')
      }
      const body = await readExact(srcFh, bodyLen, pos)
      pos += bodyLen
      const flags = body[0]
      if (flags !== FLAG_PART && flags !== FLAG_FINAL) {
        throw new CryptoError('INVALID_ENVELOPE', `Invalid backup chunk flags: ${String(flags)}`)
      }
      const isFinal = flags === FLAG_FINAL
      const ivStart = 1
      const tagStart = ivStart + AEAD_IV_BYTES
      const ctStart = tagStart + AEAD_TAG_BYTES
      const envelope: EncryptedEnvelope = {
        v: header.v,
        alg: header.alg,
        kid: header.kid,
        iv: body.subarray(ivStart, tagStart).toString('base64url'),
        tag: body.subarray(tagStart, ctStart).toString('base64url'),
        ct: body.subarray(ctStart).toString('base64url'),
      }
      const plaintext = decrypt(envelope, keyOrRing, {
        aad: chunkAad(headerHash, chunkIndex, isFinal),
      })
      if (plaintext.byteLength > 0) {
        await writeAll(destFh, plaintext)
      }
      chunkIndex++
      if (isFinal) seenFinal = true
    }

    if (!seenFinal) {
      throw new CryptoError(
        'INVALID_ENVELOPE',
        'Encrypted backup is truncated (missing final chunk)',
      )
    }
    return header
  } catch (err) {
    await rm(destPath, { force: true }).catch(() => undefined)
    throw err
  } finally {
    await srcFh.close()
    await destFh?.close()
  }
}
