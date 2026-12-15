// Catch me up (docs/PLAN-catch-up.md R7): a thin strip above a doc or meeting note saying what
// other people changed since the member last opened it, with a two-line gist and the changes.

import { useEffect, useRef, useState } from 'react'
import {
  type CatchUpChanges,
  type CatchUpPerson,
  type CatchUpView,
  catchUpApi,
} from '../api/catchUp'
import { relativeTime } from '../lib/time'
import { Dialog } from './Dialog'
import { DiffView } from './DiffView'
import { Icon } from './Icon'

export interface CatchUpState {
  /** What the server said when the doc opened; null until then (or offline). */
  view: CatchUpView | null
  /** The member's previous visit: where "New since your last visit" goes in the comments. */
  visitedAt: string | null
}

/**
 * Asks once per opened doc what changed since the last visit, then records this visit, so the next
 * open starts from here. The answer stays for this view of the doc.
 */
export function useCatchUp(space: string, path: string, enabled: boolean): CatchUpState {
  const [view, setView] = useState<CatchUpView | null>(null)
  const asked = useRef<string | null>(null)
  useEffect(() => {
    const key = `${space}\0${path}`
    if (!enabled || asked.current === key) return
    asked.current = key
    let live = true
    let settled = false
    setView(null)
    catchUpApi.get(space, path).then(
      (answer) => {
        settled = true
        if (!live) return
        setView(answer)
        // Best effort: a visit not recorded only means the same strip shows again next time.
        if (answer.head) void catchUpApi.seen(space, path, answer.head).catch(() => {})
      },
      () => {
        settled = true
        // Offline, or a server without catch-up: the doc opens as before.
        if (live) asked.current = null
      },
    )
    return () => {
      live = false
      // Torn down before the answer came (StrictMode, a quick switch): ask again next time.
      if (!settled) asked.current = null
    }
  }, [space, path, enabled])
  return { view, visitedAt: view?.visitedAt ?? null }
}

/** "Rajiv, Ana and 2 others", first names only; an AI tool's change says which tool. */
export function whoChanged(people: CatchUpPerson[], me: string | undefined): string {
  const names = people.map((p) => {
    const first =
      me && p.email.toLowerCase() === me.toLowerCase() ? 'You' : (p.name.split(/\s+/)[0] ?? p.name)
    return p.via ? `${first} via ${p.via}` : first
  })
  const unique = [...new Set(names)]
  if (unique.length <= 3) return unique.join(', ')
  return `${unique.slice(0, 2).join(', ')} and ${unique.length - 2} others`
}

/** "3 h ago", "yesterday", "on Dec 3". */
export function sinceWhen(at: string, now = Date.now()): string {
  const when = relativeTime(at, now)
  if (when === 'just now') return 'a moment ago'
  return /^\d|^yesterday/.test(when) ? when : `on ${when}`
}

export function CatchUpStrip({
  space,
  path,
  catchUp,
  me,
}: {
  space: string
  path: string
  catchUp: CatchUpState
  me: string | undefined
}) {
  const changes = catchUp.view?.changes ?? null
  const [hidden, setHidden] = useState(false)
  const [showing, setShowing] = useState(false)
  const gist = useGist(space, path, changes)
  if (!changes || hidden) return null
  const edits = `${changes.edits} ${changes.edits === 1 ? 'edit' : 'edits'}`
  return (
    <div
      role="status"
      data-testid="catch-up"
      className="border-b border-ember/25 bg-ember-wash/60 px-4 py-2 text-sm text-ink"
    >
      <div className="mx-auto flex max-w-[var(--measure)] items-start gap-3">
        <div className="min-w-0 flex-1">
          <p>
            <span className="font-medium">Changed since your last visit</span>{' '}
            <span className="text-ink-soft">
              {sinceWhen(changes.since)} · {whoChanged(changes.people, me)} · {edits}
            </span>
          </p>
          {gist ? (
            <p data-testid="catch-up-gist" className="mt-0.5 whitespace-pre-line text-ink-soft">
              {gist}
            </p>
          ) : null}
        </div>
        {changes.base ? (
          <button
            type="button"
            data-testid="catch-up-see"
            onClick={() => setShowing(true)}
            className="shrink-0 rounded-md border border-ember/40 px-2.5 py-1 text-xs font-medium text-ember-strong hover:bg-ember-wash"
          >
            See changes
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Hide what changed"
          data-testid="catch-up-hide"
          onClick={() => setHidden(true)}
          className="shrink-0 rounded-md p-1 text-ink-faint hover:bg-paper-sunk hover:text-ink"
        >
          <Icon name="close" className="h-4 w-4" />
        </button>
      </div>
      {showing && changes.base ? (
        <ChangesDialog
          space={space}
          path={path}
          changes={changes}
          base={changes.base}
          me={me}
          onClose={() => setShowing(false)}
        />
      ) : null}
    </div>
  )
}

function lines(n: number, what: string): string {
  return `${n} ${n === 1 ? 'line' : 'lines'} ${what}`
}

function useGist(space: string, path: string, changes: CatchUpChanges | null): string | null {
  const [gist, setGist] = useState<string | null>(null)
  const base = changes?.base ?? null
  const head = changes?.head ?? null
  useEffect(() => {
    setGist(null)
    if (!base || !head) return
    let live = true
    catchUpApi.gist(space, path, base, head).then(
      (r) => live && setGist(r.gist),
      () => {},
    )
    return () => {
      live = false
    }
  }, [space, path, base, head])
  return gist
}

function ChangesDialog({
  space,
  path,
  changes,
  base,
  me,
  onClose,
}: {
  space: string
  path: string
  changes: CatchUpChanges
  base: string
  me: string | undefined
  onClose: () => void
}) {
  const [diff, setDiff] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    catchUpApi.diff(space, path, base, changes.head).then(
      (r) => live && setDiff(r.diff),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [space, path, base, changes.head])
  return (
    <Dialog
      title="What changed since your last visit"
      onClose={onClose}
      wide
      testId="catch-up-changes"
    >
      <p className="mb-3 text-sm text-ink-soft">
        {whoChanged(changes.people, me)} · {lines(changes.added, 'added')},{' '}
        {lines(changes.removed, 'removed')}
      </p>
      {failed ? (
        <p className="text-sm text-ink-soft">The changes didn’t load. Try again in a moment.</p>
      ) : diff === null ? (
        <p className="text-sm text-ink-faint">Loading…</p>
      ) : (
        <div className="max-h-[60dvh] overflow-y-auto">
          <DiffView diff={diff} />
        </div>
      )}
    </Dialog>
  )
}
