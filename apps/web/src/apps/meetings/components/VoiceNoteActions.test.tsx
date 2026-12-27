import { fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tasksApi } from '../../../api/tasks'
import type { DocumentHandle } from '../../../hooks/useDocument'
import { VoiceNoteActions } from './VoiceNoteActions'

const notify = vi.fn()
vi.mock('../../../state/session', () => ({ useSession: () => ({ notify }) }))

afterEach(() => {
  vi.restoreAllMocks()
  notify.mockReset()
})

const docThat = (outcome: 'committed' | 'error' | 'conflict') =>
  ({
    getText: () => '# Note\n\n- [ ] Call Sam\n',
    commit: async () => outcome,
  }) as unknown as DocumentHandle

describe('Send to Tasks on a voice note', () => {
  it('says so, and sends nothing, when the note couldn’t be saved first', async () => {
    const fromMeetings = vi.spyOn(tasksApi, 'fromMeetings')
    const view = render(
      <MemoryRouter>
        <VoiceNoteActions doc={docThat('error')} space="alice" path="meetings/n.md" />
      </MemoryRouter>,
    )
    fireEvent.click(view.getByTestId('voice-to-tasks'))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('Couldn’t save')),
    )
    expect(fromMeetings).not.toHaveBeenCalled()
  })

  it('sends the to-dos once the note is saved', async () => {
    vi.spyOn(tasksApi, 'fromMeetings').mockResolvedValue([
      { space: 'alice', path: 'meetings/n.md', items: [{ text: 'Call Sam', line: 3 }] },
    ] as never)
    const quick = vi.spyOn(tasksApi, 'quick').mockResolvedValue({} as never)
    const view = render(
      <MemoryRouter>
        <VoiceNoteActions doc={docThat('committed')} space="alice" path="meetings/n.md" />
      </MemoryRouter>,
    )
    fireEvent.click(view.getByTestId('voice-to-tasks'))
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Added 1 to-do to Tasks.'))
    expect(quick).toHaveBeenCalledTimes(1)
  })
})
