// Tidy suggestions (docs/PLAN-tidy.md R7): the quiet line at the top of Links, Tasks and Files, the
// review list, "Recently tidied", and the ⋯ menu items that open them. Nothing is put away until
// the member presses the one button under a list they can untick.

import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { HotsauceApiError } from '../../api/client'
import { type TidyApp, type TidyRun, type TidySuggestion, tidyApi } from '../../api/tidy'
import { type ForYouToast, ForYouToastBar } from '../../apps/for-you/ForYouList'
import { primaryButton, secondaryButton } from '../../apps/meetings/components/common'
import { Dialog } from '../Dialog'
import { Icon } from '../Icon'
import { MenuItem } from '../Menu'

const NOUN: Record<TidyApp, { one: string; many: string }> = {
  links: { one: 'page', many: 'pages' },
  tasks: { one: 'task', many: 'tasks' },
  files: { one: 'copy', many: 'copies' },
}

const EMPTY: Record<TidyApp, string> = {
  links: 'Nothing to tidy. Pages you saved over 2 months ago and never opened would show here.',
  tasks: 'Nothing to tidy. Your tasks with no date that are over 30 days old would show here.',
  files: 'Nothing to tidy. Extra copies of the same file you uploaded twice would show here.',
}

const HINT: Record<TidyApp, string> = {
  links: 'They move to Archive. Untick any you want to keep.',
  tasks:
    'They move to Trash, and Recently tidied brings them back for 30 days. Untick any you want to keep.',
  files: 'The oldest copy of each file stays. Recently tidied brings these back for 30 days.',
}

function message(err: unknown, fallback: string): string {
  return err instanceof HotsauceApiError && err.code !== 'network' && err.status < 500
    ? err.message
    : fallback
}

/** "Archive 14 pages", "Move 6 tasks to Trash". */
export function buttonLabel(app: TidyApp, count: number): string {
  const noun = count === 1 ? NOUN[app].one : NOUN[app].many
  return app === 'links' ? `Archive ${count} ${noun}` : `Move ${count} ${noun} to Trash`
}

export interface Tidy {
  /** The line for the top of the list, or null when there is nothing worth saying. */
  line: ReactNode
  /** "Tidy up…" and "Recently tidied", for the app's ⋯ menu. */
  menuItems: (close: () => void) => ReactNode
  /** The dialogs and the Undo toast; render once anywhere on the page. */
  overlays: ReactNode
}

/** `onChanged` runs after anything is put away or brought back, so the page reloads its list. */
export function useTidy(app: TidyApp, onChanged: () => void): Tidy {
  const [suggestion, setSuggestion] = useState<TidySuggestion | null>(null)
  const [open, setOpen] = useState<'review' | 'recent' | null>(null)
  const [toast, setToast] = useState<ForYouToast | null>(null)

  const load = useCallback(async () => {
    try {
      setSuggestion(await tidyApi.suggest(app))
    } catch {
      // A suggestion is a nicety: leave the line off when it can't load.
      setSuggestion(null)
    }
  }, [app])

  useEffect(() => {
    void load()
  }, [load])

  const changed = useCallback(() => {
    onChanged()
    void load()
  }, [onChanged, load])

  const bringBack = useCallback(
    async (run: TidyRun) => {
      try {
        const result = await tidyApi.undo(run.id)
        setToast({
          message:
            result.skipped > 0
              ? `Brought back all but ${result.skipped}`
              : `Brought back ${run.count} ${run.count === 1 ? NOUN[app].one : NOUN[app].many}`,
        })
        changed()
        return true
      } catch (e) {
        setToast({ message: message(e, 'That didn’t work. Check your connection.') })
        return false
      }
    },
    [app, changed],
  )

  const line =
    suggestion?.show && suggestion.items.length > 0 ? (
      <div
        data-testid="tidy-line"
        className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-ash bg-paper-raised px-3 py-2 text-sm"
      >
        <Icon name="sparkle" className="size-4 shrink-0 text-ember" />
        <span className="min-w-0 flex-1 text-ink">{suggestion.label}</span>
        <button
          type="button"
          data-testid="tidy-review"
          className="font-medium text-ember-strong hover:underline"
          onClick={() => setOpen('review')}
        >
          Review
        </button>
        <button
          type="button"
          data-testid="tidy-not-now"
          className="text-ink-soft hover:text-ink hover:underline"
          onClick={async () => {
            setSuggestion((s) => (s ? { ...s, show: false } : s))
            try {
              await tidyApi.notNow(app)
            } catch (e) {
              setToast({ message: message(e, 'That didn’t save. Check your connection.') })
              void load()
            }
          }}
        >
          Not now
        </button>
      </div>
    ) : null

  const menuItems = (close: () => void) => (
    <>
      <MenuItem
        icon="sparkle"
        testId="tidy-open"
        onSelect={() => {
          close()
          void load()
          setOpen('review')
        }}
      >
        Tidy up…
      </MenuItem>
      <MenuItem
        icon="restore"
        testId="tidy-recent"
        onSelect={() => {
          close()
          setOpen('recent')
        }}
      >
        Recently tidied
      </MenuItem>
    </>
  )

  const overlays = (
    <>
      {open === 'review' ? (
        <ReviewDialog
          app={app}
          suggestion={suggestion}
          onClose={() => setOpen(null)}
          onDone={(run, skipped) => {
            setOpen(null)
            setToast({
              message: skipped > 0 ? `${run.label} (${skipped} had changed and stayed)` : run.label,
              undo: () => void bringBack(run),
            })
            changed()
          }}
          onError={(e) =>
            setToast({ message: message(e, 'That didn’t work. Check your connection.') })
          }
        />
      ) : null}
      {open === 'recent' ? (
        <RecentDialog app={app} onClose={() => setOpen(null)} onBringBack={bringBack} />
      ) : null}
      <ForYouToastBar toast={toast} onClose={() => setToast(null)} />
    </>
  )

  return { line, menuItems, overlays }
}

function ReviewDialog({
  app,
  suggestion,
  onClose,
  onDone,
  onError,
}: {
  app: TidyApp
  suggestion: TidySuggestion | null
  onClose: () => void
  onDone: (run: TidyRun, skipped: number) => void
  onError: (e: unknown) => void
}) {
  const items = suggestion?.items ?? []
  const keyOf = (i: { space: string; id: string }) => `${i.space}/${i.id}`
  const [kept, setKept] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const chosen = items.filter((i) => !kept.has(keyOf(i)))

  const confirm = async () => {
    setBusy(true)
    try {
      const result = await tidyApi.apply(
        app,
        chosen.map(({ space, id }) => ({ space, id })),
      )
      onDone(result.run, result.skipped)
    } catch (e) {
      setBusy(false)
      onError(e)
    }
  }

  return (
    <Dialog title={suggestion?.label || 'Tidy up'} onClose={onClose} testId="tidy-dialog">
      {suggestion === null ? (
        <p className="text-sm text-ink-soft">Looking…</p>
      ) : items.length === 0 ? (
        <p data-testid="tidy-empty" className="text-sm text-ink-soft">
          {EMPTY[app]}
        </p>
      ) : (
        <>
          <p className="mb-3 text-sm text-ink-soft">{HINT[app]}</p>
          <ul className="-mx-1 max-h-[50vh] overflow-y-auto" data-testid="tidy-items">
            {items.map((item) => {
              const k = keyOf(item)
              return (
                <li key={k}>
                  <label className="flex cursor-pointer items-start gap-3 rounded-md px-1 py-1.5 hover:bg-paper-sunk">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-ember"
                      checked={!kept.has(k)}
                      data-testid="tidy-item"
                      onChange={() =>
                        setKept((cur) => {
                          const next = new Set(cur)
                          if (next.has(k)) next.delete(k)
                          else next.add(k)
                          return next
                        })
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-ink">{item.title}</span>
                      <span className="block truncate text-xs text-ink-faint">{item.detail}</span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        </>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButton} onClick={onClose}>
          {items.length === 0 ? 'Close' : 'Cancel'}
        </button>
        {items.length > 0 ? (
          <button
            type="button"
            data-testid="tidy-confirm"
            className={primaryButton}
            disabled={busy || chosen.length === 0}
            onClick={() => void confirm()}
          >
            {busy ? 'Tidying…' : buttonLabel(app, chosen.length)}
          </button>
        ) : null}
      </div>
    </Dialog>
  )
}

function RecentDialog({
  app,
  onClose,
  onBringBack,
}: {
  app: TidyApp
  onClose: () => void
  onBringBack: (run: TidyRun) => Promise<boolean>
}) {
  const [runs, setRuns] = useState<TidyRun[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    tidyApi
      .runs(app)
      .then((r) => setRuns(r.runs))
      .catch(() => setFailed(true))
  }, [app])

  return (
    <Dialog title="Recently tidied" onClose={onClose} testId="tidy-recent-dialog">
      {failed ? (
        <p className="text-sm text-ink-soft">Couldn’t load this. Check your connection.</p>
      ) : runs === null ? (
        <p className="text-sm text-ink-soft">Loading…</p>
      ) : runs.length === 0 ? (
        <p data-testid="tidy-recent-empty" className="text-sm text-ink-soft">
          Nothing tidied in the last 30 days.
        </p>
      ) : (
        <ul className="divide-y divide-ash" data-testid="tidy-runs">
          {runs.map((run) => (
            <li key={run.id} className="flex items-center gap-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block text-ink">{run.label}</span>
                <span className="block text-xs text-ink-faint">
                  {new Date(run.at).toLocaleDateString(undefined, {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  })}
                </span>
              </span>
              {run.undone ? (
                <span className="text-xs text-ink-faint">Brought back</span>
              ) : (
                <button
                  type="button"
                  data-testid="tidy-bring-back"
                  className="font-medium text-ember-strong hover:underline disabled:opacity-50"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(run.id)
                    const ok = await onBringBack(run)
                    setBusy(null)
                    if (ok)
                      setRuns(
                        (cur) =>
                          cur?.map((r) => (r.id === run.id ? { ...r, undone: true } : r)) ?? null,
                      )
                  }}
                >
                  {busy === run.id ? 'Bringing back…' : 'Bring back'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end">
        <button type="button" className={secondaryButton} onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  )
}
