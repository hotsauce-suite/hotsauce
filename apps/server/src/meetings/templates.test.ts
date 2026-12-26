import { describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import {
  loadBuiltinTemplates,
  MeetingTemplates,
  parseTemplate,
  TEMPLATES_DIR,
} from './templates.js'

const ALICE: Principal = {
  userId: 'dev:alice@example.test',
  email: 'alice@example.test',
  name: 'Alice',
  handle: 'alice',
  isAdmin: false,
}

describe('built-in templates', () => {
  const builtins = loadBuiltinTemplates()

  it('are the seven meeting types of PRD §6.5, plus the voice note', () => {
    expect(builtins.map((t) => [t.id, t.name])).toEqual([
      ['brainstorm', 'Brainstorm'],
      ['candidate-interview', 'Candidate interview'],
      ['customer-call', 'Customer call'],
      ['general', 'General'],
      ['one-on-one', '1:1'],
      ['pitch', 'Pitch'],
      ['standup', 'Standup'],
      ['voice-note', 'Voice note'],
    ])
  })

  it('each has a description and instructed sections, ending in a checklist of next steps', () => {
    for (const t of builtins) {
      expect(t.source).toBe('builtin')
      expect(t.description, t.id).not.toBe('')
      expect(t.sections.length, t.id).toBeGreaterThanOrEqual(3)
      for (const s of t.sections) {
        expect(s.heading, t.id).toMatch(/^## /)
        expect(s.instructions, `${t.id}: ${s.title}`).not.toBe('')
        expect(s.instructions).not.toContain('<!--')
      }
      // A voice note has one speaker, so its to-dos have no owner.
      expect(t.sections.at(-1)?.instructions, t.id).toContain(
        t.id === 'voice-note' ? '- [ ] task (due date)' : '- [ ] Owner: task (due date)',
      )
    }
  })
})

describe('parseTemplate', () => {
  it('reads frontmatter, a preamble, sections and their instructions, CRLF or not', () => {
    const text = [
      '---',
      'id: board',
      'name: Board meeting',
      'description: Quarterly board',
      '---',
      '# Board template',
      'Formal tone.',
      '',
      '## Financials',
      '<!-- Revenue, burn,',
      'runway. -->',
      'Keep every figure.',
      '',
      '### Votes ###',
      '<!-- Each resolution and the vote. -->',
    ].join('\r\n')
    expect(parseTemplate(text, 'file-stem', 'team')).toEqual({
      id: 'board',
      name: 'Board meeting',
      description: 'Quarterly board',
      source: 'team',
      preamble: 'Formal tone.',
      sections: [
        {
          heading: '## Financials',
          title: 'Financials',
          instructions: 'Revenue, burn,\nrunway.\nKeep every figure.',
        },
        { heading: '### Votes ###', title: 'Votes', instructions: 'Each resolution and the vote.' },
      ],
    })
  })

  it('falls back to the file stem for the id and name', () => {
    expect(parseTemplate('## Notes\n', 'retro', 'personal')).toMatchObject({
      id: 'retro',
      name: 'retro',
      description: '',
      sections: [{ heading: '## Notes', title: 'Notes', instructions: '' }],
    })
  })
})

/** Just enough of GitStore and SpaceService: a few files per space. */
// A file's oid in the fake store is `<space>:<path>`.
function fakeDeps(files: Record<string, Record<string, string>>, personal = true) {
  return {
    git: {
      async listTree(space: string, dir?: string) {
        return Object.keys(files[space] ?? {})
          .filter((path) => path.startsWith(`${dir}/`))
          .map((path) => ({ path, type: 'file' as const, oid: `${space}:${path}` }))
      },
      async readFile(space: string, path: string) {
        const content = files[space]?.[path]
        if (content === undefined) throw new HotsauceError('not_found', path)
        return { content, blobOid: `${space}:${path}` }
      },
      async readBlobsBatch(space: string, oids: readonly string[]) {
        const out = new Map<string, string>()
        for (const oid of oids) {
          const content = files[space]?.[oid.slice(space.length + 1)]
          if (content !== undefined) out.set(oid, content)
        }
        return out
      },
    },
    spaces: {
      async visibleSpaces() {
        const team = { name: 'team', kind: 'team' as const, label: 'Team' }
        return personal
          ? [team, { name: 'alice', kind: 'personal' as const, label: 'Personal' }]
          : [team]
      },
    },
  }
}

describe('MeetingTemplates', () => {
  const custom = (name: string) => `---\nname: ${name}\n---\n## Notes\n<!-- all of it -->\n`

  it('merges built-ins with team and personal templates; personal wins, then team', async () => {
    const templates = new MeetingTemplates({
      ...fakeDeps({
        team: {
          [`${TEMPLATES_DIR}/retro.md`]: custom('Team retro'),
          [`${TEMPLATES_DIR}/general.md`]: custom('Team general'),
          [`${TEMPLATES_DIR}/notes.txt`]: 'ignored',
          'docs/other.md': custom('Not a template'),
        },
        alice: { [`${TEMPLATES_DIR}/retro.md`]: custom('My retro') },
      }),
      log: () => {},
    })
    const list = await templates.listTemplates(ALICE)
    expect(list.map((t) => [t.id, t.name, t.source])).toEqual([
      ['brainstorm', 'Brainstorm', 'builtin'],
      ['candidate-interview', 'Candidate interview', 'builtin'],
      ['customer-call', 'Customer call', 'builtin'],
      ['general', 'Team general', 'team'],
      ['one-on-one', '1:1', 'builtin'],
      ['pitch', 'Pitch', 'builtin'],
      ['standup', 'Standup', 'builtin'],
      ['voice-note', 'Voice note', 'builtin'],
      ['retro', 'My retro', 'personal'],
    ])
    expect((await templates.getTemplate(ALICE, 'retro')).sections[0]?.instructions).toBe(
      'all of it',
    )
  })

  it('reads every custom template in a space with one batch read, not one read per file', async () => {
    const team: Record<string, string> = {}
    for (let i = 1; i <= 8; i++) team[`${TEMPLATES_DIR}/custom-${i}.md`] = custom(`Custom ${i}`)
    const deps = fakeDeps({ team }, false)
    const batch = vi.spyOn(deps.git, 'readBlobsBatch')
    const single = vi.spyOn(deps.git, 'readFile')
    const list = await new MeetingTemplates(deps).listTemplates(ALICE)
    expect(list.filter((t) => t.source === 'team')).toHaveLength(8)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch.mock.calls[0]?.[1]).toHaveLength(8)
    expect(single).not.toHaveBeenCalled()
  })

  it('an empty space gives just the built-ins, without reading anything', async () => {
    const deps = fakeDeps({}, true)
    const batch = vi.spyOn(deps.git, 'readBlobsBatch')
    const list = await new MeetingTemplates(deps).listTemplates(ALICE)
    expect(list.map((t) => t.source)).toEqual(loadBuiltinTemplates().map(() => 'builtin'))
    for (const call of batch.mock.calls) expect(call[1]).toEqual([])
  })

  it('falls back to reading each file when the batch read fails, and skips one that fails', async () => {
    const deps = fakeDeps(
      {
        team: {
          [`${TEMPLATES_DIR}/retro.md`]: custom('Team retro'),
          [`${TEMPLATES_DIR}/broken.md`]: custom('Broken'),
        },
      },
      false,
    )
    vi.spyOn(deps.git, 'readBlobsBatch').mockRejectedValue(new Error('too big'))
    const read = deps.git.readFile
    const single = vi.spyOn(deps.git, 'readFile').mockImplementation(async (space, path) => {
      if (path.endsWith('broken.md')) throw new Error('unreadable')
      return read(space, path)
    })
    const logged: string[] = []
    const list = await new MeetingTemplates({ ...deps, log: (m) => logged.push(m) }).listTemplates(
      ALICE,
    )
    expect(list.find((t) => t.id === 'retro')?.name).toBe('Team retro')
    expect(single).toHaveBeenCalledTimes(2)
    expect(logged.some((m) => m.includes('broken.md'))).toBe(true)
  })

  it('refuses an unknown template id', async () => {
    const templates = new MeetingTemplates(fakeDeps({}, false))
    await expect(templates.getTemplate(ALICE, 'nope')).rejects.toMatchObject({
      code: 'bad_request',
    })
    expect((await templates.getTemplate(ALICE, 'standup')).source).toBe('builtin')
  })
})
