import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation } from 'react-router'
import { type GroupTone, groupOf, toneColor } from '../apps/groups'
import { allEntries, entryId, pinnedEntries, type RailEntry, savePins, usePins } from '../apps/pins'
import type { AppId } from '../apps/registry'
import { useRailTip } from '../rail/RailTip'
import { useSession } from '../state/session'
import { AppSearch, GroupedApps } from './AppGroups'
import { appHref } from './AppRail'
import { Icon, type IconName } from './Icon'
import { usePinDrag } from './usePinDrag'

/**
 * The desktop rail's grid button: opens the launcher, a popover beside the rail with every app.
 * It lists each app once, in groups by purpose, under a search box (docs/PLAN-app-groups.md);
 * a dot marks the pinned ones. "Edit pins" shows the rail's order on top, where pinned apps drag
 * (or Alt+arrow) into a new order, and turns every tile into a pin toggle.
 */
/** Sent on `window` to open the app grid ready to change the pins (nothing sends it since the account menu lost Edit pinned apps; the pencil in the grid edits pins). */
export const EDIT_PINS = 'hotsauce:edit-pins'

export function LauncherButton({
  active,
  className,
  wide = false,
}: {
  active: AppId | null
  className: string
  /** The wide rail: the icon beside its name. */
  wide?: boolean
}) {
  const tip = useRailTip({
    title: 'All apps',
    about: 'Every app, by what it’s for; pin the ones you want on this bar.',
  })
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [editFirst, setEditFirst] = useState(false)
  useEffect(() => {
    const edit = () => {
      const button = buttonRef.current
      if (!button) return
      setEditFirst(true)
      setAnchor(button.getBoundingClientRect())
    }
    window.addEventListener(EDIT_PINS, edit)
    return () => window.removeEventListener(EDIT_PINS, edit)
  }, [])
  // Focus goes back to the button, except when an app was opened: then it's that page's.
  const close = (restoreFocus = true) => {
    setAnchor(null)
    setEditFirst(false)
    if (restoreFocus) buttonRef.current?.focus()
  }
  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        aria-label="All apps"
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        data-testid="launcher-button"
        {...tip.handlers}
        // While open, the popover's outside-click close would race this button's toggle.
        onPointerDown={(event) => {
          tip.handlers.onPointerDown()
          if (anchor) event.stopPropagation()
        }}
        onClick={(event) =>
          anchor ? close() : setAnchor(event.currentTarget.getBoundingClientRect())
        }
        className={className}
      >
        <Icon name="apps" className={wide ? 'size-5.5' : 'size-6.25'} />
        {wide ? <span className="truncate text-sm font-medium">All apps</span> : null}
      </button>
      {anchor ? null : tip.node}
      {anchor ? (
        <Launcher anchor={anchor} active={active} onClose={close} editFirst={editFirst} />
      ) : null}
    </>
  )
}

function Launcher({
  anchor,
  active,
  onClose,
  editFirst = false,
}: {
  anchor: DOMRect
  active: AppId | null
  onClose: (restoreFocus?: boolean) => void
  /** Opens already changing the pins. */
  editFirst?: boolean
}) {
  const location = useLocation()
  const session = useSession()
  const saved = usePins()
  const [editing, setEditing] = useState(editFirst)
  const [query, setQuery] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const save = (next: readonly string[]) => {
    savePins(next).catch(() => session.notify("Couldn't save your pinned apps. Try again."))
  }
  const drag = usePinDrag({
    enabled: editing,
    ids: pinnedEntries(saved).map(entryId),
    onDrop: save,
  })
  const pinned = pinnedEntries(drag.dragOrder ?? saved)
  const pinnedIds = new Set(pinned.map(entryId))
  // Ids the instance doesn't have (say, Chat without a chat link) keep no slot.
  const toggle = (id: string) => {
    const known = pinned.map(entryId)
    if (pinnedIds.has(id)) save(known.filter((p) => p !== id))
    else save([...known, id])
  }
  const move = (id: string, by: number) => {
    const known = pinned.map(entryId)
    const from = known.indexOf(id)
    const to = from + by
    if (from === -1 || to < 0 || to >= known.length) return
    known.splice(to, 0, ...known.splice(from, 1))
    save(known)
  }

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input')?.focus()
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onCloseRef.current()
    }
    const onDown = (event: globalThis.PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onCloseRef.current()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [])

  // Following a link closes the launcher.
  const startKey = useRef(location.key)
  useEffect(() => {
    if (location.key !== startKey.current) onCloseRef.current(false)
  }, [location.key])

  // The popover is placed from the button's spot when it opened; a resize closes it instead.
  useEffect(() => {
    const onResize = () => onCloseRef.current(false)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const onPinnedKey = (event: KeyboardEvent<HTMLElement>, id: string) => {
    if (!editing || !event.altKey) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(id, -1)
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(id, 1)
    else return
    event.preventDefault()
  }

  const top = Math.max(8, Math.min(anchor.bottom, window.innerHeight - 8))
  const heading = 'text-[0.6875rem] font-semibold tracking-wider text-ink-faint uppercase'
  // Enter in the search box opens the first app that matches, as a menu's type-ahead would.
  const openFirst = () =>
    ref.current?.querySelector<HTMLElement>('[data-testid="launcher-groups"] a')?.click()

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="All apps"
      data-testid="launcher"
      data-editing={editing ? 'true' : undefined}
      style={{ left: anchor.right + 8, bottom: window.innerHeight - top, maxHeight: top - 8 }}
      className="fixed z-40 flex w-[22rem] max-w-[calc(100vw-var(--rail-width)-1rem)] flex-col rounded-2xl border border-ash bg-paper-raised shadow-float"
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain p-3">
        <div className="flex items-center justify-between gap-2 px-1 pb-2">
          <h2 className={heading}>{editing ? 'On your rail' : 'All apps'}</h2>
          <button
            type="button"
            data-testid="launcher-edit"
            aria-pressed={editing}
            onClick={() => setEditing((was) => !was)}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-soft hover:bg-paper-sunk hover:text-ink"
          >
            {editing ? (
              'Done'
            ) : (
              <>
                <Icon name="pencil" className="size-3.5" />
                Edit pins
              </>
            )}
          </button>
        </div>
        {editing ? (
          <>
            <ul
              aria-label="Pinned apps"
              data-testid="launcher-pinned"
              className="grid min-h-16 grid-cols-5 gap-x-0.5 gap-y-1"
            >
              {pinned.map((entry, index) => {
                const id = entryId(entry)
                return (
                  <li
                    key={id}
                    {...drag.itemProps(id)}
                    data-testid={`launcher-pinned-${id}`}
                    className="cursor-grab touch-none active:cursor-grabbing"
                  >
                    <button
                      type="button"
                      aria-label={`Unpin ${entryName(entry)} (position ${index + 1}; Alt and arrow keys move it)`}
                      data-testid={`launcher-unpin-${id}`}
                      onClick={() => {
                        if (!drag.takeDragged()) toggle(id)
                      }}
                      onKeyDown={(event) => onPinnedKey(event, id)}
                      className={TILE}
                    >
                      <TileIcon icon={entryIcon(entry)} tone={groupOf(id).id} badge="minus" />
                      <TileLabel entry={entry} />
                    </button>
                  </li>
                )
              })}
              {pinned.length === 0 ? (
                <li className="col-span-5 self-center px-1 text-xs text-ink-faint">
                  Nothing pinned. Click an app below to pin it.
                </li>
              ) : null}
            </ul>
            <p data-testid="launcher-help" className="px-1 pt-1 pb-2 text-xs text-ink-faint">
              Click an app below to pin or unpin it. Drag pinned apps to reorder.
            </p>
            <h2 className={`${heading} mt-1 mb-2 border-t border-ash/70 px-1 pt-3`}>All apps</h2>
          </>
        ) : null}
        <AppSearch
          value={query}
          onChange={setQuery}
          onEnter={editing ? undefined : openFirst}
          testId="launcher-search"
        />
        <GroupedApps
          entries={allEntries()}
          query={query}
          columns={5}
          testId="launcher-groups"
          render={(entry, group) => {
            const id = entryId(entry)
            const isPinned = pinnedIds.has(id)
            return editing ? (
              <button
                type="button"
                aria-pressed={isPinned}
                aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${entryName(entry)}`}
                data-testid={`launcher-toggle-${id}`}
                onClick={() => toggle(id)}
                className={TILE}
              >
                <TileIcon
                  icon={entryIcon(entry)}
                  tone={group.id}
                  badge={isPinned ? 'check' : 'plus'}
                />
                <TileLabel entry={entry} />
              </button>
            ) : (
              <EntryLink
                entry={entry}
                current={entryIsActive(entry, active)}
                tone={group.id}
                pinned={isPinned}
                onClose={onClose}
                testId={`launcher-app-${id}`}
              />
            )
          }}
        />
      </div>
    </div>,
    document.body,
  )
}

const TILE =
  'flex w-full min-w-0 flex-col items-center gap-1 rounded-xl px-0.5 py-1.5 text-[0.6875rem] leading-tight font-medium text-ink-soft hover:bg-paper-sunk'

function entryName(entry: RailEntry): string {
  return entry.kind === 'app' ? entry.app.name : entry.link.name
}

function entryIcon(entry: RailEntry): IconName {
  return entry.kind === 'app' ? entry.app.icon : entry.link.icon
}

function entryIsActive(entry: RailEntry, active: AppId | null): boolean {
  return entry.kind === 'app' && entry.app.id === active
}

export function TileIcon({
  icon,
  badge,
  current = false,
  tone,
  pinned = false,
}: {
  icon: IconName
  badge?: 'plus' | 'minus' | 'check'
  current?: boolean
  /** The app's group: its icon takes the group's colour (docs/PLAN-app-groups.md). */
  tone?: GroupTone | undefined
  /** A small dot: the app is on the member's rail. */
  pinned?: boolean
}) {
  return (
    <span
      className={`relative grid size-11 place-items-center rounded-xl ${current ? 'bg-ember-wash text-ember' : 'bg-paper-sunk text-ink'}`}
      style={!current && tone ? { color: toneColor(tone) } : undefined}
    >
      <Icon name={icon} className="size-5.5" />
      {pinned && !badge ? (
        <span
          aria-hidden="true"
          data-testid="tile-pinned"
          className="absolute top-0.5 right-0.5 size-2 rounded-full bg-ink-faint ring-2 ring-paper-raised"
        />
      ) : null}
      {badge ? (
        <span
          aria-hidden="true"
          className={`absolute -top-1 -right-1 grid size-4.5 place-items-center rounded-full text-[0.75rem] leading-none font-bold ring-2 ring-paper-raised ${badge === 'check' ? 'bg-ember text-paper-raised' : 'bg-ash-strong text-paper-raised'}`}
        >
          {badge === 'plus' ? '+' : badge === 'minus' ? '−' : '✓'}
        </span>
      ) : null}
    </span>
  )
}

function TileLabel({ entry }: { entry: RailEntry }) {
  return (
    <span className="flex max-w-full items-center gap-0.5">
      <span className="truncate">{entry.kind === 'app' ? entry.app.label : entry.link.label}</span>
      {entry.kind === 'link' ? (
        <Icon name="external" className="size-2.5 shrink-0 opacity-75" />
      ) : null}
    </span>
  )
}

function EntryLink({
  entry,
  current,
  tone,
  pinned = false,
  onClose,
  testId,
}: {
  entry: RailEntry
  current: boolean
  tone?: GroupTone | undefined
  pinned?: boolean
  onClose: () => void
  testId?: string
}) {
  const body = (
    <>
      <TileIcon icon={entryIcon(entry)} current={current} tone={tone} pinned={pinned} />
      <TileLabel entry={entry} />
    </>
  )
  if (entry.kind === 'link') {
    return (
      <a
        href={entry.link.href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${entry.link.name}${pinned ? ', pinned' : ''} (opens in a new tab)`}
        data-testid={testId}
        onClick={onClose}
        className={TILE}
      >
        {body}
      </a>
    )
  }
  const { app } = entry
  return (
    <Link
      to={current ? app.route : appHref(app)}
      aria-current={current ? 'page' : undefined}
      aria-label={pinned ? `${app.name}, pinned` : app.name}
      data-testid={testId}
      onPointerEnter={() => void app.preload().catch(() => {})}
      onClick={(event) => {
        // The app already open: just close, keeping your place.
        if (!current) return
        event.preventDefault()
        onClose()
      }}
      className={`${TILE} ${current ? 'text-ember' : ''}`}
    >
      {body}
    </Link>
  )
}
