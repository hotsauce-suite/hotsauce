import { useEffect, useMemo, useState } from 'react'
import { calendarApi } from '../../../api/calendar'
import { meetingsApi } from '../../../api/meetings'
import type { AttachMeetingResult, CalendarEvent } from '../../../api/types'
import { Dialog } from '../../../components/Dialog'
import { Icon } from '../../../components/Icon'
import { NEEDS_CONNECTION } from '../../../components/Offline'
import { useOnline } from '../../../lib/connection'
import { dayLabel, timeLabel } from '../format'

const DAY_MS = 24 * 60 * 60 * 1000
const LOOKBACK_DAYS = 14
const LOOKAHEAD_DAYS = 2

const defaultButton =
  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-ash-strong px-3 text-sm text-ink hover:border-ember disabled:opacity-50'

/**
 * Picks a calendar meeting and attaches this voice note (or unattached meeting note) to it so
 * it carries the meeting's title, attendees, calendar link, and series context. On a note already
 * linked to an event (`currentEventId`) it is "Change meeting" (docs/PLAN-right-meeting.md).
 */
export function AttachToMeetingButton({
  space,
  path,
  noteDate,
  currentEventId = null,
  disabled = false,
  className = defaultButton,
  beforeAttach,
  onAttached,
}: {
  space: string
  path: string
  noteDate: Date | null
  /** The event the note is linked to now, left out of the list. */
  currentEventId?: string | null
  disabled?: boolean
  className?: string
  /** Saves unsaved edits before the server patches the note; returns false to abort. */
  beforeAttach: () => Promise<boolean>
  onAttached: (result: AttachMeetingResult) => void | Promise<void>
}) {
  const online = useOnline()
  const changing = currentEventId !== null
  const label = changing ? 'Change meeting' : 'Attach to a meeting'
  const [open, setOpen] = useState(false)
  const [events, setEvents] = useState<CalendarEvent[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [attachingId, setAttachingId] = useState<string | null>(null)
  const [attachError, setAttachError] = useState<string | null>(null)

  const noteDateMs = noteDate?.getTime() ?? null

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setEvents(null)
    setLoadError(null)
    setAttachError(null)
    setQuery('')

    const now = Date.now()
    const anchor = noteDateMs ?? now
    const from = new Date(Math.min(anchor, now) - LOOKBACK_DAYS * DAY_MS).toISOString()
    const to = new Date(Math.max(anchor, now) + LOOKAHEAD_DAYS * DAY_MS).toISOString()

    calendarApi
      .upcoming({ from, to })
      .then((list) => {
        if (cancelled) return
        // Closest meeting to when the note was recorded sits at the top.
        const sorted = list
          .filter((e) => e.id !== currentEventId)
          .sort(
            (a, b) =>
              Math.abs(Date.parse(a.start) - anchor) - Math.abs(Date.parse(b.start) - anchor),
          )
        setEvents(sorted)
      })
      .catch((err) => {
        if (cancelled) return
        setLoadError(err instanceof Error ? err.message : 'Couldn’t load your calendar right now.')
      })

    return () => {
      cancelled = true
    }
  }, [open, noteDateMs, currentEventId])

  const filtered = useMemo(() => {
    if (!events) return []
    const needle = query.trim().toLowerCase()
    if (!needle) return events
    return events.filter((e) => {
      if (e.title.toLowerCase().includes(needle)) return true
      return e.attendees.some(
        (a) =>
          (a.name?.toLowerCase().includes(needle) ?? false) ||
          a.email.toLowerCase().includes(needle),
      )
    })
  }, [events, query])

  const attach = async (event: CalendarEvent) => {
    setAttachingId(event.id)
    setAttachError(null)
    try {
      const saved = await beforeAttach()
      if (!saved) {
        setAttachError('Your latest edits aren’t saved yet. Save them first, then try again.')
        return
      }
      const result = await meetingsApi.attach({
        space,
        path,
        eventId: event.id,
        at: event.start,
      })
      setOpen(false)
      await onAttached(result)
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Couldn’t attach to that meeting.')
    } finally {
      setAttachingId(null)
    }
  }

  return (
    <>
      <button
        type="button"
        data-testid={changing ? 'change-meeting' : 'attach-to-meeting'}
        disabled={disabled || !online}
        {...(online ? {} : { title: NEEDS_CONNECTION })}
        onClick={() => setOpen(true)}
        className={className}
      >
        <Icon name="calendar" />
        {label}
      </button>
      {open ? (
        <Dialog
          title={label}
          onClose={() => {
            if (!attachingId) setOpen(false)
          }}
          testId="attach-meeting-dialog"
        >
          <p className="mb-3 text-sm text-ink-soft">
            {changing
              ? 'Pick the meeting this was. The note takes its title, attendees, and context. What you typed and the transcript stay.'
              : 'Pick a calendar meeting. This note gets its title, attendees, and meeting context, just as if you had recorded it there.'}
          </p>
          <label className="mb-3 block">
            <span className="sr-only">Filter meetings</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter meetings…"
              data-testid="attach-meeting-search"
              disabled={attachingId !== null}
              className="h-9 w-full rounded-lg border border-ash-strong bg-paper-raised px-3 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
            />
          </label>
          {attachError ? (
            <p role="alert" className="mb-3 text-sm text-ember-strong">
              {attachError}
            </p>
          ) : null}
          {loadError ? (
            <p role="alert" className="py-4 text-sm text-ember-strong">
              {loadError}
            </p>
          ) : events === null ? (
            <p role="status" className="py-6 text-center text-sm text-ink-faint">
              Loading your calendar…
            </p>
          ) : filtered.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-faint">
              {events.length === 0
                ? 'No calendar meetings found in the last two weeks.'
                : 'No meetings match that filter.'}
            </p>
          ) : (
            <ul
              data-testid="attach-meeting-list"
              className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5"
            >
              {filtered.map((event) => {
                const start = new Date(event.start)
                const when = Number.isNaN(start.getTime())
                  ? ''
                  : `${dayLabel(start)} · ${timeLabel(start)}`
                const people = event.attendees
                  .map((a) => a.name || a.email)
                  .slice(0, 4)
                  .join(', ')
                const busy = attachingId === event.id
                return (
                  <li key={`${event.id}:${event.start}`}>
                    <button
                      type="button"
                      data-testid="attach-meeting-option"
                      data-event-id={event.id}
                      disabled={attachingId !== null}
                      onClick={() => void attach(event)}
                      className="w-full rounded-lg border border-ash bg-paper-raised px-3 py-2 text-left transition-colors hover:border-ember disabled:opacity-60"
                    >
                      <span className="block truncate text-sm font-medium text-ink">
                        {busy
                          ? `${changing ? 'Moving' : 'Attaching'} to ${event.title}…`
                          : event.title}
                      </span>
                      {when ? <span className="block text-xs text-ink-soft">{when}</span> : null}
                      {people ? (
                        <span className="block truncate text-xs text-ink-faint">{people}</span>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              disabled={attachingId !== null}
              onClick={() => setOpen(false)}
              className="inline-flex h-9 items-center rounded-lg border border-ash-strong px-3 text-sm text-ink hover:border-ember disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </Dialog>
      ) : null}
    </>
  )
}
