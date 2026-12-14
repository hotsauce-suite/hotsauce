import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DICTATED_WORDS } from '../../mocks/checkinHandlers'
import { renderApp } from '../../test/renderApp'

// Check-ins in the web app (docs/PLAN-checkins.md R8, R9, R14) against the MSW mock.

const realMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
afterEach(() => {
  vi.unstubAllGlobals()
  if (realMediaDevices) Object.defineProperty(navigator, 'mediaDevices', realMediaDevices)
  else Reflect.deleteProperty(navigator, 'mediaDevices')
  Reflect.deleteProperty(window, 'webkit')
})

async function openCheckin() {
  renderApp('/checkins')
  const list = await screen.findByTestId('checkins-list')
  await userEvent.click(await within(list).findByText('What will you get done this week?'))
  return screen.findByTestId('checkin-answer-box')
}

describe('Check-ins', () => {
  it('R14: lists check-ins, and an admin sees the second default to add', async () => {
    renderApp('/checkins')
    expect(await screen.findByText('What will you get done this week?')).toBeInTheDocument()
    expect(screen.getByText('Answer now')).toBeInTheDocument()
    const presets = screen.getAllByTestId('checkin-preset')
    expect(presets.map((p) => p.textContent)).toEqual(['What got done, and what’s stuck?'])
    await userEvent.click(presets[0] as HTMLElement)
    const dialog = await screen.findByTestId('checkin-dialog')
    expect(within(dialog).getByTestId('checkin-question')).toHaveValue(
      'What got done, and what’s stuck?',
    )
    expect(within(dialog).getByTestId('checkin-day-fri')).toHaveAttribute('aria-pressed', 'true')
    expect(within(dialog).getByTestId('checkin-time')).toHaveValue('15:00')
  })

  it('R5, R6: answers the round, then replies under the answer', async () => {
    await openCheckin()
    // The sample round: Grace has answered, with a reply; last week has a summary.
    expect(screen.getAllByTestId('checkin-round')).toHaveLength(2)
    expect(screen.getByTestId('checkin-summary')).toHaveTextContent('Nothing stuck this week')
    await userEvent.type(screen.getByTestId('checkin-answer'), 'Ship the report')
    await userEvent.click(screen.getByTestId('checkin-submit'))
    expect(await screen.findByTestId('checkin-edit-answer')).toBeInTheDocument()
    const mine = () =>
      screen
        .getAllByTestId('checkin-answer-card')
        .find((c) => within(c).queryByText('You')) as HTMLElement
    await waitFor(() => expect(mine()).toBeDefined())
    const card = mine()
    expect(within(card).getByTestId('checkin-answer-text')).toHaveTextContent('Ship the report')
    await userEvent.click(within(card).getByTestId('checkin-reply-open'))
    await userEvent.type(within(card).getByTestId('checkin-reply-input'), 'Nice')
    await userEvent.click(within(card).getByTestId('checkin-reply-send'))
    await waitFor(() =>
      expect(within(mine()).getByTestId('checkin-reply')).toHaveTextContent('Nice'),
    )
  })

  it('R9: Dictate puts the spoken words in the answer box', async () => {
    class FakeRecorder {
      state = 'inactive'
      mimeType = 'audio/webm'
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      static isTypeSupported = () => true
      start() {
        this.state = 'recording'
      }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['audio'], { type: 'audio/webm' }) })
        this.onstop?.()
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    })
    await openCheckin()
    const dictate = screen.getByTestId('checkin-dictate')
    await userEvent.click(dictate)
    await waitFor(() => expect(dictate).toHaveAttribute('data-phase', 'recording'))
    await userEvent.click(dictate)
    await waitFor(() => expect(screen.getByTestId('checkin-answer')).toHaveValue(DICTATED_WORDS))
  })

  it('Dictate fits the words to the sentence already typed (dictate polish R7)', async () => {
    class FakeRecorder {
      state = 'inactive'
      mimeType = 'audio/webm'
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      static isTypeSupported = () => true
      start() {
        this.state = 'recording'
      }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['audio'], { type: 'audio/webm' }) })
        this.onstop?.()
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    })
    await openCheckin()
    const answer = screen.getByTestId('checkin-answer')
    await userEvent.type(answer, 'This week I')
    const dictate = screen.getByTestId('checkin-dictate')
    await userEvent.click(dictate)
    await waitFor(() => expect(dictate).toHaveAttribute('data-phase', 'recording'))
    await userEvent.click(dictate)
    const fitted = DICTATED_WORDS.charAt(0).toLowerCase() + DICTATED_WORDS.slice(1)
    await waitFor(() => expect(answer).toHaveValue(`This week I ${fitted}`))
  })

  it('the send key stops dictating and adds the words, without submitting (dictate send R5)', async () => {
    class FakeRecorder {
      state = 'inactive'
      mimeType = 'audio/webm'
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      static isTypeSupported = () => true
      start() {
        this.state = 'recording'
      }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['audio'], { type: 'audio/webm' }) })
        this.onstop?.()
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    })
    await openCheckin()
    const dictate = screen.getByTestId('checkin-dictate')
    await userEvent.click(dictate)
    await waitFor(() => expect(dictate).toHaveAttribute('data-phase', 'recording'))
    expect(dictate).toHaveTextContent('Stop and add the words (Space)')
    await userEvent.keyboard(' ')
    await waitFor(() => expect(screen.getByTestId('checkin-answer')).toHaveValue(DICTATED_WORDS))
    // Added to the box, still there to edit: nothing was sent.
    expect(screen.getByTestId('checkin-answer-box')).toBeInTheDocument()
  })

  // docs/PLAN-dictate-web-start.md
  function fakeRecorder() {
    vi.stubGlobal(
      'MediaRecorder',
      class {
        state = 'inactive'
        mimeType = 'audio/webm'
        ondataavailable: ((e: { data: Blob }) => void) | null = null
        onstop: (() => void) | null = null
        static isTypeSupported = () => true
        start() {
          this.state = 'recording'
        }
        stop() {
          this.state = 'inactive'
          this.ondataavailable?.({ data: new Blob(['audio'], { type: 'audio/webm' }) })
          this.onstop?.()
        }
      },
    )
  }

  it('web start R1, R2: the press shows listening at once and the box glows, before the mic opens', async () => {
    fakeRecorder()
    let open: (m: unknown) => void = () => undefined
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () =>
          new Promise((resolve) => {
            open = resolve
          }),
      },
    })
    await openCheckin()
    const dictate = screen.getByTestId('checkin-dictate')
    const answer = screen.getByTestId('checkin-answer')
    expect(answer).not.toHaveAttribute('data-dictate-glow')
    await userEvent.click(dictate)
    // The microphone hasn't opened yet, and the page already answers the press.
    expect(dictate).toHaveAttribute('data-phase', 'starting')
    expect(dictate).toHaveAttribute('aria-pressed', 'true')
    expect(dictate).toHaveTextContent('Opening the mic…')
    expect(answer).toHaveAttribute('data-dictate-glow', 'opening')
    open({ getTracks: () => [{ stop() {} }] })
    await waitFor(() => expect(dictate).toHaveAttribute('data-phase', 'recording'))
    expect(answer).toHaveAttribute('data-dictate-glow', 'listening')
    await userEvent.click(dictate)
    await waitFor(() => expect(answer).toHaveValue(DICTATED_WORDS))
    await waitFor(() => expect(answer).not.toHaveAttribute('data-dictate-glow'))
  })

  it('web start R1: a second press while the mic opens cancels, and the mic is let go', async () => {
    fakeRecorder()
    let open: (m: unknown) => void = () => undefined
    const stopped = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () =>
          new Promise((resolve) => {
            open = resolve
          }),
      },
    })
    await openCheckin()
    const dictate = screen.getByTestId('checkin-dictate')
    await userEvent.click(dictate)
    expect(dictate).toHaveAttribute('data-phase', 'starting')
    await userEvent.click(dictate)
    expect(dictate).toHaveAttribute('data-phase', 'idle')
    expect(screen.getByTestId('checkin-answer')).not.toHaveAttribute('data-dictate-glow')
    open({ getTracks: () => [{ stop: stopped }] })
    await waitFor(() => expect(stopped).toHaveBeenCalled())
    expect(dictate).toHaveAttribute('data-phase', 'idle')
  })

  it('web start R1: press, cancel, press again: only the newest mic records, the first is let go', async () => {
    fakeRecorder()
    const opens: Array<(m: unknown) => void> = []
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise((resolve) => opens.push(resolve)) },
    })
    const first = vi.fn()
    await openCheckin()
    const dictate = screen.getByTestId('checkin-dictate')
    await userEvent.click(dictate)
    await userEvent.click(dictate)
    await userEvent.click(dictate)
    expect(dictate).toHaveAttribute('data-phase', 'starting')
    expect(opens).toHaveLength(2)
    // The first, cancelled mic opens late, while the second is still opening.
    opens[0]?.({ getTracks: () => [{ stop: first }] })
    await waitFor(() => expect(first).toHaveBeenCalled())
    expect(dictate).toHaveAttribute('data-phase', 'starting')
    opens[1]?.({ getTracks: () => [{ stop() {} }] })
    await waitFor(() => expect(dictate).toHaveAttribute('data-phase', 'recording'))
  })

  it('web start R3: in the Mac app, pointing at Dictate opens the mic, so the press starts at once', async () => {
    fakeRecorder()
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop() {}, readyState: 'live' }],
    }))
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })
    Object.defineProperty(window, 'webkit', {
      configurable: true,
      value: { messageHandlers: { hotsauceMacSettings: { postMessage() {} } } },
    })
    await openCheckin()
    const dictate = screen.getByTestId('checkin-dictate')
    await userEvent.hover(dictate)
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1))
    await userEvent.click(dictate)
    await waitFor(() => expect(dictate).toHaveAttribute('data-phase', 'recording'))
    // The press used the mic opened on hover: it didn't open a second one.
    expect(getUserMedia).toHaveBeenCalledTimes(1)
  })

  it('web start R3: in the Mac app, leaving Dictate without a press lets the warm mic go', async () => {
    fakeRecorder()
    const stopped = vi.fn()
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop: stopped, readyState: 'live' }],
    }))
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })
    Object.defineProperty(window, 'webkit', {
      configurable: true,
      value: { messageHandlers: { hotsauceMacSettings: { postMessage() {} } } },
    })
    await openCheckin()
    const dictate = screen.getByTestId('checkin-dictate')
    await userEvent.hover(dictate)
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1))
    await userEvent.unhover(dictate)
    await waitFor(() => expect(stopped).toHaveBeenCalled(), { timeout: 3000 })
  })

  it('web start R3: a browser never opens the mic before the press, even when it is allowed', async () => {
    fakeRecorder()
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop() {} }] }))
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: async () => ({ state: 'granted' }) },
    })
    try {
      await openCheckin()
      await userEvent.hover(screen.getByTestId('checkin-dictate'))
      await new Promise((r) => setTimeout(r, 50))
      expect(getUserMedia).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(navigator, 'permissions', { configurable: true, value: undefined })
    }
  })

  it('R8: Today shows the check-in until it is answered', async () => {
    renderApp('/today')
    const card = await screen.findByTestId('today-checkins')
    const link = within(card).getByTestId('today-checkin')
    expect(link).toHaveTextContent('What will you get done this week?')
    await userEvent.click(link)
    await screen.findByTestId('checkin-answer-box')
  })
})
