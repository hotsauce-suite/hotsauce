import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { HotsauceApiError, request } from '../../api/client'
import { browserZone, personUrl } from '../../api/people'
import { useAuthState } from '../../auth/AuthContext'
import { meetingUrl } from '../../lib/paths'
import { ProfileForm } from './Relationships'
import { type Connection, defaults, type Filters, type Mail, type Recipient, rank } from './rank'

import { SavedSearches } from './TrackingPanel'
import { loadTracking, type Search } from './tracking'

const GmailConsent = lazy(() => import('./GmailConsent'))
const subtle =
  'rounded-lg border border-ash bg-paper-raised px-3 py-2 text-sm font-medium hover:bg-paper-sunk disabled:opacity-60'
const labels = {
  any: 'All activity',
  active: 'Frequent',
  recent: 'Last 90 days',
  quiet30: 'Quiet for 30+ days',
  quiet: 'Quiet for 90+ days',
  unknown: 'No dated activity',
}
export function Network({ searchId }: { searchId: string | null }) {
  const { mode, offline } = useAuthState()
  const mounted = useRef(true)
  const syncSeq = useRef(0)
  const askSeq = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [data, setData] = useState<{ contacts: Connection[]; limited: boolean }>()
  const [failure, setFailure] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [mail, setMail] = useState<Mail>()
  const [syncing, setSyncing] = useState(false)
  const [issue, setIssue] = useState('')
  const [draft, setDraft] = useState<Recipient>()
  const [question, setQuestion] = useState('')
  const [filters, setFilters] = useState(defaults)
  const [status, setStatus] = useState('')
  const [asking, setAsking] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: each retry starts a fresh read.
  useEffect(() => {
    let current = true
    setFailure(false)
    void request<{ contacts: Connection[]; limited: boolean }>('/api/people/network', {
      method: 'POST',
      json: { tz: browserZone() },
    })
      .then((d) => {
        if (current) setData(d)
      })
      .catch(() => {
        if (current) setFailure(true)
      })
    return () => {
      current = false
    }
  }, [attempt])
  async function sync() {
    const seq = ++syncSeq.current
    setSyncing(true)
    setIssue('')
    try {
      const result = await request<Mail>('/api/people/gmail', { method: 'POST', json: {} })
      if (!mounted.current || seq !== syncSeq.current) return
      setMail(result)
      setDraft(undefined)
    } catch (err) {
      if (!mounted.current || seq !== syncSeq.current) return
      // A busy Gmail or our own per-minute limit means wait, not reconnect.
      setIssue(
        err instanceof HotsauceApiError && err.code === 'rate_limited'
          ? err.message
          : 'Could not sync Gmail. Check the Google connection or ask your admin to enable the Gmail API.',
      )
    } finally {
      if (mounted.current && seq === syncSeq.current) setSyncing(false)
    }
  }
  const apply = useCallback((s: Search) => {
    setQuestion(s.question)
    setFilters(s.filters)
    setStatus(s.name)
    setLimit(40)
  }, [])
  useEffect(() => {
    if (!searchId) return
    let active = true
    setAsking(true)
    loadTracking()
      .then((data) => {
        if (!active) return
        const saved = data.searches.find((s) => s.id === searchId)
        if (saved) apply(saved)
        else setStatus('This saved search is unavailable.')
      })
      .catch(() => {
        if (active) setStatus('Could not load saved search.')
      })
      .finally(() => {
        if (active) setAsking(false)
      })
    return () => {
      active = false
    }
  }, [searchId, apply])
  function type(text: string) {
    setQuestion(text)
    setFilters((f) => ({ ...f, words: text.trim().split(/\s+/).filter(Boolean) }))
    setStatus('')
  }
  function reset() {
    askSeq.current++
    setAsking(false)
    setQuestion('')
    setFilters(defaults)
    setStatus('')
  }
  async function ask() {
    if (!question.trim() || asking) return
    const seq = ++askSeq.current
    setAsking(true)
    try {
      const result = await request<{ filters: Filters; ai: boolean }>('/api/people/question', {
        method: 'POST',
        json: { question },
      })
      if (!mounted.current || seq !== askSeq.current) return
      setFilters(result.filters)
      setStatus(result.ai ? 'AI filters' : 'Using keywords. AI filters unavailable.')
    } catch {
      if (!mounted.current || seq !== askSeq.current) return
      setFilters((f) => ({ ...f, words: question.trim().split(/\s+/).filter(Boolean) }))
      setStatus('Using keywords. AI filters unavailable.')
    } finally {
      if (mounted.current && seq === askSeq.current) setAsking(false)
    }
  }
  const rows = rank(data?.contacts ?? [], mail?.contacts ?? [], filters, Date.now())
  const [limit, setLimit] = useState(40)
  return (
    <div className="flex flex-col gap-4 text-sm text-ink">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void ask()
        }}
      >
        <label className="mb-2 block text-base font-semibold" htmlFor="network-question">
          Who are you looking for?
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="network-question"
            className="min-w-0 flex-1 basis-52 rounded-lg border border-ash bg-paper px-3 py-2 focus:border-ember"
            placeholder="Who could introduce me to a founder in Boston?"
            value={question}
            disabled={asking}
            maxLength={300}
            onChange={(e) => type(e.target.value)}
          />
          <button
            type="submit"
            disabled={asking || !question.trim()}
            className="rounded-lg bg-ember px-3 py-2 text-paper-raised disabled:opacity-60"
          >
            {asking ? 'Searching…' : 'Ask AI'}
          </button>
        </div>
        <p className="mt-1 text-xs text-ink-soft">
          Type to filter here. Ask AI sends only your question to the workspace model.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            disabled={asking}
            className={subtle}
            aria-label="Relationship activity"
            value={filters.activity}
            onChange={(e) =>
              setFilters((f) => ({ ...f, activity: e.target.value as Filters['activity'] }))
            }
          >
            {Object.entries(labels).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            disabled={asking}
            aria-label="People to include"
            className={subtle}
            value={filters.audience}
            onChange={(e) =>
              setFilters((f) => ({ ...f, audience: e.target.value as Filters['audience'] }))
            }
          >
            <option value="any">Everyone</option>
            <option value="team">Team</option>
            <option value="external">Outside team</option>
          </select>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={asking}
              checked={filters.introduction}
              onChange={(e) => setFilters((f) => ({ ...f, introduction: e.target.checked }))}
            />
            Has an introduction path
          </label>
          <button type="button" disabled={asking} className="text-ember-strong" onClick={reset}>
            Reset
          </button>
        </div>
        {status && (
          <p role="status" className="mt-2 text-xs text-ink-soft">
            {[
              status,
              ...filters.words,
              filters.minMeetings ? `At least ${filters.minMeetings} meetings` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
      </form>
      <SavedSearches question={question} filters={filters} apply={apply} asking={asking} />
      <details className="rounded-lg border border-ash p-3 text-xs text-ink-soft">
        <summary className="cursor-pointer text-sm font-medium text-ink">
          Gmail ·{' '}
          {mail && !mail.connect
            ? `${mail.contacts.length} private contacts`
            : 'Add recent contacts'}
        </summary>
        <p className="my-2">
          Checks recipients and dates from up to 50 sent messages with a single To address and no Cc
          or Bcc. No subjects or bodies. Results clear when you leave Network. Adding someone to
          your team shares only the fields you confirm.
        </p>
        <div className="flex gap-2">
          <button className={subtle} type="button" disabled={syncing} onClick={() => void sync()}>
            {syncing ? 'Syncing…' : 'Sync Gmail'}
          </button>
          {mail && !mail.connect && (
            <button
              type="button"
              disabled={syncing}
              onClick={() => {
                setMail(undefined)
                setDraft(undefined)
                setIssue('')
              }}
            >
              Clear results
            </button>
          )}
        </div>
        {mail?.connect &&
          (mode === 'clerk' && !offline ? (
            <Suspense fallback="Loading Google…">
              <GmailConsent />
            </Suspense>
          ) : (
            <p>Gmail requires a Google connection.</p>
          ))}
        {mail && !mail.connect && (
          <p className="mt-2">
            Checked {mail.checked} messages · {mail.skipped} unavailable
          </p>
        )}
        {issue && <p role="alert">{issue}</p>}
      </details>
      {draft && <ProfileForm key={draft.email} seed={draft} close={() => setDraft(undefined)} />}
      {failure ? (
        <p role="alert">
          Couldn’t load your network.{' '}
          <button className={subtle} type="button" onClick={() => setAttempt(attempt + 1)}>
            Retry
          </button>
        </p>
      ) : !data ? (
        <p>Loading your network…</p>
      ) : (
        <>
          <div>
            <h2 className="font-medium">
              {rows.length} {rows.length === 1 ? 'person' : 'people'}
              {data.limited ? ' · first 1,000 directory entries' : ''}
            </h2>
            <p className="text-xs text-ink-soft">
              Ranked by meetings in 90 days, plus one for recent sent mail. Three or more is
              frequent. A shared meeting doesn’t confirm a close connection.
            </p>
          </div>
          {!rows.length && <p>Try fewer words or reset the filters.</p>}
          <ul className="divide-y divide-ash">
            {rows.slice(0, limit).map(({ p, m, email, name, details, topic, last, strength }) => (
              <li key={email} className="flex flex-wrap justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 basis-52 break-words">
                  {p ? (
                    <Link className="font-semibold hover:underline" to={personUrl(email)}>
                      {name}
                    </Link>
                  ) : (
                    <span className="font-semibold">{name}</span>
                  )}
                  {name !== email && <span className="ml-2 text-xs text-ink-soft">{email}</span>}
                  {details && <p>{details}</p>}
                  {p?.profile?.introducedBy && <p>Introduced by {p.profile.introducedBy}</p>}
                  {p?.shared && (
                    <p className="text-xs text-ink-soft">
                      Met with {p.shared.names.join(', ')} ·{' '}
                      <Link
                        className="underline"
                        to={meetingUrl(p.shared.meeting.space, p.shared.meeting.path)}
                      >
                        {p.shared.meeting.title}
                      </Link>
                    </p>
                  )}
                  {topic && topic !== p?.shared?.meeting.title && (
                    <p className="text-xs text-ink-soft">Meeting · {topic}</p>
                  )}
                  {!p && m && (
                    <button
                      type="button"
                      className="mt-1 text-ember-strong"
                      onClick={() => setDraft(m)}
                    >
                      Review team contact
                    </button>
                  )}
                </div>
                <div className="text-xs text-ink-soft sm:text-right">
                  <p className="font-medium text-ink">
                    {strength === 'recent' ? 'Recent' : labels[strength as keyof typeof labels]}
                  </p>
                  <p>
                    {p?.recent ?? 0} meetings in 90 days{m ? ` · ${m.sent} sent in sample` : ''}
                  </p>
                  {!!last && <p>Last activity {new Date(last).toLocaleDateString()}</p>}
                </div>
              </li>
            ))}
          </ul>
          {rows.length > limit && (
            <button type="button" className={subtle} onClick={() => setLimit(limit + 40)}>
              Show more
            </button>
          )}
        </>
      )}
    </div>
  )
}
