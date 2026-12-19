/** Read-only Google Drive scope requested via Clerk incremental consent. */
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly'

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
  message?: string | undefined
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

export interface GoogleDriveDownload {
  name: string
  mime: string
  bytes: Uint8Array
  size: number
}
