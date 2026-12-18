// The apps of the Hotsauce suite. Each app is a manifest in `src/apps/<id>/manifest.ts` plus
// routes under its `route`; the shell, the app rail, Cmd-K and the document view read these.
// The rail draws whatever is listed here: a new app appears there by its manifest alone.

import { chat, isVoiceEdition, org, product } from '../brand/product'
import type { IconName } from '../components/Icon'
import { boardsApp } from './boards/manifest'
import { briefcastApp } from './briefcast/manifest'
import { checkinsApp } from './checkins/manifest'
import { clipsApp } from './clips/manifest'
import { dictateApp } from './dictate/manifest'
import { docsApp } from './docs/manifest'
import { filesApp } from './files/manifest'
import { forYouApp } from './for-you/manifest'
import { formsApp } from './forms/manifest'
import { linksApp } from './links/manifest'
import { meetingsApp } from './meetings/manifest'
import { notesApp } from './notes/manifest'
import { peopleApp } from './people/manifest'
import { sendApp } from './send/manifest'
import { signApp } from './sign/manifest'
import { tablesApp } from './tables/manifest'
import { tasksApp } from './tasks/manifest'
import { todayApp } from './today/manifest'

export type AppId =
  | 'today'
  | 'for-you'
  | 'docs'
  | 'meetings'
  | 'dictate'
  | 'clips'
  | 'tasks'
  | 'notes'
  | 'boards'
  | 'people'
  | 'files'
  | 'forms'
  | 'sign'
  | 'send'
  | 'tables'
  | 'links'
  | 'briefcast'
  | 'checkins'

export interface AppManifest {
  id: AppId
  /** The name users see. */
  name: string
  /** The rail's short label, under the icon. */
  label: string
  /** One line saying what the app is for, in the rail's tip. */
  about: string
  /** The rail's icon. */
  icon: IconName
  /** Internal codename (platform PRD); never shown in the UI. */
  codename: string
  /** URL prefix of every route the app owns. */
  route: string
  /** The top-level folder its files live under, in every space; '' for an app without files. */
  folder: string
  /** The app URL that opens a file of this app. */
  urlFor: (space: string, path: string) => string
  /** False: the app has no sidebar, and its page takes the whole width. */
  sidebar?: boolean
  /** Loads the app's first page, so its chunk is warm before the click lands. */
  preload: () => Promise<unknown>
}

/** A rail entry that leaves Hotsauce: opens `href` in a new tab. Never routed, never in `APPS`. */
export interface RailLink {
  id: string
  name: string
  label: string
  icon: IconName
  href: string
}

/** Links the organization added (Settings → Organization): today, its team chat. */
export function railLinks(): readonly RailLink[] {
  const href = chat()
  return href
    ? [{ id: 'chat', name: `${org() || product()} Chat`, label: 'Chat', icon: 'chat', href }]
    : []
}

export const APPS: readonly AppManifest[] = [
  todayApp,
  forYouApp,
  docsApp,
  meetingsApp,
  dictateApp,
  clipsApp,
  tasksApp,
  notesApp,
  boardsApp,
  peopleApp,
  filesApp,
  formsApp,
  signApp,
  sendApp,
  checkinsApp,
  tablesApp,
  linksApp,
  briefcastApp,
]

/** The only apps enabled in Hotsauce Voice (`APP_EDITION=voice`). */
export const VOICE_APP_IDS: readonly AppId[] = ['meetings', 'dictate']

export function isAppEnabled(id: AppId): boolean {
  return !isVoiceEdition() || VOICE_APP_IDS.includes(id)
}

export function visibleApps(): readonly AppManifest[] {
  return isVoiceEdition() ? APPS.filter((app) => VOICE_APP_IDS.includes(app.id)) : APPS
}

/** The app whose routes contain `pathname`, if any (`/settings` belongs to none). */
export function ownerOfPath(pathname: string): AppManifest | undefined {
  return APPS.find((app) => pathname === app.route || pathname.startsWith(`${app.route}/`))
}

/** The app whose folder holds the file at `path` (`tasks/…` is Tasks'); Docs for anything else. */
export function appForFile(path: string): AppManifest {
  return APPS.find((app) => app.folder !== '' && path.startsWith(`${app.folder}/`)) ?? docsApp
}

/** The app whose routes contain `pathname`; Docs (or Meetings in Voice) for anything else. */
export function appForPath(pathname: string): AppManifest {
  return ownerOfPath(pathname) ?? (isVoiceEdition() ? meetingsApp : docsApp)
}
