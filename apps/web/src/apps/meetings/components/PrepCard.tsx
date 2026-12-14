import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { calendarApi } from '../../../api/calendar'
import { personUrl } from '../../../api/people'
import type { CalendarEvent, MeetingPrep } from '../../../api/types'
import { Icon } from '../../../components/Icon'
import { runRecipe } from '../../../components/recipes/store'
import { amongEmails } from '../../../lib/myEmails'
import { docUrl, meetingUrl, taskUrl } from '../../../lib/paths'
import { attendeeName, dayLabel, timeLabel } from '../format'

const link = 'text-ink underline decoration-ash-strong underline-offset-2 hover:decoration-ember'

/** The question "Ask for a fuller brief" puts to Ask, with the meeting spelled out. */
export function briefPrompt(
  event: CalendarEvent,
  /** The member's addresses (docs/PLAN-member-addresses.md). */
  me: string | readonly string[] | undefined,
): string {
  const start = new Date(event.start)
  const who = event.attendees
    .filter((a) => !amongEmails(me, a.email))
    .map((a) => (a.name ? `${a.name} <${a.email}>` : a.email))
    .join(', ')
  return (
    `Prep me for my meeting "${event.title}" ${when(start)} at ${timeLabel(start)}` +
    `${who ? ` with ${who}` : ''}. What did we last discuss and decide, what's still open, ` +
    'and what should I know about anyone from outside? Cite each note, task or doc you use.'
  )
}

/** "today", "tomorrow", or "on Thu, Dec 10", to read in a sentence. */
function when(start: Date): string {
  const label = dayLabel(start)
  return label === 'Today' || label === 'Tomorrow' ? label.toLowerCase() : `on ${label}`
}

/** Plain month and day for a past note. */
function shortDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/**
 * Meeting prep under an upcoming meeting (docs/PLAN-meeting-prep.md R7–R9): earlier meetings with
 * these people and what was decided, what's open with them, docs that name them and a line on each
 * outside guest. Every line links to where it came from.
 */
export function PrepCard({
  event,
  me,
}: {
  event: CalendarEvent
  me: string | readonly string[] | undefined
}) {
  const [prep, setPrep] = useState<MeetingPrep | null>(null)
  const [failed, setFailed] = useState(false)
  // The calendar reloads every minute with new objects: refetch only for another event.
  const { id, start } = event
  useEffect(() => {
    let cancelled = false
    setFailed(false)
    calendarApi.prep({ id, start }).then(
      (p) => {
        if (!cancelled) setPrep(p)
      },
      () => {
        if (!cancelled) setFailed(true)
      },
    )
    return () => {
      cancelled = true
    }
  }, [id, start])

  const ask = (
    <button
      type="button"
      data-testid="prep-ask"
      onClick={() => runRecipe({ prompt: briefPrompt(event, me), fill: false })}
      className="inline-flex items-center gap-1.5 text-sm text-ink-soft hover:text-ink"
    >
      <Icon name="sparkle" />
      Ask for a fuller brief
    </button>
  )

  if (failed) {
    return (
      <div data-testid="prep-card" className="mt-1 space-y-2 text-sm text-ink-soft">
        <p>The prep didn’t load.</p>
        {ask}
      </div>
    )
  }
  if (!prep) {
    return (
      <p data-testid="prep-card" className="mt-1 text-sm text-ink-faint">
        Gathering prep…
      </p>
    )
  }

  const open = prep.tasks.length + prep.actionItems.length
  const empty =
    prep.meetings.length === 0 && open === 0 && prep.docs.length === 0 && prep.guests.length === 0

  return (
    <div data-testid="prep-card" className="mt-1 space-y-4 text-sm">
      {empty ? <p className="text-ink-soft">Nothing on file with these people yet.</p> : null}

      {prep.meetings.length > 0 ? (
        <section aria-label="Last meetings">
          <h4 className="mb-1 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            Last meetings
          </h4>
          <ul className="space-y-2">
            {prep.meetings.map((m) => (
              <li key={`${m.space}/${m.path}`} data-testid="prep-meeting">
                <Link to={meetingUrl(m.space, m.path)} className={`${link} font-medium`}>
                  {m.title}
                </Link>
                <span className="text-ink-faint"> · {shortDate(m.date)}</span>
                {m.decisions.length > 0 ? (
                  <ul className="mt-0.5 list-disc pl-5 text-ink-soft">
                    {m.decisions.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                ) : m.line ? (
                  <p className="mt-0.5 text-ink-soft">{m.line}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {open > 0 ? (
        <section aria-label="Open with them">
          <h4 className="mb-1 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            Open with them
          </h4>
          <ul className="space-y-1">
            {prep.tasks.map((t) => (
              <li key={`${t.space}/${t.id}`} data-testid="prep-task" className="flex gap-2">
                <span aria-hidden className="text-ink-faint">
                  ○
                </span>
                <span className="min-w-0">
                  <Link to={taskUrl(t.space, `tasks/${t.id}.md`)} className={link}>
                    {t.title}
                  </Link>
                  {t.assignee && !t.mine ? (
                    <span className="text-ink-faint"> · {attendeeName(t.assignee)}</span>
                  ) : null}
                  {t.due ? <span className="text-ink-faint"> · due {t.due}</span> : null}
                </span>
              </li>
            ))}
            {prep.actionItems.map((a) => (
              <li
                key={`${a.space}/${a.path}/${a.text}`}
                data-testid="prep-action-item"
                className="flex gap-2"
              >
                <span aria-hidden className="text-ink-faint">
                  ○
                </span>
                <span className="min-w-0">
                  {a.text}{' '}
                  <Link to={meetingUrl(a.space, a.path)} className="text-ink-faint hover:text-ink">
                    · from {a.title}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {prep.guests.length > 0 ? (
        <section aria-label="From outside">
          <h4 className="mb-1 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            From outside
          </h4>
          <ul className="space-y-1">
            {prep.guests.map((g) => (
              <li key={g.email} data-testid="prep-guest">
                <Link to={personUrl(g.email)} className={`${link} font-medium`}>
                  {g.name ?? attendeeName(g.email)}
                </Link>
                <span className="text-ink-soft">
                  {g.company ? `, ${g.company}` : ''}
                  {' · '}
                  {g.meetings === 0
                    ? 'first meeting'
                    : `met ${g.meetings === 1 ? 'once' : `${g.meetings} times`}${
                        g.last ? `, last ${shortDate(g.last.date)}` : ''
                      }`}
                </span>
                {g.linkedIn ? (
                  <>
                    {' '}
                    ·{' '}
                    <a
                      className={link}
                      href={'profile' in g.linkedIn ? g.linkedIn.profile : g.linkedIn.search}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {'profile' in g.linkedIn ? 'LinkedIn' : 'Search LinkedIn'}
                    </a>
                  </>
                ) : null}
                {g.about ? <p className="text-ink-soft">{g.about}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {prep.docs.length > 0 ? (
        <section aria-label="Docs that mention them">
          <h4 className="mb-1 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            Docs
          </h4>
          <ul className="space-y-1">
            {prep.docs.map((d) => (
              <li key={`${d.space}/${d.path}`} data-testid="prep-doc">
                <Link to={docUrl(d.space, d.path)} className={link}>
                  {d.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {ask}
    </div>
  )
}
