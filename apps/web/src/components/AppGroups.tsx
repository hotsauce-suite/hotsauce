import type { ReactNode } from 'react'
import { type AppGroup, groupEntries, toneColor } from '../apps/groups'
import { entryId, type RailEntry } from '../apps/pins'
import { Icon } from './Icon'

/**
 * The search box above the All apps panel and the phone's Apps sheet (docs/PLAN-app-groups.md).
 * Enter opens the first app that matches.
 */
export function AppSearch({
  value,
  onChange,
  onEnter,
  autoFocus = false,
  testId,
}: {
  value: string
  onChange: (value: string) => void
  onEnter?: (() => void) | undefined
  autoFocus?: boolean
  testId: string
}) {
  return (
    <label className="mx-1 mb-1 flex items-center gap-2 rounded-lg border border-ash bg-paper-sunk px-2.5 focus-within:border-ember">
      <Icon name="search" className="size-4 shrink-0 text-ink-faint" />
      <input
        type="search"
        value={value}
        // biome-ignore lint/a11y/noAutofocus: the launcher opens to type an app's name, as a menu would.
        autoFocus={autoFocus}
        aria-label="Find an app"
        placeholder="Find an app"
        data-testid={testId}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && onEnter) {
            event.preventDefault()
            onEnter()
          }
        }}
        className="h-9 min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-ink-faint focus-visible:shadow-none sm:text-sm"
      />
    </label>
  )
}

/** Every entry once, under its group's heading; groups with nothing to show are left out. */
export function GroupedApps({
  entries,
  query = '',
  columns = 4,
  testId,
  render,
}: {
  entries: readonly RailEntry[]
  query?: string
  columns?: 4 | 5
  testId: string
  render: (entry: RailEntry, group: AppGroup) => ReactNode
}) {
  const rows = groupEntries(entries, query)
  if (rows.length === 0) {
    return (
      <p data-testid={`${testId}-empty`} className="px-2 py-3 text-sm text-ink-faint">
        No app matches “{query.trim()}”.
      </p>
    )
  }
  return (
    <div data-testid={testId}>
      {rows.map(({ group, entries: mine }) => (
        <section key={group.id} aria-labelledby={`${testId}-${group.id}`}>
          <h3
            id={`${testId}-${group.id}`}
            className="flex items-center gap-1.5 px-1 pt-2 pb-1 text-xs font-semibold text-ink-faint"
          >
            <span
              aria-hidden="true"
              className="size-2 rounded-[3px]"
              style={{ background: toneColor(group.id) }}
            />
            {group.name}
          </h3>
          <ul
            aria-label={group.name}
            className={`grid gap-x-0.5 gap-y-1 ${columns === 5 ? 'grid-cols-5' : 'grid-cols-4'}`}
          >
            {mine.map((entry) => (
              <li key={entryId(entry)}>{render(entry, group)}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
