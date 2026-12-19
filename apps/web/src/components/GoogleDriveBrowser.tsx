import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { HotsauceApiError } from '../api/client'
import { formatBytes } from '../api/files'
import {
  type GoogleDriveExportAs,
  type GoogleDriveFilter,
  type GoogleDriveIconKind,
  type GoogleDriveItem,
  type GoogleDriveListing,
  type GoogleDriveStatus,
  type GoogleDriveView,
  type GoogleSharedDrive,
  googleDriveApi,
} from '../api/googleDrive'
import { useAuthState } from '../auth/AuthContext'
import { Dialog } from './Dialog'
import { Icon, type IconName } from './Icon'

const GoogleDriveConsent = lazy(() => import('./GoogleDriveConsent'))

interface Crumb {
  id: string
  name: string
  isDrive?: boolean
}

const VIEWS: Array<{ id: GoogleDriveView; label: string }> = [
  { id: 'my-drive', label: 'My Drive' },
  { id: 'recent', label: 'Recent' },
  { id: 'shared', label: 'Shared with me' },
  { id: 'shared-drives', label: 'Shared drives' },
]

function iconFor(kind: GoogleDriveIconKind): IconName {
  switch (kind) {
    case 'folder':
      return 'folder'
    case 'doc':
      return 'docs'
    case 'sheet':
      return 'table'
    case 'slide':
      return 'present'
    case 'image':
      return 'image'
    case 'audio':
      return 'headphones'
    case 'video':
      return 'video'
    default:
      return 'file'
  }
}

function typeLabelFor(item: GoogleDriveItem): string | null {
  if (item.mimeType === 'application/vnd.google-apps.document') return 'Google Doc'
  if (item.mimeType === 'application/vnd.google-apps.spreadsheet') return 'Google Sheet'
  if (item.mimeType === 'application/vnd.google-apps.presentation') return 'Google Slides'
  if (item.mimeType === 'application/vnd.google-apps.drawing') return 'Google Drawing'
  return null
}

function formatDate(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export interface GoogleDriveBrowserProps {
  filter?: GoogleDriveFilter
  multiple?: boolean
  defaultExportAs?: GoogleDriveExportAs
  /** Show the "Export Google Docs/Sheets/Slides as PDF" toggle when a Google file is selected. */
  showExportToggle?: boolean
  actionLabel?: string
  busy?: boolean
  onSelect: (items: GoogleDriveItem[], exportAs: GoogleDriveExportAs) => void | Promise<void>
  onCancel?: () => void
}

/**
 * Native Google Drive browser shared across Files, Sign, Send, FilePicker, Docs, Tables, Links,
 * and Meetings (docs/PLAN-google-drive-import.md).
 */
export function GoogleDriveBrowser({
  filter = 'all',
  multiple = false,
  defaultExportAs = 'office',
  showExportToggle = false,
  actionLabel = 'Import',
  busy = false,
  onSelect,
  onCancel,
}: GoogleDriveBrowserProps) {
  const { mode: authMode, offline } = useAuthState()
  const [status, setStatus] = useState<GoogleDriveStatus | null>(null)
  const [view, setView] = useState<GoogleDriveView>('my-drive')
  const [crumbs, setCrumbs] = useState<Crumb[]>([])
  const [q, setQ] = useState('')
  const [listing, setListing] = useState<GoogleDriveListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Map<string, GoogleDriveItem>>(() => new Map())
  const [exportAsPdf, setExportAsPdf] = useState(defaultExportAs === 'pdf')
  const [submitting, setSubmitting] = useState(false)

  const checkStatus = useCallback(async () => {
    if (offline) {
      setStatus({
        connected: false,
        reason: 'error',
        message: 'Google Drive import needs an internet connection.',
      })
      return
    }
    setError(null)
    try {
      const s = await googleDriveApi.status()
      setStatus(s)
    } catch (e) {
      setStatus({
        connected: false,
        reason: 'error',
        message: e instanceof Error ? e.message : 'Couldn’t check Google Drive access.',
      })
    }
  }, [offline])

  useEffect(() => {
    void checkStatus()
  }, [checkStatus])

  const currentDriveId = view === 'shared-drives' ? crumbs.find((c) => c.isDrive)?.id : undefined
  const lastCrumb = crumbs[crumbs.length - 1]
  const currentFolderId = lastCrumb && !lastCrumb.isDrive ? lastCrumb.id : undefined

  const reqIdRef = useRef(0)

  const loadFiles = useCallback(
    async (pageToken?: string) => {
      if (!status?.connected) return
      const reqId = ++reqIdRef.current
      if (pageToken) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const res = await googleDriveApi.list({
          view,
          folderId: currentFolderId,
          driveId: currentDriveId,
          q,
          pageToken,
          filter,
        })
        if (reqId !== reqIdRef.current) return
        setListing((prev) =>
          pageToken && prev
            ? {
                files: [...prev.files, ...res.files],
                drives: res.drives ? [...(prev.drives ?? []), ...res.drives] : prev.drives,
                nextPageToken: res.nextPageToken,
              }
            : res,
        )
      } catch (e) {
        if (reqId !== reqIdRef.current) return
        if (e instanceof HotsauceApiError && e.details && typeof e.details === 'object') {
          const code = (e.details as { code?: string }).code
          if (code === 'missing_scope' || code === 'api_disabled' || code === 'no_google') {
            setStatus({ connected: false, reason: code, message: e.message })
            return
          }
        }
        setError(e instanceof Error ? e.message : 'Couldn’t load Google Drive files.')
      } finally {
        if (reqId === reqIdRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [status?.connected, view, currentFolderId, currentDriveId, q, filter],
  )

  useEffect(() => {
    if (!status?.connected) return
    const timer = setTimeout(
      () => {
        void loadFiles()
      },
      q ? 250 : 0,
    )
    return () => clearTimeout(timer)
  }, [status?.connected, loadFiles, q])

  const switchView = (next: GoogleDriveView) => {
    setView(next)
    setCrumbs([])
    setQ('')
    setListing(null)
  }

  const openFolder = (folder: GoogleDriveItem) => {
    setCrumbs((prev) => [...prev, { id: folder.id, name: folder.name }])
    setListing(null)
  }

  const openSharedDrive = (drive: GoogleSharedDrive) => {
    setCrumbs([{ id: drive.id, name: drive.name, isDrive: true }])
    setListing(null)
  }

  const toggleItem = (item: GoogleDriveItem) => {
    setSelected((prev) => {
      const next = new Map(multiple ? prev : [])
      if (prev.has(item.id)) next.delete(item.id)
      else next.set(item.id, item)
      return next
    })
  }

  const selectedList = [...selected.values()]
  const hasGoogleWorkspaceSelected = selectedList.some((i) => i.isGoogleWorkspace)
  const effectiveExportAs: GoogleDriveExportAs = showExportToggle
    ? exportAsPdf
      ? 'pdf'
      : 'office'
    : defaultExportAs
  const isBusy = busy || submitting

  const submitItems = async (items: GoogleDriveItem[]) => {
    if (items.length === 0 || isBusy) return
    setSubmitting(true)
    setError(null)
    try {
      await onSelect(items, effectiveExportAs)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t import from Google Drive.')
    } finally {
      setSubmitting(false)
    }
  }

  if (status === null) {
    return (
      <div className="py-8 text-center text-sm text-ink-faint" data-testid="google-drive-loading">
        Connecting to Google Drive…
      </div>
    )
  }

  if (!status.connected) {
    return (
      <div className="flex flex-col gap-3 py-2" data-testid="google-drive-disconnected">
        {status.reason === 'missing_scope' && authMode === 'clerk' && !offline ? (
          <Suspense fallback={<p className="text-sm text-ink-faint">Loading Google…</p>}>
            <GoogleDriveConsent onRetry={() => void checkStatus()} />
          </Suspense>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-ink-soft">
              {status.message ?? 'Connect Google Drive to browse and import your files.'}
            </p>
            {status.reason === 'api_disabled' ? (
              <p className="text-xs text-ink-faint">
                Admin tip: open Google Cloud Console for the Google project connected to Clerk,
                search for “Google Drive API”, and click Enable.
              </p>
            ) : null}
          </div>
        )}
        {onCancel ? (
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-ash px-3 py-1.5 text-sm text-ink-soft hover:bg-paper-sunk hover:text-ink"
            >
              Close
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3" data-testid="google-drive-browser">
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label="Google Drive views"
          className="flex flex-wrap rounded-lg border border-ash p-0.5 text-xs sm:text-sm"
        >
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view === v.id && !q}
              onClick={() => switchView(v.id)}
              className={`rounded-md px-2 py-1 ${view === v.id && !q ? 'bg-paper-sunk font-medium text-ink' : 'text-ink-soft hover:text-ink'}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search Drive"
          aria-label="Search Google Drive"
          data-testid="google-drive-search"
          className="h-8 min-w-[140px] flex-1 rounded-lg border border-ash bg-paper px-2.5 text-sm text-ink placeholder:text-ink-faint"
        />
      </div>

      {crumbs.length > 0 && !q ? (
        <nav
          aria-label="Folder path"
          className="flex flex-wrap items-center gap-1 text-xs text-ink-soft"
        >
          <button
            type="button"
            onClick={() => {
              setCrumbs([])
              setListing(null)
            }}
            className="hover:text-ink hover:underline"
          >
            {VIEWS.find((v) => v.id === view)?.label ?? 'My Drive'}
          </button>
          {crumbs.map((c, idx) => (
            <span key={c.id} className="flex items-center gap-1">
              <span aria-hidden="true">/</span>
              <button
                type="button"
                onClick={() => {
                  setCrumbs(crumbs.slice(0, idx + 1))
                  setListing(null)
                }}
                className={
                  idx === crumbs.length - 1
                    ? 'font-medium text-ink'
                    : 'hover:text-ink hover:underline'
                }
              >
                {c.name}
              </button>
            </span>
          ))}
        </nav>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-ember-strong">
          {error}
        </p>
      ) : null}

      <div
        className="max-h-72 min-h-40 overflow-y-auto rounded-lg border border-ash/70 bg-paper"
        data-testid="google-drive-list"
      >
        {loading && !listing ? (
          <p className="px-3 py-6 text-center text-sm text-ink-faint">Loading Google Drive…</p>
        ) : listing?.drives && listing.drives.length > 0 && crumbs.length === 0 && !q ? (
          <ul className="divide-y divide-ash/60">
            {listing.drives.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => openSharedDrive(d)}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-ink hover:bg-paper-sunk/70 disabled:opacity-50"
                >
                  <Icon name="drive" className="size-4 shrink-0 text-ink-soft" />
                  <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  <Icon name="chevron" className="size-3.5 shrink-0 text-ink-faint" />
                </button>
              </li>
            ))}
          </ul>
        ) : listing && listing.files.length > 0 ? (
          <ul className="divide-y divide-ash/60">
            {listing.files.map((item) => {
              const isSelected = selected.has(item.id)
              const typeLabel = typeLabelFor(item)
              if (item.isFolder) {
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openFolder(item)}
                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-ink hover:bg-paper-sunk/70 disabled:opacity-50"
                    >
                      <Icon name="folder" className="size-4 shrink-0 text-ink-soft" />
                      <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
                      <Icon name="chevron" className="size-3.5 shrink-0 text-ink-faint" />
                    </button>
                  </li>
                )
              }
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    disabled={isBusy}
                    onClick={() => toggleItem(item)}
                    onDoubleClick={() => {
                      if (!multiple) void submitItems([item])
                    }}
                    className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors ${
                      isSelected ? 'bg-ember/10 text-ink' : 'text-ink hover:bg-paper-sunk/70'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                        isSelected
                          ? 'border-ember bg-ember text-paper'
                          : 'border-ash-strong bg-paper'
                      }`}
                    >
                      {isSelected ? <Icon name="check" className="size-3" /> : null}
                    </span>
                    <Icon name={iconFor(item.iconKind)} className="size-4 shrink-0 text-ink-soft" />
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    {typeLabel ? (
                      <span className="shrink-0 rounded bg-paper-sunk px-1.5 py-0.5 text-[11px] text-ink-soft">
                        {typeLabel}
                      </span>
                    ) : null}
                    <span className="hidden shrink-0 text-xs text-ink-faint sm:inline">
                      {item.size !== null ? formatBytes(item.size) : formatDate(item.modifiedTime)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="px-3 py-8 text-center text-sm text-ink-faint">
            {q
              ? `No matching files found for “${q}”.`
              : view === 'shared-drives' && crumbs.length === 0
                ? 'No shared drives found.'
                : 'No matching files here.'}
          </p>
        )}
        {listing?.nextPageToken ? (
          <div className="border-t border-ash/60 p-2 text-center">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadFiles(listing.nextPageToken ?? undefined)}
              className="text-xs font-medium text-ink-soft hover:text-ink"
            >
              {loadingMore ? 'Loading more…' : 'Load more'}
            </button>
          </div>
        ) : null}
      </div>

      {showExportToggle && hasGoogleWorkspaceSelected ? (
        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
          <input
            type="checkbox"
            checked={exportAsPdf}
            onChange={(e) => setExportAsPdf(e.target.checked)}
            className="rounded border-ash-strong accent-ember"
          />
          Import Google Docs, Sheets &amp; Slides as PDF instead of Office format
        </label>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="min-w-0 flex-1 truncate text-xs text-ink-faint">
          {selectedList.length === 0
            ? 'Select a file to import'
            : selectedList.length === 1
              ? selectedList[0]?.name
              : `${selectedList.length} files selected`}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {onCancel ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={onCancel}
              className="rounded-lg border border-ash px-3 py-1.5 text-sm text-ink-soft hover:bg-paper-sunk hover:text-ink"
            >
              Cancel
            </button>
          ) : null}
          <button
            type="button"
            disabled={selectedList.length === 0 || isBusy}
            onClick={() => void submitItems(selectedList)}
            data-testid="google-drive-import-submit"
            className="rounded-lg bg-ember px-3.5 py-1.5 text-sm font-medium text-paper hover:bg-ember-strong disabled:opacity-50"
          >
            {isBusy
              ? 'Importing…'
              : selectedList.length > 1
                ? `${actionLabel} (${selectedList.length})`
                : actionLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function GoogleDriveDialog({
  title = 'Import from Google Drive',
  onClose,
  ...props
}: GoogleDriveBrowserProps & { title?: string; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose} testId="google-drive-dialog">
      <GoogleDriveBrowser {...props} onCancel={onClose} />
    </Dialog>
  )
}
