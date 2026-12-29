// More Today tiles (docs/PLAN-today-more-tiles.md): Quick actions, Reading list, Pinned note,
// Briefcast and A highlight to revisit. Each loads its own data, like the tiles in MoreTiles.

import {
  parseChecklist,
  plainWikiLinks,
  QUICK_ACTIONS,
  type QuickAction,
  quickActionsOf,
  type TodayTile,
  toggleChecklistItem,
  toggleQuickAction,
} from '@hotsauce/format'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { type BriefcastOverview, briefcastApi } from '../../../api/briefcast'
import { HotsauceApiError } from '../../../api/client'
import {
  type HighlightView,
  type LinkView,
  linksApi,
  READ_TO_END,
  readProgress,
} from '../../../api/links'
import { type NoteView, notesApi } from '../../../api/notes'
import { openAssistant } from '../../../components/assistant/state'
import { Icon, type IconName } from '../../../components/Icon'
import { allCommands } from '../../../keyboard/commands'
import { useSession } from '../../../state/session'
import { itemUrl } from '../../notes/logic'
import { Card, Empty } from './Card'
import { Loading, TILE_LIST_LIMIT, useLoad } from './MoreTiles'

// ---------------------------------------------------------------------------------------------
// Quick actions (R1, R2, R4)

interface QuickInfo {
  label: string
  icon: IconName
  /** The Command-K entry it runs, so the two never drift apart (R4). */
  command: string
  /** Where it goes when that command isn't registered (a page shown outside the app shell). */
  fallback: string | (() => void)
}

export const QUICK_INFO: Record<QuickAction, QuickInfo> = {
  meeting: {
    label: 'Start meeting',
    icon: 'mic',
    command: 'new-meeting',
    fallback: '/meetings/start',
  },
  dictate: {
    label: 'Dictate',
    icon: 'transcript',
    command: 'new-voice-note',
    fallback: '/dictate/voice?start=1',
  },
  clip: { label: 'Record a clip', icon: 'video', command: 'new-clip', fallback: '/clips/new' },
  doc: { label: 'New doc', icon: 'file', command: 'new-doc', fallback: '/docs' },
  note: { label: 'New note', icon: 'notes', command: 'new-note', fallback: '/notes' },
  ask: { label: 'Ask', icon: 'sparkle', command: 'ask-assistant', fallback: () => openAssistant() },
}

export function QuickActionsTile({ tile }: { tile: TodayTile }) {
  const navigate = useNavigate()
  const actions = quickActionsOf(tile)
  const run = (action: QuickAction) => {
    const info = QUICK_INFO[action]
    const command = allCommands().find((c) => c.id === info.command)
    if (command) command.run('')
    else if (typeof info.fallback === 'function') info.fallback()
    else navigate(info.fallback)
  }
  return (
    <Card title="Quick actions" icon="play" testId="today-quick">
      {actions.length === 0 ? (
        <Empty>No buttons picked. Choose some in Edit Today.</Empty>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
          {actions.map((action) => {
            const info = QUICK_INFO[action]
            return (
              <button
                key={action}
                type="button"
                onClick={() => run(action)}
                data-testid={`today-quick-${action}`}
                className="flex min-h-11 items-center gap-2 rounded-xl border border-ash px-3 py-2 text-left text-sm font-medium text-ink hover:border-ember hover:bg-ember-wash"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-ember text-paper-raised">
                  <Icon name={info.icon} className="size-3.5" />
                </span>
                <span className="min-w-0 leading-tight">{info.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </Card>
  )
}

/** In Edit Today, above the tile: which buttons it shows (R1). */
export function QuickActionsSettings({
  tile,
  onChange,
}: {
  tile: TodayTile
  onChange: (tile: TodayTile) => void
}) {
  const shown = new Set(quickActionsOf(tile))
  return (
    <fieldset className="mx-1 mb-2 flex flex-wrap gap-x-4 gap-y-1" data-testid="today-quick-pick">
      <legend className="sr-only">Buttons to show</legend>
      {QUICK_ACTIONS.map((action) => (
        <label key={action} className="flex min-h-9 items-center gap-1.5 text-xs text-ink-soft">
          <input
            type="checkbox"
            className="accent-ember"
            checked={shown.has(action)}
            onChange={(e) => onChange(toggleQuickAction(tile, action, e.target.checked))}
            data-testid={`today-quick-pick-${action}`}
          />
          {QUICK_INFO[action].label}
        </label>
      ))}
    </fieldset>
  )
}

// ---------------------------------------------------------------------------------------------
// Reading list (R5)

/** Read to the end (as Links counts it) is finished, even before it's archived. */
const unfinished = (l: LinkView) => (l.reading?.furthest ?? 0) < READ_TO_END

const linkUrl = (l: { space: string; id: string }) =>
  `/links/${encodeURIComponent(l.space)}/${encodeURIComponent(l.id)}`

export function ReadingTile({ refresh }: { refresh: number }) {
  const state = useLoad(
    async () => (await linksApi.list({ view: 'unread' })).links.filter(unfinished),
    'reading',
    refresh,
  )
  return (
    <Card
      title="Reading list"
      icon="bookmark"
      testId="today-reading"
      action={
        <Link to="/links" className="text-xs text-ink-soft hover:text-ink">
          All links
        </Link>
      }
    >
      <Loading state={state} failed="Your reading list didn’t load.">
        {(links: LinkView[]) =>
          links.length === 0 ? (
            <Empty>
              Nothing waiting. Save a page with the Chrome extension, or{' '}
              <Link to="/links" className="text-ember-strong underline">
                paste a link
              </Link>
              .
            </Empty>
          ) : (
            <ul className="flex flex-col">
              {links.slice(0, TILE_LIST_LIMIT).map((l) => {
                const read = readProgress(l.reading)
                return (
                  <li key={`${l.space}/${l.id}`} className="flex items-center gap-3 py-1">
                    <Link
                      to={linkUrl(l)}
                      className="min-w-0 flex-1 truncate text-sm text-ink hover:underline"
                      data-testid="today-reading-item"
                    >
                      {l.title || l.url}
                    </Link>
                    <span className="shrink-0 text-xs text-ink-faint">
                      {[l.site, read].filter(Boolean).join(' · ')}
                    </span>
                  </li>
                )
              })}
            </ul>
          )
        }
      </Loading>
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------
// Pinned note (R6)

type NoteState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'gone' }
  | { kind: 'done'; note: NoteView }

export function PinnedNoteTile({
  tile,
  refresh,
  onChoose,
}: {
  tile: TodayTile
  refresh: number
  onChoose: (note: { space: string; id: string } | undefined) => void
}) {
  return (
    <Card
      title="Pinned note"
      icon="pin"
      testId="today-pinned-note"
      action={
        tile.note ? (
          <Link to={itemUrl(tile.note)} className="text-xs text-ink-soft hover:text-ink">
            Open
          </Link>
        ) : undefined
      }
    >
      {tile.note ? (
        <NoteBody at={tile.note} refresh={refresh} onChooseAnother={() => onChoose(undefined)} />
      ) : (
        <NotePicker onChoose={onChoose} />
      )}
    </Card>
  )
}

function NoteBody({
  at,
  refresh,
  onChooseAnother,
}: {
  at: { space: string; id: string }
  refresh: number
  onChooseAnother: () => void
}) {
  const [state, setState] = useState<NoteState>({ kind: 'loading' })
  const [failed, setFailed] = useState(false)
  // Ticks save one at a time, each on top of the version the last one wrote, so two quick ticks
  // aren't a conflict with yourself (as on the Notes board). `latest` is the note as ticked so far.
  const latest = useRef<NoteView | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` reloads it with the rest of Today
  useEffect(() => {
    let cancelled = false
    notesApi.get(at.space, at.id).then(
      (note) => {
        if (cancelled) return
        latest.current = note
        setState(note.trashed ? { kind: 'gone' } : { kind: 'done', note })
      },
      (err: unknown) => {
        if (cancelled) return
        // Only a note that isn't there is gone; a failed load keeps what's shown.
        if (err instanceof HotsauceApiError && err.status === 404) setState({ kind: 'gone' })
        else setState((was) => (was.kind === 'done' ? was : { kind: 'error' }))
      },
    )
    return () => {
      cancelled = true
    }
  }, [at.space, at.id, refresh])

  if (state.kind === 'loading') return <Empty>Loading…</Empty>
  if (state.kind === 'error') return <Empty>That note didn’t load.</Empty>
  if (state.kind === 'gone')
    return (
      <Empty>
        That note was deleted or moved to the trash.{' '}
        <button
          type="button"
          onClick={onChooseAnother}
          className="text-ember-strong underline"
          data-testid="today-pinned-note-another"
        >
          Choose another
        </button>
      </Empty>
    )
  const note = state.note
  const items = note.checklist ? (parseChecklist(note.body) ?? []) : null
  const tick = (index: number, checked: boolean) => {
    const base = latest.current ?? note
    const shown = { ...base, body: toggleChecklistItem(base.body, index, checked) }
    latest.current = shown
    setState({ kind: 'done', note: shown })
    setFailed(false)
    queue.current = queue.current.then(async () => {
      const current = latest.current ?? shown
      try {
        const saved = await notesApi.update(note.space, note.id, {
          body: current.body,
          baseBlobOid: current.blobOid,
        })
        // Keep ticks made while this one saved; carry the version it wrote.
        latest.current = { ...saved, body: latest.current?.body ?? saved.body }
        if (latest.current.body === saved.body) setState({ kind: 'done', note: saved })
      } catch {
        setFailed(true)
        try {
          const fresh = await notesApi.get(note.space, note.id)
          latest.current = fresh
          setState({ kind: 'done', note: fresh })
        } catch {
          // Keep what's shown; the message says it didn't save.
        }
      }
    })
  }
  return (
    <div data-testid="today-pinned-note-body">
      {note.title ? <p className="mb-1 text-sm font-medium text-ink">{note.title}</p> : null}
      {items ? (
        <ul className="flex flex-col">
          {items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: items are their place in the list
            <li key={i}>
              <label className="flex items-start gap-2 py-0.5 text-sm text-ink">
                <input
                  type="checkbox"
                  className="mt-1 accent-ember"
                  checked={item.checked}
                  onChange={(e) => tick(i, e.target.checked)}
                  data-testid="today-pinned-note-item"
                />
                <span className={item.checked ? 'text-ink-faint line-through' : ''}>
                  {plainWikiLinks(item.text)}
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="line-clamp-6 whitespace-pre-line text-sm text-ink-soft">
          {plainWikiLinks(note.body)}
        </p>
      )}
      {failed ? (
        <p role="alert" className="mt-1 text-xs text-ember">
          That didn’t save. Try again.
        </p>
      ) : null}
    </div>
  )
}

function NotePicker({
  onChoose,
}: {
  onChoose: (note: { space: string; id: string } | undefined) => void
}) {
  const state = useLoad(() => notesApi.list({ view: 'board' }), 'pinned-note-picker')
  return (
    <Loading state={state} failed="Notes didn’t load.">
      {(notes: NoteView[]) => {
        const ordered = [...notes.filter((n) => n.pinned), ...notes.filter((n) => !n.pinned)]
        return ordered.length === 0 ? (
          <Empty>
            No notes yet.{' '}
            <Link to="/notes" className="text-ember-strong underline">
              Write one
            </Link>
          </Empty>
        ) : (
          <label className="block text-sm text-ink-soft">
            Which note?
            <select
              data-testid="today-pinned-note-choose"
              defaultValue=""
              onChange={(e) => {
                const n = ordered.find((x) => `${x.space}/${x.id}` === e.target.value)
                if (n) onChoose({ space: n.space, id: n.id })
              }}
              className="mt-1 block h-10 w-full rounded-lg border border-ash bg-paper px-2 text-sm text-ink"
            >
              <option value="" disabled>
                Choose a note
              </option>
              {ordered.map((n) => (
                <option key={`${n.space}/${n.id}`} value={`${n.space}/${n.id}`}>
                  {noteName(n)}
                  {n.pinned ? ' (pinned)' : ''}
                </option>
              ))}
            </select>
          </label>
        )
      }}
    </Loading>
  )
}

function noteName(n: NoteView): string {
  if (n.title.trim()) return n.title.trim()
  const first = plainWikiLinks(n.body)
    .split('\n')
    .map((l) => l.replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, '').trim())
    .find(Boolean)
  return first ? first.slice(0, 60) : 'Untitled note'
}

// ---------------------------------------------------------------------------------------------
// Briefcast (R7)

export function BriefcastTile({ refresh }: { refresh: number }) {
  const state = useLoad(() => briefcastApi.get(), 'briefcast', refresh)
  return (
    <Card
      title="Briefcast"
      icon="headphones"
      testId="today-briefcast"
      action={
        <Link to="/briefcast" className="text-xs text-ink-soft hover:text-ink">
          All episodes
        </Link>
      }
    >
      <Loading state={state} failed="Briefcast didn’t load.">
        {(o: BriefcastOverview) =>
          o.latest ? (
            <div>
              <Link
                to={`/briefcast/${o.latest.date}`}
                className="block truncate text-sm font-medium text-ink hover:underline"
                data-testid="today-briefcast-episode"
              >
                {o.latest.title}
              </Link>
              <p className="text-xs text-ink-faint">{dayLabel(o.latest.date)}</p>
              {o.latest.audio && !o.latest.audioExpired ? (
                <TilePlayer
                  date={o.latest.date}
                  version={o.latest.generated}
                  title={o.latest.title}
                />
              ) : null}
            </div>
          ) : (
            <Empty>Your first briefing is ready by {hourLabel(o.readyHour)} on a weekday.</Empty>
          )
        }
      </Loading>
    </Card>
  )
}

/** A Play button that fetches the episode only when pressed, so Today costs no audio download. */
function TilePlayer({ date, version, title }: { date: string; version: string; title: string }) {
  const [src, setSrc] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const audio = useRef<HTMLAudioElement>(null)
  useEffect(
    () => () => {
      if (src) URL.revokeObjectURL(src)
    },
    [src],
  )
  useEffect(() => {
    // Pressing Play once is enough: start it as soon as it's loaded (a refusal leaves the controls).
    if (src) audio.current?.play()?.catch(() => {})
  }, [src])
  if (src)
    return (
      // biome-ignore lint/a11y/useMediaCaption: the episode's page has the script
      <audio
        ref={audio}
        controls
        src={src}
        aria-label={`Play ${title}`}
        className="mt-2 h-9 w-full"
        data-testid="today-briefcast-audio"
      />
    )
  const load = () => {
    setState('loading')
    briefcastApi.audio(date, version).then(
      (blob) => setSrc(URL.createObjectURL(blob)),
      () => setState('failed'),
    )
  }
  return (
    <div className="mt-2 flex items-center gap-3">
      <button
        type="button"
        onClick={load}
        disabled={state === 'loading'}
        aria-label={`Play ${title}`}
        data-testid="today-briefcast-play"
        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ember px-3 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-60"
      >
        <Icon name="play" className="size-3.5" />
        {state === 'loading' ? 'Loading…' : 'Play'}
      </button>
      {state === 'failed' ? (
        <span role="alert" className="text-xs text-ember">
          The audio didn’t load. Try again.
        </span>
      ) : null}
    </div>
  )
}

function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  if (!y || !m || !d) return date
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  })
}

function hourLabel(hour: number): string {
  const d = new Date(2000, 0, 1, hour)
  return d.toLocaleTimeString(undefined, { hour: 'numeric' })
}

// ---------------------------------------------------------------------------------------------
// A highlight to revisit (R8)

/** Today's pick: the same all day, a different one tomorrow. */
export function highlightOfTheDay<T extends { id: string }>(
  items: readonly T[],
  date: string,
): T | null {
  if (items.length === 0) return null
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  let h = 0
  for (const ch of date) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return sorted[h % sorted.length] ?? null
}

export function HighlightTile({ date, refresh }: { date: string; refresh: number }) {
  const { me } = useSession()
  const mine = me?.principal.email.toLowerCase() ?? ''
  const state = useLoad(async () => (await linksApi.highlights()).highlights, 'highlight', refresh)
  return (
    <Card title="A highlight to revisit" icon="pencil" testId="today-highlight">
      <Loading state={state} failed="Highlights didn’t load.">
        {(all: HighlightView[]) => {
          const pick = highlightOfTheDay(
            all.filter((h) => h.by.toLowerCase() === mine),
            date,
          )
          return pick ? (
            <figure data-testid="today-highlight-quote">
              <blockquote className="border-l-2 border-ember pl-3 text-sm text-ink">
                {pick.quote}
              </blockquote>
              {pick.note ? <p className="mt-1 pl-3 text-xs text-ink-soft">{pick.note}</p> : null}
              <figcaption className="mt-2 text-xs text-ink-faint">
                From{' '}
                <Link to={linkUrl(pick.link)} className="underline hover:text-ink">
                  {pick.link.title || pick.link.site}
                </Link>
              </figcaption>
            </figure>
          ) : (
            <Empty>
              Select text in a saved link and choose Highlight. One comes back here each day.
            </Empty>
          )
        }}
      </Loading>
    </Card>
  )
}
