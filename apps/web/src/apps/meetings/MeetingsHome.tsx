import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { calendarApi } from '../../api/calendar'
import { HotsauceApiError } from '../../api/client'
import { meetingsApi } from '../../api/meetings'
import type {
  CalendarEvent,
  CalendarStatus,
  CoverageItem,
  MeetingFilters,
  MeetingSession,
  MeetingState,
  MeetingSummary,
} from '../../api/types'
import { isVoiceEdition, product } from '../../brand/product'
import { useShell } from '../../components/AppShell'
import { EmptyState } from '../../components/EmptyState'
import { Icon } from '../../components/Icon'
import { ListBar, ListColumn, listHeading, matchesName } from '../../components/ListBar'
import { listCardClass } from '../../components/ListCard'
import { LoadError } from '../../components/LoadError'
import { MenuItem } from '../../components/Menu'
import { needsConnection } from '../../components/Offline'
import { MainButton, MoreMenu, secondaryHeaderButton } from '../../components/PageHeader'
import { RecipeAskBar } from '../../components/recipes/RecipeAskBar'
import { useListKeys } from '../../keyboard/listKeys'
import { useOnline } from '../../lib/connection'
import { isMyEmail, myEmails } from '../../lib/myEmails'
import { refreshWhileVisible } from '../../lib/pageVisibility'
import { meetingUrl } from '../../lib/paths'
import { useSession } from '../../state/session'
import { ActionItems } from './ActionItems'
import { captureAudio } from './audio/capture'
import { MeetingsPageHeader, primaryButton, secondaryButton } from './components/common'
import { PrepCard } from './components/PrepCard'
import { useNow } from './components/RecordingIndicator'
import { TranscriptRecovery } from './components/TranscriptRecovery'
import { UploadRecordingDialog } from './components/UploadRecordingDialog'
import { FolderSuggestionChip, MoveToFolderButton } from './folders/Folders'
import { suggestionFor, useMeetingFolders } from './folders/store'
import {
  attendeeName,
  dayKey,
  dayLabel,
  defaultMeetingTitle,
  startOfDay,
  timeLabel,
} from './format'
import { missingTranscript, type SaveOptions } from './live/liveState'
import {
  anchorScrollTop,
  hasActiveFilters,
  PAST_CHUNK_SIZE,
  pastMeetingsWindow,
  scrollDirectionToAnchor,
} from './timeline'
import { useMeetingList } from './useMeetingList'

const CALENDAR_REFRESH_MS = 60_000
const SOON_MS = 10 * 60_000

/**
 * The calendar, from the server's cache: asks it to sync with Google once when the page opens
 * (then reloads), and re-reads every minute while the page is visible. `status` is the last
 * sync's outcome.
 */
function useUpcoming(): {
  events: CalendarEvent[]
  failed: string | null
  status: CalendarStatus | null
  /** Bumps when the opening refresh has finished, for anything else read from the cache. */
  refreshed: number
} {
  const [events, setEvents] = useState<CalendarEvent[]>([])
  // Why the calendar didn't load: the server's reason when it refused (a missing calendar
  // grant says what to do), else a plain fallback.
  const [failed, setFailed] = useState<string | null>(null)
  const [status, setStatus] = useState<CalendarStatus | null>(null)
  const [refreshed, setRefreshed] = useState(0)
  useEffect(() => {
    let cancelled = false
    const load = () => {
      const from = startOfDay(new Date())
      const to = new Date(from.getTime() + 8 * 86_400_000)
      calendarApi.upcoming({ from: from.toISOString(), to: to.toISOString() }).then(
        (list) => {
          if (cancelled) return
          setEvents(list)
          setFailed(null)
        },
        (err: unknown) => {
          if (cancelled) return
          setFailed(
            err instanceof HotsauceApiError && err.status === 403
              ? err.message
              : 'Your calendar didn’t load.',
          )
        },
      )
    }
    load()
    calendarApi
      .refresh()
      .then(
        (s) => {
          if (!cancelled) setStatus(s)
        },
        () => {},
      )
      .finally(() => {
        if (cancelled) return
        load()
        setRefreshed((n) => n + 1)
      })
    // Waits while the page is hidden; catches up once when it's visible, so "In 5 min" is current.
    const refresher = refreshWhileVisible(() => {
      load()
      calendarApi.status().then(
        (s) => {
          if (!cancelled) setStatus(s)
        },
        () => {},
      )
    }, CALENDAR_REFRESH_MS)
    return () => {
      cancelled = true
      refresher.stop()
    }
  }, [])
  return { events, failed, status, refreshed }
}

/** Past meetings with others and whether they have notes; none when the server can't say. */
function useCoverage(refreshed: number): CoverageItem[] {
  const [items, setItems] = useState<CoverageItem[]>([])
  useEffect(() => {
    if (refreshed === 0) return
    let cancelled = false
    calendarApi.coverage().then(
      (list) => {
        if (!cancelled && Array.isArray(list)) setItems(list)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [refreshed])
  return items
}

/** The member's meetings not saved yet; none when the server can't say (it's a convenience). */
function useUnsavedSessions(): MeetingSession[] {
  const [sessions, setSessions] = useState<MeetingSession[]>([])
  useEffect(() => {
    let cancelled = false
    meetingsApi.unsavedSessions().then(
      (list) => {
        if (!cancelled && Array.isArray(list)) setSessions(list)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [])
  return sessions
}

function groupByDay<T>(items: T[], dateOf: (item: T) => Date): Array<{ day: Date; items: T[] }> {
  const groups = new Map<string, { day: Date; items: T[] }>()
  for (const item of items) {
    const date = dateOf(item)
    const key = dayKey(date)
    const group = groups.get(key) ?? { day: date, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  return [...groups.values()]
}

const NO_FILTERS: MeetingFilters = {}

/** `/meetings`: anchored at Today / Coming up, scroll up for past saved notes, with pinned search & filters. */
export default function MeetingsHome() {
  const { events, failed, status, refreshed } = useUpcoming()
  const coverage = useCoverage(refreshed)
  const unsaved = useUnsavedSessions()
  const [filters, setFilters] = useState<MeetingFilters>({})
  const now = useNow(30_000)
  // The row's search looks through the meetings by name and by who was there; while it has
  // words in it, the matches are all the page shows.
  const [q, setQ] = useState('')
  const searching = q.trim() !== ''
  const filtering = !searching && hasActiveFilters(filters)
  const inTimeline = !searching && !filtering
  // The filters are out of sight while searching, so they don't apply then.
  const list = useMeetingList(searching ? NO_FILTERS : filters)
  const { openSearch, compact } = useShell()
  const navigate = useNavigate()
  const session = useSession()
  const found = useMemo(
    () =>
      searching
        ? list.meetings.filter((m) =>
            matchesName(`${m.title} ${m.attendees.map(attendeeName).join(' ')}`, q),
          )
        : [],
    [list.meetings, q, searching],
  )

  const [visiblePast, setVisiblePast] = useState(PAST_CHUNK_SIZE)
  const past = useMemo(
    () => pastMeetingsWindow(list.meetings, visiblePast),
    [list.meetings, visiblePast],
  )
  // When there are no saved meetings yet, show the empty state visually below Coming up so Coming
  // up stays at the top of the viewport (and clear of the mobile Ask button) without unmounting
  // MeetingList during load. Load errors stay at the top so they are never hidden under Coming up.
  const pastBelow = list.status === 'ready' && past.items.length === 0

  const scrollRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  const anchoredRef = useRef(false)
  const userScrolledRef = useRef(false)
  const programmaticTargetRef = useRef<number | null>(null)
  const prevInTimelineRef = useRef(inTimeline)
  const pendingPrependRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null)
  const [todayDirection, setTodayDirection] = useState<'down' | 'up' | null>(null)

  const setProgrammaticScrollTop = useCallback((scroller: HTMLDivElement, target: number) => {
    scroller.scrollTop = target
    // Record the clamped position the browser applied so the async scroll event on the next frame
    // is recognized as programmatic rather than user-initiated.
    programmaticTargetRef.current = scroller.scrollTop
  }, [])

  const updateTodayDirection = useCallback(() => {
    const scroller = scrollRef.current
    const anchor = anchorRef.current
    if (!inTimeline || !scroller || !anchor || past.items.length === 0) {
      setTodayDirection(null)
      return
    }
    const sRect = scroller.getBoundingClientRect()
    if (sRect.height === 0) {
      setTodayDirection(null)
      return
    }
    const aRect = anchor.getBoundingClientRect()
    setTodayDirection(scrollDirectionToAnchor(sRect.top, sRect.bottom, aRect.top, aRect.bottom))
  }, [inTimeline, past.items.length])

  const scrollToToday = useCallback(() => {
    const scroller = scrollRef.current
    const anchor = anchorRef.current
    if (!scroller || !anchor) return
    const sRect = scroller.getBoundingClientRect()
    const aRect = anchor.getBoundingClientRect()
    const target = anchorScrollTop(sRect.top, aRect.top, scroller.scrollTop)
    setProgrammaticScrollTop(scroller, target)
  }, [setProgrammaticScrollTop])

  // Leaving the timeline resets scroll to top; returning from search/filters arms a fresh anchor.
  useLayoutEffect(() => {
    const wasInTimeline = prevInTimelineRef.current
    prevInTimelineRef.current = inTimeline
    if (!inTimeline) {
      anchoredRef.current = false
      userScrolledRef.current = false
      setTodayDirection(null)
      if (scrollRef.current) setProgrammaticScrollTop(scrollRef.current, 0)
    } else if (!wasInTimeline) {
      anchoredRef.current = false
      userScrolledRef.current = false
    }
  }, [inTimeline, setProgrammaticScrollTop])

  // Keep the visible row fixed when older saved notes prepend above the viewport.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `visiblePast` triggers scroll compensation after prepending.
  useLayoutEffect(() => {
    const pending = pendingPrependRef.current
    const scroller = scrollRef.current
    if (!pending || !scroller) return
    pendingPrependRef.current = null
    const delta = scroller.scrollHeight - pending.prevScrollHeight
    if (delta > 0) {
      setProgrammaticScrollTop(scroller, pending.prevScrollTop + delta)
    }
    updateTodayDirection()
  }, [visiblePast, setProgrammaticScrollTop, updateTodayDirection])

  // Land on Today / Coming up once saved notes are mounted, unless the user already scrolled.
  useLayoutEffect(() => {
    if (!inTimeline) return
    if (list.status !== 'ready' || past.items.length === 0) {
      setTodayDirection(null)
      return
    }
    if (anchoredRef.current || userScrolledRef.current) {
      updateTodayDirection()
      return
    }
    scrollToToday()
    anchoredRef.current = true
    updateTodayDirection()
  }, [inTimeline, list.status, past.items.length, scrollToToday, updateTodayDirection])

  const loadOlder = () => {
    const scroller = scrollRef.current
    if (scroller) {
      pendingPrependRef.current = {
        prevScrollHeight: scroller.scrollHeight,
        prevScrollTop: scroller.scrollTop,
      }
    }
    setVisiblePast((n) => n + PAST_CHUNK_SIZE)
  }

  useEffect(() => {
    document.title = `${product()} Meetings`
  }, [])

  const online = useOnline()
  const [uploadOpen, setUploadOpen] = useState(false)
  const upcoming = events.filter((e) => Date.parse(e.end) > now)
  const voiceMobile = compact && isVoiceEdition()
  const [startingInstant, setStartingInstant] = useState(false)

  const startInstant = async (event?: CalendarEvent) => {
    if (startingInstant) return
    setStartingInstant(true)
    try {
      const capture = await captureAudio('mic-only')
      const [{ beginLive, currentLive }, { patchLive }] = await Promise.all([
        import('./live/controller'),
        import('./live/liveState'),
      ])
      const active = currentLive()
      if (active) {
        capture.stop()
        navigate(`/meetings/live/${encodeURIComponent(active.session.id)}`)
        return
      }
      try {
        const created = await meetingsApi.createSession({
          title: event?.title || defaultMeetingTitle(),
          template: 'general',
          ...(event ? { calendarEventId: event.id } : {}),
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
        const meeting = beginLive(created)
        meeting.attachCapture(capture).catch(() => {
          patchLive({
            error: `${product()} couldn’t start recording audio. Resume capture to try again.`,
          })
        })
        navigate(`/meetings/live/${encodeURIComponent(created.id)}`)
      } catch (err) {
        capture.stop()
        throw err
      }
    } catch (err) {
      session.notify(
        err instanceof Error ? err.message : 'Couldn’t start recording right away. Opening setup…',
      )
      navigate(event ? `/meetings/start?event=${encodeURIComponent(event.id)}` : '/meetings/start')
    } finally {
      setStartingInstant(false)
    }
  }

  return (
    <>
      <MeetingsPageHeader title="Meetings">
        {isVoiceEdition() ? (
          <Link
            to="/meetings/upload"
            data-testid="upload-audio-link"
            aria-label="Upload audio"
            title="Upload audio or video"
            className="tap-target flex size-9 shrink-0 items-center justify-center rounded-lg border border-ash-strong text-ink-soft hover:border-ember hover:text-ink"
          >
            <Icon name="upload" className="size-4" />
          </Link>
        ) : compact ? (
          online ? (
            <MoreMenu>
              {(close) => (
                <MenuItem
                  icon="upload"
                  testId="upload-recording"
                  onSelect={() => {
                    close()
                    setUploadOpen(true)
                  }}
                >
                  Upload recording
                </MenuItem>
              )}
            </MoreMenu>
          ) : null
        ) : (
          <button
            type="button"
            data-testid="upload-recording"
            className={secondaryHeaderButton}
            onClick={() => setUploadOpen(true)}
            {...needsConnection(online)}
          >
            <Icon name="upload" />
            Upload recording
          </button>
        )}
        {voiceMobile ? (
          <MainButton
            icon="mic"
            onClick={() => void startInstant()}
            disabled={startingInstant}
            testId="new-meeting"
          >
            {startingInstant ? 'Starting…' : 'Record'}
          </MainButton>
        ) : (
          <MainButton icon="mic" to="/meetings/start" testId="new-meeting">
            New meeting
          </MainButton>
        )}
      </MeetingsPageHeader>
      {uploadOpen ? <UploadRecordingDialog onClose={() => setUploadOpen(false)} /> : null}
      <div data-testid="meetings-home" className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 border-b border-ash/70 bg-paper">
          <div className="mx-auto w-full max-w-3xl px-4 pt-4 pb-3 md:px-8">
            <ListBar
              className="mb-0"
              search={{
                value: q,
                onChange: setQ,
                label: 'Search meetings',
                placeholder: 'Search by name or person',
                testId: 'meetings-search',
              }}
            />
            {!searching ? (
              <div className="mt-2.5">
                <Filters filters={filters} onChange={setFilters} />
              </div>
            ) : null}
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {inTimeline && todayDirection ? (
            <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
              <button
                type="button"
                data-testid="jump-to-today"
                onClick={() => {
                  scrollToToday()
                  updateTodayDirection()
                }}
                className="pointer-events-auto inline-flex h-8 items-center gap-1 rounded-full border border-ash-strong bg-paper-raised px-3 text-xs font-medium text-ink shadow-sm hover:border-ember"
              >
                <span aria-hidden="true">{todayDirection === 'down' ? '↓' : '↑'}</span>
                Today
              </button>
            </div>
          ) : null}
          <div
            ref={scrollRef}
            data-testid="meetings-scroll"
            onWheel={() => {
              programmaticTargetRef.current = null
              userScrolledRef.current = true
            }}
            onTouchStart={() => {
              programmaticTargetRef.current = null
              userScrolledRef.current = true
            }}
            onScroll={() => {
              const scroller = scrollRef.current
              if (
                scroller &&
                programmaticTargetRef.current !== null &&
                Math.abs(scroller.scrollTop - programmaticTargetRef.current) <= 1
              ) {
                programmaticTargetRef.current = null
              } else {
                programmaticTargetRef.current = null
                userScrolledRef.current = true
              }
              updateTodayDirection()
            }}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            <ListColumn width="reading" className="pt-4">
              {searching ? (
                <>
                  {list.status === 'loading' ? (
                    <p className="text-sm text-ink-faint">Loading meetings…</p>
                  ) : null}
                  <MeetingList
                    list={found}
                    status={list.status}
                    onRetry={list.reload}
                    now={now}
                    searching
                  />
                  {/* The row looks at names and people; this opens the search of what was said. */}
                  <button
                    type="button"
                    className={`${secondaryButton} mt-5`}
                    data-testid="meetings-search-inside"
                    onClick={openSearch}
                  >
                    <Icon name="search" />
                    Search inside notes and transcripts
                  </button>
                </>
              ) : (
                <div className="flex flex-col">
                  <section
                    aria-labelledby="past-meetings"
                    className={!filtering && pastBelow ? 'order-2 mt-12' : 'order-1'}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h2 id="past-meetings" className={listHeading}>
                        All meetings
                      </h2>
                      {!filtering && past.remaining > 0 ? (
                        <button
                          type="button"
                          data-testid="load-older-meetings"
                          onClick={loadOlder}
                          className={secondaryButton}
                        >
                          Load older meetings ({past.remaining} more)
                        </button>
                      ) : null}
                    </div>
                    <MeetingList
                      list={filtering ? list.meetings : past.items}
                      status={list.status}
                      onRetry={list.reload}
                      now={now}
                    />
                  </section>

                  {!filtering ? (
                    <>
                      <div
                        ref={anchorRef}
                        data-testid="meetings-today-anchor"
                        className={
                          pastBelow
                            ? 'order-1'
                            : past.items.length > 0
                              ? 'order-2 mt-10 border-t border-ash/70 pt-8'
                              : 'order-2 mt-10'
                        }
                      >
                        {unsaved.length > 0 ? (
                          <ul aria-label="Meetings not saved yet" className="mb-8 space-y-2">
                            {unsaved.map((s) => (
                              <UnsavedRow key={s.id} session={s} now={now} />
                            ))}
                          </ul>
                        ) : null}
                        <section aria-labelledby="coming-up">
                          <div className="flex flex-wrap items-end justify-between gap-3">
                            <h2 id="coming-up" className={listHeading}>
                              Coming up
                            </h2>
                            <ReminderLink />
                          </div>
                          {failed ? (
                            <p data-testid="calendar-failed" className="mt-2 text-sm text-ink-soft">
                              {failed} You can still start a meeting yourself.
                            </p>
                          ) : status?.error ? (
                            <CalendarStatusLine status={status} error={status.error} now={now} />
                          ) : null}
                          {!failed && upcoming.length === 0 ? (
                            <p className="mt-2 text-sm text-ink-soft">
                              Nothing else on your calendar this week.
                            </p>
                          ) : null}
                          {groupByDay(upcoming, (e) => new Date(e.start)).map((group) => (
                            <div key={dayKey(group.day)} className="mt-4">
                              <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-ink-faint uppercase">
                                {dayLabel(group.day, new Date(now))}
                              </h3>
                              <ul className="space-y-2">
                                {group.items.map((event) => (
                                  <EventRow
                                    key={event.id}
                                    event={event}
                                    now={now}
                                    onInstantStart={
                                      voiceMobile ? () => void startInstant(event) : undefined
                                    }
                                    starting={startingInstant}
                                  />
                                ))}
                              </ul>
                            </div>
                          ))}
                        </section>
                      </div>

                      <div className="order-3">
                        <ActionItems />

                        <RecentMeetings items={coverage} now={now} />
                      </div>
                    </>
                  ) : null}
                </div>
              )}
            </ListColumn>
          </div>
        </div>
      </div>
      {isVoiceEdition() ? null : (
        <RecipeAskBar placeholder="Ask anything, or type / for a recipe" />
      )}
    </>
  )
}

/** The calendar shown is the cached one, because the last sync with Google failed. */
function CalendarStatusLine({
  status,
  error,
  now,
}: {
  status: CalendarStatus
  error: string
  now: number
}) {
  const synced = status.lastSyncedAt ? new Date(status.lastSyncedAt) : null
  const day = synced ? dayLabel(synced, new Date(now)) : null
  const when = synced
    ? `Calendar last updated ${day === 'Today' ? '' : `${day}, `}${timeLabel(synced)}`
    : 'Calendar not updated yet'
  return (
    <p data-testid="calendar-status" className="mt-2 text-xs text-ink-faint">
      {when} — Google didn’t answer: {error}
    </p>
  )
}

/** The last two weeks' meetings with others, newest first, and whether each has notes. */
function RecentMeetings({ items, now }: { items: CoverageItem[]; now: number }) {
  const session = useSession()
  if (items.length === 0) return null
  return (
    <section aria-labelledby="recent-meetings" className="mt-12">
      <h2 id="recent-meetings" className={listHeading}>
        Recent meetings
      </h2>
      <ul data-testid="coverage" data-list-card="" className={`${listCardClass} mt-4`}>
        {items.map(({ event, note }) => {
          const start = new Date(event.start)
          const day = dayLabel(start, new Date(now))
          const others = event.attendees.filter((a) => !isMyEmail(session.me?.principal, a.email))
          return (
            <li
              key={event.id}
              data-testid="coverage-item"
              data-event-id={event.id}
              data-has-notes={note ? 'true' : 'false'}
              className="flex items-center gap-4 px-4 py-2.5"
            >
              <span className="w-24 shrink-0 text-sm tabular-nums">
                <span className="block truncate text-ink-soft">{day}</span>
                <span className="block text-xs text-ink-faint">{timeLabel(start)}</span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink">{event.title}</span>
                <span className="block truncate text-sm text-ink-soft">
                  {others.map((a) => a.name ?? attendeeName(a.email)).join(', ')}
                </span>
              </span>
              {note ? (
                <Link
                  to={meetingUrl(note.space, note.path)}
                  data-testid="coverage-note-link"
                  className="shrink-0 text-sm text-ink underline decoration-ash-strong underline-offset-2 hover:decoration-ember"
                >
                  Notes
                </Link>
              ) : (
                <span className="shrink-0 text-sm text-ink-faint">No notes</span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Reminders are switched on per device in Settings, alongside task reminders. */
function ReminderLink() {
  return (
    <Link
      to="/settings#notifications"
      data-testid="meeting-reminders-link"
      className="flex items-center gap-1.5 text-sm text-ink-soft hover:text-ink"
    >
      <Icon name="bell" className="size-4" />
      Reminders
    </Link>
  )
}

const STATE_LABEL: Record<MeetingState, string> = {
  recording: 'Recording',
  paused: 'Paused',
  stopped: 'Stopped',
  saved: 'Saved',
}

/** A meeting still open on the server (left running, or its save failed): Resume or Stop. */
function UnsavedRow({ session, now }: { session: MeetingSession; now: number }) {
  const navigate = useNavigate()
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const started = new Date(session.startedAt)
  const day = dayLabel(started, new Date(now))

  const { notify } = useSession()
  const stop = async (opts: SaveOptions = {}) => {
    setStopping(true)
    setError(null)
    try {
      // The controller (and its audio code) loads only when a meeting is stopped from here.
      const { stopSession } = await import('./live/controller')
      const saved = await stopSession(session.id, opts)
      if (saved.transcriptMissing) notify('No transcript was received for this recording.')
      navigate(meetingUrl(saved.space, saved.path), { state: { enhance: true } })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The meeting didn’t stop. Try again.')
      setStopping(false)
    }
  }

  return (
    <li
      data-testid="open-session"
      data-session-id={session.id}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-ember/40 bg-ember-wash px-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-ink">{session.title}</p>
        <p className="truncate text-sm text-ink-soft">
          {STATE_LABEL[session.state]} · started {day === 'Today' ? '' : `${day}, `}
          {timeLabel(started)}
        </p>
      </div>
      <Link
        to={`/meetings/live/${encodeURIComponent(session.id)}`}
        data-testid="open-session-resume"
        className={`${secondaryButton} h-9 px-3`}
      >
        Resume
      </Link>
      {error && missingTranscript(error) ? (
        <TranscriptRecovery message={error} busy={stopping} save={stop} />
      ) : (
        <button
          type="button"
          data-testid="open-session-stop"
          onClick={() => void stop()}
          disabled={stopping}
          className={`${primaryButton} h-9 px-3`}
        >
          {stopping ? 'Saving…' : 'Stop'}
        </button>
      )}
      {error ? (
        <p role="alert" className="w-full text-sm text-ember-strong">
          {error}
        </p>
      ) : null}
    </li>
  )
}

function EventRow({
  event,
  now,
  onInstantStart,
  starting,
}: {
  event: CalendarEvent
  now: number
  onInstantStart?: (() => void) | undefined
  starting?: boolean
}) {
  const session = useSession()
  // Click a meeting for its prep (PLAN-meeting-prep R7); `?prep=<id>` opens one from a link.
  const [params] = useSearchParams()
  const [open, setOpen] = useState(() => params.get('prep') === event.id)
  const start = Date.parse(event.start)
  const soon = start - now < SOON_MS
  const others = event.attendees.filter((a) => !isMyEmail(session.me?.principal, a.email))
  const minutes = Math.max(0, Math.ceil((start - now) / 60_000))
  return (
    <li
      data-testid="calendar-event"
      data-event-id={event.id}
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3 ${
        soon ? 'border-ember/40 bg-ember-wash' : 'border-ash bg-paper-raised/60'
      }`}
    >
      <div className="w-16 shrink-0 text-sm sm:w-24">
        <span className="block font-medium text-ink tabular-nums">
          {timeLabel(new Date(event.start))}
        </span>
        <span className={`block text-xs ${soon ? 'text-ember-strong' : 'text-ink-faint'}`}>
          {start <= now ? 'Now' : soon ? `In ${minutes} min` : timeLabel(new Date(event.end))}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          data-testid="prep-toggle"
          aria-expanded={open}
          aria-controls={open ? `prep-${event.id}` : undefined}
          title={open ? 'Hide prep' : 'Show prep for this meeting'}
          onClick={() => setOpen((o) => !o)}
          className="flex max-w-full items-center gap-1.5 text-left font-medium text-ink hover:text-ember-strong"
        >
          <span className="truncate">{event.title}</span>
          <Icon
            name="chevron"
            className={`size-3.5 shrink-0 text-ink-faint transition-transform ${open ? 'rotate-90' : ''}`}
          />
        </button>
        <p className="truncate text-sm text-ink-soft">
          {others.length > 0
            ? others.map((a) => a.name ?? attendeeName(a.email)).join(', ')
            : 'Just you'}
          {event.meetLink ? (
            <>
              {' · '}
              <a href={event.meetLink} target="_blank" rel="noreferrer" className="underline">
                Meet link
              </a>
            </>
          ) : null}
        </p>
      </div>
      {onInstantStart ? (
        <button
          type="button"
          onClick={onInstantStart}
          disabled={starting}
          data-testid="take-notes"
          className={
            soon
              ? `${primaryButton} h-9 px-3`
              : 'inline-flex h-9 items-center rounded-lg border border-ash-strong px-3 text-sm text-ink hover:border-ember disabled:opacity-50'
          }
        >
          Take notes
        </button>
      ) : (
        <Link
          to={`/meetings/start?event=${encodeURIComponent(event.id)}`}
          data-testid="take-notes"
          className={
            soon
              ? `${primaryButton} h-9 px-3`
              : 'inline-flex h-9 items-center rounded-lg border border-ash-strong px-3 text-sm text-ink hover:border-ember'
          }
        >
          Take notes
        </Link>
      )}
      {open ? (
        <div id={`prep-${event.id}`} className="basis-full border-t border-ash/70 pt-3">
          <PrepCard event={event} me={myEmails(session.me?.principal)} />
        </div>
      ) : null}
    </li>
  )
}

/** Person, company and folder options come from the meetings themselves. */
function Filters({
  filters,
  onChange,
}: {
  filters: MeetingFilters
  onChange: (next: MeetingFilters) => void
}) {
  const all = useMeetingList({})
  const session = useSession()
  const options = useMemo(() => {
    const people = new Map<string, string>()
    const companies = new Set<string>()
    const folders = new Set<string>()
    for (const m of all.meetings) {
      for (const a of m.attendees) {
        const email = /<([^>]+)>/.exec(a)?.[1] ?? a
        if (!isMyEmail(session.me?.principal, email)) people.set(email, attendeeName(a))
      }
      for (const c of m.companies) companies.add(c)
      if (m.folder) folders.add(m.folder)
    }
    return {
      people: [...people].sort((a, b) => a[1].localeCompare(b[1])),
      companies: [...companies].sort(),
      folders: [...folders].sort(),
    }
  }, [all.meetings, session.me])

  const set = (key: keyof MeetingFilters, value: string) => {
    const next = { ...filters }
    if (value) next[key] = value
    else delete next[key]
    onChange(next)
  }

  const select = 'h-8 rounded-lg border border-ash bg-paper-raised px-2 text-sm text-ink'
  return (
    <div className="flex flex-wrap gap-2">
      <select
        aria-label="Space"
        value={filters.space ?? ''}
        onChange={(e) => set('space', e.target.value)}
        className={select}
      >
        <option value="">All spaces</option>
        {session.spaces.map((s) => (
          <option key={s.name} value={s.name}>
            {s.label}
          </option>
        ))}
      </select>
      <select
        aria-label="Person"
        value={filters.person ?? ''}
        onChange={(e) => set('person', e.target.value)}
        className={select}
      >
        <option value="">Anyone</option>
        {options.people.map(([email, name]) => (
          <option key={email} value={email}>
            {name}
          </option>
        ))}
      </select>
      {options.companies.length > 0 ? (
        <select
          aria-label="Company"
          value={filters.company ?? ''}
          onChange={(e) => set('company', e.target.value)}
          className={select}
        >
          <option value="">Any company</option>
          {options.companies.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      ) : null}
      {options.folders.length > 0 ? (
        <select
          aria-label="Folder"
          value={filters.folder ?? ''}
          onChange={(e) => set('folder', e.target.value)}
          className={select}
        >
          <option value="">Every folder</option>
          {options.folders.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  )
}

export function MeetingList({
  list,
  status,
  onRetry,
  now,
  searching = false,
  inFolder = false,
}: {
  list: MeetingSummary[]
  status: 'loading' | 'ready' | 'error'
  onRetry: () => void
  now: number
  /** The list is what the row's search found. */
  searching?: boolean
  /** A folder's page: rows don't repeat its name, and an empty one says so. */
  inFolder?: boolean
}) {
  const session = useSession()
  const folders = useMeetingFolders()
  useListKeys()
  const dated = list.filter((m) => m.date)
  return (
    <div data-testid="meeting-list" aria-busy={status === 'loading'} className="mt-4">
      {status === 'error' ? (
        <LoadError things="meetings" onRetry={onRetry} className="mb-4" />
      ) : null}
      {status === 'ready' && list.length === 0 ? (
        searching ? (
          <EmptyState icon="calendar" title="No meetings match that" testId="meetings-no-match">
            Search looks at meeting names and who was there.
          </EmptyState>
        ) : inFolder ? (
          <EmptyState icon="folder" title="Nothing in this folder yet" testId="folder-empty">
            Use the folder button on a meeting, or its Add to suggestion, to file it here.
          </EmptyState>
        ) : (
          <EmptyState icon="calendar" title="No meetings here yet" testId="meetings-empty">
            {isVoiceEdition()
              ? 'Scheduled meetings save to Team; ad-hoc recordings save to Personal.'
              : 'Notes you take land in your personal space.'}
          </EmptyState>
        )
      ) : null}
      {groupByDay(dated, (m) => new Date(m.date)).map((group) => (
        <div key={dayKey(group.day)} className="mt-5 first:mt-0">
          <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            {dayLabel(group.day, new Date(now))}
          </h3>
          <ul data-list-card="" className={listCardClass}>
            {group.items.map((m) => {
              const suggestion = suggestionFor(folders.suggestions, m.space, m.path)
              return (
                <li
                  key={`${m.space}:${m.path}`}
                  className="group flex items-center gap-2 pr-3 hover:bg-paper-raised"
                >
                  <Link
                    to={meetingUrl(m.space, m.path)}
                    data-testid="meeting-item"
                    data-list-item
                    data-path={m.path}
                    className="flex min-w-0 flex-1 items-center gap-4 py-3 pl-4"
                  >
                    <span className="w-16 shrink-0 text-sm text-ink-faint tabular-nums">
                      {timeLabel(new Date(m.date))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{m.title}</span>
                      <span className="block truncate text-sm text-ink-soft">
                        {m.attendees.map(attendeeName).join(', ') || 'No attendees'}
                        {m.duration_min !== null ? ` · ${m.duration_min} min` : ''}
                      </span>
                    </span>
                    <span className="hidden shrink-0 items-center gap-2 text-xs text-ink-faint sm:flex">
                      {m.hasTranscript ? <Icon name="transcript" className="size-3.5" /> : null}
                      {m.folder && !inFolder ? (
                        <span className="inline-flex items-center gap-1" data-testid="row-folder">
                          <Icon name="folder" className="size-3.5" />
                          {m.folder}
                        </span>
                      ) : null}
                      {session.spaceLabel(m.space)}
                    </span>
                  </Link>
                  {suggestion && !m.folder ? (
                    <FolderSuggestionChip suggestion={suggestion} onFiled={() => onRetry()} />
                  ) : null}
                  <span className="opacity-100 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 sm:opacity-0">
                    <MoveToFolderButton
                      variant="row"
                      space={m.space}
                      path={m.path}
                      current={m.folder}
                      onMoved={() => onRetry()}
                    />
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}
