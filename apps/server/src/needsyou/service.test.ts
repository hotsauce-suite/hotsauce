import { type ForYouState, markForYou } from '@hotsauce/format'
import { describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import { NeedsYou, type NeedsYouDeps } from './service.js'

// Needs you (docs/PLAN-needs-you.md R1 to R5, R10) with every source faked: what it gathers, the
// order, Done and Later, and the updates line.

const ME = 'bob@example.test'
const NOW = new Date('2026-12-11T15:00:00Z')
const DATE = '2026-12-11'
const bob = { email: ME, name: 'Bob', userId: 'u-bob' } as unknown as Principal

interface Setup {
  state?: ForYouState
  tasks?: Array<{ id: string; title: string; due: string | null; space?: string }>
  commits?: Array<{ email: string; date: string; files: string[] }>
  docs?: Record<string, string>
}

function setup(s: Setup = {}) {
  let state: ForYouState = s.state ?? { schema: 1, items: {} }
  const marks: Array<{ key: string; action: string }> = []
  const complete = vi.fn(async () => ({}))
  const activity = vi.fn(async () =>
    (s.commits ?? []).map((c) => ({
      email: c.email,
      date: c.date,
      name: '',
      subject: '',
      files: c.files.map((path) => ({ path, change: 'changed' as const })),
    })),
  )
  const deps: NeedsYouDeps = {
    forYou: {
      marks: async () => ({ state, canMark: true }),
      list: async () => ({
        items: [
          {
            item: 'item-1',
            space: 'team',
            path: 'docs/plan.md',
            title: 'Plan',
            kind: 'docs',
            url: '/docs/team/docs/plan.md#comment-c1',
            comment: {
              id: 'c1',
              author: 'carol@example.test',
              name: 'Carol',
              text: 'see this',
              created: '2026-12-10T09:00:00Z',
            },
            mentions: 1,
            at: '2026-12-10T09:00:00.000Z',
            unseen: true,
          },
        ],
        unseen: 1,
        canMark: true,
      }),
      markKey: async (_p, key, req) => {
        marks.push({ key, action: req.action })
        state = markForYou(
          state,
          key,
          req.action === 'later' ? { action: 'later', until: '2026-12-12T14:00:00Z' } : req,
          NOW,
        )
      },
    },
    tasks: {
      list: async () =>
        (s.tasks ?? []).map((t) => ({
          space: t.space ?? 'team',
          id: t.id,
          title: t.title,
          due: t.due,
        })) as never,
      complete: complete as never,
    },
    checkins: {
      due: async () => [
        {
          id: 'standup',
          title: 'What are you working on?',
          date: DATE,
          opensAt: '2026-12-11T14:00:00.000Z',
        },
      ],
    },
    sign: {
      waitingOn: () => [
        {
          space: 'team',
          id: 'env1',
          title: 'NDA',
          from: 'alice@example.test',
          sentAt: '2026-12-09T10:00:00.000Z',
          canOpen: true,
        },
        {
          space: 'personal-alice',
          id: 'env2',
          title: 'Offer',
          from: 'alice@example.test',
          sentAt: '2026-12-10T10:00:00.000Z',
          canOpen: false,
        },
      ],
    },
    forms: {
      list: () =>
        [
          {
            space: 'team',
            id: 'f1',
            title: 'Lunch order',
            answerCount: 3,
            lastAnswer: '2026-12-11T12:00:00.000Z',
            createdBy: ME,
          },
          {
            space: 'team',
            id: 'f2',
            title: 'Not mine',
            answerCount: 1,
            lastAnswer: '2026-12-11T12:00:00.000Z',
            createdBy: 'alice@example.test',
          },
          {
            space: 'team',
            id: 'f3',
            title: 'No answers',
            answerCount: 0,
            lastAnswer: null,
            createdBy: ME,
          },
        ] as never,
    },
    clips: {
      list: async () =>
        [
          {
            id: 'k1',
            title: 'Demo walkthrough',
            isOwner: false,
            status: 'ready',
            createdAt: '2026-12-10T10:00:00.000Z',
            owner: { name: 'Alice', email: 'alice@example.test' },
          },
          {
            id: 'k2',
            title: 'My own clip',
            isOwner: true,
            status: 'ready',
            createdAt: '2026-12-10T11:00:00.000Z',
            owner: { name: 'Bob', email: ME },
          },
          {
            id: 'k3',
            title: 'Still uploading',
            isOwner: false,
            status: 'uploading',
            createdAt: '2026-12-10T11:00:00.000Z',
            owner: { name: 'Alice', email: 'alice@example.test' },
          },
          {
            id: 'k4',
            title: 'Old clip',
            isOwner: false,
            status: 'ready',
            createdAt: '2026-11-01T11:00:00.000Z',
            owner: { name: 'Alice', email: 'alice@example.test' },
          },
        ] as never,
    },
    links: {
      list: async () =>
        [
          {
            space: 'team',
            id: 'l1',
            title: 'A paper',
            url: 'https://x.test',
            savedBy: 'carol@example.test',
            saved: '2026-12-11T08:00:00.000Z',
          },
          {
            space: 'team',
            id: 'l2',
            title: 'Mine',
            url: 'https://y.test',
            savedBy: ME,
            saved: '2026-12-11T08:00:00.000Z',
          },
        ] as never,
    },
    git: { activity: activity as never },
    index: {
      getSyncState: () => ({ headOid: 'head-1' }) as never,
      getFile: (_space: string, path: string) =>
        s.docs?.[path] ? ({ kind: 'docs', title: s.docs[path] } as never) : null,
      listFiles: () => [],
    },
    names: async () => ({
      'alice@example.test': { name: 'Alice' },
      'carol@example.test': { name: 'Carol' },
    }),
    now: () => NOW,
  }
  return { needsYou: new NeedsYou(deps), marks, complete, activity }
}

describe('what needs you (R1, R2, R4)', () => {
  it('gathers Sign, check-ins, due tasks, form answers and mentions, in that order', async () => {
    const { needsYou } = setup({
      tasks: [
        { id: 'T2', title: 'Send the budget', due: DATE },
        { id: 'T1', title: 'Book the room', due: '2026-12-09' },
        { id: 'T3', title: 'No date', due: null },
      ],
    })
    const view = await needsYou.list(bob, { date: DATE })
    expect(view.items.map((i) => [i.kind, i.title])).toEqual([
      ['sign', 'NDA'],
      ['sign', 'Offer'],
      ['checkin', 'What are you working on?'],
      ['due', 'Book the room'],
      ['due', 'Send the budget'],
      ['form', 'Lunch order'],
      ['mention', 'Plan'],
    ])
    expect(view.count).toBe(7)
    expect(view.canMark).toBe(true)
    const [nda, offer, checkin, overdue, today, form, mention] = view.items
    expect(nda).toMatchObject({
      key: 'sign:team:env1',
      why: 'Alice asked you to sign',
      url: '/sign/team/env1',
    })
    expect(offer).toMatchObject({
      key: 'sign:personal-alice:env2',
      why: 'Alice asked you to sign: open the link in your email',
      url: null,
    })
    expect(checkin).toMatchObject({ key: 'checkin:standup:2026-12-11', url: '/checkins/standup' })
    expect(overdue).toMatchObject({
      key: 'due:T1',
      why: 'Overdue, was due Dec 9',
      url: '/tasks/item/team/T1',
    })
    expect(today?.why).toBe('Due today')
    expect(form).toMatchObject({
      key: 'form:team:f1',
      why: 'New answers, 3 in all',
      url: '/forms/team/f1/answers',
    })
    expect(mention).toMatchObject({ key: 'item-1', why: 'Carol mentioned you: see this' })
  })
})

describe('Done and Later (R3)', () => {
  it('Later hides an item until its time; Done hides it until something new happens', async () => {
    const { needsYou, marks } = setup()
    let view = await needsYou.mark(
      bob,
      'sign:team:env1',
      { action: 'later', when: 'tomorrow', zone: 'UTC' },
      { zone: 'UTC', date: DATE },
    )
    expect(view.items.map((i) => i.key)).not.toContain('sign:team:env1')
    view = await needsYou.mark(
      bob,
      'checkin:standup:2026-12-11',
      { action: 'done' },
      { zone: 'UTC', date: DATE },
    )
    expect(view.items.map((i) => i.key)).not.toContain('checkin:standup:2026-12-11')
    expect(marks).toEqual([
      { key: 'sign:team:env1', action: 'later' },
      { key: 'checkin:standup:2026-12-11', action: 'done' },
    ])
  })

  it('Done on a due task completes it, in the member’s zone', async () => {
    const { needsYou, complete, marks } = setup({
      tasks: [{ id: 'T1', title: 'Book the room', due: DATE }],
    })
    await needsYou.mark(bob, 'due:T1', { action: 'done' }, { zone: 'America/New_York', date: DATE })
    expect(complete).toHaveBeenCalledWith(bob, 'team', 'T1', { tz: 'America/New_York' })
    expect(marks).toEqual([])
  })

  it('opening a form’s answers clears it until a newer answer', async () => {
    const opened = markForYou(
      { schema: 1, items: {} },
      'form:team:f1',
      { action: 'seen' },
      new Date('2026-12-11T13:00:00Z'),
    )
    expect(
      (await setup({ state: opened }).needsYou.list(bob, { date: DATE })).items.map((i) => i.kind),
    ).not.toContain('form')
    const before = markForYou(
      { schema: 1, items: {} },
      'form:team:f1',
      { action: 'seen' },
      new Date('2026-12-11T11:00:00Z'),
    )
    expect(
      (await setup({ state: before }).needsYou.list(bob, { date: DATE })).items.map((i) => i.kind),
    ).toContain('form')
  })
})

describe('the updates line (R5, R10)', () => {
  const commits = [
    {
      email: 'alice@example.test',
      date: '2026-12-11T09:00:00Z',
      files: ['docs/plan.md', 'tasks/T1.md'],
    },
    { email: ME, date: '2026-12-11T10:00:00Z', files: ['docs/mine.md'] },
    { email: 'carol@example.test', date: '2026-12-10T09:00:00Z', files: ['docs/mine.md'] },
    { email: 'alice@example.test', date: '2026-11-20T09:00:00Z', files: ['docs/old.md'] },
  ]
  const docs = { 'docs/plan.md': 'Plan', 'docs/mine.md': 'Mine', 'docs/old.md': 'Old' }

  it('lists teammates’ docs, clips and links from the last week, never the member’s own', async () => {
    const { needsYou } = setup({ commits, docs })
    const { updates } = await needsYou.list(bob, { date: DATE })
    // Bob changed docs/mine.md last, so Carol's earlier change isn't news; old.md is too old.
    expect(updates.docs).toEqual([
      { title: 'Plan', by: 'Alice', at: '2026-12-11T09:00:00Z', url: '/docs/team/docs/plan.md' },
    ])
    expect(updates.clips.map((c) => c.title)).toEqual(['Demo walkthrough'])
    expect(updates.links).toEqual([
      { title: 'A paper', by: 'Carol', at: '2026-12-11T08:00:00.000Z', url: '/links/team/l1' },
    ])
  })

  it('Clear all empties it until something newer', async () => {
    const { needsYou } = setup({ commits, docs })
    const view = await needsYou.clearUpdates(bob, DATE)
    expect(view.updates).toEqual({ docs: [], clips: [], links: [] })
  })

  it('reads the team’s history once per head', async () => {
    const { needsYou, activity } = setup({ commits, docs })
    await needsYou.list(bob, { date: DATE })
    await needsYou.list(bob, { date: DATE })
    expect(activity).toHaveBeenCalledTimes(1)
  })
})
