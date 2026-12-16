import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { defaultMacSettings, FakeMac, FakeSpeechModel } from '../../test/fakeMac'
import { SETTINGS_INDEX, searchSettings } from './searchIndex'
import ThisMacPage from './ThisMacPage'

// docs/PLAN-one-settings.md R1–R8, against a stand-in for the Mac app's bridge.

const show = (
  bridge: FakeMac | null,
  speechModel: FakeSpeechModel | null = bridge ? new FakeSpeechModel() : null,
) =>
  render(
    <MemoryRouter>
      <ThisMacPage bridge={bridge} speechModel={speechModel} />
    </MemoryRouter>,
  )

const ready = async () => {
  const page = await screen.findByTestId('settings-mac')
  await within(page).findByText('Dictation')
  return page
}

describe('Settings → This Mac', () => {
  it('outside the Mac app, points to the Mac app instead (R1)', () => {
    show(null)
    expect(screen.getByTestId('settings-mac-absent')).toHaveTextContent('Mac app')
    expect(screen.getByRole('link', { name: 'get the Mac app' })).toHaveAttribute(
      'href',
      '/settings/apps',
    )
  })

  it('shows what the Mac reports (R2–R8)', async () => {
    const mac = new FakeMac({
      ...defaultMacSettings(),
      hotkey: 'fn',
      mode: 'literal',
      historyDays: 90,
    })
    show(mac)
    await ready()
    expect(screen.getByLabelText('Dictation shortcut')).toHaveValue('fn')
    expect(screen.getByLabelText('Mode')).toHaveValue('literal')
    expect(screen.getByText('Literal types exactly what you said.')).toBeInTheDocument()
    expect(screen.getByLabelText('Keep history for')).toHaveValue('90')
    expect(screen.getByTestId('mac-edgeGlow')).toBeChecked()
    expect(screen.getByTestId('mac-account')).toHaveTextContent('Connected as sam@example.com')
    expect(mac.requests[0]).toEqual({ type: 'get' })
  })

  it('changes a setting on the Mac and shows its answer, not the ask (R2, R3, R5, R7)', async () => {
    const mac = new FakeMac()
    mac.refuse.add('historyDays')
    show(mac)
    await ready()
    await userEvent.selectOptions(screen.getByLabelText('Dictation shortcut'), 'rightCommand')
    expect(screen.getByLabelText('Dictation shortcut')).toHaveValue('rightCommand')
    await userEvent.click(screen.getByTestId('mac-openAtLogin'))
    expect(screen.getByTestId('mac-openAtLogin')).not.toBeChecked()
    // The Mac's confirm was cancelled: the page goes back to what the Mac still has.
    await userEvent.selectOptions(screen.getByLabelText('Keep history for'), '7')
    expect(screen.getByLabelText('Keep history for')).toHaveValue('30')
    expect(mac.requests).toContainEqual({ type: 'set', key: 'hotkey', value: 'rightCommand' })
    expect(mac.requests).toContainEqual({ type: 'set', key: 'openAtLogin', value: false })
    expect(mac.requests).toContainEqual({ type: 'set', key: 'historyDays', value: 7 })
  })

  it('asks for a missing permission and runs setup again (R6)', async () => {
    const mac = new FakeMac({
      ...defaultMacSettings(),
      permissions: {
        microphone: false,
        accessibility: true,
        location: true,
        notifications: 'undecided',
      },
    })
    show(mac)
    await ready()
    const mic = screen.getByTestId('mac-permission-microphone')
    expect(mic).toHaveAttribute('data-granted', 'false')
    await userEvent.click(within(mic).getByRole('button', { name: 'Allow Microphone' }))
    expect(screen.getByTestId('mac-permission-microphone')).toHaveTextContent('Allowed')
    expect(
      within(screen.getByTestId('mac-permission-accessibility')).queryByRole('button'),
    ).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Run setup again' }))
    expect(mac.requests).toContainEqual({ type: 'action', action: 'allowMicrophone' })
    expect(mac.requests).toContainEqual({ type: 'action', action: 'runSetup' })
  })

  it('says when notifications are off but reminders want them (R4)', async () => {
    const off = { ...defaultMacSettings().permissions, notifications: 'off' as const }
    const mac = new FakeMac({ ...defaultMacSettings(), permissions: off })
    show(mac)
    await ready()
    expect(screen.getByTestId('mac-notifications-off')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('mac-meetingReminders'))
    await userEvent.click(screen.getByTestId('mac-offerCallNotes'))
    expect(screen.queryByTestId('mac-notifications-off')).toBeNull()
  })

  it('disconnects this Mac, and clears history through the Mac (R7, R8)', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    await userEvent.click(screen.getByRole('button', { name: 'Clear history…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect this Mac' }))
    expect(screen.getByTestId('mac-account')).toHaveTextContent('Not connected')
    expect(screen.queryByRole('button', { name: 'Disconnect this Mac' })).toBeNull()
    expect(mac.requests).toContainEqual({ type: 'action', action: 'clearHistory' })
  })

  it('reads again when the window comes back to the front (R2)', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    mac.settings = {
      ...mac.settings,
      permissions: { ...mac.settings.permissions, location: false },
    }
    await act(async () => {
      fireEvent.focus(window)
    })
    expect(await screen.findByTestId('mac-permission-location')).toHaveAttribute(
      'data-granted',
      'false',
    )
  })

  it('says so when the app doesn’t answer', async () => {
    const mac = new FakeMac()
    mac.silent = true
    show(mac)
    expect(await screen.findByText(/didn’t answer/)).toBeInTheDocument()
  })
})

describe('Settings → This Mac on macOS before 14.2', () => {
  it('has no call-notes offer, as the app had none', async () => {
    show(new FakeMac({ ...defaultMacSettings(), callNotesSupported: false }))
    await ready()
    expect(screen.queryByTestId('mac-offerCallNotes')).toBeNull()
    expect(screen.getByTestId('mac-meetingReminders')).toBeInTheDocument()
  })
})

describe('Settings search covers This Mac (R13)', () => {
  it('has every setting the search lists for it, by its heading or label', async () => {
    show(new FakeMac())
    await ready()
    // The send key and sounds are the member's, loaded from the server after the Mac answers.
    await screen.findByText('Send key')
    await screen.findByText('Offline speech on this Mac')
    const page = screen.getByTestId('settings-mac')
    const labels = [...page.querySelectorAll('h2, .font-medium')].map((el) =>
      el.textContent?.trim(),
    )
    for (const entry of SETTINGS_INDEX.filter((e) => e.macOnly))
      expect(labels, entry.title).toContain(entry.title)
  })

  it('finds them inside the Mac app only', () => {
    const found = (query: string, mac: boolean) =>
      searchSettings(query, { admin: false, mac }).map((e) => e.id)
    expect(found('microphone', true)).toContain('mac-permissions')
    expect(found('microphone', false)).not.toContain('mac-permissions')
    expect(found('offline transcription model', true)).toContain('mac-offline-speech')
    expect(found('offline transcription model', false)).not.toContain('mac-offline-speech')
  })
})

describe('Microphone for dictation (R14)', () => {
  it('lists the Mac’s microphones and sends the choice, or the default', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    const picker = screen.getByLabelText('Microphone for dictation')
    expect(picker).toHaveValue('')
    expect(
      within(picker)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Mac’s default', 'MacBook Pro Microphone', 'Yeti Stereo Microphone'])
    await userEvent.selectOptions(picker, 'usb-yeti')
    expect(picker).toHaveValue('usb-yeti')
    await userEvent.selectOptions(picker, '')
    expect(mac.requests).toContainEqual({ type: 'set', key: 'microphone', value: 'usb-yeti' })
    expect(mac.requests).toContainEqual({ type: 'set', key: 'microphone', value: null })
  })

  it('says when the picked one is unplugged', async () => {
    show(new FakeMac({ ...defaultMacSettings(), microphoneChoice: 'gone' }))
    await ready()
    expect(screen.getByLabelText('Microphone for dictation')).toHaveValue('gone')
    expect(screen.getByText(/isn’t connected/)).toBeInTheDocument()
  })
})

describe('Test dictation key (docs/PLAN-fast-shortcut.md R7)', () => {
  const tell = (detail: object) =>
    act(() => {
      window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail }))
    })

  it('lights each step as the Mac app reports it', async () => {
    show(new FakeMac())
    await ready()
    const test = screen.getByTestId('mac-dictation-test')
    expect(within(test).getByText('Waiting for you to hold Right Option (⌥)')).toBeInTheDocument()
    expect(within(test).getByLabelText('Dictate here to test')).toBeInTheDocument()
    tell({ stage: 'pressed' })
    tell({ stage: 'listening', mic: 'Logitech BRIO', ms: 250 })
    tell({ stage: 'released' })
    tell({ stage: 'text', ms: 330 })
    expect(within(test).getByText('Key seen')).toBeInTheDocument()
    expect(
      within(test).getByText('Logitech BRIO heard you 250 ms after the press'),
    ).toBeInTheDocument()
    expect(within(test).getByText('Words in 330 ms after you let go')).toBeInTheDocument()
    expect(screen.queryByTestId('mac-dictation-test-slow')).toBeNull()
  })

  it('says where it stopped, and when the mic is slow', async () => {
    show(new FakeMac())
    await ready()
    tell({ stage: 'pressed' })
    tell({ stage: 'listening', mic: 'BoseQCBox', ms: 3100 })
    tell({ stage: 'failed', message: 'No sound came from the microphone' })
    expect(screen.getByTestId('mac-dictation-test-slow')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('No sound came from the microphone')
  })
})

describe('while the Mac answers', () => {
  it('keeps the control in use focused and takes one change at a time', async () => {
    const mac = new FakeMac()
    let release = () => {}
    const slow = Object.assign(Object.create(mac), {
      postMessage: async (request: Parameters<FakeMac['postMessage']>[0]) => {
        if (request.type === 'set') await new Promise<void>((done) => (release = done))
        return mac.postMessage(request)
      },
    })
    show(slow)
    await ready()
    const glow = screen.getByTestId('mac-edgeGlow')
    glow.focus()
    await userEvent.click(glow)
    expect(glow).not.toBeDisabled()
    expect(glow).toHaveAttribute('aria-disabled', 'true')
    expect(glow).toHaveFocus()
    await userEvent.click(screen.getByTestId('mac-openAtLogin'))
    await act(async () => release())
    expect(mac.requests.filter((r) => r.type === 'set')).toEqual([
      { type: 'set', key: 'edgeGlow', value: false },
    ])
  })
})

describe('Screenshots (docs/PLAN-screenshots.md R15)', () => {
  it('shows the shortcut, the folder and what happens after a capture', async () => {
    show(new FakeMac())
    await ready()
    expect(screen.getByTestId('mac-screenshot-shortcut')).toHaveTextContent('⌥⇧4')
    expect(screen.getByTestId('mac-screenshot-folder')).toHaveTextContent(
      '~/Pictures/Hotsauce Screenshots',
    )
    expect(screen.getByTestId('mac-screenshotCopy')).toBeChecked()
    expect(screen.getByTestId('mac-screenshotSave')).toBeChecked()
    expect(screen.getByTestId('mac-screenshotPreview')).toBeChecked()
    // At the default there is nothing to reset.
    expect(screen.queryByTestId('mac-action-resetScreenshotShortcut')).toBeNull()
  })

  it('is left out for a Mac app that predates it, and the rest of the page works', async () => {
    const { screenshots: _, ...older } = defaultMacSettings()
    show(new FakeMac(older as never))
    await ready()
    expect(screen.queryByTestId('mac-screenshot-shortcut')).toBeNull()
    expect(screen.getByLabelText('Dictation shortcut')).toHaveValue('rightOption')
  })

  it('records a new shortcut by pressing it, and can reset it', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    const button = screen.getByTestId('mac-screenshot-shortcut')
    await userEvent.click(button)
    expect(button).toHaveTextContent('Press keys…')
    // Modifiers alone wait for a key.
    fireEvent.keyDown(button, { code: 'ControlLeft', key: 'Control', ctrlKey: true })
    expect(mac.requests).not.toContainEqual(expect.objectContaining({ key: 'screenshotShortcut' }))
    fireEvent.keyDown(button, { code: 'KeyS', key: 's', ctrlKey: true, altKey: true })
    expect(await screen.findByText('⌃⌥S')).toBeInTheDocument()
    expect(mac.requests).toContainEqual({ type: 'set', key: 'screenshotShortcut', value: '⌃⌥S' })
    await userEvent.click(screen.getByTestId('mac-action-resetScreenshotShortcut'))
    expect(screen.getByTestId('mac-screenshot-shortcut')).toHaveTextContent('⌥⇧4')
  })

  it('refuses a chord that would get in the way, without asking the Mac', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    const button = screen.getByTestId('mac-screenshot-shortcut')
    await userEvent.click(button)
    fireEvent.keyDown(button, { code: 'KeyC', key: 'c', metaKey: true })
    expect(screen.getByTestId('mac-screenshot-shortcut-problem')).toHaveTextContent('⌘C')
    fireEvent.keyDown(button, { code: 'Digit4', key: '4' })
    expect(screen.getByTestId('mac-screenshot-shortcut-problem')).toHaveTextContent('Add ⌘, ⌥ or ⌃')
    expect(mac.requests).not.toContainEqual(expect.objectContaining({ key: 'screenshotShortcut' }))
    // Esc stops recording and keeps the old one.
    fireEvent.keyDown(button, { code: 'Escape', key: 'Escape' })
    expect(button).toHaveTextContent('⌥⇧4')
    // Tab on its own leaves rather than being taken as the key.
    await userEvent.click(button)
    fireEvent.keyDown(button, { code: 'Tab', key: 'Tab' })
    expect(button).toHaveTextContent('⌥⇧4')
    expect(screen.queryByText('Press keys…')).toBeNull()
  })

  it('says so when the Mac keeps its old shortcut', async () => {
    const mac = new FakeMac()
    mac.refuse.add('screenshotShortcut')
    show(mac)
    await ready()
    const button = screen.getByTestId('mac-screenshot-shortcut')
    await userEvent.click(button)
    fireEvent.keyDown(button, { code: 'KeyX', key: 'x', ctrlKey: true, shiftKey: true })
    expect(await screen.findByTestId('mac-screenshot-shortcut-problem')).toHaveTextContent(
      'still ⌥⇧4',
    )
  })

  it('chooses a folder on the Mac and switches what happens after a capture', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    await userEvent.click(screen.getByTestId('mac-action-chooseScreenshotFolder'))
    expect(screen.getByTestId('mac-screenshot-folder')).toHaveTextContent('~/Desktop/Shots')
    await userEvent.click(screen.getByTestId('mac-action-showScreenshotFolder'))
    expect(mac.requests).toContainEqual({ type: 'action', action: 'showScreenshotFolder' })
    await userEvent.click(screen.getByTestId('mac-screenshotPreview'))
    expect(screen.getByTestId('mac-screenshotPreview')).not.toBeChecked()
    expect(mac.requests).toContainEqual({ type: 'set', key: 'screenshotPreview', value: false })
    await act(async () => {})
  })
})

describe('Keep the mic ready (retired idle Bluetooth hold)', () => {
  it('is hidden on updated Mac builds (keepMicReady: null) and when off', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    expect(screen.queryByTestId('mac-keepMicReady')).toBeNull()
  })

  it('lets a user on an older Mac build turn off an active hold', async () => {
    const mac = new FakeMac({ ...defaultMacSettings(), keepMicReady: true })
    show(mac)
    await ready()
    const keep = screen.getByTestId('mac-keepMicReady')
    expect(keep).toBeChecked()
    await userEvent.click(keep)
    expect(mac.requests).toContainEqual({ type: 'set', key: 'keepMicReady', value: false })
    await waitFor(() => expect(screen.queryByTestId('mac-keepMicReady')).toBeNull())
  })
})

describe('Show the Needs you count (docs/PLAN-needs-you.md R8)', () => {
  it('turns the Dock and menu bar count off on the Mac', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    const count = screen.getByTestId('mac-needsYouCount')
    expect(count).toBeChecked()
    await userEvent.click(count)
    expect(mac.requests).toContainEqual({ type: 'set', key: 'needsYouCount', value: false })
    await waitFor(() => expect(screen.getByTestId('mac-needsYouCount')).not.toBeChecked())
  })

  it('is left out for an app that predates it', async () => {
    const mac = new FakeMac({ ...defaultMacSettings(), needsYouCount: null })
    show(mac)
    await ready()
    expect(screen.queryByTestId('mac-needsYouCount')).toBeNull()
  })
})

describe('Dictate with a mouse button (docs/PLAN-dictate-polish.md R15)', () => {
  it('picks a side button on the Mac', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    const pick = screen.getByLabelText('Dictate with a mouse button')
    expect(pick).toHaveValue('off')
    await userEvent.selectOptions(pick, 'forward')
    expect(mac.requests).toContainEqual({ type: 'set', key: 'mouseButton', value: 'forward' })
    await waitFor(() =>
      expect(screen.getByLabelText('Dictate with a mouse button')).toHaveValue('forward'),
    )
  })
})

describe('Offline speech on this Mac', () => {
  it('downloads, shows progress, finishes, removes, and links to Dictate → Models', async () => {
    const user = userEvent.setup()
    const model = new FakeSpeechModel()
    show(new FakeMac(), model)
    await ready()
    const row = await screen.findByTestId('offline-speech-model')
    expect(within(row).getByRole('link', { name: 'Dictate → Models' })).toHaveAttribute(
      'href',
      '/dictate/mac#models',
    )
    await user.click(within(row).getByRole('button', { name: 'Download (530 MB)' }))
    expect(await within(row).findByTestId('offline-model-progress')).toBeInTheDocument()
    expect(row).toHaveTextContent('25% of 530 MB')
    model.state = { ...model.state, state: 'installed', received: model.state.total }
    expect(
      await within(row).findByTestId('offline-model-ready', {}, { timeout: 3000 }),
    ).toHaveTextContent('On this Mac. Offline dictations use it.')
    await user.click(within(row).getByRole('button', { name: 'Remove' }))
    expect(
      await within(row).findByRole('button', { name: 'Download (530 MB)' }),
    ).toBeInTheDocument()
  })

  it('refreshes model state when the window comes back to the front', async () => {
    const model = new FakeSpeechModel()
    show(new FakeMac(), model)
    await ready()
    const row = await screen.findByTestId('offline-speech-model')
    expect(within(row).getByRole('button', { name: 'Download (530 MB)' })).toBeInTheDocument()
    model.state = { ...model.state, state: 'installed', received: model.state.total }
    await act(async () => {
      fireEvent.focus(window)
    })
    expect(await within(row).findByTestId('offline-model-ready')).toBeInTheDocument()
  })

  it('is left out for a Mac app that predates the offline model bridge', async () => {
    show(new FakeMac(), null)
    await ready()
    expect(screen.queryByTestId('offline-speech-model')).toBeNull()
    expect(screen.getByLabelText('Dictation shortcut')).toHaveValue('rightOption')
  })
})
