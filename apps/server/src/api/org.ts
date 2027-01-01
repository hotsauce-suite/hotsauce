import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'
import { CLOUDFLARE_MEDIA, CLOUDFLARE_REPOS, loadConfig } from '../config.js'
import { randomToken } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import {
  type AddressCheckResult,
  checkAddress,
  clerkFrontendHost,
  clerkKeyKind,
  emailDomainOf,
} from '../org/address.js'
import { ASSET_TYPES, BrandPatchSchema, FONT_CHOICES, MAX_ASSET_BYTES } from '../org/brand.js'
import { type FontWeight, isBrandFamily } from '../org/brandFonts.js'
import { clerkHasMoved, type PendingWatch, saveMove, watchPendingMove } from '../org/move.js'
import { type OrgSettings, SECRET_NAMES, type SecretName } from '../org/store.js'
import { testForgejo, testProvider, testStorage } from '../org/test-keys.js'
import { requestClientIp } from './booking.js'
import type { AppDeps, AppEnv } from './env.js'
import { valid } from './validate.js'

/**
 * The organization: setup wizard, Settings → Organization, and the public brand kit
 * (ARCHITECTURE §11).
 *
 * - `/api/org/*` is public: the brand and its logo, which the sign-in page shows.
 * - `/api/setup/*` works only while the instance is in setup mode, and only with the one-time
 *   setup token (header `x-setup-token`), which the server prints in its log at startup.
 * - `/api/admin/org/*` is the same editor for an admin once the instance is running.
 */

export const SETUP_TOKEN_HEADER = 'x-setup-token'

const domainRe = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/
const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const listOf = (re: RegExp, what: string) =>
  z
    .union([z.string(), z.array(z.string())])
    .transform((v) =>
      (Array.isArray(v) ? v : v.split(/[,\s]+/))
        .map((x) => x.trim().toLowerCase().replace(/^@/, ''))
        .filter(Boolean),
    )
    .refine((xs) => xs.every((x) => re.test(x)), `Every entry must be a valid ${what}`)
    .transform((xs) => [...new Set(xs)])

const SettingsPatch = z
  .object({
    orgName: z.string().trim().max(80),
    productName: z.string().trim().max(40),
    allowedDomains: listOf(domainRe, 'domain, like example.com'),
    allowedEmails: listOf(emailRe, 'email address'),
    adminEmails: listOf(emailRe, 'email address'),
    clerkPublishableKey: z
      .string()
      .trim()
      .refine((k) => k === '' || /^pk_(test|live)_[A-Za-z0-9+/=_-]+$/.test(k), {
        message: 'A Clerk publishable key starts with pk_test_ or pk_live_',
      }),
    hostKind: z.enum(['local', 'github', 'forgejo']),
    githubOrg: z
      .string()
      .trim()
      .refine((s) => s === '' || /^[A-Za-z0-9-]{1,39}$/.test(s), 'Not a GitHub organization name'),
    forgejoUrl: z
      .string()
      .trim()
      .refine(
        (u) => u === '' || /^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(u),
        'Use the full address, like https://git.example.com',
      )
      .transform((u) => u.replace(/\/+$/, '')),
    forgejoOrg: z
      .string()
      .trim()
      .refine((s) => s === '' || /^[A-Za-z0-9._-]{1,40}$/.test(s), 'Not an organization name'),
    s3Endpoint: z
      .string()
      .trim()
      .refine(
        (u) => u === '' || /^https?:\/\/[^\s]+$/.test(u),
        'Use the full address, like https://s3.us-east-1.amazonaws.com',
      )
      .transform((u) => u.replace(/\/+$/, '')),
    s3Region: z.string().trim().max(40),
    r2AccountId: z.string().trim(),
    r2AccessKeyId: z.string().trim(),
    r2Bucket: z.string().trim(),
    keepAudio: z.boolean(),
    chatUrl: z
      .string()
      .trim()
      .refine((u) => u === '' || /^https:\/\/[^\s]+$/.test(u), 'Use a full https:// link'),
    stepsDone: z.array(z.string().max(40)).max(20),
    /** Marks one wizard step done, added to the saved list (so two quick steps can't race). */
    addStepDone: z.string().max(40),
    /** Secrets to save; an empty string removes one. Never echoed back. */
    secrets: z.partialRecord(z.enum(SECRET_NAMES), z.string().max(4000)),
  })
  .partial()
  .strict()

const TestBody = z.object({ key: z.string().max(4000).optional(), extra: z.string().optional() })
const httpUrl = z
  .string()
  .max(500)
  .refine((u) => u === '' || /^https?:\/\/[^\s]+$/.test(u), 'Use a full http(s):// address')
const ForgejoTestBody = z.object({
  key: z.string().max(4000).optional(),
  url: httpUrl.optional(),
  org: z.string().max(100).optional(),
})
const StorageTestBody = z.object({
  key: z.string().max(4000).optional(),
  endpoint: httpUrl.optional(),
  region: z.string().max(40).optional(),
  accountId: z.string().max(100).optional(),
  accessKeyId: z.string().max(200).optional(),
  bucket: z.string().max(100).optional(),
})

/** The editor's view: settings, which secrets are set (last four characters only), env overrides. */
function stateOf(deps: AppDeps) {
  const { org, brand, config } = deps
  const settings = org.settings()
  const secrets = Object.fromEntries(SECRET_NAMES.map((n) => [n, org.secretStatus(n)])) as Record<
    SecretName,
    ReturnType<typeof org.secretStatus>
  >
  const env = deps.org.env
  return {
    settings,
    secrets,
    // 'cloudflare': the disk is temporary, so the wizard offers only GitHub and R2.
    platform: config.HOTSAUCE_PLATFORM,
    // Settings the environment sets win over the saved ones; the editor shows them as locked.
    lockedByEnv: {
      orgName: Boolean(env.ORG_NAME),
      productName: Boolean(env.PRODUCT_NAME),
      allowedDomains: Boolean(env.ALLOWED_EMAIL_DOMAINS),
      allowedEmails: Boolean(env.ALLOWED_EMAILS),
      adminEmails: Boolean(env.ADMIN_EMAILS),
      clerkPublishableKey: Boolean(env.CLERK_PUBLISHABLE_KEY),
      hostKind: Boolean(env.HOST_KIND),
      chatUrl: Boolean(env.CHAT_URL),
      githubOrg: Boolean(env.GITHUB_ORG),
      forgejoUrl: Boolean(env.FORGEJO_URL),
      forgejoOrg: Boolean(env.FORGEJO_ORG),
      s3Endpoint: Boolean(env.S3_ENDPOINT),
      s3Region: Boolean(env.S3_ENDPOINT),
      r2AccountId: Boolean(env.R2_ACCOUNT_ID || env.S3_ENDPOINT),
      r2AccessKeyId: Boolean(env.R2_ACCESS_KEY_ID || env.S3_ACCESS_KEY_ID),
      r2Bucket: Boolean(env.R2_BUCKET || env.S3_BUCKET),
      keepAudio: Boolean(env.KEEP_AUDIO),
    },
    effective: {
      orgName: config.ORG_NAME,
      productName: config.PRODUCT_NAME,
      allowedDomains: config.ALLOWED_EMAIL_DOMAINS,
      allowedEmails: config.ALLOWED_EMAILS,
      adminEmails: config.ADMIN_EMAILS,
      hostKind: config.HOST_KIND,
      ai: config.LLM_PROVIDER !== 'none',
      transcription: config.ASR_PROVIDER !== 'none',
      publicUrl: config.PUBLIC_URL,
    },
    address: addressState(deps),
    brand: brand.get(),
    fontChoices: FONT_CHOICES,
    setupMode: config.AUTH_MODE === 'setup',
    // What finishing still needs (empty when ready).
    missing: missingForFinish(deps),
  }
}

function saveSettings(deps: AppDeps, body: unknown): OrgSettings {
  const parsed = SettingsPatch.safeParse(body)
  if (!parsed.success) {
    throw new HotsauceError('bad_request', parsed.error.issues[0]?.message ?? 'Invalid settings', {
      details: parsed.error.issues,
    })
  }
  const { secrets, addStepDone, ...rest } = parsed.data
  if (addStepDone) {
    const done = rest.stepsDone ?? deps.org.settings().stepsDone
    rest.stepsDone = done.includes(addStepDone) ? done : [...done, addStepDone].slice(-20)
  }
  for (const [name, value] of Object.entries(secrets ?? {})) {
    deps.org.saveSecret(name as SecretName, value)
  }
  return deps.org.saveSettings(rest)
}

/** What finishing needs; each missing item is one line the wizard can show. */
export function missingForFinish(deps: AppDeps): string[] {
  const s = deps.org.settings()
  const env = deps.org.env
  const missing: string[] = []
  if (!(s.orgName || env.ORG_NAME)) missing.push('Your organization’s name')
  if (!(s.allowedDomains.length || env.ALLOWED_EMAIL_DOMAINS)) {
    missing.push('At least one email domain that may sign in')
  }
  if (!(s.adminEmails.length || env.ADMIN_EMAILS)) missing.push('At least one admin email')
  if (!(s.clerkPublishableKey || env.CLERK_PUBLISHABLE_KEY)) missing.push('Clerk publishable key')
  if (!deps.org.effectiveSecret('CLERK_SECRET_KEY')) missing.push('Clerk secret key')
  if (s.hostKind === 'github' && !(s.githubOrg && deps.org.effectiveSecret('GITHUB_TOKEN'))) {
    missing.push('GitHub organization and token (or choose “On this server”)')
  }
  if (
    s.hostKind === 'forgejo' &&
    !(s.forgejoUrl && s.forgejoOrg && deps.org.effectiveSecret('FORGEJO_TOKEN'))
  ) {
    missing.push('Forgejo address, organization and token (or choose “On this server”)')
  }
  const r2 = partialR2(deps)
  if (r2) missing.push(r2)
  if ((env.HOTSAUCE_PLATFORM ?? '') === 'cloudflare') {
    if ((env.HOST_KIND ?? s.hostKind) === 'local') missing.push(CLOUDFLARE_REPOS)
    const r2Set = Boolean(
      env.R2_BUCKET ||
        env.S3_BUCKET ||
        ((s.r2AccountId || s.s3Endpoint) && s.r2AccessKeyId && s.r2Bucket),
    )
    if (!r2Set && env.AUDIO_STORE !== 'none') missing.push(CLOUDFLARE_MEDIA)
  }
  // Every admin must be able to sign in. The environment's lists win, as they will at startup.
  const list = (v: string | undefined) =>
    (v ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean)
  const domains = env.ALLOWED_EMAIL_DOMAINS ? list(env.ALLOWED_EMAIL_DOMAINS) : s.allowedDomains
  const admins = env.ADMIN_EMAILS ? list(env.ADMIN_EMAILS) : s.adminEmails
  const invited = env.ALLOWED_EMAILS ? list(env.ALLOWED_EMAILS) : s.allowedEmails
  for (const email of admins) {
    if (!domains.includes(email.split('@')[1] ?? '') && !invited.includes(email)) {
      missing.push(`${email} isn’t in an allowed domain, so it couldn’t sign in`)
    }
  }
  return missing
}

/**
 * Settings → Organization → Address (docs/PLAN-change-address.md R7): where the instance lives,
 * the addresses that forward to it, and a move waiting on Clerk.
 */
function addressState(deps: AppDeps) {
  const { config, org } = deps
  const s = org.settings()
  const envOld = (org.env.LEGACY_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
  return {
    url: new URL(config.PUBLIC_URL).origin,
    oldHosts: config.LEGACY_HOSTS.map((host) => ({
      host,
      setBy: envOld.includes(host.toLowerCase()) ? ('host' as const) : ('settings' as const),
    })),
    /** The address in use came from a move made here, over the environment's PUBLIC_URL. */
    movedHere: Boolean(s.addressMove),
    envUrl: org.env.PUBLIC_URL ?? null,
    clerkKey: config.AUTH_MODE === 'clerk' ? clerkKeyKind(config.CLERK_PUBLISHABLE_KEY) : 'none',
    pending: s.addressPending
      ? {
          url: s.addressPending.url,
          clerkHost: s.addressPending.clerkHost,
          since: s.addressPending.since,
          error: s.addressPending.error ?? null,
        }
      : null,
  }
}

const AddressBody = z.object({
  url: z.string().max(300),
  clerkPublishableKey: z
    .string()
    .trim()
    .max(300)
    .refine((k) => k === '' || /^pk_(test|live)_[A-Za-z0-9+/=_-]+$/.test(k), {
      message: 'A Clerk publishable key starts with pk_test_ or pk_live_',
    })
    .optional(),
})
const MoveBody = AddressBody.extend({
  allowEmailDomain: z.boolean().default(false),
  /** 'now', or arm the move and switch when Clerk answers at the new address. */
  when: z.enum(['now', 'when-clerk-moves']).default('now'),
})

async function runAddressCheck(
  deps: AppDeps,
  body: z.infer<typeof AddressBody>,
): Promise<AddressCheckResult> {
  const { config, org } = deps
  const pasted = body.clerkPublishableKey?.trim() || ''
  const result = await checkAddress({
    input: body.url,
    currentUrl: config.PUBLIC_URL,
    currentClerkKey: config.CLERK_PUBLISHABLE_KEY,
    clerk: config.AUTH_MODE === 'clerk',
    instanceId: org.instanceId(),
    allowedDomains: config.ALLOWED_EMAIL_DOMAINS,
    turnstile: Boolean(config.TURNSTILE_SITE_KEY),
    fetch: deps.addressFetch,
  })
  if (pasted && result.url && config.AUTH_MODE === 'clerk') {
    // A pasted key wins; it says where Clerk will answer, so sign-in is checked there.
    const url = result.url
    const live = pasted.startsWith('pk_live_')
    const host = live ? clerkFrontendHost(pasted) : null
    if (live && !host) {
      throw new HotsauceError('bad_request', 'That doesn’t look like a whole Clerk publishable key')
    }
    const moved = host ? await clerkHasMoved(deps.addressFetch, host, url) : true
    const checks = result.checks.map((c) =>
      c.id !== 'clerk'
        ? c
        : moved
          ? {
              ...c,
              state: 'ok' as const,
              title: 'Sign-in (Clerk) is ready',
              detail: host
                ? `Clerk answers at ${host} and knows the new address as its home.`
                : 'A development key works at any address.',
            }
          : {
              ...c,
              state: 'todo' as const,
              detail: `Clerk doesn’t answer at ${host} for the new address yet. Change the domain in Clerk after pressing “Switch when Clerk moves”.`,
            },
    )
    return {
      ...result,
      checks,
      clerkPublishableKey: pasted,
      needsClerkKey: false,
      signInReady: moved,
      clerkHost: host,
    }
  }
  return result
}

const watches = new WeakMap<object, PendingWatch>()

/**
 * The one watcher per server for a move waiting on Clerk (main.ts starts it at startup; arming
 * nudges it). It idles while nothing is pending.
 */
export function startPendingMoveWatch(deps: AppDeps): PendingWatch {
  const known = watches.get(deps.org)
  if (known) return known
  const watch = watchPendingMove({
    org: deps.org,
    currentUrl: deps.config.PUBLIC_URL,
    fetch: deps.addressFetch,
    problems: () => nextConfigProblems(deps),
    restart: () => deps.restart?.(),
    emailDomain: emailDomainOf,
  })
  watches.set(deps.org, watch)
  return watch
}

/** Some R2 values but not all four: without the rest, video would quietly go to the disk. */
function partialR2(deps: AppDeps): string | null {
  const s = deps.org.settings()
  const where = s.s3Endpoint || s.r2AccountId
  const r2 = [where, s.r2AccessKeyId, s.r2Bucket].filter(Boolean).length
  if (r2 > 0 && (r2 < 3 || !deps.org.effectiveSecret('R2_SECRET_ACCESS_KEY'))) {
    return 'All the storage bucket values: account ID or endpoint, access key ID, secret and bucket (or clear them to keep videos and audio on this server’s disk)'
  }
  return null
}

/**
 * The configuration the server would start with after a restart, checked before restarting: a
 * restart into a config that doesn't load would leave the instance down until someone edits the
 * volume by hand. Returns the problems, empty when it would start.
 */
export function nextConfigProblems(deps: AppDeps): string[] {
  const r2 = partialR2(deps)
  if (r2) return [r2]
  try {
    loadConfig(deps.org.runtimeEnv({ asIfComplete: true }))
    return []
  } catch (err) {
    return (err as Error).message
      .split('\n')
      .slice(1)
      .map((l) => l.trim())
      .filter(Boolean)
  }
}

/** GitHub-hosted spaces need a webhook secret; make one the first time it's needed. */
function ensureWebhookSecret(deps: AppDeps): void {
  const s = deps.org.settings()
  if (s.hostKind === 'github' && !deps.org.effectiveSecret('WEBHOOK_SECRET')) {
    deps.org.saveSecret('WEBHOOK_SECRET', randomToken(32))
  }
}

function editorRoutes(deps: AppDeps, opts: { onSaved: () => void; validate: boolean }) {
  return new Hono<AppEnv>()
    .get('/state', (c) => c.json(stateOf(deps)))
    .put('/settings', async (c) => {
      const body = await c.req.json().catch(() => ({}))
      // On a running instance saved settings apply at the next restart, whatever causes it (a
      // deploy, a crash), so a save that the server couldn't start with is undone at once.
      const before = opts.validate ? deps.org.snapshot() : null
      saveSettings(deps, body)
      opts.onSaved()
      if (before) {
        ensureWebhookSecret(deps)
        const problems = nextConfigProblems(deps)
        if (problems.length > 0) {
          deps.org.restore(before)
          throw new HotsauceError(
            'bad_request',
            `Not saved: the server wouldn’t start with this: ${problems.join('; ')}`,
            {
              details: { problems },
            },
          )
        }
      }
      return c.json(stateOf(deps))
    })
    .put('/brand', async (c) => {
      const parsed = BrandPatchSchema.safeParse(await c.req.json().catch(() => ({})))
      if (!parsed.success) {
        throw new HotsauceError('bad_request', parsed.error.issues[0]?.message ?? 'Invalid brand')
      }
      deps.brand.save(parsed.data)
      return c.json(stateOf(deps))
    })
    .put(
      '/assets/:kind{logo|mark}',
      bodyLimit({
        maxSize: MAX_ASSET_BYTES,
        onError: () => {
          throw new HotsauceError('bad_request', 'Logos are limited to 1 MB', { status: 413 })
        },
      }),
      async (c) => {
        const kind = c.req.param('kind') as 'logo' | 'mark'
        const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim() ?? ''
        const ext = ASSET_TYPES[type]
        if (!ext) throw new HotsauceError('bad_request', 'Use an SVG, PNG, JPEG or WebP image')
        const bytes = new Uint8Array(await c.req.arrayBuffer())
        if (bytes.length === 0) throw new HotsauceError('bad_request', 'The file is empty')
        const name = `${kind}.${ext}`
        for (const other of Object.values(ASSET_TYPES)) {
          if (other !== ext) rmSync(deps.org.assetPath(`${kind}.${other}`), { force: true })
        }
        writeFileSync(deps.org.assetPath(name), bytes, { mode: 0o600 })
        deps.brand.save({ [kind]: name })
        return c.json(stateOf(deps))
      },
    )
    .delete('/assets/:kind{logo|mark}', (c) => {
      const kind = c.req.param('kind') as 'logo' | 'mark'
      const current = deps.brand.get()[kind]
      if (current) rmSync(deps.org.assetPath(current), { force: true })
      deps.brand.save({ [kind]: null })
      return c.json(stateOf(deps))
    })
    .post('/test/forgejo', async (c) => {
      const body = ForgejoTestBody.parse(await c.req.json().catch(() => ({})))
      const s = deps.org.settings()
      const url = (body.url ?? s.forgejoUrl).trim().replace(/\/+$/, '')
      // The saved token only ever goes to the saved address, so this button can't send it elsewhere.
      const saved = url === s.forgejoUrl ? deps.org.effectiveSecret('FORGEJO_TOKEN') : null
      const token = body.key?.trim() || saved || ''
      return c.json(await testForgejo(url, body.org ?? s.forgejoOrg, token))
    })
    .post('/test/storage', async (c) => {
      const body = StorageTestBody.parse(await c.req.json().catch(() => ({})))
      const s = deps.org.settings()
      const endpoint = (body.endpoint ?? s.s3Endpoint).trim().replace(/\/+$/, '')
      const accountId = (body.accountId ?? s.r2AccountId).trim()
      // The saved secret signs requests only for the saved endpoint (or saved R2 account).
      const sameTarget = endpoint ? endpoint === s.s3Endpoint : accountId === s.r2AccountId
      const saved = sameTarget ? deps.org.effectiveSecret('R2_SECRET_ACCESS_KEY') : null
      return c.json(
        await testStorage({
          endpoint,
          region: body.region ?? s.s3Region,
          accountId,
          accessKeyId: body.accessKeyId ?? s.r2AccessKeyId,
          bucket: body.bucket ?? s.r2Bucket,
          secretAccessKey: body.key?.trim() || saved || '',
        }),
      )
    })
    .post('/test/:provider{anthropic|deepgram|clerk|github}', async (c) => {
      const provider = c.req.param('provider') as 'anthropic' | 'deepgram' | 'clerk' | 'github'
      const body = TestBody.parse(await c.req.json().catch(() => ({})))
      const saved: Record<typeof provider, SecretName> = {
        anthropic: 'ANTHROPIC_API_KEY',
        deepgram: 'DEEPGRAM_API_KEY',
        clerk: 'CLERK_SECRET_KEY',
        github: 'GITHUB_TOKEN',
      }
      const key = body.key?.trim() || deps.org.effectiveSecret(saved[provider]) || ''
      const extra =
        body.extra ??
        (provider === 'github'
          ? deps.org.settings().githubOrg
          : deps.org.settings().clerkPublishableKey)
      return c.json(await testProvider(provider, key, extra ?? ''))
    })
}

/** The setup wizard's guard: setup mode, plus the one-time token. */
const SETUP_FAIL_WINDOW_MS = 15 * 60_000
const SETUP_MAX_FAILS_PER_IP = 20
const SETUP_MAX_FAILS_GLOBAL = 60

function requireSetup(deps: AppDeps) {
  const ipFails = new Map<string, number[]>()
  let globalFails: number[] = []
  return createMiddleware<AppEnv>(async (c, next) => {
    if (deps.config.AUTH_MODE !== 'setup') {
      throw new HotsauceError('forbidden', 'This instance is already set up. Sign in instead.')
    }
    const now = Date.now()
    const cutoff = now - SETUP_FAIL_WINDOW_MS
    const ip = requestClientIp(c) ?? 'unknown'
    globalFails = globalFails.filter((t) => t > cutoff)
    const recentIp = (ipFails.get(ip) ?? []).filter((t) => t > cutoff)
    if (recentIp.length > 0) ipFails.set(ip, recentIp)
    else ipFails.delete(ip)
    if (recentIp.length >= SETUP_MAX_FAILS_PER_IP || globalFails.length >= SETUP_MAX_FAILS_GLOBAL) {
      throw new HotsauceError(
        'rate_limited',
        'Too many invalid setup attempts. Wait a few minutes and try again.',
        { status: 429 },
      )
    }
    if (!deps.org.checkSetupToken(c.req.header(SETUP_TOKEN_HEADER))) {
      recentIp.push(now)
      ipFails.set(ip, recentIp)
      if (ipFails.size > 1000) {
        const oldest = ipFails.keys().next().value
        if (oldest !== undefined) ipFails.delete(oldest)
      }
      globalFails.push(now)
      throw new HotsauceError(
        'unauthorized',
        'That setup link isn’t valid. Use the link printed in the server log when it started.',
      )
    }
    await next()
  })
}

function requireAdmin() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const p = c.get('principal')
    if (!p?.isAdmin) throw new HotsauceError('forbidden', 'Only admins can change the organization')
    if (p.via) throw new HotsauceError('forbidden', 'Access tokens can’t change the organization')
    await next()
  })
}

/** Public: the brand kit and its logo. Reachable before sign-in (see `isPublic`). */
export function orgPublicRoutes(deps: AppDeps) {
  return (
    new Hono<AppEnv>()
      // Lets the address checks tell whether a new address reaches this same server (R2).
      .get('/org/address-probe', (c) => {
        c.header('Cache-Control', 'no-store')
        return c.json({ id: deps.org.instanceId() })
      })
      .get('/org/brand', (c) => {
        c.header('Cache-Control', 'no-cache')
        return c.json(deps.brand.publicView(deps.config.PRODUCT_NAME, deps.config.ORG_NAME))
      })
      // The brand's fonts as TTF, for a Doc downloaded as Word or PDF (docs/PLAN-doc-download.md).
      .get(
        '/org/fonts',
        valid(
          'query',
          z.object({
            family: z.string().max(60),
            weight: z.enum(['400', '700']).default('400'),
            style: z.enum(['normal', 'italic']).default('normal'),
          }),
        ),
        async (c) => {
          const { family, weight, style } = c.req.valid('query')
          if (!isBrandFamily(family)) throw new HotsauceError('not_found', 'Not a brand font')
          const bytes = await deps.brandFonts.get(family, Number(weight) as FontWeight, style)
          if (!bytes) throw new HotsauceError('not_found', 'That font couldn’t be fetched')
          c.header('Content-Type', 'font/ttf')
          c.header('Cache-Control', 'public, max-age=86400')
          return c.body(bytes)
        },
      )
      .get('/org/assets/:kind{logo|mark}', (c) => {
        const name = deps.brand.get()[c.req.param('kind') as 'logo' | 'mark']
        const file = name ? deps.org.assetPath(name) : null
        if (!file || !existsSync(file)) throw new HotsauceError('not_found', 'No such image')
        const ext = name?.split('.').pop() ?? ''
        const type =
          Object.entries(ASSET_TYPES).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream'
        c.header('Content-Type', type)
        c.header('X-Content-Type-Options', 'nosniff')
        // An SVG can carry script; served like this it can't run any.
        c.header(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        )
        c.header('Cache-Control', 'public, max-age=300')
        return c.body(readFileSync(file))
      })
  )
}

export function setupRoutes(deps: AppDeps) {
  const restartSoon = () => setTimeout(() => deps.restart?.(), 400)
  return new Hono<AppEnv>()
    .use('/setup/*', requireSetup(deps))
    .route('/setup', editorRoutes(deps, { onSaved: () => {}, validate: false }))
    .post('/setup/finish', (c) => {
      const missing = missingForFinish(deps)
      if (missing.length > 0) {
        throw new HotsauceError('bad_request', `Still needed: ${missing.join('; ')}`, {
          details: { missing },
        })
      }
      ensureWebhookSecret(deps)
      const problems = nextConfigProblems(deps)
      if (problems.length > 0) {
        throw new HotsauceError(
          'bad_request',
          `The server wouldn’t start with these settings: ${problems.join('; ')}`,
          {
            details: { problems },
          },
        )
      }
      const s = deps.org.settings()
      deps.org.saveSettings({
        setupComplete: true,
        completedAt: new Date().toISOString(),
        productName: s.productName || 'Hotsauce',
      })
      deps.org.clearSetupToken()
      // The new settings take effect on restart; the process manager starts us again.
      restartSoon()
      return c.json({ ok: true as const, restarting: true })
    })
}

export function adminOrgRoutes(deps: AppDeps) {
  return (
    new Hono<AppEnv>()
      .use('/admin/org/*', requireAdmin())
      .route(
        '/admin/org',
        editorRoutes(deps, {
          validate: true,
          // An instance configured by env (set up before the wizard existed) becomes wizard-managed
          // the first time an admin saves here. Env values still win.
          onSaved: () => {
            if (!deps.org.settings().setupComplete) {
              deps.org.saveSettings({ setupComplete: true, completedAt: new Date().toISOString() })
            }
          },
        }),
      )
      .get('/admin/org/backups', async (c) => {
        // Backups (docs/PLAN-backups-storage.md R9): the last result and the ones in the bucket.
        const b = deps.backups
        if (!b) return c.json({ enabled: false as const })
        let backups: Awaited<ReturnType<typeof b.list>>
        try {
          backups = await b.list()
        } catch (err) {
          throw new HotsauceError('internal', `Couldn’t list backups: ${(err as Error).message}`)
        }
        return c.json({
          enabled: true as const,
          folder: b.folder,
          status: await b.status(),
          backups,
        })
      })
      .post('/admin/org/backups/run', async (c) => {
        const b = deps.backups
        if (!b)
          throw new HotsauceError('bad_request', 'Backups need a storage bucket (Files and audio)')
        return c.json({ status: await b.run() })
      })
      // Updates (docs/PLAN-releases-and-updates.md): the running and newest release, the
      // automatic-updates switch, and the Update button.
      .get('/admin/org/updates', async (c) => {
        await deps.updates.check()
        return c.json(deps.updates.status())
      })
      .post('/admin/org/updates/check', async (c) => {
        await deps.updates.check(true)
        return c.json(deps.updates.status())
      })
      .put('/admin/org/updates/auto', async (c) => {
        const body = (await c.req.json().catch(() => null)) as { on?: unknown } | null
        if (typeof body?.on !== 'boolean') {
          throw new HotsauceError('bad_request', 'Send {"on": true} or {"on": false}')
        }
        return c.json(deps.updates.setAuto(body.on))
      })
      .post('/admin/org/updates/start', async (c) => {
        try {
          return c.json(await deps.updates.start())
        } catch (err) {
          throw new HotsauceError('conflict', err instanceof Error ? err.message : String(err))
        }
      })
      // Moving to a new address (docs/PLAN-change-address.md).
      .post('/admin/org/address/check', async (c) => {
        const body = AddressBody.parse(await c.req.json().catch(() => ({})))
        return c.json(await runAddressCheck(deps, body))
      })
      .post('/admin/org/address/move', async (c) => {
        const parsed = MoveBody.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) {
          throw new HotsauceError('bad_request', parsed.error.issues[0]?.message ?? 'Invalid move')
        }
        const body = parsed.data
        if (deps.org.env.ALLOWED_EMAIL_DOMAINS && body.allowEmailDomain) {
          throw new HotsauceError(
            'bad_request',
            'Who can sign in is set by the server’s environment (ALLOWED_EMAIL_DOMAINS): add the new domain there instead, and leave the box unticked.',
          )
        }
        const check = await runAddressCheck(deps, body)
        if (!check.url || !check.ready) {
          const why = check.checks.find((x) => x.state !== 'ok' && x.state !== 'manual')
          throw new HotsauceError(
            'bad_request',
            `Not switched yet: ${why?.detail ?? 'the new address isn’t ready'}`,
            { details: check },
          )
        }
        if (check.needsClerkKey) {
          throw new HotsauceError(
            'bad_request',
            'Paste the new Clerk publishable key first: it couldn’t be worked out from the address.',
          )
        }
        const key = check.clerkPublishableKey ?? ''
        const request = {
          url: check.url,
          clerkPublishableKey: key === (deps.config.CLERK_PUBLISHABLE_KEY ?? '') ? '' : key,
          allowEmailDomain: body.allowEmailDomain,
          emailDomain: check.emailDomain,
        }
        // Whether the server could start with the move, checked before anything is armed or
        // switched: after Clerk moves, nobody could sign in to fix a problem.
        const undoTry = saveMove(deps.org, deps.config.PUBLIC_URL, request)
        const problems = nextConfigProblems(deps)
        undoTry()
        if (problems.length > 0) {
          throw new HotsauceError(
            'bad_request',
            `Not switched: the server wouldn’t start with this: ${problems.join('; ')}`,
            { details: { problems } },
          )
        }
        if (body.when === 'now' && !check.signInReady) {
          throw new HotsauceError(
            'bad_request',
            'Sign-in (Clerk) doesn’t answer at the new address yet, so switching now would lock everyone out. Use “Switch when Clerk moves”.',
          )
        }
        if (body.when === 'when-clerk-moves' && !check.signInReady) {
          if (!check.clerkHost) {
            throw new HotsauceError(
              'bad_request',
              'There’s no Clerk address to wait for: switch now.',
            )
          }
          deps.org.saveSettings({
            addressPending: {
              url: check.url,
              clerkPublishableKey: key,
              clerkHost: check.clerkHost,
              allowEmailDomain: body.allowEmailDomain,
              since: new Date().toISOString(),
            },
          })
          void startPendingMoveWatch(deps).tick()
          return c.json({ ok: true as const, pending: true as const, url: check.url })
        }
        saveMove(deps.org, deps.config.PUBLIC_URL, request)
        setTimeout(() => deps.restart?.(), 400)
        return c.json({ ok: true as const, restarting: true as const, url: check.url })
      })
      .delete('/admin/org/address/pending', (c) => {
        deps.org.saveSettings({ addressPending: null })
        return c.json(stateOf(deps))
      })
      .delete('/admin/org/address/old/:host', (c) => {
        const host = c.req.param('host').toLowerCase()
        const move = deps.org.settings().addressMove
        if (!move?.oldHosts.includes(host)) {
          throw new HotsauceError(
            'bad_request',
            'That old address is set by the server’s environment (LEGACY_HOSTS): remove it there.',
          )
        }
        const before = deps.org.snapshot()
        deps.org.saveSettings({
          addressMove: { ...move, oldHosts: move.oldHosts.filter((h) => h !== host) },
        })
        const problems = nextConfigProblems(deps)
        if (problems.length > 0) {
          deps.org.restore(before)
          throw new HotsauceError('bad_request', `Not changed: ${problems.join('; ')}`)
        }
        setTimeout(() => deps.restart?.(), 400)
        return c.json({ ok: true as const, restarting: true as const })
      })
      .post('/admin/org/apply', (c) => {
        ensureWebhookSecret(deps)
        const problems = nextConfigProblems(deps)
        if (problems.length > 0) {
          throw new HotsauceError(
            'bad_request',
            `Not applied: the server wouldn’t start with these settings: ${problems.join('; ')}`,
            {
              details: { problems },
            },
          )
        }
        setTimeout(() => deps.restart?.(), 400)
        return c.json({ ok: true as const, restarting: true })
      })
  )
}
