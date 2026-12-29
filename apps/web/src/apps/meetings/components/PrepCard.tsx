import { plainWikiLinks } from '@hotsauce/format'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { calendarApi } from '../../../api/calendar'
import { aiLimitText } from '../../../api/client'
import { personUrl } from '../../../api/people'
import type { CalendarEvent, GuestBrief, MeetingPrep } from '../../../api/types'
import { isVoiceEdition } from '../../../brand/product'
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
    `${who ? ` with ${who}` : ''}. Use only the same series or subject. Shared attendees alone are insufficient. ` +
    'Give me up to three concrete talking points, open commitments with known owners and dates, ' +
    'and decisions still needed. Separate prior decisions from proposals. Skip missing evidence and ' +
    'empty recordings. Cite each note, task or doc you use.'
  )
}

/** "today", "tomorrow", or "on Thu, Dec 10", to read in a sentence. */
function when(start: Date): string {
  const label = dayLabel(start)
  return label === 'Today' || label === 'Tomorrow' ? label.toLowerCase() : `on ${label}`
}

/** Use only the invite and the server's series/subject matches. Tasks can be attendee-only. */
export function agenda(event: CalendarEvent, prep: MeetingPrep) {
  const seen = new Set<string>()
  function unique(text: string) {
    const key = text
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[.!?]+$/, '')
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  }
  const actions = prep.actionItems.filter((item) => unique(item.text))
  const decisionCue = /^(?:decide|choose|select|approve|vote on|decision needed|to decide)\b/i
  const points: {
    label: string
    text: string
    note: undefined | MeetingPrep['meetings'][number]
  }[] = []
  function add(text: string, note?: MeetingPrep['meetings'][number]) {
    if (points.length >= 3 || !unique(text)) return
    const decision = decisionCue.test(text)
    const question = text.endsWith('?')
    points.push({
      label: decision
        ? 'To decide'
        : question
          ? 'Discuss'
          : note
            ? 'What has changed since last time?'
            : 'On the invite',
      text,
      note,
    })
  }
  for (const raw of (event.description ?? '').split(/\r?\n/)) {
    const text = raw
      .replace(/^\s*(?:[-*•]|\d+[.)])?\s*/, '')
      .replace(/^agenda:\s*/i, '')
      .trim()
    if (
      !text ||
      text.length > 220 ||
      /https?:|<[^>]+>|^(?:join\b|dial[ -]?in|passcode|meeting id|[-=]+|agenda$)/i.test(text)
    )
      continue
    if (
      text.endsWith('?') ||
      /^(?:decide|choose|select|approve|vote on|decision needed|to decide|review|discuss|agree on|confirm|align on|plan|prioritize|finalize)\b/i.test(
        text,
      )
    )
      add(text)
    if (points.length === 2) break
  }
  // A previous decision is context, not an outstanding decision. Keep its original wording.
  const latest = prep.meetings[0]
  if (latest) {
    const lines = [...latest.decisions, latest.line].filter(Boolean)
    const pending = lines.find((line) => line.endsWith('?') || decisionCue.test(line))
    if (pending) add(pending, latest)
  }
  if (latest && points.length === 0) {
    const context = latest.decisions[0] || latest.line
    if (context) add(context, latest)
  }
  return { actions, points }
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
    setPrep(null)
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

  const ask = isVoiceEdition() ? null : (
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

  const { actions, points } = agenda(event, prep)
  const open = prep.tasks.length + actions.length + points.length
  const empty =
    prep.meetings.length === 0 && open === 0 && prep.docs.length === 0 && prep.guests.length === 0

  return (
    <div data-testid="prep-card" className="mt-1 space-y-4 text-sm">
      {prep.automatic !== undefined && (prep.guests.length > 0 || prep.automatic) ? (
        <Research
          key={`${id}\0${start}`}
          id={id}
          start={start}
          enabled={prep.automatic}
          external={prep.guests.length > 0}
          missing={prep.guests.slice(0, 3).find((g) => !g.name?.trim().includes(' '))?.email}
        />
      ) : null}
      {empty ? <p className="text-ink-soft">No related notes or tasks found.</p> : null}

      {points.length > 0 && (
        <section aria-label="Talking points">
          <ul className="space-y-2">
            {points.map(({ label, text, note }) => (
              <li key={text}>
                <span className="font-semibold text-ink">{label}</span> · <span>{text}</span>{' '}
                {note && (
                  <Link className={link} to={meetingUrl(note.space, note.path)}>
                    {note.title} · {shortDate(note.date)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {actions.length > 0 && (
        <section aria-label="Commitments">
          <h4 className="mb-1 font-semibold">What’s done or blocked?</h4>
          <ul className="space-y-1">
            {actions.map((a) => (
              <li
                key={`${a.space}/${a.path}/${a.text}`}
                data-testid="prep-action-item"
                className="flex gap-2"
              >
                <span aria-hidden className="text-ink-faint">
                  →
                </span>
                <span className="min-w-0">
                  {plainWikiLinks(a.text)}{' '}
                  <Link to={meetingUrl(a.space, a.path)} className="text-ink-faint hover:text-ink">
                    · {plainWikiLinks(a.title)}{' '}
                    {shortDate(
                      prep.meetings.find((m) => m.path === a.path && m.space === a.space)?.date ??
                        '',
                    )}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {prep.meetings.length > 0 ? (
        <section aria-label="Related meetings">
          <h4 className="mb-1 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            Related meetings
          </h4>
          <ul className="space-y-2">
            {prep.meetings.map((m) => (
              <li key={`${m.space}/${m.path}`} data-testid="prep-meeting">
                <Link to={meetingUrl(m.space, m.path)} className={`${link} font-medium`}>
                  {m.title}
                </Link>
                <span className="text-ink-faint"> · {shortDate(m.date)}</span>
                {m.decisions.some((d) => !points.some((p) => p.text === d)) ? (
                  <ul className="mt-0.5 list-disc pl-5 text-ink-soft">
                    {m.decisions
                      .filter((d) => !points.some((p) => p.text === d))
                      .map((d) => (
                        <li key={d}>{d}</li>
                      ))}
                  </ul>
                ) : m.line && !points.some((p) => p.text === m.line) ? (
                  <p className="mt-0.5 text-ink-soft">{m.line}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {prep.tasks.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-ink-soft">
            Tasks with attendees ({prep.tasks.length})
          </summary>
          <ul className="space-y-1">
            {prep.tasks.map((t) => (
              <li key={`${t.space}/${t.id}`} data-testid="prep-task" className="flex gap-2">
                <span aria-hidden className="text-ink-faint">
                  ○
                </span>
                <span className="min-w-0">
                  <Link to={taskUrl(t.space, `tasks/${t.id}.md`)} className={link}>
                    {plainWikiLinks(t.title)}
                  </Link>
                  {t.assignee && !t.mine ? (
                    <span className="text-ink-faint"> · {attendeeName(t.assignee)}</span>
                  ) : null}
                  {t.due ? <span className="text-ink-faint"> · due {t.due}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </details>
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

function Research({
  id,
  start,
  enabled,
  external,
  missing,
}: {
  id: string
  start: string
  enabled: boolean
  external: boolean
  missing: string | undefined
}) {
  const [automatic, setAutomatic] = useState(enabled)
  const [once, setOnce] = useState(false)
  const [name, setName] = useState('')
  const [guest, setGuest] = useState<{ email: string; name: string }>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [brief, setBrief] = useState<GuestBrief | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!external || (!automatic && !once && !attempt)) return
    let live = true
    setBusy(true)
    setError('')
    calendarApi
      .research(id, start, once, guest)
      .then(({ brief }) => {
        if (!live) return
        setBrief(brief)
        if (!brief?.strategy && !brief?.facts.length) throw new Error()
      })
      .catch((err) => {
        if (live)
          setError(
            `${aiLimitText(err) ?? 'Research unavailable.'} Your meeting notes are still below.`,
          )
      })
      .finally(() => {
        if (live) setBusy(false)
      })
    return () => {
      live = false
    }
  }, [automatic, once, external, id, start, guest, attempt])

  async function toggle() {
    setSaving(true)
    try {
      const result = await calendarApi.setResearch(!automatic)
      setAutomatic(result.automatic)
      setOnce(false)
      setAttempt(0)
      setGuest(undefined)
      setBusy(false)
      setError('')
    } catch {
      setError('Couldn’t save your research preference.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <section aria-label="Meeting research" className="space-y-3">
      {brief?.strategy ? (
        <div className="space-y-2">
          <p>
            <strong>Suggested goal</strong> · {brief.strategy.goal}
          </p>
          <h4 className="font-semibold">Questions to ask</h4>
          <ol className="list-decimal space-y-1 pl-5">
            {brief.strategy.questions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ol>
          <p>
            <strong>Close with</strong> · {brief.strategy.close}
          </p>
        </div>
      ) : null}
      {brief?.facts.length ? (
        <div className="space-y-1">
          <h4 className="font-semibold">Public background</h4>
          <p className="text-xs text-ink-soft">
            Possible matches · Check each source before relying on a name match.
          </p>
          {brief.facts.map((f) => (
            <p key={f.text}>
              {f.text}{' '}
              {f.sources.map((s) => (
                <a
                  key={s.url}
                  className={`${link} mr-2`}
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {s.title}
                </a>
              ))}
            </p>
          ))}
        </div>
      ) : brief?.strategy ? (
        <p className="text-ink-soft">
          No public sources found. Suggestions use your meeting context.
        </p>
      ) : null}
      <div className="space-y-2 rounded-lg border border-ash p-3">
        <p className="text-xs text-ink-soft">
          Claude can search the web using up to three guests’ full names and work domains. Private
          notes stay out of web searches. Uses your Ask allowance.
        </p>
        {missing ? (
          <label className="block text-xs text-ink-soft">
            Full name for {missing} (optional, this meeting only)
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (error) setError('')
              }}
              maxLength={80}
              className="block w-full rounded border border-ash bg-transparent px-2 py-1 text-sm text-ink"
              placeholder="First and last name"
            />
          </label>
        ) : null}
        {((!automatic && !once) ||
          (missing && name.trim() && name.trim() !== guest?.name) ||
          error) &&
        external ? (
          <button
            className={link}
            type="button"
            disabled={saving || busy}
            onClick={() => {
              if (
                name.trim() &&
                (!/^[\p{L}\p{M}.'’ -]+$/u.test(name.trim()) || !/\p{L} +\p{L}/u.test(name.trim()))
              ) {
                setError('Enter a full name or leave it blank.')
                return
              }
              setBrief(null)
              setGuest(missing && name.trim() ? { email: missing, name: name.trim() } : undefined)
              setOnce(true)
              setAttempt((n) => n + 1)
            }}
          >
            Research this meeting
          </button>
        ) : null}
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1 accent-ember"
            checked={automatic}
            disabled={saving}
            onChange={() => void toggle()}
          />
          <span>
            Research external meetings automatically
            <span className="block text-xs text-ink-soft">
              Applies to Ask and meeting cards. With browser notifications on, get a brief about 15
              minutes before each meeting.
            </span>
          </span>
        </label>
        {busy ? <p role="status">Checking public sources and preparing questions…</p> : null}
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </section>
  )
}
