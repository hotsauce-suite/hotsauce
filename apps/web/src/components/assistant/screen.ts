// Where the member is as they ask Ask something (docs/PLAN-ui-guide.md G13): the app, the address
// and the device, so "how do I delete this?" is answered for this screen with the right keys.

import { APPS } from '../../apps/registry'
import { isMac } from '../../keyboard/keys'

export interface Screen {
  app: string
  path: string
  device: 'mac-app' | 'mac' | 'windows' | 'phone' | 'other'
}

const OTHER_AREAS: [prefix: string, name: string][] = [
  ['/settings', 'Settings'],
  ['/pages', 'Pages'],
  ['/feedback', 'Send feedback'],
]

/** The area a path belongs to, as the rail or the page names it. */
export function areaOf(pathname: string): string {
  const within = (route: string) => pathname === route || pathname.startsWith(`${route}/`)
  const app = APPS.find((a) => within(a.route))
  if (app) return app.label
  return OTHER_AREAS.find(([prefix]) => within(prefix))?.[1] ?? 'the home page'
}

export function deviceOf(env: {
  macApp: boolean
  platform: string
  coarse: boolean
}): Screen['device'] {
  if (env.macApp) return 'mac-app'
  if (env.coarse && /iphone|ipad|android/i.test(env.platform)) return 'phone'
  if (env.coarse && !/mac|win|linux x86/i.test(env.platform)) return 'phone'
  if (isMac(env.platform)) return 'mac'
  if (/win|linux/i.test(env.platform)) return 'windows'
  return 'other'
}

/** This screen, read from the browser. */
export function currentScreen(pathname: string): Screen {
  const handlers = (window as { webkit?: { messageHandlers?: Record<string, unknown> } }).webkit
    ?.messageHandlers
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  const platform = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`
  const coarse =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false
  return {
    app: areaOf(pathname),
    path: pathname.slice(0, 300),
    device: deviceOf({ macApp: Boolean(handlers?.hearthSignIn), platform, coarse }),
  }
}
