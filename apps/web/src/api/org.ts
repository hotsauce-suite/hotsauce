import { request } from './client'

/** Settings → Organization and the setup wizard (ARCHITECTURE §11). */

export const SECRET_NAMES = [
  'CLERK_SECRET_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPGRAM_API_KEY',
  'GITHUB_TOKEN',
  'FORGEJO_TOKEN',
  'R2_SECRET_ACCESS_KEY',
  'WEBHOOK_SECRET',
  'CHAT_CLAUDE_TOKEN',
  'CHAT_CLAUDE_WEBHOOK_SECRET',
] as const
export type SecretName = (typeof SECRET_NAMES)[number]

export interface OrgSettings {
  orgName: string
  productName: string
  allowedDomains: string[]
  allowedEmails: string[]
  adminEmails: string[]
  clerkPublishableKey: string
  hostKind: 'local' | 'github' | 'forgejo'
  githubOrg: string
  forgejoUrl: string
  forgejoOrg: string
  /** Any S3-compatible service's endpoint; empty means Cloudflare R2 by account ID. */
  s3Endpoint: string
  s3Region: string
  r2AccountId: string
  r2AccessKeyId: string
  r2Bucket: string
  keepAudio: boolean
  chatUrl: string
  stepsDone: string[]
  setupComplete: boolean
  completedAt?: string
}

export interface SecretStatus {
  set: boolean
  last4: string | null
  source: 'env' | 'saved' | null
}

export type FontChoice = 'classic' | 'modern' | 'editorial' | 'friendly' | 'technical' | 'simple'

export interface Brand {
  primary: string
  accent: string
  neutral: 'warm' | 'cool' | 'gray'
  fonts: FontChoice
  defaultTheme: 'system' | 'light' | 'dark'
  logo: string | null
  mark: string | null
  voice: string
  updatedAt?: string
}

export interface OrgState {
  settings: OrgSettings
  secrets: Record<SecretName, SecretStatus>
  /** 'cloudflare' when the server's disk is temporary: repositories in GitHub, video in R2. */
  platform?: 'server' | 'cloudflare'
  lockedByEnv: Partial<Record<keyof OrgSettings, boolean>>
  effective: {
    orgName: string
    productName: string
    allowedDomains: string[]
    allowedEmails: string[]
    adminEmails: string[]
    hostKind: string
    ai: boolean
    transcription: boolean
    publicUrl: string
  }
  /** Where the instance lives (docs/PLAN-change-address.md R7). Absent in the setup wizard's older servers. */
  address?: AddressState
  brand: Brand
  fontChoices: Record<FontChoice, { label: string; display: string; ui: string }>
  setupMode: boolean
  /** What finishing still needs; empty when ready. */
  missing: string[]
}

export type SettingsPatch = Partial<
  Omit<
    OrgSettings,
    'allowedDomains' | 'allowedEmails' | 'adminEmails' | 'setupComplete' | 'completedAt'
  >
> & {
  allowedDomains?: string | string[]
  allowedEmails?: string | string[]
  adminEmails?: string | string[]
  secrets?: Partial<Record<SecretName, string>> | undefined
  addStepDone?: string
}

export interface KeyTest {
  ok: boolean
  message: string
}

export type TestProvider = 'anthropic' | 'deepgram' | 'clerk' | 'github'

/** One editor, two doors: the setup wizard (with its token) or an admin's session. */
export function orgEditor(setupToken: string | null) {
  const base = setupToken ? '/api/setup' : '/api/admin/org'
  const headers: Record<string, string> = setupToken ? { 'x-setup-token': setupToken } : {}
  return {
    state: () => request<OrgState>(`${base}/state`, { headers }),
    saveSettings: (patch: SettingsPatch) =>
      request<OrgState>(`${base}/settings`, { method: 'PUT', json: patch, headers }),
    saveBrand: (patch: Partial<Brand>) =>
      request<OrgState>(`${base}/brand`, { method: 'PUT', json: patch, headers }),
    uploadAsset: (kind: 'logo' | 'mark', file: File) =>
      request<OrgState>(`${base}/assets/${kind}`, {
        method: 'PUT',
        body: file,
        contentType: file.type,
        headers,
      }),
    removeAsset: (kind: 'logo' | 'mark') =>
      request<OrgState>(`${base}/assets/${kind}`, { method: 'DELETE', headers }),
    testForgejo: (body: { key?: string; url: string; org: string }) =>
      request<KeyTest>(`${base}/test/forgejo`, { method: 'POST', json: body, headers }),
    testStorage: (body: {
      key?: string
      endpoint: string
      region: string
      accountId: string
      accessKeyId: string
      bucket: string
    }) => request<KeyTest>(`${base}/test/storage`, { method: 'POST', json: body, headers }),
    test: (provider: TestProvider, key?: string, extra?: string) =>
      request<KeyTest>(`${base}/test/${provider}`, {
        method: 'POST',
        json: { ...(key ? { key } : {}), ...(extra !== undefined ? { extra } : {}) },
        headers,
      }),
    finish: () =>
      request<{ ok: true; restarting: boolean }>(`${base}/finish`, { method: 'POST', headers }),
    apply: () =>
      request<{ ok: true; restarting: boolean }>(`${base}/apply`, { method: 'POST', headers }),
  }
}
export type OrgEditor = ReturnType<typeof orgEditor>

/** Waits for the server to come back after it restarts to apply new settings. */
export async function waitForRestart(timeoutMs = 60_000): Promise<boolean> {
  const started = Date.now()
  // Give it a moment to go down first, so we don't see the old process answer.
  await new Promise((r) => setTimeout(r, 1500))
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' })
      if (res.ok) {
        const body = (await res.json()) as { setupRequired?: boolean }
        if (!body.setupRequired) return true
      }
    } catch {
      // Still restarting.
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  return false
}

/** Daily backups (docs/PLAN-backups-storage.md). */
export interface BackupStatus {
  lastAttemptAt?: string
  lastSuccessAt?: string
  lastKey?: string
  lastBytes?: number
  lastFiles?: number
  /** Whether the last backup was encrypted with HOTSAUCE_BACKUP_KEY before upload. */
  lastEncrypted?: boolean
  lastError?: string
  running?: boolean
}
export type BackupsState =
  | { enabled: false }
  | {
      enabled: true
      folder: string
      status: BackupStatus
      backups: Array<{ key: string; at: string; size: number }>
    }

export const backupsApi = {
  get: () => request<BackupsState>('/api/admin/org/backups'),
  run: () => request<{ status: BackupStatus }>('/api/admin/org/backups/run', { method: 'POST' }),
}

/** Settings → Organization → Address (docs/PLAN-change-address.md). */
export interface AddressState {
  url: string
  oldHosts: Array<{ host: string; setBy: 'host' | 'settings' }>
  movedHere: boolean
  envUrl: string | null
  clerkKey: 'live' | 'test' | 'none' | 'other'
  pending: { url: string; clerkHost: string; since: string; error?: string | null } | null
}

export interface AddressCheck {
  id: 'address' | 'reaches' | 'clerk' | 'google' | 'turnstile' | 'signin' | 'after'
  state: 'ok' | 'todo' | 'fail' | 'manual'
  title: string
  detail: string
  copy?: string
  link?: string
}

export interface AddressCheckResult {
  url: string | null
  checks: AddressCheck[]
  clerkPublishableKey: string | null
  needsClerkKey: boolean
  emailDomain: string | null
  emailDomainAllowed: boolean
  ready: boolean
  signInReady: boolean
  clerkHost: string | null
}

export interface MoveRequest {
  url: string
  clerkPublishableKey?: string
  allowEmailDomain?: boolean
  when?: 'now' | 'when-clerk-moves'
}

export const addressApi = {
  check: (url: string, clerkPublishableKey?: string) =>
    request<AddressCheckResult>('/api/admin/org/address/check', {
      method: 'POST',
      json: { url, ...(clerkPublishableKey ? { clerkPublishableKey } : {}) },
    }),
  move: (body: MoveRequest) =>
    request<{ ok: true; restarting?: true; pending?: true; url: string }>(
      '/api/admin/org/address/move',
      { method: 'POST', json: body },
    ),
  cancelPending: () => request<OrgState>('/api/admin/org/address/pending', { method: 'DELETE' }),
  removeOld: (host: string) =>
    request<{ ok: true; restarting: true }>(
      `/api/admin/org/address/old/${encodeURIComponent(host)}`,
      { method: 'DELETE' },
    ),
}
