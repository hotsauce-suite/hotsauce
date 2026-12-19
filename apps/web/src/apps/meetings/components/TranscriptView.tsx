import {
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react'
import { Icon } from '../../../components/Icon'
import { IconButton } from '../../../components/TopBar'
import { formatClock } from '../format'
import { type TranscriptGroup, transcriptText } from './transcriptGroups'

/** Within this many pixels of the end counts as "at the bottom", so new lines follow. */
const STICKY_PX = 32

export type LiveView = 'notes' | 'transcript' | 'assist'

/**
 * The live meeting's Notes | Transcript switch (docs/PLAN-live-transcript.md R3), with Copy
 * and Find beside it while the transcript shows, plus an Assist tab on compact/phone screens.
 */
export function ViewSwitch({
  view,
  onView,
  shortcut,
  assistTab,
  trailing,
}: {
  view: LiveView
  onView: (view: LiveView) => void
  /** The flip shortcut's hint, e.g. "⌥⌘T". */
  shortcut?: string
  /** Shown on compact/phone screens as a third tab instead of the desktop side pane. */
  assistTab?: { on: boolean; unread: number } | undefined
  trailing?: ReactNode
}) {
  const option = (
    value: LiveView,
    icon: 'notes' | 'transcript' | 'sparkle',
    label: string,
    opts?: { hint?: string; badge?: number; activeDot?: boolean },
  ) => {
    const on = view === value
    return (
      <button
        type="button"
        aria-pressed={on}
        data-testid={`view-${value}`}
        title={opts?.hint ? `${label} (${opts.hint})` : label}
        onClick={() => onView(value)}
        className={`relative flex h-8 items-center gap-1.5 rounded-full px-3 text-sm transition-colors ${
          on ? 'bg-paper-raised text-ink shadow-sm' : 'text-ink-soft hover:text-ink'
        }`}
      >
        <Icon name={icon} className={`size-4 ${opts?.activeDot ? 'text-ember' : ''}`} />
        <span className="max-sm:sr-only">{label}</span>
        {opts?.badge && opts.badge > 0 ? (
          <>
            <span
              data-testid="view-assist-unread"
              className="size-1.5 rounded-full bg-ember"
              aria-hidden="true"
            />
            <span className="sr-only">{opts.badge} new</span>
          </>
        ) : null}
      </button>
    )
  }
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 px-3 md:px-6">
      {/* biome-ignore lint/a11y/useSemanticElements: a segmented view toggle, not a form fieldset */}
      <div
        role="group"
        aria-label="Show"
        className="flex items-center gap-0.5 rounded-full border border-ash/70 bg-paper-sunk/60 p-0.5"
      >
        {option('notes', 'notes', 'Notes', shortcut ? { hint: shortcut } : undefined)}
        {option(
          'transcript',
          'transcript',
          'Transcript',
          shortcut ? { hint: shortcut } : undefined,
        )}
        {assistTab
          ? option('assist', 'sparkle', 'Assist', {
              badge: assistTab.unread,
              activeDot: assistTab.on,
            })
          : null}
      </div>
      <div className="flex flex-1 items-center justify-end gap-1">{trailing}</div>
    </div>
  )
}

/** Copy and Find for the transcript (R6, R7). */
export function TranscriptTools({
  groups,
  query,
  onQuery,
  notify,
}: {
  groups: readonly TranscriptGroup[]
  query: string | null
  onQuery: (query: string | null) => void
  notify: (message: string) => void
}) {
  const copy = async () => {
    const text = transcriptText(groups)
    if (!text) return notify('Nothing has been said yet.')
    try {
      await navigator.clipboard.writeText(text)
      notify('Transcript copied.')
    } catch {
      notify('The transcript couldn’t be copied.')
    }
  }
  return (
    <>
      {query !== null ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: opened by the Find button, to type at once.
          autoFocus
          type="search"
          data-testid="transcript-find"
          aria-label="Find in transcript"
          placeholder="Find in transcript"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              onQuery(null)
            }
          }}
          className="h-8 w-full min-w-0 max-w-56 flex-1 rounded-lg border border-ash bg-paper-raised px-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none sm:w-56"
        />
      ) : null}
      <IconButton
        icon="search"
        label={query === null ? 'Find in transcript' : 'Close find'}
        pressed={query !== null}
        testId="transcript-find-toggle"
        onClick={() => onQuery(query === null ? '' : null)}
      />
      <IconButton
        icon="copy"
        label="Copy transcript"
        testId="transcript-copy"
        onClick={() => void copy()}
      />
    </>
  )
}

function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>
  const lower = text.toLowerCase()
  const needle = query.toLowerCase()
  const parts: ReactNode[] = []
  let from = 0
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push(text.slice(from, at))
    parts.push(
      <mark key={at} className="rounded-sm bg-ember-wash text-ink">
        {text.slice(at, at + needle.length)}
      </mark>,
    )
    from = at + needle.length
  }
  if (from < text.length) parts.push(text.slice(from))
  return <>{parts}</>
}

function Dots() {
  return (
    <span aria-hidden="true" className="ml-1.5 inline-flex items-center gap-1 align-middle">
      {[0, 200, 400].map((delay) => (
        <span
          key={delay}
          style={{ animationDelay: `${delay}ms` }}
          className="size-1 rounded-full bg-ink-faint motion-safe:animate-pulse"
        />
      ))}
    </span>
  )
}

/**
 * The live transcript (R3), in readable speaker-and-time rows like the saved note's side pane.
 * It follows new lines only while the reader is at the bottom (R5); Find narrows to matches (R7).
 */
export function TranscriptView({
  groups,
  query = '',
  ref,
}: {
  groups: readonly TranscriptGroup[]
  query?: string
  ref?: Ref<HTMLDivElement>
}) {
  const list = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => list.current as HTMLDivElement)
  const atBottom = useRef(true)
  const needle = query.trim()
  const shown = useMemo(
    () =>
      needle
        ? groups.filter((g) =>
            `${g.text} ${g.pending}`.toLowerCase().includes(needle.toLowerCase()),
          )
        : groups,
    [groups, needle],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: follows each new line, not a Find change.
  useLayoutEffect(() => {
    const el = list.current
    if (el && atBottom.current && !needle) el.scrollTop = el.scrollHeight
  }, [groups])

  return (
    <div
      ref={list}
      data-testid="transcript-view"
      // Scrolls by keyboard, and takes focus when the view opens.
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable.
      tabIndex={0}
      onScroll={(event) => {
        const el = event.currentTarget
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_PX
      }}
      className="min-h-0 flex-1 overflow-y-auto px-3 pb-8 focus:outline-none md:px-6"
    >
      <ol
        aria-live="polite"
        aria-label="Live transcript"
        className="mx-auto max-w-3xl divide-y divide-ash/50"
      >
        {groups.length === 0 ? (
          <li className="py-6 text-sm text-ink-faint">
            The transcript appears here as people talk.
          </li>
        ) : shown.length === 0 ? (
          <li className="py-6 text-sm text-ink-faint">No lines match “{needle}”.</li>
        ) : (
          shown.map((group) => (
            <li
              key={group.key}
              data-testid="transcript-group"
              data-track={group.track}
              className="grid items-baseline gap-x-5 gap-y-1 py-3 sm:grid-cols-[9rem_minmax(0,1fr)]"
            >
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 sm:flex-col sm:gap-y-1">
                <span
                  data-testid="transcript-speaker"
                  className={`min-w-0 wrap-anywhere text-sm font-semibold leading-5 ${group.track === 'me' ? 'text-ember-strong' : 'text-moss'}`}
                >
                  {group.label}
                </span>
                <span className="shrink-0 font-mono text-xs tabular-nums text-ink-faint">
                  {formatClock(group.at)}
                </span>
              </div>
              <p className="min-w-0 max-w-[65ch] wrap-anywhere text-sm leading-6 text-ink">
                <Highlighted text={group.text} query={needle} />
                {group.pending ? (
                  <span data-testid="transcript-pending" className="text-ink-faint">
                    {group.text ? ' ' : ''}
                    <Highlighted text={group.pending} query={needle} />
                    <Dots />
                  </span>
                ) : null}
              </p>
            </li>
          ))
        )}
      </ol>
    </div>
  )
}
