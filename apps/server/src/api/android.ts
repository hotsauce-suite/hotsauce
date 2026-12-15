import { Hono } from 'hono'
import type { AppDeps, AppEnv } from './env.js'

/** The Android app's package (docs/PLAN-android.md R2). */
export const ANDROID_PACKAGE = 'work.hotsauce.app'

/** Play app signing certificate, then the upload certificate. Servers can add their own. */
export const PUBLISHED_ANDROID_CERTS: readonly string[] = [
  '1A:31:07:C8:F3:04:61:11:B8:B7:C0:86:F1:41:6A:0C:34:24:CA:98:71:FD:2C:1F:45:2A:70:51:B8:AF:FE:0D',
  '8B:8D:7D:B1:65:06:96:E8:D1:02:82:F0:81:6B:E1:8C:F5:AA:43:98:D9:AD:95:EE:7E:6D:7A:C0:C8:28:27:B4',
]

/** The fingerprints a server vouches for: the published app's, then the environment's. */
export function androidCerts(extra: string | undefined): string[] {
  const all = [
    ...PUBLISHED_ANDROID_CERTS,
    ...(extra ?? '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  ]
  return [...new Set(all)]
}

/**
 * `/.well-known/assetlinks.json` (docs/PLAN-android.md R4): tells Chrome that the Hotsauce Android
 * app may show this server full screen, with no address bar (a Trusted Web Activity). Public, as
 * Digital Asset Links requires; it names only the app and its public signing fingerprints.
 */
export function androidWellKnownRoutes(deps: Pick<AppDeps, 'config'>) {
  return new Hono<AppEnv>().get('/assetlinks.json', (c) => {
    const certs = androidCerts(deps.config.ANDROID_CERT_SHA256)
    c.header('Cache-Control', 'public, max-age=3600')
    return c.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: ANDROID_PACKAGE,
          sha256_cert_fingerprints: certs,
        },
      },
    ])
  })
}
