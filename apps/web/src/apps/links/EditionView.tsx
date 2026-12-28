import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { PAUSE_UNUSED_DAYS } from '../../api/brief'
import {
  type EditionView as Edition,
  type LinkView,
  linksApi,
  READ_TO_END,
  readingTime,
} from '../../api/links'
import { EmptyState } from '../../components/EmptyState'
import { Icon } from '../../components/Icon'
import { LoadError } from '../../components/LoadError'
import { type ForYouToast, ForYouToastBar } from '../for-you/ForYouList'
import { secondaryButton } from '../meetings/components/common'
import { errorMessage, useLinksChanged } from './useLinks'

const linkTo = (l: Pick<LinkView, 'space' | 'id'>) =>
  `/links/${encodeURIComponent(l.space)}/${encodeURIComponent(l.id)}`

/** Done, or read to the end: it stays in today's edition, dimmed. */
export const isFinished = (l: LinkView) => l.archived || (l.reading?.furthest ?? 0) >= READ_TO_END

const HOURS = Array.from({ length: 24 }, (_, h) => h)

/** "7 AM", "12 PM", for the hour picker. */
export function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12
  return `${h} ${hour < 12 ? 'AM' : 'PM'}`
}

/** "5 pages · about 40 min" for what's still to read. */
export function editionSummary(links: LinkView[]): string {
  const left = links.filter((l) => !isFinished(l))
  if (left.length === 0) return 'All read. Enjoy the quiet.'
  const words = left.reduce((n, l) => n + (l.words ?? 0), 0)
  const minutes = Math.round(words / 230)
  const pages = `${left.length} ${left.length === 1 ? 'page' : 'pages'} to read`
  return minutes > 0 ? `${pages} · about ${minutes} min` : pages
}

/**
 * Links → Edition (docs/PLAN-daily-edition.md R8): each morning's calm page of what the member
 * saved but hasn't read, under a few topics, with Archive the rest.
 */
export function EditionView() {
  const [edition, setEdition] = useState<Edition | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<ForYouToast | null>(null)

  const load = useCallback(() => {
    linksApi.edition().then(
      (e) => {
        setEdition(e)
        setFailed(false)
      },
      () => setFailed(true),
    )
  }, [])
  useEffect(load, [load])
  useLinksChanged(load)

  const mark = (l: LinkView, archived: boolean) =>
    setEdition((cur) =>
      cur
        ? {
            ...cur,
            topics: cur.topics.map((t) => ({
              ...t,
              links: t.links.map((x) =>
                x.space === l.space && x.id === l.id ? { ...x, archived } : x,
              ),
            })),
          }
        : cur,
    )

  const done = async (l: LinkView) => {
    const archived = !l.archived
    mark(l, archived)
    try {
      await linksApi.update(l.space, l.id, { archived })
      if (archived) {
        setToast({
          message: 'Marked done',
          undo: () => {
            mark(l, false)
            void linksApi.update(l.space, l.id, { archived: false }).catch(() => load())
          },
        })
      }
    } catch (e) {
      setToast({ message: errorMessage(e, 'That didn’t save. Check your connection.') })
      load()
    }
  }

  const archiveRest = async () => {
    if (!edition) return
    setBusy(true)
    try {
      const { archived } = await linksApi.archiveRest(edition.generated)
      const keys = new Set(archived.map((r) => `${r.space}/${r.id}`))
      setEdition((cur) =>
        cur
          ? {
              ...cur,
              topics: cur.topics.map((t) => ({
                ...t,
                links: t.links.map((x) =>
                  keys.has(`${x.space}/${x.id}`) ? { ...x, archived: true } : x,
                ),
              })),
            }
          : cur,
      )
      setToast(
        archived.length === 0
          ? { message: 'Nothing left to archive' }
          : {
              message: `Archived ${archived.length} ${archived.length === 1 ? 'page' : 'pages'}`,
              undo: () => {
                void Promise.all(
                  archived.map((r) => linksApi.update(r.space, r.id, { archived: false })),
                )
                  .catch((e) =>
                    setToast({
                      message: errorMessage(e, 'That didn’t save. Check your connection.'),
                    }),
                  )
                  .finally(load)
              },
            },
      )
    } catch (e) {
      setToast({ message: errorMessage(e, 'That didn’t work. Check your connection.') })
      // A newer edition was made meanwhile (409): show it rather than archive unseen pages.
      load()
    } finally {
      setBusy(false)
    }
  }

  /** Makes today's edition again, with what was saved since it was made. */
  const remake = async () => {
    setBusy(true)
    try {
      setEdition(await linksApi.refreshEdition())
    } catch (e) {
      setToast({ message: errorMessage(e, 'That didn’t work. Check your connection.') })
    } finally {
      setBusy(false)
    }
  }

  const saveSettings = async (patch: Partial<Edition['settings']>) => {
    setEdition((cur) => (cur ? { ...cur, settings: { ...cur.settings, ...patch } } : cur))
    try {
      await linksApi.editionSettings(patch)
    } catch (e) {
      setToast({ message: errorMessage(e, 'That didn’t save. Check your connection.') })
      load()
    }
  }

  if (failed && !edition) return <LoadError things="today’s edition" onRetry={load} />
  if (!edition) return <p className="text-sm text-ink-soft">Making today’s edition…</p>

  const all = edition.topics.flatMap((t) => t.links)
  const unopened = all.filter((l) => !l.archived && l.reading === null).length

  return (
    <div data-testid="links-edition">
      <header className="mb-6 border-b border-ash pb-4">
        <p className="text-xs font-medium tracking-wide text-ink-faint uppercase">Daily Edition</p>
        <h2 className="mt-1 font-display text-2xl text-ink" data-testid="edition-date">
          {edition.label}
        </h2>
        <p className="mt-1 text-sm text-ink-soft" data-testid="edition-summary">
          {all.length === 0 ? 'Nothing waiting. Enjoy the quiet.' : editionSummary(all)}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-soft">
          <label className="flex items-center gap-1.5">
            Arrives at
            <select
              data-testid="edition-hour"
              className="rounded-md border border-ash-strong bg-paper px-1.5 py-0.5 text-ink"
              value={edition.settings.hour}
              onChange={(e) => void saveSettings({ hour: Number(e.target.value) })}
            >
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              data-testid="edition-notify"
              checked={edition.settings.notify}
              onChange={(e) => void saveSettings({ notify: e.target.checked })}
            />
            Notify me
          </label>
          <button
            type="button"
            data-testid="edition-refresh"
            className="text-ember-strong hover:underline disabled:opacity-50"
            disabled={busy}
            onClick={() => void remake()}
            title="Make today’s edition again, with what you’ve saved since"
          >
            Make it again
          </button>
        </div>
      </header>

      {all.length === 0 ? (
        <EmptyState icon="bookmark" title="Nothing waiting" testId="edition-empty">
          Each morning this page gathers the pages you saved but haven’t read yet, a few lines each,
          grouped by topic. Save a page and it will be in tomorrow’s edition. If you don’t open the
          Edition for {PAUSE_UNUSED_DAYS} days, it stops being made each morning until you open it
          again.
        </EmptyState>
      ) : (
        <>
          {edition.topics.map((t) => (
            <section key={t.name} className="mb-8" data-testid="edition-topic">
              <h3 className="mb-3 font-display text-lg text-ink">{t.name}</h3>
              <ul className="space-y-5">
                {t.links.map((l) => (
                  <EditionItem key={`${l.space}/${l.id}`} link={l} onDone={() => done(l)} />
                ))}
              </ul>
            </section>
          ))}
          <div className="flex flex-wrap items-center gap-3 border-t border-ash pt-4">
            <button
              type="button"
              data-testid="edition-archive-rest"
              className={secondaryButton}
              disabled={busy || unopened === 0}
              onClick={() => void archiveRest()}
            >
              Archive the rest
            </button>
            <p className="text-xs text-ink-faint">
              {unopened === 0
                ? 'You’ve opened everything here.'
                : `Marks done the ${unopened === 1 ? 'page' : `${unopened} pages`} you haven’t opened. Ones you’ve started stay.`}
            </p>
          </div>
        </>
      )}
      <ForYouToastBar toast={toast} onClose={() => setToast(null)} />
    </div>
  )
}

function EditionItem({ link: l, onDone }: { link: LinkView; onDone: () => void }) {
  const gist = l.summary || l.description
  const finished = isFinished(l)
  return (
    <li
      data-testid="edition-item"
      data-finished={finished ? 'true' : undefined}
      className={`flex gap-3 ${finished ? 'opacity-50' : ''}`}
    >
      <div className="min-w-0 flex-1">
        <Link
          to={linkTo(l)}
          className="line-clamp-2 font-medium text-ink hover:text-ember-strong"
          data-testid="edition-title"
        >
          {l.title || l.url || 'Untitled PDF'}
        </Link>
        <p className="mt-0.5 truncate text-xs text-ink-faint">
          {[l.site, readingTime(l.words), finished ? (l.archived ? 'Done' : 'Read') : '']
            .filter(Boolean)
            .join(' · ')}
        </p>
        {gist ? <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{gist}</p> : null}
      </div>
      <div className="flex shrink-0 items-start gap-1">
        <Link
          to={linkTo(l)}
          className="rounded-lg px-2.5 py-1.5 text-sm text-ember-strong hover:bg-ash/60"
          data-testid="edition-read"
        >
          Read
        </Link>
        <button
          type="button"
          data-testid="edition-done"
          onClick={onDone}
          className="grid size-9 place-items-center rounded-lg text-ink-soft hover:bg-ash/60 hover:text-ink"
          aria-label={l.archived ? 'Move to Unread' : 'Mark done'}
          title={l.archived ? 'Move to Unread' : 'Mark done'}
        >
          <Icon name={l.archived ? 'inbox' : 'check'} />
        </button>
      </div>
    </li>
  )
}
