import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Dialog } from './Dialog'

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  testId?: string
}

interface ConfirmDialogProps extends ConfirmOptions {
  onConfirm: () => void
  onCancel: () => void
}

const confirmButton =
  'inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-ember px-4 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:cursor-not-allowed disabled:opacity-50'

const dangerButton =
  'inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-ember-strong px-4 text-sm font-medium text-paper-raised hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'

const cancelButton =
  'inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-ash-strong px-4 text-sm text-ink hover:border-ember disabled:cursor-not-allowed disabled:opacity-50'

/**
 * In-app confirmation modal replacing browser `window.confirm()` dialogs. Inherits focus trapping,
 * Escape / backdrop cancel, and focus restoration from `Dialog`.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  testId = 'confirm-dialog',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog title={title} onClose={onCancel} testId={testId}>
      <p data-testid="confirm-dialog-message" className="mb-5 text-sm text-ink-soft">
        {message}
      </p>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          data-testid="confirm-dialog-cancel"
          onClick={onCancel}
          className={cancelButton}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          data-testid="confirm-dialog-confirm"
          onClick={onConfirm}
          className={danger ? dangerButton : confirmButton}
        >
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  )
}

/**
 * Imperative wrapper around `ConfirmDialog`: call `await confirm({ title, message, ... })` and
 * render `{dialog}` anywhere in the component tree.
 */
export function useConfirm(): {
  confirm: (options: ConfirmOptions) => Promise<boolean>
  dialog: ReactNode
} {
  const [request, setRequest] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((accepted: boolean) => void) | null>(null)

  useEffect(() => {
    return () => {
      resolver.current?.(false)
      resolver.current = null
    }
  }, [])

  const finish = useCallback((accepted: boolean) => {
    const resolve = resolver.current
    resolver.current = null
    setRequest(null)
    resolve?.(accepted)
  }, [])

  const confirm = useCallback((options: ConfirmOptions) => {
    // Cancel any previous pending prompt before opening a new one.
    resolver.current?.(false)
    setRequest(options)
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve
    })
  }, [])

  const dialog = request ? (
    <ConfirmDialog {...request} onConfirm={() => finish(true)} onCancel={() => finish(false)} />
  ) : null

  return { confirm, dialog }
}
