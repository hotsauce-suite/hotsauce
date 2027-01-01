import { z } from 'zod'
import { blockedInternalHost } from './test-keys.js'

/**
 * Moving an instance to a new address from Settings (docs/PLAN-change-address.md). The pure parts:
 * the saved move, how it sits over the environment, the Clerk key a new address needs, and the
 * live checklist an admin works through before switching.
 */

export const AddressMoveSchema = z.object({
  /** The address the instance moved to, as an origin (https://hotsauce.acme.org). */
  url: z.string().url(),
  /** Hosts it used to live at, added by moves made here. Pages there forward to `url`. */
  oldHosts: z.array(z.string()).default([]),
  /** The Clerk publishable key for the new address ('' = keep the current one). */
  clerkPublishableKey: z.string().trim().default(''),
  /** Email domains explicitly added during address moves (wins alongside env ALLOWED_EMAIL_DOMAINS). */
  addedEmailDomains: z.array(z.string()).optional(),
  movedAt: z.string(),
})
export type AddressMove = z.infer<typeof AddressMoveSchema>

/**
 * A move armed before Clerk's domain change. Clerk's change signs everyone out at once, admins
 * too, so nobody could press Switch afterwards: the server watches Clerk instead and switches by
 * itself the moment Clerk answers at the new address.
 */
export const PendingMoveSchema = z.object({
  url: z.string().url(),
  clerkPublishableKey: z.string(),
  /** Where Clerk will answer once moved (from the key). */
  clerkHost: z.string(),
  allowEmailDomain: z.boolean().default(false),
  since: z.string(),
  /** Why the switch couldn't be applied when Clerk moved; it stops trying until called off. */
  error: z.string().optional(),
})
export type PendingMove = z.infer<typeof PendingMoveSchema>

const csv = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

/** An address's origin, lowercased and without a trailing slash; null when it isn't https (or local http). */
export function normalizeAddress(input: string): string | null {
  const raw = input.trim()
  if (!raw) return null
  let url: URL
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return null
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null
  if (url.username || url.password) return null
  if (!local && !url.hostname.includes('.')) return null
  return url.origin.toLowerCase()
}

/**
 * The environment values a saved move overrides (R5). A move made here wins over the host's
 * PUBLIC_URL, LEGACY_HOSTS, CLERK_PUBLISHABLE_KEY, and any email domain explicitly added by the
 * move; everything else keeps "the environment always wins".
 */
export function addressEnv(
  move: AddressMove | null,
  env: Record<string, string | undefined>,
): Record<string, string> {
  if (!move) return {}
  const host = new URL(move.url).hostname.toLowerCase()
  const old = [...new Set([...csv(env.LEGACY_HOSTS), ...move.oldHosts.map((h) => h.toLowerCase())])]
  const out: Record<string, string> = {
    PUBLIC_URL: move.url,
    LEGACY_HOSTS: old.filter((h) => h !== host).join(','),
  }
  if (move.clerkPublishableKey) out.CLERK_PUBLISHABLE_KEY = move.clerkPublishableKey
  const envDomains = csv(env.ALLOWED_EMAIL_DOMAINS)
  const addedDomains = (move.addedEmailDomains ?? [])
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
  if (envDomains.length > 0 && addedDomains.length > 0) {
    out.ALLOWED_EMAIL_DOMAINS = [...new Set([...envDomains, ...addedDomains])].join(',')
  }
  return out
}

/** The Frontend API host a Clerk publishable key names (`pk_live_` + base64 of `<host>$`). */
export function clerkFrontendHost(key: string): string | null {
  const m = /^pk_(live|test)_([A-Za-z0-9+/=_-]+)$/.exec(key.trim())
  if (!m?.[2]) return null
  let text: string
  try {
    text = Buffer.from(m[2], 'base64').toString('utf8')
  } catch {
    return null
  }
  if (!text.endsWith('$')) return null
  const host = text.slice(0, -1)
  return /^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(host) ? host.toLowerCase() : null
}

export type ClerkKeyKind = 'live' | 'test' | 'none' | 'other'

export function clerkKeyKind(key: string | undefined): ClerkKeyKind {
  if (!key) return 'none'
  if (!clerkFrontendHost(key)) return 'other'
  return key.startsWith('pk_live_') ? 'live' : 'test'
}

/**
 * The publishable key the new address needs (R3). A development key works anywhere, so it stays.
 * A production key whose Frontend API is `clerk.<current host>` moves to `clerk.<new host>`.
 * Anything else can't be worked out: null, and the admin pastes the key Clerk shows.
 */
export function predictClerkKey(
  currentKey: string | undefined,
  currentUrl: string,
  newUrl: string,
): { key: string; frontendHost: string | null } | null {
  const kind = clerkKeyKind(currentKey)
  if (kind === 'none') return null
  if (kind === 'test') return { key: currentKey ?? '', frontendHost: null }
  if (kind !== 'live') return null
  const frontend = clerkFrontendHost(currentKey ?? '')
  const currentHost = new URL(currentUrl).hostname.toLowerCase()
  if (frontend !== `clerk.${currentHost}`) return null
  const next = `clerk.${new URL(newUrl).hostname.toLowerCase()}`
  return { key: `pk_live_${Buffer.from(`${next}$`).toString('base64')}`, frontendHost: next }
}

/** The email domain an address most likely belongs to: its last two labels (three for co.uk-style). */
export function emailDomainOf(url: string): string | null {
  const host = new URL(url).hostname.toLowerCase()
  // An IP address or a one-word name (localhost) is no one's email domain.
  if (host.startsWith('[') || /^[\d.]+$/.test(host) || !host.includes('.')) return null
  const labels = host.split('.')
  const twoPart = /^(co|com|org|net|ac|gov|edu)$/.test(labels.at(-2) ?? '') && labels.length > 2
  return labels.slice(twoPart ? -3 : -2).join('.')
}

export type CheckState = 'ok' | 'todo' | 'fail' | 'manual'

export interface AddressCheck {
  id: 'address' | 'reaches' | 'clerk' | 'google' | 'turnstile' | 'signin' | 'after'
  state: CheckState
  title: string
  detail: string
  /** A value to copy into another service. */
  copy?: string
  /** Where to go to do it. */
  link?: string
}

export interface AddressCheckResult {
  url: string | null
  checks: AddressCheck[]
  /** The Clerk key the switch will use, when it could be worked out. */
  clerkPublishableKey: string | null
  /** Whether a key has to be pasted before switching. */
  needsClerkKey: boolean
  emailDomain: string | null
  /** Whether the new address's email domain may sign in already. */
  emailDomainAllowed: boolean
  /** The address reaches this server: a switch could go ahead. */
  ready: boolean
  /**
   * Sign-in already works at the new address (Clerk has moved, or needs no move): switch now.
   * When false but `ready`, the switch is armed and happens when Clerk moves.
   */
  signInReady: boolean
  /** Where Clerk will answer for the new address, when known. */
  clerkHost: string | null
}

export interface CheckInputs {
  input: string
  currentUrl: string
  currentClerkKey: string | undefined
  /** Clerk is the sign-in (not dev or setup mode). */
  clerk: boolean
  instanceId: string
  allowedDomains: string[]
  turnstile: boolean
  fetch: typeof fetch
  timeoutMs?: number
}

async function getJson(
  f: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<{ ok: true; status: number; body: unknown } | { ok: false; error: string }> {
  const blocked = await blockedInternalHost(url, f === fetch)
  if (blocked) return { ok: false, error: blocked }
  try {
    const res = await f(url, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    // Small answers only: this fetches an address an admin typed.
    const length = Number(res.headers.get('content-length') ?? '0')
    const body = length > 256 * 1024 ? null : await res.json().catch(() => null)
    return { ok: true, status: res.status, body }
  } catch (err) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause
    return { ok: false, error: cause?.code ?? cause?.message ?? (err as Error).message }
  }
}

function reachFailure(host: string, error: string): string {
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(error)) {
    return `${host} doesn’t exist on the internet yet. Add a DNS record for it that points at this server (the same kind of record the current address has), then check again. New records can take a few minutes.`
  }
  if (/CERT|SSL|TLS|self.signed|altname/i.test(error)) {
    return `${host} reaches a server, but its security certificate isn’t ready. Add ${host} to your host’s custom domains (on Fly: fly certs add ${host}) and wait a minute.`
  }
  if (/timeout|abort/i.test(error)) {
    return `${host} didn’t answer within a few seconds. Check its DNS record points at this server.`
  }
  return `${host} couldn’t be reached (${error}). Check its DNS record and certificate.`
}

/** The live checklist for moving to `input` (R1). Network checks run in parallel. */
export async function checkAddress(o: CheckInputs): Promise<AddressCheckResult> {
  const timeout = o.timeoutMs ?? 8000
  const url = normalizeAddress(o.input)
  const current = new URL(o.currentUrl).origin.toLowerCase()
  const empty = {
    clerkPublishableKey: null,
    needsClerkKey: false,
    emailDomain: null,
    emailDomainAllowed: false,
    ready: false,
    signInReady: false,
    clerkHost: null,
  }
  if (!url) {
    return {
      url: null,
      ...empty,
      checks: [
        {
          id: 'address',
          state: 'fail',
          title: 'A web address',
          detail: 'Type the full new address, like hotsauce.example.com.',
        },
      ],
    }
  }
  if (url === current) {
    return {
      url,
      ...empty,
      checks: [
        {
          id: 'address',
          state: 'fail',
          title: 'A new address',
          detail: 'That’s the address Hotsauce already uses.',
        },
      ],
    }
  }
  const host = new URL(url).host
  const hostname = new URL(url).hostname
  const checks: AddressCheck[] = [
    { id: 'address', state: 'ok', title: 'A new address', detail: url },
  ]

  const prediction = o.clerk ? predictClerkKey(o.currentClerkKey, current, url) : null
  const clerkHost = prediction?.frontendHost ?? null

  const [probe, clerkEnv] = await Promise.all([
    getJson(o.fetch, `${url}/api/org/address-probe`, timeout),
    clerkHost ? getJson(o.fetch, `https://${clerkHost}/v1/environment`, timeout) : null,
  ])

  // Reaches this same server.
  if (!probe.ok) {
    checks.push({
      id: 'reaches',
      state: 'todo',
      title: 'The new address reaches this server',
      detail: reachFailure(host, probe.error),
      copy: hostname,
    })
  } else {
    const id = (probe.body as { id?: unknown } | null)?.id
    checks.push(
      id === o.instanceId
        ? {
            id: 'reaches',
            state: 'ok',
            title: 'The new address reaches this server',
            detail: url.startsWith('https:')
              ? `${host} answers, with a valid certificate, and it’s this server.`
              : `${host} answers, and it’s this server.`,
          }
        : {
            id: 'reaches',
            state: 'fail',
            title: 'The new address reaches this server',
            detail:
              probe.status >= 300 && probe.status < 400
                ? `${host} forwards somewhere else. Point its DNS record straight at this server.`
                : `${host} answers, but it’s a different server${typeof id === 'string' ? ' (another Hotsauce)' : ''}. Point its DNS record at this server.`,
          },
    )
  }

  // Sign-in (Clerk).
  let clerkKey: string | null = null
  let needsClerkKey = false
  if (o.clerk) {
    const kind = clerkKeyKind(o.currentClerkKey)
    if (kind === 'test') {
      clerkKey = o.currentClerkKey ?? null
      checks.push({
        id: 'clerk',
        state: 'ok',
        title: 'Sign-in moves with it',
        detail:
          'Your Clerk development instance works at any address, so sign-in needs no change. (Add the new address to its allowed origins if you set any.)',
      })
    } else if (prediction && clerkHost && clerkEnv) {
      clerkKey = prediction.key
      const home = (
        clerkEnv.ok
          ? (clerkEnv.body as { display_config?: { home_url?: unknown } } | null)?.display_config
              ?.home_url
          : null
      ) as string | null | undefined
      const homeHost = typeof home === 'string' ? safeHost(home) : null
      const moved = clerkEnv.ok && clerkEnv.status === 200 && homeHost === hostname
      checks.push(
        moved
          ? {
              id: 'clerk',
              state: 'ok',
              title: 'Sign-in (Clerk) has moved',
              detail: `Clerk answers at ${clerkHost} and knows ${host} as its home. The switch uses the new key, worked out for you.`,
            }
          : {
              id: 'clerk',
              state: 'todo',
              title: 'Move sign-in (Clerk) to the new address',
              detail: `In the Clerk dashboard open your production instance → Domains → Danger zone → Change domain, and enter ${hostname} (choose “secondary” when ${hostname} is a subdomain of a domain whose own address runs another Clerk app). Add the DNS records Clerk lists, not proxied. Clerk signs everyone out when you confirm, you included, so first press “Switch when Clerk moves” below: Hotsauce then switches by itself within seconds of Clerk answering at ${clerkHost}.`,
              copy: hostname,
              link: 'https://dashboard.clerk.com/last-active?path=domains',
            },
      )
    } else {
      needsClerkKey = true
      checks.push({
        id: 'clerk',
        state: 'todo',
        title: 'Move sign-in (Clerk) to the new address',
        detail:
          'Change your Clerk production instance’s domain (Domains → Danger zone → Change domain), add the DNS records it lists, then paste the new publishable key from API keys below.',
        copy: hostname,
        link: 'https://dashboard.clerk.com/last-active?path=domains',
      })
    }
    if (kind !== 'test') {
      const callback = `https://${clerkHost ?? `clerk.${hostname}`}/v1/oauth_callback`
      checks.push({
        id: 'google',
        state: 'manual',
        title: 'Google sign-in knows the new address',
        detail:
          'Only if you use your own Google OAuth client in Clerk (for Google Calendar, say): add this to its Authorized redirect URIs in Google Cloud → Credentials. Clerk’s shared Google credentials need nothing.',
        copy: callback,
        link: 'https://console.cloud.google.com/apis/credentials',
      })
    }
  }

  if (o.turnstile) {
    checks.push({
      id: 'turnstile',
      state: 'manual',
      title: 'Booking links and forms accept the new address',
      detail:
        'Add the new address to your Cloudflare Turnstile widget’s hostnames, or its check fails on booking pages and public forms.',
      copy: hostname,
      link: 'https://dash.cloudflare.com/?to=/:account/turnstile',
    })
  }

  const emailDomain = emailDomainOf(url)
  const emailDomainAllowed =
    !!emailDomain && o.allowedDomains.map((d) => d.toLowerCase()).includes(emailDomain)
  checks.push({
    id: 'signin',
    state: 'ok',
    title: 'Who can sign in',
    detail: !emailDomain
      ? `Sign-in stays open to ${o.allowedDomains.join(', ') || 'the same people'}.`
      : emailDomainAllowed
        ? `${emailDomain} addresses may already sign in.`
        : `Sign-in stays open to ${o.allowedDomains.join(', ') || 'the same people'}. If your team’s email moved to ${emailDomain} too, tick the box below to let those addresses in.`,
  })

  checks.push({
    id: 'after',
    state: 'manual',
    title: 'After switching',
    detail: `The old address keeps forwarding, and the Mac app, browser extensions and tools using a Hotsauce token carry on. AI tools connected by signing in (Claude, ChatGPT, chat apps and the like) must be added again with ${url}/mcp: they won't sign in at the old address. Everyone signs in once more. Point any uptime monitors at ${url}/api/health and ${url}/api/health/backup.`,
  })

  const must = checks.filter((c) => c.id === 'address' || c.id === 'reaches')
  const clerkCheck = checks.find((c) => c.id === 'clerk')
  return {
    url,
    checks,
    clerkPublishableKey: clerkKey,
    needsClerkKey,
    emailDomain,
    emailDomainAllowed,
    ready: must.every((c) => c.state === 'ok'),
    signInReady: !clerkCheck || clerkCheck.state === 'ok',
    clerkHost,
  }
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}
