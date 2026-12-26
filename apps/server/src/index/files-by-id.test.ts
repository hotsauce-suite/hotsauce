import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Index } from './db.js'

// Looking a file up by its frontmatter id (For you, Needs you, comments, a task's doc) must use
// the (space, id) index. With no ANALYZE stats SQLite would rather walk the space's (space, path)
// index to skip sorting, which read every file in the space for each lookup.

const doc = (path: string, id: string) => ({
  path,
  content: `---\nid: ${id}\n---\n\n# ${path}\n`,
  blobOid: `${path}-${id}`,
})

let index: Index

beforeEach(() => {
  index = new Index(':memory:')
})

afterEach(() => index.close())

describe('Index files by id', () => {
  it('looks the id up in the (space, id) index, not by walking the space', () => {
    index.upsertFiles(
      'team',
      Array.from({ length: 50 }, (_, i) => doc(`docs/d${i}.md`, `id${i}`)),
    )
    // Names the index, not SQLite's wording, which changes between versions.
    const plan = index.queryPlan('fileById', 'team', 'id7').join('\n')
    expect(plan).toMatch(/\bfiles_space_id\b/)
    expect(plan).not.toMatch(/\bsqlite_autoindex_files_1\b/)
  })

  it('plans only its own named statements', () => {
    expect(() => index.queryPlan('constructor')).toThrow('No index statement named constructor')
    expect(() => index.queryPlan('DROP TABLE files')).toThrow('No index statement named')
  })

  it('keeps every file sharing an id in path order (binary), comments and other spaces aside', () => {
    const id = '01JABCDEFGHJKMNPQRSTVWXYZ0'
    index.upsertFiles('team', [
      doc('meetings/b.md', id),
      doc('docs/z.md', id),
      doc('Docs/Upper.md', id),
      doc('docs/a.md', id),
      doc('docs/ä.md', id),
      doc('docs/other.md', 'someone-else'),
      {
        path: `.hearth/comments/${id}/01JABCDEFGHJKMNPQRSTVWXYZ1.md`,
        content: `---\nid: ${id}\ntype: comment\nitem: ${id}\nauthor: a@example.test\ncreated: 2026-01-01T00:00:00Z\n---\nHi\n`,
        blobOid: 'comment',
      },
    ])
    index.upsertFiles('ada', [doc('docs/0.md', id)])

    const paths = index.filesById('team', id).map((f) => f.path)
    expect(paths).toEqual(['Docs/Upper.md', 'docs/a.md', 'docs/z.md', 'docs/ä.md', 'meetings/b.md'])
    expect(index.fileById('team', id)?.path).toBe('Docs/Upper.md')
    expect(index.fileById('team', 'nobody')).toBeNull()
  })

  it('returns the first 20 by path when more files share an id', () => {
    const files = Array.from({ length: 25 }, (_, i) =>
      doc(`docs/${String(24 - i).padStart(2, '0')}.md`, 'copied'),
    )
    index.upsertFiles('team', files)
    const paths = index.filesById('team', 'copied').map((f) => f.path)
    expect(paths).toEqual(
      Array.from({ length: 20 }, (_, i) => `docs/${String(i).padStart(2, '0')}.md`),
    )
  })
})
