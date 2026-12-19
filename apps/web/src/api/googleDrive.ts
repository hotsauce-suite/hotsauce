import { getAuthHeaders, HotsauceApiError, request } from './client'
import type { DriveFile } from './files'

export type GoogleDriveView = 'my-drive' | 'recent' | 'shared' | 'shared-drives'
export type GoogleDriveFilter = 'all' | 'pdf' | 'docs' | 'tables' | 'audio-video'
export type GoogleDriveExportAs = 'office' | 'pdf'
export type GoogleDriveIconKind =
  | 'folder'
  | 'pdf'
  | 'doc'
  | 'sheet'
  | 'slide'
  | 'image'
  | 'audio'
  | 'video'
  | 'file'

export interface GoogleDriveStatus {
  connected: boolean
  reason: 'ok' | 'no_google' | 'missing_scope' | 'api_disabled' | 'error'
  message?: string
}

export interface GoogleDriveItem {
  id: string
  name: string
  mimeType: string
  isFolder: boolean
  isGoogleWorkspace: boolean
  size: number | null
  modifiedTime: string | null
  iconKind: GoogleDriveIconKind
}

export interface GoogleSharedDrive {
  id: string
  name: string
}

export interface GoogleDriveListing {
  files: GoogleDriveItem[]
  drives?: GoogleSharedDrive[] | undefined
  nextPageToken: string | null
}

export interface GoogleDriveImportResult {
  files: DriveFile[]
  errors: Array<{ fileId: string; message: string }>
}

const BASE = '/api/google-drive'

export const googleDriveApi = {
  status: () => request<GoogleDriveStatus>(`${BASE}/status`),

  list: (opts: {
    view?: GoogleDriveView | undefined
    folderId?: string | undefined
    driveId?: string | undefined
    q?: string | undefined
    pageToken?: string | undefined
    filter?: GoogleDriveFilter | undefined
  }) =>
    request<GoogleDriveListing>(`${BASE}/files`, {
      query: {
        view: opts.view,
        folderId: opts.folderId || undefined,
        driveId: opts.driveId || undefined,
        q: opts.q?.trim() || undefined,
        pageToken: opts.pageToken || undefined,
        filter: opts.filter,
      },
    }),

  importToFiles: (input: {
    fileIds: string[]
    space: string
    folder?: string | undefined
    exportAs?: GoogleDriveExportAs | undefined
  }) =>
    request<GoogleDriveImportResult>(`${BASE}/import`, {
      method: 'POST',
      json: input,
    }),

  /** Downloads a single Drive file as a browser File object for client-side importers. */
  downloadAsFile: async (
    fileId: string,
    exportAs: GoogleDriveExportAs = 'office',
    fallbackName = 'file',
  ): Promise<File> => {
    const doFetch = async (fresh: boolean) => {
      const signed = await getAuthHeaders(fresh ? { fresh: true } : undefined)
      return fetch(`${BASE}/download`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...signed, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId, exportAs }),
      })
    }
    let res = await doFetch(false)
    if (res.status === 401) res = await doFetch(true)
    if (!res.ok) {
      let code = 'error'
      let message = `Couldn’t download from Google Drive (${res.status})`
      let details: unknown
      try {
        const body = (await res.json()) as {
          error?: { code?: string; message?: string; details?: unknown }
        }
        if (body.error?.code) code = body.error.code
        if (body.error?.message) message = body.error.message
        details = body.error?.details
      } catch {
        // Non-JSON error body
      }
      throw new HotsauceApiError(code, message, res.status, details)
    }
    const blob = await res.blob()
    const headerName = res.headers.get('X-File-Name')
    const name = headerName ? decodeURIComponent(headerName) : fallbackName
    const type = res.headers.get('Content-Type') || blob.type || 'application/octet-stream'
    return new File([blob], name, { type })
  },
}
