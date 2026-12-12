import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { HotsauceApiError } from '../../../api/client'
import { meetingsApi } from '../../../api/meetings'
import type { FolderSuggestion, MeetingFolder } from '../../../api/types'
import { useConfirm } from '../../../components/ConfirmDialog'
import { Icon } from '../../../components/Icon'
import { below, Menu, type MenuAnchor, MenuItem } from '../../../components/Menu'
import { meetingUrl } from '../../../lib/paths'
import { useSession } from '../../../state/session'
import { dismiss, folderUrl, reloadFolders, useMeetingFolders } from './store'

// Folders in Meetings (docs/PLAN-meeting-folders.md): the sidebar's Folders, Move to folder,
// and the "Add to <folder> ✓ ✕" chip.

const message = (err: unknown, fallback: string) =>
  err instanceof HotsauceApiError ? err.message : fallback

/** Files a meeting; its new path, or null after saying why it couldn't. */
export async function fileMeeting(
  space: string,
  path: string,
  folder: string | null,
  notify: (m: string) => void,
  beforeMove?: () => Promise<boolean>,
): Promise<string | null> {
  // An open note saves what's on screen first, so nothing is left behind at the old path.
  if (beforeMove && !(await beforeMove())) {
    notify('Your latest edits aren’t saved yet, so the meeting stayed where it is.')
    return null
  }
  try {
    const { path: to } = await meetingsApi.move(space, path, folder)
    void reloadFolders()
    return to
  } catch (err) {
    notify(message(err, 'Couldn’t move the meeting. Try again in a moment.'))
    return null
  }
}

/** A one-line name box, for New folder and Rename. */
function NameForm({
  initial = '',
  label,
  onSubmit,
  onCancel,
  testId,
}: {
  initial?: string
  label: string
  onSubmit: (name: string) => Promise<boolean>
  onCancel: () => void
  testId: string
}) {
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true)
    const done = await onSubmit(name.trim())
    setBusy(false)
    if (done) onCancel()
  }
  return (
    <form onSubmit={submit} className="px-1 py-1">
      <input
        ref={input}
        aria-label={label}
        data-testid={testId}
        value={name}
        maxLength={60}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onCancel()
          }
        }}
        onBlur={() => {
          if (!busy && name.trim() === initial.trim()) onCancel()
        }}
        placeholder="Folder name"
        className="h-8 w-full rounded-md border border-ash bg-paper-raised px-2 text-sm text-ink"
      />
    </form>
  )
}

/** "Move to folder": the folders of the meeting's own space, out of a folder, or a new one. */
export function MoveToFolderMenu({
  anchor,
  space,
  path,
  current,
  onClose,
  onMoved,
  beforeMove,
}: {
  anchor: MenuAnchor
  space: string
  path: string
  current: string | null
  onClose: () => void
  onMoved: (to: string) => void
  beforeMove?: () => Promise<boolean>
}) {
  const { folders } = useMeetingFolders()
  const { notify } = useSession()
  const [naming, setNaming] = useState(false)
  const mine = folders.filter((f) => f.space === space)
  const move = async (folder: string | null) => {
    onClose()
    const to = await fileMeeting(space, path, folder, notify, beforeMove)
    if (to) onMoved(to)
  }
  return (
    <Menu anchor={anchor} label="Move to folder" onClose={onClose}>
      {mine.map((f) => (
        <MenuItem
          key={f.name}
          icon={f.name === current ? 'check' : 'folder'}
          testId="move-to-folder-option"
          onSelect={() => (f.name === current ? onClose() : void move(f.name))}
        >
          {f.name}
        </MenuItem>
      ))}
      {current !== null ? (
        <MenuItem icon="close" testId="move-out-of-folder" onSelect={() => void move(null)}>
          Not in a folder
        </MenuItem>
      ) : null}
      {mine.length > 0 || current !== null ? <hr className="my-1 border-ash/70" /> : null}
      {naming ? (
        <NameForm
          label="New folder name"
          testId="move-new-folder-name"
          onCancel={() => setNaming(false)}
          onSubmit={async (name) => {
            try {
              const made = await meetingsApi.createFolder(space, name)
              await move(made.name)
              return true
            } catch (err) {
              notify(message(err, 'Couldn’t make the folder.'))
              return false
            }
          }}
        />
      ) : (
        <MenuItem icon="folderPlus" testId="move-new-folder" onSelect={() => setNaming(true)}>
          New folder…
        </MenuItem>
      )}
    </Menu>
  )
}

/** The button that opens Move to folder; `register` lets the Mac app's menu open it too. */
export function MoveToFolderButton({
  space,
  path,
  current,
  onMoved,
  variant = 'header',
  register = false,
  beforeMove,
}: {
  space: string
  path: string
  current: string | null
  onMoved: (to: string) => void
  variant?: 'header' | 'row'
  register?: boolean
  beforeMove?: () => Promise<boolean>
}) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!register) return
    // File → Move to Folder… in the Mac app (docs/PLAN-meeting-folders.md R11).
    const offer = {
      open: () => {
        if (!button.current) return false
        setAnchor(below(button.current))
        return true
      },
    }
    window.hotsauceMeetingFolder = offer
    return () => {
      if (window.hotsauceMeetingFolder === offer) delete window.hotsauceMeetingFolder
    }
  }, [register])

  const label = current ? `In ${current}` : 'Move to folder'
  return (
    <>
      <button
        ref={button}
        type="button"
        data-testid={variant === 'row' ? 'row-move-to-folder' : 'move-to-folder'}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title={current ? `In ${current}. Move to another folder` : 'Move to folder'}
        aria-label={variant === 'row' ? 'Move to folder' : undefined}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setAnchor(below(e.currentTarget))
        }}
        className={
          variant === 'row'
            ? 'inline-flex size-7 items-center justify-center rounded-md text-ink-faint hover:bg-paper hover:text-ink'
            : 'inline-flex h-7 items-center gap-1.5 rounded-md border border-ash px-2 text-xs text-ink-soft hover:border-ember hover:text-ink'
        }
      >
        <Icon name="folder" className="size-3.5" />
        {variant === 'row' ? null : label}
      </button>
      {anchor ? (
        <MoveToFolderMenu
          anchor={anchor}
          space={space}
          path={path}
          current={current}
          onClose={() => setAnchor(null)}
          onMoved={onMoved}
          {...(beforeMove ? { beforeMove } : {})}
        />
      ) : null}
    </>
  )
}

/** "Add to Acme ✓ ✕": ✓ files the meeting there, ✕ stops suggesting it for this one. */
export function FolderSuggestionChip({
  suggestion,
  onFiled,
  beforeMove,
}: {
  suggestion: FolderSuggestion
  onFiled: (to: string) => void
  beforeMove?: () => Promise<boolean>
}) {
  const { notify } = useSession()
  const [busy, setBusy] = useState(false)
  const stop = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <span
      data-testid="folder-suggestion"
      data-folder={suggestion.folder}
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-ash bg-ember-wash/60 pl-2.5 text-xs text-ink-soft"
    >
      <Icon name="folder" className="size-3.5 text-ink-faint" />
      <span>
        Add to <span className="font-medium text-ink">{suggestion.folder}</span>
      </span>
      <button
        type="button"
        data-testid="folder-suggestion-accept"
        aria-label={`Add to ${suggestion.folder}`}
        title={`Add to ${suggestion.folder}`}
        disabled={busy}
        onClick={async (e) => {
          stop(e)
          setBusy(true)
          const to = await fileMeeting(
            suggestion.space,
            suggestion.path,
            suggestion.folder,
            notify,
            beforeMove,
          )
          setBusy(false)
          if (to) onFiled(to)
        }}
        className="inline-flex size-6 items-center justify-center rounded-full text-ink hover:bg-paper-raised"
      >
        <Icon name="check" className="size-3.5" />
      </button>
      <button
        type="button"
        data-testid="folder-suggestion-dismiss"
        aria-label={`Don’t add to ${suggestion.folder}`}
        title="Not this folder"
        disabled={busy}
        onClick={(e) => {
          stop(e)
          dismiss(suggestion).catch(() =>
            notify('Couldn’t save that. The suggestion may come back.'),
          )
        }}
        className="mr-0.5 inline-flex size-6 items-center justify-center rounded-full text-ink-faint hover:bg-paper-raised hover:text-ink"
      >
        <Icon name="close" className="size-3.5" />
      </button>
    </span>
  )
}

/** The sidebar's Folders: each links to its page; New folder; Rename and Remove on ⋯. */
export function SidebarFolders() {
  const { folders, loaded } = useMeetingFolders()
  const session = useSession()
  const location = useLocation()
  const navigate = useNavigate()
  /** Keeps an open folder page, or an open note inside the folder, on its new address. */
  const follow = (folder: MeetingFolder, to: string | null) => {
    const page = folderUrl(folder.space, folder.name)
    const notes = meetingUrl(folder.space, `meetings/${folder.name}/`)
    const here = location.pathname
    if (here === page) {
      navigate(to === null ? '/meetings' : folderUrl(folder.space, to), { replace: true })
    } else if (here.startsWith(notes)) {
      const rest = here.slice(notes.length)
      const base = meetingUrl(folder.space, to === null ? 'meetings/' : `meetings/${to}/`)
      navigate(base + rest, { replace: true })
    }
  }
  const [naming, setNaming] = useState(false)
  const [renaming, setRenaming] = useState<MeetingFolder | null>(null)
  const [menu, setMenu] = useState<{ folder: MeetingFolder; anchor: MenuAnchor } | null>(null)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const personal = session.spaces.find((s) => s.kind === 'personal')?.name ?? 'team'
  const many = new Set(folders.map((f) => f.space)).size > 1

  const create = async (name: string) => {
    try {
      await meetingsApi.createFolder(personal, name)
      await reloadFolders()
      return true
    } catch (err) {
      session.notify(message(err, 'Couldn’t make the folder.'))
      return false
    }
  }
  const rename = async (folder: MeetingFolder, to: string) => {
    if (to === folder.name) return true
    try {
      const renamed = await meetingsApi.renameFolder(folder.space, folder.name, to)
      follow(folder, renamed.name)
      await reloadFolders()
      return true
    } catch (err) {
      session.notify(message(err, 'Couldn’t rename the folder.'))
      return false
    }
  }
  const remove = async (folder: MeetingFolder) => {
    const what =
      folder.count === 0
        ? `Remove the folder ${folder.name}?`
        : `Remove the folder ${folder.name}? Its ${folder.count === 1 ? 'meeting goes' : `${folder.count} meetings go`} back to All meetings.`
    const ok = await confirm({
      title: `Remove ${folder.name}?`,
      message: what,
      confirmLabel: 'Remove',
      danger: true,
    })
    if (!ok) return
    try {
      await meetingsApi.removeFolder(folder.space, folder.name)
      follow(folder, null)
      await reloadFolders()
    } catch (err) {
      session.notify(message(err, 'Couldn’t remove the folder.'))
    }
  }

  return (
    <section aria-label="Folders" data-testid="meeting-folders" className="mt-3 px-2">
      <div className="flex items-center justify-between px-2 pt-1 pb-1">
        <h3 className="text-xs font-semibold text-ink-faint">Folders</h3>
        <button
          type="button"
          data-testid="new-meeting-folder"
          aria-label="New folder"
          title="New folder"
          onClick={() => setNaming(true)}
          className="inline-flex size-6 items-center justify-center rounded-md text-ink-faint hover:bg-paper/70 hover:text-ink"
        >
          <Icon name="plus" className="size-3.5" />
        </button>
      </div>
      {loaded && folders.length === 0 && !naming ? (
        <p className="px-2 pb-1 text-xs text-ink-faint">
          Group meetings by customer or project. Use + to add a folder.
        </p>
      ) : null}
      <ul>
        {folders.map((f) => {
          const to = folderUrl(f.space, f.name)
          const active = decodeURI(location.pathname) === decodeURI(to)
          if (renaming && renaming.space === f.space && renaming.name === f.name) {
            return (
              <li key={`${f.space}:${f.name}`}>
                <NameForm
                  initial={f.name}
                  label="Folder name"
                  testId="rename-folder-name"
                  onCancel={() => setRenaming(null)}
                  onSubmit={(name) => rename(f, name)}
                />
              </li>
            )
          }
          return (
            <li key={`${f.space}:${f.name}`} className="group relative">
              <Link
                to={to}
                data-testid="meeting-folder"
                data-folder={f.name}
                aria-current={active ? 'page' : undefined}
                className={`flex h-8 items-center gap-2.5 rounded-md pr-8 pl-2 text-sm ${
                  active
                    ? 'bg-paper/70 font-medium text-ink'
                    : 'text-ink-soft hover:bg-paper/70 hover:text-ink'
                }`}
              >
                <Icon name="folder" className="size-4 text-ink-faint" />
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                {many ? (
                  <span className="shrink-0 text-[0.7rem] text-ink-faint">
                    {session.spaceLabel(f.space)}
                  </span>
                ) : (
                  <span className="shrink-0 text-[0.7rem] text-ink-faint tabular-nums">
                    {f.count}
                  </span>
                )}
              </Link>
              <button
                type="button"
                data-testid="meeting-folder-menu"
                aria-label={`${f.name} folder actions`}
                onClick={(e) => setMenu({ folder: f, anchor: below(e.currentTarget) })}
                className="absolute top-1 right-1 inline-flex size-6 items-center justify-center rounded-md text-ink-faint opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-paper hover:text-ink focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
              >
                <Icon name="more" className="size-3.5" />
              </button>
            </li>
          )
        })}
      </ul>
      {naming ? (
        <NameForm
          label="New folder name"
          testId="new-folder-name"
          onCancel={() => setNaming(false)}
          onSubmit={create}
        />
      ) : null}
      {menu ? (
        <Menu
          anchor={menu.anchor}
          label={`${menu.folder.name} folder`}
          onClose={() => setMenu(null)}
        >
          <MenuItem
            icon="pencil"
            testId="rename-folder"
            onSelect={() => {
              setRenaming(menu.folder)
              setMenu(null)
            }}
          >
            Rename
          </MenuItem>
          <MenuItem
            icon="trash"
            danger
            testId="remove-folder"
            onSelect={() => {
              const folder = menu.folder
              setMenu(null)
              void remove(folder)
            }}
          >
            Remove folder
          </MenuItem>
        </Menu>
      ) : null}
      {confirmDialog}
    </section>
  )
}

declare global {
  interface Window {
    /** Offered while a meeting note is open, for the Mac app's File → Move to Folder…. */
    hotsauceMeetingFolder?: { open: () => boolean }
  }
}
