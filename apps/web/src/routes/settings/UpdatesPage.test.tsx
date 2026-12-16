import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../api/updates'
import { server } from '../../test/mockServer'
import { serveOrg } from '../../test/orgSettings'
import { renderApp } from '../../test/renderApp'
import { forgetUnapplied } from '../OrgSettingsRoute'
import { resetUpdatesStore } from './updatesStore'

const serverUpdateOut: UpdateStatus = {
  current: '0.8.0',
  latest: {
    version: '0.9.0',
    notes: '- Faster search',
    url: 'https://github.com/hotsauce-suite/hotsauce/releases/tag/v0.9.0',
    publishedAt: '2026-12-15T00:00:00Z',
  },
  updateAvailable: true,
  checkedAt: '2026-12-15T00:00:00Z',
  checkError: null,
  mode: 'fly',
  auto: true,
  updating: null,
  failed: null,
  flyApp: 'acme-office',
}

beforeEach(() => {
  forgetUnapplied()
  resetUpdatesStore()
})

afterEach(() => {
  delete (window as { webkit?: unknown }).webkit
  delete (window as { hotsauceMacApp?: unknown }).hotsauceMacApp
})

describe('Settings lower-left version & Updates page', () => {
  it('opens /settings/updates from the lower-left version block and checks for updates', async () => {
    serveOrg({ admin: false })
    const user = userEvent.setup()
    const { router } = renderApp('/settings')
    const strip = await screen.findByTestId('settings-help')
    expect(within(strip).getByTestId('settings-version')).toHaveTextContent('version 0.8.0')

    await user.click(within(strip).getByTestId('settings-updates-link'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/updates'))
    expect(await screen.findByTestId('settings-updates')).toBeInTheDocument()
    expect(screen.getByTestId('updates-server-member')).toHaveTextContent('Version 0.8.0')

    await user.click(screen.getByTestId('updates-check-all'))
    expect(await screen.findByTestId('updates-check-status')).toHaveTextContent('Up to date')
  })

  it('shows a server update badge in the lower-left for admins and full server controls on Updates', async () => {
    serveOrg({ admin: true })
    server.use(
      http.get('*/api/admin/org/updates', () => HttpResponse.json(serverUpdateOut)),
      http.post('*/api/admin/org/updates/check', () => HttpResponse.json(serverUpdateOut)),
    )
    const user = userEvent.setup()
    renderApp('/settings')
    const badge = await screen.findByTestId('settings-server-update-badge')
    expect(badge).toHaveTextContent('Update')

    await user.click(screen.getByTestId('settings-updates-link'))
    const card = await screen.findByTestId('update-available')
    expect(card).toHaveTextContent('Version 0.9.0 is out')
    expect(card).toHaveTextContent('Faster search')
  })

  it('shows Mac app version, ready badge, and Restart to update in lower-left and on Updates', async () => {
    serveOrg({ admin: false })
    const postMessage = vi.fn(async (req: string) =>
      req === 'install'
        ? { state: 'ready', version: '0.9.0' }
        : { state: 'ready', version: '0.9.0' },
    )
    ;(window as { hotsauceMacApp?: unknown }).hotsauceMacApp = { version: '0.8.0', build: '190' }
    ;(window as { webkit?: unknown }).webkit = {
      messageHandlers: {
        hearthNotifications: { postMessage: vi.fn(async () => 'on') },
        hotsauceMacUpdate: { postMessage },
      },
    }
    server.use(
      http.get('*/downloads/mac-app.json', () =>
        HttpResponse.json({ version: '0.9.0', build: '195', reportsVersion: true }),
      ),
    )

    const user = userEvent.setup()
    renderApp('/settings')
    expect(await screen.findByTestId('settings-mac-version')).toHaveTextContent('0.8.0 (build 190)')
    expect(await screen.findByTestId('settings-mac-update-badge')).toHaveTextContent('Ready')
    const restart = await screen.findByTestId('settings-mac-restart')
    expect(restart).toHaveTextContent('Restart to update')

    await user.click(screen.getByTestId('settings-updates-link'))
    expect(await screen.findByTestId('updates-mac-status')).toHaveTextContent(
      'Version 0.9.0 is downloaded and ready.',
    )
    await user.click(screen.getByTestId('updates-mac-restart'))
    expect(postMessage).toHaveBeenCalledWith('install')
  })

  it('reports a server check error instead of Up to date when admin check fails', async () => {
    serveOrg({ admin: true })
    server.use(
      http.get('*/api/admin/org/updates', () =>
        HttpResponse.json({
          ...serverUpdateOut,
          updateAvailable: false,
          latest: null,
          checkError: 'GitHub API answered 503',
        }),
      ),
      http.post('*/api/admin/org/updates/check', () =>
        HttpResponse.json({
          ...serverUpdateOut,
          updateAvailable: false,
          latest: null,
          checkError: 'GitHub API answered 503',
        }),
      ),
    )
    const user = userEvent.setup()
    renderApp('/settings')
    await user.click(await screen.findByTestId('settings-check-updates'))
    expect(await screen.findByTestId('settings-update-status')).toHaveTextContent(
      'Couldn’t check for server updates',
    )
  })

  it('polls Mac self-update state after Check for updates starts a download', async () => {
    serveOrg({ admin: false })
    let state: 'none' | 'downloading' | 'ready' = 'none'
    const postMessage = vi.fn(async (req: string) => {
      if (req === 'check') {
        state = 'downloading'
        return { state, version: '0.9.0' }
      }
      if (state === 'downloading') state = 'ready'
      return { state, version: state === 'none' ? null : '0.9.0' }
    })
    ;(window as { hotsauceMacApp?: unknown }).hotsauceMacApp = { version: '0.8.0', build: '190' }
    ;(window as { webkit?: unknown }).webkit = {
      messageHandlers: {
        hearthNotifications: { postMessage: vi.fn(async () => 'on') },
        hotsauceMacUpdate: { postMessage },
      },
    }
    server.use(
      http.get('*/downloads/mac-app.json', () =>
        HttpResponse.json({ version: '0.8.0', build: '190', reportsVersion: true }),
      ),
    )

    const user = userEvent.setup()
    renderApp('/settings')
    await user.click(await screen.findByTestId('settings-check-updates'))
    expect(await screen.findByTestId('settings-mac-update-badge')).toHaveTextContent('Saving…')
    expect(await screen.findByTestId('settings-mac-restart', {}, { timeout: 6_000 })).toBeVisible()
  })
})
