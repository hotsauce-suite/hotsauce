import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { type Context, Hono } from 'hono'
import { startPendingMoveWatch } from './api/org.js'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import {
  EXTENSION_ZIP_PATH,
  extensionZip,
  LEGACY_EXTENSION_ZIP_PATH,
} from './extension/download.js'
import { legacyHostRedirect } from './legacyHosts.js'
import { assetType, MAC_APP_INFO, MacAppDownloads, releaseAsset } from './macApp.js'
import { OrgStore } from './org/store.js'
import { createServices, loadEnvFile } from './services.js'
import { rebuildRegistryFromClones, TEAM_SPACE } from './spaces/index.js'
import { ensurePushKeys, openStateMirrorDetailed } from './state/index.js'
import { masterKeyOptions } from './state/key-sealing.js'
import { resealAtStartup } from './state/reseal.js'
import { attachWebSocket, Poller } from './sync/index.js'
import { writeTeamCopy } from './ui-guide/teamCopy.js'
import { manifestFor } from './webManifest.js'
import { serveBuiltFiles } from './webStatic.js'

// apps/server/{src,dist}/main.{ts,js} → apps/web/dist, whatever the working directory.
const WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url))
// The Chrome extension's generic build, stamped with this server's address on download.
const EXTENSION_DIST = fileURLToPath(new URL('../../extension/dist', import.meta.url))

async function main(): Promise<void> {
  const bootStartMs = Date.now()
  const instanceId = randomBytes(4).toString('hex')
  loadEnvFile()
  const dataDir = path.resolve(process.env.DATA_DIR ?? './.data')
  const setupPassword = process.env.HOTSAUCE_SETUP_TOKEN?.trim()
  if (setupPassword !== undefined && setupPassword !== '' && setupPassword.length < 12) {
    console.error(
      'HOTSAUCE_SETUP_TOKEN is too short: use at least 12 characters nobody would guess.',
    )
    process.exit(1)
  }
  // On a host whose disk doesn't survive a restart (Cloudflare/Vercel), put back the files that
  // can't be rebuilt before anything opens them.
  const openedMirror = await openStateMirrorDetailed(process.env, dataDir)
  const mirror = openedMirror?.mirror ?? null
  // The organization's saved settings sit under the real environment, which always wins.
  const keyOpts = masterKeyOptions(process.env)
  const org = new OrgStore({ dataDir, ...keyOpts })
  // Everything sealed by a retired master key (HOTSAUCE_PREVIOUS_MASTER_KEYS) or the generated
  // org/master.key moves onto HOTSAUCE_MASTER_KEY now, so the old key can be dropped after this
  // start (docs/PLAN-crypto-review.md R2).
  let resealWarnings = 0
  const resealed = await resealAtStartup(dataDir, org, keyOpts, (m) => {
    resealWarnings++
    console.error(m)
  })
  const moved = resealed.secrets || resealed.sealKey || resealed.pushKey || resealed.feeds
  if (moved) {
    console.log(
      `Sealed again under the current master key: ${resealed.secrets} saved key(s), ` +
        `seal key ${resealed.sealKey ? 'yes' : 'no'}, push key ${resealed.pushKey ? 'yes' : 'no'}, ` +
        `${resealed.feeds} Briefcast feed(s)`,
    )
    // On a host whose disk doesn't survive a restart, the store must hold the new copies before
    // anyone drops the old key.
    const stored = mirror
      ? await mirror.sync().catch((err: unknown) => {
          console.error(`state mirror: ${(err as Error).message}`)
          return false
        })
      : true
    if (!stored) {
      resealWarnings++
      console.error('The state store has not saved the newly sealed files yet.')
    }
  }
  if (keyOpts.previousMasterKeys?.length) {
    console.log(
      resealWarnings === 0 && org.undecryptable().length === 0
        ? 'All sealed keys are under the current master key: HOTSAUCE_PREVIOUS_MASTER_KEYS can be removed (keep a copy for older backups).'
        : 'Some sealed keys are still under another master key: keep HOTSAUCE_PREVIOUS_MASTER_KEYS set.',
    )
  }
  const lost = org.undecryptable().filter((name) => !process.env[name])
  if (org.settings().setupComplete && lost.length > 0) {
    // Without this, the first sign would be "CLERK_SECRET_KEY is required", which hides the cause.
    console.error(
      `Saved keys can't be opened: ${lost.join(', ')}. HOTSAUCE_MASTER_KEY changed since they were ` +
        'saved (or the data volume moved without its master.key). Set the old HOTSAUCE_MASTER_KEY ' +
        'again, or set these keys in the environment, then start the server.',
    )
  }
  const saved = org.toEnv()
  // Web push needs a key pair; an instance that wasn't given one keeps a generated pair on its
  // data volume, so reminders work without a setup step. A pair in the environment wins.
  // A push key sealed by a master key this start doesn't have must not stop the server: reminders
  // stay off, the file is left as it is, and the log says why (docs/PLAN-crypto-review.md R4).
  let pushKeys: { publicKey: string; privateKey: string } | null = null
  if (
    process.env.NODE_ENV === 'production' &&
    !process.env.VAPID_PUBLIC_KEY &&
    !process.env.VAPID_PRIVATE_KEY &&
    !saved.VAPID_PUBLIC_KEY
  ) {
    try {
      pushKeys = ensurePushKeys(dataDir, keyOpts)
    } catch (err) {
      console.error(
        `Push notifications are off: ${(err as Error).message}. Set the old key in ` +
          'HOTSAUCE_PREVIOUS_MASTER_KEYS and restart to turn them back on.',
      )
    }
  }
  const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL
  const vercelDefaults: Record<string, string> = {}
  if (process.env.VERCEL === '1') {
    if (!process.env.HOTSAUCE_PLATFORM) vercelDefaults.HOTSAUCE_PLATFORM = 'vercel'
    if (!process.env.PUBLIC_URL && vercelHost) vercelDefaults.PUBLIC_URL = `https://${vercelHost}`
  }
  const config = loadConfig({
    ...saved,
    ...(pushKeys
      ? { VAPID_PUBLIC_KEY: pushKeys.publicKey, VAPID_PRIVATE_KEY: pushKeys.privateKey }
      : {}),
    ...vercelDefaults,
    HOTSAUCE_SETUP_PENDING: org.settings().setupComplete ? 'false' : 'true',
    ...process.env,
    // A move to a new address made in Settings wins over the environment's address, old
    // addresses and Clerk key, and nothing else (docs/PLAN-change-address.md R5).
    ...org.addressEnv(process.env),
  })
  const services = createServices(config, { org })
  const { git, index, spaces, syncer, broadcaster, meetings } = services

  // A deploy or crash can kill git mid-write; clear what it left before anything uses a clone.
  await git.recoverClones()
  await spaces.ensureTeamSpace()
  // The spaces table is a cache of each repo's .hearth/space.yaml; rebuild it before serving.
  await rebuildRegistryFromClones(git, index)
  // Meetings that were recording when the server last stopped carry on where they were.
  const recovered = await meetings.sessions.recover()
  if (recovered > 0) console.log(`Recovered ${recovered} unsaved meeting session(s)`)
  // Clean up any orphaned recording upload temp directories left behind by a crash/deploy.
  const sweptUploads = await meetings.uploads.recover()
  if (sweptUploads > 0) console.log(`Cleaned up ${sweptUploads} abandoned recording upload(s)`)
  // Clips that were being processed or transcribed when the server stopped carry on.
  const clipsResumed = services.clips.recover()
  if (clipsResumed > 0) console.log(`Resuming ${clipsResumed} clip job(s)`)
  // Each member's sign-in id goes on record, so a later move of sign-in keeps them who they are.
  // Tried again a few times: a move made before the record exists would split every member.
  const recordMembers = (attempt: number): void => {
    void services.auth.recordExistingMembers?.().catch((err: unknown) => {
      console.error(`sign-in: could not record the existing accounts (try ${attempt}): ${err}`)
      if (attempt < 5) setTimeout(() => recordMembers(attempt + 1), 60_000).unref()
    })
  }
  recordMembers(1)
  meetings.reminders?.start()
  meetings.calendarSync?.start()
  if (config.APP_EDITION !== 'voice') {
    services.tasks.reminders?.start()
    services.briefs.start()
    services.briefcasts.start()
    services.editions.start()
    services.checkinScheduler.start()
    services.chatReader.start()
    services.files.start()
  }
  // Kept meeting and voice-note audio past MEETING_AUDIO_RETENTION_DAYS goes, in every edition.
  services.keptAudioRetention.start()
  // Search by meaning embeds what the index holds, in the background (PLAN-search-by-meaning).
  services.embedWorker?.start()
  // An update this server started either took or was rolled back; then keep checking.
  services.updates.reconcile()
  services.updates.startTimer()
  services.backups?.start()
  // The team space's copy of the UI guide follows this release (docs/PLAN-ui-guide.md G14).
  void writeTeamCopy({
    git,
    syncer,
    committer: { name: config.HOTSAUCE_COMMITTER_NAME, email: config.HOTSAUCE_COMMITTER_EMAIL },
    product: config.PRODUCT_NAME,
    team: TEAM_SPACE,
  }).catch((err: unknown) => console.error(`ui-guide: could not write the team copy: ${err}`))

  const app = new Hono()
  // Once shutdown starts, requests on still-open connections are refused (the client retries
  // against the next machine) instead of queueing git work behind the drain.
  let stopping = false
  app.use('*', async (c, next) => {
    if (stopping)
      return c.json(
        { error: { code: 'unavailable', message: `${config.PRODUCT_NAME} is restarting` } },
        503,
      )
    await next()
  })
  app.use('*', legacyHostRedirect(config.PUBLIC_URL, config.LEGACY_HOSTS))
  // The app may not be framed (clickjacking on Stop, delete, share), and never loads plugins
  // or rebases its URLs. Registered before app.route() so API, MCP and OAuth routes get these
  // headers too; a route that sets its own policy keeps it (Files' inline PDF previews).
  app.use('*', async (c, next) => {
    await next()
    // Mutate c.res.headers directly rather than calling c.header(): @hono/node-server's patched
    // Response drops headers added via c.res.headers.set (such as MCP's WWW-Authenticate) when
    // c.header() clones a finalized response.
    if (!c.res.headers.has('Content-Security-Policy')) {
      c.res.headers.set(
        'Content-Security-Policy',
        "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
      )
    }
    if (!c.res.headers.has('X-Frame-Options')) c.res.headers.set('X-Frame-Options', 'DENY')
    c.res.headers.set('X-Content-Type-Options', 'nosniff')
    // A signing link's page holds its secret in the URL, so it sends no referrer at all.
    if (!c.res.headers.has('Referrer-Policy')) {
      c.res.headers.set(
        'Referrer-Policy',
        c.req.path.startsWith('/signing/') ? 'no-referrer' : 'strict-origin-when-cross-origin',
      )
    }
    if (
      config.PUBLIC_URL.startsWith('https://') &&
      !c.res.headers.has('Strict-Transport-Security')
    ) {
      c.res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains')
    }
  })
  const injectWebSocket = attachWebSocket(
    app,
    broadcaster,
    meetings.sockets,
    services.dictationSockets,
    services.boardRooms,
  )
  // Saving the organization's settings restarts the server so they take effect everywhere: a
  // graceful stop, then exit 75 so Fly, Docker or systemd starts it again (see fly.toml).
  const restart = () => {
    console.log('Organization settings changed: restarting to apply them')
    void shutdown(75)
  }
  const bootMs = Date.now() - bootStartMs
  if (process.env.HOTSAUCE_SPIKE_DIAG === '1') {
    const markerPath = path.join(dataDir, 'org', 'spike-marker.json')
    app.get('/api/spike/info', async (c) => {
      const delayMs = Math.min(Math.max(Number(c.req.query('delayMs') ?? 0) || 0, 0), 5000)
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
      return c.json({
        instanceId,
        bootMs,
        uptimeSec: Math.round(process.uptime()),
        platform: config.HOTSAUCE_PLATFORM,
        stateKind: openedMirror?.kind ?? 'none',
        stateRestoredCount: openedMirror?.restoredCount ?? 0,
        uid: typeof process.getuid === 'function' ? process.getuid() : null,
        dataDir: config.DATA_DIR,
        port: config.PORT,
        region: process.env.VERCEL_REGION ?? null,
        rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        publicUrl: config.PUBLIC_URL,
        vercelUrl: process.env.VERCEL_URL ?? null,
      })
    })
    app.get('/api/spike/state', async (c) => {
      let local: unknown = null
      try {
        local = JSON.parse(await readFile(markerPath, 'utf8'))
      } catch {
        local = null
      }
      const remoteKeys = openedMirror ? await openedMirror.remote.list() : []
      return c.json({ instanceId, local, remoteKeys })
    })
    app.post('/api/spike/state', async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as { value?: string }
      const payload = {
        value: body.value ?? `spike-${Date.now()}`,
        writtenAt: new Date().toISOString(),
        instanceId,
      }
      await mkdir(path.dirname(markerPath), { recursive: true })
      await writeFile(markerPath, JSON.stringify(payload, null, 2))
      const synced = mirror ? await mirror.sync() : false
      const remoteKeys = openedMirror ? await openedMirror.remote.list() : []
      return c.json({ ok: true, payload, synced, remoteKeys })
    })
    app.post('/api/spike/upload', async (c) => {
      const buf = await c.req.arrayBuffer()
      return c.json({ ok: true, bytes: buf.byteLength, instanceId })
    })
  }
  app.route('/', createApp({ ...services, restart }))
  // A move waiting for Clerk to answer at the new address carries on across restarts.
  startPendingMoveWatch({ ...services, restart })
  const zipFile = extensionZip(EXTENSION_DIST, {
    url: config.PUBLIC_URL,
    name: config.PRODUCT_NAME,
  })
  if (zipFile) {
    for (const zipPath of [EXTENSION_ZIP_PATH, LEGACY_EXTENSION_ZIP_PATH]) {
      app.get(zipPath, (c) => {
        c.header('Content-Type', 'application/zip')
        c.header('Content-Disposition', 'attachment; filename="hotsauce-meetings-chrome.zip"')
        c.header('Cache-Control', 'no-cache')
        return c.body(new Uint8Array(zipFile))
      })
    }
  }
  // The newest Mac app is looked up every three minutes (GitHub allows 60 lookups an hour without
  // a token), and open Mac apps are told the moment a new one is here (docs/PLAN-mac-update-push.md).
  const macApp =
    config.NODE_ENV === 'production'
      ? new MacAppDownloads({
          cacheDir: path.join(config.DATA_DIR, 'downloads'),
          assets:
            config.APP_EDITION === 'voice'
              ? ['HotsauceVoice.dmg', 'HotsauceVoice.zip']
              : ['Hotsauce.dmg', 'Hotsauce.zip'],
          infoMaxAgeMs: 3 * 60_000,
        })
      : null
  const stopMacAppWatch = macApp?.watch((info) =>
    broadcaster.announce({ type: 'mac-app', version: info.version, build: info.build }),
  )
  serveWebApp(app, WEB_DIST, config.PRODUCT_NAME, macApp, config.APP_EDITION)

  const poller = new Poller({
    syncer,
    spaces: () => index.listSpaces().map((s) => s.name),
    intervalMs: config.POLL_INTERVAL_MS,
  })
  const server = serve({ fetch: app.fetch, port: config.PORT }, (info) => {
    if (config.AUTH_MODE === 'setup') {
      const base = config.PUBLIC_URL.replace(/\/+$/, '')
      // A setup password from the environment was chosen by the deployer: never print it.
      console.log(
        org.setupTokenFromEnv()
          ? `\n  ${config.PRODUCT_NAME} isn't set up yet. Open ${base}/setup and enter the setup password you chose.\n`
          : `\n  ${config.PRODUCT_NAME} isn't set up yet. Open this link to set it up (it works once):\n\n    ${base}/setup#token=${org.setupToken()}\n`,
      )
    }
    console.log(
      `${config.PRODUCT_NAME} listening on port ${info.port} (${config.AUTH_MODE} auth, ${config.HOST_KIND} host, ` +
        `${config.ASR_PROVIDER} transcriber, ${config.LLM_PROVIDER} LLM, data in ${config.DATA_DIR})`,
    )
  })
  injectWebSocket(server)
  broadcaster.start()
  meetings.sockets.start()
  if (config.APP_EDITION !== 'voice') services.boardRooms.start()
  poller.start()

  // Fly sends SIGTERM and kills after kill_timeout (30 s). Stop taking new connections first,
  // then let meetings and every queued git write finish, so no git process is killed mid-write.
  const shutdown = async (exitCode = 0) => {
    if (stopping) return
    stopping = true
    server.close()
    await poller.stop()
    // Catch me up keeps new visits in memory for up to a minute: write them first, well inside
    // Fly's 30 s kill. A visit recorded by a request still in flight is written at once;
    // `catchUp.settled()` below waits for it before the last drain.
    await services.catchUp.close()
    stopMacAppWatch?.()
    broadcaster.stop()
    meetings.sockets.stop()
    services.boardRooms.stop()
    meetings.uploads.close()
    await meetings.sessions.close()
    await meetings.reminders?.close()
    await services.tasks.reminders?.close()
    await services.briefs.close()
    await services.briefcasts.close()
    await services.editions.close()
    await services.checkinScheduler.close()
    await services.chatReader.close()
    services.chatReader.store.close()
    await services.files.close()
    await services.keptAudioRetention.close()
    await services.embedWorker?.stop()
    services.updates.stopTimer()
    await services.sign.settled()
    await services.backups?.close()
    await meetings.calendarSync?.close()
    // Requests that were mid-flight when shutdown began may queue a write after the first
    // drain; a second pass, a moment later, waits for those too.
    await git.drain()
    await new Promise((resolve) => setTimeout(resolve, 500))
    await services.catchUp.settled()
    await git.drain()
    index.close()
    services.account.close()
    services.dictation.store.close()
    services.clips.close()
    services.clips.store.close()
    services.shareLinks.close()
    services.sendStore.close()
    services.links.close()
    services.assistant.store.close()
    meetings.calendarSync?.cache.close()
    // Last, once every store is closed: push what changed since the mirror's last pass (R5).
    await mirror?.close()
    process.exit(exitCode)
  }
  process.once('SIGINT', () => void shutdown())
  process.once('SIGTERM', () => void shutdown())
}

const NO_WEB_BUILD =
  'The web app is not built. In development, open the Vite dev server ' +
  '(http://localhost:5173); otherwise run `pnpm build` first.\n'

/** The built SPA, with every other non-API GET falling back to index.html for client routing. */
function serveWebApp(
  app: Hono,
  dir: string,
  productName: string,
  macApp: MacAppDownloads | null,
  edition: 'full' | 'voice' = 'full',
): void {
  const built = existsSync(path.join(dir, 'index.html'))
  if (!built) console.warn(`No web app build at ${dir}; serving a placeholder page.`)
  // serveStatic resolves its root against the working directory.
  const root = path.relative(process.cwd(), dir) || '.'

  app.get('*', (c, next) => {
    const p = c.req.path
    // /ws without an upgrade header, an API path no route claimed, or /.well-known (an MCP
    // client looking for OAuth after a 401 must get a 404, not the web app).
    if (
      p === '/api' ||
      p.startsWith('/api/') ||
      p === '/ws' ||
      p.startsWith('/ws/') ||
      p === '/mcp' ||
      p.startsWith('/.well-known/')
    ) {
      return c.notFound()
    }
    return built ? next() : c.text(NO_WEB_BUILD)
  })
  if (!built) return
  // The install name is the organization's ("Hotsauce", "Acme"), not the build's.
  // Parse the built manifest and discover available icon looks once at startup.
  const manifestFile = path.join(dir, 'manifest.webmanifest')
  const builtManifest = existsSync(manifestFile)
    ? (JSON.parse(readFileSync(manifestFile, 'utf8')) as Record<string, unknown>)
    : null
  const iconLooks = new Set<string>()
  const iconsDir = path.join(dir, 'icons')
  if (existsSync(iconsDir)) {
    for (const entry of readdirSync(iconsDir, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        /^[a-z]+$/.test(entry.name) &&
        existsSync(path.join(iconsDir, entry.name, 'icon-192.png'))
      ) {
        iconLooks.add(entry.name)
      }
    }
  }
  app.get('/manifest.webmanifest', (c) => {
    if (!builtManifest) return c.notFound()
    const manifest = manifestFor(
      builtManifest,
      productName,
      c.req.query('icon'),
      (look) => iconLooks.has(look),
      edition,
    )
    c.header('Content-Type', 'application/manifest+json')
    c.header('Cache-Control', 'no-cache')
    return c.body(JSON.stringify(manifest))
  })
  // The page title before the app boots (tab, link previews, history) is the organization's too.
  let shell = readFileSync(path.join(dir, 'index.html'), 'utf8').replace(
    /<title>[^<]*<\/title>/,
    `<title>${escapeHtml(productName)}</title>`,
  )
  if (edition === 'voice' && iconLooks.has('voice')) {
    shell = shell
      .replaceAll('href="/favicon.svg"', 'href="/icons/voice/tile.svg"')
      .replaceAll('href="/favicon.ico"', 'href="/icons/voice/favicon-64.png"')
      .replaceAll('href="/apple-touch-icon.png"', 'href="/icons/voice/apple-touch-icon.png"')
  }
  const sendShell = (c: Context) => {
    c.header('Cache-Control', 'no-cache')
    return c.html(shell)
  }
  app.get('/', sendShell)
  app.get('/index.html', sendShell)
  app.get(
    '*',
    serveBuiltFiles(root, (_file, c) => {
      // Vite fingerprints everything under assets/; the rest (index.html, the service worker)
      // must be revalidated so a deploy shows up.
      // Excalidraw's fonts carry a content hash in their names too.
      const immutable = c.req.path.startsWith('/assets/') || c.req.path.startsWith('/excalidraw/')
      // The background music changes only with a release; a day's cache spares a re-download.
      const music = c.req.path.startsWith('/music/')
      c.header(
        'Cache-Control',
        immutable
          ? 'public, max-age=31536000, immutable'
          : music
            ? 'public, max-age=86400'
            : 'no-cache',
      )
    }),
  )
  // A built file that isn't there, such as an old build's chunk after a deploy, is a 404: the
  // app shell served in its place would be cached as that chunk by the service worker.
  app.get('/assets/*', (c) => c.notFound())
  // No Mac app in this build (the release image): the published one, kept on the data volume.
  app.on(['GET', 'HEAD'], '/downloads/:file', async (c, next) => {
    const asset = releaseAsset(c.req.param('file'))
    // Only production reaches GitHub for it; tests and dev show "build it yourself".
    if (!asset || !macApp) return next()
    const file = await macApp.file(asset)
    if (!file) return next()
    c.header('Content-Type', assetType(asset))
    c.header('Content-Length', String(statSync(file).size))
    if (asset !== MAC_APP_INFO) c.header('Content-Disposition', `attachment; filename="${asset}"`)
    c.header('Cache-Control', 'no-cache')
    if (c.req.method === 'HEAD') return c.body(null)
    return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream)
  })
  app.get('/downloads/*', (c) => c.notFound())
  app.get('/excalidraw/*', (c) => c.notFound())
  app.get('/music/*', (c) => c.notFound())
  app.get('*', sendShell)
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
