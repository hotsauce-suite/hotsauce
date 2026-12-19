// Security & info tab and inline unlock form for PDF Tools in Files.
// All decryption, AES-256 encryption, and metadata editing/stripping runs locally in the browser
// via crates/pdf-tools (pdf-tools.wasm) — passwords never leave this device.

import { useEffect, useRef, useState } from 'react'
import { Dialog } from '../../components/Dialog'
import { Icon } from '../../components/Icon'
import type { PdfInspectInfo, PdfMetadata } from '../../lib/pdf/pdfToolsWasm'
import { primaryButton, secondaryButton } from '../meetings/components/common'

const inputClass =
  'h-9 rounded-lg border border-ash bg-paper px-3 text-base text-ink focus:border-ember focus:outline-none sm:text-sm'

export function PdfUnlockPanel({
  fileName,
  error,
  busy,
  onUnlock,
  onCancel,
}: {
  fileName: string
  error: string | null
  busy: boolean
  onUnlock: (password: string) => void
  onCancel?: (() => void) | undefined
}) {
  const [password, setPassword] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (busy) return
    if (error) setPassword('')
    inputRef.current?.focus()
  }, [error, busy])

  return (
    <form
      data-testid="pdf-unlock-form"
      className="flex flex-col gap-3 rounded-lg border border-ash bg-paper-sunk/60 p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy && password) onUnlock(password)
      }}
    >
      <div className="flex items-start gap-2.5">
        <Icon name="lock" className="mt-0.5 size-4 shrink-0 text-ember-strong" />
        <div className="flex flex-col gap-1">
          <p className="font-medium text-ink">Unlock {fileName}</p>
          <p className="text-xs text-ink-soft">
            This PDF is locked with a password. Enter it to unlock the file right in your browser —
            the password is never sent to the server.
          </p>
        </div>
      </div>
      <label className="flex flex-col gap-1 text-sm text-ink">
        <span>Password</span>
        <input
          ref={inputRef}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="off"
          disabled={busy}
          data-testid="pdf-unlock-input"
          className={inputClass}
        />
      </label>
      {error ? (
        <p
          role="alert"
          data-testid="pdf-unlock-error"
          className="rounded-lg bg-ember-wash px-3 py-2 text-sm text-ink"
        >
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel ? (
          <button
            type="button"
            className={`${secondaryButton} h-9`}
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        ) : null}
        <button
          type="submit"
          className={`${primaryButton} h-9`}
          disabled={busy || !password}
          data-testid="pdf-unlock-submit"
        >
          {busy ? 'Unlocking…' : 'Unlock PDF'}
        </button>
      </div>
    </form>
  )
}

const EMPTY_META: PdfMetadata = {
  title: '',
  author: '',
  subject: '',
  keywords: '',
  creator: '',
  producer: '',
}

export function SecurityTab({
  bytes,
  wasLocked,
  destination,
  hasPassword,
  busy,
  onSaveUnlocked,
  onSaveMetadata,
  onStripMetadata,
  onProtect,
}: {
  bytes: Uint8Array
  wasLocked: boolean
  destination?: string
  hasPassword?: boolean
  busy: boolean
  onSaveUnlocked: () => void
  onSaveMetadata: (metadata: PdfMetadata) => void
  onStripMetadata: () => void
  onProtect: (password: string) => void
}) {
  const [info, setInfo] = useState<PdfInspectInfo | null>(null)
  const [inspectError, setInspectError] = useState<string | null>(null)
  const [meta, setMeta] = useState<PdfMetadata>(EMPTY_META)
  useEffect(() => {
    let live = true
    setInfo(null)
    setMeta(EMPTY_META)
    setInspectError(null)
    void import('../../lib/pdf/pdfToolsWasm')
      .then(({ inspectPdf }) => inspectPdf(bytes))
      .then(
        (res) => {
          if (!live) return
          setInfo(res)
          setMeta(res.metadata)
        },
        (err: unknown) => {
          if (!live) return
          setInspectError(err instanceof Error ? err.message : 'Couldn’t inspect this PDF.')
        },
      )
    return () => {
      live = false
    }
  }, [bytes])

  const hasAnyMeta =
    Boolean(info?.hasXmp || info?.hasInfo) || Object.values(meta).some((v) => v.trim().length > 0)

  return (
    <div className="flex flex-col gap-5 text-sm" data-testid="pdf-security-tab">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ash bg-paper-sunk/60 px-3 py-2 text-xs text-ink-soft">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium text-ink" data-testid="pdf-info-version">
            {info
              ? `PDF ${info.version}`
              : inspectError
                ? 'Details unavailable'
                : 'Reading details…'}
          </span>
          <span>{wasLocked ? 'Unlocked in this session' : 'No password'}</span>
          {info ? (
            <span data-testid="pdf-info-xmp">
              {info.hasXmp ? 'Includes hidden XMP metadata' : 'No hidden XMP metadata'}
            </span>
          ) : null}
        </div>
        {wasLocked ? (
          <>
            <span className="break-words">
              {hasPassword
                ? 'Saved copies keep the opening password.'
                : 'You’ll choose protection when saving.'}{' '}
              Anyone with access to {destination} can read an unlocked copy.
            </span>
            <button
              type="button"
              className={`${secondaryButton} h-10 text-xs sm:h-8`}
              disabled={busy}
              onClick={onSaveUnlocked}
              data-testid="pdf-save-unlocked-tab"
            >
              Save unlocked copy
            </button>
          </>
        ) : null}
      </div>

      {inspectError ? (
        <p role="alert" className="rounded-lg bg-ember-wash px-3 py-2 text-sm text-ink">
          {inspectError}
        </p>
      ) : null}

      <section className="flex flex-col gap-3">
        <div>
          <h3 className="font-medium text-ink">Document details</h3>
          <p className="text-xs text-ink-faint">
            Save details updates the properties and clears document-level XMP. Strip all metadata
            removes the properties and embedded XMP throughout the PDF. Check page content and
            comments separately before sharing.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {(
            [
              ['title', 'Title'],
              ['author', 'Author'],
              ['subject', 'Subject'],
              ['keywords', 'Keywords'],
              ['creator', 'Created with'],
              ['producer', 'Producer'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex flex-col gap-1 text-xs text-ink-soft">
              <span>{label}</span>
              <input
                type="text"
                value={meta[key]}
                disabled={busy || !info}
                onChange={(e) => setMeta((prev) => ({ ...prev, [key]: e.target.value }))}
                data-testid={`pdf-meta-${key}`}
                className={inputClass}
              />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            className={`${secondaryButton} h-9`}
            disabled={busy || !info || !hasAnyMeta}
            onClick={onStripMetadata}
            data-testid="pdf-metadata-strip"
          >
            Strip all metadata
          </button>
          <button
            type="button"
            className={`${primaryButton} h-9`}
            disabled={busy || !info}
            onClick={() => onSaveMetadata(meta)}
            data-testid="pdf-metadata-save"
          >
            Save details
          </button>
        </div>
      </section>

      <hr className="border-ash" />

      <ProtectForm busy={busy} onProtect={onProtect} />
    </div>
  )
}

function ProtectForm({
  busy,
  onProtect,
  prefix = 'pdf-protect',
}: {
  busy: boolean
  onProtect: (password: string) => void
  prefix?: string
}) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [pwError, setPwError] = useState<string | null>(null)

  const submitProtect = (e: React.FormEvent) => {
    e.preventDefault()
    if (!password) {
      setPwError('Enter a password to protect this PDF.')
      return
    }
    if (password !== confirm) {
      setPwError('Those passwords don’t match.')
      return
    }
    setPwError(null)
    onProtect(password)
    setPassword('')
    setConfirm('')
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={submitProtect}>
      <div>
        <h3 className="font-medium text-ink">Protect with a password</h3>
        <p className="text-xs text-ink-faint">
          Locks a new copy with AES-256 encryption right in your browser. Anyone opening that copy
          will need this password.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-ink-soft">
          <span>Password</span>
          <input
            type="password"
            value={password}
            autoComplete="new-password"
            disabled={busy}
            onChange={(e) => {
              setPassword(e.target.value)
              setPwError(null)
            }}
            data-testid={`${prefix}-password`}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-soft">
          <span>Confirm password</span>
          <input
            type="password"
            value={confirm}
            autoComplete="new-password"
            disabled={busy}
            onChange={(e) => {
              setConfirm(e.target.value)
              setPwError(null)
            }}
            data-testid={`${prefix}-confirm`}
            className={inputClass}
          />
        </label>
      </div>
      {pwError ? (
        <p role="alert" data-testid={`${prefix}-error`} className="text-xs text-ember-strong">
          {pwError}
        </p>
      ) : null}
      <div className="flex justify-end">
        <button
          type="submit"
          className={`${primaryButton} h-9`}
          disabled={busy || !password}
          data-testid={`${prefix}-save`}
        >
          <Icon name="lock" />
          Save locked copy
        </button>
      </div>
    </form>
  )
}

export type PdfOutputChoice = 'unlocked' | { password: string }

/** Only needed if the sources have different passwords or permissions-only restrictions. */
export function PdfOutputDialog({
  destination,
  onChoose,
}: {
  destination: string
  onChoose: (choice: PdfOutputChoice | null) => void
}) {
  const cancel = () => onChoose(null)
  return (
    <Dialog title="Choose how to save" onClose={cancel} testId="pdf-output-dialog">
      <div className="flex flex-col gap-4 text-sm text-ink">
        <p className="break-words">
          These pages have restrictions or different passwords. Set a new password before saving to{' '}
          {destination}.
        </p>
        <ProtectForm
          busy={false}
          onProtect={(password) => onChoose({ password })}
          prefix="pdf-output"
        />
        <p className="text-xs text-ink-soft">
          If you save without a password, anyone with access to this folder can read the saved
          files.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={secondaryButton} onClick={cancel}>
            Cancel
          </button>
          <button type="button" className={secondaryButton} onClick={() => onChoose('unlocked')}>
            Save without a password
          </button>
        </div>
      </div>
    </Dialog>
  )
}
