import { type ForYouState, markForYou } from '@hotsauce/format'
import { describe, expect, it, vi } from 'vitest'
import type { Principal } from '../auth/index.js'
import type { Wait } from '../waiting/index.js'
import { NeedsYou, type NeedsYouDeps } from './service.js'

// Needs you (docs/PLAN-needs-you.md R1 to R5, R10) with every source faked: what it gathers, the
// order, Done and Later, and the updates line.

const ME = 'bob@example.test'
const NOW = new Date('2026-12-11T15:00:00Z')
const DATE = '2026-12-11'
const bob = { email: ME, name: 'Bob', userId: 'u-bob' } as unknown as Principal

interface Setup {
  state?: ForYouState
  tasks?: Array<{
    id: string
    title: string
    due: string | null
    space?: string
    recur?: string | null
  }>
  commits?: Array<{ email: string; date: string; files: string[] }>
  docs?: Record<string, string>
  /** A form of the member's whose last answer came at this time (replaces "Lunch order"'s). */
  lunchAnsweredAt?: string
  /** An envelope id that isn't a plain name. */
  oddEnvelope?: string
  /** The history read fails this many times first. */
  historyFails?: number
  now?: Date
  /** What Who's waiting answers (docs/PLAN-waiting.md). */
  waits?: Wait[]
}

function setup(s: Setup = {}) {
  let state: ForYouState = s.state ?? { schema: 1, items: {} }
  const marks: Array<{ key: string; action: string }> = []
  const complete = vi.fn(async () => ({}))
  const nudge = vi.fn(async () => ({}) as Wait)
  let fails = s.historyFails ?? 0
  const activity = vi.fn(async () => {
    if (fails > 0) {
      fails--
      throw new Error('git broke')
    }
    return (s.commits ?? []).map((c) => ({
      email: c.email,
      date: c.date,
      name: '',
      subject: '',
      files: c.files.map((path) => ({ path, change: 'changed' as const })),
    }))
  })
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
          s.now ?? NOW,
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
          recur: t.recur ?? null,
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
        ...(s.oddEnvelope
          ? [
              {
                space: 'team',
                id: s.oddEnvelope,
                title: 'Odd',
                from: 'alice@example.test',
                sentAt: '2026-12-10T10:00:00.000Z',
                canOpen: true,
              },
            ]
          : []),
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
            lastAnswer: s.lunchAnsweredAt ?? '2026-12-11T12:00:00.000Z',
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
    waiting: { list: async () => s.waits ?? [], nudge },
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
    now: () => s.now ?? NOW,
  }
  return { needsYou: new NeedsYou(deps), marks, complete, activity, nudge }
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
      { action: 'done' },
      new Date('2026-12-11T13:00:00Z'),
    )
    expect(
      (await setup({ state: opened }).needsYou.list(bob, { date: DATE })).items.map((i) => i.kind),
    ).not.toContain('form')
    const before = markForYou(
      { schema: 1, items: {} },
      'form:team:f1',
      { action: 'done' },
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

  it('reads the team’s history once for requests that arrive together', async () => {
    const { needsYou, activity } = setup({ commits, docs })
    await Promise.all([needsYou.list(bob, { date: DATE }), needsYou.list(bob, { date: DATE })])
    await needsYou.list(bob, { date: DATE })
    expect(activity).toHaveBeenCalledTimes(1)
  })

  it('doesn’t keep a failed history read', async () => {
    const { needsYou, activity } = setup({ commits, docs, historyFails: 1 })
    expect((await needsYou.list(bob, { date: DATE })).updates.docs).toEqual([])
    expect((await needsYou.list(bob, { date: DATE })).updates.docs.map((d) => d.title)).toEqual([
      'Plan',
    ])
    expect(activity).toHaveBeenCalledTimes(2)
  })
})

describe('what the review found', () => {
  it('lists a due task that has a time, by its day', async () => {
    const { needsYou } = setup({
      tasks: [
        { id: 'T1', title: 'Call Sam', due: '2026-12-11T14:00' },
        { id: 'T2', title: 'Old call', due: '2026-12-09T09:30' },
      ],
    })
    const view = await needsYou.list(bob, { date: DATE })
    const due = view.items.filter((i) => i.kind === 'due')
    expect(due.map((i) => [i.title, i.why])).toEqual([
      ['Old call', 'Overdue, was due Dec 9'],
      ['Call Sam', 'Due today'],
    ])
  })

  it('keeps Later on a task due today for a member east of UTC', async () => {
    // 8 AM on Dec 11 in Sydney (UTC+11) is 21:00Z on Dec 10.
    const early = new Date('2026-12-10T21:00:00Z')
    const { needsYou } = setup({
      now: early,
      tasks: [{ id: 'T1', title: 'Book the room', due: DATE }],
    })
    const view = await needsYou.mark(
      bob,
      'due:T1',
      { action: 'later', when: 'tomorrow', zone: 'Australia/Sydney' },
      { zone: 'Australia/Sydney', date: DATE },
    )
    expect(view.items.map((i) => i.key)).not.toContain('due:T1')
  })

  it('says when a due task repeats, so Done offers no Undo', async () => {
    const { needsYou } = setup({
      tasks: [
        { id: 'T1', title: 'Water the plants', due: DATE, recur: 'every week' },
        { id: 'T2', title: 'Once', due: DATE },
      ],
    })
    const due = (await needsYou.list(bob, { date: DATE })).items.filter((i) => i.kind === 'due')
    expect(due.map((i) => i.repeats ?? false)).toEqual([true, false])
  })

  it('leaves out old form answers the member never looked at', async () => {
    const { needsYou } = setup({ lunchAnsweredAt: '2026-11-01T12:00:00.000Z' })
    const kinds = (await needsYou.list(bob, { date: DATE })).items.map((i) => i.kind)
    expect(kinds).not.toContain('form')
  })

  it('leaves out an item with an odd id instead of failing the list', async () => {
    const { needsYou } = setup({ oddEnvelope: 'x'.repeat(120) })
    const view = await needsYou.list(bob, { date: DATE })
    expect(view.items.filter((i) => i.kind === 'sign').map((i) => i.title)).toEqual([
      'NDA',
      'Offer',
    ])
  })
})

describe('waits ready to nudge (docs/PLAN-waiting.md R4, R5)', () => {
  const wait = (over: Partial<Wait>): Wait => ({
    direction: 'on_others',
    item: 'item-9',
    title: 'Budget',
    url: '/docs/team/docs/budget.md',
    why: 'mention',
    who: { email: 'alice@example.test', name: 'Alice' },
    since: '2026-12-07T10:00:00Z',
    text: '@Alice can you check the numbers?',
    due: null,
    workdays: 4,
    readyToNudge: true,
    ...over,
  })

  it('lists only my waits that are ready, after mentions, longest first', async () => {
    const { needsYou } = setup({
      waits: [
        wait({ item: 'item-10', title: 'Newer', since: '2026-12-08T10:00:00Z', workdays: 3 }),
        wait({}),
        wait({ item: 'item-11', title: 'Not yet', readyToNudge: false, workdays: 1 }),
        wait({ item: 'item-12', title: 'On me', direction: 'on_me' }),
        wait({
          item: '01JD3Z6Q8W8Y5G2N4K7M9P0R1S',
          title: 'Task late',
          why: 'task',
          due: '2026-12-09',
          text: null,
          since: '2026-12-09T10:00:00Z',
        }),
      ],
    })
    const view = await needsYou.list(bob, { date: DATE, zone: 'UTC' })
    const waits = view.items.filter((i) => i.kind === 'waiting')
    expect(view.items.at(-1)?.kind).toBe('waiting')
    expect(waits.map((w) => w.title)).toEqual(['Budget', 'Newer', 'Task late'])
    expect(waits[0]).toMatchObject({
      key: 'wait:item-9:alice@example.test',
      why: 'Waiting on Alice for 4 workdays: @Alice can you check the numbers?',
      url: '/docs/team/docs/budget.md',
      who: 'Alice',
    })
    expect(waits[2]?.why).toBe('Waiting on Alice, it was due Dec 9')
  })

  it('Done hides a wait until a newer mention', async () => {
    const { needsYou } = setup({ waits: [wait({})] })
    const view = await needsYou.mark(
      bob,
      'wait:item-9:alice@example.test',
      { action: 'done' },
      { zone: 'UTC', date: DATE },
    )
    expect(view.items.some((i) => i.kind === 'waiting')).toBe(false)
  })

  it('Nudge asks Who’s waiting to add the reminder', async () => {
    const { needsYou, nudge } = setup({ waits: [wait({})] })
    await needsYou.nudge(bob, 'wait:item-9:alice@example.test', { date: DATE, zone: 'UTC' })
    expect(nudge).toHaveBeenCalledWith(bob, 'item-9', 'alice@example.test', {
      date: DATE,
      zone: 'UTC',
    })
    await expect(needsYou.nudge(bob, 'due:T1', { date: DATE })).rejects.toThrow(/Only a wait/)
  })
})
