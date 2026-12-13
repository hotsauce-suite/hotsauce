import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  APP_ICON_CHOICES,
  APP_ICON_KEY,
  applyAppIcon,
  iconFiles,
  isAppIconLook,
  lookFor,
  readAppIcon,
  reloadAppIcon,
  writeAppIcon,
} from './appIcon'

// docs/PLAN-app-icon.md

const day = fc.date({ min: new Date(2000, 0, 1), max: new Date(2099, 11, 31), noInvalidDate: true })

function seasonOf(month: number): string {
  if (month === 11 || month <= 1) return 'winter'
  if (month <= 4) return 'spruce'
  if (month <= 7) return 'warm'
  return 'autumn'
}

describe('app icon', () => {
  afterEach(() => {
    localStorage.clear()
    reloadAppIcon()
    document.head.innerHTML = ''
    delete (window as { webkit?: unknown }).webkit
  })

  it('I1: six choices, Standard first and the default', () => {
    expect(APP_ICON_CHOICES.map((c) => c.value)).toEqual([
      'standard',
      'warm',
      'dark',
      'spruce',
      'plain',
      'seasonal',
    ])
    expect(readAppIcon()).toBe('standard')
  })

  it('I2: the pick is kept on this device; Standard clears it; junk reads as Standard', () => {
    writeAppIcon('spruce')
    expect(localStorage.getItem(APP_ICON_KEY)).toBe('spruce')
    reloadAppIcon()
    expect(readAppIcon()).toBe('spruce')
    writeAppIcon('standard')
    expect(localStorage.getItem(APP_ICON_KEY)).toBeNull()
    localStorage.setItem(APP_ICON_KEY, 'flame')
    reloadAppIcon()
    expect(readAppIcon()).toBe('standard')
  })

  it('I2: tells the page when the pick changes', () => {
    const heard = vi.fn()
    window.addEventListener('hotsauce:app-icon-chosen', heard)
    writeAppIcon('dark')
    window.removeEventListener('hotsauce:app-icon-chosen', heard)
    expect(heard).toHaveBeenCalledOnce()
  })

  it('I3: a fixed pick is its own look whatever the date', () => {
    fc.assert(
      fc.property(
        day,
        fc.constantFrom('standard', 'warm', 'dark', 'spruce', 'plain' as const),
        (d, choice) => {
          expect(lookFor(choice, d, 45)).toBe(choice)
        },
      ),
    )
  })

  it('I3: Seasonal follows the season, six months apart across the equator', () => {
    fc.assert(
      fc.property(day, fc.double({ min: 0.1, max: 89, noNaN: true }), (d, lat) => {
        const m = d.getMonth()
        expect(lookFor('seasonal', d, lat)).toBe(seasonOf(m))
        expect(lookFor('seasonal', d, -lat)).toBe(seasonOf((m + 6) % 12))
        expect(lookFor('seasonal', d, null)).toBe(seasonOf(m))
        expect(isAppIconLook(lookFor('seasonal', d, lat))).toBe(true)
      }),
    )
  })

  it('I4, I5: Standard uses the page’s own files; any other look its folder', () => {
    expect(iconFiles('standard')).toMatchObject({
      tab: '/favicon.svg',
      touch: '/apple-touch-icon.png',
      manifest: '/manifest.webmanifest',
    })
    expect(iconFiles('winter')).toMatchObject({
      tab: '/icons/winter/tile.svg',
      touch: '/icons/winter/apple-touch-icon.png',
      manifest: '/manifest.webmanifest?icon=winter',
    })
  })

  it('I4, I5, I6: points the tab, home-screen and install links at the look and tells the Mac app', () => {
    document.head.innerHTML = `
      <link rel="icon" href="/favicon.ico" sizes="any" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      <link rel="manifest" href="/manifest.webmanifest" />`
    const postMessage = vi.fn()
    ;(window as { webkit?: unknown }).webkit = {
      messageHandlers: { hotsauceAppIcon: { postMessage } },
    }
    applyAppIcon('dark')
    const href = (sel: string) => document.head.querySelector(sel)?.getAttribute('href')
    expect(href('link[rel="icon"][type="image/svg+xml"]')).toBe('/icons/dark/tile.svg')
    expect(href('link[rel="icon"][sizes="any"]')).toBe('/icons/dark/favicon-64.png')
    expect(href('link[rel="apple-touch-icon"]')).toBe('/icons/dark/apple-touch-icon.png')
    expect(href('link[rel="manifest"]')).toBe('/manifest.webmanifest?icon=dark')
    expect(postMessage).toHaveBeenCalledWith({ icon: 'dark' })
    applyAppIcon('standard')
    expect(href('link[rel="icon"][type="image/svg+xml"]')).toBe('/favicon.svg')
    expect(href('link[rel="manifest"]')).toBe('/manifest.webmanifest')
    expect(href('link[rel="icon"][sizes="any"]')).toBe('/favicon.ico')
  })

  it('I4: Standard keeps an organization’s brand mark in the tab, and gets it back after a pick', () => {
    // applyBrand points every icon link at the mark and drops their type.
    document.head.innerHTML = `
      <link rel="icon" href="/brand/mark.png" sizes="any" />
      <link rel="icon" href="/brand/mark.png" />`
    const hrefs = () =>
      Array.from(document.head.querySelectorAll('link[rel="icon"]')).map((l) =>
        l.getAttribute('href'),
      )
    applyAppIcon('standard')
    expect(hrefs()).toEqual(['/brand/mark.png', '/brand/mark.png'])
    applyAppIcon('warm')
    expect(hrefs()).toEqual(['/icons/warm/favicon-64.png', '/icons/warm/tile.svg'])
    applyAppIcon('dark')
    applyAppIcon('standard')
    expect(hrefs()).toEqual(['/brand/mark.png', '/brand/mark.png'])
  })

  it('I5: a page with no install manifest (the demo) gets none added', () => {
    applyAppIcon('spruce')
    expect(document.head.querySelector('link[rel="manifest"]')).toBeNull()
    expect(document.head.querySelector('link[rel="apple-touch-icon"]')).toBeNull()
    expect(
      document.head.querySelector('link[rel="icon"][type="image/svg+xml"]')?.getAttribute('href'),
    ).toBe('/icons/spruce/tile.svg')
    // An icon link a pick added goes again with Standard.
    applyAppIcon('standard')
    expect(document.head.querySelector('link[rel="icon"]')).toBeNull()
  })
})
