import { parseFrontmatter } from '@hotsauce/format'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { calendarApi } from '../../../api/calendar'
import { api } from '../../../api/client'
import { meetingsApi } from '../../../api/meetings'
import { renderApp } from '../../../test/renderApp'

async function createVoiceNote(): Promise<string> {
  const session = await meetingsApi.createSession({ template: 'voice-note', tz: 'UTC' })
  const stopped = await meetingsApi.stop(session.id, { notes: 'Follow up on Bolt rollout' })
  return stopped.path
}

describe('Attach to a meeting', () => {
  it('attaches a voice note to a calendar meeting and makes it count as that meeting’s notes', async () => {
    const user = userEvent.setup()
    const path = await createVoiceNote()
    renderApp(`/meetings/ada/${path}`)

    const attachBtn = await screen.findByTestId('attach-to-meeting')
    await user.click(attachBtn)

    const dialog = await screen.findByTestId('attach-meeting-dialog')
    await waitFor(() =>
      expect(within(dialog).getAllByTestId('attach-meeting-option').length).toBeGreaterThan(0),
    )

    // Filter the list down to "Intro call with Bolt" and pick it.
    await user.type(within(dialog).getByTestId('attach-meeting-search'), 'Bolt')
    const options = within(dialog).getAllByTestId('attach-meeting-option')
    expect(options).toHaveLength(1)
    const firstOption = options[0]
    if (!firstOption) throw new Error('expected matching option')
    await user.click(firstOption)

    // Dialog closes and the note is now attached (Attach button disappears, attendees appear).
    await waitFor(() => expect(screen.queryByTestId('attach-meeting-dialog')).toBeNull())
    await waitFor(() => expect(screen.queryByTestId('attach-to-meeting')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('enhance-template')).toHaveValue('general'))

    const { content } = await api.readFile('ada', path)
    const { data } = parseFrontmatter(content)
    expect(data.title).toBe('Intro call with Bolt')
    expect(data.template).toBe('general')
    expect(typeof data.calendar_event_id).toBe('string')
    expect(String(data.calendar_event_id).length).toBeGreaterThan(0)

    // Recent meetings coverage now links this note to the Bolt call.
    const coverage = await calendarApi.coverage()
    const bolt = coverage.find((c) => c.event.title === 'Intro call with Bolt')
    expect(bolt?.note?.path).toBe(path)
  })

  it('does not show Attach to a meeting on a note that is already linked to a calendar event', async () => {
    const list = await meetingsApi.list({ space: 'ada' })
    const acme = list.find((m) => m.title === 'Acme kickoff')
    if (!acme) throw new Error('seed is missing Acme kickoff')
    renderApp(`/meetings/ada/${acme.path}`)

    await screen.findByTestId('enhance')
    expect(screen.queryByTestId('attach-to-meeting')).toBeNull()
  })

  // docs/PLAN-right-meeting.md R3, R4
  it('changes the meeting of a note linked to the wrong one', async () => {
    const user = userEvent.setup()
    const list = await meetingsApi.list({ space: 'ada' })
    const acme = list.find((m) => m.title === 'Acme kickoff')
    if (!acme) throw new Error('seed is missing Acme kickoff')
    const before = parseFrontmatter((await api.readFile('ada', acme.path)).content)
    renderApp(`/meetings/ada/${acme.path}`)

    await user.click(await screen.findByTestId('change-meeting'))
    const dialog = await screen.findByTestId('attach-meeting-dialog')
    const options = await within(dialog).findAllByTestId('attach-meeting-option')
    expect(options.map((o) => o.dataset.eventId)).not.toContain(before.data.calendar_event_id)
    await user.type(within(dialog).getByTestId('attach-meeting-search'), 'Bolt')
    await user.click(within(dialog).getByTestId('attach-meeting-option'))
    await waitFor(() => expect(screen.queryByTestId('attach-meeting-dialog')).toBeNull())

    await waitFor(async () => {
      const after = parseFrontmatter((await api.readFile('ada', acme.path)).content)
      expect(after.data.title).toBe('Intro call with Bolt')
      expect(after.data.calendar_event_id).not.toBe(before.data.calendar_event_id)
      expect(after.body).not.toMatch(/^# Acme kickoff$/m)
    })
    // It stays changeable: a second mistake can be put right too.
    expect(await screen.findByTestId('change-meeting')).toBeVisible()
  })
})
