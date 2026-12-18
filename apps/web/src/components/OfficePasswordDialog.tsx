// Prompts for a file's password right in the browser when importing a password-protected
// Word, PowerPoint, Excel or OpenDocument file. The password never leaves this device.

import { useEffect, useRef, useState } from 'react'
import { primaryButton, secondaryButton } from '../apps/meetings/components/common'
import { Dialog } from './Dialog'

export function OfficePasswordDialog({
  fileName,
  error,
  busy = false,
  onSubmit,
  onCancel,
}: {
  fileName: string
  error?: string | null
  busy?: boolean
  onSubmit: (password: string) => void
  onCancel: () => void
}) {
  const [password, setPassword] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (busy) return
    if (error) setPassword('')
    inputRef.current?.focus()
  }, [error, busy])

  return (
    <Dialog
      title={`Unlock ${fileName}`}
      onClose={busy ? () => {} : onCancel}
      closable={!busy}
      testId="office-password-dialog"
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (busy || !password) return
          setPassword('')
          onSubmit(password)
        }}
      >
        <p className="text-sm text-ink-soft">
          This file is protected with a password. Enter it to import the file in your browser — the
          password isn’t sent to the server.
        </p>
        <label className="flex flex-col gap-1 text-sm text-ink">
          <span>Password</span>
          <input
            ref={inputRef}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            autoComplete="off"
            disabled={busy}
            data-testid="office-password-input"
            className="h-10 rounded-lg border border-ash-strong bg-paper px-3 text-base text-ink focus:border-ember focus:outline-none sm:text-sm"
          />
        </label>
        {error ? (
          <p
            role="alert"
            data-testid="office-password-error"
            className="rounded-lg bg-ember-wash px-3 py-2 text-sm text-ink"
          >
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onCancel} disabled={busy} className={secondaryButton}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !password}
            data-testid="office-password-submit"
            className={primaryButton}
          >
            {busy ? 'Unlocking…' : 'Unlock and import'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
