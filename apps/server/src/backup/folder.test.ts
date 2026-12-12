import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { backupInstance } from './index.js'

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the backup folder (docs/PLAN-change-address.md R8)', () => {
  it('starts as the address’s host and stays put when the address changes', () => {
    dir = mkdtempSync(join(tmpdir(), 'hotsauce-bk-'))
    const before = { PUBLIC_URL: 'https://a.acme.com', DATA_DIR: dir, BACKUP_FOLDER: undefined }
    expect(backupInstance(before)).toBe('a.acme.com')
    expect(backupInstance(before, { remember: true })).toBe('a.acme.com')
    expect(backupInstance({ ...before, PUBLIC_URL: 'https://b.acme.org' })).toBe('a.acme.com')
  })

  it('lets BACKUP_FOLDER win', () => {
    dir = mkdtempSync(join(tmpdir(), 'hotsauce-bk-'))
    expect(
      backupInstance(
        { PUBLIC_URL: 'https://a.acme.com', DATA_DIR: dir, BACKUP_FOLDER: 'acme' },
        { remember: true },
      ),
    ).toBe('acme')
  })
})
