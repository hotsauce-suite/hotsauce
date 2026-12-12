import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_ICON_KEY, reloadAppIcon } from '../lib/appIcon'
import { renderApp } from '../test/renderApp'

// docs/PLAN-app-icon.md: picking the app icon in Settings → Appearance changes the tab and the Mac Dock.

afterEach(() => {
  localStorage.clear()
  reloadAppIcon()
  delete (window as { webkit?: unknown }).webkit
})

const tabIcon = () =>
  document.head.querySelector('link[rel="icon"][type="image/svg+xml"]')?.getAttribute('href')

describe('Appearance: app icon', () => {
  it('I1, I4: Standard is picked at first; picking Spruce shows it in the tab and keeps it', async () => {
    const user = userEvent.setup()
    renderApp('/settings/appearance')
    const standard = await screen.findByTestId('app-icon-standard')
    expect(standard).toBeChecked()
    await user.click(screen.getByTestId('app-icon-spruce'))
    expect(screen.getByTestId('app-icon-spruce')).toBeChecked()
    expect(localStorage.getItem(APP_ICON_KEY)).toBe('spruce')
    await waitFor(() => expect(tabIcon()).toBe('/icons/spruce/tile.svg'))
    expect(document.head.querySelector('link[rel="manifest"]')?.getAttribute('href')).toBe(
      '/manifest.webmanifest?icon=spruce',
    )
  }, 15_000)

  it('I6, I7: in the Mac app the Dock hears the pick and the card speaks of the Dock', async () => {
    const postMessage = vi.fn()
    ;(window as { webkit?: unknown }).webkit = {
      messageHandlers: { hotsauceAppIcon: { postMessage } },
    }
    const user = userEvent.setup()
    renderApp('/settings/appearance')
    expect(await screen.findByTestId('app-icon-picker')).toHaveTextContent('Dock on this Mac')
    await user.click(screen.getByTestId('app-icon-dark'))
    await waitFor(() => expect(postMessage).toHaveBeenLastCalledWith({ icon: 'dark' }))
  })
})
