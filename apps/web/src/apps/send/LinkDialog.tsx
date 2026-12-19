import { useEffect, useId, useState } from 'react'
import type { DeckLinkView, LinkCreateInput, LinkUpdateInput } from '../../api/send'
import { Dialog } from '../../components/Dialog'
import { primaryButton, secondaryButton } from '../meetings/components/common'

type ExpiryChoice = '7d' | '30d' | 'never' | 'custom'

function toDateInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function resolveExpiry(choice: ExpiryChoice, customDate: string): string | null {
  const now = Date.now()
  if (choice === '7d') return new Date(now + 7 * 86_400_000).toISOString()
  if (choice === '30d') return new Date(now + 30 * 86_400_000).toISOString()
  if (choice === 'never') return null
  if (!customDate) return null
  // End of the selected local day so "expires Jan 31" stays open all of Jan 31.
  const end = new Date(`${customDate}T23:59:59`)
  return Number.isNaN(end.getTime()) ? null : end.toISOString()
}

/**
 * Create or edit a tracked Send link (docs/PLAN-send.md R3): name, email gate, optional passcode,
 * expiration, and download permission.
 */
export function LinkDialog({
  open,
  link,
  saving,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean
  /** Present when editing an existing link; null when creating a new one. */
  link: DeckLinkView | null
  saving: boolean
  error: string | null
  onClose: () => void
  onSubmit: (values: LinkCreateInput & LinkUpdateInput) => void
}) {
  const nameId = useId()
  const passcodeId = useId()
  const dateId = useId()

  const [name, setName] = useState('')
  const [requireEmail, setRequireEmail] = useState(true)
  const [allowDownload, setAllowDownload] = useState(false)
  const [expiryChoice, setExpiryChoice] = useState<ExpiryChoice>('30d')
  const [customDate, setCustomDate] = useState('')
  const [passcodeMode, setPasscodeMode] = useState<'keep' | 'set' | 'clear'>('set')
  const [passcode, setPasscode] = useState('')

  useEffect(() => {
    if (!open) return
    if (link) {
      setName(link.name)
      setRequireEmail(link.requireEmail)
      setAllowDownload(link.allowDownload)
      if (link.expiresAt) {
        setExpiryChoice('custom')
        setCustomDate(toDateInput(link.expiresAt))
      } else {
        setExpiryChoice('never')
        setCustomDate('')
      }
      setPasscodeMode(link.hasPasscode ? 'keep' : 'set')
      setPasscode('')
    } else {
      setName('')
      setRequireEmail(true)
      setAllowDownload(false)
      setExpiryChoice('30d')
      setCustomDate('')
      setPasscodeMode('set')
      setPasscode('')
    }
  }, [open, link])

  if (!open) return null

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const payload: LinkCreateInput & LinkUpdateInput = {
      name: name.trim(),
      requireEmail,
      allowDownload,
    }
    // The date input drops the exact time. Keep the stored instant on unrelated edits.
    const sameExpiry =
      link &&
      (link.expiresAt
        ? expiryChoice === 'custom' && customDate === toDateInput(link.expiresAt)
        : expiryChoice === 'never')
    if (!sameExpiry) payload.expiresAt = resolveExpiry(expiryChoice, customDate)
    if (link) {
      if (passcodeMode === 'clear') payload.passcode = null
      else if (passcodeMode === 'set' && passcode.trim()) payload.passcode = passcode.trim()
    } else if (passcode.trim()) {
      payload.passcode = passcode.trim()
    }
    onSubmit(payload)
  }

  return (
    <Dialog onClose={onClose} title={link ? 'Edit link' : 'New link'} testId="send-link-dialog">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor={nameId} className="mb-1 block text-xs font-medium text-ink-soft">
            Link name (for your own tracking)
          </label>
          <input
            id={nameId}
            type="text"
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Sequoia Capital, Acme Corp, Board update"
            data-testid="send-link-name"
            className="w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
          />
        </div>

        <div className="space-y-2.5 rounded-lg border border-ash bg-paper p-3">
          <label className="flex cursor-pointer items-start gap-2.5 text-sm text-ink">
            <input
              type="checkbox"
              checked={requireEmail}
              onChange={(e) => setRequireEmail(e.target.checked)}
              data-testid="send-link-require-email"
              className="mt-0.5 accent-ember"
            />
            <span>
              <span className="font-medium">Require email to view</span>
              <span className="block text-xs text-ink-soft">
                Ask readers for their email address before the pages open.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-sm text-ink">
            <input
              type="checkbox"
              checked={allowDownload}
              onChange={(e) => setAllowDownload(e.target.checked)}
              data-testid="send-link-allow-download"
              className="mt-0.5 accent-ember"
            />
            <span>
              <span className="font-medium">Allow PDF download</span>
              <span className="block text-xs text-ink-soft">
                Off by default. Turn on if readers should be able to save a copy.
              </span>
            </span>
          </label>
        </div>

        <div>
          <label htmlFor={passcodeId} className="mb-1 block text-xs font-medium text-ink-soft">
            Passcode (optional)
          </label>
          {link?.hasPasscode && passcodeMode === 'keep' ? (
            <div className="flex items-center justify-between rounded-lg border border-ash bg-paper px-3 py-2 text-sm">
              <span className="text-ink-soft">Passcode is set</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPasscodeMode('set')}
                  className="text-xs font-medium text-ember-strong hover:underline"
                >
                  Change
                </button>
                <button
                  type="button"
                  onClick={() => setPasscodeMode('clear')}
                  className="text-xs font-medium text-ink-soft hover:text-ink hover:underline"
                >
                  Remove
                </button>
              </div>
            </div>
          ) : passcodeMode === 'clear' ? (
            <div className="flex items-center justify-between rounded-lg border border-ash bg-paper px-3 py-2 text-sm">
              <span className="text-ink-soft">Passcode will be removed</span>
              <button
                type="button"
                onClick={() => setPasscodeMode('keep')}
                className="text-xs font-medium text-ember-strong hover:underline"
              >
                Keep existing
              </button>
            </div>
          ) : (
            <input
              id={passcodeId}
              type="text"
              maxLength={100}
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder={
                link?.hasPasscode ? 'Enter a new passcode' : 'Leave blank for no passcode'
              }
              data-testid="send-link-passcode"
              className="w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
            />
          )}
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-medium text-ink-soft">Expires</span>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['7d', '7 days'],
                ['30d', '30 days'],
                ['never', 'Never'],
                ['custom', 'Pick a date'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setExpiryChoice(id)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  expiryChoice === id
                    ? 'border-ember bg-ember-wash text-ember-strong'
                    : 'border-ash bg-paper text-ink-soft hover:border-ash-strong hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {expiryChoice === 'custom' ? (
            <input
              id={dateId}
              type="date"
              required
              value={customDate}
              onChange={(e) => setCustomDate(e.target.value)}
              className="mt-2 w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink focus:border-ember focus:outline-none"
            />
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="rounded-lg bg-ember-wash px-3 py-2 text-xs text-ember-strong">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={`${secondaryButton} h-9`}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            data-testid="send-link-save"
            className={`${primaryButton} h-9 disabled:opacity-50`}
          >
            {saving ? 'Saving…' : link ? 'Save link' : 'Create link'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
