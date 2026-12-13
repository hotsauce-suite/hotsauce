// The live demo's Clips, Tables and Pages (demo.hotsauce.work): each app opens on sample data and
// its main actions work against the mock, instead of "Couldn't load".

import { isTableId } from '@hotsauce/format'
import { describe, expect, it } from 'vitest'
import { api } from '../api/client'
import { clipsApi } from '../api/clips'
import { formsApi } from '../api/forms'
import { pagesApi } from '../api/shares'
import { tablesApi } from '../api/tables'

describe('demo clips', () => {
  it('lists the team’s sample clips, newest first, and only the member’s own under Mine', async () => {
    const team = await clipsApi.list('team')
    expect(team.clips.length).toBeGreaterThanOrEqual(3)
    const dates = team.clips.map((c) => c.createdAt)
    expect([...dates].sort().reverse()).toEqual(dates)
    for (const c of team.clips) {
      expect(c.status).toBe('ready')
      expect(c.videoUrl).toMatch(/^https:\/\/hotsauce\.work\/video\/apps\/.+\.mp4$/)
      expect(c.thumbUrl).toMatch(/\.jpg$/)
    }
    const mine = await clipsApi.list('mine')
    expect(mine.clips.length).toBeGreaterThan(0)
    expect(mine.clips.every((c) => c.isOwner)).toBe(true)
    expect(team.clips.some((c) => !c.isOwner)).toBe(true)
  })

  it('finds clips by what was said', async () => {
    const { clips } = await clipsApi.list('team', 'overdue')
    expect(clips.map((c) => c.title)).toEqual(['How I triage the task board on Mondays'])
  })

  it('opens a clip with its transcript and writes a summary and action items', async () => {
    const [first] = (await clipsApi.list('team')).clips.filter((c) => !c.aiActions)
    if (!first) throw new Error('no sample clip')
    const { clip, transcript } = await clipsApi.get(first.id)
    expect(clip.id).toBe(first.id)
    expect(transcript.length).toBeGreaterThan(0)
    const withActions = await clipsApi.generate(first.id, 'actions')
    expect(withActions.aiActions).toMatch(/^- \[ \] /)
    const withSummary = await clipsApi.generate(first.id, 'summary')
    expect(withSummary.aiSummary).toBeTruthy()
  })

  it('trims the member’s own clip, moving the transcript up, and restores it', async () => {
    const own = (await clipsApi.list('mine')).clips[0]
    if (!own) throw new Error('no own clip')
    expect(own.edited).toBe(false)
    expect(own.sourceDurationMs).toBe(own.durationMs)

    const cut = await clipsApi.setCuts(own.id, [{ startMs: 0, endMs: 8_000 }])
    expect(cut.edited).toBe(true)
    expect(cut.durationMs).toBe((own.sourceDurationMs ?? 0) - 8_000)
    const before = (await clipsApi.get(own.id)).transcript
    expect(before[0]?.start).toBe(0)
    expect(before.some((s) => s.text.includes('rewrote for new starters'))).toBe(false)

    const restored = await clipsApi.revertEdit(own.id)
    expect(restored.edited).toBe(false)
    expect(restored.durationMs).toBe(own.sourceDurationMs)
  })

  it('says recording needs storage the demo doesn’t have', async () => {
    expect(await clipsApi.config()).toEqual({ available: false })
  })

  it('lets only the person who recorded a clip trim or rename it', async () => {
    const others = (await clipsApi.list('team')).clips.find((c) => !c.isOwner)
    if (!others) throw new Error('no clip of a teammate')
    await expect(clipsApi.rename(others.id, 'Mine now')).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(clipsApi.setCuts(others.id, [{ startMs: 0, endMs: 1_000 }])).rejects.toMatchObject(
      {
        code: 'forbidden',
      },
    )
    const own = (await clipsApi.list('mine')).clips[0]
    if (!own) throw new Error('no own clip')
    expect((await clipsApi.rename(own.id, 'Renamed in the demo')).title).toBe('Renamed in the demo')
  })
})

describe('demo tables', () => {
  it('lists sample tables in the team and personal spaces with stable ids', async () => {
    const { tables } = await tablesApi.list()
    const titles = tables.map((t) => t.title)
    expect(titles).toEqual(
      expect.arrayContaining([
        'Q1 budget',
        'Hiring pipeline',
        'Customer workshops',
        'Reading list',
      ]),
    )
    expect(tables.every((t) => isTableId(t.id))).toBe(true)
    expect(new Set(tables.map((t) => t.space)).size).toBe(2)
  })

  it('opens a table with formulas and saves an edit, refusing a stale save', async () => {
    const summary = (await tablesApi.list()).tables.find((t) => t.title === 'Q1 budget')
    if (!summary) throw new Error('no budget table')
    const table = await tablesApi.get(summary.space, summary.id)
    expect(table.columns).toHaveLength(table.cells[0]?.length ?? 0)
    expect(table.cells.flat().some((c) => c.startsWith('=SUM('))).toBe(true)

    const cells = table.cells.map((row, r) => row.map((c, i) => (r === 1 && i === 1 ? '5000' : c)))
    const saved = await tablesApi.save(table.space, table.id, {
      title: table.title,
      columns: table.columns,
      cells,
      blobOid: table.blobOid,
    })
    expect(saved.cells[1]?.[1]).toBe('5000')
    expect(saved.blobOid).not.toBe(table.blobOid)

    await expect(
      tablesApi.save(table.space, table.id, {
        title: table.title,
        columns: table.columns,
        cells,
        blobOid: table.blobOid,
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  // Importing a CSV is checked in a real browser: jsdom's FormData drops the file's name.
  it('creates a table and deletes it', async () => {
    const made = await tablesApi.create('team', 'Untitled table')
    expect(made.cells).toEqual([['Name', 'Notes']])
    expect((await tablesApi.list()).tables.map((t) => t.id)).toContain(made.id)
    await tablesApi.remove('team', made.id)
    expect((await tablesApi.list()).tables.map((t) => t.id)).not.toContain(made.id)
  })

  it('shows a form’s answers as a table and saves them as one', async () => {
    const form = (await formsApi.list()).forms.find((f) => f.title === 'Pilot feedback')
    if (!form) throw new Error('no sample form')
    const answers = await tablesApi.formTable(form.space, form.id)
    expect(answers.cells[0]?.slice(0, 2)).toEqual(['Submitted', 'From'])
    expect(answers.cells).toHaveLength(form.answerCount + 1)
    const table = await tablesApi.fromForm('team', { space: form.space, id: form.id })
    expect(table.title).toBe('Pilot feedback answers')
    expect(table.cells).toEqual(answers.cells)
  })
})

describe('demo pages', () => {
  it('keeps a deleted page deleted', async () => {
    const own = (await pagesApi.list()).pages.find((p) => p.space !== 'team')
    if (!own) throw new Error('no personal page')
    await pagesApi.remove(own.space, own.id)
    expect((await pagesApi.list()).pages.map((p) => p.id)).not.toContain(own.id)
  })

  it('lists sample pages and opens each version', async () => {
    const { pages } = await pagesApi.list()
    expect(pages.map((p) => p.title)).toEqual(
      expect.arrayContaining(['Pilot launch plan', 'Customer interviews: what we heard']),
    )
    const plan = pages.find((p) => p.title === 'Pilot launch plan')
    if (!plan) throw new Error('no launch plan')
    const latest = await pagesApi.get(plan.space, plan.id)
    expect(latest.version).toBeNull()
    expect(latest.versions).toHaveLength(2)
    expect(latest.html).toContain('4 weeks')
    const older = await pagesApi.get(plan.space, plan.id, latest.versions[1]?.oid)
    expect(older.html).toContain('5 weeks')
  })
})

describe('demo search', () => {
  it('finds docs by meaning after the word matches (docs/PLAN-search-by-meaning.md)', async () => {
    const hits = await api.search('recruiting', ['team'])
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((h) => h.match === 'meaning')).toBe(true)
    expect(hits.map((h) => h.path)).toContain('docs/plans/hiring.md')
    const words = await api.search('hiring', ['team'])
    expect(words[0]?.match).toBe('words')
  })
})
