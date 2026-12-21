import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultMacSettings, FakeMac, FakeSpeechModel } from '../../test/fakeMac'
import { server } from '../../test/mockServer'
import { renderApp } from '../../test/renderApp'
import DictateSettingsPage from './DictateSettingsPage'
import MeetingsSettingsPage from './MeetingsSettingsPage'
import ScreenshotsSettingsPage from './ScreenshotsSettingsPage'
import { SETTINGS_INDEX } from './searchIndex'

afterEach(() => {
  delete (window as { webkit?: unknown }).webkit
})

describe('Settings → Tools → Dictate', () => {
  const showDictate = (
    bridge: FakeMac | null,
    speechModel: FakeSpeechModel | null = bridge ? new FakeSpeechModel() : null,
  ) =>
    render(
      <MemoryRouter>
        <DictateSettingsPage bridge={bridge} speechModel={speechModel} />
      </MemoryRouter>,
    )

  it('outside the Mac app, shows Models, Send key & sounds, and a Mac app note', async () => {
    showDictate(null)
    await screen.findByTestId('dictate-models')
    await screen.findByTestId('dictate-shortcuts')
    const note = screen.getByTestId('settings-dictate-mac-note')
    expect(note).toHaveTextContent('Mac app')
    expect(within(note).getByRole('link', { name: 'Get the Mac app' })).toHaveAttribute(
      'href',
      '/settings/apps#mac-app',
    )
  })

  it('shows Mac dictation settings, history, and account inside the Mac app', async () => {
    const mac = new FakeMac({
      ...defaultMacSettings(),
      hotkey: 'fn',
      mode: 'literal',
      historyDays: 90,
    })
    showDictate(mac)
    await screen.findByTestId('settings-dictate-mac')
    await screen.findByLabelText('Dictation shortcut')
    expect(screen.getByLabelText('Dictation shortcut')).toHaveValue('fn')
    expect(screen.getByLabelText('Mode')).toHaveValue('literal')
    expect(screen.getByText('Literal types exactly what you said.')).toBeInTheDocument()
    expect(screen.getByLabelText('Keep history for')).toHaveValue('90')
    expect(screen.getByTestId('mac-edgeGlow')).toBeChecked()
    expect(screen.getByTestId('mac-account')).toHaveTextContent('Connected as sam@example.com')
  })

  it('lets the member switch Live text while dictating between Floating preview, Live typing and Off', async () => {
    const user = userEvent.setup()
    const mac = new FakeMac()
    showDictate(mac)
    await screen.findByTestId('settings-dictate-mac')
    const select = screen.getByTestId('mac-live-text')
    expect(select).toHaveValue('preview')
    expect(screen.getByText(/floating bar as you speak/i)).toBeInTheDocument()

    await user.selectOptions(select, 'type')
    expect(mac.requests).toContainEqual({ type: 'set', key: 'liveText', value: 'type' })
    expect(select).toHaveValue('type')
    expect(screen.getByText(/straight into the app as you speak/i)).toBeInTheDocument()

    await user.selectOptions(select, 'off')
    expect(mac.requests).toContainEqual({ type: 'set', key: 'liveText', value: 'off' })
    expect(select).toHaveValue('off')
  })

  it('hides Live text while dictating for an older Mac app that does not report liveText', async () => {
    showDictate(new FakeMac({ ...defaultMacSettings(), liveText: null }))
    await screen.findByTestId('settings-dictate-mac')
    expect(screen.queryByTestId('mac-live-text')).toBeNull()
  })

  it('configures an optional Write it out key without colliding with the main dictation shortcut', async () => {
    const user = userEvent.setup()
    const mac = new FakeMac()
    showDictate(mac)
    await screen.findByTestId('settings-dictate-mac')
    const writeOut = screen.getByTestId('mac-write-out-hotkey')
    expect(writeOut).toHaveValue('off')
    // Main hotkey (rightOption) is excluded from the Write it out key choices.
    expect(within(writeOut).queryByRole('option', { name: 'Right Option (⌥)' })).toBeNull()

    await user.selectOptions(writeOut, 'rightCommand')
    expect(mac.requests).toContainEqual({
      type: 'set',
      key: 'writeOutHotkey',
      value: 'rightCommand',
    })
    expect(writeOut).toHaveValue('rightCommand')

    // Moving the main dictation shortcut onto the Write it out key resets Write it out key to Off.
    await user.selectOptions(screen.getByTestId('mac-hotkey'), 'rightCommand')
    expect(writeOut).toHaveValue('off')
  })

  it('hides Write it out key for an older Mac app that does not report writeOutHotkey', async () => {
    showDictate(new FakeMac({ ...defaultMacSettings(), writeOutHotkey: null }))
    await screen.findByTestId('settings-dictate-mac')
    expect(screen.queryByTestId('mac-write-out-hotkey')).toBeNull()
  })

  it('shows the member’s current shownEmail when the Mac still holds an older alias', async () => {
    server.use(
      http.get('*/api/me', () =>
        HttpResponse.json({
          principal: {
            userId: 'user_morgan',
            email: 'morgan@old-domain.test',
            shownEmail: 'morgan@new-domain.test',
            emails: ['morgan@old-domain.test', 'morgan@new-domain.test'],
            name: 'Morgan',
            handle: 'morgan',
            isAdmin: false,
          },
          spaces: [{ name: 'team', kind: 'team', label: 'Team' }],
          settings: { idleCommitMs: 60000, deviceCopies: true },
        }),
      ),
    )
    const mac = new FakeMac({
      ...defaultMacSettings(),
      connected: true,
      account: 'morgan@old-domain.test',
    })
    ;(window as { webkit?: unknown }).webkit = {
      messageHandlers: { hotsauceMacSettings: mac, hotsauceSpeechModel: new FakeSpeechModel() },
    }
    renderApp('/settings/dictate')
    await waitFor(() =>
      expect(screen.getByTestId('mac-account')).toHaveTextContent(
        'Connected as morgan@new-domain.test',
      ),
    )
  })

  it('keeps the Mac’s own account email when connected to a different account', async () => {
    server.use(
      http.get('*/api/me', () =>
        HttpResponse.json({
          principal: {
            userId: 'user_morgan',
            email: 'morgan@old-domain.test',
            shownEmail: 'morgan@new-domain.test',
            emails: ['morgan@old-domain.test', 'morgan@new-domain.test'],
            name: 'Morgan',
            handle: 'morgan',
            isAdmin: false,
          },
          spaces: [{ name: 'team', kind: 'team', label: 'Team' }],
          settings: { idleCommitMs: 60000, deviceCopies: true },
        }),
      ),
    )
    const mac = new FakeMac({
      ...defaultMacSettings(),
      connected: true,
      account: 'other@elsewhere.test',
    })
    ;(window as { webkit?: unknown }).webkit = {
      messageHandlers: { hotsauceMacSettings: mac, hotsauceSpeechModel: new FakeSpeechModel() },
    }
    renderApp('/settings/dictate')
    await waitFor(() =>
      expect(screen.getByTestId('mac-account')).toHaveTextContent(
        'Connected as other@elsewhere.test',
      ),
    )
  })

  it('changes Mac dictation settings, clears history, and disconnects', async () => {
    const mac = new FakeMac()
    mac.refuse.add('historyDays')
    showDictate(mac)
    await screen.findByLabelText('Dictation shortcut')
    await userEvent.selectOptions(screen.getByLabelText('Dictation shortcut'), 'rightCommand')
    expect(screen.getByLabelText('Dictation shortcut')).toHaveValue('rightCommand')
    await userEvent.selectOptions(screen.getByLabelText('Keep history for'), '7')
    expect(screen.getByLabelText('Keep history for')).toHaveValue('30')
    await userEvent.click(screen.getByRole('button', { name: 'Clear history…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect this Mac' }))
    expect(screen.getByTestId('mac-account')).toHaveTextContent('Not connected')
    expect(screen.queryByRole('button', { name: 'Disconnect this Mac' })).toBeNull()
    expect(mac.requests).toContainEqual({ type: 'action', action: 'clearHistory' })
  })

  it('lists microphones, warns when unplugged, picks a mouse button, and handles legacy keepMicReady', async () => {
    const mac = new FakeMac({
      ...defaultMacSettings(),
      microphoneChoice: 'gone',
      microphonePriority: ['gone'],
      keepMicReady: true,
    })
    showDictate(mac)
    await screen.findByTestId('mac-microphone-priority')
    expect(screen.getByText(/None of your preferred microphones are connected/)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByTestId('mac-microphone'), 'usb-yeti')
    expect(mac.requests).toContainEqual({
      type: 'set',
      key: 'microphonePriority',
      value: ['gone', 'usb-yeti'],
    })
    await userEvent.selectOptions(screen.getByLabelText('Dictate with a mouse button'), 'forward')
    expect(mac.requests).toContainEqual({ type: 'set', key: 'mouseButton', value: 'forward' })
    const keep = screen.getByTestId('mac-keepMicReady')
    expect(keep).toBeChecked()
    await userEvent.click(keep)
    await waitFor(() => expect(screen.queryByTestId('mac-keepMicReady')).toBeNull())
  })

  it('lights each dictation test step as the Mac reports it', async () => {
    showDictate(new FakeMac())
    await screen.findByTestId('mac-dictation-test')
    await act(async () => {})
    const tell = (detail: object) =>
      act(() => {
        window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail }))
      })
    const test = screen.getByTestId('mac-dictation-test')
    tell({ stage: 'pressed' })
    tell({ stage: 'listening', mic: 'Logitech BRIO', ms: 250 })
    tell({ stage: 'released' })
    tell({ stage: 'text', ms: 330 })
    expect(within(test).getByText('Key seen')).toBeInTheDocument()
    expect(
      within(test).getByText('Logitech BRIO heard you 250 ms after the press'),
    ).toBeInTheDocument()
    expect(within(test).getByText('Words in 330 ms after you let go')).toBeInTheDocument()
  })

  it('downloads and removes the offline speech model inside Models', async () => {
    const user = userEvent.setup()
    const model = new FakeSpeechModel()
    showDictate(new FakeMac(), model)
    const row = await screen.findByTestId('offline-speech-model')
    await user.click(within(row).getByRole('button', { name: 'Download (530 MB)' }))
    expect(await within(row).findByTestId('offline-model-progress')).toBeInTheDocument()
    model.state = { ...model.state, state: 'installed', received: model.state.total }
    expect(
      await within(row).findByTestId('offline-model-ready', {}, { timeout: 3000 }),
    ).toHaveTextContent('On this Mac. Offline dictations use it.')
    await user.click(within(row).getByRole('button', { name: 'Remove' }))
    expect(
      await within(row).findByRole('button', { name: 'Download (530 MB)' }),
    ).toBeInTheDocument()
  })

  it('has every heading listed in searchIndex for /settings/dictate in Mac app', async () => {
    showDictate(new FakeMac(), new FakeSpeechModel())
    await screen.findByTestId('offline-speech-model')
    await screen.findByTestId('dictate-shortcuts')
    await screen.findByLabelText('Dictation shortcut')
    const page = screen.getByTestId('settings-dictate')
    const labels = [...page.querySelectorAll('h2, h3, legend, .font-medium')].map((el) =>
      el.textContent?.trim(),
    )
    for (const entry of SETTINGS_INDEX.filter((e) => e.to === '/settings/dictate')) {
      expect(labels, entry.title).toContain(entry.title)
    }
  })
})

describe('Settings → Tools → Meetings', () => {
  const showMeetings = (bridge: FakeMac | null) =>
    render(
      <MemoryRouter>
        <MeetingsSettingsPage bridge={bridge} />
      </MemoryRouter>,
    )

  it('outside the Mac app, shows Calendars, Mac app note, and Chrome extension', async () => {
    showMeetings(null)
    await screen.findByText('Calendars')
    expect(screen.getByTestId('settings-meetings-mac-note')).toHaveTextContent('Mac app')
    expect(screen.getByTestId('settings-meetings-extension')).toHaveAttribute(
      'href',
      '/meetings/extension',
    )
  })

  it('says when notifications are off but reminders want them, and hides call notes on older macOS', async () => {
    const off = { ...defaultMacSettings().permissions, notifications: 'off' as const }
    const mac = new FakeMac({ ...defaultMacSettings(), permissions: off })
    const { unmount } = showMeetings(mac)
    await screen.findByTestId('mac-meetingReminders')
    const noticeRow = screen.getByTestId('mac-notifications-off')
    expect(noticeRow).toBeInTheDocument()
    expect(noticeRow).toHaveTextContent('call-end alerts')
    expect(noticeRow).not.toHaveTextContent('can’t show')
    await userEvent.click(screen.getByTestId('mac-meetingReminders'))
    await userEvent.click(screen.getByTestId('mac-offerCallNotes'))
    expect(screen.queryByTestId('mac-notifications-off')).toBeNull()
    unmount()

    showMeetings(new FakeMac({ ...defaultMacSettings(), callNotesSupported: false }))
    await screen.findByTestId('mac-meetingReminders')
    expect(screen.queryByTestId('mac-offerCallNotes')).toBeNull()
  })

  it('has every heading listed in searchIndex for /settings/meetings in Mac app', async () => {
    showMeetings(new FakeMac())
    await screen.findByTestId('mac-meetingReminders')
    const page = screen.getByTestId('settings-meetings')
    const labels = [...page.querySelectorAll('h2, h3, .font-medium')].map((el) =>
      el.textContent?.trim(),
    )
    for (const entry of SETTINGS_INDEX.filter((e) => e.to === '/settings/meetings')) {
      expect(labels, entry.title).toContain(entry.title)
    }
  })
})

describe('Settings → Tools → Screenshots', () => {
  const showShots = (bridge: FakeMac | null) =>
    render(
      <MemoryRouter>
        <ScreenshotsSettingsPage bridge={bridge} />
      </MemoryRouter>,
    )

  it('outside the Mac app, explains Screenshots live in the Mac app', () => {
    showShots(null)
    const note = screen.getByTestId('settings-screenshots-absent')
    expect(note).toHaveTextContent('Mac app')
    expect(within(note).getByRole('link', { name: 'Get the Mac app' })).toHaveAttribute(
      'href',
      '/settings/apps#mac-app',
    )
  })

  it('prompts to update when an older Mac app does not report screenshots settings', async () => {
    const { screenshots: _, ...older } = defaultMacSettings()
    showShots(new FakeMac(older as never))
    const link = await screen.findByRole('link', { name: 'Check for updates' })
    expect(link).toHaveAttribute('href', '/settings/updates')
  })

  it('shows shortcut, folder, and toggles inside the Mac app and records/refuses chords', async () => {
    const mac = new FakeMac()
    showShots(mac)
    const button = await screen.findByTestId('mac-screenshot-shortcut')
    expect(button).toHaveTextContent('⌥⇧4')
    expect(screen.getByTestId('mac-screenshot-folder')).toHaveTextContent(
      '~/Pictures/Hotsauce Screenshots',
    )
    expect(screen.getByTestId('mac-screenshotCopy')).toBeChecked()
    expect(screen.getByTestId('mac-screenshotSave')).toBeChecked()
    expect(screen.getByTestId('mac-screenshotPreview')).toBeChecked()

    await userEvent.click(button)
    fireEvent.keyDown(button, { code: 'KeyC', key: 'c', metaKey: true })
    expect(screen.getByTestId('mac-screenshot-shortcut-problem')).toHaveTextContent('⌘C')

    fireEvent.keyDown(button, { code: 'KeyS', key: 's', ctrlKey: true, altKey: true })
    expect(await screen.findByText('⌃⌥S')).toBeInTheDocument()
    expect(mac.requests).toContainEqual({ type: 'set', key: 'screenshotShortcut', value: '⌃⌥S' })

    await userEvent.click(screen.getByTestId('mac-action-resetScreenshotShortcut'))
    expect(screen.getByTestId('mac-screenshot-shortcut')).toHaveTextContent('⌥⇧4')

    await userEvent.click(screen.getByTestId('mac-action-chooseScreenshotFolder'))
    expect(screen.getByTestId('mac-screenshot-folder')).toHaveTextContent('~/Desktop/Shots')
    await userEvent.click(screen.getByTestId('mac-screenshotPreview'))
    expect(screen.getByTestId('mac-screenshotPreview')).not.toBeChecked()
  })

  it('has every heading listed in searchIndex for /settings/screenshots in Mac app', async () => {
    showShots(new FakeMac())
    await screen.findByTestId('mac-screenshot-shortcut')
    const page = screen.getByTestId('settings-screenshots')
    const labels = [...page.querySelectorAll('h2, h3, .font-medium')].map((el) =>
      el.textContent?.trim(),
    )
    for (const entry of SETTINGS_INDEX.filter((e) => e.to === '/settings/screenshots')) {
      expect(labels, entry.title).toContain(entry.title)
    }
  })
})
