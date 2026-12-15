import type { Invitation } from '@hotsauce/format'
import { useState } from 'react'
import { Link } from 'react-router'
import { type FormSummary, type FormView, formsApi } from '../../api/forms'
import { useLoad } from '../../hooks/useLoad'
import { useSession } from '../../state/session'
import { primaryButton, secondaryButton } from '../meetings/components/common'
import { designs, InvitationCard } from './InvitationCard'

const fresh: Invitation = {
  theme: 'garden',
  host: '',
  venue: '',
  date: '',
  time: '18:00',
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
}
const field =
  'block w-full rounded-lg border border-ash-strong bg-paper px-3 py-2 text-base font-normal text-ink mt-1'
const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Try again.'

export default function Invites() {
  const { spaces, spaceLabel } = useSession()
  const list = useLoad(async () => (await formsApi.list()).forms.filter((f) => f.invitation))
  const [form, setForm] = useState<FormView | null>(null)
  const [space, setSpace] = useState('')
  const destination =
    space || spaces.find((s) => s.kind === 'personal')?.name || spaces[0]?.name || ''
  const [event, setEvent] = useState(fresh)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [dirty, setDirty] = useState(false)
  function show(next: FormView | null) {
    setForm(next)
    setTitle(next?.title ?? '')
    setDescription(next?.description ?? '')
    setEvent(next?.invitation ?? fresh)
    setDirty(false)
    setCopied(false)
    setError('')
  }
  async function open(item: FormSummary | null) {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    if (!item) {
      show(null)
      return
    }
    setBusy(true)
    try {
      show(await formsApi.get(item.space, item.id))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  async function save(open: boolean) {
    setBusy(true)
    try {
      const next = form
        ? await formsApi.save(form.space, form.id, {
            title,
            description,
            invitation: event,
            access: form.access,
            open,
            questions: form.questions,
            room: form.room,
            blobOid: form.blobOid,
          })
        : await formsApi.invite(destination, title, event, description)
      show(next)
      list.reload()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="h-full min-h-0 overflow-y-auto bg-paper text-ink">
      <div className="mx-auto max-w-6xl p-4 sm:p-8">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-3xl font-semibold">Invitations</h1>
          <div className="flex max-w-full items-center gap-2">
            {list.failed ? (
              <button type="button" className={secondaryButton} onClick={list.reload}>
                Retry loading events
              </button>
            ) : list.data?.length ? (
              <select
                aria-label="Your events"
                disabled={busy}
                value={form?.id ?? ''}
                className="max-w-48 rounded-lg border border-ash bg-paper p-2"
                onChange={(e) => void open(list.data?.find((f) => f.id === e.target.value) ?? null)}
              >
                <option value="">Your events</option>
                {list.data.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title} · {spaceLabel(f.space)}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              className={secondaryButton}
              disabled={busy}
              onClick={() => void open(null)}
            >
              New event
            </button>
          </div>
        </header>
        {form && (
          <section className="mb-6 rounded-xl border border-ash bg-paper-raised p-4">
            <div className="flex flex-wrap items-center gap-3">
              <strong>{form.title}</strong>
              <span className="text-sm">
                {form.open ? 'RSVPs open' : 'RSVPs closed'} ·{' '}
                {form.access === 'public' ? 'Anyone with the link' : 'Members only'}
              </span>
              <a href={form.url} target="_blank" rel="noreferrer" className="underline">
                Guest view
              </a>
              <button
                type="button"
                className={primaryButton}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(form.url)
                    setCopied(true)
                  } catch {
                    window.prompt('Copy this invitation link', form.url)
                  }
                }}
              >
                {copied ? 'Copied' : 'Copy link'}
              </button>
              <button
                type="button"
                className={secondaryButton}
                disabled={dirty || busy}
                onClick={() => void save(!form.open)}
              >
                {form.open ? 'Close RSVPs' : 'Reopen RSVPs'}
              </button>
            </div>
            {form.publicRepliesConfigured === false && form.access === 'public' && (
              <p role="alert" className="my-2 rounded-lg bg-ember-wash p-3">
                Guests who are signed out can see this invitation but can’t RSVP yet. Ask an admin
                to set up Turnstile before sharing.
              </p>
            )}
            <Replies key={form.blobOid} form={form} />
          </section>
        )}
        {error && (
          <p role="alert" className="mb-4 rounded-lg bg-ember-wash p-3">
            {error}
          </p>
        )}
        <div className="grid gap-6 lg:grid-cols-[2fr_3fr]">
          <form
            onChange={() => setDirty(true)}
            onSubmit={(e) => {
              e.preventDefault()
              void save(form?.open ?? true)
            }}
          >
            <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm font-medium">
              <legend className="mb-2">Card design</legend>
              <div className="grid grid-cols-4 gap-2">
                {(Object.keys(designs) as Invitation['theme'][]).map((theme) => {
                  const [label, background, color] = designs[theme]
                  return (
                    <button
                      key={theme}
                      type="button"
                      aria-pressed={theme === event.theme}
                      style={{ background, color }}
                      className="rounded-lg py-4 font-serif text-sm italic aria-pressed:ring-2 aria-pressed:ring-ink aria-pressed:ring-offset-2"
                      onClick={() => {
                        setDirty(true)
                        setEvent({ ...event, theme })
                      }}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              <label>
                Event name
                <input
                  required
                  pattern={'.*\\S.*'}
                  className={field}
                  maxLength={200}
                  placeholder="Dinner in the garden"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label>
                Hosted by
                <input
                  required
                  pattern=".*\S.*"
                  className={field}
                  maxLength={100}
                  value={event.host}
                  onChange={(e) => setEvent({ ...event, host: e.target.value })}
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="min-w-0">
                  Date
                  <input
                    required
                    type="date"
                    className={field}
                    value={event.date}
                    onChange={(e) => setEvent({ ...event, date: e.target.value })}
                  />
                </label>
                <label className="min-w-0">
                  Time
                  <input
                    required
                    type="time"
                    className={field}
                    value={event.time}
                    onChange={(e) => setEvent({ ...event, time: e.target.value })}
                  />
                </label>
              </div>
              <label>
                Time zone
                <input
                  required
                  pattern=".*\S.*"
                  className={field}
                  maxLength={50}
                  value={event.zone}
                  onChange={(e) => setEvent({ ...event, zone: e.target.value })}
                />
              </label>
              <label>
                Location
                <input
                  required
                  pattern=".*\S.*"
                  className={field}
                  maxLength={240}
                  value={event.venue}
                  onChange={(e) => setEvent({ ...event, venue: e.target.value })}
                />
              </label>
              <label>
                Details (optional)
                <textarea
                  className={field}
                  maxLength={5000}
                  rows={3}
                  placeholder="What to bring, parking, dress code…"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
              {!form && (
                <label>
                  Save in
                  <select
                    className={field}
                    value={destination}
                    onChange={(e) => setSpace(e.target.value)}
                  >
                    {spaces.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <p className="text-sm font-normal text-ink-soft">
                Anyone with access to {spaceLabel(form?.space ?? destination)} can see the guest
                list in Forms. {!form && 'Anyone with the link can see the invitation and RSVP.'}
              </p>
              <button
                type="submit"
                disabled={form ? !dirty : !destination}
                className={primaryButton}
              >
                {busy ? 'Working…' : form ? 'Save changes' : 'Create invitation'}
              </button>
            </fieldset>
          </form>
          <div className="flex items-center justify-center rounded-2xl bg-[#ded9ce] px-3 py-8 sm:p-10">
            <InvitationCard event={event} title={title} description={description} />
          </div>
        </div>
      </div>
    </div>
  )
}

function Replies({ form }: { form: FormView }) {
  const list = useLoad(async () => (await formsApi.answers(form.space, form.id)).answers)
  const rows = list.data ?? []
  const count = rows.reduce(
    (n, row) => n + (row.answers.reply === 'Yes' ? Number(row.answers.party) || 1 : 0),
    0,
  )
  return (
    <div className="mt-4 border-t border-ash pt-3 text-sm">
      <div className="flex flex-wrap gap-4">
        {list.failed ? (
          'Couldn’t load replies'
        ) : list.data ? (
          <strong>
            {count} attending · {rows.length} {rows.length === 1 ? 'reply' : 'replies'}
          </strong>
        ) : (
          'Loading replies…'
        )}
        <button type="button" className="underline" onClick={list.reload}>
          Refresh
        </button>
        <Link
          className="underline"
          to={`/forms/${encodeURIComponent(form.space)}/${form.id}/answers`}
        >
          All answers &amp; CSV
        </Link>
      </div>
      {rows.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer">Guest list</summary>
          {rows.map(({ id, answers: a }) => {
            const guest = a.name !== undefined && a.name !== '' ? String(a.name) : 'Guest'
            const reply = a.reply !== undefined && a.reply !== '' ? String(a.reply) : null
            return (
              <p key={id} className="mt-2 break-words">
                {guest}
                {reply ? ` · ${reply}` : ''}
                {a.party ? ` (${a.party})` : ''}
                {a.note ? ` — ${a.note}` : ''}
              </p>
            )
          })}
        </details>
      )}
    </div>
  )
}
