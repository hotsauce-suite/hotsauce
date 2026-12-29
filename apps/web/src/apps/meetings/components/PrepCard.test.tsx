import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../../../test/mockServer'
import { renderApp } from '../../../test/renderApp'
import { agenda, briefPrompt } from './PrepCard'

// Meeting prep on Coming up (docs/PLAN-meeting-prep.md R7–R9).

const acmeRow = async () => {
  const events = await screen.findAllByTestId('calendar-event')
  const row = events.find((e) => e.dataset.eventId === 'evt-acme-sync')
  if (!row) throw new Error('no Acme row')
  return row
}

describe('meeting prep on Coming up', () => {
  it('R7: clicking a meeting opens its prep with every line linked; a second click closes it', async () => {
    renderApp('/meetings')
    const row = await acmeRow()
    const toggle = within(row).getByTestId('prep-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(row).queryByTestId('prep-card')).toBeNull()

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const card = await within(row).findByTestId('prep-card')
    const meeting = await within(card).findByTestId('prep-meeting')
    expect(within(meeting).getByRole('link', { name: 'Acme kickoff' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/meetings\/ada\/meetings\/.*acme-kickoff\.md$/),
    )
    // The kickoff's Next steps, and its open action items.
    expect(within(card).getByRole('region', { name: 'Talking points' })).toHaveTextContent(
      'Send the pricing one-pager and the SSO roadmap.',
    )
    expect(within(card).getByRole('link', { name: /Acme kickoff ·/ })).toHaveAttribute(
      'href',
      within(meeting).getByRole('link').getAttribute('href'),
    )
    expect(within(card).getByText('Send the pricing one-pager and the SSO roadmap.')).toBeVisible()
    const items = within(card).getAllByTestId('prep-action-item')
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining('Ada: send pricing one-pager (Fri)'),
      expect.stringContaining('Dana: intro to their ops lead'),
    ])
    // Dana is from outside: her company, how often you've met, and a link to her in People.
    const guest = within(card).getByTestId('prep-guest')
    expect(within(guest).getByRole('link', { name: 'Search LinkedIn' })).toHaveAttribute(
      'href',
      'https://www.linkedin.com/search/results/people/?keywords=Dana%20Lee',
    )
    expect(guest).toHaveTextContent('Dana Lee, acme.com · met once')
    expect(within(guest).getByRole('link', { name: 'Dana Lee' })).toHaveAttribute(
      'href',
      '/people/dana%40acme.com',
    )

    await userEvent.click(toggle)
    expect(within(row).queryByTestId('prep-card')).toBeNull()
  })

  it('R8: Ask for a fuller brief opens Ask with the meeting spelled out', async () => {
    renderApp('/meetings')
    const row = await acmeRow()
    await userEvent.click(within(row).getByTestId('prep-toggle'))
    await userEvent.click(await within(row).findByTestId('prep-ask'))
    const panel = await screen.findByTestId('assistant-panel')
    expect(
      await within(panel).findByText(/^Prep me for my meeting "Acme sync"/),
    ).toBeInTheDocument()
  })

  it('R7: ?prep=<event> opens that meeting’s prep', async () => {
    renderApp('/meetings?prep=evt-acme-sync')
    await waitFor(async () =>
      expect(within(await acmeRow()).getByTestId('prep-toggle')).toHaveAttribute(
        'aria-expanded',
        'true',
      ),
    )
    expect(await within(await acmeRow()).findByTestId('prep-meeting')).toBeInTheDocument()
  })

  it('R9: nothing on file says so, and a failed load still offers Ask', async () => {
    server.use(
      http.get('/api/calendar/prep', () =>
        HttpResponse.json({
          event: { id: 'evt-acme-sync', title: 'Acme sync', start: new Date().toISOString() },
          meetings: [],
          tasks: [],
          actionItems: [],
          docs: [],
          guests: [],
          line: '',
        }),
      ),
    )
    renderApp('/meetings')
    let row = await acmeRow()
    await userEvent.click(within(row).getByTestId('prep-toggle'))
    expect(await within(row).findByText('No related notes or tasks found.')).toBeVisible()

    server.use(
      http.get('/api/calendar/prep', () =>
        HttpResponse.json({ error: { code: 'internal', message: 'x' } }, { status: 500 }),
      ),
    )
    const weekly = (await screen.findAllByTestId('calendar-event')).find(
      (e) => e.dataset.eventId === 'evt-weekly-planning',
    ) as HTMLElement
    await userEvent.click(within(weekly).getByTestId('prep-toggle'))
    expect(await within(weekly).findByText('The prep didn’t load.')).toBeVisible()
    expect(within(weekly).getByTestId('prep-ask')).toBeVisible()
    row = await acmeRow()
    await waitFor(() => expect(within(row).getByTestId('prep-card')).toBeInTheDocument())
  })

  it('the brief question names the meeting and the others, not me', () => {
    const q = briefPrompt(
      {
        id: 'e',
        title: 'Acme sync',
        start: '2026-12-09T15:00:00Z',
        end: '2026-12-09T15:30:00Z',
        attendees: [{ email: 'me@example.test' }, { email: 'dana@acme.com', name: 'Dana Lee' }],
      },
      'ME@example.test',
    )
    expect(q).toContain('"Acme sync"')
    expect(q).toContain('with Dana Lee <dana@acme.com>.')
    expect(q).not.toContain('me@example.test')
    expect(q).toContain('Cite each')
  })
})

it('requires a click for one-off research and shows linked evidence and questions', async () => {
  let calls = 0
  server.use(
    http.get('/api/calendar/prep', () =>
      HttpResponse.json({
        automatic: false,
        meetings: [],
        tasks: [],
        actionItems: [],
        docs: [],
        guests: [{ name: 'Dana Lee', email: 'dana@acme.com', meetings: 0 }],
      }),
    ),
    http.post('/api/calendar/prep/research', async ({ request }) => {
      calls++
      expect(await request.json()).toMatchObject({ event: 'evt-acme-sync', once: true })
      return HttpResponse.json({
        brief: {
          strategy: {
            goal: 'Plan a pilot',
            questions: ['Who owns it?', 'What changes?', 'When?'],
            close: 'Agree on a date',
          },
          facts: [
            {
              text: 'A possible match',
              sources: [{ title: 'acme.com', url: 'https://acme.com/team' }],
            },
          ],
        },
      })
    }),
  )
  renderApp('/meetings?prep=evt-acme-sync')
  const button = await screen.findByRole('button', { name: 'Research this meeting' })
  expect(calls).toBe(0)
  await userEvent.click(button)
  expect(await screen.findByText('Who owns it?')).toBeVisible()
  expect(screen.getByRole('link', { name: 'acme.com' })).toHaveAttribute(
    'href',
    'https://acme.com/team',
  )
  expect(calls).toBe(1)
})

describe('meeting-specific agenda', () => {
  const event = {
    id: '1',
    title: 'Inventory tooling',
    start: '2026-12-16',
    end: '2026-12-17',
    attendees: [{ email: 'ada@example.test' }],
  }
  const note = {
    space: 'team',
    path: 'inventory.md',
    title: event.title,
    date: '2026-12-12',
    sameSeries: true,
    line: 'We agreed to a pilot.',
    decisions: ['Which stores are in scope?'],
  }
  const action = {
    space: note.space,
    path: note.path,
    title: note.title,
    text: 'Ada: check scanner compatibility',
  }
  const prep = {
    event,
    meetings: [note],
    actionItems: [action, { ...action, text: `${action.text}.` }],
    tasks: [
      {
        space: 'team',
        id: 'x',
        assignee: 'ada@example.test',
        mine: false,
        title: 'Schedule recruiting',
        due: null,
      },
    ],
    docs: [],
    guests: [],
    line: '',
  }
  it('pairs invite decisions with sourced questions and unique commitments', () => {
    const result = agenda(
      {
        ...event,
        description: 'Join https://example.test\n- Choose a scanner vendor\nPasscode: 123',
      },
      prep,
    )
    expect(result.points).toEqual([
      { label: 'To decide', text: 'Choose a scanner vendor', note: undefined },
      { label: 'Discuss', text: note.decisions[0], note },
    ])
    expect(result.actions).toEqual([action])
  })
  it('keeps a standup with the same people free of inventory and attendee-only tasks', () => {
    const standup = { ...event, id: '2', title: 'Standup' }
    expect(agenda(standup, { ...prep, event: standup, meetings: [], actionItems: [] })).toEqual({
      points: [],
      actions: [],
    })
  })
  it('does not reopen an older question after a decision', () => {
    const newer = { ...note, path: 'new.md', decisions: ['Approved all stores.'] }
    expect(agenda(event, { ...prep, meetings: [newer, note] }).points).toEqual([
      { label: 'What has changed since last time?', text: 'Approved all stores.', note: newer },
    ])
  })
})

// docs/PLAN-ai-limit-message.md L5
it('says the AI spending limit is reached instead of "Research unavailable"', async () => {
  server.use(
    http.get('/api/calendar/prep', () =>
      HttpResponse.json({
        automatic: false,
        meetings: [],
        tasks: [],
        actionItems: [],
        docs: [],
        guests: [{ name: 'Dana Lee', email: 'dana@acme.com', meetings: 0 }],
      }),
    ),
    http.post('/api/calendar/prep/research', () =>
      HttpResponse.json(
        {
          error: {
            code: 'llm_error',
            message: 'AI spending limit reached.',
            details: { reason: 'spending_limit' },
          },
        },
        { status: 503 },
      ),
    ),
  )
  renderApp('/meetings?prep=evt-acme-sync')
  await userEvent.click(await screen.findByRole('button', { name: 'Research this meeting' }))
  expect(await screen.findByText(/^AI spending limit reached\./)).toBeVisible()
  expect(screen.queryByText(/Research unavailable/)).toBeNull()
})
