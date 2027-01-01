/**
 * "Test key" buttons in the setup wizard: one cheap, read-only request per provider that proves
 * the key works, without spending money. Never logs or returns the key.
 */

import dns from 'node:dns/promises'
import net from 'node:net'
import { isPublicAddress } from '../links/fetch.js'
import { r2Endpoint, S3Client, S3Error } from '../storage/s3.js'

export interface KeyTestResult {
  ok: boolean
  /** One line for the admin: what worked, or what to fix. */
  message: string
}

type Fetch = typeof fetch

const ALWAYS_BLOCKED = new net.BlockList()
for (const [net4, bits] of [
  ['0.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
] as const) {
  ALWAYS_BLOCKED.addSubnet(net4, bits, 'ipv4')
}
for (const [net6, bits] of [
  ['::', 128],
  ['::1', 128],
  ['fe80::', 10],
  ['fd00:ec2::254', 128],
] as const) {
  ALWAYS_BLOCKED.addSubnet(net6, bits, 'ipv6')
}

function isBlockedInternalIp(ip: string, strictPublic: boolean): boolean {
  if (strictPublic) return !isPublicAddress(ip)
  const v = net.isIP(ip)
  if (v === 4) return ALWAYS_BLOCKED.check(ip, 'ipv4')
  if (v !== 6) return false
  const mapped = /^(?:::ffff:(?:0:)?|64:ff9b:(?:1:)?:)(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  if (mapped) return ALWAYS_BLOCKED.check(mapped, 'ipv4')
  const hex = /^(?:::ffff:(?:0:)?|64:ff9b:(?:1:)?:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip)
  if (hex?.[1] && hex[2]) {
    const a = Number.parseInt(hex[1], 16)
    const b = Number.parseInt(hex[2], 16)
    return ALWAYS_BLOCKED.check(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`, 'ipv4')
  }
  return ALWAYS_BLOCKED.check(ip, 'ipv6')
}

export async function blockedInternalHost(
  rawUrl: string,
  checkDns = false,
): Promise<string | null> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return 'That isn’t a valid web address'
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'The address must start with https:// or http://'
  }
  const host = parsed.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase()
  const strictPublic = process.env.HOTSAUCE_PLATFORM === 'cloudflare'
  if (
    host === 'state.hotsauce' ||
    host.endsWith('.state.hotsauce') ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    (net.isIP(host) !== 0 && isBlockedInternalIp(host, strictPublic))
  ) {
    return 'That address is reserved for the server itself'
  }
  if (checkDns && net.isIP(host) === 0) {
    try {
      const addrs = await dns.lookup(host, { all: true, verbatim: true })
      if (addrs.some((a) => isBlockedInternalIp(a.address, strictPublic))) {
        return 'That address is reserved for the server itself'
      }
    } catch {
      // Let fetch report the normal unreachable error if DNS fails.
    }
  }
  return null
}

export async function testProvider(
  provider: 'anthropic' | 'deepgram' | 'clerk' | 'github',
  key: string,
  extra: string,
  fetchImpl: Fetch = fetch,
): Promise<KeyTestResult> {
  if (!key) return { ok: false, message: 'Paste a key first' }
  try {
    switch (provider) {
      case 'anthropic': {
        const res = await fetchImpl('https://api.anthropic.com/v1/models?limit=1', {
          headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          signal: AbortSignal.timeout(10_000),
        })
        if (res.ok) return { ok: true, message: 'Anthropic accepted the key' }
        return { ok: false, message: rejected('Anthropic', res.status) }
      }
      case 'deepgram': {
        const res = await fetchImpl('https://api.deepgram.com/v1/projects', {
          headers: { Authorization: `Token ${key}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (res.ok) return { ok: true, message: 'Deepgram accepted the key' }
        return { ok: false, message: rejected('Deepgram', res.status) }
      }
      case 'clerk': {
        if (!/^sk_(test|live)_/.test(key)) {
          return { ok: false, message: 'A Clerk secret key starts with sk_test_ or sk_live_' }
        }
        const res = await fetchImpl('https://api.clerk.com/v1/users?limit=1', {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) return { ok: false, message: rejected('Clerk', res.status) }
        const pk = extra.trim()
        if (pk && pk.slice(3, 7) !== key.slice(3, 7)) {
          return {
            ok: false,
            message:
              'The keys are from different Clerk instances: use both from Development, or both from Production',
          }
        }
        return { ok: true, message: 'Clerk accepted the secret key' }
      }
      case 'github': {
        const org = extra.trim()
        if (!org) return { ok: false, message: 'Enter the GitHub organization first' }
        const res = await fetchImpl(`https://api.github.com/orgs/${encodeURIComponent(org)}`, {
          headers: {
            Authorization: `Bearer ${key}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'hotsauce-setup',
          },
          signal: AbortSignal.timeout(10_000),
        })
        if (res.status === 404) {
          return { ok: false, message: `GitHub can’t find the organization ${org} with this token` }
        }
        if (!res.ok) return { ok: false, message: rejected('GitHub', res.status) }
        return { ok: true, message: `The token can reach ${org}` }
      }
    }
  } catch (err) {
    const timedOut = (err as Error).name === 'TimeoutError'
    return {
      ok: false,
      message: timedOut
        ? 'The provider didn’t answer within 10 seconds; try again'
        : 'Couldn’t reach the provider from this server; check its internet access',
    }
  }
}

function rejected(name: string, status: number): string {
  if (status === 401 || status === 403)
    return `${name} rejected the key (${status}): check you copied all of it`
  if (status === 429) return `${name} is rate limiting this server; try again in a minute`
  return `${name} answered ${status}; try again`
}

/** Forgejo: the token can see the organization (GET /api/v1/orgs/:org). */
export async function testForgejo(
  url: string,
  org: string,
  token: string,
  fetchImpl: Fetch = fetch,
): Promise<KeyTestResult> {
  if (!url.trim()) return { ok: false, message: 'Enter the Forgejo address first' }
  if (!org.trim()) return { ok: false, message: 'Enter the Forgejo organization first' }
  if (!token) return { ok: false, message: 'Paste a token first' }
  const base = url.trim().replace(/\/+$/, '')
  const blocked = await blockedInternalHost(base, fetchImpl === fetch)
  if (blocked) return { ok: false, message: blocked }
  try {
    const res = await fetchImpl(`${base}/api/v1/orgs/${encodeURIComponent(org.trim())}`, {
      headers: { Authorization: `token ${token}`, Accept: 'application/json' },
      // A redirect must not carry the token somewhere else.
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 404) {
      return { ok: false, message: `Forgejo can’t find the organization ${org} with this token` }
    }
    if (!res.ok) return { ok: false, message: rejected('Forgejo', res.status) }
    return { ok: true, message: `The token can reach ${org}` }
  } catch (err) {
    return { ok: false, message: unreachable(err, 'the Forgejo server') }
  }
}

/**
 * A storage bucket: writes, reads back and deletes one small object, so a key that can list but
 * not write (or the wrong bucket or region) fails here instead of on the first upload.
 */
export async function testStorage(
  opts: {
    endpoint: string
    region: string
    accountId: string
    accessKeyId: string
    bucket: string
    secretAccessKey: string
  },
  fetchImpl: Fetch = fetch,
): Promise<KeyTestResult> {
  const endpoint =
    opts.endpoint.trim() || (opts.accountId.trim() ? r2Endpoint(opts.accountId.trim()) : '')
  if (!endpoint) return { ok: false, message: 'Enter the account ID (R2) or endpoint first' }
  const blocked = await blockedInternalHost(endpoint, fetchImpl === fetch)
  if (blocked) return { ok: false, message: blocked }
  if (!opts.accessKeyId.trim() || !opts.bucket.trim()) {
    return { ok: false, message: 'Enter the access key ID and bucket first' }
  }
  if (!opts.secretAccessKey) return { ok: false, message: 'Paste the secret access key first' }
  const s3 = new S3Client({
    endpoint,
    region: opts.region.trim() || 'auto',
    bucket: opts.bucket.trim(),
    accessKeyId: opts.accessKeyId.trim(),
    secretAccessKey: opts.secretAccessKey,
    fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      fetchImpl(input, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      })) as Fetch,
  })
  const key = `.hotsauce-test/${Date.now().toString(36)}`
  const body = new TextEncoder().encode('ok')
  try {
    await s3.put(key, body, body.length, 'text/plain')
    const back = await s3.get(key)
    if (!back)
      return { ok: false, message: 'The bucket took a test file but couldn’t read it back' }
    await back.body.cancel()
    await s3.delete(key)
    return { ok: true, message: `Wrote, read and deleted a test file in ${opts.bucket.trim()}` }
  } catch (err) {
    if (err instanceof S3Error) {
      if (err.status === 404) return { ok: false, message: `No bucket ${opts.bucket} there` }
      if (err.status === 301 || err.status === 400) {
        return {
          ok: false,
          message: `The bucket answered ${err.status}: check the region and endpoint`,
        }
      }
      return { ok: false, message: rejected('The bucket', err.status) }
    }
    return { ok: false, message: unreachable(err, 'the storage service') }
  }
}

function unreachable(err: unknown, what: string): string {
  return (err as Error).name === 'TimeoutError'
    ? `${what} didn’t answer within 10 seconds; try again`
    : `Couldn’t reach ${what} from this server; check the address`
}
