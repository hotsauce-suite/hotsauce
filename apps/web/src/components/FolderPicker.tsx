import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { basename, DOCS_ROOT, dirname, joinPath } from '../lib/paths'
import { useSession } from '../state/session'
import { useDirectory } from '../state/treeStore'
import { Dialog } from './Dialog'
import { Icon } from './Icon'

interface FolderPickerProps {
  space: string
  title: string
  /** Button text; the folder is appended, e.g. "Move here". */
  confirmLabel: string
  initialFolder?: string
  /** Folders that can't be chosen (a folder can't move into itself). */
  disabled?: (folder: string) => boolean
  onConfirm: (folder: string) => Promise<void> | void
  onClose: () => void
}

const slugify = async (name: string) => (await import('@hotsauce/format')).slugify(name)

/**
 * Browse a space's docs/ folders one level at a time and pick one. New folder makes a folder
 * inside the one shown and opens it, so the next click confirms straight into it.
 */
export function FolderPicker({
  space,
  title,
  confirmLabel,
  initialFolder = DOCS_ROOT,
  disabled,
  onConfirm,
  onClose,
}: FolderPickerProps) {
  const { tree, spaceLabel } = useSession()
  const [folder, setFolder] = useState(initialFolder)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [naming, setNaming] = useState(false)
  const [newName, setNewName] = useState('')
  const entries = useDirectory(tree, space, folder)
  const subfolders = (entries ?? []).filter(
    (e) => e.type === 'dir' && !basename(e.path).startsWith('.'),
  )
  const crumbs = folder.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))
  const blocked = disabled?.(folder) ?? false

  const newFolderButton = useRef<HTMLButtonElement>(null)
  const confirmButton = useRef<HTMLButtonElement>(null)
  // Set synchronously so a second Enter can't send a second request.
  const creating = useRef(false)
  // The folder shown now, read after an await: a crumb clicked mid-request wins.
  const shown = useRef(folder)
  shown.current = folder
  // When the name box closes, put focus back inside the dialog rather than on <body>.
  const [focusAfter, setFocusAfter] = useState<'new' | 'confirm' | null>(null)
  useEffect(() => {
    if (focusAfter === 'new') newFolderButton.current?.focus()
    if (focusAfter === 'confirm') confirmButton.current?.focus()
    if (focusAfter) setFocusAfter(null)
  }, [focusAfter])

  const go = (next: string) => {
    setFolder(next)
    setNaming(false)
    setNewName('')
    setError(null)
  }

  const closeNaming = () => {
    setNaming(false)
    setNewName('')
    setError(null)
    setFocusAfter('new')
  }

  const createFolder = async () => {
    if (creating.current) return
    if (!newName.trim()) {
      setError('Type a name for the folder.')
      return
    }
    // Check names only once the folder's listing has loaded.
    if (entries === undefined) return
    creating.current = true
    const from = folder
    try {
      const slug = await slugify(newName)
      if (entries.some((e) => basename(e.path).toLowerCase() === slug)) {
        setError(`There’s already something called “${slug}” here.`)
        return
      }
      const path = joinPath(from, slug)
      setBusy(true)
      setError(null)
      await api.createFolder(space, path)
      tree.refreshPaths(space, [`${path}/.gitkeep`])
      if (shown.current !== from) return
      setNaming(false)
      setNewName('')
      setFolder(path)
      setFocusAfter('confirm')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t create the folder. Try again.')
    } finally {
      creating.current = false
      setBusy(false)
    }
  }

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm(folder)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That didn’t work. Try again.')
      setBusy(false)
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <nav aria-label="Folder path" className="mb-2 flex flex-wrap items-center gap-1 text-sm">
        {crumbs.map((crumb, i) => (
          <span key={crumb} className="flex items-center gap-1">
            {i > 0 ? <Icon name="chevron" className="size-3 text-ink-faint" /> : null}
            <button
              type="button"
              onClick={() => go(crumb)}
              className={`rounded px-1 ${crumb === folder ? 'font-medium text-ink' : 'text-ink-soft hover:text-ink'}`}
            >
              {i === 0 ? spaceLabel(space) : basename(crumb)}
            </button>
          </span>
        ))}
      </nav>
      {naming ? (
        <form
          className="mb-2 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void createFolder()
          }}
        >
          <Icon name="folder" className="size-4 shrink-0 text-ink-faint" />
          <input
            // biome-ignore lint/a11y/noAutofocus: the name box opens to be typed in, like a file manager.
            autoFocus
            aria-label="New folder name"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'folder-picker-error' : undefined}
            placeholder="Folder name"
            value={newName}
            onChange={(event) => {
              setNewName(event.target.value)
              setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              // Close the name box, not the whole picker.
              event.preventDefault()
              closeNaming()
            }}
            className="h-8 min-w-0 flex-1 rounded-md border border-ember bg-paper-raised px-2 text-sm text-ink outline-none"
          />
          <button
            type="submit"
            disabled={busy || entries === undefined}
            className="rounded-lg bg-ember px-3 py-1.5 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-50"
          >
            Create
          </button>
        </form>
      ) : null}
      <ul className="mb-4 max-h-64 min-h-24 overflow-y-auto rounded-lg border border-ash bg-paper p-1">
        {folder !== DOCS_ROOT ? (
          <li>
            <button
              type="button"
              onClick={() => go(dirname(folder))}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-ink-soft hover:bg-ember-wash"
            >
              <Icon name="chevron" className="size-3.5 rotate-180" />
              Up one level
            </button>
          </li>
        ) : null}
        {entries === undefined ? (
          <li className="px-2 py-1.5 text-sm text-ink-faint">Loading folders…</li>
        ) : subfolders.length === 0 ? (
          <li className="px-2 py-1.5 text-sm text-ink-faint">No folders inside this one.</li>
        ) : (
          subfolders.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                onClick={() => go(entry.path)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-ink hover:bg-ember-wash"
              >
                <Icon name="folder" className="size-4 text-ink-faint" />
                {basename(entry.path)}
              </button>
            </li>
          ))
        )}
      </ul>
      {error ? (
        <p id="folder-picker-error" role="alert" className="mb-3 text-sm text-ember-strong">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          ref={newFolderButton}
          data-testid="picker-new-folder"
          onClick={() => {
            setNaming(true)
            setError(null)
          }}
          disabled={naming || busy}
          className="mr-auto flex items-center gap-1.5 rounded-lg px-2 py-2 text-sm text-ink-soft hover:text-ink disabled:opacity-50"
        >
          <Icon name="plus" className="size-3.5" />
          New folder
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-3 py-2 text-sm text-ink-soft hover:text-ink"
        >
          Cancel
        </button>
        <button
          type="button"
          ref={confirmButton}
          onClick={confirm}
          disabled={busy || blocked}
          className="rounded-lg bg-ember px-3.5 py-2 text-sm font-medium text-paper-raised hover:bg-ember-strong disabled:opacity-50"
        >
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  )
}
