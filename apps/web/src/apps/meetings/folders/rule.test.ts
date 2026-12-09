import {
  dismissKey,
  filedPath,
  folderOf,
  MIN_MATCHES,
  type SuggestNote,
  suggestFolders,
} from '@hotsauce/format'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

// docs/PLAN-meeting-folders.md R6, as properties: the rule in @hotsauce/format that the server
// and the demo share.

const ME = 'me@x.test'
const people = ['a@x.test', 'b@x.test', 'c@acme.com', 'd@acme.com', ME]
const folderName = fc.constantFrom('Acme', 'Beta', 'Hiring')
const noteArb = fc.record({
  space: fc.constantFrom('team', 'me'),
  folder: fc.option(folderName, { nil: null }),
  n: fc.nat(10_000),
  attendees: fc.subarray(people),
  companies: fc.subarray(['acme.com', 'beta.io']),
  series: fc.option(fc.constantFrom('s1', 's2'), { nil: null }),
})

const toNotes = (
  raw: Array<typeof noteArb extends fc.Arbitrary<infer T> ? T : never>,
): SuggestNote[] => {
  const seen = new Set<string>()
  return raw.flatMap((r, i) => {
    const base = `meetings/2026/0${(r.n % 9) + 1}/m${i}.md`
    const path = r.folder ? (filedPath(base, r.folder) as string) : base
    if (seen.has(`${r.space}:${path}`)) return []
    seen.add(`${r.space}:${path}`)
    return [
      {
        space: r.space,
        path,
        key: `k${i}`,
        attendees: r.attendees,
        companies: r.companies,
        series: r.series,
      },
    ]
  })
}

describe('folder suggestions, as properties', () => {
  it('only unfiled meetings, only folders their own space files alike meetings into, never a dismissed one', () => {
    fc.assert(
      fc.property(fc.array(noteArb, { maxLength: 25 }), fc.boolean(), (raw, dismissAll) => {
        const notes = toNotes(raw)
        const first = suggestFolders(notes, ME, new Set())
        for (const s of first) {
          const note = notes.find((n) => n.space === s.space && n.path === s.path)
          expect(note).toBeDefined()
          expect(folderOf(s.path)).toBeNull()
          const filedThere = notes.filter(
            (n) => n.space === s.space && folderOf(n.path) === s.folder,
          )
          expect(filedThere.length).toBeGreaterThanOrEqual(MIN_MATCHES)
        }
        if (!dismissAll) return
        const dismissed = new Set(
          first.map((s) => {
            const note = notes.find((n) => n.space === s.space && n.path === s.path) as SuggestNote
            return dismissKey(s.space, note.key, s.folder)
          }),
        )
        expect(suggestFolders(notes, ME, dismissed)).toEqual([])
      }),
    )
  })

  it('filing keeps the path under meetings/ and coming back out restores it', () => {
    fc.assert(
      fc.property(folderName, folderName, fc.nat(9), (a, b, month) => {
        const unfiled = `meetings/2026/0${month + 1}/note.md`
        const inA = filedPath(unfiled, a) as string
        expect(folderOf(inA)).toBe(a)
        const inB = filedPath(inA, b) as string
        expect(folderOf(inB)).toBe(b)
        expect(filedPath(inB, null)).toBe(unfiled)
      }),
    )
  })
})
