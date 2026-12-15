// Needs you (docs/PLAN-needs-you.md R6): the top of Today. Everything waiting on the member to act
// (things to sign, check-ins, due tasks, form answers, mentions, and waits with no reply that are
// ready to nudge: docs/PLAN-waiting.md), each with Done and Later, and under it one quiet line of
// small updates from teammates with Clear all.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  type NeedsYouItem,
  type NeedsYouKind,
  type NeedsYouMark,
  type NeedsYouUpdate,
  type NeedsYouView,
  needsYouApi,
} from '../../api/needsYou'
import { tasksApi } from '../../api/tasks'
import { hotsauceSocket } from '../../api/ws'
import { Icon, type IconName } from '../../components/Icon'
import { Menu, type MenuAnchor, MenuItem } from '../../components/Menu'
import { relativeTime } from '../../lib/time'
import { win } from '../../lib/winSounds'
import { type ForYouToast, ForYouToastBar } from '../for-you/ForYouList'
import { refreshForYou } from '../for-you/store'

const REFRESH_DEBOUNCE_MS = 500
const REFRESH_EVERY_MS = 60_000

const KIND_ICON: Record<NeedsYouKind, IconName> = {
  sign: 'sign',
  checkin: 'chat',
  due: 'tasks',
  form: 'form',
  mention: 'at',
  waiting: 'people',
}

const KIND_LABEL: Record<NeedsYouKind, string> = {
  sign: 'To sign',
  checkin: 'Check-in',
  due: 'Task',
  form: 'Form',
  mention: 'Mention',
  waiting: 'Waiting',
}

/**
 * A calm sound for the member's own small win (docs/PLAN-win-sounds.md R2, R3): clearing the last
 * item plays the bigger sound; otherwise Done on a due task sounds like finishing any task.
 */
export function winSound(
  next: NeedsYouView,
  item: NeedsYouItem | null,
  action: NeedsYouMark['action'] = 'done',
): void {
  if (next.items.length === 0) win('cleared')
  else if (action === 'done' && item?.kind === 'due') win('task')
}

/** Needs you's list, kept current: it follows changes as Today does. */
export function useNeedsYou() {
  const [view, setView] = useState<NeedsYouView | null>(null)
  const [failed, setFailed] = useState(false)
  const latest = useRef(0)
  const load = useCallback(async () => {
    const ask = ++latest.current
    try {
      const next = await needsYouApi.list()
      if (ask !== latest.current) return
      setView(next)
      setFailed(false)
    } catch {
      if (ask === latest.current) setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
    let timer: ReturnType<typeof setTimeout> | null = null
    const soon = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void load(), REFRESH_DEBOUNCE_MS)
    }
    const offChanged = hotsauceSocket.onChanged(soon)
    const offReconnect = hotsauceSocket.onReconnect(soon)
    const every = setInterval(() => void load(), REFRESH_EVERY_MS)
    return () => {
      offChanged()
      offReconnect()
      clearInterval(every)
      if (timer) clearTimeout(timer)
    }
  }, [load])

  /** Takes the item off at once, then the server's answer; a failure brings the list back. */
  const mark = useCallback(
    async (item: NeedsYouItem, how: NeedsYouMark) => {
      const ask = ++latest.current
      if (how.action === 'done' || how.action === 'later') {
        setView((v) => {
          if (!v) return v
          const items = v.items.filter((i) => i.key !== item.key)
          return { ...v, items, count: items.length }
        })
      }
      try {
        const next = await needsYouApi.mark(item.key, how)
        if (ask === latest.current) setView(next)
        if (ask === latest.current && (how.action === 'done' || how.action === 'later'))
          winSound(next, item, how.action)
        if (item.kind === 'mention') void refreshForYou()
      } catch (err) {
        if (ask === latest.current) void load()
        throw err
      }
    },
    [load],
  )

  /** Nudge on a wait: the row goes at once; the server adds the reminder comment. */
  const nudge = useCallback(
    async (item: NeedsYouItem) => {
      const ask = ++latest.current
      setView((v) => {
        if (!v) return v
        const items = v.items.filter((i) => i.key !== item.key)
        return { ...v, items, count: items.length }
      })
      try {
        const next = await needsYouApi.nudge(item.key)
        if (ask === latest.current) setView(next)
        if (ask === latest.current) winSound(next, null)
      } catch (err) {
        if (ask === latest.current) void load()
        throw err
      }
    },
    [load],
  )

  const clearUpdates = useCallback(async () => {
    const ask = ++latest.current
    setView((v) => (v ? { ...v, updates: { docs: [], clips: [], links: [] } } : v))
    try {
      const next = await needsYouApi.clearUpdates()
      if (ask === latest.current) setView(next)
    } catch (err) {
      if (ask === latest.current) void load()
      throw err
    }
  }, [load])

  return { view, failed, load, mark, nudge, clearUpdates }
}

export function NeedsYou() {
  const { view, failed, load, mark, nudge, clearUpdates } = useNeedsYou()
  const [toast, setToast] = useState<ForYouToast | null>(null)

  if (!view) {
    return failed ? (
      <p className="mb-5 text-sm text-ink-faint" data-testid="needs-you-error">
        Needs you didn’t load.{' '}
        <button
          type="button"
          className="text-ember-strong hover:underline"
          onClick={() => void load()}
        >
          Try again
        </button>
      </p>
    ) : null
  }

  const fail = (what: string) => () =>
    setToast({ message: `${what} didn’t work. Check your connection and try again.` })

  return (
    <section
      aria-labelledby="needs-you-title"
      data-testid="needs-you"
      data-snow-ledge
      className="mb-5 rounded-2xl border border-ash bg-paper-raised/60 px-4 py-3 md:px-5"
    >
      <div className="flex items-center gap-2">
        <Icon name="bell" className="size-4 text-ink-faint" />
        <h2 id="needs-you-title" className="text-sm font-semibold text-ink">
          Needs you
        </h2>
        {view.count > 0 ? (
          <span
            data-testid="needs-you-count"
            className="rounded-full bg-ember px-1.5 text-xs font-semibold leading-5 text-paper"
          >
            {view.count}
          </span>
        ) : null}
      </div>
      {view.items.length === 0 ? (
        <p className="mt-2 text-sm text-ink-faint" data-testid="needs-you-empty">
          Nothing needs you right now.
        </p>
      ) : (
        <ul className="mt-2 flex flex-col gap-0.5" data-testid="needs-you-list">
          {view.items.map((item) => (
            <NeedsYouRow
              key={item.key}
              item={item}
              canMark={view.canMark}
              onMark={mark}
              onNudge={nudge}
              onToast={setToast}
              fail={fail}
            />
          ))}
        </ul>
      )}
      <UpdatesLine
        updates={view.updates}
        canMark={view.canMark}
        onClear={() => void clearUpdates().catch(fail('Clear all'))}
      />
      <ForYouToastBar toast={toast} onClose={() => setToast(null)} />
    </section>
  )
}

function NeedsYouRow({
  item,
  canMark,
  onMark,
  onNudge,
  onToast,
  fail,
}: {
  item: NeedsYouItem
  canMark: boolean
  onMark: (item: NeedsYouItem, how: NeedsYouMark) => Promise<void>
  onNudge: (item: NeedsYouItem) => Promise<void>
  onToast: (toast: ForYouToast | null) => void
  fail: (what: string) => () => void
}) {
  const [menu, setMenu] = useState<MenuAnchor | null>(null)

  const undo = () => {
    if (item.kind === 'due') {
      // Done ticked the task off: Undo opens it again.
      const [space, id] = (item.url ?? '').split('/').slice(-2).map(decodeURIComponent)
      if (space && id) void tasksApi.reopen(space, id).catch(fail('Undo'))
      return
    }
    void onMark(item, { action: 'undone' }).catch(fail('Undo'))
  }
  const done = () => {
    void onMark(item, { action: 'done' }).then(
      // A repeating task moved to its next date: there's nothing to undo here.
      () =>
        onToast(
          item.repeats
            ? { message: `Done: ${item.title}. It comes back on its next date.` }
            : { message: `Done: ${item.title}`, undo },
        ),
      fail('Done'),
    )
  }
  const later = (when: 'tomorrow' | 'monday') => {
    setMenu(null)
    void onMark(item, { action: 'later', when }).then(
      () =>
        onToast({
          message: when === 'tomorrow' ? 'Back tomorrow at 9 AM' : 'Back next Monday at 9 AM',
        }),
      fail('Later'),
    )
  }

  const nudge = () => {
    void onNudge(item).then(
      () => onToast({ message: `Nudged ${item.who ?? 'them'}` }),
      fail('Nudge'),
    )
  }

  const body = (
    <>
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 truncate text-sm font-medium text-ink">{item.title}</span>
        <span className="hidden shrink-0 text-xs text-ink-faint sm:inline">
          {KIND_LABEL[item.kind]}
        </span>
      </span>
      <span className="block truncate text-xs text-ink-soft">
        <span className="text-ink-faint sm:hidden">{KIND_LABEL[item.kind]} · </span>
        {item.why}
        {item.kind === 'mention' || item.kind === 'form' ? ` · ${relativeTime(item.at)}` : ''}
      </span>
    </>
  )

  return (
    <li
      data-testid="needs-you-item"
      data-kind={item.kind}
      className="group flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-paper-sunk"
    >
      <Icon name={KIND_ICON[item.kind]} className="mt-1 size-4 shrink-0 text-ink-faint" />
      {item.url ? (
        <Link to={item.url} className="min-w-0 flex-1" data-testid="needs-you-open">
          {body}
        </Link>
      ) : (
        <span className="min-w-0 flex-1">{body}</span>
      )}
      {canMark ? (
        <span className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          {item.kind === 'waiting' ? (
            <button
              type="button"
              data-testid="needs-you-nudge"
              onClick={nudge}
              aria-label={`Nudge ${item.who ?? ''} about ${item.title}`}
              title="Nudge: add a polite reminder comment that mentions them"
              className="flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ember-strong hover:bg-paper-raised"
            >
              <Icon name="bell" className="size-3.5" />
              <span className="hidden sm:inline">Nudge</span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="needs-you-done"
            onClick={done}
            aria-label={`Done: ${item.title}`}
            title={
              item.kind === 'due'
                ? 'Done: tick the task off'
                : item.kind === 'waiting'
                  ? 'Done: stop waiting on this'
                  : 'Done: take it off the list'
            }
            className="flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-soft hover:bg-paper-raised hover:text-ink"
          >
            <Icon name="check" className="size-3.5" />
            <span className="hidden sm:inline">Done</span>
          </button>
          <button
            type="button"
            data-testid="needs-you-later"
            aria-label={`Later: ${item.title}`}
            aria-haspopup="menu"
            title="Later: hide it until 9 AM tomorrow or next Monday"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setMenu({ x: r.right - 200, y: r.bottom + 4 })
            }}
            className="flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-soft hover:bg-paper-raised hover:text-ink"
          >
            <Icon name="history" className="size-3.5" />
            <span className="hidden sm:inline">Later</span>
          </button>
        </span>
      ) : null}
      {menu ? (
        <Menu anchor={menu} onClose={() => setMenu(null)} label="Later">
          <MenuItem testId="needs-you-later-tomorrow" onSelect={() => later('tomorrow')}>
            Tomorrow at 9 AM
          </MenuItem>
          <MenuItem testId="needs-you-later-monday" onSelect={() => later('monday')}>
            Next Monday at 9 AM
          </MenuItem>
        </Menu>
      ) : null}
    </li>
  )
}

type UpdateKind = 'docs' | 'clips' | 'links'

const UPDATE_WORDS: Record<UpdateKind, (n: number) => string> = {
  docs: (n) => `${n} ${n === 1 ? 'doc' : 'docs'} changed`,
  clips: (n) => `${n} ${n === 1 ? 'clip' : 'clips'} shared`,
  links: (n) => `${n} ${n === 1 ? 'link' : 'links'} saved`,
}

/** One quiet line: what teammates changed, shared and saved; each count opens its list. */
function UpdatesLine({
  updates,
  canMark,
  onClear,
}: {
  updates: NeedsYouView['updates']
  canMark: boolean
  onClear: () => void
}) {
  const [open, setOpen] = useState<UpdateKind | null>(null)
  const kinds = (['docs', 'clips', 'links'] as const).filter((k) => updates[k].length > 0)
  if (kinds.length === 0) return null
  const shown: NeedsYouUpdate[] = open ? updates[open] : []
  return (
    <div className="mt-2 border-t border-ash pt-2" data-testid="needs-you-updates">
      <div className="flex flex-wrap items-center gap-x-1 text-xs text-ink-faint">
        <span>Also:</span>
        {kinds.map((k, i) => (
          <span key={k} className="flex items-center gap-1">
            {i > 0 ? <span aria-hidden="true">·</span> : null}
            <button
              type="button"
              data-testid={`needs-you-updates-${k}`}
              aria-expanded={open === k}
              onClick={() => setOpen(open === k ? null : k)}
              className="hover:text-ink hover:underline"
            >
              {UPDATE_WORDS[k](updates[k].length)}
            </button>
          </span>
        ))}
        {canMark ? (
          <button
            type="button"
            data-testid="needs-you-clear"
            onClick={() => {
              setOpen(null)
              onClear()
            }}
            className="ml-auto font-medium text-ink-soft hover:text-ink hover:underline"
          >
            Clear all
          </button>
        ) : null}
      </div>
      {shown.length > 0 ? (
        <ul className="mt-1.5 flex flex-col" data-testid="needs-you-updates-list">
          {shown.map((u) => (
            <li key={`${u.url} ${u.at}`}>
              <Link
                to={u.url}
                className="flex items-baseline gap-2 rounded-md px-2 py-1 text-sm hover:bg-paper-sunk"
              >
                <span className="min-w-0 truncate text-ink">{u.title}</span>
                <span className="shrink-0 text-xs text-ink-faint">
                  {u.by} · {relativeTime(u.at)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
