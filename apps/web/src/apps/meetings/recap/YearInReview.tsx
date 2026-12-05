// Year in review (docs/PLAN-year-in-review.md R10): the member's year, and the team's, as a run
// of large cards. Each card can be saved as a picture to share; nothing is posted by itself.

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { type PersonalRecap, recapApi, type TeamRecap } from '../../../api/recap'
import { product } from '../../../brand/product'
import { Icon, ProductMark } from '../../../components/Icon'
import { meetingUrl } from '../../../lib/paths'
import { useSession } from '../../../state/session'
import { MeetingsPageHeader, secondaryButton } from '../components/common'
import { count, hoursLabel, imageName, MONTHS, WEEKDAYS } from './season'

type Tab = 'you' | 'team'
type Load<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: T }

/** `/meetings/recap` (and `?tab=team`, `?year=2025`). */
export default function YearInReview() {
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get('tab') === 'team' ? 'team' : 'you'
  const yearParam = Number(params.get('year')) || undefined
  const [you, setYou] = useState<Load<PersonalRecap>>({ status: 'loading' })
  const [team, setTeam] = useState<Load<TeamRecap>>({ status: 'loading' })

  useEffect(() => {
    document.title = `Year in review · ${product()} Meetings`
  }, [])

  useEffect(() => {
    let cancelled = false
    const set = tab === 'you' ? setYou : setTeam
    set({ status: 'loading' })
    const ask: Promise<PersonalRecap | TeamRecap> =
      tab === 'you' ? recapApi.personal(yearParam) : recapApi.team(yearParam)
    ask.then(
      (data) => {
        if (cancelled) return
        if (tab === 'you') setYou({ status: 'ready', data: data as PersonalRecap })
        else setTeam({ status: 'ready', data: data as TeamRecap })
      },
      (err: unknown) => {
        if (!cancelled) set({ status: 'error', message: messageOf(err) })
      },
    )
    return () => {
      cancelled = true
    }
  }, [tab, yearParam])

  const current = tab === 'you' ? you : team
  const years = current.status === 'ready' ? current.data.years : []
  const year = current.status === 'ready' ? current.data.year : yearParam

  const go = (next: { tab?: Tab; year?: number }) => {
    const p = new URLSearchParams(params)
    if (next.tab) {
      if (next.tab === 'team') p.set('tab', 'team')
      else p.delete('tab')
    }
    if (next.year) p.set('year', String(next.year))
    setParams(p, { replace: true })
  }

  return (
    <>
      <MeetingsPageHeader title="Year in review">
        {years.length > 1 ? (
          <select
            aria-label="Year"
            data-testid="recap-year"
            value={year}
            onChange={(e) => go({ year: Number(e.target.value) })}
            className="h-8 rounded-lg border border-ash bg-paper-raised px-2 text-sm text-ink"
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        ) : null}
      </MeetingsPageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="year-in-review">
        <div className="mx-auto w-full max-w-xl px-4 pt-6 pb-24 md:pt-10">
          <div
            role="tablist"
            aria-label="Whose year"
            className="mb-6 flex gap-1 rounded-xl bg-paper p-1"
          >
            {(['you', 'team'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                data-testid={`recap-tab-${t}`}
                onClick={() => go({ tab: t })}
                className={`h-9 flex-1 rounded-lg text-sm font-medium ${
                  tab === t ? 'bg-paper-raised text-ink shadow-sm' : 'text-ink-soft hover:text-ink'
                }`}
              >
                {t === 'you' ? 'You' : 'Team'}
              </button>
            ))}
          </div>
          {current.status === 'loading' ? (
            <p className="text-sm text-ink-faint" data-testid="recap-loading">
              Counting up your year… The first look can take a minute while the AI picks your quote.
            </p>
          ) : null}
          {current.status === 'error' ? (
            <p role="alert" className="text-sm text-ember-strong">
              {current.message}
            </p>
          ) : null}
          {tab === 'you' && you.status === 'ready' ? (
            <YouCards
              recap={you.data}
              // A reply for a year the page has since left is dropped.
              onChange={(data) =>
                setYou((was) =>
                  was.status === 'ready' && was.data.year === data.year
                    ? { status: 'ready', data }
                    : was,
                )
              }
            />
          ) : null}
          {tab === 'team' && team.status === 'ready' ? <TeamCards recap={team.data} /> : null}
        </div>
      </div>
    </>
  )
}

// ── the member's year ────────────────────────────────────────────────────────

function YouCards({
  recap,
  onChange,
}: {
  recap: PersonalRecap
  onChange: (recap: PersonalRecap) => void
}) {
  const session = useSession()
  const first = (session.me?.principal.name ?? '').split(' ')[0] || 'Your'
  const m = recap.meetings
  const { year } = recap
  if (m.meetings === 0) {
    return (
      <p className="text-ink-soft" data-testid="recap-empty">
        No meetings in {year} yet. Take notes in a meeting and your year will start adding up here.
      </p>
    )
  }
  const apps = appLines(recap.apps)
  return (
    <div className="space-y-5">
      <RecapCard year={year} name="Cover" tone="ember" testId="recap-cover">
        <p className="text-sm font-medium opacity-80">
          {year} in {product()}
        </p>
        <p className="mt-2 font-display text-4xl font-semibold tracking-tight">
          {first === 'Your' ? 'Your year' : `${first}’s year`}
        </p>
        {recap.title ? (
          <p className="mt-6 text-sm opacity-80">
            Your title this year
            <span
              className="mt-1 block font-display text-2xl font-semibold opacity-100"
              data-testid="recap-title"
            >
              {recap.title}
            </span>
          </p>
        ) : null}
      </RecapCard>

      <RecapCard year={year} name="Meetings" testId="recap-meetings">
        <Big value={count(m.meetings)} label={m.meetings === 1 ? 'meeting' : 'meetings'} />
        {m.minutes > 0 ? (
          <p className="mt-3 text-lg text-ink-soft">
            {hoursLabel(m.minutes)} of talking, listening and deciding.
          </p>
        ) : null}
        {m.first ? (
          <p className="mt-4 text-sm text-ink-faint">
            It started with “{m.first.title}” on {dayOf(m.first.date)}.
          </p>
        ) : null}
      </RecapCard>

      {m.people > 0 ? (
        <RecapCard year={year} name="People" tone="ink" testId="recap-people">
          <Big value={count(m.people)} label={m.people === 1 ? 'person met' : 'people met'} />
          {m.companies > 0 ? (
            <p className="mt-3 text-lg opacity-80">
              from {count(m.companies)} {m.companies === 1 ? 'company' : 'companies'}
              {m.topCompanies[0] ? `, ${m.topCompanies[0].domain} most of all` : ''}.
            </p>
          ) : null}
        </RecapCard>
      ) : null}

      {m.topPeople.length > 0 ? (
        <RecapCard year={year} name="Who you met most" testId="recap-top-people">
          <Eyebrow>Who you met most</Eyebrow>
          <ol className="mt-4 space-y-3">
            {m.topPeople.map((p, i) => (
              <li key={p.email} className="flex items-baseline gap-3">
                <span className="w-6 font-display text-2xl font-semibold text-ember">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate font-display text-2xl font-semibold">
                  {p.name}
                </span>
                <span className="text-sm text-ink-soft">{count(p.meetings)}×</span>
              </li>
            ))}
          </ol>
        </RecapCard>
      ) : null}

      {m.busiestMonth ? (
        <RecapCard year={year} name="Busiest" testId="recap-busiest">
          <Eyebrow>Your busiest month</Eyebrow>
          <p className="mt-2 font-display text-4xl font-semibold">
            {MONTHS[m.busiestMonth.month - 1]}
          </p>
          <p className="mt-1 text-ink-soft">
            {count(m.busiestMonth.meetings)} meetings
            {m.busiestWeekday
              ? `, and ${WEEKDAYS[m.busiestWeekday.weekday]}s were the busiest day`
              : ''}
            .
          </p>
          <MonthBars byMonth={m.byMonth} />
        </RecapCard>
      ) : null}

      {m.longest ? (
        <RecapCard year={year} name="Longest meeting" testId="recap-longest">
          <Eyebrow>Your longest meeting</Eyebrow>
          <p className="mt-2 font-display text-3xl font-semibold">
            {hoursLabel(m.longest.minutes ?? 0)}
          </p>
          <p className="mt-1 text-ink-soft">
            <Link
              className="underline decoration-ash-strong underline-offset-2 hover:text-ink"
              to={meetingUrl(m.longest.space, m.longest.path)}
            >
              {m.longest.title}
            </Link>
            , {dayOf(m.longest.date)}
          </p>
        </RecapCard>
      ) : null}

      <QuoteCard recap={recap} onChange={onChange} />

      {apps.length > 0 ? (
        <RecapCard year={year} name="Beyond meetings" tone="ember" testId="recap-apps">
          <Eyebrow light>Beyond meetings</Eyebrow>
          <ul className="mt-3 space-y-2">
            {apps.map((line) => (
              <li key={line.label} className="flex items-baseline gap-3">
                <span className="font-display text-3xl font-semibold">{line.value}</span>
                <span className="opacity-85">{line.label}</span>
              </li>
            ))}
          </ul>
        </RecapCard>
      ) : null}

      {!recap.ai ? (
        <p className="text-sm text-ink-faint">
          Your title and a quote of yours show up here once AI is set up on this server.
        </p>
      ) : null}
    </div>
  )
}

function QuoteCard({
  recap,
  onChange,
}: {
  recap: PersonalRecap
  onChange: (recap: PersonalRecap) => void
}) {
  const [busy, setBusy] = useState<'shuffle' | 'hide' | 'show' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const act = async (action: 'shuffle' | 'hide' | 'show') => {
    setBusy(action)
    setError(null)
    try {
      onChange(await recapApi.quote(recap.year, action))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(null)
    }
  }
  if (recap.quoteHidden) {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-2xl border border-dashed border-ash-strong px-5 py-4 text-sm text-ink-soft"
        data-testid="recap-quote-hidden"
      >
        Your quote is hidden.
        <button
          type="button"
          className={`${secondaryButton} h-8 px-3`}
          disabled={busy !== null}
          onClick={() => void act('show')}
        >
          <Icon name="eye" />
          Show it
        </button>
      </div>
    )
  }
  if (!recap.quote) return null
  const q = recap.quote
  return (
    <RecapCard
      year={recap.year}
      name="Quote"
      tone="paper"
      testId="recap-quote"
      actions={
        <>
          <button
            type="button"
            data-testid="recap-shuffle"
            className={`${secondaryButton} h-8 px-3`}
            disabled={busy !== null}
            onClick={() => void act('shuffle')}
          >
            <Icon name="repeat" />
            {busy === 'shuffle' ? 'Finding another…' : 'Another'}
          </button>
          <button
            type="button"
            data-testid="recap-hide"
            className={`${secondaryButton} h-8 px-3`}
            disabled={busy !== null}
            onClick={() => void act('hide')}
          >
            Hide
          </button>
        </>
      }
    >
      <Eyebrow>In your own words</Eyebrow>
      <blockquote
        className="mt-4 font-display text-2xl leading-snug font-semibold"
        data-testid="recap-quote-text"
      >
        “{q.text}”
      </blockquote>
      <p className="mt-4 text-sm text-ink-soft">
        You, in “{q.title}”, {dayOf(q.date)}
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-ember-strong" data-no-shot>
          {error}
        </p>
      ) : null}
    </RecapCard>
  )
}

// ── the team's year ─────────────────────────────────────────────────────────

function TeamCards({ recap }: { recap: TeamRecap }) {
  const m = recap.meetings
  const { year } = recap
  const apps = appLines(recap.apps)
  if (m.meetings === 0 && apps.length === 0) {
    return (
      <p className="text-ink-soft" data-testid="recap-empty">
        Nothing to add up for {year} yet.
      </p>
    )
  }
  return (
    <div className="space-y-5">
      <RecapCard year={year} name="Team" tone="ember" testId="recap-team-cover">
        <p className="text-sm font-medium opacity-80">
          {year} in {product()}
        </p>
        <p className="mt-2 font-display text-4xl font-semibold tracking-tight">
          {recap.org}’s year
        </p>
        {recap.headline ? (
          <p className="mt-5 text-lg leading-snug opacity-90" data-testid="recap-headline">
            {recap.headline}
          </p>
        ) : null}
      </RecapCard>

      {m.meetings > 0 ? (
        <RecapCard year={year} name="Team meetings" testId="recap-team-meetings">
          <Big value={count(m.meetings)} label="meetings together" />
          {m.minutes > 0 ? (
            <p className="mt-3 text-lg text-ink-soft">{hoursLabel(m.minutes)} in all.</p>
          ) : null}
          {recap.members > 0 ? (
            <p className="mt-4 text-sm text-ink-faint">
              {count(recap.members)} {recap.members === 1 ? 'person' : 'people'} on the team made
              something in {product()} this year.
            </p>
          ) : null}
        </RecapCard>
      ) : null}

      {m.people > 0 || m.companies > 0 ? (
        <RecapCard year={year} name="Outside" tone="ink" testId="recap-team-outside">
          <Big
            value={count(m.people)}
            label={m.people === 1 ? 'person from outside' : 'people from outside'}
          />
          {m.companies > 0 ? (
            <>
              <p className="mt-3 text-lg opacity-80">
                from {count(m.companies)} {m.companies === 1 ? 'company' : 'companies'}. Met most:
              </p>
              <ol className="mt-3 space-y-1">
                {m.topCompanies.map((c) => (
                  <li key={c.domain} className="flex items-baseline justify-between gap-3">
                    <span className="truncate font-display text-xl font-semibold">{c.domain}</span>
                    <span className="text-sm opacity-75">{count(c.meetings)}×</span>
                  </li>
                ))}
              </ol>
            </>
          ) : null}
        </RecapCard>
      ) : null}

      {m.busiestMonth ? (
        <RecapCard year={year} name="Team busiest" testId="recap-team-busiest">
          <Eyebrow>The busiest month</Eyebrow>
          <p className="mt-2 font-display text-4xl font-semibold">
            {MONTHS[m.busiestMonth.month - 1]}
          </p>
          <p className="mt-1 text-ink-soft">{count(m.busiestMonth.meetings)} meetings.</p>
          <MonthBars byMonth={m.byMonth} />
        </RecapCard>
      ) : null}

      {apps.length > 0 ? (
        <RecapCard year={year} name="Team at work" tone="ember" testId="recap-team-apps">
          <Eyebrow light>Beyond meetings</Eyebrow>
          <ul className="mt-3 space-y-2">
            {apps.map((line) => (
              <li key={line.label} className="flex items-baseline gap-3">
                <span className="font-display text-3xl font-semibold">{line.value}</span>
                <span className="opacity-85">{line.label}</span>
              </li>
            ))}
          </ul>
        </RecapCard>
      ) : null}

      <p className="text-sm text-ink-faint">
        Counted from numbers only: nobody’s notes or transcripts are read for this, and it never
        says who had which meeting.
      </p>
    </div>
  )
}

// ── pieces ──────────────────────────────────────────────────────────────────

const TONES = {
  raised: 'border border-ash bg-paper-raised text-ink',
  paper: 'border border-ash bg-paper text-ink',
  ember: 'bg-ember text-paper-raised',
  ink: 'bg-ink text-paper',
} as const

/** One card, with Save as image. The picture has the mark and the year, never an address. */
function RecapCard({
  year,
  name,
  tone = 'raised',
  testId,
  actions,
  children,
}: {
  year: number
  name: string
  tone?: keyof typeof TONES
  testId: string
  actions?: ReactNode
  children: ReactNode
}) {
  const ref = useRef<HTMLElement>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const save = useCallback(async () => {
    const node = ref.current
    if (!node) return
    setSaving(true)
    setFailed(false)
    try {
      const { domToBlob } = await import('modern-screenshot')
      const blob = await domToBlob(node, {
        scale: 2,
        type: 'image/png',
        backgroundColor: getComputedStyle(node).backgroundColor,
        filter: (el) => !(el instanceof HTMLElement && el.dataset.noShot !== undefined),
      })
      if (!blob) return
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = imageName(year, name)
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }, [name, year])
  const light = tone === 'ember' || tone === 'ink'
  return (
    <section
      ref={ref}
      data-testid={testId}
      aria-label={name}
      className={`relative overflow-hidden rounded-2xl px-6 pt-7 pb-5 shadow-sm ${TONES[tone]}`}
    >
      {children}
      <div className="mt-8 flex items-center justify-between gap-3">
        <span
          className={`flex items-center gap-2 text-xs ${light ? 'opacity-80' : 'text-ink-faint'}`}
        >
          <ProductMark className="size-4" />
          Year in review · {year}
        </span>
        <span className="flex flex-wrap justify-end gap-2" data-no-shot>
          {actions}
          <button
            type="button"
            data-testid={`${testId}-save`}
            onClick={() => void save()}
            disabled={saving}
            className={
              light
                ? 'inline-flex h-8 items-center gap-1.5 rounded-lg border border-current/40 px-3 text-sm opacity-90 hover:opacity-100 disabled:opacity-50'
                : `${secondaryButton} h-8 px-3`
            }
          >
            <Icon name="download" />
            {saving ? 'Saving…' : failed ? 'Couldn’t save. Try again' : 'Save as image'}
          </button>
        </span>
      </div>
    </section>
  )
}

function Big({ value, label }: { value: string; label: string }) {
  return (
    <p>
      <span className="block font-display text-6xl font-semibold tracking-tight">{value}</span>
      <span className="mt-1 block text-xl">{label}</span>
    </p>
  )
}

function Eyebrow({ children, light = false }: { children: ReactNode; light?: boolean }) {
  return (
    <p
      className={`text-xs font-semibold tracking-wide uppercase ${light ? 'opacity-80' : 'text-ink-faint'}`}
    >
      {children}
    </p>
  )
}

/** Twelve small bars, January first, the busiest in the brand colour. */
function MonthBars({ byMonth }: { byMonth: number[] }) {
  const most = Math.max(1, ...byMonth)
  return (
    <div className="mt-5 flex h-16 items-end gap-1" aria-hidden="true">
      {byMonth.map((n, i) => (
        <div key={MONTHS[i]} className="flex flex-1 flex-col items-center gap-1">
          <div
            className={`w-full rounded-sm ${n === most ? 'bg-ember' : 'bg-ash-strong'}`}
            style={{ height: `${Math.max(n > 0 ? 8 : 2, Math.round((n / most) * 52))}px` }}
          />
          <span className="text-[0.6rem] text-ink-faint">{MONTHS[i]?.[0]}</span>
        </div>
      ))}
    </div>
  )
}

function appLines(apps: PersonalRecap['apps']): Array<{ value: string; label: string }> {
  return [
    { n: apps.docs, one: 'doc written', many: 'docs written' },
    { n: apps.tasks, one: 'task done', many: 'tasks done' },
    { n: apps.clips, one: 'clip recorded', many: 'clips recorded' },
    { n: apps.words, one: 'word dictated', many: 'words dictated' },
  ]
    .filter((a) => a.n > 0)
    .map((a) => ({ value: count(a.n), label: a.n === 1 ? a.one : a.many }))
}

function dayOf(date: string): string {
  const d = new Date(date)
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong. Try again.'
}
