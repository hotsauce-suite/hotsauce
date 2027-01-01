import { z } from 'zod'
import { verifyHmac } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'

const REPO_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/i

/** Repo names end up in file paths (local) and URLs (remote hosts). */
export function assertRepoName(name: string): void {
  if (!REPO_NAME.test(name) || name.includes('..') || name.toLowerCase().endsWith('.git')) {
    throw new HotsauceError('bad_request', `Invalid repository name: ${JSON.stringify(name)}`)
  }
}

export function assertNotProduction(action: string): void {
  if (process.env.NODE_ENV === 'production') {
    throw new HotsauceError('forbidden', `${action} is disabled in production`)
  }
}

/** Constant-time check of a hex HMAC-SHA256 of `body` keyed with `secret`. */
export function verifyHmacSha256Hex(secret: string, body: string, signatureHex: string): boolean {
  return verifyHmac(secret, body, signatureHex, 'sha256')
}

/** Header lookup that ignores case, since frameworks differ in how they pass header names. */
export function header(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value
  }
  return undefined
}

const PushPayload = z.object({
  ref: z.string().min(1),
  repository: z.object({ name: z.string().min(1) }),
})

/** The fields Hotsauce needs from a push event body (same shape on GitHub and Forgejo). */
export function parsePushPayload(rawBody: string): { repo: string; ref: string } | null {
  let json: unknown
  try {
    json = JSON.parse(rawBody)
  } catch {
    return null
  }
  const parsed = PushPayload.safeParse(json)
  return parsed.success ? { repo: parsed.data.repository.name, ref: parsed.data.ref } : null
}

const HOST_FETCH_TIMEOUT_MS = 30_000

/** `fetch` that reports a request that got no response at all (DNS, refused, reset) as host_error. */
export async function hostFetch(host: string, url: string, init: RequestInit): Promise<Response> {
  const timeout = AbortSignal.timeout(HOST_FETCH_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  try {
    return await fetch(url, { ...init, signal })
  } catch (err) {
    console.error(`${host}: ${init.method ?? 'GET'} ${new URL(url).pathname} failed:`, err)
    throw new HotsauceError('host_error', `${host} could not be reached`)
  }
}

/**
 * A host_error for a failed response. The body is where hosts explain themselves, so it goes to
 * the server log; clients get only what failed and the status.
 */
export async function hostError(host: string, what: string, res: Response): Promise<HotsauceError> {
  const body = await res.text().catch(() => '')
  const message = `${host}: ${what} failed (${res.status})`
  console.error(`${message}: ${body.slice(0, 500)}`)
  return new HotsauceError('host_error', message)
}
