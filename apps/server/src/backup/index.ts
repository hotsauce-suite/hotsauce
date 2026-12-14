import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Config } from '../config.js'
import { type ObjectStore, S3Client } from '../storage/s3.js'
import { BackupService } from './service.js'

export {
  BACKUP_MAGIC,
  type BackupEncryptionHeader,
  createBackupKeyRing,
  decryptBackupFile,
  encryptBackupFile,
  isEncryptedBackupFile,
} from './crypto.js'
export { restoreBackup } from './restore.js'
export type { BackupHealth, BackupInfo, BackupStatus } from './service.js'
export { BackupService, backupHealth } from './service.js'

/** Where the folder name is kept once chosen, so a move to a new address keeps it. */
export function backupFolderFile(dataDir: string): string {
  return path.join(dataDir, 'org', 'backup-folder')
}

/**
 * The instance's folder name in the bucket (docs/PLAN-change-address.md R8): BACKUP_FOLDER, else
 * the one kept on the volume, else the public host. With `remember`, a folder chosen from the host
 * is kept on the volume, so backups stay in one folder when the address changes.
 */
export function backupInstance(
  config: Pick<Config, 'PUBLIC_URL' | 'DATA_DIR' | 'BACKUP_FOLDER'>,
  opts: { remember?: boolean } = {},
): string {
  if (config.BACKUP_FOLDER) return config.BACKUP_FOLDER
  const file = backupFolderFile(config.DATA_DIR)
  if (existsSync(file)) {
    const kept = readFileSync(file, 'utf8').trim()
    if (/^[A-Za-z0-9._-]+$/.test(kept)) return kept
  }
  let folder = 'hotsauce'
  try {
    folder = new URL(config.PUBLIC_URL).host.replace(/:/g, '_') || 'hotsauce'
  } catch {}
  if (opts.remember) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${folder}\n`)
  }
  return folder
}

/** Daily backups, when there's a bucket and BACKUP isn't off; null otherwise. */
export function createBackups(
  config: Config,
  store: ObjectStore | null | undefined,
  lockSpace?: <T>(space: string, fn: () => Promise<T>) => Promise<T>,
): BackupService | null {
  if (config.BACKUP === 'off' || store === null) return null
  const s3 = store ?? (config.OBJECT_STORE ? new S3Client(config.OBJECT_STORE) : null)
  if (!s3) return null
  return new BackupService({
    dataDir: config.DATA_DIR,
    s3,
    prefix: config.BACKUP_PREFIX,
    instance: backupInstance(config, { remember: true }),
    hour: config.BACKUP_HOUR,
    ...(config.HOTSAUCE_BACKUP_KEY ? { backupKey: config.HOTSAUCE_BACKUP_KEY } : {}),
    ...(lockSpace ? { lockSpace } : {}),
  })
}
