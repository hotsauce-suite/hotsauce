import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Index, type ListFilesOptions } from './db.js'
import type { FileKind } from './extract.js'

// Listing one kind of file (Today's docs, links, notes, meetings, transcripts…) must use the
// (space, kind, path) index. `@kind IS NULL OR kind = @kind` couldn't, so every call read every
// file in the space. Results must match the single statement it replaced, row for row.

const OLD_LIST_FILES = `
  SELECT space, path, id, kind, title, blob_oid AS blobOid, size, mtime, frontmatter FROM files
  WHERE space = @space
    AND (@kind IS NULL OR kind = @kind)
    AND (@prefix IS NULL OR substr(path, 1, length(@prefix)) = @prefix)
  ORDER BY CASE WHEN @order = 'date_desc' THEN json_extract(frontmatter, '$.date') END DESC,
    path
  LIMIT @limit`

const PATHS = [
  'docs/plan.md',
  'docs/Plan B.md',
  'docs/100%/done.md',
  'docs/1000/other.md',
  'docs/a_b/x.md',
  'docs/axb/y.md',
  'docs/café/menu.md',
  'docs/cafe/menu.md',
  'docs/東京/notes.md',
  'docs/emoji 🌶️.md',
  'Docs/upper.md',
  'meetings/2026-01-02-standup.md',
  'meetings/2026-01-02-standup.transcript.md',
  'meetings/2026-01-03-review.md',
  'meetings/2026-01-03-review.transcript.md',
  'meetings/q1/2025-12-30-kickoff.md',
  'meetings/q1/no-date.md',
  'meetings/q1/same-date-a.md',
  'meetings/q1/same-date-b.md',
  'notes/n1.md',
  'notes/n_2.md',
  'links/l1.md',
  'tasks/01JABCDEFGHJKMNPQRSTVWXYZ0.md',
  'people/ada.md',
  'readme.md',
]

const DATES: Record<string, string> = {
  'meetings/2026-01-02-standup.md': '2026-01-02',
  'meetings/2026-01-03-review.md': '2026-01-03',
  'meetings/q1/2025-12-30-kickoff.md': '2025-12-30',
  'meetings/q1/same-date-a.md': '2026-01-01',
  'meetings/q1/same-date-b.md': '2026-01-01',
}

const KINDS: (FileKind | undefined)[] = [
  undefined,
  'docs',
  'meeting',
  'transcript',
  'note',
  'link',
  'task',
  'person',
  'other',
  'comment',
]
const PREFIXES = [
  undefined,
  '',
  'docs/',
  'docs/100%/',
  'docs/10',
  'docs/a_b/',
  'docs/a_',
  'docs/café/',
  'docs/東京/',
  'Docs/',
  'meetings/',
  'meetings/q1/',
  'nowhere/',
]

let dir: string
let index: Index
let raw: Database.Database

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotsauce-list-files-'))
  const file = path.join(dir, 'index.sqlite')
  index = new Index(file)
  // Insert out of path order, so order comes from the statement and not from the rowids.
  const files = [...PATHS].reverse().map((p, i) => {
    const date = DATES[p]
    return {
      path: p,
      content: `---\nid: id-${i}\n${date ? `date: ${date}\n` : ''}---\n\n# ${p}\n\nBody ${i}\n`,
      blobOid: `blob-${i}`,
    }
  })
  index.upsertFiles('team', files)
  index.upsertFiles('ada', [{ path: 'docs/plan.md', content: '# Ada\n', blobOid: 'ada' }])
  raw = new Database(file, { readonly: true })
})

afterAll(() => {
  raw.close()
  index.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

function oldList(opts: ListFilesOptions) {
  const limit = opts.limit === undefined ? -1 : Math.max(Math.trunc(opts.limit), 0)
  return raw
    .prepare<unknown[], { frontmatter: string | null }>(OLD_LIST_FILES)
    .all({
      space: opts.space,
      kind: opts.kind ?? null,
      prefix: opts.prefix ?? null,
      order: opts.order ?? 'path',
      limit,
    })
    .map((row) => ({
      ...row,
      frontmatter: row.frontmatter === null ? null : JSON.parse(row.frontmatter),
    }))
}

describe('Index.listFiles', () => {
  it('lists one kind through the (space, kind, path) index', () => {
    const plan = index.queryPlan('listFilesOfKind', {
      space: 'team',
      kind: 'docs',
      prefix: null,
      order: 'path',
      limit: -1,
    })
    // Names the index, not SQLite's wording, which changes between versions.
    expect(plan.join('\n')).toMatch(/\bfiles_space_kind_path\b/)
    expect(plan.join('\n')).not.toMatch(/\bsqlite_autoindex_files_1\b/)
    // Paths come from the index alone: no row (and so no body) is read.
    expect(index.queryPlan('kindPaths', 'team', 'transcript').join('\n')).toMatch(
      /\bCOVERING INDEX files_space_kind_path\b/,
    )
  })

  it('returns exactly what the single statement did, for every kind, prefix, order and limit', () => {
    let compared = 0
    for (const space of ['team', 'ada', 'nobody'])
      for (const kind of KINDS)
        for (const prefix of PREFIXES)
          for (const order of [undefined, 'path', 'date_desc'] as const)
            for (const limit of [undefined, 0, 1, 3, 100]) {
              const opts: ListFilesOptions = {
                space,
                kind,
                prefix,
                ...(order ? { order } : {}),
                ...(limit === undefined ? {} : { limit }),
              }
              expect(index.listFiles(opts), JSON.stringify(opts)).toEqual(oldList(opts))
              compared++
            }
    expect(compared).toBe(3 * KINDS.length * PREFIXES.length * 3 * 5)
    // The comparison isn't vacuous: kinds, `%`/`_` prefixes and unicode all narrow the list.
    expect(index.listFiles({ space: 'team', kind: 'docs', prefix: 'docs/100%/' })).toHaveLength(1)
    expect(index.listFiles({ space: 'team', kind: 'docs', prefix: 'docs/a_' })).toHaveLength(1)
    expect(index.listFiles({ space: 'team', kind: 'docs', prefix: 'docs/東京/' })).toHaveLength(1)
    expect(
      index.listFiles({ space: 'team', kind: 'meeting', order: 'date_desc' }).map((f) => f.path),
    ).toEqual([
      'meetings/2026-01-03-review.md',
      'meetings/2026-01-02-standup.md',
      'meetings/q1/same-date-a.md',
      'meetings/q1/same-date-b.md',
      'meetings/q1/2025-12-30-kickoff.md',
      'meetings/q1/no-date.md',
    ])
  })

  it('lists the paths of one kind in path order, as listFiles would', () => {
    for (const space of ['team', 'ada', 'nobody'])
      for (const kind of KINDS.filter((k) => k !== undefined))
        expect(index.listPaths(space, kind)).toEqual(
          oldList({ space, kind }).map((row) => (row as unknown as { path: string }).path),
        )
    expect(index.listPaths('team', 'transcript')).toEqual([
      'meetings/2026-01-02-standup.transcript.md',
      'meetings/2026-01-03-review.transcript.md',
    ])
  })
})
