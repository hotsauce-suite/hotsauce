import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { HotsauceApiError } from '../../api/client'
import {
  type GoogleContact,
  type GoogleContactsListing,
  type GoogleContactsStatus,
  peopleApi,
} from '../../api/people'
import { useAuthState } from '../../auth/AuthContext'
import { Dialog } from '../../components/Dialog'
import { Icon } from '../../components/Icon'

const GoogleContactsConsent = lazy(() => import('./GoogleContactsConsent'))
const IMPORT_BATCH_SIZE = 500

export function GoogleContactsDialog({
  onClose,
  onImported,
}: {
  onClose: () => void
  onImported: (summary: string) => void
}) {
  const { mode: authMode, offline } = useAuthState()
  const [status, setStatus] = useState<GoogleContactsStatus | null>(null)
  const [listing, setListing] = useState<GoogleContactsListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [label, setLabel] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())

  const load = useCallback(async () => {
    if (offline) {
      setStatus({
        connected: false,
        reason: 'error',
        message: 'Google Contacts import needs an internet connection.',
      })
      return
    }
    setError(null)
    setLoading(true)
    try {
      const s = await peopleApi.googleContactsStatus()
      setStatus(s)
      if (!s.connected) return
      const res = await peopleApi.googleContacts()
      setListing(res)
    } catch (e) {
      if (e instanceof HotsauceApiError && e.details && typeof e.details === 'object') {
        const code = (e.details as { code?: string }).code
        if (code === 'missing_scope' || code === 'api_disabled' || code === 'no_google') {
          setStatus({ connected: false, reason: code, message: e.message })
          return
        }
      }
      setError(e instanceof Error ? e.message : 'Couldn’t load Google Contacts.')
    } finally {
      setLoading(false)
    }
  }, [offline])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    if (!listing) return []
    const needle = q.trim().toLowerCase()
    return listing.contacts.filter((c) => {
      if (label && !c.labels.includes(label)) return false
      if (!needle) return true
      return (
        c.name.toLowerCase().includes(needle) ||
        c.email.toLowerCase().includes(needle) ||
        c.organization.toLowerCase().includes(needle) ||
        c.role.toLowerCase().includes(needle)
      )
    })
  }, [listing, q, label])

  const allVisibleSelected = filtered.length > 0 && filtered.every((c) => selected.has(c.email))

  const toggleAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const c of filtered) next.delete(c.email)
      } else {
        for (const c of filtered) next.add(c.email)
      }
      return next
    })
  }

  const toggleOne = (email: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(email)) next.delete(email)
      else next.add(email)
      return next
    })
  }

  const selectedContacts = useMemo(() => {
    if (!listing) return []
    return listing.contacts.filter((c) => selected.has(c.email))
  }, [listing, selected])

  const runImport = async () => {
    if (selectedContacts.length === 0 || importing) return
    setImporting(true)
    setError(null)
    try {
      let created = 0
      let updated = 0
      let skipped = 0
      for (let i = 0; i < selectedContacts.length; i += IMPORT_BATCH_SIZE) {
        const batch = selectedContacts.slice(i, i + IMPORT_BATCH_SIZE)
        const res = await peopleApi.importGoogleContacts(batch)
        created += res.created
        updated += res.updated
        skipped += res.skipped
      }
      const parts: string[] = []
      if (created > 0) parts.push(`added ${created}`)
      if (updated > 0) parts.push(`updated ${updated}`)
      if (skipped > 0 && parts.length === 0) parts.push(`${skipped} already up to date`)
      const summary =
        parts.length > 0
          ? `Google Contacts: ${parts.join(', ')}.`
          : 'No changes needed — those contacts are already up to date.'
      onImported(summary)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t import selected contacts.')
    } finally {
      setImporting(false)
    }
  }

  return (
    <Dialog
      title="Import from Google Contacts"
      onClose={onClose}
      closable={!importing}
      testId="google-contacts-dialog"
    >
      {status === null || (loading && !listing && status.connected) ? (
        <p className="py-8 text-center text-sm text-ink-faint">Loading Google Contacts…</p>
      ) : !status.connected ? (
        <div className="flex flex-col gap-3 py-1" data-testid="google-contacts-disconnected">
          {status.reason === 'missing_scope' && authMode === 'clerk' && !offline ? (
            <Suspense fallback={<p className="text-sm text-ink-faint">Loading Google…</p>}>
              <GoogleContactsConsent onRetry={() => void load()} />
            </Suspense>
          ) : (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-ink-soft">
                {status.message ?? 'Connect Google Contacts to import contacts into People.'}
              </p>
              {status.reason === 'api_disabled' ? (
                <p className="text-xs text-ink-faint">
                  Admin tip: open Google Cloud Console for the Google project connected to Clerk,
                  search for “Google People API”, and click Enable.
                </p>
              ) : null}
            </div>
          )}
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-ash px-3 py-1.5 text-sm text-ink-soft hover:bg-paper-sunk hover:text-ink"
            >
              Close
            </button>
          </div>
        </div>
      ) : !listing && error ? (
        <div className="flex flex-col gap-3 py-2">
          <p role="alert" className="text-sm text-ember-strong">
            {error}
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-ash px-3 py-1.5 text-sm text-ink-soft hover:bg-paper-sunk hover:text-ink"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-lg bg-ember px-3.5 py-1.5 text-sm font-medium text-paper hover:bg-ember-strong"
            >
              Try again
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3" data-testid="google-contacts-picker">
          <p className="text-xs text-ink-soft">
            Selected contacts are added to <strong>Team People</strong> (shared with your team).
            Existing profiles only have blank fields filled in.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={q}
              disabled={importing}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, email, or company"
              aria-label="Search Google Contacts"
              data-testid="google-contacts-search"
              className="h-8 min-w-[140px] flex-1 rounded-lg border border-ash bg-paper px-2.5 text-sm text-ink placeholder:text-ink-faint disabled:opacity-50"
            />
            {listing && listing.labels.length > 0 ? (
              <select
                aria-label="Filter by label"
                value={label}
                disabled={importing}
                onChange={(e) => setLabel(e.target.value)}
                data-testid="google-contacts-label"
                className="h-8 max-w-full min-w-0 rounded-lg border border-ash bg-paper px-2 text-sm text-ink disabled:opacity-50"
              >
                <option value="">All labels</option>
                {listing.labels.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            ) : null}
          </div>

          {filtered.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-ink-soft">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  disabled={importing}
                  onChange={toggleAllVisible}
                  className="rounded border-ash-strong accent-ember"
                />
                Select all shown ({filtered.length})
              </label>
              {listing && listing.skippedWithoutEmail > 0 ? (
                <span className="text-ink-faint">
                  {listing.skippedWithoutEmail} without email skipped
                </span>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm text-ember-strong">
              {error}
            </p>
          ) : null}

          <div
            className="max-h-72 min-h-36 overflow-y-auto rounded-lg border border-ash/70 bg-paper"
            data-testid="google-contacts-list"
          >
            {filtered.length === 0 ? (
              <p className="px-3 py-8 text-center text-sm text-ink-faint">
                {q || label
                  ? 'No contacts match that filter.'
                  : 'No saved Google Contacts with email addresses found.'}
              </p>
            ) : (
              <ul className="divide-y divide-ash/60">
                {filtered.map((c: GoogleContact) => {
                  const checked = selected.has(c.email)
                  return (
                    <li key={c.email}>
                      <button
                        type="button"
                        aria-pressed={checked}
                        disabled={importing}
                        onClick={() => toggleOne(c.email)}
                        className={`flex w-full items-start gap-2.5 px-3 py-2 text-left text-sm transition-colors ${
                          checked ? 'bg-ember/10 text-ink' : 'text-ink hover:bg-paper-sunk/70'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border ${
                            checked
                              ? 'border-ember bg-ember text-paper'
                              : 'border-ash-strong bg-paper'
                          }`}
                        >
                          {checked ? <Icon name="check" className="size-3" /> : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-medium text-ink">
                              {c.name || c.email}
                            </span>
                            {c.exists ? (
                              <span className="shrink-0 rounded-full bg-paper-sunk px-1.5 py-0.5 text-[11px] text-ink-soft">
                                Already in People
                              </span>
                            ) : null}
                          </span>
                          <span className="block truncate text-xs text-ink-faint">
                            {[c.email, c.role, c.organization].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="min-w-0 flex-1 truncate text-xs text-ink-faint">
              {selectedContacts.length === 0
                ? 'Select contacts to import'
                : selectedContacts.length === 1
                  ? '1 contact selected'
                  : `${selectedContacts.length} contacts selected`}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={importing}
                onClick={onClose}
                className="rounded-lg border border-ash px-3 py-1.5 text-sm text-ink-soft hover:bg-paper-sunk hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={selectedContacts.length === 0 || importing}
                onClick={() => void runImport()}
                data-testid="google-contacts-import-submit"
                className="rounded-lg bg-ember px-3.5 py-1.5 text-sm font-medium text-paper hover:bg-ember-strong disabled:opacity-50"
              >
                {importing
                  ? 'Importing…'
                  : selectedContacts.length > 0
                    ? `Import (${selectedContacts.length})`
                    : 'Import'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Dialog>
  )
}
