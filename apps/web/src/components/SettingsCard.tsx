import type { ReactNode } from 'react'

/**
 * The card every setting sits in (docs/PLAN-settings-padding.md). One look for every Settings page:
 * a rounded card whose rows are padded the same and split by a line. Put each setting in a
 * `SettingsRow` (label left, control right) or a `SettingsBlock` (anything taller: choices, forms,
 * lists). Never put a control straight into the card or straight onto the page.
 */
export const settingsCardClass =
  'mt-4 divide-y divide-ash rounded-xl border border-ash bg-paper-raised/60'
const flushCardClass = 'divide-y divide-ash rounded-xl border border-ash bg-paper-raised/60'

/** Padding for one row or block of a card; also for a card's own children that aren't rows. */
export const settingsRowPad = 'p-4'

export const settingsRowClass = `flex flex-col items-start gap-3 ${settingsRowPad} sm:flex-row sm:items-center`

export function SettingsCard({
  children,
  className = '',
  testId,
  flush = false,
}: {
  children: ReactNode
  className?: string
  testId?: string
  /** No space above, for a section that already spaces its parts (a flex column with a gap). */
  flush?: boolean
}) {
  return (
    <div
      data-settings-card=""
      data-testid={testId}
      className={`${flush ? flushCardClass : settingsCardClass} ${className}`}
    >
      {children}
    </div>
  )
}

/** A label and hint on the left, the control on the right (stacked on a phone). */
export function SettingsRow({
  label,
  hint,
  testId,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  testId?: string
  children?: ReactNode
}) {
  return (
    <div data-settings-row="" className={settingsRowClass} data-testid={testId}>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-ink">{label}</span>
        {hint ? <span className="block text-sm text-ink-soft">{hint}</span> : null}
      </span>
      {children}
    </div>
  )
}

/** A padded part of a card for anything that isn't one label and one control. */
export function SettingsBlock({
  children,
  className = '',
  testId,
}: {
  children: ReactNode
  className?: string
  testId?: string
}) {
  return (
    <div data-settings-row="" data-testid={testId} className={`${settingsRowPad} ${className}`}>
      {children}
    </div>
  )
}
