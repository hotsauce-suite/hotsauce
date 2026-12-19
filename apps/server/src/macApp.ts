import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

/**
 * The Mac app is built on a Mac, so the release image can't contain it. Each build is published
 * on its own GitHub release, tagged `mac-app-<build>` (a prerelease, so the updater never takes
 * it for a Hotsauce release; releases are immutable, so a build can't be replaced in place). A
 * server without a build of its own finds the newest one, fetches it and keeps a copy on its
 * disk. Builds from before were on the one `mac-app` release, still used when no other exists.
 */
export const MAC_APP_RELEASES = 'https://github.com/hotsauce-suite/hotsauce/releases/download'
export const MAC_APP_RELEASES_API =
  'https://api.github.com/repos/hotsauce-suite/hotsauce/releases?per_page=100'
const LEGACY_TAG = 'mac-app'

interface GitHubRelease {
  tag_name?: unknown
  draft?: unknown
}

/** The tag of the newest Mac app build among GitHub's releases: `mac-app-<highest build>`. */
export function newestMacRelease(releases: unknown): string {
  let best: { tag: string; build: number } | null = null
  for (const release of Array.isArray(releases) ? (releases as GitHubRelease[]) : []) {
    if (release.draft === true || typeof release.tag_name !== 'string') continue
    const m = /^mac-app-(\d+)$/.exec(release.tag_name)
    if (!m) continue
    const build = Number(m[1])
    if (!best || build > best.build) best = { tag: release.tag_name, build }
  }
  return best?.tag ?? LEGACY_TAG
}

/**
 * What the newest Mac app is, published beside it (apps/dictate-mac/scripts/build-app.sh):
 * `{ "version", "build", "reportsVersion" }`. Settings and the app itself compare against it
 * (docs/PLAN-mac-version-and-whats-new.md, M1, M2).
 */
export const MAC_APP_INFO = 'mac-app.json'

/** The version and build in a `mac-app.json`, or null when it isn't one. */
export function parseMacAppInfo(text: string): { version: string; build: string } | null {
  try {
    const json = JSON.parse(text) as { version?: unknown; build?: unknown }
    if (typeof json.version !== 'string' || !/^\d+(\.\d+){1,3}$/.test(json.version)) return null
    if (typeof json.build !== 'string' || !/^\d{1,9}$/.test(json.build)) return null
    return { version: json.version, build: json.build }
  } catch {
    return null
  }
}

/** The names the app is offered under, including old ones in links already shared. */
export function releaseAsset(name: string): string | null {
  if (name === MAC_APP_INFO) return MAC_APP_INFO
  const voice = /^HotsauceVoice\.(dmg|zip)$/.exec(name)
  if (voice) return `HotsauceVoice.${voice[1]}`
  const m = /^(Hotsauce|Hearth|HearthDictate)\.(dmg|zip)$/.exec(name)
  return m ? `Hotsauce.${m[2]}` : null
}

/** The Content-Type a release asset is served with. */
export function assetType(asset: string): string {
  if (asset.endsWith('.json')) return 'application/json'
  return asset.endsWith('.dmg') ? 'application/x-apple-diskimage' : 'application/zip'
}

const MAX_BYTES = 400 * 1024 * 1024

export class MacAppDownloads {
  readonly #dir: string
  /** A fixed place to fetch from (tests); otherwise the newest release, looked up. */
  readonly #base: string | null
  readonly #api: string
  readonly #watchAssets: string[]
  #tag: { name: string; at: number } | null = null
  #etag: string | null = null
  readonly #fetch: typeof fetch
  readonly #now: () => number
  readonly #maxAgeMs: number
  readonly #infoMaxAgeMs: number
  /** When the version file was last asked for, in memory: its date on disk says when it changed. */
  #infoCheckedAt: number | null = null
  readonly #inFlight = new Map<string, Promise<string | null>>()

  constructor(opts: {
    cacheDir: string
    base?: string
    releasesApi?: string
    assets?: string[]
    fetchFn?: typeof fetch
    now?: () => number
    maxAgeMs?: number
    infoMaxAgeMs?: number
  }) {
    this.#dir = opts.cacheDir
    this.#base = opts.base ?? null
    this.#api = opts.releasesApi ?? MAC_APP_RELEASES_API
    this.#watchAssets = opts.assets ?? ['Hotsauce.dmg', 'Hotsauce.zip']
    this.#fetch = opts.fetchFn ?? fetch
    this.#now = opts.now ?? Date.now
    this.#maxAgeMs = opts.maxAgeMs ?? 6 * 60 * 60_000
    this.#infoMaxAgeMs = Math.min(opts.infoMaxAgeMs ?? 10 * 60_000, this.#maxAgeMs)
  }

  /**
   * A local copy of `Hotsauce.dmg`, `HotsauceVoice.dmg`, `.zip` or `mac-app.json`. The small
   * version file is asked for again after `infoMaxAgeMs` (three minutes on a server), so a new
   * build is offered soon after it is published; the app and its zip are fetched when missing,
   * older than six hours, or older than a version file that changed.
   */
  async file(asset: string): Promise<string | null> {
    const local = path.join(this.#dir, asset)
    // A download older than the version file we have may be the build before it: Settings would
    // offer an update and hand out the old app. Fetch it again.
    const info = path.join(this.#dir, MAC_APP_INFO)
    const behindInfo =
      asset !== MAC_APP_INFO &&
      existsSync(local) &&
      existsSync(info) &&
      statSync(info).mtimeMs > statSync(local).mtimeMs
    const fresh =
      asset === MAC_APP_INFO
        ? existsSync(local) &&
          this.#infoCheckedAt !== null &&
          this.#now() - this.#infoCheckedAt < this.#infoMaxAgeMs
        : !behindInfo && existsSync(local) && this.#now() - statSync(local).mtimeMs < this.#maxAgeMs
    if (fresh) return local
    let pending = this.#inFlight.get(asset)
    if (!pending) {
      pending = this.#download(asset, local).finally(() => this.#inFlight.delete(asset))
      this.#inFlight.set(asset, pending)
    }
    return pending
  }

  /**
   * Looks at the newest build every `everyMs` (docs/PLAN-mac-update-push.md R1): when it changes,
   * fetches the new app first, so Macs download it from here at once, then calls `onNewBuild`.
   * The first look only learns the build we have. Returns a function that stops watching.
   */
  watch(
    onNewBuild: (info: { version: string; build: string }) => void,
    everyMs = this.#infoMaxAgeMs,
  ): () => void {
    let known: string | null | undefined
    let busy = false
    const look = async () => {
      if (busy) return
      busy = true
      try {
        const file = await this.file(MAC_APP_INFO)
        const info = file ? parseMacAppInfo(readFileSync(file, 'utf8')) : null
        if (!info) return
        if (known !== undefined && known !== info.build) {
          // Only once both are the new build here: a Mac told now would otherwise fetch the old
          // one and give up on this version. The next look tries again.
          for (const asset of this.#watchAssets) {
            const local = await this.file(asset)
            if (!local || this.#behindInfo(local)) return
          }
          onNewBuild(info)
        }
        known = info.build
      } catch (err) {
        console.error('Mac app watch failed:', err instanceof Error ? err.message : err)
      } finally {
        busy = false
      }
    }
    void look()
    const timer = setInterval(() => void look(), everyMs)
    timer.unref?.()
    return () => clearInterval(timer)
  }

  async #download(asset: string, local: string): Promise<string | null> {
    // A failed fetch keeps serving the copy we have, and waits the usual time before asking again.
    const fallback = existsSync(local) ? local : null
    const isInfo = asset === MAC_APP_INFO
    if (isInfo) this.#infoCheckedAt = this.#now()
    const keep = () => {
      // The version file's date is left alone: a newer date would send the app to be fetched again.
      // A copy older than the version file is the build before it: left old, so the next ask
      // fetches again instead of serving it as fresh.
      if (fallback && !isInfo && !this.#behindInfo(fallback)) {
        const t = new Date(this.#now())
        utimesSync(fallback, t, t)
      }
      return fallback
    }
    const tmp = `${local}.part`
    try {
      const res = await this.#fetch(`${await this.#baseUrl()}/${asset}`, {
        redirect: 'follow',
        signal: AbortSignal.timeout(5 * 60_000),
      })
      if (!res.ok || !res.body) return keep()
      const length = Number(res.headers.get('content-length') ?? 0)
      if (length > MAX_BYTES) return keep()
      mkdirSync(this.#dir, { recursive: true })
      let seen = 0
      const limited = Readable.fromWeb(res.body as WebReadableStream).on(
        'data',
        (chunk: Buffer) => {
          seen += chunk.length
          if (seen > MAX_BYTES) limited.destroy(new Error('too large'))
        },
      )
      await pipeline(limited, createWriteStream(tmp))
      // The same version file as before is not a change: keep its date, so the app isn't fetched
      // again every few minutes.
      if (isInfo && fallback && readFileSync(tmp).equals(readFileSync(fallback))) {
        rmSync(tmp, { force: true })
        return fallback
      }
      renameSync(tmp, local)
      return local
    } catch (err) {
      console.error(
        `Mac app download of ${asset} failed:`,
        err instanceof Error ? err.message : err,
      )
      rmSync(tmp, { force: true })
      return keep()
    }
  }

  /** Whether a local copy is older than the version file: the build before it. */
  #behindInfo(local: string): boolean {
    const info = path.join(this.#dir, MAC_APP_INFO)
    return (
      existsSync(info) && (!existsSync(local) || statSync(info).mtimeMs > statSync(local).mtimeMs)
    )
  }

  /** Where the newest build is: looked up at most once per `infoMaxAgeMs`, so the app, its zip
   * and its version file come from the same release. A failed lookup keeps the last answer. The
   * lookup is conditional (ETag): GitHub doesn't count an unchanged answer against the 60 an hour
   * it allows without a token. */
  async #baseUrl(): Promise<string> {
    if (this.#base) return this.#base
    if (!this.#tag || this.#now() - this.#tag.at >= this.#infoMaxAgeMs) {
      // Counted from when it was asked, so the version file asked right after sees a fresh tag.
      const askedAt = this.#now()
      let name = this.#tag?.name ?? LEGACY_TAG
      try {
        const headers: Record<string, string> = { accept: 'application/vnd.github+json' }
        if (this.#etag && this.#tag) headers['if-none-match'] = this.#etag
        const res = await this.#fetch(this.#api, { headers, signal: AbortSignal.timeout(30_000) })
        if (res.ok) {
          name = newestMacRelease(await res.json())
          this.#etag = res.headers.get('etag')
        } else if (res.status !== 304) {
          console.error(
            `Mac app release lookup answered ${res.status}` +
              (res.headers.get('x-ratelimit-remaining') === '0' ? ' (GitHub rate limit)' : ''),
          )
        }
      } catch (err) {
        console.error('Mac app release lookup failed:', err instanceof Error ? err.message : err)
      }
      this.#tag = { name, at: askedAt }
    }
    return `${MAC_APP_RELEASES}/${this.#tag.name}`
  }
}
