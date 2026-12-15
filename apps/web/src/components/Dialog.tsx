import { type ReactNode, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useFocusTrap } from './focusTrap'
import { Icon } from './Icon'

interface DialogProps {
  title: string
  onClose: () => void
  children: ReactNode
  testId?: string
  wide?: boolean
  /** False where there is nothing to close to: the pop-up ends only by its own buttons. */
  closable?: boolean
  /** Beside the × at the top right: a thing's ⋯ More (a file's Rename and Delete). */
  actions?: ReactNode
}

/** A modal with a title; Escape and the backdrop close it. */
export function Dialog({
  title,
  onClose,
  children,
  testId,
  wide = false,
  closable = true,
  actions,
}: DialogProps) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)

  useFocusTrap(panel, { onEscape: closable ? onClose : undefined })

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[max(8dvh,calc(1rem+env(safe-area-inset-top)))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        data-dialog-close
        className="fixed inset-0 cursor-default bg-paper-sunk/60 backdrop-blur-[2px]"
        onClick={closable ? onClose : undefined}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={titleId}
        data-testid={testId}
        className={`relative max-h-[calc(100dvh-max(8dvh,calc(1rem+env(safe-area-inset-top)))-max(1rem,env(safe-area-inset-bottom)))] w-full overflow-y-auto rounded-xl border border-ash bg-paper-raised p-5 shadow-float outline-none ${wide ? 'max-w-5xl' : 'max-w-md'}`}
      >
        <div className="mb-4 flex items-start gap-3">
          <h2
            id={titleId}
            className="min-w-0 flex-1 font-display text-xl font-semibold break-words text-ink"
          >
            {title}
          </h2>
          {actions ? (
            <div data-dialog-actions className="-mt-1 flex items-center">
              {actions}
            </div>
          ) : null}
          {/* Every pop-up closes from its top right (docs/PLAN-consistency.md, requirement 9). */}
          {closable ? (
            <button
              type="button"
              aria-label="Close"
              title="Close"
              data-dialog-close
              data-testid="dialog-x"
              onClick={onClose}
              className="-mt-1 -mr-2 flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-soft hover:bg-paper-sunk hover:text-ink"
            >
              <Icon name="close" />
            </button>
          ) : null}
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}
