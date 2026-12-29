import { plainWikiLinks } from '@hotsauce/format'
// People combines shared profiles with meetings and tasks visible to the current member.

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { HotsauceApiError } from '../../api/client'
import {
  type CompanyView,
  companyUrl,
  displayName,
  type MeetingRef,
  type PersonSummary,
  type PersonView,
  peopleApi,
  personUrl,
} from '../../api/people'
import { type ChangedEvent, hotsauceSocket } from '../../api/ws'
import { product } from '../../brand/product'
import { EmptyState } from '../../components/EmptyState'
import { Icon, type IconName } from '../../components/Icon'
import { readingColumn } from '../../components/ItemColumn'
import { ListBar, ListColumn, ListPanel } from '../../components/ListBar'
import { ListCard, listRowPad } from '../../components/ListCard'
import { LoadError } from '../../components/LoadError'
import { Mentions } from '../../components/Mentions'
import { useListKeys } from '../../keyboard/listKeys'
import { meetingUrl, taskUrl } from '../../lib/paths'
import { PersonPhoto } from '../../profile/MemberFace'
import { useSession } from '../../state/session'
import { MeetingsPageHeader, secondaryButton } from '../meetings/components/common'
import { dayLabel, timeLabel } from '../meetings/format'
import { DirectoryFacts, Enrichment, WebFacts } from './Enrichment'
import { GoogleContactsDialog } from './GoogleContactsDialog'
import { Network } from './Network'
import { Details, FollowUps, followUps, ProfileForm } from './Relationships'
import { KeepInTouch, Reviews } from './TrackingPanel'

const REFRESH_DEBOUNCE_MS = 500
const SEARCH_DEBOUNCE_MS = 150

/**
 * What People is built from (the server's `#gather`): meeting notes, People files, tasks and the
 * reader's own research file. A change anywhere else leaves every People page as it was.
 */
const PEOPLE_FOLDERS = ['meetings/', 'people/', 'tasks/', '.hearth/tasks/']
const ENRICHMENT_PATH = '.hearth/people-enrichment.json'
const touchesPeople = (event: ChangedEvent) =>
  event.paths.some((p) => p === ENRICHMENT_PATH || PEOPLE_FOLDERS.some((f) => p.startsWith(f)))

/**
 * Loads `fetcher`, again when `key` changes, after a change People is built from and on reconnect;
 * only the newest answer is shown, so a slow older one never replaces a newer one.
 */
function useLive<T>(
  fetcher: () => Promise<T>,
  key: string,
  { keepPrevious = false }: { keepPrevious?: boolean } = {},
) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<{ status: number; message: string } | null>(null)
  const latest = useRef(0)
  const fetchRef = useRef(fetcher)
  fetchRef.current = fetcher
  const load = useCallback(async () => {
    const ask = ++latest.current
    try {
      const next = await fetchRef.current()
      if (ask !== latest.current) return
      setData(next)
      setError(null)
    } catch (err) {
      if (ask !== latest.current) return
      setError({
        status: err instanceof HotsauceApiError ? err.status : 0,
        message: err instanceof HotsauceApiError ? err.message : 'This didn’t load.',
      })
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new key is a new page to load.
  useEffect(() => {
    if (!keepPrevious) setData(null)
    setError(null)
    void load()
    let timer: ReturnType<typeof setTimeout> | null = null
    const soon = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void load(), REFRESH_DEBOUNCE_MS)
    }
    const offChanged = hotsauceSocket.onChanged((event) => {
      if (touchesPeople(event)) soon()
    })
    const offReconnect = hotsauceSocket.onReconnect(soon)
    return () => {
      latest.current++
      offChanged()
      offReconnect()
      if (timer) clearTimeout(timer)
    }
  }, [load, key, keepPrevious])

  return { data, error, setData, reload: load, bump: () => latest.current++ }
}

function Page({
  title,
  children,
  actions,
  item = false,
}: {
  title: ReactNode
  children: ReactNode
  actions?: ReactNode
  /** The page of one person or company, with the way back to everyone. */
  item?: boolean
}) {
  return (
    <>
      <MeetingsPageHeader
        title={title}
        menu={false}
        {...(item ? { back: { to: '/people', label: 'People' } } : {})}
      >
        {actions}
      </MeetingsPageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {item ? (
          <div data-item-width="reading" className={`${readingColumn} pt-6 pb-24`}>
            {children}
          </div>
        ) : (
          <ListColumn width="reading">{children}</ListColumn>
        )}
      </div>
    </>
  )
}

function Card({
  title,
  icon,
  testId,
  children,
}: {
  title: string
  icon: IconName
  testId: string
  children: ReactNode
}) {
  return (
    <section
      data-testid={testId}
      aria-label={title}
      className="rounded-2xl border border-ash bg-paper-raised/60 px-4 py-4 md:px-5"
    >
      <div className="mb-3 flex items-center gap-2">
        <Icon name={icon} className="size-4 text-ink-faint" />
        <h2 className="flex-1 text-sm font-semibold text-ink">{title}</h2>
      </div>
      {children}
    </section>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-faint">{children}</p>
}

function Problem({ error }: { error: { status: number; message: string } | null }) {
  if (!error) return null
  return (
    <p role="alert" className="mb-4 text-sm text-ember-strong">
      {error.status === 404 ? 'No one by that address in anything you can read.' : error.message}
    </p>
  )
}

/** "Today · 3:00 PM", "Mar 4", for a meeting date. */
/** A note's `date`; a bare `YYYY-MM-DD` is that day where the member is, not UTC midnight. */
function parseDate(iso: string): Date | null {
  const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  const d = bare ? new Date(Number(bare[1]), Number(bare[2]) - 1, Number(bare[3])) : new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

function when(iso: string): string {
  const d = parseDate(iso)
  if (!d) return ''
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? dayLabel(d) : `${dayLabel(d)} · ${timeLabel(d)}`
}

function initials(p: Pick<PersonSummary, 'name' | 'email' | 'inferredName'>): string {
  const words = (p.name ?? p.inferredName ?? p.email.split('@')[0] ?? '')
    .split(/[\s._-]+/)
    .filter(Boolean)
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?'
}

function Avatar({ person, size = 'size-9' }: { person: PersonSummary; size?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`${size} relative inline-flex shrink-0 items-center justify-center rounded-full bg-ember-wash font-medium text-ember-strong text-xs`}
    >
      {initials(person)}
      <PersonPhoto email={person.email} />
    </span>
  )
}

function CompanyTag({ person }: { person: PersonSummary }) {
  if (person.team) {
    return <span className="rounded-full bg-ash/60 px-2 py-0.5 text-xs text-ink-soft">Team</span>
  }
  if (!person.company) return null
  return (
    <Link
      to={companyUrl(person.company)}
      className="text-xs text-ink-soft underline-offset-2 hover:underline"
      data-testid="person-company"
    >
      {person.company}
    </Link>
  )
}

function MeetingList({ meetings, testId }: { meetings: MeetingRef[]; testId: string }) {
  if (meetings.length === 0) return <Empty>No meeting notes yet.</Empty>
  return (
    <ul className="divide-y divide-ash/60">
      {meetings.map((m) => (
        <li key={`${m.space}\n${m.path}`} data-testid={testId}>
          <Link
            to={meetingUrl(m.space, m.path)}
            className="flex items-baseline gap-3 py-2 text-sm hover:text-ember-strong"
          >
            <span className="min-w-0 flex-1 truncate text-ink">{m.title}</span>
            <span className="shrink-0 text-xs text-ink-faint">{when(m.date)}</span>
          </Link>
          {m.decisions?.length ? (
            <p className="pb-3 text-xs leading-relaxed text-ink-soft">{m.decisions.join(' · ')}</p>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

/** `/people`: everyone, most recent meeting first, with a search box. */
export function PeopleList() {
  useListKeys()
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setQuery(q), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => {
    document.title = `${product()} People`
  }, [])
  const { data, error, reload } = useLive(() => peopleApi.list(query), query, {
    keepPrevious: true,
  })
  const people = data?.people ?? null
  const [adding, setAdding] = useState(false)
  const [importingContacts, setImportingContacts] = useState(false)
  const [params, setParams] = useSearchParams()
  const searchId = params.get('search')
  const tab = searchId
    ? 'network'
    : params.get('view') === 'attention'
      ? 'attention'
      : params.get('view') === 'network'
        ? 'network'
        : 'directory'
  const session = useSession()
  const userId = session.me?.principal.userId
  const personalSpace = session.spaces.find((s) => s.kind === 'personal')?.name
  const attention = tab === 'attention'
  const reminders = useLive(() => followUps(personalSpace), `follow-ups:${personalSpace ?? ''}`, {
    keepPrevious: true,
  })

  return (
    <Page
      title="People"
      actions={
        <button
          type="button"
          className={`${secondaryButton} h-9`}
          onClick={() => setImportingContacts(true)}
          data-testid="people-google-contacts"
        >
          <Icon name="people" />
          <span className="hidden sm:inline">Google Contacts</span>
          <span className="sm:hidden">Import</span>
        </button>
      }
    >
      {importingContacts ? (
        <GoogleContactsDialog
          onClose={() => setImportingContacts(false)}
          onImported={(summary) => {
            setImportingContacts(false)
            session.notify(summary)
            void reload()
          }}
        />
      ) : null}
      <ListBar
        tabs={[
          { id: 'directory', label: 'Directory' },
          { id: 'attention', label: 'Needs attention' },
          { id: 'network', label: 'Network' },
        ]}
        tab={tab}
        onTab={(id) => setParams(id === 'directory' ? {} : { view: id })}
        tabsLabel="People views"
        {...(tab === 'directory'
          ? {
              search: {
                value: q,
                onChange: setQ,
                label: 'Find a person',
                placeholder: 'Name, email, company, owner or tag',
                testId: 'people-search',
              },
            }
          : {})}
      >
        <button
          type="button"
          className="rounded-lg bg-ember px-2 py-2 text-sm font-medium text-paper-raised"
          aria-label="Add contact"
          onClick={() => setAdding(true)}
        >
          Add<span className="sm:sr-only"> contact</span>
        </button>
      </ListBar>
      <ListPanel tab={tab}>
        {adding && (
          <div className="mb-4">
            <ProfileForm close={() => setAdding(false)} />
          </div>
        )}
        {tab === 'network' ? (
          <Network key={userId} searchId={searchId} />
        ) : attention ? (
          <>
            {personalSpace && <Reviews key={personalSpace} />}
            <ReminderList reminders={reminders} />
          </>
        ) : (
          <>
            {personalSpace && <Enrichment key={personalSpace} reload={reload} />}
            {error ? (
              <LoadError
                things="people"
                whose="the"
                onRetry={() => void reload()}
                className="mb-4"
              />
            ) : null}
            {people === null ? (
              error ? null : (
                <p className="text-sm text-ink-faint">Loading people…</p>
              )
            ) : people.length === 0 && error ? null : people.length === 0 ? (
              <EmptyState icon="people" title={query ? 'No people match that' : 'No people yet'}>
                {query
                  ? 'Try a name, email address, company, owner or tag.'
                  : 'People show up here once they’re in a meeting note, on your calendar or assigned a task.'}
              </EmptyState>
            ) : (
              <ListCard data-testid="people-list">
                {people.map((p) => (
                  <li key={p.email} data-testid="people-row" data-email={p.email}>
                    <Link
                      to={personUrl(p.email)}
                      data-list-item
                      className={`flex items-center gap-3 ${listRowPad} hover:bg-paper-sunk hover:text-ember-strong`}
                    >
                      <Avatar person={p} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">
                          {displayName(p)}
                          {p.inferredName && (
                            <span className="ml-2 text-xs font-normal text-ink-faint">
                              From email
                            </span>
                          )}
                          <DirectoryFacts person={p} />
                        </span>
                        <span className="block truncate text-xs text-ink-faint">
                          {p.name || p.inferredName ? `${p.email} · ` : ''}
                          {p.team ? 'Team' : (p.company ?? 'Personal email')}
                        </span>
                      </span>
                      <span className="hidden shrink-0 text-right text-xs text-ink-soft sm:block">
                        {p.meetings === 1 ? '1 meeting' : `${p.meetings} meetings`}
                        {p.last && parseDate(p.last.date) ? (
                          <span className="block text-ink-faint">
                            Last {dayLabel(parseDate(p.last.date) as Date)}
                          </span>
                        ) : null}
                      </span>
                    </Link>
                  </li>
                ))}
              </ListCard>
            )}
          </>
        )}
      </ListPanel>
    </Page>
  )
}

/** `/people/:email`: who they are, meetings, open tasks and the team's About note. */
export function PersonPage() {
  const personalSpace = useSession().spaces.find((s) => s.kind === 'personal')?.name
  const reminders = useLive(() => followUps(personalSpace), `follow-ups:${personalSpace ?? ''}`, {
    keepPrevious: true,
  })
  // useParams has already decoded it.
  const email = useParams().email ?? ''
  const {
    data: loadedPerson,
    error,
    setData,
    bump,
    reload,
  } = useLive(() => peopleApi.get(email), email)
  const person = error?.status === 404 ? null : loadedPerson
  useEffect(() => {
    document.title = `${person ? displayName(person) : email} · ${product()} People`
  }, [person, email])

  return (
    <Page title={person ? displayName(person) : 'Person'} item>
      <Problem error={error} />
      {person === null ? (
        error ? null : (
          <p className="text-sm text-ink-faint">Loading…</p>
        )
      ) : (
        <div className="flex flex-col gap-5" data-testid="person-page">
          <div className="flex items-center gap-4">
            <Avatar person={person} size="size-10 text-sm" />
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-2 text-sm text-ink-soft">
                <a href={`mailto:${person.email}`} className="truncate hover:underline">
                  {person.email}
                </a>
                {person.inferredName && (
                  <span className="text-xs text-ink-soft">Name from email</span>
                )}
                <CompanyTag person={person} />
              </p>
            </div>
          </div>
          {person.inferred && <AboutFacts person={person} />}
          {person.aboutLinkedIn && !person.profile?.linkedIn && (
            <a
              className="text-sm text-ember-strong hover:underline"
              href={person.aboutLinkedIn}
              rel="noreferrer"
              target="_blank"
            >
              LinkedIn · from About ↗
            </a>
          )}
          {person.domainCompany && !person.research?.facts.organization && (
            <p className="text-sm text-ink-soft">
              {person.domainCompany}{' '}
              <span className="text-xs">Suggested from other contacts at {person.company}</span>
            </p>
          )}
          <WebFacts person={person} />
          <Details key={person.email} person={person} reload={reload} />
          {personalSpace && <KeepInTouch key={personalSpace + person.email} person={person} />}
          <ReminderList key={`tasks${person.email}`} reminders={reminders} person={person} />
          <About
            key={`${person.email}-about`}
            person={person}
            onSaved={(about) => {
              bump()
              setData((p) => (p ? { ...p, about } : p))
              void reload()
            }}
          />
          <Card title="Next meeting" icon="today" testId="person-next">
            {person.next ? (
              <p className="text-sm text-ink">
                {person.next.title}
                <span className="block text-xs text-ink-faint">{when(person.next.start)}</span>
              </p>
            ) : (
              <Empty>Nothing on your calendar.</Empty>
            )}
          </Card>
          <Card title="Open tasks" icon="tasks" testId="person-tasks">
            {person.tasks.length === 0 ? (
              <Empty>None assigned to them.</Empty>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {person.tasks.map((t) => (
                  <li key={`${t.space}/${t.id}`}>
                    <Link
                      to={taskUrl(t.space, t.path)}
                      className="text-sm text-ink hover:text-ember-strong"
                    >
                      {plainWikiLinks(t.title)}
                    </Link>
                    {t.due ? (
                      <span className="ml-2 text-xs text-ink-faint">due {t.due.slice(0, 10)}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Meetings" icon="calendar" testId="person-meetings">
            <MeetingList meetings={person.history} testId="person-meeting" />
          </Card>
          <Mentions space="" path={`people/${person.email}`} className="mt-2" />
        </div>
      )}
    </Page>
  )
}

/** The team's note on someone: edited in place, saved as `people/<email>.md` in the team space. */
function About({
  person,
  onSaved,
}: {
  person: PersonView
  onSaved: (about: PersonView['about']) => void
}) {
  // The version being edited is the one shown when editing began: a reload from someone else's
  // save mustn't swap it, or this save would overwrite theirs instead of being refused.
  const [draft, setDraft] = useState<string | null>(null)
  const [base, setBase] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const editing = draft !== null

  const save = async () => {
    if (draft === null) return
    setSaving(true)
    setProblem(null)
    try {
      const { blobOid } = await peopleApi.saveAbout(person.email, draft, base)
      onSaved({ text: draft.replace(/\s+$/, ''), blobOid })
      setDraft(null)
    } catch (err) {
      setProblem(
        err instanceof HotsauceApiError && err.status === 409
          ? 'Someone else changed this note. Copy your text, reload, and try again.'
          : err instanceof HotsauceApiError
            ? err.message
            : 'Didn’t save. Try again.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card title="About" icon="notes" testId="person-about">
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={5}
            aria-label={`About ${displayName(person)}`}
            className="w-full rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink outline-none focus:border-ember"
            data-testid="person-about-input"
            // biome-ignore lint/a11y/noAutofocus: the member just asked to edit this.
            autoFocus
          />
          {problem ? (
            <p role="alert" className="text-sm text-ember-strong">
              {problem}
            </p>
          ) : null}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="h-8 rounded-lg bg-ember px-3 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-60"
              data-testid="person-about-save"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(null)
                setProblem(null)
              }}
              className="h-8 rounded-lg px-3 text-sm text-ink-soft hover:bg-ash/50"
            >
              Cancel
            </button>
          </div>
          <p className="text-xs text-ink-faint">Everyone on the team can read and edit this.</p>
        </div>
      ) : !person.canEditAbout ? (
        <p className="text-sm text-ink-faint" data-testid="person-about-private">
          {person.about.text ? (
            <span className="whitespace-pre-wrap text-ink" data-testid="person-about-text">
              {person.about.text}
            </span>
          ) : (
            'They’re only in your own meetings or calendar so far, so there’s no team note to write yet.'
          )}
        </p>
      ) : (
        <button
          type="button"
          onClick={() => {
            setBase(person.about.blobOid)
            setDraft(person.about.text)
          }}
          className="block w-full rounded-lg text-left text-sm hover:bg-ash/30"
          data-testid="person-about-edit"
        >
          {person.about.text ? (
            <span className="whitespace-pre-wrap text-ink" data-testid="person-about-text">
              {person.about.text}
            </span>
          ) : (
            <span className="text-ink-faint">
              Add a note: their role, what they care about, how they like to work.
            </span>
          )}
        </button>
      )}
    </Card>
  )
}

/** `/people/company/:domain`: a company's people and meetings. */
export function CompanyPage() {
  const domain = useParams().domain ?? ''
  const { data, error } = useLive(() => peopleApi.company(domain), domain)
  useEffect(() => {
    document.title = `${domain} · ${product()} People`
  }, [domain])
  const company: CompanyView | null = data

  return (
    <Page title={domain} item>
      {error ? (
        <p role="alert" className="mb-4 text-sm text-ember-strong">
          {error.status === 404
            ? 'No one from that company in anything you can read.'
            : error.message}
        </p>
      ) : null}
      {company === null ? null : (
        <div className="flex flex-col gap-5" data-testid="company-page">
          <Card title="People" icon="people" testId="company-people">
            <ul className="flex flex-col gap-2">
              {company.people.map((p) => (
                <li key={p.email}>
                  <Link
                    to={personUrl(p.email)}
                    className="flex items-center gap-3 hover:text-ember-strong"
                  >
                    <Avatar person={p} size="size-7" />
                    <span className="min-w-0 flex-1 truncate text-sm text-ink">
                      {displayName(p)}
                      {p.inferredName && (
                        <span className="ml-2 text-xs font-normal text-ink-faint">From email</span>
                      )}
                      {p.profile && (
                        <span className="ml-2 text-xs font-normal text-ink-soft">
                          {[p.profile.role, p.profile.organization, ...p.profile.tags]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-ink-faint">{p.meetings}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Meetings" icon="calendar" testId="company-meetings">
            <MeetingList meetings={company.meetings} testId="company-meeting" />
          </Card>
        </div>
      )}
    </Page>
  )
}

function ReminderList({
  reminders,
  person,
}: {
  reminders: {
    data: Awaited<ReturnType<typeof followUps>> | null
    error: unknown
    reload: () => Promise<void>
  }
  person?: PersonView
}) {
  if (reminders.error)
    return <LoadError things="follow-ups" whose="your" onRetry={() => void reminders.reload()} />
  if (!reminders.data) return <p className="text-sm text-ink-soft">Loading follow-ups…</p>
  return (
    <FollowUps tasks={reminders.data} reload={reminders.reload} {...(person ? { person } : {})} />
  )
}

function AboutFacts({ person }: { person: PersonView }) {
  const facts = (['role', 'organization', 'location'] as const)
    .map((k) => !person.profile?.[k] && person.inferred?.[k])
    .filter(Boolean)
  return facts.length ? (
    <p className="text-sm text-ink-soft">
      {facts.join(' · ')} <span className="text-xs">from About</span>
    </p>
  ) : null
}
