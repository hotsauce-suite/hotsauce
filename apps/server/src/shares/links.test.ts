import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { LinkStore } from './links.js'

describe('LinkStore', () => {
  it('never lowers a newer release’s schema_version on rollback (CONTRIBUTING rule 7)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotsauce-links-'))
    const file = path.join(dir, 'links.sqlite')
    try {
      const first = new LinkStore(file)
      first.create(
        {
          userId: 'u1',
          email: 'alice@example.test',
          name: 'Alice',
          handle: 'alice',
          isAdmin: false,
        },
        {
          token: 'abcdefghijklmnop1234',
          kind: 'doc',
          ref: { space: 'team', path: 'docs/a.md' },
          title: 'A',
        },
        { anyone: false, expiresDays: 30 },
        false,
      )
      first.close()

      const raw = new Database(file)
      raw.prepare('UPDATE schema_version SET version = 99').run()
      raw.close()

      const reopened = new LinkStore(file)
      expect(reopened.get('abcdefghijklmnop1234')?.title).toBe('A')
      reopened.close()

      const check = new Database(file, { readonly: true })
      expect(check.prepare('SELECT version FROM schema_version').get()).toEqual({ version: 99 })
      check.close()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
