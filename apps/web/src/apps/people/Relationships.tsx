import { plainWikiLinks } from '@hotsauce/format'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { displayName, type PersonView, type Profile, peopleApi, personUrl } from '../../api/people'
import { memberTimeZone, type TaskView, tasksApi } from '../../api/tasks'
import { meetingUrl, taskUrl } from '../../lib/paths'
import { useSession } from '../../state/session'

const field =
  'block w-full min-w-0 rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink focus:border-ember'
const action =
  'rounded-lg bg-ember px-3 py-2 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-60'
const link = 'rounded-md px-2 py-1 text-sm font-medium text-ember-strong hover:bg-paper-sunk'
const panel = 'rounded-xl border border-ash bg-paper-raised p-4 text-sm text-ink'
const fields = {
  name: 'Full name',
  role: 'Job title',
  organization: 'Company',
  location: 'Location',
  phone: 'Phone',
  owner: 'Relationship owner',
  introducedBy: 'Introduced by',
  linkedIn: 'LinkedIn profile',
  tags: 'Tags (comma separated)',
}
const blank: Profile = {
  name: '',
  role: '',
  organization: '',
  location: '',
  phone: '',
  owner: '',
  introducedBy: '',
  linkedIn: '',
  tags: [],
}
export function ProfileForm({
  seed,
  person,
  close,
  saved,
}: {
  seed?: { email: string; name: string | null }
  person?: PersonView
  close: () => void
  saved?: () => void
}) {
  const navigate = useNavigate()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [initial] = useState(person)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const profile = initial?.profile ?? { ...blank, name: seed?.name ?? '' }
  return (
    <form
      className={panel}
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const data = new FormData(event.currentTarget)
        const value = (key: string) => String(data.get(key) ?? '').trim()
        const email = initial?.email ?? value('email').toLowerCase()
        const tags = [
          ...new Set(
            value('tags')
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
          ),
        ]
        if (tags.length > 12 || tags.some((t) => t.length > 40)) {
          setError('Use up to 12 tags of 40 characters each.')
          return
        }
        if (
          value('linkedIn') &&
          !/^https:\/\/(?:www\.)?linkedin\.com\/in\/[a-z0-9_%.-]+\/?$/i.test(value('linkedIn'))
        ) {
          setError('Enter a LinkedIn URL like https://www.linkedin.com/in/name')
          return
        }
        setBusy(true)
        try {
          await peopleApi.saveProfile(
            email,
            {
              name: value('name'),
              role: value('role'),
              organization: value('organization'),
              location: value('location'),
              phone: value('phone'),
              owner: value('owner'),
              introducedBy: value('introducedBy'),
              linkedIn: value('linkedIn'),
              tags,
            },
            initial?.about.blobOid ?? null,
            !initial,
          )
          if (!mounted.current) return
          close()
          if (initial) saved?.()
          else void navigate(personUrl(email))
        } catch (e) {
          if (!mounted.current) return
          setError(e instanceof Error ? e.message : 'Could not save contact.')
          setBusy(false)
        }
      }}
    >
      <h2 className="font-semibold">{initial ? 'Edit profile' : 'Add a team contact'}</h2>
      <p className="mb-3 text-xs text-ink-soft">
        Everyone on your team can see and edit these details.
      </p>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        {!initial && (
          <label className="sm:col-span-2">
            Email
            <input
              className={field}
              name="email"
              defaultValue={seed?.email}
              type="email"
              required
              maxLength={240}
            />
          </label>
        )}
        {(Object.keys(fields) as (keyof Profile)[]).map((k) => (
          <label key={k}>
            {fields[k]}
            <input
              name={k}
              className={field}
              defaultValue={k === 'tags' ? profile.tags.join(', ') : (profile[k] ?? '')}
              maxLength={k === 'tags' ? 510 : k === 'linkedIn' ? 300 : k === 'phone' ? 60 : 120}
              type={k === 'linkedIn' ? 'url' : k === 'phone' ? 'tel' : 'text'}
              placeholder={k === 'linkedIn' ? 'https://www.linkedin.com/in/…' : undefined}
            />
          </label>
        ))}
      </fieldset>
      {error && (
        <p role="alert" className="mt-2 text-ember-strong">
          {error}
        </p>
      )}
      <div className="mt-4 flex gap-2">
        <button type="submit" disabled={busy} className={action}>
          {busy ? 'Saving…' : initial ? 'Save profile' : 'Add to team'}
        </button>
        <button className={link} disabled={busy} onClick={close} type="button">
          Cancel
        </button>
      </div>
    </form>
  )
}

export function Details({ person, reload }: { person: PersonView; reload: () => void }) {
  const [edit, setEdit] = useState(false)
  const p = person.profile
  if (!person.canEditAbout) return null
  if (edit) return <ProfileForm person={person} saved={reload} close={() => setEdit(false)} />
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 text-sm">
      {p && (
        <div className="min-w-0 break-words">
          <p className="font-medium">
            {[p.role, p.organization, p.location].filter(Boolean).join(' · ')}
          </p>
          {p.phone &&
            (() => {
              const dial = p.phone.replace(/[^\d+]/g, '')
              return (
                <p className="text-ink-soft">
                  {/\d/.test(dial) ? (
                    <a href={`tel:${dial}`} className="hover:underline">
                      {p.phone}
                    </a>
                  ) : (
                    p.phone
                  )}
                </p>
              )
            })()}
          <p className="text-ink-soft">
            {[p.owner && `Owner · ${p.owner}`, p.introducedBy && `Introduced by ${p.introducedBy}`]
              .filter(Boolean)
              .join(' / ')}
          </p>
          {p.linkedIn && (
            <a
              href={p.linkedIn}
              className="text-ember-strong hover:underline"
              target="_blank"
              rel="noreferrer"
            >
              LinkedIn ↗
            </a>
          )}
          <div className="mt-1 flex flex-wrap gap-1">
            {p.tags.map((tag) => (
              <span key={tag} className="rounded-full bg-paper-sunk px-2 py-1 text-xs">
                {tag}
              </span>
            ))}
          </div>
        </div>
      )}
      <button type="button" className={link} onClick={() => setEdit(true)}>
        {p ? 'Edit profile' : 'Add profile details'}
      </button>
    </div>
  )
}

function day(offset = 0) {
  const now = new Date()
  now.setDate(now.getDate() + offset)
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
}
function contact(t: TaskView) {
  return t.source?.kind === 'manual' && t.source.from === 'people' ? t.source.ref : undefined
}
export async function followUps(space?: string) {
  if (!space) return []
  const tasks = await tasksApi.list({ status: 'open', mine: true, space })
  return tasks
    .filter((t) => contact(t))
    .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'))
}
export function FollowUps({
  person,
  tasks,
  reload,
}: {
  person?: PersonView
  tasks: TaskView[]
  reload: () => void
}) {
  const space = useSession().spaces.find((s) => s.kind === 'personal')?.name
  const [title, setTitle] = useState<string | null>(null)
  const [due, setDue] = useState(() => day(1))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [future, setFuture] = useState(false)
  if (!space) return <p>Follow-ups need a personal space.</p>
  const all = tasks.filter(
    (t) => t.space === space && (!person || contact(t)?.trim().toLowerCase() === person.email),
  )
  const suggestions =
    person?.suggestions?.filter(
      (item) => !all.some((task) => plainWikiLinks(task.title) === plainWikiLinks(item.text)),
    ) ?? []
  const dueNow = all.filter((t) => !t.due || t.due.slice(0, 10) <= day())
  const visible = person || future ? all : dueNow
  async function run(work: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await work()
      setTitle(null)
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update task.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">
          {person ? 'My follow-ups' : `Needs attention · ${dueNow.length}`}
        </h2>
        {person ? (
          title === null && (
            <button
              type="button"
              className={link}
              onClick={() => setTitle(`Follow up with ${displayName(person)}`)}
            >
              + Follow-up
            </button>
          )
        ) : (
          <button className={link} type="button" onClick={() => setFuture(!future)}>
            {future ? 'Due now' : `All open (${all.length})`}
          </button>
        )}
      </div>
      {visible.length === 0 && title === null && (
        <p className="text-xs text-ink-soft">
          {person
            ? 'Add a private task to see it in Today when due.'
            : future
              ? 'Add a follow-up from a person’s page.'
              : 'No follow-ups due.'}
        </p>
      )}
      {visible.map((t) => (
        <div
          key={t.space + t.id}
          className="mt-2 flex flex-wrap items-center gap-2 border-t border-ash pt-2"
        >
          <div className="min-w-0 flex-1 basis-48 break-words">
            <Link className="block font-medium hover:underline" to={taskUrl(t.space, t.path)}>
              {plainWikiLinks(t.title)}
            </Link>
            {!person && (
              <Link
                className="mr-2 text-xs text-ink-soft hover:underline"
                to={personUrl(contact(t) ?? '')}
              >
                {contact(t)}
              </Link>
            )}
            <span
              className={
                t.due && t.due < day() ? 'text-xs text-ember-strong' : 'text-xs text-ink-soft'
              }
            >
              {t.due?.slice(0, 10) ?? 'No date'}
            </span>
          </div>
          <button
            type="button"
            className={link}
            disabled={busy}
            onClick={() =>
              void run(() =>
                tasksApi.update(t.space, t.id, { due: day(1), baseBlobOid: t.blobOid }),
              )
            }
          >
            Tomorrow
          </button>
          <button
            type="button"
            className={link}
            disabled={busy}
            onClick={() => void run(() => tasksApi.complete(t.space, t.id, memberTimeZone()))}
          >
            Done
          </button>
        </div>
      ))}
      {person && title !== null && (
        <form
          className="mt-3 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void run(() =>
              tasksApi.create({
                space,
                title: title.trim(),
                due,
                tz: memberTimeZone(),
                labels: ['follow-up'],
                source: { kind: 'manual', from: 'people', ref: person.email },
                notes: `Contact: ${person.email}`,
              }),
            )
          }}
        >
          <label>
            Private task
            <input
              className={field}
              required
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <label>
              Due
              <input
                className={field}
                type="date"
                required
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
            </label>
            <button type="submit" disabled={busy || !title.trim()} className={action}>
              Save follow-up
            </button>
            <button type="button" className={link} disabled={busy} onClick={() => setTitle(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-ember-strong">
          {error}
        </p>
      )}
      {person && suggestions.length > 0 && (
        <details className="mt-3 border-t border-ash pt-3">
          <summary className="cursor-pointer text-ink-soft">
            Open items from recent meetings ({suggestions.length})
          </summary>
          {suggestions.map((item) => (
            <div className="mt-3 break-words" key={item.space + item.path + item.text}>
              <p>{plainWikiLinks(item.text)}</p>
              <Link
                className="text-xs text-ink-soft hover:underline"
                to={meetingUrl(item.space, item.path)}
              >
                {plainWikiLinks(item.title)}
              </Link>
              <button
                type="button"
                className={link}
                disabled={busy || title !== null}
                onClick={() => setTitle(plainWikiLinks(item.text).slice(0, 200))}
              >
                Use as follow-up
              </button>
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
