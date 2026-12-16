import { screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { settingsRowPad } from '../../components/SettingsCard'
import { FakeMac, FakeSpeechModel } from '../../test/fakeMac'
import { serveOrg } from '../../test/orgSettings'
import { renderApp } from '../../test/renderApp'
import { forgetUnapplied } from '../OrgSettingsRoute'
import { resetUpdatesStore } from './updatesStore'

// docs/PLAN-settings-padding.md R1: every setting on every Settings page sits in a padded card,
// never straight on the page or flush against a card's edge.

beforeEach(() => {
  forgetUnapplied()
  resetUpdatesStore()
})
afterEach(() => {
  delete (window as { webkit?: unknown }).webkit
})

/** The page's own controls, each with the card it's in (null: none). */
function loose(): string[] {
  const content = screen.getByTestId('settings-content')
  return [...content.querySelectorAll<HTMLElement>('input, select, textarea')]
    .filter((el) => !el.closest('[data-settings-card]'))
    .map((el) => el.getAttribute('data-testid') ?? el.getAttribute('name') ?? el.outerHTML)
}

/** Every control in a card sits inside one of its padded rows, not against the card's edge. */
function unpadded(): string[] {
  const content = screen.getByTestId('settings-content')
  return [
    ...content.querySelectorAll<HTMLElement>(
      '[data-settings-card] input, [data-settings-card] select, [data-settings-card] textarea',
    ),
  ]
    .filter((el) => {
      // Some box between the control and its card's edge (or the card itself) carries the row padding.
      for (let at: HTMLElement | null = el; at; at = at.parentElement) {
        if (at.classList.contains(settingsRowPad)) return false
        if (at.hasAttribute('data-settings-card')) return true
      }
      return true
    })
    .map((el) => el.getAttribute('data-testid') ?? el.getAttribute('name') ?? el.outerHTML)
}

const PAGES: { path: string; ready: string; admin?: boolean }[] = [
  { path: '/settings', ready: 'single-keys' },
  { path: '/settings/appearance', ready: 'settings-today-sky-sky' },
  { path: '/settings/connections', ready: 'token-name' },
  { path: '/settings/dictate', ready: 'dictate-send-key-space' },
  { path: '/settings/meetings', ready: 'calendar-choice' },
  { path: '/settings/screenshots', ready: 'settings-screenshots-absent' },
  { path: '/settings/breaks', ready: 'breaks-on' },
  { path: '/settings/updates', ready: 'org-updates', admin: true },
  { path: '/settings/organization', ready: 'org-summary', admin: true },
  { path: '/settings/organization/brand', ready: 'brand-preview', admin: true },
  { path: '/settings/organization/people', ready: 'org-link-sharing', admin: true },
  { path: '/settings/organization/ai', ready: 'org-assistant', admin: true },
  { path: '/settings/organization/data', ready: 'org-backups', admin: true },
]

describe('Settings: every setting sits in a padded card (R1)', () => {
  for (const p of PAGES) {
    it(p.path, { timeout: 15_000 }, async () => {
      serveOrg({ admin: p.admin ?? false })
      renderApp(p.path)
      await screen.findAllByTestId(p.ready, {}, { timeout: 5000 })
      await waitFor(() => expect(loose()).toEqual([]))
      expect(unpadded()).toEqual([])
    })
  }

  for (const [path, ready] of [
    ['/settings/mac', 'mac-openAtLogin'],
    ['/settings/dictate', 'mac-hotkey'],
    ['/settings/meetings', 'mac-meetingReminders'],
    ['/settings/screenshots', 'mac-screenshotCopy'],
  ] as const) {
    it(`${path} (Mac app)`, { timeout: 15_000 }, async () => {
      serveOrg({ admin: false })
      const mac = new FakeMac()
      ;(window as { webkit?: unknown }).webkit = {
        messageHandlers: { hotsauceMacSettings: mac, hotsauceSpeechModel: new FakeSpeechModel() },
      }
      renderApp(path)
      await screen.findByTestId(ready, {}, { timeout: 5000 })
      if (path === '/settings/dictate') {
        await screen.findByTestId('dictate-send-key-space', {}, { timeout: 5000 })
        await screen.findByTestId('offline-speech-model', {}, { timeout: 5000 })
      }
      expect(loose()).toEqual([])
      expect(unpadded()).toEqual([])
    })
  }
})
