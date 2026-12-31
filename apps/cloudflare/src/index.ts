/**
 * Hotsauce on Cloudflare (docs/PLAN-cloudflare-deploy.md): this Worker sends every request,
 * WebSockets included, to one container running the same Docker image as Fly and Docker installs,
 * and answers the container's state store from R2. A cron trigger keeps the container running, so
 * calendar sync, reminders and nightly briefs carry on with nobody signed in.
 */
import { Container } from '@cloudflare/containers'
import { alwaysOn, containerEnv, STATE_HOST } from './container-env.js'
import { handleState, type StateBucket, stateTokenOf } from './state-gateway.js'

interface Env {
  HOTSAUCE: DurableObjectNamespace<HotsauceServer>
  STATE: StateBucket
  [name: string]: unknown
}

const PORT = 3000
// Restoring state, cloning repositories from GitHub and rebuilding the index before it listens.
const START_TIMEOUT_MS = 5 * 60_000
const ORIGIN_KEY = 'publicOrigin'
const STATE_TOKEN_KEY = 'stateToken'

/**
 * Returns the request's origin if it is a candidate to persist as the workspace's public origin:
 * HTTPS (or localhost for local dev), never the internal state gateway, and only on a setup API
 * route or an authenticated API route. Persistence happens only after the container returns 2xx,
 * so unauthenticated probes with bogus cookies or GET /setup cannot hijack `PUBLIC_URL`.
 */
export function latchableOrigin(request: Request): string | null {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (host === STATE_HOST || host.endsWith(`.${STATE_HOST}`)) return null
  const local = host === 'localhost' || host === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  const isSetupApi = url.pathname.startsWith('/api/setup/')
  const hasAuth = Boolean(request.headers.get('cookie') || request.headers.get('authorization'))
  const isAuthedApi =
    hasAuth &&
    (url.pathname === '/api/me' ||
      url.pathname.startsWith('/api/me/') ||
      url.pathname === '/api/spaces' ||
      url.pathname.startsWith('/api/spaces/') ||
      url.pathname.startsWith('/api/admin/'))
  return isSetupApi || isAuthedApi ? url.origin : null
}

function randomHex(bytes = 32): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
}

export class HotsauceServer extends Container<Env> {
  defaultPort = PORT
  sleepAfter = '30m'

  // Registered through the base class's static setter: a class field would only shadow it, and the
  // library's ContainerProxy (exported below) would never find the handler.
  static {
    HotsauceServer.outboundByHost = {
      [STATE_HOST]: async (request: Request, env: Env) => {
        const token = (await stateTokenOf(env)) ?? (await server(env).stateToken())
        return handleState(request, env.STATE, token)
      },
    }
  }

  /**
   * Guaranteed non-empty bearer token for the internal R2 state gateway: from env when set,
   * otherwise generated once and stored in Durable Object storage so the gateway never fails open.
   */
  async stateToken(): Promise<string> {
    const fromEnv = await stateTokenOf(this.env)
    if (fromEnv) return fromEnv
    const stored = await this.ctx.storage.get<string>(STATE_TOKEN_KEY)
    if (stored) return stored
    const generated = randomHex(32)
    await this.ctx.storage.put(STATE_TOKEN_KEY, generated)
    return generated
  }

  /**
   * The address people reach the site at: PUBLIC_URL when set, otherwise the latched origin once
   * verified by a 2xx setup or authenticated API call, falling back to `seen` transiently.
   */
  async #origin(seen: string | null): Promise<string | null> {
    if (this.env.PUBLIC_URL) return String(this.env.PUBLIC_URL)
    const saved = await this.ctx.storage.get<string>(ORIGIN_KEY)
    if (saved) return saved
    return seen
  }

  /**
   * Starts the container if it isn't running. The environment is set on every call, because the
   * library starts a stopped container from `envVars` on its own too, and a fresh instance of this
   * object would otherwise start it with none (no state store, no master key).
   */
  async ensureStarted(seen: string | null): Promise<void> {
    const token = await this.stateToken()
    this.envVars = containerEnv(this.env, await this.#origin(seen), token)
    if (this.ctx.container?.running) return
    await this.startAndWaitForPorts({
      ports: PORT,
      cancellationOptions: { portReadyTimeoutMS: START_TIMEOUT_MS },
    })
  }

  override async fetch(request: Request): Promise<Response> {
    const seen = new URL(request.url).origin
    const candidate = latchableOrigin(request)
    await this.ensureStarted(seen)
    const res = await super.fetch(request)
    if (candidate && !this.env.PUBLIC_URL && res.status >= 200 && res.status < 300) {
      const saved = await this.ctx.storage.get<string>(ORIGIN_KEY)
      if (!saved) await this.ctx.storage.put(ORIGIN_KEY, candidate)
    }
    return res
  }

  /** The cron's call: start the container if it stopped, and count as activity. */
  async keepAlive(): Promise<void> {
    // Before anyone has opened the site there's no address to give it; the first visit starts it.
    if (!(await this.#origin(null))) return
    await this.ensureStarted(null)
    this.renewActivityTimeout()
  }

  override async onActivityExpired(): Promise<void> {
    if (alwaysOn(this.env)) {
      this.renewActivityTimeout()
      return
    }
    await this.stop()
  }
}

// The library needs this export to route the container's outbound requests to `outboundByHost`.
export { ContainerProxy } from '@cloudflare/containers'

const server = (env: Env) => env.HOTSAUCE.get(env.HOTSAUCE.idFromName('main'))

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return server(env).fetch(request)
  },
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (!alwaysOn(env)) return
    ctx.waitUntil(server(env).keepAlive())
  },
} satisfies ExportedHandler<Env>
