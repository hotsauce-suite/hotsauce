import { product } from '../brand/product'
import { reportReachable, reportUnreachable } from '../lib/connection'
import {
  beginScreenRead,
  copyAddress,
  copyEpoch,
  copyOwner,
  copyOwnerSoon,
  endScreenRead,
  forgetCopy,
  keepCopy,
  noteMissed,
  noteServed,
  readCopy,
  screenGeneration,
  setCopiesAllowed,
} from '../lib/deviceCopy'
import { trackWrite } from '../lib/leaveGuards'
import { rememberedMember } from '../lib/offlineStart'
import type {
  ApiErrorBody,
  ChatSearchHit,
  Commit,
  CommitResult,
  ConflictDetail,
  ConflictSummary,
  CreatedFile,
  Entry,
  FileContent,
  Health,
  Me,
  PublicBrand,
  PutFileBody,
  RecentItem,
  SearchResult,
  StarItem,
} from './types'

export class HotsauceApiError extends Error {
  readonly code: string
  readonly status: number
  readonly details: unknown

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message)
    this.name = 'HotsauceApiError'
    this.code = code
    this.status = status
    this.details = details
  }
}

/** `fresh`: the server refused the last token, so skip any cached one and get a new one. */
type HeaderProvider = (opts?: {
  fresh?: boolean
}) => Promise<Record<string, string>> | Record<string, string>

let authHeaders: HeaderProvider = () => ({})
let onUnauthorized: (() => void) | null = null

/** The auth layer registers how to sign requests (dev header or Clerk bearer token). */
export function setAuthHeaders(provider: HeaderProvider): void {
  authHeaders = provider
}

export function getAuthHeaders(opts?: { fresh?: boolean }): Promise<Record<string, string>> {
  return Promise.resolve(authHeaders(opts))
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler
}

const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'too_large',
  503: 'unavailable',
}

export type Query = Record<string, string | number | undefined>

export function apiUrl(path: string, query?: Query): string {
  const url = new URL(path, window.location.origin)
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  return url.toString()
}

function isJson(res: Response): boolean {
  return (res.headers.get('content-type') ?? '').includes('application/json')
}

function isErrorBody(body: unknown): body is ApiErrorBody {
  if (typeof body !== 'object' || body === null || !('error' in body)) return false
  const error = (body as { error: unknown }).error
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error
}

function isConflictResult(body: unknown): body is Extract<CommitResult, { status: 'conflict' }> {
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { status?: unknown }).status === 'conflict' &&
    typeof (body as { conflictRef?: unknown }).conflictRef === 'string'
  )
}

/** Maps a non-2xx response to a HotsauceApiError, preferring the server's `{ error: { code, message } }`. */
export async function toApiError(res: Response): Promise<HotsauceApiError> {
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Not JSON (proxy error page, empty body): fall back to the status.
  }
  if (isErrorBody(body)) {
    const { code, message, details } = body.error
    return new HotsauceApiError(code, errorText(message, details), res.status, details)
  }
  const code = CODE_BY_STATUS[res.status] ?? (res.status >= 500 ? 'server_error' : 'http_error')
  // The answer came from something in front of the server, not from the server itself.
  const message = GATEWAY_STATUSES.has(res.status)
    ? `${product()} isn’t answering right now. Try again in a minute.`
    : res.statusText || `Request failed (${res.status})`
  return new HotsauceApiError(code, message, res.status)
}

/**
 * The server's message, with the time a reached AI spending limit resets in this member's own
 * time zone: the server can only say it in UTC.
 */
export function errorText(message: string, details: unknown): string {
  const { reason, resetsAt } = (details ?? {}) as { reason?: unknown; resetsAt?: unknown }
  if (reason !== 'spending_limit' || typeof resetsAt !== 'string') return message
  const at = new Date(resetsAt)
  if (Number.isNaN(at.getTime())) return message
  const when = at.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  return `AI spending limit reached. It resets ${when}, or an admin can raise it in the Claude Console.`
}

/** What to say when a call failed because the account's AI limit is used up; null for any other error. */
export function aiLimitText(err: unknown): string | null {
  if (!(err instanceof HotsauceApiError)) return null
  const reason = (err.details as { reason?: unknown } | undefined)?.reason
  return reason === 'spending_limit' || reason === 'no_credit' ? err.message : null
}

interface RequestOptions {
  method?: string
  query?: Query
  json?: unknown
  form?: FormData
  /** Raw bytes (a recording's chunk), sent as application/octet-stream unless `contentType` says. */
  body?: Blob
  /** PUT/restore/resolve answer 409 with a CommitResult body; return it instead of throwing. */
  conflictIsResult?: boolean
  keepalive?: boolean
  /** Extra headers, e.g. the setup wizard's token. */
  headers?: Record<string, string>
  /** The content type for `body`; default application/octet-stream. */
  contentType?: string
  /** Optional abort signal for cancellable uploads or long transcriptions. */
  signal?: AbortSignal | undefined
}

/** What a proxy in front of the server answers while it's down or restarting. */
const GATEWAY_STATUSES = new Set([502, 503, 504, 530])

/**
 * One fresh token for every call refused at the same time: after a Mac wakes, each poller is
 * refused at once, and one new token serves them all instead of a burst of requests to Clerk.
 */
let freshPending: Promise<Record<string, string>> | null = null
function freshHeaders(): Promise<Record<string, string>> {
  freshPending ??= Promise.resolve(authHeaders({ fresh: true })).finally(() => {
    freshPending = null
  })
  return freshPending
}

async function send(path: string, opts: RequestOptions, fresh = false): Promise<Response> {
  let signed: Record<string, string>
  try {
    signed = await (fresh ? freshHeaders() : authHeaders())
  } catch (err) {
    // The sign-in service couldn't give a token (it can't be reached): as good as offline.
    reportUnreachable()
    throw new HotsauceApiError('network', `Could not reach the ${product()} server`, 0, err)
  }
  const headers: Record<string, string> = { ...signed, ...opts.headers }
  const init: RequestInit = { method: opts.method ?? 'GET', headers }
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json'
    init.body = JSON.stringify(opts.json)
  } else if (opts.form) {
    init.body = opts.form
  } else if (opts.body) {
    headers['content-type'] = opts.contentType ?? 'application/octet-stream'
    init.body = opts.body
  }
  if (opts.keepalive) init.keepalive = true
  if (opts.signal) init.signal = opts.signal
  let res: Response
  try {
    const pending = fetch(apiUrl(path, opts.query), init)
    // A save in flight holds off an update reload (lib/leaveGuards); a keepalive one outlives it.
    res = await (init.method !== 'GET' && !opts.keepalive ? trackWrite(pending) : pending)
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw err
    }
    // No answer at all: the app is offline until the server answers again (lib/connection).
    reportUnreachable()
    throw new HotsauceApiError('network', `Could not reach the ${product()} server`, 0, err)
  }
  // A gateway error without our own error body: the server itself didn't answer.
  if (GATEWAY_STATUSES.has(res.status) && !isJson(res)) reportUnreachable()
  else reportReachable()
  return res
}

/**
 * Sends, and when the server refuses the token, once more with a fresh one. A token can go stale
 * in flight (it expired on the way, the Mac just woke, the clocks disagree by a few seconds), and
 * that alone must never end the member's session: only a fresh token refused counts (the session
 * really ended, or it belongs to another address), and only then does the sign-in layer sign out.
 */
async function sendSigned(path: string, opts: RequestOptions): Promise<Response> {
  const res = await send(path, opts)
  if (res.status !== 401) return res
  const again = await send(path, opts, true)
  if (again.status === 401) onUnauthorized?.()
  return again
}

/** One authenticated call whose answer is a file, not JSON. */
export async function requestBlob(path: string, opts: RequestOptions = {}): Promise<Blob> {
  const res = await sendSigned(path, opts)
  if (res.ok) return res.blob()
  throw await toApiError(res)
}

/** Who a device copy is read for: the member signed in, or offline the one last seen. */
function copyReader(): string | null {
  return copyOwner() ?? rememberedMember()?.userId ?? null
}

/** A kept read the server couldn't answer: the device's copy, or null (docs/PLAN-offline.md, B2). */
async function fromCopy(address: string | null, screen: number): Promise<unknown> {
  const who = copyReader()
  if (!address || !who) return null
  beginScreenRead(address, screen)
  try {
    const record = await readCopy(who, address).catch(() => null)
    if (!record) {
      noteMissed(address, screen)
      return null
    }
    noteServed(record, screen)
    return record.body
  } finally {
    endScreenRead(address, screen)
  }
}

function principalOf(body: unknown): string | null {
  const id = (body as { principal?: { userId?: unknown } } | null)?.principal?.userId
  return typeof id === 'string' ? id : null
}

function deviceCopiesOf(body: unknown): boolean {
  const flag = (body as { settings?: { deviceCopies?: unknown } } | null)?.settings?.deviceCopies
  return flag !== false
}

/** One authenticated JSON call; the per-app clients (meetings.ts, calendar.ts) build on it. */
export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const isRead = (opts.method ?? 'GET') === 'GET'
  const address = isRead ? copyAddress(path, opts.query) : null
  // Who and which screen the read belongs to, fixed now: a sign-out or a new screen meanwhile
  // means its answer is neither kept nor counted for what comes after.
  const epoch = copyEpoch()
  const screen = screenGeneration()
  let res: Response
  try {
    res = await sendSigned(path, opts)
  } catch (err) {
    if (err instanceof HotsauceApiError && err.code === 'network') {
      const kept = await fromCopy(address, screen)
      if (kept !== null) return kept as T
    }
    throw err
  }
  if (res.ok) {
    if (res.status === 204) return undefined as T
    if (!address) return (await res.json()) as T
    const text = await res.text()
    const body = JSON.parse(text) as T
    if (path === '/api/me') {
      setCopiesAllowed(deviceCopiesOf(body))
    }
    // Kept for the member the server says asked (the /api/me answer names them itself).
    const who = path === '/api/me' ? Promise.resolve(principalOf(body)) : copyOwnerSoon()
    void who.then((w) => (w ? keepCopy(w, address, text, epoch) : undefined)).catch(() => {})
    return body
  }
  if (address && (res.status === 403 || res.status === 404)) {
    const who = copyOwner()
    if (who) void forgetCopy(who, address).catch(() => {})
  }
  if (address && GATEWAY_STATUSES.has(res.status) && !isJson(res)) {
    // The server itself didn't answer (a proxy did): as good as offline.
    const kept = await fromCopy(address, screen)
    if (kept !== null) return kept as T
  }
  if (res.status === 409 && opts.conflictIsResult) {
    const body: unknown = await res
      .clone()
      .json()
      .catch(() => null)
    if (isConflictResult(body)) return body as T
  }
  throw await toApiError(res)
}

const spaceBase = (space: string) => `/api/spaces/${encodeURIComponent(space)}`

/** The server takes up to 25 files in one upload, inside its 12 MB body cap (api/assets.ts). */
const MAX_FILES_PER_UPLOAD = 25
const MAX_BATCH_BYTES = 11 * 1024 * 1024
const ALONE_BYTES = 10 * 1024 * 1024

/**
 * Groups files, in order, into uploads the server accepts: at most 25 files and about 11 MB each.
 * A file of 10 MB or more goes alone, so the server answers it as it always has.
 */
export function assetBatches(files: File[]): File[][] {
  const batches: File[][] = []
  let current: File[] = []
  let bytes = 0
  const flush = () => {
    if (current.length > 0) batches.push(current)
    current = []
    bytes = 0
  }
  for (const file of files) {
    if (file.size >= ALONE_BYTES) {
      flush()
      batches.push([file])
      continue
    }
    if (current.length >= MAX_FILES_PER_UPLOAD || bytes + file.size > MAX_BATCH_BYTES) flush()
    current.push(file)
    bytes += file.size
  }
  flush()
  return batches
}

/** Where the device copy keeps `api.readFile(space, path)` (the warm-up checks it before reading). */
export const fileCopyAddress = (space: string, path: string) =>
  copyAddress(`${spaceBase(space)}/file`, { path })

/**
 * Keeps `file` as the device copy of `api.readFile(space, path)`, as if it had just been read:
 * a save that skips reading the file back still leaves its own text there for offline use.
 */
export function keepFileCopy(space: string, path: string, file: FileContent): void {
  const address = fileCopyAddress(space, path)
  if (!address) return
  const since = copyEpoch()
  const text = JSON.stringify({ content: file.content, blobOid: file.blobOid })
  void copyOwnerSoon()
    .then((who) => (who ? keepCopy(who, address, text, since) : undefined))
    .catch(() => {})
}

export const api = {
  health: () => request<Health>('/api/health'),
  brand: () => request<PublicBrand>('/api/org/brand'),
  setSeasonal: (choice: 'auto' | 'still' | 'off') =>
    request('/api/me/seasonal', { method: 'PUT', json: { choice }, keepalive: true }),
  dismissRecapBanner: (year: number) =>
    request<{ dismissedYears: number[] }>('/api/me/recap-banner/dismiss', {
      method: 'POST',
      json: { year },
      keepalive: true,
    }),
  me: () => request<Me>('/api/me'),
  desktopTicket: () => request<{ ticket: string }>('/api/desktop/ticket', { method: 'POST' }),

  tree: (space: string, dir: string) =>
    request<Entry[]>(`${spaceBase(space)}/tree`, { query: { dir } }),

  readFile: (space: string, path: string, ref?: string) =>
    request<FileContent>(`${spaceBase(space)}/file`, { query: { path, ref } }),

  putFile: (space: string, body: PutFileBody, opts: { keepalive?: boolean } = {}) =>
    request<CommitResult>(`${spaceBase(space)}/file`, {
      method: 'PUT',
      json: body,
      conflictIsResult: true,
      keepalive: opts.keepalive ?? false,
    }),

  /**
   * Creates new files in one commit, never over one that is there: a taken name gets the next
   * free `name-N` beside it (the server decides, under its lock). At most 200 files and 12 MB per
   * call; `importFiles` (lib/importDoc.ts) splits bigger imports.
   */
  createFiles: (space: string, files: Array<{ path: string; content: string }>) =>
    request<{ oid: string | null; files: CreatedFile[] }>(`${spaceBase(space)}/import`, {
      method: 'POST',
      json: { files },
    }),

  deleteFile: (space: string, path: string) =>
    request<{ oid: string }>(`${spaceBase(space)}/file`, { method: 'DELETE', json: { path } }),

  move: (space: string, from: string, to: string) =>
    request<{ oid: string }>(`${spaceBase(space)}/move`, { method: 'POST', json: { from, to } }),

  shareToTeam: (space: string, path: string, toFolder: string) =>
    request<{ teamPath: string }>(`${spaceBase(space)}/share-to-team`, {
      method: 'POST',
      json: { path, toFolder },
    }),

  createFolder: (space: string, path: string) =>
    request<{ oid: string }>(`${spaceBase(space)}/folder`, { method: 'POST', json: { path } }),

  history: (space: string, path: string, limit?: number) =>
    request<Commit[]>(`${spaceBase(space)}/history`, { query: { path, limit } }),

  show: (space: string, oid: string, path: string) =>
    request<{ content: string }>(`${spaceBase(space)}/show`, { query: { oid, path } }),

  diff: (space: string, from: string, to: string, path: string) =>
    request<{ diff: string }>(`${spaceBase(space)}/diff`, { query: { from, to, path } }),

  restore: (space: string, oid: string, path: string) =>
    request<CommitResult>(`${spaceBase(space)}/restore`, {
      method: 'POST',
      json: { oid, path },
      conflictIsResult: true,
    }),

  conflicts: (space: string) => request<ConflictSummary[]>(`${spaceBase(space)}/conflicts`),

  conflict: (space: string, ref: string) =>
    request<ConflictDetail>(`${spaceBase(space)}/conflict`, { query: { ref } }),

  resolveConflict: (space: string, ref: string, content: string) =>
    request<CommitResult>(`${spaceBase(space)}/conflict/resolve`, {
      method: 'POST',
      json: { ref, content },
      conflictIsResult: true,
    }),

  uploadAsset: (space: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ path: string }>(`${spaceBase(space)}/assets`, { method: 'POST', form })
  },

  /**
   * Uploads several files and answers their paths in the same order. Files go in as few requests
   * as fit the server's limits, each saved in one commit, so ten pictures cost one push, not ten.
   */
  uploadAssets: async (space: string, files: File[]): Promise<string[]> => {
    const paths: string[] = []
    for (const batch of assetBatches(files)) {
      if (batch.length === 1 && batch[0]) {
        paths.push((await api.uploadAsset(space, batch[0])).path)
        continue
      }
      const form = new FormData()
      for (const file of batch) form.append('file', file)
      const res = await request<{ paths: string[] }>(`${spaceBase(space)}/assets`, {
        method: 'POST',
        form,
      })
      paths.push(...res.paths)
    }
    return paths
  },

  raw: async (space: string, path: string): Promise<Blob> => {
    const res = await send(`${spaceBase(space)}/raw`, { query: { path } })
    if (!res.ok) throw await toApiError(res)
    return res.blob()
  },

  /** Offline, it looks through what the device kept instead (docs/PLAN-offline.md, B9). */
  search: (q: string, spaces: string[]) =>
    request<SearchResult[]>('/api/search', { query: { q, spaces: spaces.join(',') } }).catch(
      async (err: unknown) => {
        const unreachable =
          err instanceof HotsauceApiError &&
          (err.code === 'network' || GATEWAY_STATUSES.has(err.status))
        if (!unreachable) throw err
        const { searchOnDevice } = await import('../lib/offlineSearch')
        return searchOnDevice(copyReader(), q, spaces)
      },
    ),

  chatSearch: (q: string) => request<ChatSearchHit[]>('/api/chat/search', { query: { q } }),

  recents: () => request<RecentItem[]>('/api/recents'),
  addRecent: (space: string, path: string) =>
    request<{ ok: boolean }>('/api/recents', { method: 'POST', json: { space, path } }),

  stars: () => request<StarItem[]>('/api/stars'),
  setStar: (space: string, path: string, starred: boolean) =>
    request<{ ok: boolean }>('/api/stars', { method: 'POST', json: { space, path, starred } }),

  /** The apps on this member's rail, in order; null until they first change them. */
  pins: () => request<{ pins: string[] | null }>('/api/pins'),
  setPins: (pins: readonly string[]) =>
    request<{ pins: string[] }>('/api/pins', { method: 'PUT', json: { pins } }),

  /** The apps on this member's phone tab bar, in order; null until they first change them. */
  phonePins: () => request<{ pins: string[] | null }>('/api/phone-pins'),
  setPhonePins: (pins: readonly string[]) =>
    request<{ pins: string[] }>('/api/phone-pins', { method: 'PUT', json: { pins } }),
}
