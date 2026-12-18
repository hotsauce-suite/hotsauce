// The app icon a member picks for this device (docs/PLAN-app-icon.md): the browser tab, the icon
// used when Hotsauce is installed, and the Mac app's Dock icon. Pure rules at the top so they are
// easy to test; the stored choice, the hook and the page's <link>s follow.

import { useSyncExternalStore } from 'react'

export type AppIconChoice = 'standard' | 'warm' | 'dark' | 'spruce' | 'plain' | 'seasonal'
/** A picture that exists: `public/icons/<look>/` (Standard keeps the files at the root). */
export type AppIconLook =
  | 'standard'
  | 'warm'
  | 'dark'
  | 'spruce'
  | 'plain'
  | 'autumn'
  | 'winter'
  | 'voice'

export const APP_ICON_KEY = 'hotsauce:app-icon'
/** Sent on `window` when the choice changes. */
export const APP_ICON_CHOSEN = 'hotsauce:app-icon-chosen'

export const APP_ICON_CHOICES: { value: AppIconChoice; label: string; hint: string }[] = [
  { value: 'standard', label: 'Standard', hint: 'The usual Hotsauce icon' },
  { value: 'warm', label: 'Warm', hint: 'Cream with an orange glow' },
  { value: 'dark', label: 'Dark', hint: 'Night ink with a rust glow' },
  { value: 'spruce', label: 'Spruce', hint: 'Deep green' },
  { value: 'plain', label: 'Plain', hint: 'Flat cream, no glow' },
  { value: 'seasonal', label: 'Seasonal', hint: 'Changes with the season where you are' },
]

export const APP_ICON_LOOKS: readonly AppIconLook[] = [
  'standard',
  'warm',
  'dark',
  'spruce',
  'plain',
  'autumn',
  'winter',
  'voice',
]

export function isAppIconChoice(value: unknown): value is AppIconChoice {
  return APP_ICON_CHOICES.some((c) => c.value === value)
}

export function isAppIconLook(value: unknown): value is AppIconLook {
  return (APP_ICON_LOOKS as readonly unknown[]).includes(value)
}

/**
 * I3: the picture for a choice right now. Seasonal by the local calendar: winter Dec–Feb, spring
 * Mar–May, summer Jun–Aug, autumn Sep–Nov north of the equator, six months on south of it.
 */
export function lookFor(
  choice: AppIconChoice,
  now: Date,
  lat: number | null,
  voice = false,
): AppIconLook {
  if (voice && choice === 'standard') return 'voice'
  if (choice !== 'seasonal') return choice
  const south = lat !== null && lat < 0
  const month = (now.getMonth() + (south ? 6 : 0)) % 12
  if (month === 11 || month <= 1) return 'winter'
  if (month <= 4) return 'spruce'
  if (month <= 7) return 'warm'
  return 'autumn'
}

/** Where a look's pictures are. Standard is the files the page ships with. */
export function iconFiles(look: AppIconLook): {
  tab: string
  /** A PNG for browsers that skip SVG tab icons (older Safari). */
  tabPng: string
  touch: string
  manifest: string
  preview: string
} {
  if (look === 'standard') {
    return {
      tab: '/favicon.svg',
      tabPng: '/favicon.ico',
      touch: '/apple-touch-icon.png',
      manifest: '/manifest.webmanifest',
      preview: '/icon-192.png',
    }
  }
  return {
    tab: `/icons/${look}/tile.svg`,
    tabPng: `/icons/${look}/favicon-64.png`,
    touch: `/icons/${look}/apple-touch-icon.png`,
    manifest: `/manifest.webmanifest?icon=${look}`,
    preview: `/icons/${look}/tile.svg`,
  }
}

const listeners = new Set<() => void>()
/** The choice when storage can't hold it (a private window): it lasts until the page reloads. */
let unsaved: AppIconChoice | null = null

export function readAppIcon(): AppIconChoice {
  if (unsaved) return unsaved
  try {
    const stored = localStorage.getItem(APP_ICON_KEY)
    return isAppIconChoice(stored) ? stored : 'standard'
  } catch {
    return 'standard'
  }
}

export function writeAppIcon(choice: AppIconChoice): void {
  try {
    if (choice === 'standard') localStorage.removeItem(APP_ICON_KEY)
    else localStorage.setItem(APP_ICON_KEY, choice)
    unsaved = null
  } catch {
    unsaved = choice
  }
  for (const listener of listeners) listener()
  try {
    window.dispatchEvent(new Event(APP_ICON_CHOSEN))
  } catch {
    // No window (a worker).
  }
}

/** Reads the choice again (tests, after storage was cleared). */
export function reloadAppIcon(): void {
  unsaved = null
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAppIconChoice(): AppIconChoice {
  return useSyncExternalStore(subscribe, readAppIcon)
}

/** Where a link pointed before any pick changed it: the page's own icon, or the organization's. */
const ORIGINAL = 'data-standard-href'
const ORIGINAL_TYPE = 'data-standard-type'

/**
 * Points the page's `<link rel=…>`s that `match` at `href`, remembering where each pointed first.
 * With `create`, adds one when there are none; without, a page that has none (the demo has no
 * install manifest) is left alone.
 */
function pointLink(
  rel: string,
  href: string,
  match: (link: HTMLLinkElement) => boolean,
  create?: { type: string },
): void {
  const links = Array.from(document.head.querySelectorAll<HTMLLinkElement>(`link[rel="${rel}"]`))
  const found = links.filter(match)
  if (found.length === 0) {
    if (!create) return
    const link = document.createElement('link')
    link.rel = rel
    link.type = create.type
    link.setAttribute('href', href)
    // Added by a pick: Standard takes it away again.
    link.setAttribute(ORIGINAL, '')
    document.head.appendChild(link)
    return
  }
  for (const link of found) {
    if (!link.hasAttribute(ORIGINAL)) {
      link.setAttribute(ORIGINAL, link.getAttribute('href') ?? '')
      const origType = link.getAttribute('type')
      if (origType !== null) link.setAttribute(ORIGINAL_TYPE, origType)
    }
    if (href.endsWith('.svg')) link.setAttribute('type', 'image/svg+xml')
    if (link.getAttribute('href') !== href) link.setAttribute('href', href)
  }
}

/** Standard: every link a pick changed points where it did before (the organization's mark too). */
function restoreLinks(): void {
  for (const link of Array.from(
    document.head.querySelectorAll<HTMLLinkElement>(`link[${ORIGINAL}]`),
  )) {
    const original = link.getAttribute(ORIGINAL) ?? ''
    if (original === '') link.remove()
    else {
      link.setAttribute('href', original)
      link.removeAttribute(ORIGINAL)
      const origType = link.getAttribute(ORIGINAL_TYPE)
      if (origType !== null) {
        link.setAttribute('type', origType)
        link.removeAttribute(ORIGINAL_TYPE)
      } else {
        link.removeAttribute('type')
      }
    }
  }
}

interface Handler {
  postMessage: (body: unknown) => void
}

/** The Mac app's Dock icon handler; null in a browser. */
function macHandler(): Handler | null {
  const w = window as { webkit?: { messageHandlers?: Record<string, Handler | undefined> } }
  return w.webkit?.messageHandlers?.hotsauceAppIcon ?? null
}

/** Whether this page runs inside the Mac app (which listens for the Dock icon). */
export function inMacApp(): boolean {
  return macHandler() !== null
}

/**
 * I4, I5, I6: shows `look` in the tab, offers it to the next install, and tells the Mac app.
 * Standard leaves the page's own icons alone, so an organization's brand mark stays in the tab.
 * Any other look: the `sizes="any"` link gets a PNG (browsers that skip SVG icons), every other
 * icon link the SVG tile. /favicon.ico itself never changes, for services that only ask for that.
 */
export function applyAppIcon(look: AppIconLook): void {
  if (look === 'standard') restoreLinks()
  else {
    const files = iconFiles(look)
    const any = (l: HTMLLinkElement) => l.getAttribute('sizes') === 'any'
    pointLink('icon', files.tab, (l) => !any(l), { type: 'image/svg+xml' })
    pointLink('icon', files.tabPng, any)
    pointLink('apple-touch-icon', files.touch, () => true)
    pointLink('manifest', files.manifest, () => true)
  }
  macHandler()?.postMessage({ icon: look })
}
