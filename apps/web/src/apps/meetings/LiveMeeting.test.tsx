import { EditorView } from '@codemirror/view'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HotsauceApiError } from '../../api/client'
import { meetingsApi } from '../../api/meetings'
import { mentionsApi } from '../../api/mentions'
import type { MeetingSession } from '../../api/types'
import { mockApi } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'
import { BYTES_PER_SECOND } from './audio/pcm'
import { AudioRing } from './audio/ring-buffer'
import { beginLive, currentLive, notesDraftKey } from './live/controller'
import * as assistPrefs from './liveAssistPrefs'

// jsdom has no AudioWorklet; the recorder is stubbed where a capture is attached.
vi.mock('./audio/recorder', () => ({
  startRecorder: vi.fn(async () => ({ setPaused: vi.fn(), stop: vi.fn(async () => {}) })),
}))

const second = () => new Uint8Array(BYTES_PER_SECOND)

async function startLive(title = 'Acme sync'): Promise<MeetingSession> {
  const session = await meetingsApi.createSession({ title })
  beginLive(session, { ring: new AudioRing({ factory: null }) })
  return session
}

/** Types into the notepad the way CodeMirror would on a keystroke. */
function typeNotes(text: string) {
  const content = within(screen.getByTestId('live-notepad')).getByTestId('editor-content')
  const view = EditorView.findFromDOM(content)
  if (!view) throw new Error('no notepad editor')
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } })
}

afterEach(async () => {
  await currentLive()?.dispose()
})

describe('Live meeting page', () => {
  it('asks which one when a name typed in double brackets fits several', async () => {
    const item = (path: string) => ({
      space: 'team',
      path,
      kind: 'docs',
      title: 'Launch',
    })
    vi.spyOn(mentionsApi, 'resolve').mockImplementation(async (_space, links) =>
      links.map(() => ({
        status: 'many',
        items: [item('docs/a/launch.md'), item('docs/launch.md')],
      })),
    )
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    const notepad = await screen.findByTestId('live-notepad')
    await within(notepad).findByTestId('editor-content')
    typeNotes('\nSee [[Launch]] first')
    const link = await waitFor(() => {
      const el = notepad.querySelector('.cm-lp-link')
      if (!el) throw new Error('not a link yet')
      return el
    })
    link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }))
    expect(await screen.findByTestId('link-choice')).toBeInTheDocument()
  })

  it('streams the transcript by track: the latest line on Notes, every line in Transcript', async () => {
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    expect(await screen.findByTestId('live-notepad')).toBeInTheDocument()
    expect(screen.getByTestId('recording-indicator')).toHaveAttribute('data-state', 'recording')
    await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
    expect(screen.getByTestId('view-notes')).toHaveAttribute('aria-pressed', 'true')

    const socket = currentLive()?.socket
    socket?.sendAudio('me', second())
    socket?.sendAudio('them', second())
    // On Notes: one line at the foot, the latest thing said.
    const strip = screen.getByTestId('live-transcript')
    await waitFor(() =>
      expect(within(strip).getByTestId('transcript-segment')).toHaveAttribute('data-track', 'them'),
    )
    expect(within(strip).getByTestId('transcript-segment')).toHaveTextContent('Call audio')
    typeNotes('kept while hidden')

    socket?.sendAudio('me', second())
    // The switch shows the transcript in the notepad's place (docs/PLAN-live-transcript.md R3).
    await userEvent.click(screen.getByTestId('view-transcript'))
    expect(screen.getByTestId('live-notepad')).not.toBeVisible()
    expect(screen.queryByTestId('live-transcript')).not.toBeInTheDocument()
    const view = screen.getByTestId('transcript-view')
    await waitFor(() => expect(within(view).getAllByTestId('transcript-group')).toHaveLength(3))
    const groups = within(view).getAllByTestId('transcript-group')
    expect(groups.map((g) => g.dataset.track)).toEqual(['me', 'them', 'me'])
    expect(within(groups[0] as HTMLElement).getByTestId('transcript-speaker')).toHaveTextContent(
      /’s mic$/,
    )
    expect(groups[0]).toHaveTextContent('me segment 1')
    expect(groups[0]).toHaveTextContent('0:00')
    expect(within(groups[1] as HTMLElement).getByTestId('transcript-speaker')).toHaveTextContent(
      'Call audio',
    )
    expect(groups[2]).toHaveTextContent('me segment 2')

    // Back to Notes: the notepad kept its text.
    await userEvent.click(screen.getByTestId('view-notes'))
    expect(screen.getByTestId('live-notepad')).toBeVisible()
    expect(screen.getByTestId('live-notepad')).toHaveTextContent('kept while hidden')
  })

  it('opens Transcript from the latest line, and flips with the shortcut and the Mac menu', async () => {
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')
    await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
    currentLive()?.socket.sendAudio('them', second())
    const strip = screen.getByTestId('live-transcript')
    await waitFor(() => expect(within(strip).getByTestId('transcript-segment')).toBeInTheDocument())

    // R4: the line itself opens the transcript.
    await userEvent.click(within(strip).getByRole('button', { name: /Call audio/ }))
    expect(screen.getByTestId('view-transcript')).toHaveAttribute('aria-pressed', 'true')

    // R8: ⌥⌘T (Ctrl+Alt+T off a Mac, as jsdom is) flips back.
    await userEvent.keyboard('{Control>}{Alt>}t{/Alt}{/Control}')
    expect(screen.getByTestId('view-notes')).toHaveAttribute('aria-pressed', 'true')

    // R9: the Mac app's View → Show Transcript.
    const before = screen.getByTestId('view-transcript').getAttribute('aria-pressed')
    await act(async () => {
      expect(window.hotsauceLiveTranscript?.toggle()).toBe(true)
    })
    expect(screen.getByTestId('view-transcript').getAttribute('aria-pressed')).not.toBe(before)
  })

  it('moves focus with the view, so typing after a switch goes into the notes', async () => {
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    const notepad = await screen.findByTestId('live-notepad')
    await userEvent.click(screen.getByTestId('view-transcript'))
    expect(screen.getByTestId('transcript-view')).toHaveFocus()
    await userEvent.click(screen.getByTestId('view-notes'))
    expect(within(notepad).getByTestId('editor-content')).toHaveFocus()
    // R9: leaving the page takes the Mac menu's hook away.
    expect(window.hotsauceLiveTranscript).toBeDefined()
    cleanup()
    expect(window.hotsauceLiveTranscript).toBeUndefined()
  })

  it('copies the transcript and finds words in it', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')
    await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
    const socket = currentLive()?.socket
    socket?.sendAudio('me', second())
    socket?.sendAudio('them', second())
    await userEvent.click(screen.getByTestId('view-transcript'))
    const view = screen.getByTestId('transcript-view')
    await waitFor(() => expect(within(view).getAllByTestId('transcript-group')).toHaveLength(2))

    // R6
    await userEvent.click(screen.getByTestId('transcript-copy'))
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/mic \(0:00\): me segment 1\nCall audio \(0:\d\d\): them segment 1/),
    )
    expect(await screen.findByText('Transcript copied.')).toBeInTheDocument()

    // R7
    await userEvent.click(screen.getByTestId('transcript-find-toggle'))
    await userEvent.type(screen.getByTestId('transcript-find'), 'THEM')
    expect(within(view).getAllByTestId('transcript-group')).toHaveLength(1)
    expect(within(view).getByText('them', { selector: 'mark' })).toBeInTheDocument()
    await userEvent.clear(screen.getByTestId('transcript-find'))
    await userEvent.type(screen.getByTestId('transcript-find'), 'zebra')
    expect(within(view).getByText(/No lines match/)).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('transcript-find')).not.toBeInTheDocument()
    expect(within(view).getAllByTestId('transcript-group')).toHaveLength(2)
  })

  it('sends the notes once typing pauses, and keeps a draft on this device', async () => {
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')
    await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))

    typeNotes('SSO before rollout')
    typeNotes('\npricing ok if annual')
    const fake = mockApi().meetings.sessions.get(session.id)
    // Not per keystroke: nothing has gone out yet.
    expect(fake?.rawNotes).toBe('')
    await waitFor(() => expect(fake?.rawNotes).toBe('SSO before rollout\npricing ok if annual'), {
      timeout: 2000,
    })
    expect(localStorage.getItem(notesDraftKey(session.id))).toBe(
      'SSO before rollout\npricing ok if annual',
    )
  })

  it('pauses and resumes, and Stop saves the notes and opens the note', async () => {
    const session = await startLive('Pilot sync')
    const { router } = renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')
    await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
    const fake = mockApi().meetings.sessions.get(session.id)

    await userEvent.click(screen.getByTestId('pause'))
    await waitFor(() => expect(fake?.state).toBe('paused'))
    expect(screen.getByTestId('recording-indicator')).toHaveAttribute('data-state', 'paused')
    await userEvent.click(screen.getByTestId('resume'))
    await waitFor(() => expect(fake?.state).toBe('recording'))

    // Typed just before Stop: no debounce wait, Stop sends it first.
    typeNotes('rerun the third assay')
    await userEvent.click(screen.getByTestId('stop'))
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/meetings\/ada\//))
    expect(fake?.state).toBe('saved')
    const raw = mockApi().repo.space('ada').files.get(`.hearth/meetings/raw/${session.id}.md`)
    expect(raw).toBe('rerun the third assay')
    expect(localStorage.getItem(notesDraftKey(session.id))).toBeNull()
    expect(currentLive()).toBeNull()
  })

  it('renames the meeting while it records: click the title, type, Enter; the note keeps it', async () => {
    const session = await startLive('10:02 AM Meeting')
    const { router } = renderApp(`/meetings/live/${session.id}`)
    await userEvent.click(await screen.findByTestId('meeting-title'))
    const input = screen.getByTestId('meeting-title-input')
    expect(input).toHaveValue('10:02 AM Meeting')
    // Escape puts the old title back.
    await userEvent.type(input, 'nope{Escape}')
    expect(screen.getByTestId('meeting-title')).toHaveTextContent('10:02 AM Meeting')

    await userEvent.click(screen.getByTestId('meeting-title'))
    await userEvent.clear(screen.getByTestId('meeting-title-input'))
    await userEvent.type(screen.getByTestId('meeting-title-input'), 'Acme renewal{Enter}')
    expect(screen.getByTestId('meeting-title')).toHaveTextContent('Acme renewal')
    // The tab (and the Mac app's window, which follows it) says so at once.
    expect(document.title).toBe('● Recording · Acme renewal')
    await waitFor(() =>
      expect(mockApi().meetings.sessions.get(session.id)?.title).toBe('Acme renewal'),
    )

    // A blank title changes nothing.
    await userEvent.click(screen.getByTestId('meeting-title'))
    await userEvent.clear(screen.getByTestId('meeting-title-input'))
    await userEvent.keyboard('{Enter}')
    expect(screen.getByTestId('meeting-title')).toHaveTextContent('Acme renewal')

    await userEvent.click(screen.getByTestId('stop'))
    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(/^\/meetings\/ada\/.*acme-renewal/),
    )
  })

  it('Stop carries the shown title, so a rename the server missed still lands', async () => {
    const session = await startLive('Meeting')
    renderApp(`/meetings/live/${session.id}`)
    const setTitle = vi
      .spyOn(meetingsApi, 'setTitle')
      .mockRejectedValueOnce(new TypeError('offline'))
    const stop = vi.spyOn(meetingsApi, 'stop')
    await userEvent.click(await screen.findByTestId('meeting-title'))
    await userEvent.clear(screen.getByTestId('meeting-title-input'))
    await userEvent.type(screen.getByTestId('meeting-title-input'), 'Board prep{Enter}')
    await waitFor(() => expect(setTitle).toHaveBeenCalled())
    expect(screen.getByTestId('meeting-title')).toHaveTextContent('Board prep')
    await userEvent.click(screen.getByTestId('stop'))
    await waitFor(() =>
      expect(stop).toHaveBeenCalledWith(
        session.id,
        expect.objectContaining({ title: 'Board prep' }),
      ),
    )
    setTitle.mockRestore()
    stop.mockRestore()
  })

  it('a rename the server refuses puts the old title back and says why, unless Stop overtook it', async () => {
    const session = await startLive('Standup')
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('meeting-title')
    const meeting = currentLive()
    if (!meeting) throw new Error('no live meeting')
    const setTitle = vi
      .spyOn(meetingsApi, 'setTitle')
      .mockRejectedValueOnce(new HotsauceApiError('bad_request', 'Too long', 400))
    await act(async () => {
      await meeting.rename('Way too long')
    })
    expect(screen.getByTestId('meeting-title')).toHaveTextContent('Standup')

    // Stop reached the server first: the save already carries the new name, so it stays.
    setTitle.mockRejectedValueOnce(
      new HotsauceApiError('conflict', 'This meeting has been stopped', 409),
    )
    await act(async () => {
      await meeting.rename('Daily standup')
    })
    expect(screen.getByTestId('meeting-title')).toHaveTextContent('Daily standup')
    setTitle.mockRestore()
  })

  it('sends renames one at a time, so the newest name is the one the server keeps', async () => {
    const session = await startLive('Standup')
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('meeting-title')
    const meeting = currentLive()
    if (!meeting) throw new Error('no live meeting')
    const original = meetingsApi.setTitle
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const setTitle = vi.spyOn(meetingsApi, 'setTitle').mockImplementationOnce(async (id, title) => {
      await held
      return original(id, title)
    })
    const first = meeting.rename('First')
    await waitFor(() => expect(setTitle).toHaveBeenCalledTimes(1))
    // Renamed twice more while the first request is still out.
    const later = [meeting.rename('Second'), meeting.rename('Third')]
    release()
    await Promise.all([first, ...later])
    expect(setTitle.mock.calls.map(([, title]) => title)).toEqual(['First', 'Third'])
    expect(mockApi().meetings.sessions.get(session.id)?.title).toBe('Third')
    setTitle.mockRestore()
  })

  it('keeps an explicit Live assist opt-out when returning to the same call', async () => {
    const autoStart = vi.spyOn(assistPrefs, 'getLiveAssistAutoStart').mockReturnValue(true)
    try {
      const session = await startLive()
      renderApp(`/meetings/live/${session.id}`)
      await userEvent.click(await screen.findByTestId('live-assist-pause-toggle'))
      expect(screen.queryByTestId('live-assist-listening')).toBeNull()
      cleanup()
      renderApp(`/meetings/live/${session.id}`)
      await screen.findByTestId('keep-audio')
      expect(screen.queryByTestId('live-assist-listening')).toBeNull()
      expect(currentLive()?.snapshot?.assist?.enabled).toBe(false)
      await userEvent.click(screen.getByTestId('live-assist-toggle'))
      expect(screen.getByTestId('live-assist-start')).toBeInTheDocument()
    } finally {
      autoStart.mockRestore()
    }
  })

  it('keeps the displayed destination authoritative when the change response is lost', async () => {
    const session = await startLive()
    const change = vi
      .spyOn(meetingsApi, 'setSessionSpace')
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce({ space: 'ada' })
    const stop = vi.spyOn(meetingsApi, 'stop')
    try {
      renderApp(`/meetings/live/${session.id}`)
      await userEvent.click(await screen.findByTestId('live-space-toggle'))
      expect(screen.getByTestId('live-space-toggle')).toHaveTextContent('Personal')
      await waitFor(() => expect(change).toHaveBeenLastCalledWith(session.id, 'personal'))
      await userEvent.click(screen.getByTestId('stop'))
      await waitFor(() =>
        expect(stop).toHaveBeenCalledWith(
          session.id,
          expect.objectContaining({ space: 'personal' }),
        ),
      )
    } finally {
      change.mockRestore()
      stop.mockRestore()
    }
  })

  it('Stop keeps the audio when the member ticks Keep audio', async () => {
    const session = await startLive('Keep it')
    const stop = vi.spyOn(meetingsApi, 'stop')
    renderApp(`/meetings/live/${session.id}`)
    const keep = await screen.findByTestId('keep-audio')
    expect(keep).not.toBeChecked()

    await userEvent.click(keep)
    // The server holds the choice too, so Save it now or an idle save keeps it as well.
    await waitFor(() => expect(mockApi().meetings.sessions.get(session.id)?.keepAudio).toBe(true))
    await userEvent.click(screen.getByTestId('stop'))

    await waitFor(() =>
      expect(stop).toHaveBeenCalledWith(session.id, expect.objectContaining({ keepAudio: true })),
    )
    stop.mockRestore()
  })

  it('shows Keep audio as the member left it when the page is opened again', async () => {
    const session = await startLive('Chosen before')
    await meetingsApi.setKeepAudio(session.id, true)
    await currentLive()?.dispose()
    renderApp(`/meetings/live/${session.id}`)
    expect(await screen.findByTestId('keep-audio')).toBeChecked()
  })

  it('says so when the Meet tab stops sharing, and keeps recording the mic', async () => {
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')
    let ended: ((track: 'me' | 'them') => void) | null = null
    const stop = vi.fn()
    await currentLive()?.attachCapture({
      mode: 'meet-tab',
      streams: { me: {} as MediaStream, them: {} as MediaStream },
      onEnded: (listener) => {
        ended = listener
        return () => {}
      },
      stop,
    })
    // The page hears about the capture a moment after it is attached.
    await waitFor(() => expect(screen.queryByText(/isn’t capturing audio/)).toBeNull())

    act(() => ended?.('them'))
    expect(await screen.findByText(/The Meet tab stopped sharing/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Share the tab again' })).toBeInTheDocument()
    expect(screen.getByTestId('recording-indicator')).toHaveAttribute('data-state', 'recording')
    expect(stop).not.toHaveBeenCalled()
  })

  it('when the Mac app sees the call end, counts down and stops; Keep recording cancels', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const session = await startLive('Zoom call')
      const { router } = renderApp(`/meetings/live/${session.id}`)
      await screen.findByTestId('live-notepad')
      await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
      let callEnded: (() => void) | null = null
      await currentLive()?.attachCapture({
        mode: 'mac',
        streams: {},
        onEnded: () => () => {},
        onCallEnded: (listener) => {
          callEnded = listener
          return () => {}
        },
        stop: vi.fn(),
      })

      act(() => callEnded?.())
      expect(await screen.findByTestId('call-ended')).toHaveTextContent(
        'stops taking notes in 30 s',
      )
      await userEvent.click(screen.getByRole('button', { name: 'Keep recording' }))
      expect(screen.queryByTestId('call-ended')).toBeNull()
      act(() => vi.advanceTimersByTime(40_000))
      expect(mockApi().meetings.sessions.get(session.id)?.state).toBe('recording')

      act(() => callEnded?.())
      act(() => vi.advanceTimersByTime(10_000))
      expect(screen.getByTestId('call-ended')).toHaveTextContent('in 20 s')
      act(() => vi.advanceTimersByTime(20_000))
      await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/meetings\/ada\//))
      expect(mockApi().meetings.sessions.get(session.id)?.state).toBe('saved')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the call-end countdown stops the meeting even with the live page closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const session = await startLive('Zoom call')
      let callEnded: (() => void) | null = null
      await currentLive()?.attachCapture({
        mode: 'mac',
        streams: {},
        onEnded: () => () => {},
        onCallEnded: (listener) => {
          callEnded = listener
          return () => {}
        },
        stop: vi.fn(),
      })
      await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
      act(() => callEnded?.())
      vi.advanceTimersByTime(30_000)
      await waitFor(() => expect(mockApi().meetings.sessions.get(session.id)?.state).toBe('saved'))
      expect(currentLive()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when the meeting was stopped on another device, and keeps the typed notes to copy', async () => {
    const session = await startLive()
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')
    await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
    typeNotes('one more thing')
    await meetingsApi.stop(session.id) // the other device
    expect(await screen.findByText(/stopped elsewhere/)).toBeInTheDocument()
    expect(screen.getByLabelText('Notes typed on this page')).toHaveValue('one more thing')
    expect(screen.queryByTestId('recording-indicator')).toBeNull()
    expect(currentLive()).toBeNull()
  })

  it('a Stop that fails says why and offers a retry; it never says another device stopped it', async () => {
    const session = await startLive('Push check')
    const { router } = renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')
    await waitFor(() => expect(currentLive()?.socket.status).toBe('live'))
    const api = mockApi()

    api.meetings.failStop = true
    typeNotes('the last words')
    await userEvent.click(screen.getByTestId('stop'))
    expect(
      await screen.findByText('Could not push the meeting to the Git host'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/another device/)).toBeNull()
    expect(api.meetings.sessions.get(session.id)?.state).toBe('stopped')

    api.meetings.failStop = false
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/meetings\/ada\//))
    expect(api.meetings.sessions.get(session.id)?.state).toBe('saved')
    expect(api.repo.space('ada').files.get(`.hearth/meetings/raw/${session.id}.md`)).toBe(
      'the last words',
    )
    expect(localStorage.getItem(notesDraftKey(session.id))).toBeNull()
  })

  it('a meeting found stopped but not saved offers Save it now, which saves and opens the note', async () => {
    const session = await meetingsApi.createSession({ title: 'Half saved' })
    const api = mockApi()
    api.meetings.failStop = true
    await expect(meetingsApi.stop(session.id)).rejects.toThrow()
    api.meetings.failStop = false
    localStorage.setItem(notesDraftKey(session.id), 'typed on this device')

    const { router } = renderApp(`/meetings/live/${session.id}`)
    await userEvent.click(await screen.findByRole('button', { name: 'Save it now' }))
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/meetings\/ada\//))
    expect(api.meetings.sessions.get(session.id)?.state).toBe('saved')
    // This device's draft went with the stop.
    expect(api.repo.space('ada').files.get(`.hearth/meetings/raw/${session.id}.md`)).toBe(
      'typed on this device',
    )
    expect(localStorage.getItem(notesDraftKey(session.id))).toBeNull()
    expect(currentLive()).toBeNull()
  })

  it('after a reload, reattaches to the session and offers to resume capture', async () => {
    const session = await meetingsApi.createSession({ title: 'Reloaded' })
    await meetingsApi.putNotes(session.id, 'typed before the reload')
    renderApp(`/meetings/live/${session.id}`)
    expect(await screen.findByText(/This page isn’t capturing audio/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mic only' })).toBeInTheDocument()
    expect(screen.getByTestId('live-notepad')).toHaveTextContent('typed before the reload')
    expect(currentLive()?.session.id).toBe(session.id)
  })

  it('in the Mac app, resuming capture also offers “Any app on this Mac”', async () => {
    const w = window as { hearthMac?: unknown; webkit?: unknown }
    w.hearthMac = { meetingAudio: 1 }
    w.webkit = { messageHandlers: { hearthMeetingAudio: { postMessage: async () => null } } }
    try {
      const session = await meetingsApi.createSession({ title: 'In the app' })
      renderApp(`/meetings/live/${session.id}`)
      expect(await screen.findByRole('button', { name: 'Any app on this Mac' })).toBeInTheDocument()
    } finally {
      delete w.hearthMac
      delete w.webkit
    }
  })

  it('says a meeting someone else started is theirs, not that the connection failed', async () => {
    const theirs = mockApi().meetings.create(
      { email: 'priya@example.test', name: 'Priya Natarajan', handle: 'priya' },
      { title: 'Priya’s private call' },
    )
    renderApp(`/meetings/live/${theirs.id}`)
    expect(
      await screen.findByRole('heading', { name: /belongs to another member/ }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/connection/)).toBeNull()
    expect(screen.queryByText('Priya’s private call')).toBeNull()
    expect(currentLive()).toBeNull()
  })

  it('says so when the meeting has already ended', async () => {
    const session = await meetingsApi.createSession({ title: 'Done' })
    await meetingsApi.stop(session.id)
    renderApp(`/meetings/live/${session.id}`)
    expect(await screen.findByText(/This meeting has ended/)).toBeInTheDocument()
    expect(currentLive()).toBeNull()
  })

  it('mutes only the member mic on Mac and Meet-tab calls, hides it on mic-only, and toggles with Option-Cmd-M', async () => {
    const session = await startLive('Side conversation')
    renderApp(`/meetings/live/${session.id}`)
    await screen.findByTestId('live-notepad')

    // Hidden before capture attaches and on mic-only capture
    expect(screen.queryByTestId('mute-mic')).not.toBeInTheDocument()
    await currentLive()?.attachCapture({
      mode: 'mic-only',
      streams: { me: {} as MediaStream },
      onEnded: () => () => {},
      stop: vi.fn(),
    })
    expect(screen.queryByTestId('mute-mic')).not.toBeInTheDocument()

    // Shown on two-sided capture (meet-tab / mac)
    await currentLive()?.attachCapture({
      mode: 'meet-tab',
      streams: { me: {} as MediaStream, them: {} as MediaStream },
      onEnded: () => () => {},
      stop: vi.fn(),
    })
    const btn = await screen.findByTestId('mute-mic')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByTestId('mic-muted-banner')).not.toBeInTheDocument()

    // Click Mute mic -> shows banner and active button state
    await userEvent.click(btn)
    expect(btn).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('mic-muted-banner')).toHaveTextContent(
      'Mic muted — still recording others.',
    )

    // Preserved across pause & resume
    await userEvent.click(screen.getByTestId('pause'))
    expect(screen.queryByTestId('mic-muted-banner')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('resume'))
    expect(screen.getByTestId('mute-mic')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('mic-muted-banner')).toBeInTheDocument()

    // Unmute with Option-Cmd-M (Ctrl+Alt+M off Mac in jsdom)
    await userEvent.keyboard('{Control>}{Alt>}m{/Alt}{/Control}')
    expect(screen.getByTestId('mute-mic')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByTestId('mic-muted-banner')).not.toBeInTheDocument()

    // Mute again with shortcut, then unmute from banner button
    await userEvent.keyboard('{Control>}{Alt>}m{/Alt}{/Control}')
    expect(screen.getByTestId('mic-muted-banner')).toBeInTheDocument()
    await userEvent.click(
      within(screen.getByTestId('mic-muted-banner').parentElement as HTMLElement).getByRole(
        'button',
        { name: 'Unmute mic' },
      ),
    )
    expect(screen.getByTestId('mute-mic')).toHaveAttribute('aria-pressed', 'false')
  })

  it.each(['Save with audio', 'Save notes only'])(
    'retries a missing transcript only after the user chooses %s',
    async (action) => {
      const session = await startLive()
      const stop = vi
        .spyOn(meetingsApi, 'stop')
        .mockRejectedValueOnce(
          new HotsauceApiError(
            'conflict',
            'No transcript was received for this recording. Enable Keep audio to recover it.',
            409,
          ),
        )
      try {
        renderApp(`/meetings/live/${session.id}`)
        await screen.findByTestId('keep-audio')
        await userEvent.click(screen.getByTestId('stop'))
        await userEvent.click(await screen.findByRole('button', { name: action }))
        const expected =
          action === 'Save with audio'
            ? { keepAudio: true }
            : { keepAudio: false, allowMissingTranscript: true }
        await waitFor(() =>
          expect(stop).toHaveBeenLastCalledWith(session.id, expect.objectContaining(expected)),
        )
      } finally {
        stop.mockRestore()
      }
    },
  )

  it('keeps the original destination and allows keeping audio when continuing a note', async () => {
    const list = await meetingsApi.list({ space: 'ada' })
    const note = list.find((m) => m.title === 'Acme kickoff')
    expect(note).toBeDefined()
    if (!note) return

    const session = await meetingsApi.createSession({
      resume: { space: 'ada', path: note.path },
      tz: 'UTC',
    })
    beginLive(session, { ring: new AudioRing({ factory: null }) })
    renderApp(`/meetings/live/${session.id}`)

    expect(await screen.findByTestId('live-notepad')).toBeInTheDocument()
    expect(await screen.findByTestId('keep-audio')).toBeEnabled()
    expect(screen.queryByTestId('live-space-toggle')).toBeNull()
    expect(screen.getByTestId('live-space-fixed')).toHaveTextContent('Saving to Personal')
    expect(screen.queryByRole('button', { name: /Rename/i })).not.toBeInTheDocument()
  })
})
