import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { displayName, type PersonSummary, peopleApi, personUrl } from '../../api/people'
import type { Filters } from './rank'
import {
  advance,
  type Cadence,
  type Contact,
  day,
  dueDate,
  lastMeeting,
  loadTracking,
  matches,
  pending,
  reconnect,
  type Search,
  saveTracking,
  type Tracking,
} from './tracking'

const field = 'min-w-0 rounded-lg border border-ash bg-paper px-2 py-1.5 text-sm text-ink'
const action = 'text-sm font-medium text-ember-strong hover:underline disabled:opacity-50'
const panel = 'rounded-xl border border-ash bg-paper-raised p-4 text-sm text-ink'
const row = 'flex flex-wrap items-center gap-x-4 gap-y-2'
function useTracking() {
  const [data, set] = useState<Tracking>()
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    loadTracking()
      .then((d) => {
        if (active) set(d)
      })
      .catch(() => {
        if (active) fail('Couldn’t load private reminders. Reload to retry.')
      })
    return () => {
      active = false
    }
  }, [])
  async function save(next: Tracking) {
    lock(true)
    try {
      set(await saveTracking(next))
      fail('')
      return true
    } catch {
      fail('Couldn’t save. Reload to check for changes and try again.')
      return false
    } finally {
      lock(false)
    }
  }
  const message = error ? (
    <p className="text-sm text-ink-soft" role="alert">
      {error}
    </p>
  ) : null
  return { data, busy, save, message }
}
export function KeepInTouch({ person }: { person: PersonSummary }) {
  const { data, busy, save, message } = useTracking()
  if (!data) return message
  const c = data.contacts.find((x) => x.email === person.email)
  const today = day()
  const due = c ? dueDate(c, person, today) : null
  const update = (value: Contact | null) =>
    save({
      ...data,
      contacts: [
        ...data.contacts.filter((x) => x.email !== person.email),
        ...(value ? [value] : []),
      ],
    })
  return (
    <fieldset disabled={busy} className={panel}>
      <div className={row}>
        <label htmlFor="keep-rhythm" className="flex-1 font-semibold">
          Keep in touch
        </label>
        <select
          id="keep-rhythm"
          className={field}
          value={c?.cadence ?? 'off'}
          onChange={(e) => {
            const cadence = e.target.value
            void update(
              cadence === 'off'
                ? null
                : {
                    email: person.email,
                    cadence: cadence as Cadence,
                    anchor: c?.anchor ?? lastMeeting(person, today) ?? today,
                    snooze: null,
                  },
            )
          }}
        >
          <option value="off">Off</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
          <option value="quarterly">Quarterly</option>
          <option value="yearly">Yearly</option>
        </select>
      </div>
      <p className="mt-1 text-xs text-ink-soft">
        Private to you. A new meeting note resets the reminder.
      </p>
      {c && due && (
        <div className={row + ' mt-3'}>
          <span className="flex-1">
            {due < today ? 'Overdue since' : due === today ? 'Due today' : 'Next reminder'}{' '}
            {due === today ? '' : due}
          </span>
          <button
            className={action}
            type="button"
            onClick={() => void update({ ...c, anchor: today, snooze: null })}
          >
            We spoke today
          </button>
          {due <= today && (
            <button
              className={action}
              type="button"
              onClick={() => void update({ ...c, snooze: advance(today, 'weekly') })}
            >
              Snooze 1 week
            </button>
          )}
        </div>
      )}
      {message}
    </fieldset>
  )
}
function Repeat({
  value,
  change,
}: {
  value: Search['repeat']
  change: (r: Search['repeat']) => void
}) {
  return (
    <select
      className={field}
      aria-label="Review frequency"
      value={value}
      onChange={(e) => change(e.target.value as Search['repeat'])}
    >
      <option value="off">On demand</option>
      <option value="daily">Daily</option>
      <option value="weekly">Weekly</option>
      <option value="monthly">Monthly</option>
    </select>
  )
}
export function SavedSearches({
  question,
  filters,
  apply,
  asking,
}: {
  question: string
  filters: Filters
  apply: (s: Search) => void
  asking: boolean
}) {
  const { data, busy, save, message } = useTracking()
  const [name, setName] = useState('')
  const [repeat, setRepeat] = useState<Search['repeat']>('weekly')
  const [open, show] = useState(false)
  const [remove, confirm] = useState('')
  if (!data) return message
  const update = (searches: Search[]) => save({ ...data, searches })
  return (
    <fieldset className="space-y-3" disabled={busy || asking}>
      <div className={row}>
        <button
          className={action}
          type="button"
          aria-expanded={open}
          onClick={() => {
            setName(question.trim().slice(0, 100))
            show(!open)
          }}
        >
          {open ? 'Cancel' : 'Save search'}
        </button>
        {data.searches.map((s) => (
          <button
            key={s.id}
            type="button"
            className={field + ' max-w-full truncate hover:bg-paper-sunk'}
            onClick={() => {
              apply(s)
              show(false)
            }}
          >
            {s.name}
          </button>
        ))}
      </div>
      {open && (
        <form
          className={panel}
          onSubmit={async (e) => {
            e.preventDefault()
            if (!name.trim()) return
            if (
              await update([
                ...data.searches,
                {
                  id: crypto.randomUUID(),
                  name: name.trim(),
                  question,
                  filters,
                  repeat,
                  reviewed: day(),
                },
              ])
            )
              show(false)
          }}
        >
          <div className={row}>
            <input
              className={field + ' flex-1 basis-44'}
              aria-label="Search name"
              placeholder="Search name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={100}
            />
            <Repeat value={repeat} change={setRepeat} />
            <button
              type="submit"
              className={action}
              disabled={!name.trim() || data.searches.length >= 50}
            >
              Save privately
            </button>
          </div>
          <p className="mt-2 text-xs text-ink-soft">
            Saves your question and current filters. Scheduled reviews check the directory in Needs
            attention and Today’s People tile. Gmail results stay out of reviews.
          </p>
          {data.searches.length >= 50 && <p>Remove a search to save another.</p>}
        </form>
      )}
      {data.searches.length > 0 && (
        <details className="text-xs text-ink-soft">
          <summary className="cursor-pointer">Manage saved searches</summary>
          {data.searches.map((s) => (
            <div key={s.id} className={row + ' mt-2'}>
              <span className="flex-1 break-words">{s.name}</span>
              <Repeat
                value={s.repeat}
                change={(r) =>
                  void update(
                    data.searches.map((x) =>
                      x.id === s.id ? { ...s, repeat: r, reviewed: day() } : x,
                    ),
                  )
                }
              />
              <button
                className={action}
                type="button"
                onClick={() =>
                  remove === s.id
                    ? void update(data.searches.filter((x) => x.id !== s.id))
                    : confirm(s.id)
                }
              >
                {remove === s.id ? 'Confirm removal' : 'Remove'}
              </button>
              {remove === s.id && (
                <button type="button" onClick={() => confirm('')}>
                  Cancel
                </button>
              )}
            </div>
          ))}
        </details>
      )}
      {message}
    </fieldset>
  )
}
export function Reviews() {
  const { data, busy, save, message } = useTracking()
  const [people, setPeople] = useState<PersonSummary[]>()
  const [results, setResults] = useState<Awaited<ReturnType<typeof matches>>>()
  const [failed, fail] = useState(false)
  const today = day()
  useEffect(() => {
    if (!data) return
    let live = true
    fail(false)
    if (data.contacts.length)
      peopleApi
        .list()
        .then((r) => {
          if (live) setPeople(r.people)
        })
        .catch(() => {
          if (live) fail(true)
        })
    matches(pending(data.searches, today))
      .then((r) => {
        if (live) setResults(r)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [data, today])
  if (!data) return message
  const due = reconnect(data.contacts, people ?? [], today)
  const searches = pending(data.searches, today)
  if (!due.length && !searches.length && !failed && !message) return null
  return (
    <fieldset disabled={busy} className={panel + ' mb-4 space-y-3'}>
      <h2 className="font-semibold">Keep in touch</h2>
      {due.map(({ p, c, due }) => (
        <div key={p.email} className={row}>
          <Link className="min-w-0 flex-1 truncate hover:underline" to={personUrl(p.email)}>
            {displayName(p)}
            <span className="block text-xs text-ink-soft">
              Due {due} · {c.cadence}
            </span>
          </Link>
          <button
            type="button"
            className={action}
            onClick={() =>
              void save({
                ...data,
                contacts: data.contacts.map((x) =>
                  x === c ? { ...x, anchor: today, snooze: null } : x,
                ),
              })
            }
          >
            We spoke today
          </button>
          <button
            type="button"
            className={action}
            onClick={() =>
              void save({
                ...data,
                contacts: data.contacts.map((x) =>
                  x === c ? { ...x, snooze: advance(today, 'weekly') } : x,
                ),
              })
            }
          >
            Snooze 1 week
          </button>
        </div>
      ))}
      {searches.map((s) => {
        const result = results?.find((r) => r.s.id === s.id)
        return (
          <div className={row} key={s.id}>
            <Link className="min-w-0 flex-1 truncate hover:underline" to={'/people?search=' + s.id}>
              {s.name}
              <span className="block text-xs text-ink-soft">
                {s.repeat} review{' '}
                {result
                  ? '· ' +
                    result.count +
                    (result.count === 1 ? ' match' : ' matches') +
                    (result.limited ? ' (limited)' : '')
                  : ''}
              </span>
            </Link>
            <button
              type="button"
              className={action}
              onClick={() =>
                void save({
                  ...data,
                  searches: data.searches.map((x) => (x === s ? { ...x, reviewed: today } : x)),
                })
              }
            >
              Mark reviewed
            </button>
          </div>
        )
      })}
      {failed && <p role="alert">Some activity couldn’t load. Reload to retry.</p>}
      {message}
    </fieldset>
  )
}
