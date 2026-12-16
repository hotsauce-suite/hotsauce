import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { defaultMacSettings, FakeMac } from '../../test/fakeMac'
import { SETTINGS_INDEX, searchSettings } from './searchIndex'
import ThisMacPage from './ThisMacPage'

// docs/PLAN-one-settings.md: This Mac now holds Mac app behavior and macOS permissions.
// Tool-specific Mac settings live on Tools → Dictate, Meetings and Screenshots (ToolsPages.test.tsx).

const show = (bridge: FakeMac | null) =>
  render(
    <MemoryRouter>
      <ThisMacPage bridge={bridge} />
    </MemoryRouter>,
  )

const ready = async () => {
  const page = await screen.findByTestId('settings-mac')
  await within(page).findByText('Permissions')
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

  it('shows App and Permissions settings and links to Tools pages', async () => {
    const mac = new FakeMac()
    show(mac)
    await ready()
    expect(screen.getByTestId('mac-openAtLogin')).toBeChecked()
    expect(screen.getByTestId('mac-showInMenuBar')).toBeChecked()
    expect(screen.getByRole('link', { name: 'Dictate' })).toHaveAttribute(
      'href',
      '/settings/dictate',
    )
    expect(screen.getByRole('link', { name: 'Meetings' })).toHaveAttribute(
      'href',
      '/settings/meetings',
    )
    expect(screen.getByRole('link', { name: 'Screenshots' })).toHaveAttribute(
      'href',
      '/settings/screenshots',
    )
    expect(mac.requests[0]).toEqual({ type: 'get' })
  })

  it('changes a setting on the Mac and shows its answer, not the ask', async () => {
    const mac = new FakeMac()
    mac.refuse.add('showInMenuBar')
    show(mac)
    await ready()
    await userEvent.click(screen.getByTestId('mac-openAtLogin'))
    expect(screen.getByTestId('mac-openAtLogin')).not.toBeChecked()
    await userEvent.click(screen.getByTestId('mac-showInMenuBar'))
    expect(screen.getByTestId('mac-showInMenuBar')).toBeChecked()
    expect(mac.requests).toContainEqual({ type: 'set', key: 'openAtLogin', value: false })
    expect(mac.requests).toContainEqual({ type: 'set', key: 'showInMenuBar', value: false })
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
    const login = screen.getByTestId('mac-openAtLogin')
    login.focus()
    await userEvent.click(login)
    expect(login).not.toBeDisabled()
    expect(login).toHaveAttribute('aria-disabled', 'true')
    expect(login).toHaveFocus()
    await userEvent.click(screen.getByTestId('mac-showInMenuBar'))
    await act(async () => release())
    expect(mac.requests.filter((r) => r.type === 'set')).toEqual([
      { type: 'set', key: 'openAtLogin', value: false },
    ])
  })
})

describe('Settings search covers This Mac (R13)', () => {
  it('has every setting the search lists for /settings/mac, by its heading or label', async () => {
    show(new FakeMac())
    await ready()
    const page = screen.getByTestId('settings-mac')
    const labels = [...page.querySelectorAll('h2, .font-medium')].map((el) =>
      el.textContent?.trim(),
    )
    for (const entry of SETTINGS_INDEX.filter((e) => e.to === '/settings/mac'))
      expect(labels, entry.title).toContain(entry.title)
  })

  it('finds Mac-only sections inside the Mac app only', () => {
    const found = (query: string, mac: boolean) =>
      searchSettings(query, { admin: false, mac }).map((e) => e.id)
    expect(found('microphone', true)).toContain('mac-permissions')
    expect(found('microphone', false)).not.toContain('mac-permissions')
    expect(found('offline transcription model', true)).toContain('mac-offline-speech')
    expect(found('offline transcription model', false)).not.toContain('mac-offline-speech')
  })
})
