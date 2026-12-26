import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  alike,
  dismissKey,
  type FolderSuggestion,
  folderOf,
  MIN_MATCHES,
  PERSONAL_MAIL_DOMAINS,
  type SuggestNote,
  suggestFolders,
} from './meetingFolders.js'

// suggestFolders finds candidates through lookup maps; it must answer exactly what the
// all-pairs version below (the implementation it replaced, copied verbatim) answered.

function referenceEmailOf(attendee: string): string {
  const bracketed = /<([^<>]*)>\s*$/.exec(attendee)
  return (bracketed?.[1] ?? attendee).trim().toLowerCase()
}

function referenceAlike(a: SuggestNote, b: SuggestNote, viewer: string): boolean {
  if (a.series && a.series === b.series) return true
  // gmail.com and the like say nothing about who someone works for.
  const work = (n: SuggestNote) =>
    n.companies
      .map((c) => c.trim().toLowerCase())
      .filter((c) => c !== '' && !PERSONAL_MAIL_DOMAINS.has(c))
  const companies = new Set(work(a))
  if (work(b).some((c) => companies.has(c))) return true
  const me = viewer.trim().toLowerCase()
  const people = (n: SuggestNote) =>
    new Set(n.attendees.map(referenceEmailOf).filter((e) => e !== '' && e !== me))
  const pa = people(a)
  const pb = people(b)
  if (pa.size === 0 || pb.size === 0) return false
  let shared = 0
  for (const e of pa) if (pb.has(e)) shared++
  return shared > 0 && shared * 2 >= Math.max(pa.size, pb.size)
}

function referenceSuggestFolders(
  notes: SuggestNote[],
  viewer: string,
  dismissed: ReadonlySet<string>,
): FolderSuggestion[] {
  const out: FolderSuggestion[] = []
  const bySpace = new Map<string, SuggestNote[]>()
  for (const n of notes) bySpace.set(n.space, [...(bySpace.get(n.space) ?? []), n])
  for (const [space, list] of bySpace) {
    const filed = list
      .map((n) => ({ n, folder: folderOf(n.path) }))
      .filter((f): f is { n: SuggestNote; folder: string } => f.folder !== null)
    if (filed.length === 0) continue
    for (const note of list) {
      if (folderOf(note.path) !== null) continue
      const votes = new Map<string, number>()
      for (const f of filed) {
        if (referenceAlike(note, f.n, viewer)) votes.set(f.folder, (votes.get(f.folder) ?? 0) + 1)
      }
      const ranked = [...votes].sort((x, y) => y[1] - x[1])
      const [best, second] = ranked
      if (!best || best[1] < MIN_MATCHES || (second && second[1] === best[1])) continue
      if (dismissed.has(dismissKey(space, note.key, best[0]))) continue
      out.push({ space, path: note.path, folder: best[0] })
    }
  }
  return out
}

const ME = 'Me@Example.test'

// Small pools so random notes overlap often: shared series, companies and people.
const emails = fc.constantFrom(
  'dana@acme.com',
  'DANA@acme.com ',
  'lee@acme.com',
  'sam@beta.io',
  'kai@beta.io',
  'ann@gmail.com',
  'bo@outlook.com',
  'me@example.test',
  ' ME@example.test',
  '',
  '   ',
)
const attendee = fc.oneof(
  emails,
  fc.tuple(fc.constantFrom('Dana', 'Lee Park', 'Me', ''), emails).map(([n, e]) => `${n} <${e}>`),
  fc.constantFrom('Dana <dana@acme.com> ', 'Broken <x', '<>', 'a <b> <c@d.e>'),
)
const company = fc.constantFrom(
  'acme.com',
  'Acme.com',
  ' acme.com ',
  'beta.io',
  'gamma.org',
  'gmail.com',
  'Gmail.com',
  'outlook.com',
  '',
  '  ',
)
const series = fc.constantFrom(null, null, '', 's1', 's2', 's3')
const folder = fc.constantFrom(null, null, null, 'Acme', 'Beta', 'Gamma', 'Hiring (2027)')
const space = fc.constantFrom('team', 'team', 'u-me', 'ops')

const noteArb = fc
  .record({
    space,
    folder,
    file: fc.integer({ min: 0, max: 40 }),
    key: fc.constantFrom('k1', 'k2', 'k3', ''),
    attendees: fc.array(attendee, { maxLength: 6 }),
    companies: fc.array(company, { maxLength: 3 }),
    series,
  })
  .map(
    (r): SuggestNote => ({
      space: r.space,
      path: r.folder
        ? `meetings/${r.folder}/2026/12/m${r.file}.md`
        : `meetings/2026/12/m${r.file}.md`,
      key: r.key || `meetings/2026/12/m${r.file}.md`,
      attendees: r.attendees,
      companies: r.companies,
      series: r.series,
    }),
  )

// Dense notes: one or two spaces, two folders and tiny pools, so most unfiled meetings collide
// with filed ones on series, company and people, and votes, ties and thresholds are close.
const denseEmail = fc.constantFrom(
  'dana@acme.com',
  ' Dana@ACME.com',
  'lee@acme.com',
  'sam@beta.io',
  'me@example.test',
)
const denseNoteArb = fc
  .record({
    space: fc.constantFrom('team', 'team', 'team', 'ops'),
    folder: fc.constantFrom(null, 'Acme', 'Beta'),
    file: fc.integer({ min: 0, max: 12 }),
    key: fc.constantFrom('k1', ''),
    attendees: fc.array(
      fc.oneof(
        denseEmail,
        denseEmail.map((e) => `X <${e}>`),
      ),
      { maxLength: 4 },
    ),
    companies: fc.array(fc.constantFrom('acme.com', 'ACME.com', 'beta.io', 'Gmail.com', ''), {
      maxLength: 2,
    }),
    series: fc.constantFrom(null, '', 's1', 's2'),
  })
  .map(
    (r): SuggestNote => ({
      space: r.space,
      path: r.folder
        ? `meetings/${r.folder}/2026/12/m${r.file}.md`
        : `meetings/2026/12/m${r.file}.md`,
      key: r.key || `meetings/2026/12/m${r.file}.md`,
      attendees: r.attendees,
      companies: r.companies,
      series: r.series,
    }),
  )

/** Whether the all-pairs rule found a top folder with enough votes but tied with another. */
function hasTie(notes: SuggestNote[], viewer: string): boolean {
  for (const note of notes) {
    if (folderOf(note.path) !== null) continue
    const votes = new Map<string, number>()
    for (const f of notes) {
      const folderName = folderOf(f.path)
      if (f.space !== note.space || folderName === null) continue
      if (referenceAlike(note, f, viewer)) votes.set(folderName, (votes.get(folderName) ?? 0) + 1)
    }
    const counts = [...votes.values()].sort((x, y) => y - x)
    if ((counts[0] ?? 0) >= MIN_MATCHES && counts[0] === counts[1]) return true
  }
  return false
}

describe('suggestFolders matches the all-pairs version', () => {
  it('on random notes with overlapping series, companies and people', () => {
    const seen = { runs: 0, suggested: 0, dismissedOne: 0, tie: 0 }
    fc.assert(
      fc.property(
        // Three runs in four use the dense notes.
        fc.oneof(
          { arbitrary: fc.array(noteArb, { maxLength: 40 }), weight: 1 },
          { arbitrary: fc.array(denseNoteArb, { minLength: 3, maxLength: 30 }), weight: 3 },
        ),
        fc.constantFrom(ME, ' me@EXAMPLE.test ', 'someone@acme.com', 'dana@acme.com', ''),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 39 }), folder), { maxLength: 4 }),
        fc.array(fc.boolean(), { maxLength: 40 }),
        (notes, viewer, dismissPicks, dismissShown) => {
          // Dismiss some suggestions the rule really makes, plus random (mostly inert) keys.
          const undismissed = referenceSuggestFolders(notes, viewer, new Set())
          const dismissed = new Set([
            ...dismissPicks.flatMap(([i, f]) => {
              const n = notes[i]
              return n && f ? [dismissKey(n.space, n.key, f)] : []
            }),
            ...undismissed.flatMap((s, i) => {
              const n = notes.find((x) => x.space === s.space && x.path === s.path)
              return n && dismissShown[i] ? [dismissKey(s.space, n.key, s.folder)] : []
            }),
          ])
          const want = referenceSuggestFolders(notes, viewer, dismissed)
          expect(suggestFolders(notes, viewer, dismissed)).toEqual(want)
          seen.runs++
          if (want.length > 0) seen.suggested++
          if (want.length < undismissed.length) seen.dismissedOne++
          if (hasTie(notes, viewer)) seen.tie++
        },
      ),
      { numRuns: 1000 },
    )
    // The generators must reach the interesting cases, not just empty answers.
    expect(seen.suggested).toBeGreaterThan(seen.runs * 0.2)
    expect(seen.dismissedOne).toBeGreaterThan(seen.runs * 0.1)
    expect(seen.tie).toBeGreaterThan(seen.runs * 0.03)
  })

  it('alike answers as before', () => {
    const anyNote = fc.oneof(noteArb, denseNoteArb)
    fc.assert(
      fc.property(
        anyNote,
        anyNote,
        fc.constantFrom(ME, ' me@EXAMPLE.test ', 'dana@acme.com', ''),
        (a, b, viewer) => {
          expect(alike(a, b, viewer)).toBe(referenceAlike(a, b, viewer))
        },
      ),
      { numRuns: 1000 },
    )
  })

  const open = (o: Partial<SuggestNote>): SuggestNote => ({
    space: 'team',
    path: 'meetings/2026/12/open.md',
    key: 'open',
    attendees: [],
    companies: [],
    series: null,
    ...o,
  })
  const filed = (folderName: string, i: number, o: Partial<SuggestNote>): SuggestNote =>
    open({ path: `meetings/${folderName}/2026/11/f${i}.md`, key: `f${i}`, ...o })
  const both = (notes: SuggestNote[]) => {
    const got = suggestFolders(notes, ME, new Set())
    expect(got).toEqual(referenceSuggestFolders(notes, ME, new Set()))
    return got
  }

  it('a tie suggests nothing, one more vote breaks it', () => {
    const tie = [
      filed('Acme', 1, { series: 's1' }),
      filed('Acme', 2, { series: 's1' }),
      filed('Beta', 3, { companies: ['beta.io'] }),
      filed('Beta', 4, { companies: ['beta.io'] }),
    ]
    expect(both([...tie, open({ series: 's1', companies: ['beta.io'] })])).toEqual([])
    expect(
      both([
        ...tie,
        filed('Beta', 5, { companies: ['Beta.io'] }),
        open({ series: 's1', companies: ['beta.io'] }),
      ]),
    ).toEqual([{ space: 'team', path: 'meetings/2026/12/open.md', folder: 'Beta' }])
  })

  it('empty attendees, only the reader, or only personal domains match nothing', () => {
    const notes = [
      filed('Acme', 1, { attendees: [ME], companies: ['gmail.com'] }),
      filed('Acme', 2, { attendees: [], companies: ['gmail.com'] }),
      open({ attendees: [`Me <${ME}>`], companies: ['Gmail.com'] }),
      open({ path: 'meetings/2026/12/empty.md', key: 'empty' }),
    ]
    expect(both(notes)).toEqual([])
  })

  it('the same meeting filed in several folders counts in each', () => {
    const people = { attendees: ['dana@acme.com', 'lee@acme.com'] }
    const notes = [
      filed('Acme', 1, { ...people, key: 'same' }),
      filed('Beta', 1, { ...people, key: 'same' }),
      filed('Acme', 2, people),
      open({ attendees: ['Dana <dana@acme.com>'] }),
    ]
    expect(both(notes)).toEqual([
      { space: 'team', path: 'meetings/2026/12/open.md', folder: 'Acme' },
    ])
  })

  it('a filed meeting matched on series, company and people still counts once', () => {
    const all = { series: 's1', companies: ['acme.com'], attendees: ['dana@acme.com'] }
    const notes = [filed('Acme', 1, all), filed('Beta', 2, all), filed('Beta', 3, all), open(all)]
    expect(both(notes)).toEqual([
      { space: 'team', path: 'meetings/2026/12/open.md', folder: 'Beta' },
    ])
  })

  it('keeps spaces in first-seen order and notes in their order', () => {
    const s = { series: 's1' }
    const notes = [
      open({ space: 'u-me', path: 'meetings/2026/12/b.md', ...s }),
      filed('Acme', 1, s),
      open({ path: 'meetings/2026/12/z.md', ...s }),
      filed('Mine', 1, { space: 'u-me', ...s }),
      open({ path: 'meetings/2026/12/a.md', ...s }),
      filed('Acme', 2, s),
      filed('Mine', 2, { space: 'u-me', ...s }),
    ]
    expect(both(notes)).toEqual([
      { space: 'u-me', path: 'meetings/2026/12/b.md', folder: 'Mine' },
      { space: 'team', path: 'meetings/2026/12/z.md', folder: 'Acme' },
      { space: 'team', path: 'meetings/2026/12/a.md', folder: 'Acme' },
    ])
  })
})

describe('suggestFolders at scale', () => {
  it('3,000 meetings with 20% filed take well under 150 ms', () => {
    // A realistic team: 60 companies, 300 people, recurring series, the reader in most meetings.
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    const notes: SuggestNote[] = []
    for (let i = 0; i < 3000; i++) {
      const c = rand(60)
      const folderName = i % 5 === 0 ? `Client ${c}` : null
      const attendees = [`Me <${ME}>`, 'Pat <pat@ourco.com>']
      for (let k = rand(5); k >= 0; k--) attendees.push(`P <p${c * 5 + rand(5)}@client${c}.com>`)
      if (rand(4) === 0) attendees.push(`x${rand(300)}@gmail.com`)
      notes.push({
        space: rand(10) === 0 ? 'u-me' : 'team',
        path: folderName ? `meetings/${folderName}/2026/12/m${i}.md` : `meetings/2026/12/m${i}.md`,
        key: `id-${i}`,
        attendees,
        companies: rand(2) === 0 ? [`client${c}.com`, 'gmail.com'] : [],
        series: rand(3) === 0 ? `series-${rand(200)}` : null,
      })
    }
    suggestFolders(notes, ME, new Set()) // warm up the JIT
    const start = performance.now()
    const got = suggestFolders(notes, ME, new Set())
    const ms = performance.now() - start
    expect(got.length).toBeGreaterThan(100)
    expect(ms).toBeLessThan(150)
  })
})
