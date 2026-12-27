import { patchFrontmatter } from '@hotsauce/format'
import { describe, expect, it } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import { Index } from '../index/index.js'
import { indexReader } from '../tasks/helpers.js'
import { listActionItems, openActionItems } from './action-items.js'

describe('openActionItems', () => {
  it('finds unticked items with their file line, nested or not, in any bullet style', () => {
    const note = [
      '---',
      'type: meeting',
      '---',
      '# Sync',
      '',
      '## Action items',
      '- [ ] Alice: send the deck (Friday)',
      '* [ ] Bob: book the room',
      '    + [ ] nested follow-up',
      '- [x] done already',
      '- [X] also done',
      '- not a task',
      '-[ ] no space after the bullet',
    ].join('\n')
    expect(openActionItems(note)).toEqual([
      { line: 7, text: 'Alice: send the deck (Friday)' },
      { line: 8, text: 'Bob: book the room' },
      { line: 9, text: 'nested follow-up' },
    ])
  })

  it('skips fenced code, and counts CRLF lines the same', () => {
    const note = [
      '```md',
      '- [ ] in a fence',
      '```',
      '~~~',
      '- [ ] tilde fence',
      '~~~',
      '- [ ] real',
    ].join('\r\n')
    expect(openActionItems(note)).toEqual([{ line: 7, text: 'real' }])
  })

  it('skips the frontmatter, even a checklist line or fence in a block scalar', () => {
    const note = patchFrontmatter('# Sync\n\n- [ ] real\n', {
      summary: 'Next:\n- [ ] in summary\n```\nx\n',
    })
    const lines = note.split('\n')
    expect(openActionItems(note)).toEqual([{ line: lines.indexOf('- [ ] real') + 1, text: 'real' }])
    expect(openActionItems('---\r\ntitle: a\r\n---\r\n- [ ] b\r\n')).toEqual([
      { line: 4, text: 'b' },
    ])
  })

  it('ignores an empty item', () => {
    expect(openActionItems('- [ ] \n- [ ]')).toEqual([])
  })
})

describe('listActionItems', () => {
  const alice: Principal = {
    userId: 'u-alice',
    email: 'alice@example.test',
    name: 'Alice',
    handle: 'alice',
    isAdmin: false,
  }
  const spaces = [
    { name: 'team', kind: 'team' as const },
    { name: 'alice', kind: 'personal' as const },
  ]
  const note = (title: string, date: string, attendees: string[], body: string) =>
    patchFrontmatter(body, {
      type: 'meeting',
      title,
      date,
      attendees,
      // A long, multi-line frontmatter, so line numbers depend on its height.
      summary: 'Line one\nline two\nline three\n',
      companies: ['Acme'],
    })
  const files: Array<{ space: string; path: string; content: string }> = [
    {
      space: 'team',
      path: 'meetings/2026/11/2026-11-10-acme-sync.md',
      content: note(
        'Acme sync',
        '2026-11-10T10:00:00Z',
        ['alice@example.test', 'bob@example.test'],
        '# Acme sync\n\n## Action items\n\n- [ ] Alice: send the deck\n- [x] done\n  * [ ] nested  \n\n```\n- [ ] in code\n```\n',
      ),
    },
    {
      space: 'team',
      path: 'meetings/2026/11/2026-11-11-bob-only.md',
      content: note('Bob only', '2026-11-11T10:00:00Z', ['bob@example.test'], '- [ ] not hers\n'),
    },
    {
      space: 'alice',
      path: 'meetings/2026/11/2026-11-12-crlf.md',
      content: note('CRLF', '2026-11-12T10:00:00Z', [], '# CRLF\n\n- [ ] first\n+ [ ] second\n')
        .split('\n')
        .join('\r\n'),
    },
    {
      space: 'alice',
      path: 'meetings/2026/11/2026-11-09-nothing-open.md',
      content: note('Nothing open', '2026-11-09T10:00:00Z', [], '- [x] all done\n'),
    },
    {
      space: 'alice',
      path: 'meetings/2026/11/2026-11-08-no-body.md',
      content: note('No body', '2026-11-08T10:00:00Z', [], ''),
    },
  ]

  function fixture() {
    const index = new Index(':memory:')
    index.upsertSpace({ name: 'team', kind: 'team', ownerEmail: null })
    index.upsertSpace({ name: 'alice', kind: 'personal', ownerEmail: alice.email })
    for (const f of files) {
      index.upsertFiles(f.space, [{ path: f.path, content: f.content, blobOid: f.path }])
    }
    const git = {
      readFile: async (space: string, path: string) => {
        const file = files.find((f) => f.space === space && f.path === path)
        if (!file) throw new HotsauceError('not_found', `${path} not found`)
        return { content: file.content, blobOid: file.path }
      },
    }
    return { index, git }
  }

  it("reads notes from the index with output byte-identical to reading Git's copy", async () => {
    const { index, git } = fixture()
    const fromGit = await listActionItems({ index, git }, alice, spaces)
    const fromIndex = await listActionItems({ index, git: indexReader(index) }, alice, spaces)
    expect(JSON.stringify(fromIndex)).toBe(JSON.stringify(fromGit))
    // The fixture exercises what matters: frontmatter height, CRLF, code fences, nesting.
    expect(fromIndex.map((m) => [m.title, m.items])).toEqual([
      [
        'CRLF',
        [
          { line: expect.any(Number), text: 'first' },
          { line: expect.any(Number), text: 'second' },
        ],
      ],
      [
        'Acme sync',
        [
          { line: expect.any(Number), text: 'Alice: send the deck' },
          { line: expect.any(Number), text: 'nested' },
        ],
      ],
    ])
    const acme = files[0]?.content.split('\n') ?? []
    expect(fromIndex[1]?.items[0]?.line).toBe(acme.indexOf('- [ ] Alice: send the deck') + 1)
    index.close()
  })

  it('skips a note the index lists but has no body for, as it skips a missing Git file', async () => {
    const { index } = fixture()
    const listed = {
      listFiles: index.listFiles.bind(index),
      listPaths: index.listPaths.bind(index),
      changeCount: index.changeCount.bind(index),
    }
    const reader = indexReader({ bodyAt: () => null })
    expect(await listActionItems({ index: listed, git: reader }, alice, spaces)).toEqual([])
    index.close()
  })
})
