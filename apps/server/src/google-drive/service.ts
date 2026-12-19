import { z } from 'zod'
import type { Principal } from '../auth/index.js'
import { HotsauceError } from '../errors.js'
import type { GoogleGrantSource } from '../meetings/calendar/google.js'
import {
  GOOGLE_DRIVE_SCOPE,
  type GoogleDriveDownload,
  type GoogleDriveExportAs,
  type GoogleDriveFilter,
  type GoogleDriveIconKind,
  type GoogleDriveItem,
  type GoogleDriveListing,
  type GoogleDriveStatus,
  type GoogleDriveView,
} from './types.js'

const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const LIST_TIMEOUT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 120_000
const PAGE_SIZE = 50
const DEFAULT_MAX_BYTES = 250 * 1024 * 1024 // 250 MB

const FOLDER_MIME = 'application/vnd.google-apps.folder'
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut'
const GDOC_MIME = 'application/vnd.google-apps.document'
const GSHEET_MIME = 'application/vnd.google-apps.spreadsheet'
const GSLIDE_MIME = 'application/vnd.google-apps.presentation'
const GDRAWING_MIME = 'application/vnd.google-apps.drawing'

const DRIVE_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/

interface ExportSpec {
  mime: string
  ext: string
}

const GOOGLE_EXPORT: Record<string, { office: ExportSpec; pdf: ExportSpec }> = {
  [GDOC_MIME]: {
    office: {
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ext: '.docx',
    },
    pdf: { mime: 'application/pdf', ext: '.pdf' },
  },
  [GSHEET_MIME]: {
    office: {
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ext: '.xlsx',
    },
    pdf: { mime: 'application/pdf', ext: '.pdf' },
  },
  [GSLIDE_MIME]: {
    office: {
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ext: '.pptx',
    },
    pdf: { mime: 'application/pdf', ext: '.pdf' },
  },
  [GDRAWING_MIME]: {
    office: { mime: 'image/png', ext: '.png' },
    pdf: { mime: 'application/pdf', ext: '.pdf' },
  },
}

const DOCS_MIMES = new Set([
  GDOC_MIME,
  GSLIDE_MIME,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/vnd.oasis.opendocument.text',
  'application/rtf',
  'text/rtf',
  'text/html',
  'text/markdown',
  'text/plain',
])

const TABLES_MIMES = new Set([
  GSHEET_MIME,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.ms-excel.sheet.macroEnabled.12',
  'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  'application/vnd.oasis.opendocument.spreadsheet',
  'text/csv',
  'text/tab-separated-values',
])

const PDF_MIMES = new Set(['application/pdf', GDOC_MIME, GSLIDE_MIME, GDRAWING_MIME])

const AUDIO_VIDEO_EXTS = /\.(m4a|mp3|wav|ogg|webm|mp4|mov)$/i
const DOCS_EXTS = /\.(md|markdown|txt|docx|doc|rtf|odt|fodt|pptx|ppsx|potx|ppt|pps|pot|html|htm)$/i
const TABLES_EXTS = /\.(csv|tsv|xlsx|xlsm|xlsb|xls|ods|ots|fods)$/i

const DriveFileSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  size: z.string().optional(),
  modifiedTime: z.string().optional(),
  shortcutDetails: z
    .looseObject({
      targetId: z.string().optional(),
      targetMimeType: z.string().optional(),
    })
    .optional(),
})

const DriveListSchema = z.looseObject({
  files: z.array(DriveFileSchema).default([]),
  nextPageToken: z.string().optional(),
})

const SharedDrivesSchema = z.looseObject({
  drives: z.array(z.looseObject({ id: z.string(), name: z.string() })).default([]),
  nextPageToken: z.string().optional(),
})

export function hasDriveScope(scopes: string[] | null): boolean {
  if (scopes === null) return true
  return scopes.some(
    (s) =>
      s === GOOGLE_DRIVE_SCOPE ||
      s === 'https://www.googleapis.com/auth/drive' ||
      s === 'https://www.googleapis.com/auth/drive.file',
  )
}

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

function assertDriveId(id: string, label: string): string {
  if (!DRIVE_ID_RE.test(id)) {
    throw new HotsauceError('bad_request', `Invalid Google Drive ${label}`)
  }
  return id
}

function isExportableGoogleType(mimeType: string): boolean {
  return mimeType in GOOGLE_EXPORT
}

function iconKindFor(mimeType: string, name: string): GoogleDriveIconKind {
  if (mimeType === FOLDER_MIME) return 'folder'
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  if (
    mimeType === GDOC_MIME ||
    mimeType.includes('wordprocessingml') ||
    mimeType === 'application/msword' ||
    mimeType.includes('opendocument.text')
  ) {
    return 'doc'
  }
  if (
    mimeType === GSHEET_MIME ||
    mimeType.includes('spreadsheetml') ||
    mimeType.includes('ms-excel') ||
    mimeType.includes('opendocument.spreadsheet') ||
    /\.(csv|tsv)$/i.test(name)
  ) {
    return 'sheet'
  }
  if (
    mimeType === GSLIDE_MIME ||
    mimeType.includes('presentationml') ||
    mimeType.includes('ms-powerpoint')
  ) {
    return 'slide'
  }
  if (mimeType.startsWith('image/') || mimeType === GDRAWING_MIME) return 'image'
  if (mimeType.startsWith('audio/')) return 'audio'
  if (mimeType.startsWith('video/')) return 'video'
  return 'file'
}

function matchesFilter(mimeType: string, name: string, filter: GoogleDriveFilter): boolean {
  if (mimeType === FOLDER_MIME) return true
  // Hide non-exportable Google Workspace items (Forms, Sites, Maps, Apps Script, etc.).
  if (mimeType.startsWith('application/vnd.google-apps.') && !isExportableGoogleType(mimeType)) {
    return false
  }
  switch (filter) {
    case 'all':
      return true
    case 'pdf':
      return PDF_MIMES.has(mimeType) || /\.pdf$/i.test(name)
    case 'docs':
      return DOCS_MIMES.has(mimeType) || DOCS_EXTS.test(name)
    case 'tables':
      return TABLES_MIMES.has(mimeType) || TABLES_EXTS.test(name)
    case 'audio-video':
      return (
        mimeType.startsWith('audio/') ||
        mimeType.startsWith('video/') ||
        AUDIO_VIDEO_EXTS.test(name)
      )
  }
}

function withExtension(name: string, ext: string): string {
  const clean = name.trim() || 'Untitled'
  return clean.toLowerCase().endsWith(ext.toLowerCase()) ? clean : `${clean}${ext}`
}

export interface GoogleDriveDeps {
  googleGrant: GoogleGrantSource
  fetch?: typeof fetch | undefined
}

/**
 * Server-side Google Drive v3 client using the member's Clerk Google OAuth token.
 * Read-only: lists My Drive, Recent, Shared with me, Shared drives, and downloads/exports files.
 */
export class GoogleDrive {
  readonly #grant: GoogleGrantSource
  readonly #fetch: typeof fetch

  constructor(deps: GoogleDriveDeps) {
    this.#grant = deps.googleGrant
    this.#fetch = deps.fetch ?? fetch
  }

  async status(principal: Principal): Promise<GoogleDriveStatus> {
    try {
      const grant = await this.#grant(principal)
      if (!grant) {
        return {
          connected: false,
          reason: 'no_google',
          message: 'Sign in with Google to import files from Google Drive.',
        }
      }
      if (!hasDriveScope(grant.scopes)) {
        return {
          connected: false,
          reason: 'missing_scope',
          message: 'Connect Google Drive to browse and import your files.',
        }
      }
      return { connected: true, reason: 'ok' }
    } catch (err) {
      if (err instanceof HotsauceError && err.code === 'forbidden') {
        return { connected: false, reason: 'missing_scope', message: err.message }
      }
      return {
        connected: false,
        reason: 'error',
        message: err instanceof Error ? err.message : 'Couldn’t check Google Drive access.',
      }
    }
  }

  async list(
    principal: Principal,
    opts: {
      view?: GoogleDriveView | undefined
      folderId?: string | undefined
      driveId?: string | undefined
      q?: string | undefined
      pageToken?: string | undefined
      filter?: GoogleDriveFilter | undefined
    } = {},
  ): Promise<GoogleDriveListing> {
    const token = await this.#token(principal)
    const view: GoogleDriveView = opts.view ?? 'my-drive'
    const filter: GoogleDriveFilter = opts.filter ?? 'all'
    const query = opts.q?.trim() ?? ''

    if (view === 'shared-drives' && !opts.driveId && !query) {
      const url = new URL(`${DRIVE_API}/drives`)
      url.searchParams.set('pageSize', String(PAGE_SIZE))
      if (opts.pageToken) url.searchParams.set('pageToken', opts.pageToken)
      const raw = await this.#json(url, token, LIST_TIMEOUT_MS)
      const parsed = SharedDrivesSchema.parse(raw)
      return {
        files: [],
        drives: parsed.drives.map((d) => ({ id: d.id, name: d.name })),
        nextPageToken: parsed.nextPageToken ?? null,
      }
    }

    const clauses: string[] = ['trashed = false']
    const url = new URL(`${DRIVE_API}/files`)
    url.searchParams.set('supportsAllDrives', 'true')
    url.searchParams.set('includeItemsFromAllDrives', 'true')
    url.searchParams.set('pageSize', String(PAGE_SIZE))
    url.searchParams.set(
      'fields',
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,shortcutDetails(targetId,targetMimeType))',
    )
    if (opts.pageToken) url.searchParams.set('pageToken', opts.pageToken)

    if (query) {
      clauses.push(`name contains '${escapeQueryValue(query)}'`)
      clauses.push(`mimeType != '${FOLDER_MIME}'`)
      url.searchParams.set('orderBy', 'modifiedTime desc')
    } else if (view === 'recent') {
      clauses.push(`mimeType != '${FOLDER_MIME}'`)
      url.searchParams.set('orderBy', 'viewedByMeTime desc,modifiedTime desc')
    } else if (view === 'shared') {
      if (opts.folderId) {
        clauses.push(`'${assertDriveId(opts.folderId, 'folder id')}' in parents`)
      } else {
        clauses.push('sharedWithMe = true')
      }
      url.searchParams.set('orderBy', 'folder,modifiedTime desc')
    } else if (view === 'shared-drives' && opts.driveId) {
      const driveId = assertDriveId(opts.driveId, 'shared drive id')
      url.searchParams.set('corpora', 'drive')
      url.searchParams.set('driveId', driveId)
      const parent = opts.folderId ? assertDriveId(opts.folderId, 'folder id') : driveId
      clauses.push(`'${parent}' in parents`)
      url.searchParams.set('orderBy', 'folder,name_natural')
    } else {
      const parent = opts.folderId ? assertDriveId(opts.folderId, 'folder id') : 'root'
      clauses.push(`'${parent}' in parents`)
      url.searchParams.set('orderBy', 'folder,name_natural')
    }

    url.searchParams.set('q', clauses.join(' and '))
    const raw = await this.#json(url, token, LIST_TIMEOUT_MS)
    const parsed = DriveListSchema.parse(raw)

    const items: GoogleDriveItem[] = []
    for (const f of parsed.files) {
      const isShortcut = f.mimeType === SHORTCUT_MIME && !!f.shortcutDetails?.targetId
      const effectiveId = isShortcut ? (f.shortcutDetails?.targetId ?? f.id) : f.id
      const effectiveMime = isShortcut
        ? (f.shortcutDetails?.targetMimeType ?? f.mimeType)
        : f.mimeType
      if (!matchesFilter(effectiveMime, f.name, filter)) continue
      const isFolder = effectiveMime === FOLDER_MIME
      if (isFolder && (view === 'recent' || query.length > 0)) continue
      const parsedSize = f.size ? Number(f.size) : null
      items.push({
        id: effectiveId,
        name: f.name,
        mimeType: effectiveMime,
        isFolder,
        isGoogleWorkspace: isExportableGoogleType(effectiveMime),
        size: parsedSize !== null && Number.isFinite(parsedSize) ? parsedSize : null,
        modifiedTime: f.modifiedTime ?? null,
        iconKind: iconKindFor(effectiveMime, f.name),
      })
    }

    return {
      files: items,
      nextPageToken: parsed.nextPageToken ?? null,
    }
  }

  async download(
    principal: Principal,
    opts: {
      fileId: string
      exportAs?: GoogleDriveExportAs | undefined
      maxBytes?: number | undefined
    },
  ): Promise<GoogleDriveDownload> {
    const token = await this.#token(principal)
    const id = assertDriveId(opts.fileId, 'file id')
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
    const exportAs: GoogleDriveExportAs = opts.exportAs ?? 'office'

    const metaUrl = new URL(`${DRIVE_API}/files/${encodeURIComponent(id)}`)
    metaUrl.searchParams.set('supportsAllDrives', 'true')
    metaUrl.searchParams.set('fields', 'id,name,mimeType,size,shortcutDetails')
    const meta = DriveFileSchema.parse(await this.#json(metaUrl, token, LIST_TIMEOUT_MS))

    let targetId = meta.id
    let targetMime = meta.mimeType
    let targetName = meta.name
    let declaredSize = meta.size ? Number(meta.size) : null

    if (meta.mimeType === SHORTCUT_MIME && meta.shortcutDetails?.targetId) {
      targetId = assertDriveId(meta.shortcutDetails.targetId, 'shortcut target id')
      const targetUrl = new URL(`${DRIVE_API}/files/${encodeURIComponent(targetId)}`)
      targetUrl.searchParams.set('supportsAllDrives', 'true')
      targetUrl.searchParams.set('fields', 'id,name,mimeType,size')
      const targetMeta = DriveFileSchema.parse(await this.#json(targetUrl, token, LIST_TIMEOUT_MS))
      targetMime = targetMeta.mimeType
      const targetExt = targetMeta.name.match(/(\.[A-Za-z0-9]{1,10})$/)?.[1]
      const baseName = meta.name || targetMeta.name
      targetName =
        targetExt && !/\.[A-Za-z0-9]{1,10}$/.test(baseName) ? `${baseName}${targetExt}` : baseName
      declaredSize = targetMeta.size ? Number(targetMeta.size) : null
    }

    if (targetMime === FOLDER_MIME) {
      throw new HotsauceError(
        'bad_request',
        'Pick files inside a folder rather than the folder itself.',
      )
    }

    if (declaredSize !== null && Number.isFinite(declaredSize) && declaredSize > maxBytes) {
      const mb = Math.round(maxBytes / (1024 * 1024))
      throw new HotsauceError(
        'bad_request',
        `This file is larger than the ${mb} MB import limit.`,
        {
          status: 413,
        },
      )
    }

    const exportSpec = GOOGLE_EXPORT[targetMime]?.[exportAs]
    let fetchUrl: URL
    let outName: string
    let outMime: string

    if (exportSpec) {
      fetchUrl = new URL(`${DRIVE_API}/files/${encodeURIComponent(targetId)}/export`)
      fetchUrl.searchParams.set('mimeType', exportSpec.mime)
      outName = withExtension(targetName, exportSpec.ext)
      outMime = exportSpec.mime
    } else if (targetMime.startsWith('application/vnd.google-apps.')) {
      throw new HotsauceError('bad_request', `Google Drive can’t export “${targetName}” as a file.`)
    } else {
      fetchUrl = new URL(`${DRIVE_API}/files/${encodeURIComponent(targetId)}`)
      fetchUrl.searchParams.set('alt', 'media')
      fetchUrl.searchParams.set('supportsAllDrives', 'true')
      outName = targetName
      outMime = targetMime || 'application/octet-stream'
    }

    const bytes = await this.#bytes(fetchUrl, token, DOWNLOAD_TIMEOUT_MS, maxBytes)
    return { name: outName, mime: outMime, bytes, size: bytes.byteLength }
  }

  async #token(principal: Principal): Promise<string> {
    const grant = await this.#grant(principal)
    if (!grant) {
      throw new HotsauceError(
        'forbidden',
        'Sign in with Google to import files from Google Drive.',
        { details: { code: 'no_google' } },
      )
    }
    if (!hasDriveScope(grant.scopes)) {
      throw new HotsauceError(
        'forbidden',
        'Connect Google Drive to browse and import your files.',
        { details: { code: 'missing_scope' } },
      )
    }
    return grant.token
  }

  async #json(url: URL, token: string, timeoutMs: number): Promise<unknown> {
    const { res, cleanup } = await this.#request(url, token, timeoutMs)
    try {
      return await res.json()
    } finally {
      cleanup()
    }
  }

  async #bytes(url: URL, token: string, timeoutMs: number, maxBytes: number): Promise<Uint8Array> {
    const { res, cleanup } = await this.#request(url, token, timeoutMs)
    try {
      if (!res.body) {
        const buf = new Uint8Array(await res.arrayBuffer())
        if (buf.byteLength > maxBytes) {
          const mb = Math.round(maxBytes / (1024 * 1024))
          throw new HotsauceError(
            'bad_request',
            `This file is larger than the ${mb} MB import limit.`,
            {
              status: 413,
            },
          )
        }
        return buf
      }
      const chunks: Uint8Array[] = []
      let total = 0
      const reader = res.body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          total += value.byteLength
          if (total > maxBytes) {
            await reader.cancel().catch(() => {})
            const mb = Math.round(maxBytes / (1024 * 1024))
            throw new HotsauceError(
              'bad_request',
              `This file is larger than the ${mb} MB import limit.`,
              { status: 413 },
            )
          }
          chunks.push(value)
        }
      } catch (err) {
        if (err instanceof HotsauceError) throw err
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new HotsauceError(
            'host_error',
            'Google Drive took too long to send that file. Try again.',
          )
        }
        throw err
      } finally {
        reader.releaseLock()
      }
      const out = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        out.set(chunk, offset)
        offset += chunk.byteLength
      }
      return out
    } finally {
      cleanup()
    }
  }

  async #request(
    url: URL,
    token: string,
    timeoutMs: number,
  ): Promise<{ res: Response; cleanup: () => void }> {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const cleanup = () => clearTimeout(timer)
    let res: Response
    try {
      res = await this.#fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: ac.signal,
      })
    } catch (err) {
      cleanup()
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new HotsauceError('host_error', 'Google Drive took too long to respond. Try again.')
      }
      throw new HotsauceError('host_error', 'Couldn’t reach Google Drive. Try again in a moment.')
    }

    if (res.ok) return { res, cleanup }

    const bodyText = await res.text().catch(() => '')
    cleanup()
    const lower = bodyText.toLowerCase()
    if (
      res.status === 401 ||
      (res.status === 403 &&
        (lower.includes('insufficient') ||
          lower.includes('scope') ||
          lower.includes('invalid_token')))
    ) {
      throw new HotsauceError(
        'forbidden',
        'Google Drive access is needed. Connect Google Drive to continue.',
        { details: { code: 'missing_scope' } },
      )
    }
    if (
      res.status === 403 &&
      (lower.includes('accessnotconfigured') ||
        lower.includes('service_disabled') ||
        lower.includes('has not been used in project') ||
        lower.includes('drive.googleapis.com'))
    ) {
      throw new HotsauceError(
        'forbidden',
        'The Google Drive API isn’t enabled in this workspace’s Google Cloud project yet. Ask an admin to turn on “Google Drive API” in Google Cloud Console.',
        { details: { code: 'api_disabled' } },
      )
    }
    if (res.status === 403 && lower.includes('exportsizelimitexceeded')) {
      throw new HotsauceError(
        'bad_request',
        'This Google file is over Google’s 10 MB export limit. Download it from Google Drive first, then upload it directly.',
      )
    }
    if (res.status === 404) {
      throw new HotsauceError(
        'not_found',
        'That file wasn’t found in Google Drive (it may have been moved or removed).',
      )
    }
    if (res.status === 429) {
      throw new HotsauceError(
        'rate_limited',
        'Google Drive is busy right now. Try again in a moment.',
      )
    }
    throw new HotsauceError('host_error', `Google Drive returned an error (${res.status}).`)
  }
}
